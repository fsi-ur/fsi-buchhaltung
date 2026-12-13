import { reactive } from 'vue'
import type { EventSettlement } from '~/types/eventSettlement'
import type { SettlementCardKey } from './types'

/**
 * Unsaved input of the settlement tab, kept while the user is on another tab or page. In memory
 * only: a reload drops it (the browser warns first).
 */
export interface KeptSettlementDraft {
  editing: SettlementCardKey
  draft: EventSettlement
  /** The edit copy as it was when editing started, to tell whether anything was changed. */
  baseline: string
  /** The saved settlement the draft builds on; if it has changed since, the draft is stale. */
  savedState: string
}

const keptDrafts = new Map<string, KeptSettlementDraft>()

function draftKey(userId: number | string, eventId: number) {
  return `${userId}:${eventId}`
}

export function keepSettlementDraft(userId: number | string, eventId: number, draft: KeptSettlementDraft) {
  keptDrafts.set(draftKey(userId, eventId), draft)
}

const expandedLists = new Map<number, { revenue: boolean, costs: boolean }>()

/** Which long lists of an event's settlement are unfolded, so the page is as long on return as it was. */
export function settlementExpandedLists(eventId: number) {
  let lists = expandedLists.get(eventId)
  if (!lists) {
    lists = reactive({ revenue: false, costs: false })
    expandedLists.set(eventId, lists)
  }
  return lists
}

/** Hands the kept draft out once. */
export function takeSettlementDraft(userId: number | string, eventId: number): KeptSettlementDraft | null {
  const key = draftKey(userId, eventId)
  const draft = keptDrafts.get(key) ?? null
  keptDrafts.delete(key)
  return draft
}
