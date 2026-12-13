import type { InvoiceStatus } from '~/types/invoice'
import type { ReceiptStatus } from '~/types/receipt'

export interface FinanceAnalysisReceiptItem {
  id: number
  receipt_date: string
  reimbursement_submitted_at: string | null
  receipt_number: string | null
  company_name: string | null
  status: ReceiptStatus
  total_amount: number
}

export interface FinanceAnalysisReceiptBreakdownItem {
  group_type: 'costCentre' | 'sphere'
  group_id: number | null
  group_code: string
  group_name: string
  month_key: string
  status: ReceiptStatus
  receipt_count: number
  total_amount: number
}

export interface FinanceAnalysisInvoiceBreakdownItem {
  group_type: 'costCentre' | 'sphere'
  group_id: number | null
  group_code: string
  group_name: string
  month_key: string
  status: InvoiceStatus
  invoice_count: number
  total_amount: number
}

export interface FinanceAnalysisCostCentreSplit {
  sphere_id: number
  sphere_code: string
  sphere_name: string
  cost_centre_id: number
  code: string
  name: string
  allocation_percentage: number
}

export interface FinanceAnalysisCashCountItem {
  id: number
  event_id: number
  event_name: string
  cost_centres: FinanceAnalysisCostCentreSplit[]
  counted_before_at: string
  counted_after_at: string
  counted_by_first_name: string
  counted_by_second_name: string
  checked_by_name: string
  register_count: number
  total_before_amount: number
  total_after_amount: number
  total_difference: number
}

export interface FinanceAnalysisCashCountBreakdownItem {
  group_type: 'costCentre' | 'sphere'
  group_id: number | null
  group_code: string
  group_name: string
  month_key: string
  cash_count_count: number
  register_count: number
  total_before_amount: number
  total_after_amount: number
  total_difference: number
}

/**
 * Confirmed = a booking accepted exactly this amount; stale = a booking exists but the computed
 * difference has changed since (an earlier count or cash receipt was edited); unconfirmed = no booking.
 */
export type FinanceAnalysisCashDiscrepancyStatus = 'confirmed' | 'stale' | 'unconfirmed'

/** Where the sphere/cost centre of a difference came from, in order of precedence. */
export type FinanceAnalysisCashDiscrepancyAssignment = 'booking' | 'event' | 'default' | 'none'

/** The difference (counted − book balance) of one register at one count. */
export interface FinanceAnalysisCashDiscrepancyRegister {
  register_number: number
  expected_amount: number
  measured_amount: number
  amount: number
}

/**
 * The net cash difference of one count: the sum over its registers. Netting per count keeps a
 * payment taken from two registers (booked against one of them) from turning into a surplus here
 * and a shortfall there — money only moved between registers.
 */
/** A bank difference: a transfer or reimbursement confirmed with another amount than expected. */
export interface FinanceAnalysisBankDiscrepancyInfo {
  bank_statement_id: number
  bank_statement_position_id: number
  statement_number: string
  account_name: string
  kind: 'transfer' | 'reimbursement'
  /** transfer: the other account; reimbursement: the member paid */
  counterparty: string
  reimbursement_id: number | null
}

export interface FinanceAnalysisCashDiscrepancyItem {
  key: string
  /** cash: a count found another amount than the books; bank: a confirmation differs from what was expected */
  source: 'cash' | 'bank'
  /** cash only */
  cash_count_id: number | null
  /** bank only */
  bank: FinanceAnalysisBankDiscrepancyInfo | null
  event_id: number | null
  event_name: string
  date: string
  /** Every register of the count with a non-zero difference, even when they cancel out. */
  registers: FinanceAnalysisCashDiscrepancyRegister[]
  expected_amount: number
  measured_amount: number
  /** Signed net: positive = surplus (Kassenüberschuss), negative = shortfall (Kassenfehlbetrag). */
  amount: number
  status: FinanceAnalysisCashDiscrepancyStatus
  assignment: FinanceAnalysisCashDiscrepancyAssignment
  cost_centres: FinanceAnalysisCostCentreSplit[]
  booked_amount: number | null
  notes: string | null
  confirmed_by_name: string | null
  confirmed_at: string | null
}

