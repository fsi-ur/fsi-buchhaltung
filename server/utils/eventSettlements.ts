import type * as mariadb from 'mariadb'
import { query } from '~/server/utils/db'
import { loadAttachmentItems, loadAttachmentSelections, normalizeAttachmentSelection, saveAttachmentSelection } from '~/server/utils/attachments'
import { MAX_RECORD_POSITIONS, TOO_MANY_POSITIONS } from '~/server/utils/api/limits'
import { loadAssociationShortName } from '~/server/utils/association'
import { loadEventCostCentreSplits } from '~/server/utils/financeAnalysis/eventSplits'
import {
  getInvoiceDateColumn,
  getReceiptDateExpression,
  type FinanceAnalysisFilters,
  type FinanceAnalysisInvoiceDateField,
  type FinanceAnalysisReceiptDateField,
} from '~/server/utils/financeAnalysis/filters'
import { utcNowSql } from '~/server/utils/time'
import { isLocalDate } from '~/shared/time'
import type { CashRegisterSettlementSource } from '~/shared/cashRegisterView'
import type { FinanceAnalysisCostCentreSplit } from '~/types/financeAnalysis'
import {
  calculateSettlement,
  fromCents,
  largestRemainder,
  mergeRegisterImport,
  revenueLineAmount,
  settledBookings,
  settlementCalcInput,
  spreadSettlementAdjustment,
  toCents,
  type DatedAmount,
  type RegisterImportLine,
  type SettlementResult,
} from '~/utils/eventSettlement'
import {
  EVENT_SETTLEMENT_PAYMENTS,
  EVENT_SETTLEMENT_REVENUE_KINDS,
  type EventSettlement,
  type EventSettlementBookedByUs,
  type EventSettlementContext,
  type EventSettlementCostLine,
  type EventSettlementOwnReceipt,
  type EventSettlementPartner,
  type EventSettlementRevenueLine,
  type EventSettlementTransfer,
  type EventSettlementTransferMethod,
  type SaveEventSettlementBody,
} from '~/types/eventSettlement'

type Conn = mariadb.PoolConnection

export const SETTLEMENT_COST_ENTITY = 'event_settlement_cost'
export const SETTLEMENT_ENTITY = 'event_settlement'

const round2 = (value: number) => Math.round(value * 100) / 100
const toId = (value: unknown) => (value === null || value === undefined ? null : Number(value))
const toNum = (value: unknown) => (value === null || value === undefined ? null : Number(value))

// ---------------------------------------------------------------------------
// Event, own receipts, what our books hold
// ---------------------------------------------------------------------------

export interface SettlementEventInfo {
  id: number
  name: string
  starts_at: string
  ends_at: string
  is_joint_event: boolean
  cost_centres: EventSettlementContext['event']['cost_centres']
}

export async function loadSettlementEvent(eventId: number, conn?: Conn): Promise<SettlementEventInfo | null> {
  const [row] = await query<any[]>(
    `SELECT id, name, starts_at, ends_at, is_joint_event FROM events WHERE id = ? LIMIT 1`,
    [eventId],
    conn,
  )
  if (!row) return null
  const splits = await query<any[]>(
    `SELECT eccs.cost_centre_id, cc.code, cc.name, s.name AS sphere_name, eccs.allocation_percentage
     FROM event_cost_centre_splits eccs
     INNER JOIN cost_centres cc ON cc.id = eccs.cost_centre_id
     INNER JOIN spheres s ON s.id = eccs.sphere_id
     WHERE eccs.event_id = ?
     ORDER BY cc.code ASC`,
    [eventId],
    conn,
  )
  return {
    id: Number(row.id),
    name: String(row.name),
    starts_at: String(row.starts_at),
    ends_at: String(row.ends_at),
    is_joint_event: Boolean(Number(row.is_joint_event)),
    cost_centres: splits.map(split => ({
      cost_centre_id: Number(split.cost_centre_id),
      code: String(split.code || ''),
      name: String(split.name || ''),
      sphere_name: String(split.sphere_name || ''),
      allocation_percentage: Number(split.allocation_percentage || 0),
    })),
  }
}

/**
 * Our receipts with positions on the event's cost centres (cancelled ones excluded) and their share
 * there — the same set the bulk receipt export lists for those cost centres. Always live: our costs
 * are never stored in the settlement.
 */
export async function loadOwnSettlementReceipts(eventIds: number[], conn?: Conn): Promise<Map<number, EventSettlementOwnReceipt[]>> {
  const result = new Map<number, EventSettlementOwnReceipt[]>()
  const ids = [...new Set(eventIds)].filter(id => id > 0)
  if (!ids.length) return result
  const rows = await query<any[]>(
    `SELECT eccs.event_id, r.id AS receipt_id, r.receipt_date, r.receipt_number, r.status, c.name AS company_name,
            SUM(rp.amount) AS amount
     FROM event_cost_centre_splits eccs
     INNER JOIN receipt_positions rp ON rp.cost_centre = eccs.cost_centre_id
     INNER JOIN receipts r ON r.id = rp.receipt_id
     LEFT JOIN companies c ON c.id = r.company_id
     WHERE eccs.event_id IN (${ids.map(() => '?').join(',')})
       AND r.status <> 'cancelled'
     GROUP BY eccs.event_id, r.id, r.receipt_date, r.receipt_number, r.status, c.name
     ORDER BY SUM(rp.amount) DESC, r.receipt_date ASC, r.id ASC`,
    ids,
    conn,
  )
  for (const row of rows) {
    const eventId = Number(row.event_id)
    const list = result.get(eventId) ?? []
    list.push({
      receipt_id: Number(row.receipt_id),
      receipt_date: String(row.receipt_date).slice(0, 10),
      receipt_number: row.receipt_number ? String(row.receipt_number) : null,
      company_name: row.company_name ? String(row.company_name) : null,
      status: String(row.status),
      amount: round2(Number(row.amount || 0)),
    })
    result.set(eventId, list)
  }
  return result
}

export function sumOwnReceipts(receipts: EventSettlementOwnReceipt[]) {
  return round2(receipts.reduce((sum, receipt) => sum + toCents(receipt.amount), 0) / 100)
}

/** A booking of ours that the settlement's corrections can be taken out of. */
interface SettlementBooking extends DatedAmount {
  source: 'cash' | 'bank' | 'invoice' | 'receipt' | 'event'
  /** Receipts and invoices: their status, for the analysis' status filters. */
  status: string | null
  /** Where the analysis counts it. Empty for an event without cost centres. */
  splits: FinanceAnalysisCostCentreSplit[]
}

const sumBookings = (bookings: DatedAmount[]) => round2(bookings.reduce((total, booking) => total + booking.amount, 0))

/** A receipt's or invoice's positions on one cost centre and sphere. */
function positionSplit(row: any): FinanceAnalysisCostCentreSplit {
  return {
    sphere_id: Number(row.sphere_id),
    sphere_code: String(row.sphere_code || ''),
    sphere_name: String(row.sphere_name || ''),
    cost_centre_id: Number(row.cost_centre_id),
    code: String(row.code || ''),
    name: String(row.name || ''),
    allocation_percentage: 100,
  }
}

/**
 * What our books already count as revenue of the event, dated like the finance analysis counts it:
 * its `event` bank positions, its cash counts (registers after − before), and our open and paid
 * invoices on its cost centres (dated by `invoiceDateField`; without that date they aren't counted there).
 */
