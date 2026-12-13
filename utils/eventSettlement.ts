/**
 * Partner settlement of a joint event (Gemeinschaftsveranstaltung) — pure, no clock, no DB.
 * Shared by the server (save, finalize, analysis, PDF) and the editor's live preview.
 *
 * Every partner bears costs and earns profit in proportion to its share: it is entitled to its
 * profit share plus its own costs, and whatever it holds beyond that it pays to the others.
 * All amounts are computed in cents.
 */

import type { EventSettlement, EventSettlementBookedByUs, EventSettlementPartner, EventSettlementTransferMethod } from '~/types/eventSettlement'

export interface SettlementCalcPartner {
  key: string
  isSelf: boolean
  label: string
  profitSharePct: number
  holdsCard: number
  holdsCash: number
  retainedStock: number
  /** Partners other than us: Σ of their cost lines. Ignored for us (see `ownCosts`). */
  costLines: number[]
}

export interface SettlementCalcTransfer {
  fromKey: string
  toKey: string
  amount: number
  method: EventSettlementTransferMethod
  isSuggested: boolean
}

export interface SettlementCalcInput {
  partners: SettlementCalcPartner[]
  revenueLines: number[]
  /** Our receipt positions on the event's cost centres, as settled with the partners. */
  ownCosts: number
  /**
   * Our receipts now minus `ownCosts`: what changed after finalizing. The partners never paid their
   * part of it, so it stays with us in full until the settlement is reopened.
   */
  unsettledCosts?: number
  transfers: SettlementCalcTransfer[]
  /** What our books already hold for the event; enables the adjustments. */
  bookedByUs?: { revenue: number, costs: number } | null
}

export interface SettlementPartnerResult {
  key: string
  isSelf: boolean
  label: string
  profitSharePct: number
  /** Costs before retained stock. */
  grossCosts: number
  retainedStock: number
  /** Costs that count: gross − retained stock. */
  costs: number
  profitShare: number
  entitled: number
  held: number
  /** held − entitled: > 0 pays, < 0 receives. */
  balance: number
  /** Balance left after the transfers (must be 0 to finalize). */
  remaining: number
}

export type SettlementIssueCode =
  | 'sharesNot100'
  | 'selfMissing'
  | 'selfDuplicate'
  | 'heldMismatch'
  | 'unbalanced'
  | 'transferInvalid'
  | 'noPartners'

export interface SettlementIssue {
  code: SettlementIssueCode
  /** blocks finalizing */
  blocking: boolean
  amount?: number
}

export interface SettlementOwnView {
  shareRevenue: number
  /** Our share of the shared costs. */
  shareCosts: number
  /** Goods we kept: no shared cost, so we bear them alone, on top of the share. */
  retainedStock: number
  /** Receipts changed after finalizing: ours alone as well (see `unsettledCosts`). */
  unsettledCosts: number
  /** What the event leaves us with: profit share − retained stock − unsettled costs. */
  result: number
  revenueAdjustment: number | null
  costAdjustment: number | null
}

export interface SettlementResult {
  sharedRevenue: number
  sharedCosts: number
  profit: number
  totalHeld: number
  partners: SettlementPartnerResult[]
  suggestedTransfers: SettlementCalcTransfer[]
  issues: SettlementIssue[]
  own: SettlementOwnView | null
}

/**
 * Maps a stored/edited settlement onto the calculation's input. `liveOwnCosts` are our receipts as
 * they are now; a final settlement keeps calculating with the costs it was finalized with.
 */
