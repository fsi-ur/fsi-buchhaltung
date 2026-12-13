import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PoolConnection } from 'mariadb'
import saveSettlementHandler from '~/server/api/events/[id]/settlement/index.put'
import finalizeHandler from '~/server/api/events/[id]/settlement/finalize.post'
import unlockHandler from '~/server/api/events/[id]/settlement/unlock.post'
import { requireAuth } from '~/server/utils/api/guards'
import { normalizeBankStatementBody, validateBankStatementRelations } from '~/server/utils/bankStatements'
import { buildCashLedger } from '~/server/utils/cashPosition'
import { getDbConnection, query, withAuditTransaction } from '~/server/utils/db'
import { loadSettlementAppendixItems } from '~/server/utils/eventSettlementAppendix'
import { importRegisterIntoSettlement, loadSettlement, loadSettlementEvent, loadSettlementWithContext, settleCashTransfer } from '~/server/utils/eventSettlements'
import { canReadFile } from '~/server/utils/fileAccess'
import { attachFileToEntity } from '~/server/utils/files'
import { buildFinanceAnalysisPdf } from '~/server/utils/financeAnalysisPdf'
import { loadFinanceAnalysis } from '~/server/utils/financeAnalysis/load'
import { loadFinanceAnalysisMissingSettlements } from '~/server/utils/financeAnalysis/settlements'
import { allocateSettlementAdjustments } from '~/shared/financeAnalysisGrouping'
import type { CashRegisterSettlementSource } from '~/shared/cashRegisterView'
import type { EventSettlement, EventSettlementTransfer } from '~/types/eventSettlement'
import { InvoiceStatus } from '~/types/invoice'
import { ReceiptStatus } from '~/types/receipt'
import { signIn, type SignedInUser } from '../helpers/auth'
import { auditRowsFor, resetDatabase } from '../helpers/db'
import { callHandler } from '../helpers/handler'
import {
  createCompany,
  createCostCentre,
  createEvent,
  createFinanceAccount,
  createMember,
  createReceipt,
  createSphere,
  resetFixtureCounter,
} from '../helpers/fixtures'

const FILTERS = {
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  statuses: Object.values(ReceiptStatus),
  receiptDateField: 'receipt_date' as const,
  invoiceStatuses: Object.values(InvoiceStatus),
  invoiceDateField: 'invoice_date' as const,
  costCentreId: null,
  includeChildCostCentres: false,
  accountIds: [] as number[],
}

/**
 * The scenario: a joint event, 50 / 50 with one partner. We took 1000 € cash and paid a 200 € receipt;
 * the partner spent 100 €. Profit 700 → 350 each. We keep 1000 − 200 and owe the partner 450.
 */
