import { defineEventHandler, readBody } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { withAuditTransaction } from '~/server/utils/db'
import { settleCashTransfer } from '~/server/utils/eventSettlements'

export type SettleTransferResponse = { ok: true } | { ok: false, error: string }

/** Marks a cash transfer as handed over / received (also on a finalized settlement). */
export default defineEventHandler(async (event): Promise<SettleTransferResponse> => {
  const current = await requirePermission(event, 'settlements.edit')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  const transferId = getNumericRouteParam(event, 'transferId')
  if (!eventId || !transferId) return { ok: false, error: 'Invalid id' }

  const body = (await readBody(event)) as Record<string, unknown> | null
  const settledOn = body?.settled_on ? String(body.settled_on).slice(0, 10) : null
  const settledBy = Number(body?.settled_by) > 0 ? Number(body!.settled_by) : null
  const cashBooking = body?.cash_booking === 'register' ? 'register' : 'handover'
  const registerNumber = body?.register_number === null || body?.register_number === undefined || body?.register_number === ''
    ? null
    : Number(body.register_number)

  try {
    return await withAuditTransaction(current.user, conn => settleCashTransfer(eventId, transferId, {
      settled_on: settledOn,
      settled_by: settledBy,
      cash_booking: cashBooking,
      register_number: registerNumber,
    }, conn))
  } catch (err) {
    return internalError('Failed to settle transfer', err)
  }
})
