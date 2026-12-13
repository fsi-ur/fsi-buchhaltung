/**
 * Helpers of the settlement tab: what is still missing, and the shortcuts of its edit forms.
 * Pure, no clock, no DB; the amounts themselves are computed in `utils/eventSettlement.ts`.
 */

import type { EventSettlement, EventSettlementCashBooking, EventSettlementRevenueLine } from '~/types/eventSettlement'
import { fromCents, largestRemainder, revenueLineAmount, toCents, type SettlementResult } from '~/utils/eventSettlement'

export type SettlementStepKey = 'partners' | 'revenue' | 'holdings' | 'costs' | 'transfers'

/**
 * `open` blocks finalizing, `hint` is worth a look but doesn't, `idle` has nothing entered (or
 * waits for another step) and is fine as it is.
 */
export type SettlementStepStatus = 'done' | 'open' | 'hint' | 'idle'

export type SettlementStepCode =
  | 'partnersDone' | 'noPartners' | 'sharesMissing' | 'sharesExceeded' | 'partnersInvalid'
  | 'revenueDone' | 'noRevenue' | 'revenueConflict'
  | 'holdingsDone' | 'noHoldings' | 'holdingsMissing' | 'holdingsExceeded' | 'holdingsNotBooked' | 'holdingsOverbooked'
  | 'costsDone' | 'noCosts' | 'noCostCentre' | 'documentsMissing'
  | 'transfersDone' | 'noTransfers' | 'transfersWaiting' | 'transfersUnbalanced' | 'transfersInvalid'

export interface SettlementStep {
  key: SettlementStepKey
  status: SettlementStepStatus
  code: SettlementStepCode
  /** Money, or percentage points for the `shares…` codes. */
  amount: number
  count: number
}

/** The tab's checklist, in the order of its sections. */
export function settlementSteps(
  settlement: Pick<EventSettlement, 'partners' | 'revenue_lines'>,
  calculation: SettlementResult,
  options: { transferCount: number, hasCostCentre: boolean, bookedDifference?: number },
): SettlementStep[] {
  const step = (
    key: SettlementStepKey,
    status: SettlementStepStatus,
    code: SettlementStepCode,
    values: { amount?: number, count?: number } = {},
  ): SettlementStep => ({ key, status, code, amount: values.amount ?? 0, count: values.count ?? 0 })
  const has = (code: string) => calculation.issues.some(issue => issue.code === code)

  function partnersStep() {
    // A row that was only just added isn't a partner yet.
    const count = settlement.partners.filter(partner => partner.is_self || partner.company_id !== null || partner.label.trim()).length
    const shareCents = settlement.partners.reduce((sum, partner) => sum + toCents(partner.profit_share_pct), 0)
    if (has('noPartners') || has('selfMissing') || has('selfDuplicate')) return step('partners', 'open', 'partnersInvalid')
    if (count < 2) return step('partners', 'open', 'noPartners')
    if (shareCents < 10000) return step('partners', 'open', 'sharesMissing', { amount: fromCents(10000 - shareCents) })
    if (shareCents > 10000) return step('partners', 'open', 'sharesExceeded', { amount: fromCents(shareCents - 10000) })
    return step('partners', 'done', 'partnersDone', { count })
  }

  function revenueStep() {
    const conflicts = settlement.revenue_lines.filter(line => line.register_conflict).length
    if (conflicts) return step('revenue', 'open', 'revenueConflict', { count: conflicts })
    if (!settlement.revenue_lines.length) return step('revenue', 'idle', 'noRevenue')
    return step('revenue', 'done', 'revenueDone', { amount: calculation.sharedRevenue })
  }

  function holdingsStep() {
    const rest = unassignedMoney(calculation)
    if (rest > 0) return step('holdings', 'open', 'holdingsMissing', { amount: rest })
    if (rest < 0) return step('holdings', 'open', 'holdingsExceeded', { amount: -rest })
    if (toCents(calculation.totalHeld) === 0) return step('holdings', 'idle', 'noHoldings')
    const difference = options.bookedDifference ?? 0
    if (difference < 0) return step('holdings', 'hint', 'holdingsNotBooked', { amount: -difference })
    if (difference > 0) return step('holdings', 'hint', 'holdingsOverbooked', { amount: difference })
    return step('holdings', 'done', 'holdingsDone', { amount: calculation.totalHeld })
  }

  function costsStep() {
    const missingDocuments = settlement.partners.reduce(
      (sum, partner) => sum + partner.cost_lines.filter(line => line.document_missing).length, 0)
    if (!options.hasCostCentre) return step('costs', 'hint', 'noCostCentre')
    if (missingDocuments) return step('costs', 'hint', 'documentsMissing', { count: missingDocuments })
    if (toCents(calculation.sharedCosts) === 0) return step('costs', 'idle', 'noCosts')
    return step('costs', 'done', 'costsDone', { amount: calculation.sharedCosts })
  }

  const partners = partnersStep()
  const holdings = holdingsStep()

  function transfersStep() {
    const unbalanced = calculation.issues.find(issue => issue.code === 'unbalanced')
    if (has('transferInvalid')) return step('transfers', 'open', 'transfersInvalid')
    // Nothing can balance before these are right, so the fix is there, not here.
    if (partners.status === 'open' || holdings.status === 'open') return step('transfers', 'idle', 'transfersWaiting')
    if (unbalanced) return step('transfers', 'open', 'transfersUnbalanced', { amount: unbalanced.amount ?? 0 })
    if (!options.transferCount) return step('transfers', 'idle', 'noTransfers')
    return step('transfers', 'done', 'transfersDone', { count: options.transferCount })
  }

  return [partners, revenueStep(), holdings, costsStep(), transfersStep()]
}

