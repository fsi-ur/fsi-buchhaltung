import { PDF_COLORS } from '~/config/pdfColors'
import { wrapTextByWidth } from '~/server/utils/pdf'
import { createPdfDocumentLayout, PDF_LAYOUT, type PdfDocumentLayout } from '~/server/utils/pdfLayout'
import { renderMetaRows, renderNotes, renderSectionTitle, renderTable, type TableRow } from '~/server/utils/documentExport/pdf'
import { formatExportDate } from '~/server/utils/documentExport/engine'
import { formatMoney } from '~/server/utils/invoicePdf'
import type { LocalDate } from '~/shared/time'
import type { AssociationProfileRow } from '~/types/association'
import type { EventSettlement, EventSettlementOwnReceipt, EventSettlementPartner, EventSettlementTransferMethod } from '~/types/eventSettlement'
import { fromCents, settlementCostGroups, settlementCostNumber, toCents, type SettlementResult } from '~/utils/eventSettlement'

/**
 * The settlement document of a joint event, laid out like the partners' own documents: revenue,
 * costs per partner (retained stock deducted), profit, the distribution table and the transfers.
 * Pure: everything (including "today") comes in; the receipts appendix is merged by the endpoint.
 */
export interface EventSettlementPdfInput {
  event: { name: string, starts_at: string, ends_at: string }
  settlement: EventSettlement
  calculation: SettlementResult
  ownReceipts: EventSettlementOwnReceipt[]
  ownCosts: number
  association: AssociationProfileRow | null
  logo: { mimeType: string, data: Buffer } | null
  createdOn: LocalDate
  /** Number of appendix documents that follow (0 = none), mentioned under the transfers. */
  appendixCount: number
}

const KIND_LABELS: Record<string, string> = {
  item: '',
  donation: 'Spende',
  deposit: 'Pfand',
  other: 'Sonstiges',
}

const METHOD_LABELS: Record<EventSettlementTransferMethod, string> = {
  bank: 'Überweisung',
  cash: 'Bar',
  any: 'Bar oder Überweisung',
}

function percent(value: number) {
  return `${value.toFixed(2).replace(/\.?0+$/, '').replace('.', ',')} %`
}

function quantity(value: number | null) {
  if (value === null) return ''
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',')
}

function eventPeriod(event: EventSettlementPdfInput['event']) {
  const start = formatExportDate(event.starts_at)
  const end = formatExportDate(event.ends_at)
  return start === end ? start : `${start} – ${end}`
}

export function eventSettlementTitle(settlement: EventSettlement) {
  const issuer = settlement.partners.find(p => p.key === settlement.issued_by_key)
  return issuer && !issuer.is_self ? 'Abrechnungsübersicht (Abschrift)' : 'Abrechnung Gemeinschaftsveranstaltung'
}

function renderHeading(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { settlement, event } = input
  const { contentLeft, contentRight } = PDF_LAYOUT
  layout.y = layout.drawLetterhead(input.association) - 14

  layout.page.texts.push({ x: contentLeft, y: layout.y, size: 17, text: eventSettlementTitle(settlement), font: 'F2', color: PDF_COLORS.accent })
  layout.y -= 22
  for (const line of wrapTextByWidth(event.name, contentRight - contentLeft, 13)) {
    if (line) layout.page.texts.push({ x: contentLeft, y: layout.y, size: 13, text: line, font: 'F2' })
    layout.y -= 17
  }
  layout.y -= 4

  const issuer = settlement.partners.find(p => p.key === settlement.issued_by_key)
  const meta: Array<[string, string]> = [
    ['Veranstaltung', eventPeriod(event)],
    ['Partner', settlement.partners.map(p => `${p.label} (${percent(p.profit_share_pct)})`).join(', ')],
    ['Abrechnungsdatum', formatExportDate(settlement.settlement_date)],
    ['Erstellt von', issuer && !issuer.is_self ? `${issuer.label} – Abschrift für unsere Unterlagen` : (input.association?.short_name || input.association?.name || 'uns')],
    ['Status', settlement.status === 'final' ? 'Abgeschlossen' : 'Entwurf – noch nicht abgeschlossen'],
  ]
  renderMetaRows(layout, meta, 120)
  layout.y -= 8
}

