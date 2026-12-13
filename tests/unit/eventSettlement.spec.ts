import { describe, expect, it } from 'vitest'
import {
  calculateSettlement,
  largestRemainder,
  settledBookings,
  mergeRegisterImport,
  revenueLineAmount,
  spreadSettlementAdjustment,
  suggestTransfers,
  type DatedAmount,
  type MergeableRevenueLine,
  type SettlementCalcInput,
  type SettlementCalcPartner,
} from '~/utils/eventSettlement'

// PT-Party, 29.10.2026 — PäPsy's settlement ("Einnahmenbeleg PT Party"), figures as printed.
const PT_PARTY_REVENUE = [
  390, 330, 80, 475, 280, 240, 615, 220, // cocktails à 5 €
  54, 156, 196.5, 261, 7.5, // shots à 1.50 €
  2991, 18, 45, // beer à 3 €
  160, 80, 28, 36, // soft drinks à 2 € (Red Bull: 13 × 2 € printed as 36 €)
  1575, // Sojasteaksemmel
]

function partner(key: string, label: string, pct: number, extra: Partial<SettlementCalcPartner> = {}): SettlementCalcPartner {
  return { key, label, isSelf: false, profitSharePct: pct, holdsCard: 0, holdsCash: 0, retainedStock: 0, costLines: [], ...extra }
}

function ptParty(): SettlementCalcInput {
  return {
    partners: [
      partner('paepsy', 'PäPsy', 35, { holdsCash: 5936.5, costLines: [23.6, 30.98, 7.95, 70.11, 274.05] }),
      partner('medizin', 'Medizin', 12, { costLines: [1243.91] }),
      partner('chemie', 'Chemie', 12, { costLines: [471.66, 241.7, 1686.1, 914.63], retainedStock: 1866.17 }),
      partner('slk', 'SLK', 12, { costLines: [143.1, 325.75], retainedStock: 182.2 }),
      partner('krim', 'Kriminologie', 7),
      partner('fsi', 'FSi', 22, { isSelf: true, holdsCard: 2301.5 }),
    ],
    revenueLines: PT_PARTY_REVENUE,
    ownCosts: 1121.47,
    transfers: [],
    bookedByUs: { revenue: 2301.5, costs: 1121.47 },
  }
}

describe('calculateSettlement — PT-Party', () => {
  const result = calculateSettlement(ptParty())
  const byKey = Object.fromEntries(result.partners.map(p => [p.key, p]))

  it('reproduces revenue, costs and profit of the document', () => {
    expect(result.sharedRevenue).toBe(8238)
    expect(result.sharedCosts).toBe(4506.64)
    expect(result.profit).toBe(3731.36)
    expect(result.totalHeld).toBe(8238)
  })

  it('reproduces the costs per partner, retained stock deducted', () => {
    expect(byKey.paepsy!.costs).toBe(406.69)
    expect(byKey.medizin!.costs).toBe(1243.91)
    expect(byKey.chemie!.grossCosts).toBe(3314.09)
    expect(byKey.chemie!.costs).toBe(1447.92)
    expect(byKey.slk!.grossCosts).toBe(468.85)
    expect(byKey.slk!.costs).toBe(286.65)
    expect(byKey.krim!.costs).toBe(0)
    expect(byKey.fsi!.costs).toBe(1121.47)
  })

  it('reproduces the distribution table', () => {
    expect(result.partners.map(p => [p.key, p.profitShare, p.entitled])).toEqual([
      ['paepsy', 1305.98, 1712.67],
      ['medizin', 447.76, 1691.67],
      ['chemie', 447.76, 1895.68],
      ['slk', 447.76, 734.41],
      ['krim', 261.2, 261.2],
      ['fsi', 820.9, 1942.37],
    ])
  })

  it('suggests: FSi pays 359.13 € by bank to PäPsy, PäPsy pays the rest in cash', () => {
    expect(result.suggestedTransfers).toEqual([
      { fromKey: 'fsi', toKey: 'paepsy', amount: 359.13, method: 'bank', isSuggested: true },
      { fromKey: 'paepsy', toKey: 'chemie', amount: 1895.68, method: 'cash', isSuggested: true },
      { fromKey: 'paepsy', toKey: 'medizin', amount: 1691.67, method: 'cash', isSuggested: true },
      { fromKey: 'paepsy', toKey: 'slk', amount: 734.41, method: 'cash', isSuggested: true },
      { fromKey: 'paepsy', toKey: 'krim', amount: 261.2, method: 'cash', isSuggested: true },
    ])
  })

  it('is unbalanced without transfers and balanced with the suggested ones', () => {
    expect(result.issues.map(issue => issue.code)).toEqual(['unbalanced'])
    const settled = calculateSettlement({ ...ptParty(), transfers: result.suggestedTransfers })
    expect(settled.issues).toEqual([])
    expect(settled.partners.every(p => p.remaining === 0)).toBe(true)
  })

  it('gives our share and the adjustments of § 3', () => {
    expect(result.own).toEqual({
      shareRevenue: 1812.36,
      shareCosts: 991.46,
      retainedStock: 0,
      unsettledCosts: 0,
      result: 820.9,
      revenueAdjustment: -489.14,
      costAdjustment: -130.01,
    })
    // Effect on the result = the transfer.
    expect(Math.round((result.own!.revenueAdjustment! - result.own!.costAdjustment!) * 100) / 100).toBe(-359.13)
  })
})

