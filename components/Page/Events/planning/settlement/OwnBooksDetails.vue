<template>
  <!-- What the settlement means for our books: for the treasurer, so folded away by default. -->
  <details class="group rounded-lg border border-base-200">
    <summary class="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2.5 text-sm transition hover:bg-base-50 [&::-webkit-details-marker]:hidden">
      <Icon name="material-symbols:chevron-right-rounded" class="shrink-0 text-lg text-base-400 transition-transform group-open:rotate-90" aria-hidden="true" />
      <span class="flex-1 font-medium text-base-800">{{ t('eventSettlement.result.ownTitle') }}</span>
    </summary>

    <div class="space-y-3 border-t border-base-100 px-3 py-3">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-xs text-base-500">
            <td />
            <th class="pb-1 pr-3 text-right font-medium">{{ t('eventSettlement.result.booked') }}</th>
            <th class="pb-1 text-right font-medium">{{ t('eventSettlement.result.ownShare') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th class="py-1 pr-3 text-left font-normal text-base-600">{{ t('eventSettlement.result.revenue') }}</th>
            <td class="py-1 pr-3 text-right tabular-nums">{{ formatCurrency(booked.revenue) }}</td>
            <td class="py-1 text-right tabular-nums">{{ formatCurrency(own.shareRevenue) }}</td>
          </tr>
          <tr>
            <th class="py-1 pr-3 text-left font-normal text-base-600">{{ t('eventSettlement.result.costs') }}</th>
            <td class="py-1 pr-3 text-right tabular-nums">{{ formatCurrency(booked.costs) }}</td>
            <td class="py-1 text-right tabular-nums">{{ formatCurrency(own.shareCosts) }}</td>
          </tr>
          <tr v-if="own.retainedStock">
            <th class="py-1 pr-3 text-left font-normal text-base-600">{{ t('eventSettlement.costs.retainedStockLine') }}</th>
            <td />
            <td class="py-1 text-right tabular-nums">{{ formatCurrency(own.retainedStock) }}</td>
          </tr>
          <tr v-if="own.unsettledCosts">
            <th class="py-1 pr-3 text-left font-normal text-base-600">{{ t('eventSettlement.costs.unsettledLine') }}</th>
            <td />
            <td class="py-1 text-right tabular-nums">{{ formatCurrency(own.unsettledCosts) }}</td>
          </tr>
          <tr class="border-t border-base-200 font-semibold text-base-800">
            <th class="pt-2 pr-3 text-left font-semibold">{{ t('eventSettlement.result.ownResult') }}</th>
            <td />
            <td class="pt-2 text-right tabular-nums">{{ formatCurrency(own.result) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="own.revenueAdjustment !== null && own.costAdjustment !== null" class="text-xs text-base-600">
        {{ t('eventSettlement.result.adjustmentHint', {
          revenue: formatCurrency(own.revenueAdjustment),
          costs: formatCurrency(own.costAdjustment),
        }) }}
      </p>
    </div>
  </details>
</template>

<script setup lang="ts">
import type { EventSettlementBookedByUs } from '~/types/eventSettlement'
import type { SettlementOwnView } from '~/utils/eventSettlement'

defineProps<{
  own: SettlementOwnView
  booked: EventSettlementBookedByUs
}>()

const { t } = useI18n()
const { formatCurrency } = useLocaleFormatters()
</script>