function renderRevenue(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { settlement, calculation } = input
  renderSectionTitle(layout, 'Einnahmen')
  const rows: TableRow[] = settlement.revenue_lines.map((line) => {
    const kind = KIND_LABELS[line.kind]
    return {
      cells: [
        kind ? `${line.name} (${kind})` : line.name,
        quantity(line.quantity),
        line.unit_price !== null ? formatMoney(line.unit_price) : '',
        formatMoney(line.amount),
      ],
    }
  })
  rows.push({ cells: ['Einnahmen gesamt', '', '', formatMoney(calculation.sharedRevenue)], bold: true, tone: 'band' })
  renderTable(layout, [
    { label: 'Bezeichnung', weight: 5 },
    { label: 'Menge', weight: 1.2, align: 'right' },
    { label: 'Einzelpreis', weight: 1.6, align: 'right' },
    { label: 'Betrag', weight: 1.8, align: 'right' },
  ], rows)

  // Who holds the money
  layout.y -= 10
  layout.ensureSpace(80)
  const holders = settlement.partners.filter(p => p.holds_card || p.holds_cash)
  if (holders.length) {
    renderTable(layout, [
      { label: 'Einnahmen liegen bei', weight: 5 },
      { label: 'Karte', weight: 1.8, align: 'right' },
      { label: 'Bar', weight: 1.8, align: 'right' },
      { label: 'Gesamt', weight: 1.8, align: 'right' },
    ], [
      ...holders.map(p => ({ cells: [p.label, formatMoney(p.holds_card), formatMoney(p.holds_cash), formatMoney(p.holds_card + p.holds_cash)] })),
      { cells: ['Summe', '', '', formatMoney(calculation.totalHeld)], bold: true },
    ])
  }
  layout.y -= 14
}

function partnerCostRows(partner: EventSettlementPartner, groupNumber: number, input: EventSettlementPdfInput): TableRow[] {
  if (partner.is_self) {
    return input.ownReceipts.map((receipt, index) => ({
      cells: [
        settlementCostNumber(groupNumber, index),
        { text: receipt.company_name || 'Beleg', subLine: [formatExportDate(receipt.receipt_date), receipt.receipt_number].filter(Boolean).join(' · ') },
        formatMoney(receipt.amount),
      ],
    }))
  }
  return partner.cost_lines.map((line, index) => ({
    cells: [
      settlementCostNumber(groupNumber, index),
      line.document_missing
        ? { text: line.description, subLine: 'Beleg wird nachgereicht', color: PDF_COLORS.warning }
        : { text: line.description },
      formatMoney(line.amount),
    ],
    tone: line.document_missing ? 'warning' as const : undefined,
  }))
}

function renderCosts(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { settlement, calculation } = input
  renderSectionTitle(layout, 'Ausgaben')
  for (const { partner, number } of settlementCostGroups(settlement.partners)) {
    const result = calculation.partners.find(p => p.key === partner.key)
    if (!result) continue
    const rows = partnerCostRows(partner, number, input)
    if (!rows.length && !result.grossCosts && !result.retainedStock) continue
    layout.ensureSpace(70)
    const unsettled = partner.is_self ? fromCents(toCents(input.ownCosts) - toCents(result.grossCosts)) : 0
    if (unsettled) {
      rows.push({ cells: [
        '',
        { text: 'Nach dem Abschluss geänderte Belege', subLine: 'Nicht Teil der Abrechnung, von uns allein getragen' },
        formatMoney(-unsettled),
      ] })
    }
    if (result.retainedStock) {
      if (rows.length) rows.push({ cells: ['', 'Zwischensumme', formatMoney(result.grossCosts)] })
      rows.push({ cells: [
        '',
        { text: 'Übernommene Restware', subLine: `Behalten und selbst getragen von ${partner.label}, zählt daher nicht als gemeinsame Ausgabe` },
        formatMoney(-result.retainedStock),
      ] })
    }
    rows.push({ cells: ['', `Ausgaben ${partner.label}`, formatMoney(result.costs)], bold: true, tone: 'band' })
    renderTable(layout, [
      { label: 'Nr.', weight: 0.8 },
      { label: `${number}. ${partner.label}`, weight: 6.2 },
      { label: 'Betrag', weight: 2, align: 'right' },
    ], rows)
    layout.y -= 10
  }

  layout.ensureSpace(60)
  renderTable(layout, [
    { label: 'Ergebnis', weight: 7 },
    { label: 'Betrag', weight: 2, align: 'right' },
  ], [
    { cells: ['Einnahmen gesamt', formatMoney(calculation.sharedRevenue)] },
    { cells: ['Ausgaben gesamt', formatMoney(-calculation.sharedCosts)] },
    { cells: ['Gewinn', formatMoney(calculation.profit)], bold: true, tone: 'band' },
  ])
  layout.y -= 14
}