describe('what we bear alone', () => {
  it('adds the goods we kept to our costs', () => {
    const input = ptParty()
    input.partners[5]!.retainedStock = 100
    const { own, partners } = calculateSettlement(input)
    expect(own!.retainedStock).toBe(100)
    expect(own!.result).toBe(Math.round((partners[5]!.profitShare - 100) * 100) / 100)
    expect(own!.costAdjustment).toBe(Math.round((own!.shareCosts + 100 - 1121.47) * 100) / 100)
  })

  it('leaves the correction alone when receipts change after finalizing', () => {
    const before = calculateSettlement(ptParty()).own!
    const after = calculateSettlement({ ...ptParty(), unsettledCosts: 50, bookedByUs: { revenue: 2301.5, costs: 1171.47 } }).own!
    expect(after.costAdjustment).toBe(before.costAdjustment)
    expect(after.result).toBe(Math.round((before.result - 50) * 100) / 100)
  })
})

describe('settledBookings', () => {
  it('keeps the first bookings up to the settled total', () => {
    const bookings = [200, 100, 50].map((amount, index) => ({ date: `2026-12-0${index + 1}`, amount }))
    expect(settledBookings(bookings, 350)).toEqual(bookings)
    expect(settledBookings(bookings, 200)).toEqual([bookings[0]])
    expect(settledBookings(bookings, 250).map(booking => booking.amount)).toEqual([200, 50])
    expect(settledBookings(bookings, 0)).toEqual([])
  })
})

describe('largestRemainder', () => {
  it('adds up to the cent', () => {
    const parts = largestRemainder(100, [33.33, 33.33, 33.34])
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100)
    expect(parts).toEqual([33, 33, 34])
  })

  it('gives leftover cents to the largest remainders, ties in list order', () => {
    expect(largestRemainder(10, [50, 50, 0])).toEqual([5, 5, 0])
    expect(largestRemainder(1, [50, 50])).toEqual([1, 0])
  })

  it('splits a loss symmetrically', () => {
    expect(largestRemainder(-100, [33.33, 33.33, 33.34])).toEqual([-33, -33, -34])
  })
})

