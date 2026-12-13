import { describe, expect, it } from 'vitest'
import type { EventSettlement, EventSettlementPartner, EventSettlementRevenueLine } from '~/types/eventSettlement'
import { calculateSettlement, settlementCalcInput } from '~/utils/eventSettlement'
import {
  bookedHeldDifference,
  collapseList,
  defaultCashBooking,
  evenShares,
  settlementSteps,
  tillValuePatch,
  withoutBlankRows,
  type SettlementStepKey,
} from '~/utils/eventSettlementEditing'
import { isTransferOpen } from '~/components/Page/Events/planning/settlement/types'

function partner(key: string, extra: Partial<EventSettlementPartner> = {}): EventSettlementPartner {
  return {
    id: 1, key, is_self: false, company_id: 1, company_name: key, label: key, profit_share_pct: 50,
    holds_card: 0, holds_cash: 0, retained_stock: 0, cost_lines: [], ...extra,
  }
}

function revenueLine(extra: Partial<EventSettlementRevenueLine> = {}): EventSettlementRevenueLine {
  return {
    id: 1, kind: 'item', source: 'register', source_key: 'item:1', name: 'Bier', quantity: null, unit_price: null,
    amount: 100, imported_amount: 100, payment: null, register_conflict: false, register_missing: false, ...extra,
  }
}

function settlement(extra: Partial<EventSettlement> = {}): EventSettlement {
  return {
    id: 1, event_id: 1, status: 'draft', issued_by_key: null, settlement_date: '2026-11-01', register_imported_at: null,
    notes: null, finalized_at: null, finalized_by_name: null, finalized_own_costs: null,
    partners: [partner('other', { holds_cash: 100 }), partner('self', { is_self: true })],
    revenue_lines: [revenueLine()],
    transfers: [],
    attachments: { documentIds: [], fileIds: [] },
    ...extra,
  }
}

/** Steps as the tab computes them: with the suggested transfers in place. */
function stepsOf(value: EventSettlement, hasCostCentre = true) {
  const input = settlementCalcInput(value, 20, null)
  input.transfers = calculateSettlement(input).suggestedTransfers
  const steps = settlementSteps(value, calculateSettlement(input), { transferCount: input.transfers.length, hasCostCentre })
  return Object.fromEntries(steps.map(step => [step.key, step])) as Record<SettlementStepKey, typeof steps[number]>
}

describe('bookedHeldDifference', () => {
  it('compares our books with the money we hold', () => {
    expect(bookedHeldDifference(1000, 1000, null)).toBe(0)
    expect(bookedHeldDifference(1000, 1300, null)).toBe(300)
    expect(bookedHeldDifference(1000, 400, null)).toBe(-600)
  })

  it('accepts a card payout booked after its fee', () => {
    expect(bookedHeldDifference(2301.5, 2269.19, 32.31)).toBe(0)
    expect(bookedHeldDifference(2301.5, 2333.81, 32.31)).toBe(32.31)
  })
})

describe('defaultCashBooking', () => {
  it('pays out of the register the takings were counted in', () => {
    expect(defaultCashBooking(false, [1, 2], [2])).toEqual({ cash_booking: 'register', register_number: 2 })
    expect(defaultCashBooking(false, [1, 2], [1, 2])).toEqual({ cash_booking: 'register', register_number: null })
    expect(defaultCashBooking(false, [1, 2], [])).toEqual({ cash_booking: 'handover', register_number: null })
  })

  it('puts received cash into a register where there is one', () => {
    expect(defaultCashBooking(true, [3], [])).toEqual({ cash_booking: 'register', register_number: 3 })
    expect(defaultCashBooking(true, [], [])).toEqual({ cash_booking: 'handover', register_number: null })
  })
})