export function settlementCalcInput(
  settlement: Pick<EventSettlement, 'partners' | 'revenue_lines' | 'transfers' | 'status' | 'finalized_own_costs'>,
  liveOwnCosts: number,
  bookedByUs: EventSettlementBookedByUs | null,
): SettlementCalcInput {
  const ownCosts = settlement.status === 'final' && settlement.finalized_own_costs !== null
    ? settlement.finalized_own_costs
    : liveOwnCosts
  return {
    partners: settlement.partners.map(p => ({
      key: p.key,
      isSelf: p.is_self,
      label: p.label,
      profitSharePct: p.profit_share_pct,
      holdsCard: p.holds_card,
      holdsCash: p.holds_cash,
      retainedStock: p.retained_stock,
      costLines: p.cost_lines.map(line => line.amount),
    })),
    revenueLines: settlement.revenue_lines.map(line => line.amount),
    ownCosts,
    unsettledCosts: fromCents(toCents(liveOwnCosts) - toCents(ownCosts)),
    transfers: settlement.transfers.map(t => ({
      fromKey: t.from_key,
      toKey: t.to_key,
      amount: t.amount,
      method: t.method,
      isSuggested: t.is_suggested,
    })),
    bookedByUs,
  }
}

export function toCents(value: number) {
  return Math.round((Number(value) || 0) * 100)
}

export function fromCents(cents: number) {
  return cents / 100
}

/**
 * A revenue line's total: quantity × unit price once both are set (a discount is a line of its
 * own, never a total that differs from them), otherwise the amount entered.
 */
export function revenueLineAmount(line: { quantity: number | null, unit_price: number | null, amount: number }) {
  if (line.quantity === null || line.unit_price === null) return line.amount
  return fromCents(Math.round(line.quantity * line.unit_price * 100))
}

/**
 * The partners in the order their costs are listed and numbered everywhere (tab, PDF, appendix):
 * we first, then the others. Within a partner the costs come sorted by amount, largest first.
 */
export function settlementCostGroups(partners: EventSettlementPartner[]): Array<{ partner: EventSettlementPartner, number: number }> {
  return [...partners.filter(p => p.is_self), ...partners.filter(p => !p.is_self)]
    .map((partner, index) => ({ partner, number: index + 1 }))
}

/** Number of a cost, e.g. "2.1"; its document in the PDF's appendix carries the same one. */
export function settlementCostNumber(groupNumber: number, index: number) {
  return `${groupNumber}.${index + 1}`
}

/**
 * Splits `totalCents` by the given percentages so the parts add up to the cent: everyone gets the
 * floor of their exact part, the remaining cents go to the largest remainders (ties: list order).
 * A negative total is split as its absolute value and negated.
 */
export function largestRemainder(totalCents: number, percentages: number[]): number[] {
  if (!percentages.length) return []
  const sign = totalCents < 0 ? -1 : 1
  const total = Math.abs(totalCents)
  const pctSum = percentages.reduce((sum, pct) => sum + Math.max(0, pct), 0)
  if (pctSum <= 0) return percentages.map(() => 0)

  // Distribute over the actual sum, so shares that don't add up to 100 % still split everything.
  // Exact parts in 1/10000 of a cent to keep floating point out of the floor.
  const exact = percentages.map(pct => Math.max(0, pct) * total / pctSum)
  const floors = exact.map(value => Math.floor(value + 1e-9))
  let left = total - floors.reduce((sum, value) => sum + value, 0)
  const order = exact
    .map((value, index) => ({ index, remainder: value - floors[index]! }))
    .sort((a, b) => (b.remainder - a.remainder) || (a.index - b.index))
  for (const entry of order) {
    if (left <= 0) break
    floors[entry.index]! += 1
    left -= 1
  }
  return floors.map(value => sign * value)
}

/**
 * Transfers that settle the remaining balances.
 *
 * 1. Partners holding card money (it is in a bank account) pay their surplus by bank to the partner
 *    holding the most cash — that one pays everybody out of the cash box, as in practice.
 * 2. Then the largest payer is matched with the largest receiver until nothing is left.
 *
 * The method follows from where the event's money is: whoever can pay the amount out of the event's
 * cash pays cash, out of card money (or what reached their account in step 1) by bank. Whoever
 * doesn't have it from the event pays out of their own pocket, so how is up to them (`any`).
 */