describe('suggestTransfers', () => {
  it('lets the card holder pay by bank to the cash holder first', () => {
    const transfers = suggestTransfers([
      { key: 'a', remainingCents: 500, holdsCardCents: 1000, holdsCashCents: 0 },
      { key: 'b', remainingCents: 0, holdsCardCents: 0, holdsCashCents: 2000 },
      { key: 'c', remainingCents: -500, holdsCardCents: 0, holdsCashCents: 0 },
    ])
    expect(transfers).toEqual([
      { fromKey: 'a', toKey: 'b', amount: 5, method: 'bank', isSuggested: true },
      { fromKey: 'b', toKey: 'c', amount: 5, method: 'cash', isSuggested: true },
    ])
  })

  it('pays by bank when nobody holds cash', () => {
    expect(suggestTransfers([
      { key: 'a', remainingCents: 300, holdsCardCents: 300, holdsCashCents: 0 },
      { key: 'b', remainingCents: -300, holdsCardCents: 0, holdsCashCents: 0 },
    ])).toEqual([{ fromKey: 'a', toKey: 'b', amount: 3, method: 'bank', isSuggested: true }])
  })

  it('leaves the method open for a payer who does not have the money from the event', () => {
    expect(suggestTransfers([
      { key: 'a', remainingCents: 300, holdsCardCents: 0, holdsCashCents: 0 },
      { key: 'b', remainingCents: -300, holdsCardCents: 0, holdsCashCents: 0 },
    ])).toEqual([{ fromKey: 'a', toKey: 'b', amount: 3, method: 'any', isSuggested: true }])
  })

  it('leaves the method open when the cash on hand does not cover the payment', () => {
    expect(suggestTransfers([
      { key: 'a', remainingCents: 300, holdsCardCents: 0, holdsCashCents: 100 },
      { key: 'b', remainingCents: -300, holdsCardCents: 0, holdsCashCents: 0 },
    ])).toEqual([{ fromKey: 'a', toKey: 'b', amount: 3, method: 'any', isSuggested: true }])
  })

  it('makes one bank payment when only part of it is card money', () => {
    expect(suggestTransfers([
      { key: 'a', remainingCents: 500, holdsCardCents: 300, holdsCashCents: 0 },
      { key: 'b', remainingCents: -500, holdsCardCents: 0, holdsCashCents: 50 },
    ])).toEqual([{ fromKey: 'a', toKey: 'b', amount: 5, method: 'bank', isSuggested: true }])
  })

  it('keeps hand-edited transfers and only suggests what they leave open', () => {
    const input = ptParty()
    input.transfers = [{ fromKey: 'fsi', toKey: 'krim', amount: 261.2, method: 'bank', isSuggested: false }]
    const result = calculateSettlement(input)
    expect(result.suggestedTransfers).toContainEqual({ fromKey: 'fsi', toKey: 'paepsy', amount: 97.93, method: 'bank', isSuggested: true })
    expect(result.suggestedTransfers.some(t => t.toKey === 'krim')).toBe(false)
    const settled = calculateSettlement({ ...input, transfers: [...input.transfers, ...result.suggestedTransfers] })
    expect(settled.partners.every(p => p.remaining === 0)).toBe(true)
  })
})

describe('validation', () => {
  it('reports shares that do not add up to 100 % and suggests nothing', () => {
    const input = ptParty()
    input.partners[0]!.profitSharePct = 30
    const result = calculateSettlement(input)
    expect(result.issues).toContainEqual({ code: 'sharesNot100', blocking: true, amount: 95 })
    expect(result.suggestedTransfers).toEqual([])
  })

  it('reports a missing or duplicate self partner', () => {
    const input = ptParty()
    input.partners[5]!.isSelf = false
    expect(calculateSettlement(input).issues.map(i => i.code)).toContain('selfMissing')
    input.partners[5]!.isSelf = true
    input.partners[0]!.isSelf = true
    expect(calculateSettlement(input).issues.map(i => i.code)).toContain('selfDuplicate')
  })

  it('warns when the held money differs from the revenue', () => {
    const input = ptParty()
    input.partners[0]!.holdsCash = 5900
    expect(calculateSettlement(input).issues).toContainEqual({ code: 'heldMismatch', blocking: false, amount: -36.5 })
  })

  it('rejects transfers to oneself or with a non-positive amount', () => {
    const input = ptParty()
    input.transfers = [{ fromKey: 'fsi', toKey: 'fsi', amount: 1, method: 'bank', isSuggested: false }]
    expect(calculateSettlement(input).issues.map(i => i.code)).toContain('transferInvalid')
  })
})

