import { defineEventHandler } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { withAuditTransaction } from '~/server/utils/db'
import { unlockSettlement } from '~/server/utils/eventSettlements'

export type UnlockEventSettlementResponse = { ok: true } | { ok: false, error: string }

export default defineEventHandler(async (event): Promise<UnlockEventSettlementResponse> => {
  const current = await requirePermission(event, 'settlements.unlock')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false, error: 'Invalid event id' }

  try {
    return await withAuditTransaction(current.user, conn => unlockSettlement(eventId, conn))
  } catch (err) {
    return internalError('Failed to unlock settlement', err)
  }
})
