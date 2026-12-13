import { defineEventHandler, readBody } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { withAuditTransaction } from '~/server/utils/db'
import { loadSettlementEvent, normalizeSettlementBody, saveSettlement, validateSettlementBody } from '~/server/utils/eventSettlements'

export type SaveEventSettlementResponse = { ok: true, settlementId: number } | { ok: false, error: string }

export default defineEventHandler(async (event): Promise<SaveEventSettlementResponse> => {
  const current = await requirePermission(event, 'settlements.edit')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false, error: 'Invalid event id' }

  const normalized = normalizeSettlementBody(await readBody(event))
  if (!normalized.ok) return normalized
  const validationError = validateSettlementBody(normalized.value)
  if (validationError) return { ok: false, error: validationError }

  try {
    return await withAuditTransaction(current.user, async (conn) => {
      const info = await loadSettlementEvent(eventId, conn)
      if (!info) return { ok: false as const, error: 'Event not found' }
      return saveSettlement(eventId, normalized.value, Number(current.user.id), conn)
    })
  } catch (err) {
    return internalError('Failed to save settlement', err)
  }
})