describe('mergeRegisterImport', () => {
  function line(key: string, amount: number, imported: number | null = amount, extra: Partial<MergeableRevenueLine> = {}): MergeableRevenueLine {
    return {
      id: 1, kind: 'item', source: 'register', source_key: key, name: key, quantity: 1, unit_price: amount,
      amount, imported_amount: imported, payment: null, register_conflict: false, register_missing: false, ...extra,
    }
  }
  const fresh = (key: string, amount: number) => ({ source_key: key, kind: 'item' as const, name: key, quantity: 2, unit_price: null, amount, payment: null })

  it('updates untouched lines, keeps edited ones, flags missing ones and appends new ones', () => {
    const result = mergeRegisterImport(
      [line('beer', 100), line('wine', 80, 50), line('gone', 10), line('manual', 5, null, { source: 'manual', source_key: null })],
      [fresh('beer', 120), fresh('wine', 60), fresh('new', 7)],
    )
    const byName = Object.fromEntries(result.lines.map(l => [l.name, l]))
    expect(byName.beer).toMatchObject({ amount: 120, imported_amount: 120, quantity: 2, register_conflict: false })
    expect(byName.wine).toMatchObject({ amount: 80, imported_amount: 60, register_conflict: true })
    expect(byName.gone).toMatchObject({ amount: 10, register_missing: true })
    expect(byName.manual).toMatchObject({ amount: 5, source: 'manual' })
    expect(byName.new).toMatchObject({ id: null, amount: 7, source: 'register' })
    expect(result).toMatchObject({ added: 1, updated: 1, conflicts: 1, missing: 1 })
  })

  it('does not flag an edited line whose till value did not change', () => {
    const result = mergeRegisterImport([line('wine', 80, 50)], [fresh('wine', 50)])
    expect(result.lines[0]).toMatchObject({ amount: 80, register_conflict: false })
    expect(result.conflicts).toBe(0)
  })
})

describe('spreadSettlementAdjustment', () => {
  const december = { date: '2026-12-12', amount: 600 }
  const january = { date: '2027-01-08', amount: 1400 }

  it("takes the partners' part out of each booking on its own day", () => {
    expect(spreadSettlementAdjustment(-1000, [december, january], { date: '2026-12-13' })).toEqual([
      { date: '2026-12-12', amount: -300 },
      { date: '2027-01-08', amount: -700 },
    ])
  })

  it('adds up to the cent, also with a refund among the bookings', () => {
    const parts = spreadSettlementAdjustment(-100, [
      { date: '2026-12-12', amount: 100 }, { date: '2026-12-20', amount: -10 }, { date: '2027-01-08', amount: 210 },
    ], { date: '2026-12-12' })
    expect(parts.map(part => part.amount)).toEqual([-33.33, 3.33, -70])
    const thirds = spreadSettlementAdjustment(-100, [1, 2, 3].map(day => ({ date: `2026-12-0${day}`, amount: 50 })), { date: '2026-12-01' })
    expect(thirds.reduce((total, part) => total + Math.round(part.amount * 100), 0)).toBe(-10000)
  })

  it('keeps what we have not booked on the day of the event', () => {
    expect(spreadSettlementAdjustment(400, [january], { date: '2026-12-13' })).toEqual([{ date: '2026-12-13', amount: 400 }])
    expect(spreadSettlementAdjustment(400, [] as DatedAmount[], { date: '2026-12-13' })).toEqual([{ date: '2026-12-13', amount: 400 }])
    expect(spreadSettlementAdjustment(0, [january], { date: '2026-12-13' })).toEqual([])
  })
})

describe('revenueLineAmount', () => {
  it('is quantity × unit price once both are set, whatever amount was sent', () => {
    expect(revenueLineAmount({ quantity: 997, unit_price: 3, amount: 2500 })).toBe(2991)
    expect(revenueLineAmount({ quantity: 3, unit_price: 0.1, amount: 0 })).toBe(0.3)
    expect(revenueLineAmount({ quantity: 2, unit_price: -1.5, amount: 0 })).toBe(-3)
  })

  it('keeps the entered amount without quantity or unit price', () => {
    expect(revenueLineAmount({ quantity: null, unit_price: 3, amount: 12.5 })).toBe(12.5)
    expect(revenueLineAmount({ quantity: 4, unit_price: null, amount: 12.5 })).toBe(12.5)
  })
})