export interface FinanceAnalysisCashDiscrepancyBreakdownItem {
  group_type: 'costCentre' | 'sphere'
  group_id: number | null
  group_code: string
  group_name: string
  month_key: string
  discrepancy_count: number
  surplus_amount: number
  shortfall_amount: number
  total_amount: number
}

export type FinanceAnalysisBankPositionType = 'receipt' | 'invoice' | 'event' | 'transfer' | 'reimbursement' | 'settlement'

export interface FinanceAnalysisBankStatementPosition {
  /** Unique per row: a transfer shows up once per side (`<position id>` and `<position id>-counter`). */
  row_key: string
  id: number
  bank_statement_id: number
  /** The account this row moves (for the counter side of a transfer: the receiving/sending account) */
  account_id: number
  account_name: string
  /** transfer only: the other account */
  counter_account_id: number | null
  counter_account_name: string | null
  statement_number: string
  statement_date: string
  checked_by_name: string
  position_type: FinanceAnalysisBankPositionType
  position_date: string
  amount: number
  direction: 'in' | 'out'
  reference: string
  counterparty: string
  receipt_id: number | null
  invoice_id: number | null
  event_id: number | null
  cost_centres: FinanceAnalysisCostCentreSplit[]
  notes: string | null
}

export interface FinanceAnalysisInvoiceItem {
  id: number
  invoice_date: string
  due_date: string | null
  paid_at: string | null
  service_date: string | null
  invoice_number: string
  company_name: string | null
  status: InvoiceStatus
  total_amount: number
}

export type FinanceLiquidityRowType =
  | 'opening'
  | 'cashReceipt'
  | 'cashInvoice'
  | 'reimbursementReceipt'
  | 'bankReceipt'
  | 'bankInvoice'
  | 'bankEvent'
  | 'bankTransfer'
  | 'bankSettlement'
  | 'cashSettlement'
  | 'bankDifference'
  | 'bankStatementCheckpoint'
  | 'cashCountRegister'
  | 'cashCountRevenue'
  | 'registerCheck'
  | 'closing'

export interface FinanceLiquidityRow {
  id: string
  type: FinanceLiquidityRowType
  date: string
  pool: 'bank' | 'cash' | null
  label: string
  reference: string | null
  register_number: number | null
  /** Bank rows: the account the row moves (checkpoint: the statement's account) */
  account_name: string | null
  delta_amount: number
  bank_balance: number
  cash_balance: number
  total_balance: number
  expected_amount: number | null
  measured_amount: number | null
  discrepancy_amount: number | null
  has_discrepancy: boolean
  note: string | null
}

export interface FinanceAnalysisAccountBalance {
  account_id: number
  name: string
  archived: boolean
  before: number
  after: number
}

export interface FinanceAnalysisSummary {
  start_date: string
  end_date: string
  receipt_count: number
  receipt_total: number
  receipt_paid_count: number
  receipt_paid_total: number
  receipt_open_count: number
  receipt_open_total: number
  receipt_draft_count: number
  receipt_draft_total: number
  receipt_cancelled_count: number
  receipt_cancelled_total: number
  cash_count_count: number
  cash_count_register_total: number
  cash_count_total_difference: number
  event_bank_revenue_total: number
  event_bank_revenue_count: number
  bank_statement_count: number
  bank_position_count: number
  bank_inflow_total: number
  bank_outflow_total: number
  invoice_count: number
  invoice_total: number
  net_result: number
  /** Total money (bank + all cash registers) at the very start of the period */
  money_before: number
  /** Total money (bank + all cash registers) at the end of the period */
  money_after: number
  /** Bank account balance at the start of the period */
  bank_before: number
  /** Bank account balance at the end of the period */
  bank_after: number
  /** False when no active account exists: nothing new can be booked on a bank account */
  bank_enabled: boolean
  /** True when any account exists (archived included): bank cards, filter and sections are shown */
  bank_visible: boolean
  /** Per-account split of bank_before/bank_after (every account with a balance or still active) */
  bank_accounts: FinanceAnalysisAccountBalance[]
  /** The analysis is limited to these accounts (bank positions table and bank movement card) */
  account_filter_ids: number[]
  /** Cash pool total at the start of the period */
  cash_before: number
  /** Cash pool total at the end of the period */
  cash_after: number
  /** Signed sum of all in-period cash differences — part of net_result as "Sonstiges: Kassendifferenzen" */
  cash_discrepancy_total: number
  cash_discrepancy_count: number
  /** The share of cash_discrepancy_total nobody has confirmed yet (unconfirmed or stale) */
  cash_discrepancy_unconfirmed_total: number
  cash_discrepancy_unconfirmed_count: number
  /** Final partner settlements of joint events that ended in the period (in net_result). */
  settlement_count: number
  /** Σ revenue adjustments: our share of the shared revenue − what we booked (usually negative). */
  settlement_revenue_adjustment_total: number
  /** Σ cost adjustments: our share of the shared costs − our receipts (negative = partners bear part). */
  settlement_cost_adjustment_total: number
}

