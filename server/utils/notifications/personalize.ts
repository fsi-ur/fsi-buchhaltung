import { query } from '~/server/utils/db'
import { normalizeDeadline } from '~/server/utils/eventTasks'
import { findCluster } from '~/server/utils/notifications/clusters'
import type { NotificationTypeKey } from '~/config/notificationTypes'
import type { DbConn, ResolvedRecipient, ShiftListEntry, TaskListEntry } from '~/server/utils/notifications/types'

/**
 * The entity id a reminder was planned for. Newer payloads carry it; rows planned before that only
 * have it in the dedupe key ("<type>:<entityId>:<leadMinutes>", see reminders.ts).
 */
export function reminderEntityId(payload: Record<string, any>, field: string, dedupeKey: string | null): number | null {
  const fromPayload = Number(payload[field])
  if (Number.isInteger(fromPayload) && fromPayload > 0) return fromPayload
  const fromKey = Number(String(dedupeKey ?? '').split(':')[1])
  return Number.isInteger(fromKey) && fromKey > 0 ? fromKey : null
}

/** The lead time a reminder was planned for — the last segment of its dedupe key as a fallback. */
export function reminderLeadMinutes(payload: Record<string, any>, dedupeKey: string | null): number | null {
  const fromPayload = Number(payload.lead_minutes)
  if (Number.isFinite(fromPayload) && fromPayload > 0) return fromPayload
  const fromKey = Number(String(dedupeKey ?? '').split(':').pop())
  return Number.isFinite(fromKey) && fromKey > 0 ? fromKey : null
}

function deadlineWallClock(deadline: string): string {
  return deadline.length === 10 ? `${deadline} 00:00:00` : deadline
}

async function personalShiftReminder(eventId: number, shiftId: number, memberId: number, lead: number, conn?: DbConn) {
  const rows = await query<Array<{ id: number, name: string, starts_at: string, ends_at: string }>>(
    `SELECT ess.id, ess.name, ess.starts_at, ess.ends_at
     FROM event_shift_slots ess
     JOIN event_shift_members esm ON esm.shift_id = ess.id
     WHERE ess.event_id = ? AND esm.member_id = ?`,
    [eventId, memberId],
    conn,
  )
  const shifts = rows.map(row => ({ ...row, id: Number(row.id) }))
  const cluster = findCluster(shifts.map(row => ({ id: row.id, start: row.starts_at, end: row.ends_at })), lead, 'span', shiftId)
  // Not on the shift any more, or another reminder of the group goes out instead.
  if (!cluster || cluster.leaderId !== shiftId) return null

  const ids = new Set(cluster.ids)
  const list: ShiftListEntry[] = shifts
    .filter(row => ids.has(row.id))
    .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)))
    .map(row => ({ shift_id: row.id, name: row.name, start: row.starts_at, end: row.ends_at }))
  return { shift_list: list }
}

/** The event's unfinished tasks the member is assigned to, personally or through a subdivision. */
async function loadOpenTasks(eventId: number, memberId: number, conn?: DbConn) {
  const rows = await query<Array<{ id: number, title: string, deadline: string | null, description: string | null }>>(
    `SELECT DISTINCT et.id, et.title, et.deadline, et.description
     FROM event_tasks et
     LEFT JOIN event_task_members etm ON etm.task_id = et.id AND etm.member_id = ?
     LEFT JOIN event_task_subdivisions ets ON ets.task_id = et.id
     LEFT JOIN subdivision_members sm ON sm.subdivision_id = ets.subdivision_id AND sm.member_id = ?
     WHERE et.event_id = ? AND et.status != 'done'
       AND (etm.member_id IS NOT NULL OR sm.member_id IS NOT NULL)`,
    [memberId, memberId, eventId],
    conn,
  )
  return rows.map(row => ({
    id: Number(row.id),
    title: row.title,
    deadline: normalizeDeadline(row.deadline),
    description: row.description ?? null,
  }))
}

/** The list plus the single-task variables, which describe its first entry. */
function taskListPayload(list: TaskListEntry[]) {
  const first = list[0]!
  return {
    task_list: list,
    task_title: first.title,
    task_deadline: first.deadline,
    task_description: first.description ?? null,
  }
}

async function personalTaskReminder(eventId: number, taskId: number, memberId: number, lead: number, conn?: DbConn) {
  const tasks = (await loadOpenTasks(eventId, memberId, conn))
    .flatMap(task => task.deadline ? [{ ...task, deadline: task.deadline }] : [])
  const cluster = findCluster(
    tasks.map(task => ({ id: task.id, start: deadlineWallClock(task.deadline), end: deadlineWallClock(task.deadline) })),
    lead,
    'leader',
    taskId,
  )
  // Finished, deleted or handed to someone else since the reminder was planned, or another reminder
  // of the group goes out instead.
  if (!cluster || cluster.leaderId !== taskId) return null

  const ids = new Set(cluster.ids)
  const list: TaskListEntry[] = tasks
    .filter(task => ids.has(task.id))
    .sort((a, b) => deadlineWallClock(a.deadline).localeCompare(deadlineWallClock(b.deadline)))
    .map(task => ({ task_id: task.id, title: task.title, deadline: task.deadline, description: task.description }))
  return taskListPayload(list)
}

/**
 * The "new tasks" summary without the tasks that were finished, deleted or handed on while it waited
 * (bundling window, quiet hours). null when none is left.
 */
async function personalTaskAssignment(eventId: number, planned: TaskListEntry[], memberId: number, conn?: DbConn) {
  const open = new Map((await loadOpenTasks(eventId, memberId, conn)).map(task => [task.id, task]))
  const list: TaskListEntry[] = planned.flatMap((entry) => {
    const task = open.get(Number(entry.task_id))
    return task ? [{ task_id: task.id, title: task.title, deadline: task.deadline, description: task.description }] : []
  })
  return list.length ? taskListPayload(list) : null
}

/**
 * Brings a planned notification up to date for one recipient and folds a person's reminders together
 * (see clusters.ts): returns the extra payload to send with, `null` when this recipient gets nothing
 * (the shift/task no longer concerns them, or a different reminder of the group is the one that goes
 * out), and `undefined` for types that are sent as planned.
 */
export async function personalizeReminder(args: {
  type: NotificationTypeKey
  payload: Record<string, any>
  dedupeKey: string | null
  recipient: ResolvedRecipient
  conn?: DbConn
}): Promise<Record<string, any> | null | undefined> {
  const { type, payload, dedupeKey, recipient, conn } = args
  if (type !== 'shift.reminder' && type !== 'task.deadline_reminder' && type !== 'task.assigned') return undefined
  if (!recipient.memberId) return undefined

  const eventId = Number(payload.event_id)
  if (type === 'task.assigned') {
    if (!Number.isInteger(eventId) || !Array.isArray(payload.task_list)) return undefined
    return personalTaskAssignment(eventId, payload.task_list, recipient.memberId, conn)
  }

  const lead = reminderLeadMinutes(payload, dedupeKey)
  if (!Number.isInteger(eventId) || !lead) return undefined

  if (type === 'shift.reminder') {
    const shiftId = reminderEntityId(payload, 'shift_id', dedupeKey)
    return shiftId ? personalShiftReminder(eventId, shiftId, recipient.memberId, lead, conn) : undefined
  }

  const taskId = reminderEntityId(payload, 'task_id', dedupeKey)
  return taskId ? personalTaskReminder(eventId, taskId, recipient.memberId, lead, conn) : undefined
}
