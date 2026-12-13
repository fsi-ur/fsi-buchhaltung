import { defineEventHandler } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { withAuditTransaction } from '~/server/utils/db'
import { finalizeSettlement } from '~/server/utils/eventSettlements'

export type FinalizeEventSettlementResponse = { ok: true } | { ok: false, error: string }

export default defineEventHandler(async (event): Promise<FinalizeEventSettlementResponse> => {
  const current = await requirePermission(event, 'settlements.edit')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false, error: 'Invalid event id' }

  try {
    return await withAuditTransaction(current.user, conn => finalizeSettlement(eventId, Number(current.user.id), conn))
  } catch (err) {
    return internalError('Failed to finalize settlement', err)
  }
})