describe('settlementSteps', () => {
  it('points out that our books and the money we hold differ, without blocking', () => {
    const value = settlement()
    const calculation = calculateSettlement(settlementCalcInput(value, 20, null))
    const holdings = (bookedDifference: number) => settlementSteps(value, calculation, { transferCount: 1, hasCostCentre: true, bookedDifference })[2]
    expect(holdings(30)).toMatchObject({ status: 'hint', code: 'holdingsOverbooked', amount: 30 })
    expect(holdings(-30)).toMatchObject({ status: 'hint', code: 'holdingsNotBooked', amount: 30 })
  })

  it('has nothing open for a complete settlement', () => {
    const steps = stepsOf(settlement())
    expect(Object.values(steps).map(step => step.status)).toEqual(['done', 'done', 'done', 'done', 'done'])
    expect(steps.transfers).toMatchObject({ code: 'transfersDone', count: 1 })
  })

  it('asks for a partner while only we are entered', () => {
    const value = settlement({ partners: [partner('self', { is_self: true, profit_share_pct: 100, holds_cash: 100 })] })
    expect(stepsOf(value).partners).toMatchObject({ status: 'open', code: 'noPartners' })
  })

  it('does not count a partner row nobody has filled in', () => {
    const blank = partner('blank', { id: null, company_id: null, company_name: null, label: '', profit_share_pct: 0 })
    const value = settlement({ partners: [blank, partner('self', { is_self: true, profit_share_pct: 100, holds_cash: 100 })] })
    expect(stepsOf(value).partners).toMatchObject({ status: 'open', code: 'noPartners' })
  })

  it('names the share that is missing or too much', () => {
    const withShare = (pct: number) => settlement({ partners: [partner('other', { profit_share_pct: pct, holds_cash: 100 }), partner('self', { is_self: true })] })
    expect(stepsOf(withShare(33.33)).partners).toMatchObject({ code: 'sharesMissing', amount: 16.67 })
    expect(stepsOf(withShare(60)).partners).toMatchObject({ code: 'sharesExceeded', amount: 10 })
  })

  it('blames unassigned money on the holdings, not on the transfers', () => {
    const steps = stepsOf(settlement({ partners: [partner('other', { holds_cash: 70 }), partner('self', { is_self: true })] }))
    expect(steps.holdings).toMatchObject({ status: 'open', code: 'holdingsMissing', amount: 30 })
    expect(steps.transfers).toMatchObject({ status: 'idle', code: 'transfersWaiting' })
  })

  it('reports till conflicts as open and missing documents only as a hint', () => {
    const steps = stepsOf(settlement({
      revenue_lines: [revenueLine({ register_conflict: true })],
      partners: [
        partner('other', { holds_cash: 100, cost_lines: [{ id: 1, description: 'Eis', amount: 5, document_missing: true, attachments: { documentIds: [], fileIds: [] } }] }),
        partner('self', { is_self: true }),
      ],
    }))
    expect(steps.revenue).toMatchObject({ status: 'open', code: 'revenueConflict', count: 1 })
    expect(steps.costs).toMatchObject({ status: 'hint', code: 'documentsMissing', count: 1 })
  })

  it('hints at a missing cost centre', () => {
    expect(stepsOf(settlement(), false).costs).toMatchObject({ status: 'hint', code: 'noCostCentre' })
  })
})

describe('evenShares', () => {
  it('always adds up to 100 %', () => {
    expect(evenShares(2)).toEqual([50, 50])
    expect(evenShares(3)).toEqual([33.34, 33.33, 33.33])
    for (let count = 1; count <= 12; count++) {
      expect(evenShares(count).reduce((sum, share) => sum + Math.round(share * 100), 0)).toBe(10000)
    }
  })
})

describe('tillValuePatch', () => {
  it('moves the edited quantity back, so saving does not bring the old total back', () => {
    expect(tillValuePatch({ quantity: 90, unit_price: 3, amount: 270, imported_amount: 300 })).toEqual({ quantity: 100, unit_price: 3, amount: 300 })
  })

  it('moves the edited price back when no whole quantity fits', () => {
    expect(tillValuePatch({ quantity: 7, unit_price: 4, amount: 28, imported_amount: 17.5 })).toEqual({ quantity: 7, unit_price: 2.5, amount: 17.5 })
  })

  it('clears both when neither explains the total', () => {
    expect(tillValuePatch({ quantity: 3, unit_price: 4, amount: 12, imported_amount: 10 })).toEqual({ quantity: null, unit_price: null, amount: 10 })
  })

  it('only sets the amount of a line without quantity or price', () => {
    expect(tillValuePatch({ quantity: null, unit_price: null, amount: 5, imported_amount: 8 })).toEqual({ quantity: null, unit_price: null, amount: 8 })
  })
})

describe('withoutBlankRows', () => {
  const attachments = { documentIds: [], fileIds: [] }

  it('drops new rows nobody filled in and keeps everything else', () => {
    const result = withoutBlankRows(settlement({
      partners: [
        partner('blank', { id: null, company_id: null, company_name: null, label: '', profit_share_pct: 0 }),
        partner('started', { id: null, company_id: null, company_name: null, label: '', profit_share_pct: 10 }),
        partner('saved', {
          cost_lines: [
            { id: 3, description: '', amount: 0, document_missing: false, attachments },
            { id: null, description: '', amount: 0, document_missing: false, attachments },
            { id: null, description: 'Eis', amount: 0, document_missing: false, attachments },
          ],
        }),
      ],
      revenue_lines: [revenueLine(), revenueLine({ id: null, name: ' ', amount: 0 }), revenueLine({ id: null, name: '', amount: 4 })],
    }))
    expect(result.partners.map(p => p.key)).toEqual(['started', 'saved'])
    expect(result.partners[1]!.cost_lines).toHaveLength(2)
    expect(result.revenue_lines).toHaveLength(2)
  })
})

describe('collapseList', () => {
  const items = Array.from({ length: 12 }, (_, index) => index)

  it('shows the first items plus those that must be seen', () => {
    expect(collapseList(items, 3, item => item === 9)).toEqual([0, 1, 2, 9])
  })

  it('does not hide just one or two items', () => {
    expect(collapseList(items, 10)).toEqual(items)
  })
})

describe('isTransferOpen', () => {
  const transfer = { settled_on: null, bank_position_id: null, from_key: 'a', to_key: 'b' }

  it('ignores payments between other partners, which never pass through us', () => {
    expect(isTransferOpen(transfer, 'self')).toBe(false)
    expect(isTransferOpen({ ...transfer, to_key: 'self' }, 'self')).toBe(true)
  })

  it('tracks a payment from or to us until it is handed over', () => {
    expect(isTransferOpen({ ...transfer, from_key: 'self' }, 'self')).toBe(true)
    expect(isTransferOpen({ ...transfer, from_key: 'self', settled_on: '2026-11-02' }, 'self')).toBe(false)
  })
})