export function suggestTransfers(
  partners: Array<{ key: string, remainingCents: number, holdsCardCents: number, holdsCashCents: number }>,
): SettlementCalcTransfer[] {
  const remaining = new Map(partners.map(p => [p.key, p.remainingCents]))
  const transfers: Array<{ fromKey: string, toKey: string, cents: number, method: EventSettlementTransferMethod }> = []
  // The event's money each partner still has: in the cash box and on the bank account.
  const cashLeft = new Map(partners.map(p => [p.key, Math.max(0, p.holdsCashCents)]))
  const bankLeft = new Map(partners.map(p => [p.key, Math.max(0, p.holdsCardCents)]))

  const cashHub = [...partners]
    .filter(p => p.holdsCashCents > 0)
    .sort((a, b) => b.holdsCashCents - a.holdsCashCents)[0] ?? null

  if (cashHub) {
    for (const partner of partners) {
      if (partner.key === cashHub.key || partner.holdsCardCents <= 0) continue
      const surplus = remaining.get(partner.key)!
      if (surplus <= 0) continue
      const cents = Math.min(surplus, partner.holdsCardCents)
      transfers.push({ fromKey: partner.key, toKey: cashHub.key, cents, method: 'bank' })
      remaining.set(partner.key, surplus - cents)
      remaining.set(cashHub.key, remaining.get(cashHub.key)! + cents)
      bankLeft.set(partner.key, bankLeft.get(partner.key)! - cents)
      bankLeft.set(cashHub.key, bankLeft.get(cashHub.key)! + cents)
    }
  }

  // Greedy matching; bounded by the number of partners (each step settles one side completely).
  for (let guard = 0; guard < partners.length * partners.length + 1; guard++) {
    const payers = [...remaining.entries()].filter(([, cents]) => cents > 0).sort((a, b) => b[1] - a[1])
    const receivers = [...remaining.entries()].filter(([, cents]) => cents < 0).sort((a, b) => a[1] - b[1])
    if (!payers.length || !receivers.length) break
    const [payerKey, payerCents] = payers[0]!
    const [receiverKey, receiverCents] = receivers[0]!
    const cents = Math.min(payerCents, -receiverCents)
    const pot = cashLeft.get(payerKey)! >= cents ? cashLeft : bankLeft.get(payerKey)! >= cents ? bankLeft : null
    pot?.set(payerKey, pot.get(payerKey)! - cents)
    transfers.push({ fromKey: payerKey, toKey: receiverKey, cents, method: pot === cashLeft ? 'cash' : pot === bankLeft ? 'bank' : 'any' })
    remaining.set(payerKey, payerCents - cents)
    remaining.set(receiverKey, receiverCents + cents)
  }

  // Merge transfers between the same pair and method (step 1 and 2 may both produce one). What can
  // be paid either way joins the payment that is made anyway.
  const merged = new Map<string, { fromKey: string, toKey: string, cents: number, method: EventSettlementTransferMethod }>()
  for (const transfer of transfers) {
    const pair = `${transfer.fromKey}>${transfer.toKey}`
    const id = transfer.method === 'any' && merged.has(`${pair}>bank`) ? `${pair}>bank` : `${pair}>${transfer.method}`
    const existing = merged.get(id)
    if (existing) existing.cents += transfer.cents
    else merged.set(id, { ...transfer })
  }

  return [...merged.values()]
    .filter(transfer => transfer.cents > 0)
    .map(transfer => ({
      fromKey: transfer.fromKey,
      toKey: transfer.toKey,
      amount: fromCents(transfer.cents),
      method: transfer.method,
      isSuggested: true,
    }))
}

