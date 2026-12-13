<template>
  <div class="space-y-4">
    <div
      v-if="summary.cash_discrepancy_unconfirmed_count > 0"
      class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-warning-50 px-4 py-3 text-sm text-warning-900"
    >
      <Icon name="material-symbols:warning-outline-rounded" class="h-5 w-5 shrink-0" aria-hidden="true" />
      <span class="font-medium">
        {{ t('financeAnalysis.discrepancyWarning', {
          count: summary.cash_discrepancy_unconfirmed_count,
          amount: formatSignedCurrency(summary.cash_discrepancy_unconfirmed_total),
        }) }}
      </span>
      <button type="button" class="cursor-pointer underline underline-offset-2" @click="$emit('show-discrepancies')">
        {{ t('financeAnalysis.discrepancyWarningAction') }}
      </button>
    </div>

    <div
      v-if="missingSettlements.length"
      class="space-y-1.5 rounded-xl bg-warning-50 px-4 py-3 text-sm text-warning-900"
    >
      <p class="flex items-center gap-x-3 font-medium">
        <Icon name="material-symbols:handshake-outline-rounded" class="h-5 w-5 shrink-0" aria-hidden="true" />
        {{ t('financeAnalysis.missingSettlements', { count: missingSettlements.length }) }}
      </p>
      <ul class="flex flex-wrap gap-x-4 gap-y-1 pl-8">
        <li v-for="item in missingSettlements" :key="item.event_id">
          <button type="button" class="cursor-pointer underline underline-offset-2" @click="openSettlement(item.event_id)">
            {{ item.event_name }}
          </button>
          <span class="text-warning-700"> · {{ item.status === 'draft' ? t('eventSettlement.badge.draft') : t('eventSettlement.badge.missing') }}</span>
        </li>
      </ul>
    </div>

    <section class="space-y-3">
      <h3 class="text-sm font-semibold uppercase tracking-wide text-base-500">
        {{ t('financeAnalysis.resultSectionTitle') }}
      </h3>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2" :class="summary.settlement_count ? 'xl:grid-cols-6' : 'xl:grid-cols-5'">
        <PageFinancesAnalysisStatCard
          tone="accent"
          :label="t('financeAnalysis.cards.receiptTotal')"
          :value="formatCurrency(summary.receipt_total)"
          :caption="t('financeAnalysis.cards.receiptCount', { count: summary.receipt_count })"
        />

        <PageFinancesAnalysisStatCard
          tone="success"
          :label="t('financeAnalysis.cards.eventRevenue')"
          :value="formatCurrency(summary.cash_count_total_difference + summary.event_bank_revenue_total)"
          :caption="t('financeAnalysis.cards.eventRevenueCaption', {
            cashCounts: summary.cash_count_count,
            bankPositions: summary.event_bank_revenue_count,
          })"
        />

        <PageFinancesAnalysisStatCard
          tone="info"
          :label="t('financeAnalysis.cards.invoiceRevenue')"
          :value="formatCurrency(summary.invoice_total)"
          :caption="t('financeAnalysis.cards.invoiceCountCount', { count: summary.invoice_count })"
        />

        <PageFinancesAnalysisStatCard
          :tone="summary.cash_discrepancy_unconfirmed_count > 0 ? 'warning' : 'neutral'"
          :label="t('financeAnalysis.cards.cashDiscrepancies')"
          :value="formatSignedCurrency(summary.cash_discrepancy_total)"
          :caption="t('financeAnalysis.cards.cashDiscrepanciesCaption', {
            count: summary.cash_discrepancy_count,
            unconfirmed: formatSignedCurrency(summary.cash_discrepancy_unconfirmed_total),
          })"
        />

        <PageFinancesAnalysisStatCard
          v-if="summary.settlement_count"
          :label="t('financeAnalysis.cards.settlements')"
          :value="formatSignedCurrency(summary.settlement_revenue_adjustment_total - summary.settlement_cost_adjustment_total)"
          :caption="t('financeAnalysis.cards.settlementsCaption', {
            count: summary.settlement_count,
            revenue: formatSignedCurrency(summary.settlement_revenue_adjustment_total),
            costs: formatSignedCurrency(-summary.settlement_cost_adjustment_total),
          })"
        />

        <PageFinancesAnalysisStatCard
          :tone="summary.net_result >= 0 ? 'success' : 'danger'"
          :label="t('financeAnalysis.cards.netResult')"
          :value="formatCurrency(summary.net_result)"
          :caption="summary.net_result >= 0 ? t('financeAnalysis.cards.positiveResult') : t('financeAnalysis.cards.negativeResult')"
        />
      </div>
    </section>

    <section class="space-y-3">
      <h3 class="text-sm font-semibold uppercase tracking-wide text-base-500">
        {{ t('financeAnalysis.assetsSectionTitle') }}
      </h3>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <PageFinancesAnalysisStatCard
          v-for="card in balanceCards"
          :key="card.key"
          :label="card.label"
          :value="formatCurrency(card.after)"
          :caption="t('financeAnalysis.cards.balanceCaption', {
            before: formatCurrency(card.before),
            change: formatSignedCurrency(card.after - card.before),
          })"
        />

        <PageFinancesAnalysisStatCard
          v-if="showBank"
          :label="t('financeAnalysis.cards.bankMovement')"
          :value="formatSignedCurrency(summary.bank_inflow_total - summary.bank_outflow_total)"
          :caption="t('financeAnalysis.cards.bankMovementCaption', {
            inflow: formatCurrency(summary.bank_inflow_total),
            outflow: formatCurrency(summary.bank_outflow_total),
          })"
        />
      </div>

      <div
        v-if="showBank && (summary.bank_accounts.length > 1 || summary.account_filter_ids.length)"
        class="rounded-xl border border-base-200 bg-white px-4 py-3"
      >
        <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h4 class="text-sm font-semibold text-base-700">{{ t('financeAnalysis.accountBreakdownTitle') }}</h4>
          <span v-if="summary.account_filter_ids.length" class="text-xs text-base-500">
            {{ t('financeAnalysis.accountFilterActive') }}
          </span>
        </div>
        <ul class="divide-y divide-base-100 text-sm">
          <li v-for="account in summary.bank_accounts" :key="account.account_id" class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
            <span class="min-w-0 flex-1 truncate">
              {{ account.name }}
              <span v-if="account.archived" class="text-xs text-base-400">({{ t('settings.financeAccounts.archived') }})</span>
            </span>
            <span class="text-xs text-base-500 tabular-nums">
              {{ formatCurrency(account.before) }} → {{ formatSignedCurrency(account.after - account.before) }}
            </span>
            <span class="w-28 text-right font-semibold tabular-nums">{{ formatCurrency(account.after) }}</span>
          </li>
        </ul>
      </div>

      <PageFinancesAnalysisReconciliationPanel :reconciliation="reconciliation" />
    </section>

    <section class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div v-for="card in receiptStateCards" :key="card.key" class="rounded-xl bg-base-100 px-4 py-3">
        <div class="flex items-center gap-1.5 text-xs text-base-500">
          <span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full" :class="card.dotClass" />
          <span class="min-w-0 truncate">{{ card.label }}</span>
        </div>
        <div class="mt-1 font-semibold tabular-nums">{{ formatCurrency(card.total) }}</div>
        <div class="text-xs text-base-500">{{ t('financeAnalysis.countLabel', { count: card.count }) }}</div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '~/composables/useI18n'