/** Revenue nobody holds yet; negative when the partners hold more than was taken in. */
export function unassignedMoney(calculation: Pick<SettlementResult, 'sharedRevenue' | 'totalHeld'>) {
  return fromCents(toCents(calculation.sharedRevenue) - toCents(calculation.totalHeld))
}

/**
 * Revenue in our books minus the money we hold by the settlement; 0 when they agree. A card payout
 * booked after the provider's fee falls short by exactly that fee, which is fine too.
 */
export function bookedHeldDifference(held: number, bookedRevenue: number, cardFees: number | null) {
  const cents = toCents(bookedRevenue) - toCents(held)
  return cents !== 0 && cents === -toCents(cardFees ?? 0) ? 0 : fromCents(cents)
}

/**
 * How a cash handover is booked unless the user says otherwise. Takings counted in one of our
 * registers are in the books there, so paying from them has to lower that register, or its next
 * count reports the payment as a loss. Cash we receive goes into a register where we keep any.
 */
export function defaultCashBooking(
  weReceive: boolean,
  registerNumbers: number[],
  eventRegisterNumbers: number[],
): { cash_booking: EventSettlementCashBooking, register_number: number | null } {
  const candidates = weReceive && !eventRegisterNumbers.length ? registerNumbers : eventRegisterNumbers
  if (!candidates.length) return { cash_booking: 'handover', register_number: null }
  return { cash_booking: 'register', register_number: candidates.length === 1 ? candidates[0]! : null }
}

/** Equal shares in percent that add up to exactly 100.00. */
export function evenShares(count: number): number[] {
  return largestRemainder(10000, Array.from({ length: count }, () => 1)).map(fromCents)
}

/**
 * What to set on a line so that its total is the till's again. The total of a line with quantity
 * and unit price is always their product, so the one that was edited has to move along; if neither
 * explains the till's total, both are cleared and the total stands on its own.
 */
export function tillValuePatch(
  line: Pick<EventSettlementRevenueLine, 'quantity' | 'unit_price' | 'amount' | 'imported_amount'>,
): Pick<EventSettlementRevenueLine, 'quantity' | 'unit_price' | 'amount'> {
  const amount = line.imported_amount ?? line.amount
  const { quantity, unit_price: unitPrice } = line
  if (quantity === null || unitPrice === null) return { quantity, unit_price: unitPrice, amount }

  const explains = (q: number, p: number) => toCents(revenueLineAmount({ quantity: q, unit_price: p, amount: 0 })) === toCents(amount)
  if (explains(quantity, unitPrice)) return { quantity, unit_price: unitPrice, amount }
  if (unitPrice !== 0) {
    const tillQuantity = Math.round(amount / unitPrice)
    if (explains(tillQuantity, unitPrice)) return { quantity: tillQuantity, unit_price: unitPrice, amount }
  }
  if (quantity !== 0) {
    const tillPrice = fromCents(Math.round(toCents(amount) / quantity))
    if (explains(quantity, tillPrice)) return { quantity, unit_price: tillPrice, amount }
  }
  return { quantity: null, unit_price: null, amount }
}

/** Leaves out rows that were added in the form but never filled in. Saved rows always stay. */
export function withoutBlankRows(settlement: EventSettlement): EventSettlement {
  const partners = settlement.partners
    .map(partner => ({
      ...partner,
      cost_lines: partner.cost_lines.filter(line =>
        line.id !== null || line.description.trim() || toCents(line.amount) !== 0 || line.attachments.fileIds.length > 0),
    }))
    .filter(partner => partner.id !== null || partner.is_self || partner.company_id !== null || partner.label.trim()
      || toCents(partner.profit_share_pct) !== 0 || toCents(partner.holds_card) !== 0 || toCents(partner.holds_cash) !== 0
      || toCents(partner.retained_stock) !== 0 || partner.cost_lines.length > 0)
  return {
    ...settlement,
    partners,
    revenue_lines: settlement.revenue_lines.filter(line =>
      line.id !== null || line.name.trim() || toCents(line.amount) !== 0 || line.quantity !== null || line.unit_price !== null),
    transfers: settlement.transfers.filter(transfer =>
      transfer.id !== null || transfer.from_key || transfer.to_key || toCents(transfer.amount) !== 0),
  }
}

/**
 * The first `limit` items plus every later one that `keep` wants shown. A list only slightly
 * longer is shown whole: hiding one or two rows isn't worth a click.
 */
export function collapseList<T>(items: T[], limit: number, keep: (item: T) => boolean = () => false): T[] {
  if (items.length <= limit + 2) return items
  return items.filter((item, index) => index < limit || keep(item))
}