async function loadBookedRevenueEntries(
  eventIds: number[],
  invoiceDateField: FinanceAnalysisInvoiceDateField = 'invoice_date',
  conn?: Conn,
): Promise<Map<number, SettlementBooking[]>> {
  const result = new Map<number, SettlementBooking[]>()
  const ids = [...new Set(eventIds)].filter(id => id > 0)
  if (!ids.length) return result
  const placeholders = ids.map(() => '?').join(',')
  const invoiceDate = getInvoiceDateColumn(invoiceDateField)
  const [bankRows, cashRows, invoiceRows, splitsByEventId] = await Promise.all([
    query<any[]>(
      `SELECT event_id, position_date AS booked_on, IFNULL(SUM(amount), 0) AS total FROM bank_statement_positions
       WHERE position_type = 'event' AND event_id IN (${placeholders}) GROUP BY event_id, position_date`,
      ids,
      conn,
    ),
    query<any[]>(
      `SELECT cc.event_id, DATE(cc.counted_after_at) AS booked_on, IFNULL(SUM(ccp.amount_after - ccp.amount_before), 0) AS total
       FROM cash_counts cc INNER JOIN cash_count_positions ccp ON ccp.cash_count_id = cc.id
       WHERE cc.event_id IN (${placeholders}) GROUP BY cc.event_id, DATE(cc.counted_after_at)`,
      ids,
      conn,
    ),
    query<any[]>(
      `SELECT eccs.event_id, i.id, i.status, ${invoiceDate} AS booked_on, cc.id AS cost_centre_id, cc.code, cc.name,
              s.id AS sphere_id, s.code AS sphere_code, s.name AS sphere_name,
              SUM(ip.quantity * ip.unit_price * (1 + (ip.tax / 100))) AS total
       FROM event_cost_centre_splits eccs
       INNER JOIN invoice_positions ip ON ip.cost_centre = eccs.cost_centre_id
       INNER JOIN invoices i ON i.id = ip.invoice_id
       INNER JOIN cost_centres cc ON cc.id = ip.cost_centre
       INNER JOIN spheres s ON s.id = ip.sphere
       WHERE eccs.event_id IN (${placeholders}) AND i.status IN ('open', 'paid') AND ${invoiceDate} IS NOT NULL
       GROUP BY eccs.event_id, i.id, i.status, booked_on, cc.id, cc.code, cc.name, s.id, s.code, s.name`,
      ids,
      conn,
    ),
    loadEventCostCentreSplits(ids),
  ])
  const add = (row: any, source: SettlementBooking['source']) => {
    const eventId = Number(row.event_id)
    const bookings = result.get(eventId) ?? []
    bookings.push({
      date: String(row.booked_on).slice(0, 10),
      amount: round2(Number(row.total || 0)),
      source,
      status: source === 'invoice' ? String(row.status) : null,
      splits: source === 'invoice' ? [positionSplit(row)] : splitsByEventId.get(eventId) ?? [],
    })
    result.set(eventId, bookings)
  }
  for (const row of bankRows) add(row, 'bank')
  for (const row of cashRows) add(row, 'cash')
  for (const row of invoiceRows) add(row, 'invoice')
  for (const bookings of result.values()) bookings.sort((x, y) => x.date.localeCompare(y.date))
  return result
}

// ---------------------------------------------------------------------------
// Loading a settlement
// ---------------------------------------------------------------------------

async function loadSettlementRow(eventId: number, conn?: Conn) {
  const [row] = await query<any[]>(
    `SELECT es.*, u.username AS finalized_by_name
     FROM event_settlements es
     LEFT JOIN users u ON u.id = es.finalized_by
     WHERE es.event_id = ? LIMIT 1`,
    [eventId],
    conn,
  )
  return row ?? null
}

/** Settlements of the given events (any status), keyed by event id. */
export async function loadSettlements(eventIds: number[], conn?: Conn, options: { withAttachmentItems?: boolean } = {}): Promise<Map<number, EventSettlement>> {
  const result = new Map<number, EventSettlement>()
  const ids = [...new Set(eventIds)].filter(id => id > 0)
  if (!ids.length) return result

  const rows = await query<any[]>(
    `SELECT es.*, u.username AS finalized_by_name
     FROM event_settlements es
     LEFT JOIN users u ON u.id = es.finalized_by
     WHERE es.event_id IN (${ids.map(() => '?').join(',')})`,
    ids,
    conn,
  )
  if (!rows.length) return result
  const settlementIds = rows.map(row => Number(row.id))
  const sp = settlementIds.map(() => '?').join(',')

  const [partnerRows, lineRows, transferRows] = await Promise.all([
    query<any[]>(
      `SELECT p.*, c.name AS company_name FROM event_settlement_partners p
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.settlement_id IN (${sp}) ORDER BY p.sort_order ASC, p.id ASC`,
      settlementIds,
      conn,
    ),
    query<any[]>(
      `SELECT * FROM event_settlement_revenue_lines WHERE settlement_id IN (${sp}) ORDER BY sort_order ASC, id ASC`,
      settlementIds,
      conn,
    ),
    query<any[]>(
      `SELECT t.*, CONCAT(m.first_name, ' ', m.last_name) AS settled_by_name,
              bsp.id AS bank_position_id, bsp.bank_statement_id
       FROM event_settlement_transfers t
       LEFT JOIN members m ON m.id = t.settled_by
       LEFT JOIN bank_statement_positions bsp ON bsp.settlement_transfer_id = t.id
       WHERE t.settlement_id IN (${sp}) ORDER BY t.sort_order ASC, t.id ASC`,
      settlementIds,
      conn,
    ),
  ])

  const partnerIds = partnerRows.map(row => Number(row.id))
  const costRows = partnerIds.length
    ? await query<any[]>(
        `SELECT * FROM event_settlement_cost_lines WHERE partner_id IN (${partnerIds.map(() => '?').join(',')}) ORDER BY amount DESC, sort_order ASC, id ASC`,
        partnerIds,
        conn,
      )
    : []
  const costIds = costRows.map(row => Number(row.id))
  const [costAttachments, settlementAttachments] = await Promise.all([
    loadAttachmentSelections(SETTLEMENT_COST_ENTITY, costIds, conn),
    loadAttachmentSelections(SETTLEMENT_ENTITY, settlementIds, conn),
  ])

  for (const row of rows) {
    const settlementId = Number(row.id)
    const partners: EventSettlementPartner[] = partnerRows
      .filter(p => Number(p.settlement_id) === settlementId)
      .map(p => ({
        id: Number(p.id),
        key: String(p.id),
        is_self: Boolean(Number(p.is_self)),
        company_id: toId(p.company_id),
        company_name: p.company_name ? String(p.company_name) : null,
        label: String(p.label),
        profit_share_pct: Number(p.profit_share_pct),
        holds_card: Number(p.holds_card),
        holds_cash: Number(p.holds_cash),
        retained_stock: Number(p.retained_stock),
        cost_lines: costRows
          .filter(c => Number(c.partner_id) === Number(p.id))
          .map((c): EventSettlementCostLine => ({
            id: Number(c.id),
            description: String(c.description),
            amount: Number(c.amount),
            document_missing: Boolean(Number(c.document_missing)),
            attachments: costAttachments.get(Number(c.id)) ?? { documentIds: [], fileIds: [] },
          })),
      }))
    const selfId = partners.find(p => p.is_self)?.id ?? null
    const involvesSelf = (t: any) => Number(t.from_partner_id) === selfId || Number(t.to_partner_id) === selfId

    const settlement: EventSettlement = {
      id: settlementId,
      event_id: Number(row.event_id),
      status: row.status === 'final' ? 'final' : 'draft',
      issued_by_key: row.issued_by_partner_id == null ? null : String(row.issued_by_partner_id),
      settlement_date: String(row.settlement_date).slice(0, 10),
      register_imported_at: row.register_imported_at ? String(row.register_imported_at) : null,
      notes: row.notes ? String(row.notes) : null,
      finalized_at: row.finalized_at ? String(row.finalized_at) : null,
      finalized_by_name: row.finalized_by_name ? String(row.finalized_by_name) : null,
      finalized_own_costs: toNum(row.finalized_own_costs),
      partners,
      revenue_lines: lineRows
        .filter(l => Number(l.settlement_id) === settlementId)
        .map((l): EventSettlementRevenueLine => ({
          id: Number(l.id),
          kind: l.kind,
          source: l.source === 'register' ? 'register' : 'manual',
          source_key: l.source_key ? String(l.source_key) : null,
          name: String(l.name),
          quantity: toNum(l.quantity),
          unit_price: toNum(l.unit_price),
          amount: Number(l.amount),
          imported_amount: toNum(l.imported_amount),
          payment: l.payment ?? null,
          register_conflict: Boolean(Number(l.register_conflict)),
          register_missing: Boolean(Number(l.register_missing)),
        })),
      transfers: transferRows
        .filter(t => Number(t.settlement_id) === settlementId)
        // Handovers between two other partners could be recorded once; they aren't tracked any more.
        .map(t => (involvesSelf(t) ? t : { ...t, settled_on: null, settled_by: null, settled_by_name: null }))
        .map((t): EventSettlementTransfer => ({
          id: Number(t.id),
          from_key: String(t.from_partner_id),
          to_key: String(t.to_partner_id),
          amount: Number(t.amount),
          method: transferMethod(t.method),
          cash_booking: t.cash_booking ?? null,
          register_number: toNum(t.register_number),
          settled_on: t.settled_on ? String(t.settled_on).slice(0, 10) : null,
          settled_by: toId(t.settled_by),
          settled_by_name: t.settled_by_name ? String(t.settled_by_name) : null,
          is_suggested: Boolean(Number(t.is_suggested)),
          bank_position_id: toId(t.bank_position_id),
          bank_statement_id: toId(t.bank_statement_id),
        })),
      attachments: settlementAttachments.get(settlementId) ?? { documentIds: [], fileIds: [] },
    }

    if (options.withAttachmentItems) {
      settlement.attachment_items = await loadAttachmentItems(settlement.attachments, conn)
      for (const partner of settlement.partners) {
        for (const line of partner.cost_lines) line.attachment_items = await loadAttachmentItems(line.attachments, conn)
      }
    }

    result.set(settlement.event_id, settlement)
  }
  return result
}