export function calculateSettlement(input: SettlementCalcInput): SettlementResult {
  const issues: SettlementIssue[] = []
  const partners = input.partners

  if (!partners.length) issues.push({ code: 'noPartners', blocking: true })

  const selfCount = partners.filter(p => p.isSelf).length
  if (selfCount === 0) issues.push({ code: 'selfMissing', blocking: true })
  if (selfCount > 1) issues.push({ code: 'selfDuplicate', blocking: true })

  const pctSum = partners.reduce((sum, p) => sum + (Number(p.profitSharePct) || 0), 0)
  if (partners.length && Math.abs(pctSum - 100) > 0.001) {
    issues.push({ code: 'sharesNot100', blocking: true, amount: Math.round(pctSum * 100) / 100 })
  }

  const ownCostsCents = toCents(input.ownCosts)
  const sharedRevenueCents = input.revenueLines.reduce((sum, amount) => sum + toCents(amount), 0)

  const partnerCosts = partners.map((p) => {
    const gross = p.isSelf ? ownCostsCents : p.costLines.reduce((sum, amount) => sum + toCents(amount), 0)
    const retained = toCents(p.retainedStock)
    return { gross, retained, net: gross - retained }
  })
  const sharedCostsCents = partnerCosts.reduce((sum, c) => sum + c.net, 0)
  const profitCents = sharedRevenueCents - sharedCostsCents
  const percentages = partners.map(p => Number(p.profitSharePct) || 0)
  const profitShares = largestRemainder(profitCents, percentages)

  const keys = new Set(partners.map(p => p.key))
  const outgoing = new Map<string, number>()
  const incoming = new Map<string, number>()
  for (const transfer of input.transfers) {
    const cents = toCents(transfer.amount)
    if (!keys.has(transfer.fromKey) || !keys.has(transfer.toKey) || transfer.fromKey === transfer.toKey || cents <= 0) {
      issues.push({ code: 'transferInvalid', blocking: true })
      continue
    }
    outgoing.set(transfer.fromKey, (outgoing.get(transfer.fromKey) ?? 0) + cents)
    incoming.set(transfer.toKey, (incoming.get(transfer.toKey) ?? 0) + cents)
  }

  let totalHeldCents = 0
  const results: SettlementPartnerResult[] = partners.map((p, index) => {
    const costs = partnerCosts[index]!
    const profitShare = profitShares[index] ?? 0
    const entitled = profitShare + costs.net
    const held = toCents(p.holdsCard) + toCents(p.holdsCash)
    totalHeldCents += held
    const balance = held - entitled
    const remaining = balance - (outgoing.get(p.key) ?? 0) + (incoming.get(p.key) ?? 0)
    return {
      key: p.key,
      isSelf: p.isSelf,
      label: p.label,
      profitSharePct: Number(p.profitSharePct) || 0,
      grossCosts: fromCents(costs.gross),
      retainedStock: fromCents(costs.retained),
      costs: fromCents(costs.net),
      profitShare: fromCents(profitShare),
      entitled: fromCents(entitled),
      held: fromCents(held),
      balance: fromCents(balance),
      remaining: fromCents(remaining),
    }
  })

  if (partners.length && totalHeldCents !== sharedRevenueCents) {
    issues.push({ code: 'heldMismatch', blocking: false, amount: fromCents(totalHeldCents - sharedRevenueCents) })
  }

  const remainingCents = results.map(r => toCents(r.remaining))
  if (remainingCents.some(cents => cents !== 0)) {
    issues.push({
      code: 'unbalanced',
      blocking: true,
      amount: fromCents(remainingCents.filter(cents => cents > 0).reduce((sum, cents) => sum + cents, 0)),
    })
  }

  // Suggestions settle what the hand-made (kept) transfers leave open.
  const keptOut = new Map<string, number>()
  const keptIn = new Map<string, number>()
  for (const transfer of input.transfers) {
    if (transfer.isSuggested) continue
    const cents = toCents(transfer.amount)
    if (!keys.has(transfer.fromKey) || !keys.has(transfer.toKey) || transfer.fromKey === transfer.toKey || cents <= 0) continue
    keptOut.set(transfer.fromKey, (keptOut.get(transfer.fromKey) ?? 0) + cents)
    keptIn.set(transfer.toKey, (keptIn.get(transfer.toKey) ?? 0) + cents)
  }
  // Only when the totals can balance: with shares ≠ 100 % or held ≠ revenue, any suggestion is wrong.
  const canSuggest = !issues.some(issue => issue.code === 'sharesNot100' || issue.code === 'heldMismatch' || issue.code === 'noPartners')
  const suggestedTransfers = canSuggest
    ? suggestTransfers(partners.map((p, index) => ({
        key: p.key,
        remainingCents: toCents(results[index]!.balance) - (keptOut.get(p.key) ?? 0) + (keptIn.get(p.key) ?? 0),
        holdsCardCents: toCents(p.holdsCard),
        holdsCashCents: toCents(p.holdsCash),
      })))
    : []

  let own: SettlementOwnView | null = null
  const selfIndex = partners.findIndex(p => p.isSelf)
  if (selfIndex >= 0 && selfCount === 1) {
    const shareRevenueCents = largestRemainder(sharedRevenueCents, percentages)[selfIndex] ?? 0
    // Costs share = revenue share − profit share, so the two leave exactly our profit share.
    const shareCostsCents = shareRevenueCents - (profitShares[selfIndex] ?? 0)
    const retainedCents = partnerCosts[selfIndex]!.retained
    const unsettledCents = toCents(input.unsettledCosts ?? 0)
    const ownCostsTotalCents = shareCostsCents + retainedCents + unsettledCents
    own = {
      shareRevenue: fromCents(shareRevenueCents),
      shareCosts: fromCents(shareCostsCents),
      retainedStock: fromCents(retainedCents),
      unsettledCosts: fromCents(unsettledCents),
      result: fromCents(shareRevenueCents - ownCostsTotalCents),
      revenueAdjustment: input.bookedByUs ? fromCents(shareRevenueCents - toCents(input.bookedByUs.revenue)) : null,
      costAdjustment: input.bookedByUs ? fromCents(ownCostsTotalCents - toCents(input.bookedByUs.costs)) : null,
    }
  }

  return {
    sharedRevenue: fromCents(sharedRevenueCents),
    sharedCosts: fromCents(sharedCostsCents),
    profit: fromCents(profitCents),
    totalHeld: fromCents(totalHeldCents),
    partners: results,
    suggestedTransfers,
    issues,
    own,
  }
}

