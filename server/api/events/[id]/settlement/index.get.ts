import { defineEventHandler } from 'h3'
import { hasPermission, requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { isCashRegisterConnected } from '~/server/utils/cashRegisterApi'
import { loadSettlementEvent, loadSettlementWithContext } from '~/server/utils/eventSettlements'
import type { EventSettlement, EventSettlementContext } from '~/types/eventSettlement'
import type { SettlementResult } from '~/utils/eventSettlement'

export type GetEventSettlementResponse =
  | { ok: true, settlement: EventSettlement | null, context: EventSettlementContext, calculation: SettlementResult | null }
  | { ok: false, error: string }

export default defineEventHandler(async (event): Promise<GetEventSettlementResponse> => {
  const current = await requirePermission(event, 'settlements.view')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false, error: 'Invalid event id' }

  try {
    const info = await loadSettlementEvent(eventId)
    if (!info) return { ok: false, error: 'Event not found' }
    const result = await loadSettlementWithContext(info, {
      canImportRegister: isCashRegisterConnected() && hasPermission(current.user, 'cash_register.manage'),
      withAttachmentItems: true,
    })
    return { ok: true, ...result }
  } catch (err) {
    return internalError('Failed to load settlement', err)
  }
})
