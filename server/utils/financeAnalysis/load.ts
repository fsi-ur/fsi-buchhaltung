import { computeTotalMoney, buildCashLedger } from '~/server/utils/cashPosition'
import {
  resolveSelectedCostCentreIds,
  roundFinanceCurrency,
  type FinanceAnalysisFilters,
} from '~/server/utils/financeAnalysis/filters'
import {
  loadFinanceAnalysisReceipts,
  loadFinanceAnalysisReceiptBreakdown,
} from '~/server/utils/financeAnalysis/receipts'
import {
  loadFinanceAnalysisInvoices,
  loadFinanceAnalysisInvoiceBreakdown,
} from '~/server/utils/financeAnalysis/invoices'
import {
  buildCashCountBreakdown,
  loadFinanceAnalysisCashCounts,
  loadFinanceAnalysisRegisterTotal,
} from '~/server/utils/financeAnalysis/cashCounts'
import {
  filterBankPositionsByAccount,
  loadFinanceAnalysisBankStatementPositions,
  summarizeBankStatementPositions,
} from '~/server/utils/financeAnalysis/bankStatements'
import { loadFinanceAccounts } from '~/server/utils/financeAccounts'
import type { FinanceAnalysisAccountBalance } from '~/types/financeAnalysis'
import { buildLiquidityRows } from '~/server/utils/financeAnalysis/liquidity'
import { buildFinanceReconciliation } from '~/server/utils/financeAnalysis/reconciliation'
import {
  buildCashDiscrepancyBreakdown,
  filterCashDiscrepanciesByCostCentres,
  loadFinanceAnalysisCashDiscrepancies,
} from '~/server/utils/financeAnalysis/cashDiscrepancies'
import { loadFinanceAnalysisBankDiscrepancies } from '~/server/utils/financeAnalysis/bankDiscrepancies'
import { loadFinanceAnalysisMissingSettlements, loadFinanceAnalysisSettlementAdjustments } from '~/server/utils/financeAnalysis/settlements'
import { appTodayLocalDate } from '~/server/utils/time'
import type { FinanceAnalysisData } from '~/types/financeAnalysis'
import { ReceiptStatus } from '~/types/receipt'

function summarizeReceipts(receipts: FinanceAnalysisData['receipts']) {
  const summary = {
    receipt_total: 0,
    receipt_paid_count: 0,
    receipt_paid_total: 0,
    receipt_open_count: 0,
    receipt_open_total: 0,
    receipt_draft_count: 0,
    receipt_draft_total: 0,
    receipt_cancelled_count: 0,
    receipt_cancelled_total: 0,
  }

  for (const receipt of receipts) {
    summary.receipt_total += receipt.total_amount

    switch (receipt.status) {
      case ReceiptStatus.Paid:
        summary.receipt_paid_count += 1
        summary.receipt_paid_total += receipt.total_amount
        break
      case ReceiptStatus.Open:
        summary.receipt_open_count += 1
        summary.receipt_open_total += receipt.total_amount
        break
      case ReceiptStatus.Cancelled:
        summary.receipt_cancelled_count += 1
        summary.receipt_cancelled_total += receipt.total_amount
        break
      case ReceiptStatus.Draft:
      default:
        summary.receipt_draft_count += 1
        summary.receipt_draft_total += receipt.total_amount
        break
    }
  }

  return summary
}

