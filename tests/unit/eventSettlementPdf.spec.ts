import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { buildEventSettlementPdf, eventSettlementTitle } from '~/server/utils/eventSettlementPdf'
import type { EventSettlement, EventSettlementPartner } from '~/types/eventSettlement'
import { calculateSettlement, settlementCalcInput } from '~/utils/eventSettlement'

function partner(key: string, label: string, pct: number, extra: Partial<EventSettlementPartner> = {}): EventSettlementPartner {
  return {
    id: Number(key.length), key, is_self: false, company_id: 1, company_name: label, label,
    profit_share_pct: pct, holds_card: 0, holds_cash: 0, retained_stock: 0, cost_lines: [], ...extra,
  }
}

function settlement(overrides: Partial<EventSettlement> = {}): EventSettlement {
  return {
    id: 1,
    event_id: 7,
    status: 'final',
    issued_by_key: 'paepsy',
    settlement_date: '2026-11-05',
    register_imported_at: null,
    notes: 'Der Rest der Beträge wird bar ausgegeben.',
    finalized_at: null,
    finalized_by_name: null,
    finalized_own_costs: 1121.47,
    partners: [
      partner('paepsy', 'PäPsy', 35, {
        holds_cash: 5936.5,
        cost_lines: [
          { id: 1, description: 'Deko', amount: 406.69, document_missing: false, attachments: { documentIds: [], fileIds: [] } },
          { id: 2, description: 'Red Bull', amount: 54.24, document_missing: true, attachments: { documentIds: [], fileIds: [] } },
        ],
      }),
      partner('chemie', 'Chemie', 65, { retained_stock: 100, cost_lines: [{ id: 3, description: 'Getränke', amount: 900, document_missing: false, attachments: { documentIds: [], fileIds: [] } }] }),
      { ...partner('fsi', 'FSi', 0), is_self: true, company_id: null, holds_card: 2301.5 },
    ],
    revenue_lines: [
      { id: 1, kind: 'item', source: 'manual', source_key: null, name: 'Bier', quantity: 997, unit_price: 3, amount: 2991, imported_amount: null, payment: null, register_conflict: false, register_missing: false },
      { id: 2, kind: 'other', source: 'manual', source_key: null, name: 'Rest', quantity: null, unit_price: null, amount: 5247, imported_amount: null, payment: null, register_conflict: false, register_missing: false },
    ],
    transfers: [
      { id: 1, from_key: 'fsi', to_key: 'paepsy', amount: 100, method: 'bank', cash_booking: null, register_number: null, settled_on: null, settled_by: null, is_suggested: false },
    ],
    attachments: { documentIds: [], fileIds: [] },
    ...overrides,
  }
}

describe('buildEventSettlementPdf', () => {
  it('builds a readable PDF with every section', async () => {
    const data = settlement()
    const calculation = calculateSettlement(settlementCalcInput(data, 1121.47, null))
    const pdf = buildEventSettlementPdf({
      event: { name: 'PT-Party WS26/27', starts_at: '2026-10-29 21:00:00', ends_at: '2026-10-30 03:00:00' },
      settlement: data,
      calculation,
      ownReceipts: [{ receipt_id: 9, receipt_date: '2026-10-28', receipt_number: 'B-1', company_name: 'Metro', status: 'paid', amount: 1121.47 }],
      ownCosts: 1121.47,
      association: null,
      logo: null,
      createdOn: '2026-12-05',
      appendixCount: 3,
    })

    const document = await PDFDocument.load(pdf)
    expect(document.getPageCount()).toBeGreaterThanOrEqual(1)
    const text = Buffer.from(pdf).toString('latin1')
    for (const heading of ['Einnahmen', 'Ausgaben', 'Verteilung', 'Ausgleichszahlungen', 'Beleg wird nachgereicht', 'Restware']) {
      expect(text).toContain(heading)
    }
  })

  it('calls a partner-written settlement a copy', () => {
    expect(eventSettlementTitle(settlement())).toBe('Abrechnungsübersicht (Abschrift)')
    expect(eventSettlementTitle(settlement({ issued_by_key: null }))).toBe('Abrechnung Gemeinschaftsveranstaltung')
  })
})