function renderDistribution(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { calculation } = input
  layout.ensureSpace(120)
  renderSectionTitle(layout, 'Verteilung')
  renderTable(layout, [
    { label: 'Partner', weight: 3 },
    { label: 'Anteil', weight: 1.3, align: 'right' },
    { label: 'Ausgaben', weight: 1.8, align: 'right' },
    { label: 'Gewinnanteil', weight: 1.8, align: 'right' },
    { label: 'Steht zu', weight: 1.8, align: 'right' },
    { label: 'Hält', weight: 1.8, align: 'right' },
    { label: 'Saldo', weight: 1.8, align: 'right' },
  ], [
    ...calculation.partners.map(p => ({
      cells: [
        p.label,
        percent(p.profitSharePct),
        formatMoney(p.costs),
        formatMoney(p.profitShare),
        { text: formatMoney(p.entitled), bold: true },
        formatMoney(p.held),
        {
          text: p.balance === 0 ? '–' : formatMoney(-p.balance),
          color: p.balance > 0 ? PDF_COLORS.negative : p.balance < 0 ? PDF_COLORS.positive : undefined,
        },
      ],
    })),
    {
      cells: ['Summe', '100 %', formatMoney(calculation.sharedCosts), formatMoney(calculation.profit), formatMoney(calculation.sharedRevenue), formatMoney(calculation.totalHeld), ''],
      bold: true,
      tone: 'band',
    },
  ])
  renderNotes(layout, ['„Steht zu“ = eigene Ausgaben + Gewinnanteil. Saldo negativ: zahlt an die anderen Partner, positiv: erhält.'])
  layout.y -= 14
}

function renderTransfers(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { settlement } = input
  layout.ensureSpace(90)
  renderSectionTitle(layout, 'Ausgleichszahlungen')
  const label = (key: string) => settlement.partners.find(p => p.key === key)?.label ?? ''
  const selfKey = settlement.partners.find(p => p.is_self)?.key
  if (!settlement.transfers.length) {
    renderNotes(layout, ['Keine Ausgleichszahlungen nötig.'])
  } else {
    renderTable(layout, [
      { label: 'Von', weight: 2.5 },
      { label: 'An', weight: 2.5 },
      { label: 'Art', weight: 1.6 },
      { label: 'Stand', weight: 2.6 },
      { label: 'Betrag', weight: 1.8, align: 'right' },
    ], settlement.transfers.map((transfer) => {
      // We never learn whether two other partners have paid each other, so no "offen" for them.
      const involvesUs = transfer.from_key === selfKey || transfer.to_key === selfKey
      const status = transfer.bank_position_id
        ? 'auf Kontoauszug verbucht'
        : !involvesUs ? 'direkt zwischen den Partnern' : transfer.settled_on ? `übergeben am ${formatExportDate(transfer.settled_on)}` : 'offen'
      return {
        cells: [
          label(transfer.from_key),
          label(transfer.to_key),
          METHOD_LABELS[transfer.method],
          { text: status, subLine: transfer.is_suggested ? 'Vorschlag' : undefined },
          formatMoney(transfer.amount),
        ],
      }
    }))
  }
  const notes: string[] = []
  if (settlement.notes) notes.push(settlement.notes)
  if (input.appendixCount) notes.push(`Anlage: ${input.appendixCount} Beleg${input.appendixCount === 1 ? '' : 'e'}, nummeriert wie oben bei den Ausgaben.`)
  renderNotes(layout, notes)
  layout.y -= 10
}

function renderSignatures(layout: PdfDocumentLayout, input: EventSettlementPdfInput) {
  const { contentLeft, contentRight } = PDF_LAYOUT
  const partners = input.settlement.partners
  const columns = 2
  const width = (contentRight - contentLeft - 30) / columns
  const rows = Math.ceil(partners.length / columns)
  layout.ensureSpace(30 + (rows * 50))
  layout.y -= 14
  partners.forEach((partner, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = contentLeft + column * (width + 30)
    const y = layout.y - 34 - (row * 50)
    layout.page.lines.push({ x1: x, y1: y, x2: x + width, y2: y, width: 0.6, gray: 0.5 })
    layout.page.texts.push({ x, y: y - 11, size: 8.5, text: `Datum, Unterschrift ${partner.label}`, gray: 0.4 })
  })
  layout.y -= 34 + (rows * 50)
}

export function buildEventSettlementPdf(input: EventSettlementPdfInput) {
  const layout = createPdfDocumentLayout({ logo: input.logo })
  renderHeading(layout, input)
  renderRevenue(layout, input)
  renderCosts(layout, input)
  renderDistribution(layout, input)
  renderTransfers(layout, input)
  renderSignatures(layout, input)

  const footer = [
    input.association?.short_name || input.association?.name,
    `Abrechnung ${input.event.name}`,
    `erstellt am ${formatExportDate(input.createdOn)}`,
  ].filter(Boolean).join(' · ')
  return layout.finish(footer)
}