export async function loadSettlement(eventId: number, conn?: Conn, options: { withAttachmentItems?: boolean } = {}) {
  return (await loadSettlements([eventId], conn, options)).get(eventId) ?? null
}

export interface SettlementWithContext {
  settlement: EventSettlement | null
  context: EventSettlementContext
  calculation: SettlementResult | null
}

export async function loadSettlementWithContext(
  event: SettlementEventInfo,
  options: { canImportRegister: boolean, withAttachmentItems?: boolean },
  conn?: Conn,
): Promise<SettlementWithContext> {
  const [settlement, ownReceiptMap, bookedRevenueMap, registerRows, eventRegisterRows, selfLabel] = await Promise.all([
    loadSettlement(event.id, conn, { withAttachmentItems: options.withAttachmentItems }),
    loadOwnSettlementReceipts([event.id], conn),
    loadBookedRevenueEntries([event.id], 'invoice_date', conn),
    query<any[]>(`SELECT DISTINCT register_number FROM cash_count_positions ORDER BY register_number ASC`, [], conn),
    query<any[]>(
      `SELECT DISTINCT ccp.register_number FROM cash_count_positions ccp INNER JOIN cash_counts cc ON cc.id = ccp.cash_count_id
       WHERE cc.event_id = ? ORDER BY ccp.register_number ASC`,
      [event.id],
      conn,
    ),
    loadSelfLabel(conn),
  ])
  const ownReceipts = ownReceiptMap.get(event.id) ?? []
  const ownCosts = sumOwnReceipts(ownReceipts)
  const bookedRevenue = bookedRevenueMap.get(event.id) ?? []
  const bookedByUs = { revenue: sumBookings(bookedRevenue), costs: ownCosts }
  const bookedFrom = (source: SettlementBooking['source']) => sumBookings(bookedRevenue.filter(booking => booking.source === source))

  let registerCardFees: number | null = null
  if (settlement) {
    const [snapshot] = await query<any[]>(`SELECT register_snapshot FROM event_settlements WHERE id = ?`, [settlement.id], conn)
    const parsed = parseSnapshot(snapshot?.register_snapshot)
    if (parsed) registerCardFees = round2(parsed.card.feesActual + parsed.card.feesEstimated)
  }

  return {
    settlement,
    context: {
      event,
      own_receipts: ownReceipts,
      own_costs: ownCosts,
      booked_by_us: bookedByUs,
      booked_revenue_sources: { cash: bookedFrom('cash'), bank: bookedFrom('bank'), invoices: bookedFrom('invoice') },
      own_costs_changed_by: settlement?.status === 'final' && settlement.finalized_own_costs !== null
        && toCents(settlement.finalized_own_costs) !== toCents(ownCosts)
        ? round2(ownCosts - settlement.finalized_own_costs)
        : null,
      locked: settlement?.status === 'final',
      can_import_register: options.canImportRegister,
      register_card_fees: registerCardFees,
      register_numbers: registerRows.map(row => Number(row.register_number)),
      event_register_numbers: eventRegisterRows.map(row => Number(row.register_number)),
      self_label: selfLabel,
    },
    calculation: settlement ? calculateSettlement(settlementCalcInput(settlement, ownCosts, bookedByUs)) : null,
  }
}

/** Our association's name, used to label our partner row. */
export async function loadSelfLabel(conn?: Conn) {
  return (await loadAssociationShortName(conn) || 'Wir').slice(0, 127)
}

function transferMethod(value: unknown): EventSettlementTransferMethod {
  return value === 'cash' || value === 'any' ? value : 'bank'
}

function parseSnapshot(value: unknown): CashRegisterSettlementSource | null {
  if (!value) return null
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value
    return parsed && typeof parsed === 'object' && parsed.card ? parsed as CashRegisterSettlementSource : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Normalizing and validating a save
// ---------------------------------------------------------------------------

const MAX_PARTNERS = 30

function money(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || Math.abs(parsed) >= 1e8) return null
  return round2(parsed)
}

function optionalNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? round2(parsed) : undefined
}

function text(value: unknown, max: number) {
  return String(value ?? '').trim().slice(0, max)
}