describe('event settlements (Partner-Abrechnung)', () => {
  let editor: SignedInUser
  let eventId: number
  let partnerCompanyId: number
  let sphereId: number
  let costCentreId: number
  let memberId: number

  beforeEach(async () => {
    await resetDatabase()
    resetFixtureCounter()
    editor = await signIn({ permissions: ['settlements.view', 'settlements.edit', 'settlements.unlock'] })
    memberId = await createMember()
    sphereId = await createSphere({ code: 'SP3', name: 'Zweckbetrieb' })
    costCentreId = await createCostCentre({ code: 'KST7', name: 'PT-Party' })
    partnerCompanyId = await createCompany({ name: 'Verein Chemie' })
    eventId = await createEvent({ name: 'PT-Party', startsAt: '2026-10-29 21:00:00', endsAt: '2026-10-30 03:00:00' })
    await query(`UPDATE events SET is_joint_event = 1 WHERE id = ?`, [eventId])
    await query(
      `INSERT INTO event_cost_centre_splits (event_id, sphere_id, cost_centre_id, allocation_percentage) VALUES (?, ?, ?, 100)`,
      [eventId, sphereId, costCentreId],
    )
    await createReceipt({ status: 'paid', receiptDate: '2026-10-28', positions: [{ sphere: sphereId, costCentre: costCentreId, amount: 200 }] })
  })

  function body(transfers: Array<Partial<EventSettlementTransfer>> = []) {
    return {
      issued_by_key: null,
      settlement_date: '2026-11-05',
      notes: null,
      partners: [
        { key: 'self', is_self: true, company_id: null, label: 'FSi', profit_share_pct: 50, holds_card: 0, holds_cash: 1000, retained_stock: 0, cost_lines: [] },
        {
          key: 'chemie', is_self: false, company_id: partnerCompanyId, label: 'Chemie', profit_share_pct: 50, holds_card: 0, holds_cash: 0, retained_stock: 0,
          cost_lines: [{ description: 'Deko', amount: 100, document_missing: false, attachments: { documentIds: [], fileIds: [] } }],
        },
      ],
      revenue_lines: [{ kind: 'other', source: 'manual', name: 'Eintritt und Getränke', quantity: null, unit_price: null, amount: 1000, imported_amount: null, payment: null }],
      transfers,
      attachments: { documentIds: [], fileIds: [] },
    }
  }

  /** Saved partners get their row id as key: label → key. */
  function partnerKeys(settlement: EventSettlement) {
    return Object.fromEntries(settlement.partners.map(p => [p.label, p.key])) as Record<string, string>
  }

  async function save(transfers: Array<Partial<EventSettlementTransfer>> = [], user = editor) {
    const { result } = await callHandler(saveSettlementHandler, { token: user.token, method: 'PUT', params: { id: eventId }, body: body(transfers) })
    return result
  }

  async function finalize() {
    const { result } = await callHandler(finalizeHandler, { token: editor.token, method: 'POST', params: { id: eventId } })
    return result
  }

  it('suggests the balancing transfer, finalizes and then locks the settlement', async () => {
    expect(await save()).toMatchObject({ ok: true })
    const draft = await loadSettlement(eventId)
    const keys = partnerKeys(draft!)
    expect(draft?.transfers).toEqual([
      expect.objectContaining({ from_key: keys.FSi, to_key: keys.Chemie, amount: 450, is_suggested: true }),
    ])

    expect(await finalize()).toEqual({ ok: true })
    const final = await loadSettlement(eventId)
    expect(final).toMatchObject({ status: 'final', finalized_own_costs: 200 })
    expect(final?.transfers[0]?.is_suggested).toBe(false)

    expect(await save()).toMatchObject({ ok: false })

    const { result: unlocked } = await callHandler(unlockHandler, { token: editor.token, method: 'POST', params: { id: eventId } })
    expect(unlocked).toEqual({ ok: true })
    expect((await loadSettlement(eventId))?.status).toBe('draft')
  })

  it('tops up a hand-made transfer with a suggestion for the rest', async () => {
    await save([{ from_key: 'self', to_key: 'chemie', amount: 100, method: 'bank' }])
    const transfers = (await loadSettlement(eventId))!.transfers
    expect(transfers.map(t => [t.amount, t.is_suggested]).sort()).toEqual([[100, false], [350, true]])
  })

  it('refuses to finalize while the profit shares do not add up to 100 %', async () => {
    const draft = body()
    draft.partners[1]!.profit_share_pct = 40
    await callHandler(saveSettlementHandler, { token: editor.token, method: 'PUT', params: { id: eventId }, body: draft })
    expect(await finalize()).toEqual({ ok: false, error: expect.stringContaining('100 %') })
    expect((await loadSettlement(eventId))?.status).toBe('draft')
  })

  it('lists costs by amount, and the appendix in the same order with the same numbers', async () => {
    const big = await createReceipt({ status: 'paid', receiptDate: '2026-10-30', positions: [{ sphere: sphereId, costCentre: costCentreId, amount: 500 }] })
    const draft = body()
    const line = { description: 'Deko', amount: 100, document_missing: true, attachments: { documentIds: [], fileIds: [] } }
    draft.partners[1]!.cost_lines = [line, { ...line, description: 'Musik', amount: 300 }]
    draft.partners.reverse()
    await callHandler(saveSettlementHandler, { token: editor.token, method: 'PUT', params: { id: eventId }, body: draft })

    const info = (await loadSettlementEvent(eventId))!
    const { settlement, context } = await loadSettlementWithContext(info, { canImportRegister: false })
    expect(context.own_receipts.map(r => r.amount)).toEqual([500, 200])
    const appendix = await loadSettlementAppendixItems({ event: info, settlement: settlement!, ownReceipts: context.own_receipts, includeOwnReceipts: true })
    if (!appendix.ok) throw new Error(appendix.error)
    expect(appendix.items[0]!.id).toBe(big)
    expect(appendix.items.map(item => item.number)).toEqual(['1.1', '1.2', '2.1', '2.2'])
    expect(appendix.items.slice(2).map(item => item.label)).toEqual([expect.stringContaining('Musik'), expect.stringContaining('Deko')])
  })

  it('needs settlements.edit to save', async () => {
    const viewer = await signIn({ permissions: ['settlements.view'] })
    expect(await save([], viewer)).toMatchObject({ ok: false })
    expect(await loadSettlement(eventId)).toBeNull()
  })

  it('imports the till figures and keeps a hand-edited line on re-import', async () => {
    const source: CashRegisterSettlementSource = {
      items: [{ key: 'beer', name: 'Bier', quantity: 100, unitPrice: 3, revenue: 300 }],
      otherSales: 0,
      revenueCash: 300,
      revenueCard: 0,
      deposit: { cash: 0, card: 0 },
      donations: { cash: 0, card: 0 },
      payments: { cash: 0, card: 0 },
      card: { feesActual: 0, feesEstimated: 0, payout: 0 },
      stands: [],
    }
    const run = (input: CashRegisterSettlementSource) => withAuditTransaction({ id: editor.id }, conn =>
      importRegisterIntoSettlement(eventId, input, { selfLabel: 'FSi', settlementDate: '2026-11-05' }, editor.id, conn))

    expect(await run(source)).toMatchObject({ ok: true })
    let settlement = await loadSettlement(eventId)
    const beer = settlement?.revenue_lines.find(line => line.source_key?.includes('beer'))
    expect(beer).toMatchObject({ source: 'register', amount: 300, imported_amount: 300 })

    // Someone corrects the beer line by hand; the till later reports a different figure.
    await query(`UPDATE event_settlement_revenue_lines SET amount = 290 WHERE id = ?`, [beer!.id])
    expect(await run({ ...source, items: [{ ...source.items[0]!, quantity: 110, revenue: 330 }] })).toMatchObject({ ok: true })
    settlement = await loadSettlement(eventId)
    expect(settlement?.revenue_lines.find(line => line.id === beer!.id)).toMatchObject({ amount: 290, imported_amount: 330, register_conflict: true })
  })

  describe('paying the transfers', () => {
    let conn: PoolConnection
    let accountId: number

    beforeEach(async () => {
      accountId = await createFinanceAccount({ isDefault: true })
      conn = await getDbConnection()
    })
    afterEach(() => conn.release())

    function statement(transferId: number, amount: number) {
      return normalizeBankStatementBody({
        account_id: accountId,
        statement_number: 'KA-9',
        checked_by: memberId,
        statement_date: '2026-11-10 10:00:00',
        positions: [{ position_type: 'settlement', position_date: '2026-11-10', amount, settlement_transfer_id: transferId }],
      } as any)
    }

    it('links a bank position only to a bank transfer that involves us, with the right sign', async () => {
      const otherCompany = await createCompany({ name: 'Verein Physik' })
      const withThird = body([{ from_key: 'self', to_key: 'chemie', amount: 450, method: 'bank' }])
      withThird.partners.push({ key: 'physik', is_self: false, company_id: otherCompany, label: 'Physik', profit_share_pct: 0, holds_card: 0, holds_cash: 0, retained_stock: 0, cost_lines: [] })
      withThird.transfers.push({ from_key: 'chemie', to_key: 'physik', amount: 10, method: 'bank' }, { from_key: 'chemie', to_key: 'self', amount: 5, method: 'cash' })
      const { result } = await callHandler(saveSettlementHandler, { token: editor.token, method: 'PUT', params: { id: eventId }, body: withThird })
      expect(result).toMatchObject({ ok: true })

      const saved = (await loadSettlement(eventId))!
      const keys = partnerKeys(saved)
      const transfers = saved.transfers.filter(t => !t.is_suggested)
      const ours = transfers.find(t => t.to_key === keys.Chemie && t.method === 'bank')!.id!
      const between = transfers.find(t => t.to_key === keys.Physik)!.id!
      const cash = transfers.find(t => t.method === 'cash')!.id!

      expect(await validateBankStatementRelations(statement(ours, -450), conn)).toBeNull()
      expect(await validateBankStatementRelations(statement(ours, 450), conn)).toContain('negativ')
      expect(await validateBankStatementRelations(statement(between, -10), conn)).toContain('von oder an uns')
      expect(await validateBankStatementRelations(statement(cash, 5), conn)).toContain('Überweisung')
    })

    async function countRegister(countedAt: string, amount: number) {
      const result: any = await query(
        `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at)
         VALUES (NULL, ?, ?, ?, NULL, ?)`,
        [memberId, memberId, memberId, countedAt],
      )
      await query(
        `INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, 1, ?, ?)`,
        [Number(result.insertId), amount, amount],
      )
    }

    async function payInCash(booking: 'register' | 'handover') {
      await save([{ from_key: 'self', to_key: 'chemie', amount: 450, method: 'cash', cash_booking: booking, register_number: booking === 'register' ? 1 : null }])
      const transferId = (await loadSettlement(eventId))!.transfers.find(t => !t.is_suggested)!.id!
      const result = await withAuditTransaction({ id: editor.id }, c => settleCashTransfer(eventId, transferId, {
        settled_on: '2026-11-06', settled_by: memberId, cash_booking: booking, register_number: booking === 'register' ? 1 : null,
      }, c))
      expect(result).toEqual({ ok: true })
    }

    it('lowers the register balance for a cash transfer paid through it', async () => {
      await countRegister('2026-11-01 10:00:00', 1000)
      await payInCash('register')
      await countRegister('2026-11-20 10:00:00', 550)

      const ledger = await buildCashLedger('2026-12-31')
      expect(ledger.rows.filter(row => row.type === 'cashSettlement')).toEqual([
        expect.objectContaining({ register_number: 1, delta_amount: -450 }),
      ])
      expect(ledger.discrepancies).toEqual([])
    })

    it('lowers the register balance for a cash transfer paid on the day of the count', async () => {
      await countRegister('2026-11-06 10:00:00', 1000)
      await payInCash('register')
      expect((await buildCashLedger('2026-12-31')).finalCash).toBe(550)
      await countRegister('2026-11-20 10:00:00', 550)
      expect((await buildCashLedger('2026-12-31')).discrepancies).toEqual([])
    })

    it('lets a transfer without a fixed method be paid either way, but only once', async () => {
      await countRegister('2026-11-01 10:00:00', 1000)
      await save([{ from_key: 'self', to_key: 'chemie', amount: 450, method: 'any' }])
      const transfer = (await loadSettlement(eventId))!.transfers.find(t => !t.is_suggested)!
      expect(transfer.method).toBe('any')
      expect(await validateBankStatementRelations(statement(transfer.id!, -450), conn)).toBeNull()

      const settled = await withAuditTransaction({ id: editor.id }, c => settleCashTransfer(eventId, transfer.id!, {
        settled_on: '2026-11-06', settled_by: memberId, cash_booking: 'register', register_number: 1,
      }, c))
      expect(settled).toEqual({ ok: true })
      expect(await validateBankStatementRelations(statement(transfer.id!, -450), conn)).toContain('bar übergeben')
      const ledger = await buildCashLedger('2026-12-31')
      expect(ledger.rows.filter(row => row.type === 'cashSettlement')).toEqual([
        expect.objectContaining({ register_number: 1, delta_amount: -450 }),
      ])
    })

    it('does not record a handover between two other partners', async () => {
      const withThird = body([{ from_key: 'chemie', to_key: 'physik', amount: 10, method: 'cash' }])
      const physik = await createCompany({ name: 'Verein Physik' })
      withThird.partners.push({ key: 'physik', is_self: false, company_id: physik, label: 'Physik', profit_share_pct: 0, holds_card: 0, holds_cash: 0, retained_stock: 0, cost_lines: [] })
      const put = (payload: unknown) => callHandler(saveSettlementHandler, { token: editor.token, method: 'PUT', params: { id: eventId }, body: payload })
      expect((await put(withThird)).result).toMatchObject({ ok: true })

      const between = (await loadSettlement(eventId))!.transfers.find(t => !t.is_suggested)!.id!
      expect(await settleCashTransfer(eventId, between, { settled_on: '2026-11-06', settled_by: null, cash_booking: 'handover', register_number: null }, conn))
        .toMatchObject({ ok: false })
      withThird.transfers[0]!.settled_on = '2026-11-06'
      expect((await put(withThird)).result).toMatchObject({ ok: false })
    })

    it('leaves the registers alone for a handover', async () => {
      await countRegister('2026-11-01 10:00:00', 1000)
      await payInCash('handover')
      await countRegister('2026-11-20 10:00:00', 1000)

      const ledger = await buildCashLedger('2026-12-31')
      expect(ledger.rows.some(row => row.type === 'cashSettlement')).toBe(false)
      expect(ledger.discrepancies).toEqual([])
    })
  })

  it('books only our share in the analysis, on the event cost centres', async () => {
    // Our books: the takings counted at the event, the receipt from beforeEach.
    const count: any = await query(
      `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at)
       VALUES (?, ?, ?, ?, '2026-10-29 20:00:00', '2026-10-30 04:00:00')`,
      [eventId, memberId, memberId, memberId],
    )
    await query(`INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, 1, 0, 1000)`, [Number(count.insertId)])

    const before = await loadFinanceAnalysis(FILTERS)
    expect(before.missingSettlements).toEqual([expect.objectContaining({ event_id: eventId, status: null })])

    await save()
    await finalize()
    const after = await loadFinanceAnalysis(FILTERS)

    expect(after.missingSettlements).toEqual([])
    expect(after.settlementAdjustments).toEqual([
      expect.objectContaining({
        event_id: eventId,
        date: '2026-10-30',
        revenue_adjustment: -500,
        cost_adjustment: -50,
        cost_centres: [expect.objectContaining({ cost_centre_id: costCentreId, sphere_id: sphereId })],
      }),
    ])
    // 1000 takings − 200 receipt in our books; with the adjustments only our profit share remains.
    expect(Math.round((after.summary.net_result - before.summary.net_result) * 100) / 100).toBe(-450)
  })

  it("takes the partners' share out of a later payout in the period it was booked", async () => {
    // 400 counted at the event in October, 600 card takings paid out the next January; half is ours.
    const count: any = await query(
      `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at)
       VALUES (?, ?, ?, ?, '2026-10-29 20:00:00', '2026-10-30 04:00:00')`,
      [eventId, memberId, memberId, memberId],
    )
    await query(`INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, 1, 0, 400)`, [Number(count.insertId)])
    const accountId = await createFinanceAccount()
    const statement: any = await query(
      `INSERT INTO bank_statements (account_id, statement_number, checked_by, statement_date) VALUES (?, 'KA-1', ?, '2027-01-31 10:00:00')`,
      [accountId, memberId],
    )
    await query(
      `INSERT INTO bank_statement_positions (bank_statement_id, position_type, position_date, amount, event_id) VALUES (?, 'event', '2027-01-08', 600, ?)`,
      [Number(statement.insertId), eventId],
    )
    const nextYear = { ...FILTERS, startDate: '2027-01-01', endDate: '2027-12-31' }
    const bothYears = { ...FILTERS, endDate: '2027-12-31' }
    const adjustments = async (filters: typeof FILTERS) =>
      (await loadFinanceAnalysis(filters)).settlementAdjustments.map(item => [item.revenue_adjustment, item.cost_adjustment])
    const results = async () => Promise.all([FILTERS, nextYear, bothYears].map(async filters => (await loadFinanceAnalysis(filters)).summary.net_result))

    await save()
    expect(await adjustments(nextYear)).toEqual([])
    const before = await results()
    await finalize()

    expect(await adjustments(FILTERS)).toEqual([[-200, -50]])
    expect(await adjustments(nextYear)).toEqual([[-300, 0]])
    expect(await adjustments(bothYears)).toEqual([[-500, -50]])
    expect((await results()).map((result, index) => result - before[index]!)).toEqual([-150, -300, -450])
    expect(await adjustments({ ...FILTERS, startDate: '2028-01-01', endDate: '2028-12-31' })).toEqual([])
  })

  it("takes the partners' share out of a receipt in the period it counts in", async () => {
    // beforeEach: 200 in October. 600 more next year; with the partner's 100 that is 900, half is ours.
    const late = await createReceipt({ status: 'paid', receiptDate: '2027-01-15', positions: [{ sphere: sphereId, costCentre: costCentreId, amount: 600 }] })
    const nextYear = { ...FILTERS, startDate: '2027-01-01', endDate: '2027-12-31' }
    const costs = async (filters: Omit<typeof FILTERS, 'receiptDateField'> & { receiptDateField: 'receipt_date' | 'reimbursement_submitted_at' }) =>
      (await loadFinanceAnalysis(filters)).settlementAdjustments.map(item => item.cost_adjustment)
    await save()
    await finalize()

    expect(await costs(FILTERS)).toEqual([-87.5])
    expect(await costs(nextYear)).toEqual([-262.5])
    expect(await costs({ ...FILTERS, endDate: '2027-12-31' })).toEqual([-350])

    // Dated by the reimbursement, the correction moves along with the receipt.
    const reimbursement: any = await query(`INSERT INTO reimbursements (paid_by, cash, submitted_at) VALUES (?, 0, '2028-02-01')`, [memberId])
    await query(`INSERT INTO reimbursement_positions (reimbursement_id, receipt_id) VALUES (?, ?)`, [Number(reimbursement.insertId), late])
    const byReimbursement = { receiptDateField: 'reimbursement_submitted_at' as const }
    expect(await costs({ ...nextYear, ...byReimbursement })).toEqual([])
    expect(await costs({ ...FILTERS, ...byReimbursement, startDate: '2028-01-01', endDate: '2028-12-31' })).toEqual([-262.5])
  })

  it('counts a cost share above our own receipts on the day of the event', async () => {
    await query(`UPDATE receipts SET receipt_date = '2027-01-15'`)
    await query(`UPDATE receipt_positions SET amount = 40`)
    await save()
    await finalize()
    const costs = async (startDate: string, endDate: string) =>
      (await loadFinanceAnalysis({ ...FILTERS, startDate, endDate })).settlementAdjustments.map(item => item.cost_adjustment)
    expect(await costs('2026-01-01', '2026-12-31')).toEqual([30])
    expect(await costs('2027-01-01', '2027-12-31')).toEqual([])
  })

  describe('books our result like the money that moved', () => {
    let statementId: number

    const insert = async (sql: string, params: unknown[]) => Number((await query<any>(sql, params)).insertId)
    const payFromBank = (type: 'receipt' | 'invoice', id: number) => insert(
      `INSERT INTO bank_statement_positions (bank_statement_id, position_type, position_date, ${type}_id) VALUES (?, ?, '2026-11-01', ?)`,
      [statementId, type, id],
    )
    async function count(event: number | null, at: string, before: number, after: number) {
      const id = await insert(
        `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [event, memberId, memberId, memberId, event ? '2026-10-29 20:00:00' : null, at],
      )
      await insert(`INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, 1, ?, ?)`, [id, before, after])
    }
    /** Finalizes and pays our transfer out of register 1. */
    async function settle(change: (draft: ReturnType<typeof body>) => void = () => {}) {
      const draft = body()
      change(draft)
      const { result } = await callHandler(saveSettlementHandler, { token: editor.token, method: 'PUT', params: { id: eventId }, body: draft })
      expect(result).toMatchObject({ ok: true })
      expect(await finalize()).toEqual({ ok: true })
      for (const transfer of (await loadSettlement(eventId))!.transfers) {
        expect(await withAuditTransaction({ id: editor.id }, conn => settleCashTransfer(eventId, transfer.id!, {
          settled_on: '2026-11-06', settled_by: memberId, cash_booking: 'register', register_number: 1,
        }, conn))).toEqual({ ok: true })
      }
    }
    async function expectResult(expected: number) {
      const analysis = await loadFinanceAnalysis(FILTERS)
      expect(analysis.summary.net_result).toBe(expected)
      expect(analysis.reconciliation.money_change).toBe(expected)
      // The closing by cost centre has to arrive at the same result.
      let closing = 0
      const add = (_id: number, expense: number, income: number) => { closing += income - expense }
      for (const item of analysis.receiptBreakdown) if (item.group_type === 'costCentre') add(0, item.total_amount, 0)
      for (const item of analysis.invoiceBreakdown) if (item.group_type === 'costCentre') add(0, 0, item.total_amount)
      for (const item of analysis.cashCountBreakdown) if (item.group_type === 'costCentre') add(0, 0, item.total_difference)
      allocateSettlementAdjustments(analysis.settlementBreakdown, add)
      expect(Math.round(closing * 100) / 100).toBe(expected)
      return analysis
    }

    beforeEach(async () => {
      const accountId = await createFinanceAccount({ isDefault: true })
      statementId = await insert(
        `INSERT INTO bank_statements (account_id, statement_number, checked_by, statement_date) VALUES (?, 'KA-1', ?, '2026-12-30 10:00:00')`,
        [accountId, memberId],
      )
      const [receipt] = await query<any[]>(`SELECT id FROM receipts`)
      await payFromBank('receipt', Number(receipt.id))
      await count(eventId, '2026-10-30 04:00:00', 0, 1000)
    })

    it('with nothing special', async () => {
      await settle()
      const analysis = await expectResult(350)

      // The exported closing must not show the partners' part either.
      const pdf = buildFinanceAnalysisPdf({
        createdOn: '2026-12-13', analysis, comparisonAnalysis: null, filters: FILTERS,
        costCentres: await query<any[]>(`SELECT * FROM cost_centres`),
        annualClosing: true, compareToBudget: false, comparisonBudgetLabel: null, comparisonBudgetLines: [],
        exportGrouping: 'spheres', exportSplitByMonth: false, exportSplitByPaymentStatus: false, includeTableOfContents: false,
        includeBalanceSheet: false, includeOverview: false, includeReceiptList: false, includeCashCountList: false,
        includeBankStatementList: false, includeInvoiceList: false, association: null,
      })
      const text = [...Buffer.from(pdf).toString('latin1').matchAll(/\(((?:[^()\\]|\\.)*)\) ?Tj/g)].map(match => match[1]!.replace(/[^\x20-\x7e]/g, '').trim())
      const total = text.indexOf('Gesamt')
      expect(text.slice(total, total + 4)).toEqual(['Gesamt', '150,00', '500,00', '350,00'])
      expect(text.join(' ')).toContain('Anteile der Partner')
    })

    it('with goods we kept', async () => {
      // Shared costs 200 instead of 300, so 400 profit each; the 100 we kept are ours alone.
      await settle((draft) => { draft.partners[0]!.retained_stock = 100 })
      await expectResult(300)
    })

    it('with a receipt that comes after finalizing, until the settlement is redone', async () => {
      await settle()
      await payFromBank('receipt', await createReceipt({ status: 'paid', receiptDate: '2026-12-01', positions: [{ sphere: sphereId, costCentre: costCentreId, amount: 100 }] }))
      const analysis = await expectResult(250)
      // The correction stays with the receipt that was settled.
      expect(analysis.settlementBreakdown.filter(item => item.group_type === 'costCentre').map(item => [item.month_key, item.cost_adjustment])).toEqual([['2026-10', -50]])

      const info = (await loadSettlementEvent(eventId))!
      const { context, calculation } = await loadSettlementWithContext(info, { canImportRegister: false })
      expect(context.own_costs_changed_by).toBe(100)
      expect(calculation!.own).toMatchObject({ unsettledCosts: 100, result: 250, costAdjustment: -50 })
      expect(calculation!.issues).toEqual([])
    })

    it('with one of our invoices among the revenue', async () => {
      const invoiceId = await insert(
        `INSERT INTO invoices (company_id, source_type, invoice_number, invoice_date, due_date, status) VALUES (?, 'external', 'R-1', '2026-10-20', '2026-11-20', 'paid')`,
        [partnerCompanyId],
      )
      await insert(`INSERT INTO invoice_positions (invoice_id, name, sphere, cost_centre, quantity, unit_price, tax) VALUES (?, 'Sponsoring', ?, ?, 1, 300, 0)`, [invoiceId, sphereId, costCentreId])
      await payFromBank('invoice', invoiceId)
      await settle((draft) => {
        draft.partners[0]!.holds_card = 300
        draft.revenue_lines.push({ ...draft.revenue_lines[0]!, name: 'Sponsoring', amount: 300 })
      })
      await expectResult(500)
      const { context } = await loadSettlementWithContext((await loadSettlementEvent(eventId))!, { canImportRegister: false })
      expect(context.booked_revenue_sources).toEqual({ cash: 1000, bank: 0, invoices: 300 })
      expect(context.event_register_numbers).toEqual([1])
    })

    it('corrects only what the filters show', async () => {
      const other = await createCostCentre({ code: 'KST8', name: 'Andere' })
      await query(`UPDATE event_cost_centre_splits SET allocation_percentage = 50`)
      await insert(`INSERT INTO event_cost_centre_splits (event_id, sphere_id, cost_centre_id, allocation_percentage) VALUES (?, ?, ?, 50)`, [eventId, sphereId, other])
      await settle()
      const costs = async (filters: Partial<Parameters<typeof loadFinanceAnalysis>[0]>) => (await loadFinanceAnalysis({ ...FILTERS, ...filters })).summary.settlement_cost_adjustment_total
      expect(await costs({})).toBe(-50)
      expect(await costs({ statuses: [ReceiptStatus.Open] })).toBe(0)
      expect(await costs({ costCentreId })).toBe(-50)
      // The receipt is on the first cost centre only.
      expect(await costs({ costCentreId: other })).toBe(0)
      const breakdown = (await loadFinanceAnalysis(FILTERS)).settlementBreakdown.filter(item => item.group_type === 'costCentre')
      expect(breakdown.map(item => [item.group_code, item.revenue_adjustment, item.cost_adjustment])).toEqual([['KST7', -250, -50], ['KST8', -250, 0]])
    })
  })

  it("still names the missing settlement in a later period that holds the partners' part, or an earlier one", async () => {
    const count: any = await query(
      `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at)
       VALUES (?, ?, ?, ?, '2026-10-29 20:00:00', '2026-11-02 04:00:00')`,
      [eventId, memberId, memberId, memberId],
    )
    await query(`INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, 1, 0, 400)`, [Number(count.insertId)])
    const missing = (startDate: string, endDate: string) => loadFinanceAnalysisMissingSettlements(
      { filters: { ...FILTERS, startDate, endDate }, costCentreIds: [costCentreId] }, '2027-06-01')
    expect(await missing('2026-11-01', '2026-11-30')).toEqual([expect.objectContaining({ event_id: eventId })])
    expect(await missing('2026-12-01', '2026-12-31')).toEqual([])
    // A receipt from before the event, e.g. a deposit.
    await query(`UPDATE receipts SET receipt_date = '2026-03-10'`)
    expect(await missing('2026-03-01', '2026-03-31')).toEqual([expect.objectContaining({ event_id: eventId })])
  })

  it('records the audit trail under the settlement', async () => {
    await save()
    const settlement = await loadSettlement(eventId)
    const rows = await auditRowsFor('event_settlements', settlement!.id)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]).toMatchObject({ changed_by: editor.id })
  })

  it('opens partner cost files for settlement viewers only', async () => {
    await save()
    const lineId = (await loadSettlement(eventId))!.partners.find(p => !p.is_self)!.cost_lines[0]!.id!
    const file: any = await query(
      `INSERT INTO files (file_path, original_name, mime_type, file_size, uploaded_by) VALUES ('/uploads/x.pdf', 'x.pdf', 'application/pdf', 1, ?)`,
      [editor.id],
    )
    const fileId = Number(file.insertId)
    await attachFileToEntity(fileId, 'event_settlement_cost', lineId, editor.id)

    for (const [permissions, expected] of [[['settlements.view'], true], [['events.view'], false]] as const) {
      const session = await signIn({ permissions: [...permissions] })
      const auth = await requireAuth(session.event)
      if (!auth.ok) throw new Error('sign-in failed')
      expect(await canReadFile(session.event, auth.user, fileId), permissions.join()).toBe(expected)
    }
  })
})
