import type { EventSettlement, EventSettlementCashBooking, EventSettlementContext, EventSettlementTransfer, EventSettlementTransferMethod } from '~/types/eventSettlement'
import type { SettlementResult } from '~/utils/eventSettlement'
import type { SettlementStepKey } from '~/utils/eventSettlementEditing'

/** What the settlement tab reports up to the workspace (header badge, overview). */
export interface EventSettlementSummary {
  status: 'draft' | 'final' | null
  /** Final settlement: transfers that are neither handed over (cash) nor booked on a bank statement. */
  openTransfers: number
}

/** The cards that can be edited — one at a time; opening another one saves the first. */
export type SettlementCardKey = SettlementStepKey | 'general'

/** Element id of a card, for jumping to it from the summary. */
export function settlementCardId(key: SettlementCardKey) {
  return `settlement-section-${key}`
}

/** Everything a card needs to render; `settlement` is the edit copy while a card is being edited. */
export interface SettlementCardState {
  settlement: EventSettlement
  context: EventSettlementContext
  calculation: SettlementResult
  /** The card is being edited. */
  editing: boolean
  /** Editing may start (permission, not final). */
  canStartEdit: boolean
  saving: boolean
}

/** Only payments from or to us: what two other partners pay each other never passes through our books. */
export function isTransferTracked(transfer: Pick<EventSettlementTransfer, 'from_key' | 'to_key'>, selfKey: string | null) {
  return transfer.from_key === selfKey || transfer.to_key === selfKey
}

export function isTransferOpen(
  transfer: Pick<EventSettlementTransfer, 'settled_on' | 'bank_position_id' | 'from_key' | 'to_key'>,
  selfKey: string | null,
) {
  if (!isTransferTracked(transfer, selfKey)) return false
  return !isTransferFrozen(transfer)
}

/** How it is paid: the method itself, or for one that may be paid either way how it was paid in the end. */
export function paidMethod(transfer: Pick<EventSettlementTransfer, 'method' | 'bank_position_id' | 'settled_on'>): EventSettlementTransferMethod {
  if (transfer.method !== 'any') return transfer.method
  if (transfer.bank_position_id) return 'bank'
  return transfer.settled_on ? 'cash' : 'any'
}

/** A paid / handed-over transfer may not be changed in the editor any more. */
export function isTransferFrozen(transfer: Pick<EventSettlementTransfer, 'bank_position_id' | 'settled_on'>) {
  return Boolean(transfer.bank_position_id || transfer.settled_on)
}

/** What the "record cash handover" dialog sends (settled_on null = not handed over yet). */
export interface SettleTransferPayload {
  settled_on: string | null
  settled_by: number | null
  cash_booking: EventSettlementCashBooking
  register_number: number | null
}