export function normalizeSettlementBody(raw: unknown): { ok: true, value: SaveEventSettlementBody } | { ok: false, error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Ungültige Daten übermittelt.' }
  const input = raw as Record<string, any>
  const invalid = (what: string) => ({ ok: false as const, error: `Ungültige Angabe: ${what}.` })

  if (!Array.isArray(input.partners) || !Array.isArray(input.revenue_lines) || !Array.isArray(input.transfers)) {
    return { ok: false, error: 'Ungültige Daten übermittelt.' }
  }
  if (input.partners.length > MAX_PARTNERS) return { ok: false, error: `Höchstens ${MAX_PARTNERS} Partner erlaubt.` }
  if (input.revenue_lines.length > MAX_RECORD_POSITIONS || input.transfers.length > MAX_RECORD_POSITIONS) return { ok: false, error: TOO_MANY_POSITIONS }

  const partners: EventSettlementPartner[] = []
  const keys = new Set<string>()
  for (const p of input.partners) {
    if (!p || typeof p !== 'object') return invalid('Partner')
    const key = text(p.key, 64)
    if (!key || keys.has(key)) return invalid('Partner')
    keys.add(key)
    const pct = money(p.profit_share_pct)
    const holdsCard = money(p.holds_card ?? 0)
    const holdsCash = money(p.holds_cash ?? 0)
    const retained = money(p.retained_stock ?? 0)
    if (pct === null || pct < 0 || pct > 100) return invalid('Gewinnanteil')
    if (holdsCard === null || holdsCash === null || retained === null || retained < 0) return invalid('Beträge eines Partners')
    if (!Array.isArray(p.cost_lines) || p.cost_lines.length > MAX_RECORD_POSITIONS) return invalid('Ausgaben')
    const costLines: EventSettlementCostLine[] = []
    for (const c of p.cost_lines) {
      const amount = money(c?.amount)
      if (amount === null) return invalid('Ausgabe')
      const attachments = normalizeAttachmentSelection(c?.attachments, 'Belege')
      if (!attachments.ok) return attachments
      costLines.push({
        id: Number(c?.id) > 0 ? Number(c.id) : null,
        description: text(c?.description, 255),
        amount,
        document_missing: Boolean(c?.document_missing),
        attachments: { documentIds: [], fileIds: attachments.value.fileIds },
      })
    }
    partners.push({
      id: Number(p.id) > 0 ? Number(p.id) : null,
      key,
      is_self: Boolean(p.is_self),
      company_id: Number(p.company_id) > 0 ? Number(p.company_id) : null,
      company_name: null,
      label: text(p.label, 127),
      profit_share_pct: pct,
      holds_card: holdsCard,
      holds_cash: holdsCash,
      retained_stock: retained,
      cost_lines: Boolean(p.is_self) ? [] : costLines,
    })
  }

  const revenueLines: EventSettlementRevenueLine[] = []
  for (const l of input.revenue_lines) {
    if (!l || typeof l !== 'object') return invalid('Einnahmenposition')
    const amount = money(l.amount)
    const quantity = optionalNumber(l.quantity)
    const unitPrice = optionalNumber(l.unit_price)
    const importedAmount = optionalNumber(l.imported_amount)
    if (amount === null || quantity === undefined || unitPrice === undefined || importedAmount === undefined) return invalid('Einnahmenposition')
    const kind = EVENT_SETTLEMENT_REVENUE_KINDS.includes(l.kind) ? l.kind : 'other'
    const source = l.source === 'register' ? 'register' : 'manual'
    revenueLines.push({
      id: Number(l.id) > 0 ? Number(l.id) : null,
      kind,
      source,
      source_key: source === 'register' ? (text(l.source_key, 127) || null) : null,
      name: text(l.name, 255),
      quantity,
      unit_price: unitPrice,
      amount: revenueLineAmount({ quantity, unit_price: unitPrice, amount }),
      imported_amount: source === 'register' ? importedAmount : null,
      payment: EVENT_SETTLEMENT_PAYMENTS.includes(l.payment) ? l.payment : null,
      register_conflict: source === 'register' && Boolean(l.register_conflict),
      register_missing: source === 'register' && Boolean(l.register_missing),
    })
  }

  const transfers: EventSettlementTransfer[] = []
  for (const t of input.transfers) {
    if (!t || typeof t !== 'object') return invalid('Ausgleichszahlung')
    // Suggestions are recomputed by the server on every save.
    if (t.is_suggested) continue
    const amount = money(t.amount)
    if (amount === null) return invalid('Ausgleichszahlung')
    const method = transferMethod(t.method)
    const cashBooking = method !== 'bank' ? (t.cash_booking === 'register' ? 'register' : 'handover') : null
    const registerNumber = cashBooking === 'register' ? Number(t.register_number) : null
    if (cashBooking === 'register' && (!Number.isInteger(registerNumber) || registerNumber! < 0 || registerNumber! > 65535)) {
      return { ok: false, error: 'Bitte wähle die Kasse, über die die Barzahlung läuft.' }
    }
    const settledOn = t.settled_on ? String(t.settled_on).slice(0, 10) : null
    if (settledOn && !isLocalDate(settledOn)) return invalid('Datum der Übergabe')
    transfers.push({
      id: Number(t.id) > 0 ? Number(t.id) : null,
      from_key: text(t.from_key, 64),
      to_key: text(t.to_key, 64),
      amount,
      method,
      cash_booking: cashBooking,
      register_number: registerNumber,
      settled_on: method !== 'bank' ? settledOn : null,
      settled_by: method !== 'bank' && settledOn && Number(t.settled_by) > 0 ? Number(t.settled_by) : null,
      is_suggested: false,
    })
  }

  const settlementDate = String(input.settlement_date ?? '').slice(0, 10)
  if (!isLocalDate(settlementDate)) return { ok: false, error: 'Bitte gib ein gültiges Abrechnungsdatum an.' }
  const attachments = normalizeAttachmentSelection(input.attachments, 'Originaldokument')
  if (!attachments.ok) return attachments

  return {
    ok: true,
    value: {
      issued_by_key: input.issued_by_key ? text(input.issued_by_key, 64) : null,
      settlement_date: settlementDate,
      notes: text(input.notes, 5000) || null,
      partners,
      revenue_lines: revenueLines,
      transfers,
      attachments: { documentIds: [], fileIds: attachments.value.fileIds },
    },
  }
}

const HANDOVER_NOT_OURS = 'Zahlungen zwischen anderen Partnern laufen nicht über uns und werden hier nicht als übergeben erfasst.'