// ---------------------------------------------------------------------------
// Which period a correction belongs to
// ---------------------------------------------------------------------------

export interface DatedAmount {
  date: string
  amount: number
}

/**
 * Dates the revenue or cost adjustment of a final settlement (costs as positive amounts). Too much
 * booked (negative) = the partners' part is in our bookings, so it comes out of each of them in
 * proportion, on that booking's day: a card payout or receipt in January is corrected in January.
 * An amount we haven't booked (positive) has no booking of ours to follow: it becomes `unbooked`,
 * the event itself on its end day. The parts always add up to the adjustment, and each keeps the
 * other fields of its booking.
 */
export function spreadSettlementAdjustment<T extends DatedAmount>(adjustment: number, bookings: T[], unbooked: Omit<T, 'amount'>): T[] {
  const adjustmentCents = toCents(adjustment)
  if (adjustmentCents === 0) return []
  const bookedCents = bookings.reduce((total, booking) => total + toCents(booking.amount), 0)
  if (adjustmentCents > 0 || bookedCents <= 0) return [{ ...unbooked, amount: fromCents(adjustmentCents) } as T]

  // Rounding the running total instead of each part keeps the sum exact to the cent.
  let runningBooked = 0
  let assigned = 0
  return bookings.map((booking) => {
    runningBooked += toCents(booking.amount)
    const target = Math.round(adjustmentCents * runningBooked / bookedCents)
    const part = target - assigned
    assigned = target
    return { ...booking, amount: fromCents(part) }
  })
}

/**
 * The bookings that make up the first `settledTotal` euros, in the given order; one that crosses the
 * line is cut. Used to leave receipts added after finalizing out of the partners' correction.
 */