/**
 * Bridge from the net result (an accounting result: booked by date and status) to the change in
 * total money (what really moved in the period). net_result + every line = money_change, exactly.
 */
export interface FinanceAnalysisReconciliation {
  net_result: number
  /** Receipts in the result that were not paid in the period, minus receipts paid now that belong elsewhere */
  receipt_timing: number
  /** Same for invoices: booked but not (yet) received, or received for another period */
  invoice_timing: number
  /** Event revenue that moved money but is not in the result (other cost centres when filtered) */
  event_difference: number
  /** Cash differences that moved money but are not in the result (other cost centres when filtered) */
  discrepancy_difference: number
  /**
   * Partner settlements: payments moved money, the result books the adjustments instead —
   * open transfers, payments in another period, or settlements outside the selection.
   */
  settlement_difference: number
  /** First counts of a register, cash movements no register could absorb, rounding */
  other: number
  money_change: number
  has_cost_centre_filter: boolean
}

/**
 * A joint event's final settlement as the result books it: our share replaces what we booked.
 * Only the part that falls into the period: the partners' part leaves the result when our booking
 * put it in, everything else counts on the event's end day.
 */
export interface FinanceAnalysisSettlementAdjustment {
  event_id: number
  event_name: string
  date: string
  revenue_adjustment: number
  cost_adjustment: number
  share_revenue: number
  /** Everything we bear: our share, goods we kept and receipts changed after finalizing. */
  share_costs: number
  booked_revenue: number
  booked_costs: number
  cost_centres: FinanceAnalysisCostCentreSplit[]
}

/** The settlement adjustments of one cost centre or sphere and month (signed like the totals). */
export interface FinanceAnalysisSettlementBreakdownItem {
  group_type: 'costCentre' | 'sphere'
  group_id: number | null
  group_code: string
  group_name: string
  month_key: string
  revenue_adjustment: number
  cost_adjustment: number
}

/** A joint event that ended or has bookings in the period without a final settlement ("Abrechnung fehlt"). */
export interface FinanceAnalysisMissingSettlement {
  event_id: number
  event_name: string
  ends_at: string
  /** draft = started but not finalized; null = no settlement at all */
  status: 'draft' | null
}

export interface FinanceAnalysisData {
  summary: FinanceAnalysisSummary
  reconciliation: FinanceAnalysisReconciliation
  receipts: FinanceAnalysisReceiptItem[]
  receiptBreakdown: FinanceAnalysisReceiptBreakdownItem[]
  invoiceBreakdown: FinanceAnalysisInvoiceBreakdownItem[]
  cashCounts: FinanceAnalysisCashCountItem[]
  cashCountBreakdown: FinanceAnalysisCashCountBreakdownItem[]
  cashDiscrepancies: FinanceAnalysisCashDiscrepancyItem[]
  cashDiscrepancyBreakdown: FinanceAnalysisCashDiscrepancyBreakdownItem[]
  /** Bank positions in the period, limited to the account filter */
  bankStatementPositions: FinanceAnalysisBankStatementPosition[]
  /** Event positions of all accounts — the result (and its cost centre split) ignores the account filter */
  bankEventPositions: FinanceAnalysisBankStatementPosition[]
  /** Final partner settlements of joint events ending in the period: the adjustments in net_result. */
  settlementAdjustments: FinanceAnalysisSettlementAdjustment[]
  settlementBreakdown: FinanceAnalysisSettlementBreakdownItem[]
  /** Joint events that ended in the period (up to today) without a final settlement. */
  missingSettlements: FinanceAnalysisMissingSettlement[]
  invoices: FinanceAnalysisInvoiceItem[]
  liquidityRows: FinanceLiquidityRow[]
}
