import type { LocalDate } from '~/shared/time'
import type { AttachmentItem, AttachmentSelection } from '~/types/attachment'

export type EventSettlementStatus = 'draft' | 'final'
export type EventSettlementRevenueKind = 'item' | 'donation' | 'deposit' | 'other'
export type EventSettlementRevenueSource = 'register' | 'manual'
export type EventSettlementPayment = 'cash' | 'card' | 'mixed'
/** `any`: cash or bank, whichever suits; how it was paid shows once it is settled. */
export type EventSettlementTransferMethod = 'bank' | 'cash' | 'any'
/** Cash (or `any`) only: `handover` = no effect on our registers, `register` = leaves/enters one of our registers. */
export type EventSettlementCashBooking = 'handover' | 'register'

export const EVENT_SETTLEMENT_REVENUE_KINDS: EventSettlementRevenueKind[] = ['item', 'donation', 'deposit', 'other']
export const EVENT_SETTLEMENT_PAYMENTS: EventSettlementPayment[] = ['cash', 'card', 'mixed']

/** A company as the settlement's partner picker needs it: no address, bank or contact data. */
export interface EventSettlementCompany {
  id: number
  name: string
}

export interface EventSettlementCostLine {
  id: number | null
  description: string
  amount: number
  document_missing: boolean
  /** Uploaded partner receipts (file_attachments, entity_type 'event_settlement_cost'). */
  attachments: AttachmentSelection
  attachment_items?: AttachmentItem[]
}

/**
 * A partner of the settlement. `key` identifies it inside one request/response: the id as a string
 * for saved partners, any client-chosen `new-â€¦` string for new ones (transfers refer to it).
 */
export interface EventSettlementPartner {
  id: number | null
  key: string
  is_self: boolean
  company_id: number | null
  company_name: string | null
  label: string
  profit_share_pct: number
  holds_card: number
  holds_cash: number
  retained_stock: number
  /** Partners other than us only; our costs come live from the receipts. */
  cost_lines: EventSettlementCostLine[]
}

export interface EventSettlementRevenueLine {
  id: number | null
  kind: EventSettlementRevenueKind
  source: EventSettlementRevenueSource
  source_key: string | null
  name: string
  quantity: number | null
  unit_price: number | null
  amount: number
  /** The till's latest value for a `register` line; differs from `amount` â‡’ changed by hand. */
  imported_amount: number | null
  payment: EventSettlementPayment | null
  /** The last import changed the till value of a line that was edited by hand. */
  register_conflict: boolean
  /** The item is no longer in the till's figures. */
  register_missing: boolean
}

export interface EventSettlementTransfer {
  id: number | null
  from_key: string
  to_key: string
  amount: number
  method: EventSettlementTransferMethod
  cash_booking: EventSettlementCashBooking | null
  register_number: number | null
  settled_on: LocalDate | null
  settled_by: number | null
  settled_by_name?: string | null
  is_suggested: boolean
  /** Bank position that pays it (read-only). */
  bank_position_id?: number | null
  bank_statement_id?: number | null
}

/** One of our receipts on the event's cost centres (read-only, live). */
export interface EventSettlementOwnReceipt {
  receipt_id: number
  receipt_date: string
  receipt_number: string | null
  company_name: string | null
  status: string
  /** Share of the receipt on the event's cost centres. */
  amount: number
}

export interface EventSettlement {
  id: number
  event_id: number
  status: EventSettlementStatus
  issued_by_key: string | null
  settlement_date: LocalDate
  register_imported_at: string | null
  notes: string | null
  finalized_at: string | null
  finalized_by_name: string | null
  /** Our own costs at finalizing, to warn when receipts changed since. */
  finalized_own_costs: number | null
  partners: EventSettlementPartner[]
  revenue_lines: EventSettlementRevenueLine[]
  transfers: EventSettlementTransfer[]
  /** The partner's original settlement document, when a partner wrote it (entity_type 'event_settlement'). */
  attachments: AttachmentSelection
  attachment_items?: AttachmentItem[]
}

export interface SaveEventSettlementBody {
  issued_by_key: string | null
  settlement_date: string
  notes: string | null
  partners: EventSettlementPartner[]
  revenue_lines: EventSettlementRevenueLine[]
  transfers: EventSettlementTransfer[]
  attachments: AttachmentSelection
}

export interface EventSettlementBookedByUs {
  revenue: number
  costs: number
}

/** `booked_by_us.revenue` by where it is booked. */
export interface EventSettlementRevenueSources {
  /** Cash counts of the event. */
  cash: number
  /** Event positions on bank statements. */
  bank: number
  /** Open and paid invoices on the event's cost centres. */
  invoices: number
}

/** What the GET returns besides the settlement itself. */
export interface EventSettlementContext {
  event: { id: number, name: string, starts_at: string, ends_at: string, is_joint_event: boolean, cost_centres: Array<{ cost_centre_id: number, code: string, name: string, sphere_name: string, allocation_percentage: number }> }
  own_receipts: EventSettlementOwnReceipt[]
  own_costs: number
  booked_by_us: EventSettlementBookedByUs
  booked_revenue_sources: EventSettlementRevenueSources
  /** Final, but our receipts changed since finalizing: the difference (now âˆ’ then). */
  own_costs_changed_by: number | null
  locked: boolean
  can_import_register: boolean
  /** Card fees reported by the last till import, as a check against our receipts. */
  register_card_fees: number | null
  /** Registers that have been counted at least once (for cash transfers booked through a register). */
  register_numbers: number[]
  /** Registers counted for this event: its cash takings are in our books there. */
  event_register_numbers: number[]
  /** Our association's short name: the label of our partner row in a new settlement. */
  self_label: string
}