export async function loadFinanceAnalysis(filters: FinanceAnalysisFilters): Promise<FinanceAnalysisData> {
  const { startDate, endDate } = filters
  const costCentreIds = await resolveSelectedCostCentreIds(filters.costCentreId, filters.includeChildCostCentres)
  const context = { filters, costCentreIds }

  const [
    receipts,
    receiptBreakdown,
    invoices,
    invoiceBreakdown,
    cashCounts,
    cashCountRegisterTotal,
    allBankStatementPositions,
    openingPosition,
    closingPosition,
    ledgerResult,
    accounts,
    { adjustments: settlementAdjustments, breakdown: settlementBreakdown },
    missingSettlements,
  ] = await Promise.all([
    loadFinanceAnalysisReceipts(context),
    loadFinanceAnalysisReceiptBreakdown(context),
    loadFinanceAnalysisInvoices(context),
    loadFinanceAnalysisInvoiceBreakdown(context),
    loadFinanceAnalysisCashCounts(context),
    loadFinanceAnalysisRegisterTotal(context),
    loadFinanceAnalysisBankStatementPositions(context),
    computeTotalMoney(startDate, true),
    computeTotalMoney(endDate, false),
    buildCashLedger(endDate),
    loadFinanceAccounts(),
    loadFinanceAnalysisSettlementAdjustments(context),
    appTodayLocalDate().then(today => loadFinanceAnalysisMissingSettlements(context, today)),
  ])

  // Only existing accounts count as a filter; the result never depends on it (event revenue below
  // comes from all accounts), it just narrows the bank table and the bank movement card.
  const accountFilterIds = filters.accountIds.filter(id => accounts.some(account => account.id === id))
  const bankStatementPositions = filterBankPositionsByAccount(allBankStatementPositions, accountFilterIds)
  const bankAccounts: FinanceAnalysisAccountBalance[] = accounts
    .map(account => ({
      account_id: account.id,
      name: account.name,
      archived: account.archived,
      before: openingPosition.bankBalancesByAccount.get(account.id) ?? 0,
      after: closingPosition.bankBalancesByAccount.get(account.id) ?? 0,
    }))
    .filter(account => !account.archived || account.before !== 0 || account.after !== 0)
    .filter(account => !accountFilterIds.length || accountFilterIds.includes(account.account_id))

  const liquidityRows = buildLiquidityRows(
    ledgerResult.rows,
    startDate,
    endDate,
    openingPosition,
    closingPosition,
    costCentreIds.length > 0,
  )

  const registerDiscrepancies = await loadFinanceAnalysisCashDiscrepancies(
    ledgerResult.discrepancies,
    startDate,
    endDate,
    costCentreIds,
  )
  // Bank differences count exactly like cash differences — in the list, the totals and the result.
  const bankDiscrepancies = filterCashDiscrepanciesByCostCentres(
    await loadFinanceAnalysisBankDiscrepancies(startDate, endDate),
    costCentreIds,
  )
  const cashDiscrepancies = [...registerDiscrepancies, ...bankDiscrepancies]
    .sort((left, right) => right.date.localeCompare(left.date) || left.key.localeCompare(right.key))
  const unconfirmedDiscrepancies = cashDiscrepancies.filter(item => item.status !== 'confirmed')
  const cashDiscrepancyTotal = cashDiscrepancies.reduce((total, item) => total + item.amount, 0)

  const receiptSummary = summarizeReceipts(receipts)
  const bankSummary = summarizeBankStatementPositions(bankStatementPositions, accountFilterIds)
  const eventBankSummary = accountFilterIds.length
    ? summarizeBankStatementPositions(allBankStatementPositions)
    : bankSummary
  const cashCountTotalDifference = cashCounts.reduce((total, cashCount) => total + cashCount.total_difference, 0)
  const invoiceTotal = invoices.reduce((total, invoice) => total + invoice.total_amount, 0)
  const eventRevenueTotal = cashCountTotalDifference + eventBankSummary.eventRevenueTotal
  // Joint events: our share of the shared revenue and costs replaces what we booked ourselves.
  const settlementRevenueAdjustment = roundFinanceCurrency(settlementAdjustments.reduce((total, item) => total + item.revenue_adjustment, 0))
  const settlementCostAdjustment = roundFinanceCurrency(settlementAdjustments.reduce((total, item) => total + item.cost_adjustment, 0))
  const netResult = roundFinanceCurrency(
    eventRevenueTotal + invoiceTotal - receiptSummary.receipt_total
    // Kassendifferenzen are real money gained or lost — part of the result, not a footnote.
    + cashDiscrepancyTotal
    + settlementRevenueAdjustment - settlementCostAdjustment,
  )

  return {
    reconciliation: buildFinanceReconciliation(
      ledgerResult.rows,
      startDate,
      endDate,
      {
        netResult,
        receiptTotal: receiptSummary.receipt_total,
        invoiceTotal,
        eventRevenueTotal,
        discrepancyTotal: cashDiscrepancyTotal,
        settlementTotal: settlementRevenueAdjustment - settlementCostAdjustment,
      },
      closingPosition.totalMoney - openingPosition.totalMoney,
      costCentreIds.length > 0,
    ),
    summary: {
      start_date: startDate,
      end_date: endDate,
      receipt_count: receipts.length,
      receipt_total: roundFinanceCurrency(receiptSummary.receipt_total),
      receipt_paid_count: receiptSummary.receipt_paid_count,
      receipt_paid_total: roundFinanceCurrency(receiptSummary.receipt_paid_total),
      receipt_open_count: receiptSummary.receipt_open_count,
      receipt_open_total: roundFinanceCurrency(receiptSummary.receipt_open_total),
      receipt_draft_count: receiptSummary.receipt_draft_count,
      receipt_draft_total: roundFinanceCurrency(receiptSummary.receipt_draft_total),
      receipt_cancelled_count: receiptSummary.receipt_cancelled_count,
      receipt_cancelled_total: roundFinanceCurrency(receiptSummary.receipt_cancelled_total),
      cash_count_count: cashCounts.length,
      cash_count_register_total: cashCountRegisterTotal,
      cash_count_total_difference: roundFinanceCurrency(cashCountTotalDifference),
      event_bank_revenue_total: eventBankSummary.eventRevenueTotal,
      event_bank_revenue_count: eventBankSummary.eventRevenueCount,
      bank_statement_count: bankSummary.statementCount,
      bank_position_count: bankSummary.positionCount,
      bank_inflow_total: bankSummary.inflowTotal,
      bank_outflow_total: bankSummary.outflowTotal,
      invoice_count: invoices.length,
      invoice_total: roundFinanceCurrency(invoiceTotal),
      net_result: netResult,
      money_before: openingPosition.totalMoney,
      money_after: closingPosition.totalMoney,
      bank_before: openingPosition.bankBalance,
      bank_after: closingPosition.bankBalance,
      bank_enabled: accounts.some(account => !account.archived),
      bank_visible: accounts.length > 0,
      bank_accounts: bankAccounts,
      account_filter_ids: accountFilterIds,
      cash_before: openingPosition.cashTotal,
      cash_after: closingPosition.cashTotal,
      cash_discrepancy_total: roundFinanceCurrency(cashDiscrepancyTotal),
      cash_discrepancy_count: cashDiscrepancies.length,
      cash_discrepancy_unconfirmed_total: roundFinanceCurrency(
        unconfirmedDiscrepancies.reduce((total, item) => total + item.amount, 0),
      ),
      cash_discrepancy_unconfirmed_count: unconfirmedDiscrepancies.length,
      settlement_count: settlementAdjustments.length,
      settlement_revenue_adjustment_total: settlementRevenueAdjustment,
      settlement_cost_adjustment_total: settlementCostAdjustment,
    },
    receipts,
    receiptBreakdown,
    invoiceBreakdown,
    cashCounts,
    cashCountBreakdown: buildCashCountBreakdown(cashCounts),
    cashDiscrepancies,
    cashDiscrepancyBreakdown: buildCashDiscrepancyBreakdown(cashDiscrepancies),
    bankStatementPositions,
    bankEventPositions: allBankStatementPositions.filter(position => position.position_type === 'event'),
    settlementAdjustments,
    settlementBreakdown,
    missingSettlements,
    invoices,
    liquidityRows,
  }
}