export function settledBookings<T extends DatedAmount>(bookings: T[], settledTotal: number): T[] {
  const limit = toCents(settledTotal)
  const result: T[] = []
  let running = 0
  for (const booking of bookings) {
    if (running >= limit) break
    const cents = Math.min(toCents(booking.amount), limit - running)
    running += cents
    result.push({ ...booking, amount: fromCents(cents) })
  }
  return result
}

// ---------------------------------------------------------------------------
// Re-import of the till's figures
// ---------------------------------------------------------------------------

export interface RegisterImportLine {
  source_key: string
  kind: 'item' | 'donation' | 'deposit' | 'other'
  name: string
  quantity: number | null
  unit_price: number | null
  amount: number
  payment: 'cash' | 'card' | 'mixed' | null
}

export interface MergeableRevenueLine {
  id: number | null
  kind: 'item' | 'donation' | 'deposit' | 'other'
  source: 'register' | 'manual'
  source_key: string | null
  name: string
  quantity: number | null
  unit_price: number | null
  amount: number
  imported_amount: number | null
  payment: 'cash' | 'card' | 'mixed' | null
  register_conflict: boolean
  register_missing: boolean
}

export function isRevenueLineEdited(line: Pick<MergeableRevenueLine, 'source' | 'amount' | 'imported_amount'>) {
  return line.source === 'register' && line.imported_amount !== null && toCents(line.amount) !== toCents(line.imported_amount)
}

/**
 * Merges a fresh import into the existing lines:
 * - a line still at its imported value takes the new till figures;
 * - a line edited by hand keeps its amount; the till value is updated, and if it changed the line
 *   is flagged as a conflict ("Kasse: X € / Abrechnung: Y €");
 * - new till items are appended; items gone from the till are flagged, never deleted;
 * - manual lines are left alone.
 */
export function mergeRegisterImport<T extends MergeableRevenueLine>(
  existing: T[],
  incoming: RegisterImportLine[],
): { lines: MergeableRevenueLine[], added: number, updated: number, conflicts: number, missing: number } {
  const incomingByKey = new Map(incoming.map(line => [line.source_key, line]))
  const seen = new Set<string>()
  let updated = 0
  let conflicts = 0
  let missing = 0

  const lines: MergeableRevenueLine[] = existing.map((line) => {
    if (line.source !== 'register' || !line.source_key) return { ...line }
    const fresh = incomingByKey.get(line.source_key)
    if (!fresh) {
      if (!line.register_missing) missing += 1
      return { ...line, register_missing: true }
    }
    seen.add(line.source_key)
    if (!isRevenueLineEdited(line)) {
      const changed = toCents(line.amount) !== toCents(fresh.amount) || line.quantity !== fresh.quantity
      if (changed) updated += 1
      return {
        ...line,
        kind: fresh.kind,
        name: fresh.name,
        quantity: fresh.quantity,
        unit_price: fresh.unit_price,
        amount: fresh.amount,
        imported_amount: fresh.amount,
        payment: fresh.payment,
        register_conflict: false,
        register_missing: false,
      }
    }
    const tillChanged = toCents(line.imported_amount ?? 0) !== toCents(fresh.amount)
    if (tillChanged) conflicts += 1
    return {
      ...line,
      imported_amount: fresh.amount,
      register_conflict: line.register_conflict || tillChanged,
      register_missing: false,
    }
  })

  let added = 0
  for (const fresh of incoming) {
    if (seen.has(fresh.source_key)) continue
    added += 1
    lines.push({
      id: null,
      kind: fresh.kind,
      source: 'register',
      source_key: fresh.source_key,
      name: fresh.name,
      quantity: fresh.quantity,
      unit_price: fresh.unit_price,
      amount: fresh.amount,
      imported_amount: fresh.amount,
      payment: fresh.payment,
      register_conflict: false,
      register_missing: false,
    })
  }

  return { lines, added, updated, conflicts, missing }
}