import { useLocaleFormatters } from '~/composables/useLocaleFormatters'
import { financeStatusDotClass } from '~/utils/financeAnalysisStatus'
import type { FinanceAnalysisMissingSettlement, FinanceAnalysisReconciliation, FinanceAnalysisSummary } from '~/types/financeAnalysis'
import { ReceiptStatus } from '~/types/receipt'

const props = defineProps<{
  summary: FinanceAnalysisSummary
  reconciliation: FinanceAnalysisReconciliation
  /** Joint events that ended without a final settlement (their partners' money is still in the result). */
  missingSettlements: FinanceAnalysisMissingSettlement[]
  receiptStatusLabels: Record<ReceiptStatus, string>
}>()

defineEmits<{
  (e: 'show-discrepancies'): void
}>()

const { t } = useI18n()
const { formatCurrency } = useLocaleFormatters()
const { setPage, currentPage, pageMeta } = usePage()

function openSettlement(eventId: number) {
  // Back to wherever this analysis is shown (finances tab or a subdivision page).
  setPage('EventCreate', { eventId, tab: 'settlement', returnTarget: buildReturnTarget(currentPage.value, pageMeta.value) })
}

function formatSignedCurrency(value: number) {
  const rounded = Number(value.toFixed(2))
  return `${rounded > 0 ? '+' : ''}${formatCurrency(rounded)}`
}

/** Bank figures are shown as long as any account exists — archived ones keep their history. */
const showBank = computed(() => props.summary.bank_visible || props.summary.bank_before !== 0 || props.summary.bank_after !== 0)

const balanceCards = computed(() => [
  {
    key: 'total',
    label: t('financeAnalysis.cards.totalAssets'),
    before: props.summary.money_before,
    after: props.summary.money_after,
  },
  ...(showBank.value
    ? [{
        key: 'bank',
        label: t('financeAnalysis.cards.bankBalance'),
        before: props.summary.bank_before,
        after: props.summary.bank_after,
      }]
    : []),
  {
    key: 'cash',
    label: t('financeAnalysis.cards.cashBalance'),
    before: props.summary.cash_before,
    after: props.summary.cash_after,
  },
])

const receiptStateCards = computed(() => ([
  { key: ReceiptStatus.Paid, count: props.summary.receipt_paid_count, total: props.summary.receipt_paid_total },
  { key: ReceiptStatus.Open, count: props.summary.receipt_open_count, total: props.summary.receipt_open_total },
  { key: ReceiptStatus.Draft, count: props.summary.receipt_draft_count, total: props.summary.receipt_draft_total },
  { key: ReceiptStatus.Cancelled, count: props.summary.receipt_cancelled_count, total: props.summary.receipt_cancelled_total },
] as const).map(card => ({
  ...card,
  label: props.receiptStatusLabels[card.key],
  dotClass: financeStatusDotClass(card.key),
})))
</script>