/** Structural rules a draft must always meet (finalizing checks the balance on top). */
export function validateSettlementBody(body: SaveEventSettlementBody): string | null {
  const selfCount = body.partners.filter(p => p.is_self).length
  if (selfCount !== 1) return 'Genau ein Partner muss der eigene Verein sein.'
  for (const partner of body.partners) {
    if (!partner.label) return 'Jeder Partner braucht einen Namen.'
    if (!partner.is_self && !partner.company_id) return `Bitte wähle für „${partner.label}“ den Verein oder die Firma aus.`
    for (const line of partner.cost_lines) {
      if (!line.description) return `Jede Ausgabe von „${partner.label}“ braucht eine Beschreibung.`
    }
  }
  const companyIds = body.partners.map(p => p.company_id).filter(Boolean)
  if (new Set(companyIds).size !== companyIds.length) return 'Ein Verein oder eine Firma ist mehrfach als Partner eingetragen.'
  for (const line of body.revenue_lines) {
    if (!line.name) return 'Jede Einnahmenposition braucht eine Bezeichnung.'
  }
  const keys = new Set(body.partners.map(p => p.key))
  for (const transfer of body.transfers) {
    if (!keys.has(transfer.from_key) || !keys.has(transfer.to_key)) return 'Eine Ausgleichszahlung verweist auf einen unbekannten Partner.'
    if (transfer.from_key === transfer.to_key) return 'Eine Ausgleichszahlung muss zwischen zwei verschiedenen Partnern laufen.'
    if (transfer.amount <= 0) return 'Jede Ausgleichszahlung braucht einen Betrag über 0.'
    const involvesUs = body.partners.some(p => p.is_self && (p.key === transfer.from_key || p.key === transfer.to_key))
    if (transfer.cash_booking === 'register' && !involvesUs) {
      return 'Nur Barzahlungen von oder an uns können über eine unserer Kassen gebucht werden.'
    }
    if (transfer.settled_on && !involvesUs) return HANDOVER_NOT_OURS
  }
  if (body.issued_by_key && !keys.has(body.issued_by_key)) return 'Der ausstellende Partner ist unbekannt.'
  return null
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

async function insertId(conn: Conn, sql: string, params: unknown[]) {
  const result: any = await query(sql, params, conn)
  return Number(result.insertId)
}

/**
 * Creates or updates the draft settlement of an event: partners, cost lines, revenue lines and the
 * hand-made transfers are synced by id; suggested transfers are recomputed from the result.
 * Transfers that are already paid (bank position linked) cannot be changed or removed here.
 */
export async function saveSettlement(
  eventId: number,
  body: SaveEventSettlementBody,
  userId: number,
  conn: Conn,
  options: { fromImport?: boolean } = {},
): Promise<{ ok: true, settlementId: number } | { ok: false, error: string }> {
  const existingRow = await loadSettlementRow(eventId, conn)
  if (existingRow?.status === 'final') return { ok: false, error: 'Die Abrechnung ist abgeschlossen und kann nicht mehr geändert werden.' }

  // Companies must exist.
  const companyIds = body.partners.map(p => p.company_id).filter((id): id is number => id !== null)
  if (companyIds.length) {
    const rows = await query<any[]>(`SELECT id FROM companies WHERE id IN (${companyIds.map(() => '?').join(',')})`, companyIds, conn)
    if (rows.length !== new Set(companyIds).size) return { ok: false, error: 'Mindestens ein gewählter Partner existiert nicht.' }
  }
  const memberIds = [...new Set(body.transfers.map(t => t.settled_by).filter((id): id is number => id !== null))]
  if (memberIds.length) {
    const rows = await query<any[]>(`SELECT id FROM members WHERE id IN (${memberIds.map(() => '?').join(',')})`, memberIds, conn)
    if (rows.length !== memberIds.length) return { ok: false, error: 'Das gewählte Mitglied existiert nicht.' }
  }

  let settlementId: number
  if (existingRow) {
    settlementId = Number(existingRow.id)
    await query(`UPDATE event_settlements SET settlement_date = ?, notes = ? WHERE id = ?`, [body.settlement_date, body.notes, settlementId], conn)
  } else {
    settlementId = await insertId(conn,
        `INSERT INTO event_settlements (event_id, status, settlement_date, notes) VALUES (?, 'draft', ?, ?)`,
      [eventId, body.settlement_date, body.notes])
  }

  const current = existingRow ? await loadSettlement(eventId, conn) : null
  const currentPartners = current?.partners ?? []
  const currentTransfers = current?.transfers ?? []

  // Paid transfers are frozen.
  for (const transfer of currentTransfers) {
    if (!transfer.bank_position_id) continue
    const incoming = body.transfers.find(t => t.id === transfer.id)
    // A paid suggestion the client left out (suggestions are dropped on input) simply stays.
    if (!incoming && transfer.is_suggested) continue
    const unchanged = incoming
      && incoming.from_key === transfer.from_key
      && incoming.to_key === transfer.to_key
      && toCents(incoming.amount) === toCents(transfer.amount)
      && incoming.method === transfer.method
    if (!unchanged) return { ok: false, error: 'Eine Ausgleichszahlung ist bereits auf einem Kontoauszug verbucht. Entferne dort zuerst die Position, um sie zu ändern oder zu löschen.' }
  }

  // Partners
  const keyToId = new Map<string, number>()
  const incomingPartnerIds = new Set(body.partners.map(p => p.id).filter(Boolean))
  for (const partner of currentPartners) {
    if (incomingPartnerIds.has(partner.id)) continue
    const paid = currentTransfers.some(t => t.bank_position_id && (t.from_key === partner.key || t.to_key === partner.key))
    if (paid) return { ok: false, error: `„${partner.label}“ hat eine bereits verbuchte Ausgleichszahlung und kann nicht entfernt werden.` }
    for (const line of partner.cost_lines) {
      await saveAttachmentSelection(SETTLEMENT_COST_ENTITY, line.id!, { documentIds: [], fileIds: [] }, userId, conn)
    }
    await query(`DELETE FROM event_settlement_partners WHERE id = ? AND settlement_id = ?`, [partner.id, settlementId], conn)
  }
  for (const [index, partner] of body.partners.entries()) {
    const values = [partner.is_self ? 1 : 0, partner.is_self ? null : partner.company_id, partner.label, partner.profit_share_pct, partner.holds_card, partner.holds_cash, partner.retained_stock, index]
    let partnerId: number
    const existing = partner.id ? currentPartners.find(p => p.id === partner.id) : undefined
    if (existing) {
      partnerId = existing.id!
      await query(
        `UPDATE event_settlement_partners SET is_self = ?, company_id = ?, label = ?, profit_share_pct = ?, holds_card = ?, holds_cash = ?, retained_stock = ?, sort_order = ? WHERE id = ?`,
        [...values, partnerId],
        conn,
      )
    } else {
      partnerId = await insertId(conn,
        `INSERT INTO event_settlement_partners (settlement_id, is_self, company_id, label, profit_share_pct, holds_card, holds_cash, retained_stock, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [settlementId, ...values])
    }
    keyToId.set(partner.key, partnerId)

    // Cost lines of this partner
    const currentLines = existing?.cost_lines ?? []
    const incomingLineIds = new Set(partner.cost_lines.map(l => l.id).filter(Boolean))
    for (const line of currentLines) {
      if (incomingLineIds.has(line.id)) continue
      await saveAttachmentSelection(SETTLEMENT_COST_ENTITY, line.id!, { documentIds: [], fileIds: [] }, userId, conn)
      await query(`DELETE FROM event_settlement_cost_lines WHERE id = ? AND partner_id = ?`, [line.id, partnerId], conn)
    }
    for (const [lineIndex, line] of partner.cost_lines.entries()) {
      const lineValues = [line.description, line.amount, line.document_missing ? 1 : 0, lineIndex]
      let lineId: number
      if (line.id && currentLines.some(l => l.id === line.id)) {
        lineId = line.id
        await query(`UPDATE event_settlement_cost_lines SET description = ?, amount = ?, document_missing = ?, sort_order = ? WHERE id = ?`, [...lineValues, lineId], conn)
      } else {
        lineId = await insertId(conn,
        `INSERT INTO event_settlement_cost_lines (partner_id, description, amount, document_missing, sort_order) VALUES (?, ?, ?, ?, ?)`,
          [partnerId, ...lineValues])
      }
      await saveAttachmentSelection(SETTLEMENT_COST_ENTITY, lineId, line.attachments, userId, conn)
    }
  }

  // Revenue lines
  const currentLines = current?.revenue_lines ?? []
  const incomingRevenueIds = new Set(body.revenue_lines.map(l => l.id).filter(Boolean))
  for (const line of currentLines) {
    if (!incomingRevenueIds.has(line.id)) {
      await query(`DELETE FROM event_settlement_revenue_lines WHERE id = ? AND settlement_id = ?`, [line.id, settlementId], conn)
    }
  }
  for (const [index, line] of body.revenue_lines.entries()) {
    const existing = line.id ? currentLines.find(l => l.id === line.id) : undefined
    // Till values are the server's: only the import creates register lines or sets what the till said.
    const source = existing ? existing.source : (options.fromImport ? line.source : 'manual')
    const sourceKey = existing ? existing.source_key : (source === 'register' ? line.source_key : null)
    const importedAmount = existing ? existing.imported_amount : (source === 'register' ? line.imported_amount : null)
    const lineValues = [
      line.kind, source, sourceKey,
      line.name, line.quantity, line.unit_price, line.amount, importedAmount, line.payment,
      line.register_conflict ? 1 : 0, existing ? (existing.register_missing ? 1 : 0) : (line.register_missing ? 1 : 0), index,
    ]
    if (existing) {
      await query(
        `UPDATE event_settlement_revenue_lines SET kind = ?, source = ?, source_key = ?, name = ?, quantity = ?, unit_price = ?, amount = ?,
                imported_amount = ?, payment = ?, register_conflict = ?, register_missing = ?, sort_order = ? WHERE id = ?`,
        [...lineValues, existing.id],
        conn,
      )
    } else {
      await query(
        `INSERT INTO event_settlement_revenue_lines (kind, source, source_key, name, quantity, unit_price, amount, imported_amount, payment,
                register_conflict, register_missing, sort_order, settlement_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...lineValues, settlementId],
        conn,
      )
    }
  }

  // Hand-made transfers (suggestions are rebuilt below)
  const incomingTransferIds = new Set(body.transfers.map(t => t.id).filter(Boolean))
  for (const transfer of currentTransfers) {
    if (incomingTransferIds.has(transfer.id)) continue
    // Paid suggestions are kept (they were checked above); open ones are rebuilt.
    if (transfer.bank_position_id) continue
    await query(`DELETE FROM event_settlement_transfers WHERE id = ? AND settlement_id = ?`, [transfer.id, settlementId], conn)
  }
  for (const [index, transfer] of body.transfers.entries()) {
    const fromId = keyToId.get(transfer.from_key)
    const toId = keyToId.get(transfer.to_key)
    if (!fromId || !toId) return { ok: false, error: 'Eine Ausgleichszahlung verweist auf einen unbekannten Partner.' }
    const values = [fromId, toId, transfer.amount, transfer.method, transfer.cash_booking, transfer.register_number, transfer.settled_on, transfer.settled_by, index]
    if (transfer.id && currentTransfers.some(t => t.id === transfer.id)) {
      await query(
        `UPDATE event_settlement_transfers SET from_partner_id = ?, to_partner_id = ?, amount = ?, method = ?, cash_booking = ?, register_number = ?,
                settled_on = ?, settled_by = ?, sort_order = ?, is_suggested = 0 WHERE id = ?`,
        [...values, transfer.id],
        conn,
      )
    } else {
      await query(
        `INSERT INTO event_settlement_transfers (from_partner_id, to_partner_id, amount, method, cash_booking, register_number, settled_on, settled_by, sort_order, is_suggested, settlement_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [...values, settlementId],
        conn,
      )
    }
  }

  const issuedById = body.issued_by_key ? keyToId.get(body.issued_by_key) ?? null : null
  await query(`UPDATE event_settlements SET issued_by_partner_id = ? WHERE id = ?`, [issuedById, settlementId], conn)
  await saveAttachmentSelection(SETTLEMENT_ENTITY, settlementId, body.attachments, userId, conn)

  await rebuildSuggestedTransfers(eventId, conn)
  return { ok: true, settlementId }
}

/** Replaces the open suggested transfers with what the current figures suggest. */
export async function rebuildSuggestedTransfers(eventId: number, conn: Conn) {
  const settlement = await loadSettlement(eventId, conn)
  if (!settlement || settlement.status === 'final') return
  for (const transfer of settlement.transfers) {
    if (transfer.is_suggested && !transfer.bank_position_id && !transfer.settled_on) {
      await query(`DELETE FROM event_settlement_transfers WHERE id = ?`, [transfer.id], conn)
    }
  }
  const kept = settlement.transfers.filter(t => !t.is_suggested || t.bank_position_id || t.settled_on)
  const ownCosts = sumOwnReceipts((await loadOwnSettlementReceipts([eventId], conn)).get(eventId) ?? [])
  // Kept suggestions count like hand-made ones: they are fixed now.
  const result = calculateSettlement(settlementCalcInput(
    { ...settlement, transfers: kept.map(t => ({ ...t, is_suggested: false })) },
    ownCosts,
    null,
  ))
  const startOrder = kept.length
  for (const [index, suggestion] of result.suggestedTransfers.entries()) {
    await query(
      `INSERT INTO event_settlement_transfers (settlement_id, from_partner_id, to_partner_id, amount, method, cash_booking, is_suggested, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [settlement.id, Number(suggestion.fromKey), Number(suggestion.toKey), suggestion.amount, suggestion.method,
        suggestion.method !== 'bank' ? 'handover' : null, startOrder + index],
      conn,
    )
  }
}

// ---------------------------------------------------------------------------
// Finalizing, unlocking, settling cash
// ---------------------------------------------------------------------------

export async function finalizeSettlement(eventId: number, userId: number, conn: Conn): Promise<{ ok: true } | { ok: false, error: string }> {
  const settlement = await loadSettlement(eventId, conn)
  if (!settlement) return { ok: false, error: 'Für diese Veranstaltung gibt es noch keine Abrechnung.' }
  if (settlement.status === 'final') return { ok: false, error: 'Die Abrechnung ist bereits abgeschlossen.' }
  if (settlement.revenue_lines.some(line => line.register_conflict)) {
    return { ok: false, error: 'Bei einigen Positionen hat sich der Kassenwert seit der Bearbeitung geändert. Übernimm den Kassenwert oder bestätige deinen Wert, bevor du abschließt.' }
  }
  const ownCosts = sumOwnReceipts((await loadOwnSettlementReceipts([eventId], conn)).get(eventId) ?? [])
  const result = calculateSettlement(settlementCalcInput(settlement, ownCosts, null))
  const blocking = result.issues.find(issue => issue.blocking)
  if (blocking) {
    const messages: Record<string, string> = {
      sharesNot100: 'Die Gewinnanteile ergeben zusammen nicht 100 %.',
      selfMissing: 'Der eigene Verein fehlt unter den Partnern.',
      selfDuplicate: 'Der eigene Verein ist mehrfach eingetragen.',
      unbalanced: 'Die Ausgleichszahlungen gleichen die Salden noch nicht aus.',
      transferInvalid: 'Mindestens eine Ausgleichszahlung ist ungültig.',
      noPartners: 'Die Abrechnung hat keine Partner.',
    }
    return { ok: false, error: messages[blocking.code] ?? 'Die Abrechnung ist noch nicht vollständig.' }
  }
  // Suggestions become fixed transfers.
  await query(`UPDATE event_settlement_transfers SET is_suggested = 0 WHERE settlement_id = ?`, [settlement.id], conn)
  await query(
    `UPDATE event_settlements SET status = 'final', finalized_at = ?, finalized_by = ?, finalized_own_costs = ? WHERE id = ?`,
    [utcNowSql(), userId, ownCosts, settlement.id],
    conn,
  )
  return { ok: true }
}

export async function unlockSettlement(eventId: number, conn: Conn): Promise<{ ok: true } | { ok: false, error: string }> {
  const row = await loadSettlementRow(eventId, conn)
  if (!row) return { ok: false, error: 'Für diese Veranstaltung gibt es noch keine Abrechnung.' }
  if (row.status !== 'final') return { ok: false, error: 'Die Abrechnung ist nicht abgeschlossen.' }
  await query(
    `UPDATE event_settlements SET status = 'draft', finalized_at = NULL, finalized_by = NULL, finalized_own_costs = NULL WHERE id = ?`,
    [row.id],
    conn,
  )
  return { ok: true }
}

/**
 * Marks a transfer as handed over in cash (or clears it). Allowed on a finalized settlement too —
 * the money usually changes hands after the settlement is written.
 */
export async function settleCashTransfer(
  eventId: number,
  transferId: number,
  input: { settled_on: string | null, settled_by: number | null, cash_booking: 'handover' | 'register', register_number: number | null },
  conn: Conn,
): Promise<{ ok: true } | { ok: false, error: string }> {
  const settlement = await loadSettlement(eventId, conn)
  const transfer = settlement?.transfers.find(t => t.id === transferId)
  if (!settlement || !transfer) return { ok: false, error: 'Die Ausgleichszahlung existiert nicht.' }
  if (transfer.bank_position_id) return { ok: false, error: 'Die Ausgleichszahlung ist bereits auf einem Kontoauszug verbucht.' }
  if (transfer.method === 'bank') return { ok: false, error: 'Nur Barzahlungen werden als übergeben markiert; Überweisungen werden über den Kontoauszug bestätigt.' }
  if (input.settled_on && !isLocalDate(input.settled_on)) return { ok: false, error: 'Bitte gib ein gültiges Datum an.' }
  const involvesUs = settlement.partners.some(p => p.is_self && (p.key === transfer.from_key || p.key === transfer.to_key))
  if (!involvesUs) return { ok: false, error: HANDOVER_NOT_OURS }
  if (input.cash_booking === 'register') {
    if (input.register_number === null || !Number.isInteger(input.register_number) || input.register_number < 0) {
      return { ok: false, error: 'Bitte wähle die Kasse, über die die Barzahlung läuft.' }
    }
  }
  if (input.settled_by) {
    const [member] = await query<any[]>(`SELECT id FROM members WHERE id = ?`, [input.settled_by], conn)
    if (!member) return { ok: false, error: 'Das gewählte Mitglied existiert nicht.' }
  }
  await query(
    `UPDATE event_settlement_transfers SET settled_on = ?, settled_by = ?, cash_booking = ?, register_number = ?, is_suggested = 0 WHERE id = ?`,
    [input.settled_on, input.settled_on ? input.settled_by : null, input.cash_booking, input.cash_booking === 'register' ? input.register_number : null, transferId],
    conn,
  )
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Import from the kassensystem
// ---------------------------------------------------------------------------

/** Lines the till's figures become: items, other sales, deposit, donations, payments of our members. */
export function registerImportLines(source: CashRegisterSettlementSource): RegisterImportLine[] {
  const lines: RegisterImportLine[] = source.items.map(item => ({
    source_key: item.key,
    kind: 'item',
    name: item.name,
    quantity: item.quantity,
    unit_price: item.unitPrice,
    amount: round2(item.revenue),
    payment: null,
  }))
  const extra = (key: string, kind: RegisterImportLine['kind'], name: string, cash: number, card: number) => {
    const amount = round2(cash + card)
    if (toCents(amount) === 0) return
    lines.push({
      source_key: key,
      kind,
      name,
      quantity: null,
      unit_price: null,
      amount,
      payment: toCents(card) === 0 ? 'cash' : toCents(cash) === 0 ? 'card' : 'mixed',
    })
  }
  if (toCents(source.otherSales) !== 0) {
    lines.push({ source_key: 'other-sales', kind: 'other', name: 'Gutscheine und sonstige Verkäufe', quantity: null, unit_price: null, amount: round2(source.otherSales), payment: null })
  }
  extra('deposit', 'deposit', 'Pfand (Saldo)', source.deposit.cash, source.deposit.card)
  extra('donations', 'donation', 'Spenden', source.donations.cash, source.donations.card)
  extra('payments', 'other', 'Zahlungen des Vereins', source.payments.cash, source.payments.card)
  return lines
}

export interface RegisterImportSummary {
  first: boolean
  added: number
  updated: number
  conflicts: number
  missing: number
}

export async function importRegisterIntoSettlement(
  eventId: number,
  source: CashRegisterSettlementSource,
  defaults: { selfLabel: string, settlementDate: string },
  userId: number,
  conn: Conn,
): Promise<{ ok: true, summary: RegisterImportSummary } | { ok: false, error: string }> {
  let settlement = await loadSettlement(eventId, conn)
  if (settlement?.status === 'final') return { ok: false, error: 'Die Abrechnung ist abgeschlossen und kann nicht mehr geändert werden.' }

  const first = !settlement || !settlement.revenue_lines.some(line => line.source === 'register')
  if (!settlement) {
    const created = await saveSettlement(eventId, {
      issued_by_key: null,
      settlement_date: defaults.settlementDate,
      notes: null,
      partners: [{ id: null, key: 'new-self', is_self: true, company_id: null, company_name: null, label: defaults.selfLabel, profit_share_pct: 100, holds_card: 0, holds_cash: 0, retained_stock: 0, cost_lines: [] }],
      revenue_lines: [],
      transfers: [],
      attachments: { documentIds: [], fileIds: [] },
    }, userId, conn)
    if (!created.ok) return created
    settlement = (await loadSettlement(eventId, conn))!
  }

  const merge = mergeRegisterImport(settlement.revenue_lines, registerImportLines(source))
  const body: SaveEventSettlementBody = {
    issued_by_key: settlement.issued_by_key,
    settlement_date: settlement.settlement_date,
    notes: settlement.notes,
    partners: settlement.partners.map((partner) => {
      // Card money lands on our SumUp: the first import pre-fills what we hold by card.
      if (first && partner.is_self) {
        return { ...partner, holds_card: round2(source.revenueCard + source.deposit.card + source.donations.card + source.payments.card) }
      }
      return partner
    }),
    revenue_lines: merge.lines.map(line => ({ ...line })),
    transfers: settlement.transfers.filter(t => !t.is_suggested),
    attachments: settlement.attachments,
  }

  const saved = await saveSettlement(eventId, body, userId, conn, { fromImport: true })
  if (!saved.ok) return saved
  const fresh = (await loadSettlement(eventId, conn))!
  for (const line of merge.lines) {
    if (line.source !== 'register' || !line.source_key) continue
    const target = fresh.revenue_lines.find(l => l.source === 'register' && l.source_key === line.source_key)
    if (!target) continue
    await query(
      `UPDATE event_settlement_revenue_lines SET imported_amount = ?, register_conflict = ?, register_missing = ? WHERE id = ?`,
      [line.imported_amount, line.register_conflict ? 1 : 0, line.register_missing ? 1 : 0, target.id],
      conn,
    )
  }
  await query(
    `UPDATE event_settlements SET register_imported_at = ?, register_snapshot = ? WHERE id = ?`,
    [utcNowSql(), JSON.stringify(source), fresh.id],
    conn,
  )
  await rebuildSuggestedTransfers(eventId, conn)

  return {
    ok: true,
    summary: { first, added: merge.added, updated: merge.updated, conflicts: merge.conflicts, missing: merge.missing },
  }
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

/** Condition on event `e`: revenue or costs of it are booked in the period. */
export function eventBookedInPeriod(filters: Pick<FinanceAnalysisFilters, 'startDate' | 'endDate' | 'receiptDateField' | 'invoiceDateField'>) {
  const { startDate, endDate, receiptDateField, invoiceDateField } = filters
  const sql = `(
  EXISTS (SELECT 1 FROM bank_statement_positions bsp
          WHERE bsp.event_id = e.id AND bsp.position_type = 'event' AND bsp.position_date BETWEEN ? AND ?)
  OR EXISTS (SELECT 1 FROM cash_counts cc
             WHERE cc.event_id = e.id AND DATE(cc.counted_after_at) BETWEEN ? AND ?)
  OR EXISTS (SELECT 1 FROM event_cost_centre_splits eccs
             INNER JOIN receipt_positions rp ON rp.cost_centre = eccs.cost_centre_id
             INNER JOIN receipts r ON r.id = rp.receipt_id
             LEFT JOIN reimbursement_positions rlink ON rlink.receipt_id = r.id
             LEFT JOIN reimbursements reimb ON reimb.id = rlink.reimbursement_id
             WHERE eccs.event_id = e.id AND r.status <> 'cancelled'
               AND ${getReceiptDateExpression(receiptDateField)} BETWEEN ? AND ?)
  OR EXISTS (SELECT 1 FROM event_cost_centre_splits eccs
             INNER JOIN invoice_positions ip ON ip.cost_centre = eccs.cost_centre_id
             INNER JOIN invoices i ON i.id = ip.invoice_id
             WHERE eccs.event_id = e.id AND i.status IN ('open', 'paid')
               AND ${getInvoiceDateColumn(invoiceDateField)} BETWEEN ? AND ?)
)`
  return { sql, params: [startDate, endDate, startDate, endDate, startDate, endDate, startDate, endDate] }
}

/** Our costs (see loadOwnSettlementReceipts), dated like the receipts in the analysis, in the order they were entered. */
async function loadBookedCostEntries(eventIds: number[], receiptDateField: FinanceAnalysisReceiptDateField, conn?: Conn): Promise<Map<number, SettlementBooking[]>> {
  const rows = await query<any[]>(
    `SELECT eccs.event_id, r.id, r.status, ${getReceiptDateExpression(receiptDateField)} AS booked_on, cc.id AS cost_centre_id, cc.code, cc.name,
            s.id AS sphere_id, s.code AS sphere_code, s.name AS sphere_name, SUM(rp.amount) AS total
     FROM event_cost_centre_splits eccs
     INNER JOIN receipt_positions rp ON rp.cost_centre = eccs.cost_centre_id
     INNER JOIN receipts r ON r.id = rp.receipt_id
     INNER JOIN cost_centres cc ON cc.id = rp.cost_centre
     INNER JOIN spheres s ON s.id = rp.sphere
     LEFT JOIN reimbursement_positions rlink ON rlink.receipt_id = r.id
     LEFT JOIN reimbursements reimb ON reimb.id = rlink.reimbursement_id
     WHERE eccs.event_id IN (${eventIds.map(() => '?').join(',')})
       AND r.status <> 'cancelled'
     GROUP BY eccs.event_id, r.id, r.status, booked_on, cc.id, cc.code, cc.name, s.id, s.code, s.name
     ORDER BY r.id ASC, cc.id ASC, s.id ASC`,
    eventIds,
    conn,
  )
  const result = new Map<number, SettlementBooking[]>()
  for (const row of rows) {
    const eventId = Number(row.event_id)
    const entries = result.get(eventId) ?? []
    entries.push({
      date: String(row.booked_on).slice(0, 10),
      amount: round2(Number(row.total || 0)),
      source: 'receipt',
      status: String(row.status),
      splits: [positionSplit(row)],
    })
    result.set(eventId, entries)
  }
  return result
}

/** One dated piece of an adjustment on one cost centre (null: event without cost centres). */
export interface SettlementAdjustmentPart {
  date: string
  split: FinanceAnalysisCostCentreSplit | null
  revenue_adjustment: number
  cost_adjustment: number
}

export interface SettlementAdjustment {
  event_id: number
  event_name: string
  /** The event's end day. */
  date: string
  /** Both adjustments: only the part that falls into the period, see spreadSettlementAdjustment. */
  revenue_adjustment: number
  cost_adjustment: number
  /** The same amounts by day and cost centre. */
  parts: SettlementAdjustmentPart[]
  /** From here on: figures of the whole event. */
  share_revenue: number
  /** Everything we bear: our share, goods we kept and receipts changed after finalizing. */
  share_costs: number
  booked_revenue: number
  booked_costs: number
}

/**
 * The correction amounts of every final settlement that fall into the period: an event shows up
 * when it ended in it, or when a booking in it (late card payout, late receipt) holds the partners' part.
 * Costs are the ones the settlement was finalized with: a receipt that comes later stays ours in full.
 *
 * Like the bookings they correct, the parts follow the filters: one taken out of a receipt or invoice
 * counts when that one does (status, cost centre), event takings count whole, as in the analysis.
 */
export async function loadSettlementAdjustments(
  filters: FinanceAnalysisFilters,
  costCentreIds: number[] = [],
  conn?: Conn,
): Promise<SettlementAdjustment[]> {
  const { startDate, endDate, receiptDateField, invoiceDateField } = filters
  const bookedInPeriod = eventBookedInPeriod(filters)
  const rows = await query<any[]>(
    `SELECT e.id, e.name, DATE(e.ends_at) AS end_date
     FROM event_settlements es INNER JOIN events e ON e.id = es.event_id
     WHERE es.status = 'final' AND (DATE(e.ends_at) BETWEEN ? AND ? OR ${bookedInPeriod.sql})
     ORDER BY e.ends_at ASC, e.id ASC`,
    [startDate, endDate, ...bookedInPeriod.params],
    conn,
  )
  if (!rows.length) return []
  const eventIds = rows.map(row => Number(row.id))
  const [settlements, bookedCosts, bookedRevenue, splitsByEventId] = await Promise.all([
    loadSettlements(eventIds, conn),
    loadBookedCostEntries(eventIds, receiptDateField, conn),
    loadBookedRevenueEntries(eventIds, invoiceDateField, conn),
    loadEventCostCentreSplits(eventIds),
  ])
  const inPeriod = (date: string) => date >= startDate && date <= endDate
  const selected = new Set(costCentreIds)
  const statuses = { receipt: filters.statuses as string[], invoice: filters.invoiceStatuses as string[] }
  /** The pieces of one adjustment that the filters show, split to the cent over their cost centres. */
  const visibleParts = (adjustment: number, bookings: SettlementBooking[], unbooked: Omit<SettlementBooking, 'amount'>, kind: 'revenue' | 'cost') =>
    spreadSettlementAdjustment(adjustment, bookings, unbooked).flatMap((booking): SettlementAdjustmentPart[] => {
      if (!inPeriod(booking.date)) return []
      if ((booking.source === 'receipt' || booking.source === 'invoice') && !statuses[booking.source].includes(booking.status ?? '')) return []
      const byCostCentre = kind === 'cost' || booking.source === 'invoice'
      const toPart = (split: FinanceAnalysisCostCentreSplit | null, cents: number): SettlementAdjustmentPart => ({
        date: booking.date,
        split,
        revenue_adjustment: kind === 'revenue' ? fromCents(cents) : 0,
        cost_adjustment: kind === 'cost' ? fromCents(cents) : 0,
      })
      if (!booking.splits.length) return [toPart(null, toCents(booking.amount))]
      const shares = largestRemainder(toCents(booking.amount), booking.splits.map(split => split.allocation_percentage))
      return booking.splits
        .map((split, index) => toPart(split, shares[index]!))
        .filter(part => !byCostCentre || !selected.size || selected.has(part.split!.cost_centre_id))
    })

  const result: SettlementAdjustment[] = []
  for (const row of rows) {
    const eventId = Number(row.id)
    const settlement = settlements.get(eventId)
    if (!settlement) continue
    const revenueEntries = bookedRevenue.get(eventId) ?? []
    const costEntries = bookedCosts.get(eventId) ?? []
    const bookedByUs = { revenue: sumBookings(revenueEntries), costs: sumBookings(costEntries) }
    const calc = calculateSettlement(settlementCalcInput(settlement, bookedByUs.costs, bookedByUs))
    if (!calc.own || calc.own.revenueAdjustment === null || calc.own.costAdjustment === null) continue
    const endDay = String(row.end_date).slice(0, 10)
    const unbooked = { date: endDay, source: 'event' as const, status: null, splits: splitsByEventId.get(eventId) ?? [] }
    const settledCosts = settledBookings(costEntries, settlement.finalized_own_costs ?? bookedByUs.costs)
    const parts = [
      ...visibleParts(calc.own.revenueAdjustment, revenueEntries, unbooked, 'revenue'),
      ...visibleParts(calc.own.costAdjustment, settledCosts, unbooked, 'cost'),
    ]
    const revenueAdjustment = round2(parts.reduce((total, part) => total + part.revenue_adjustment, 0))
    const costAdjustment = round2(parts.reduce((total, part) => total + part.cost_adjustment, 0))
    if (!inPeriod(endDay) && toCents(revenueAdjustment) === 0 && toCents(costAdjustment) === 0) continue
    result.push({
      event_id: eventId,
      event_name: String(row.name),
      date: endDay,
      revenue_adjustment: revenueAdjustment,
      cost_adjustment: costAdjustment,
      parts,
      share_revenue: calc.own.shareRevenue,
      share_costs: round2(calc.own.shareCosts + calc.own.retainedStock + calc.own.unsettledCosts),
      booked_revenue: bookedByUs.revenue,
      booked_costs: bookedByUs.costs,
    })
  }
  return result
}

