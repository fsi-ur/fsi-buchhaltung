<template>
  <div>
    <table class="hidden w-full text-sm md:table">
      <thead>
        <tr class="border-b border-base-200 text-left text-xs text-base-500">
          <th class="py-2 pr-3 font-medium">{{ t('eventSettlement.partners.partner') }}</th>
          <th class="py-2 pr-3 text-right font-medium">{{ t('eventSettlement.result.costs') }}</th>
          <th class="py-2 pr-3 text-right font-medium">+ {{ t('eventSettlement.result.profitShare') }}</th>
          <th class="py-2 pr-3 text-right font-medium">= {{ t('eventSettlement.result.entitled') }}</th>
          <th class="py-2 pr-3 text-right font-medium">{{ t('eventSettlement.result.held') }}</th>
          <th class="py-2 text-right font-medium">{{ t('eventSettlement.result.balance') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="partner in partners" :key="partner.key" class="border-b border-base-100 last:border-0">
          <td class="py-2 pr-3 text-base-800">
            <span class="font-medium">{{ partner.label || t('eventSettlement.partners.unnamed') }}</span>
            <span class="ml-1.5 text-xs text-base-500">{{ formatPercent(partner.profitSharePct) }}</span>
          </td>
          <td class="py-2 pr-3 text-right tabular-nums">{{ formatCurrency(partner.costs) }}</td>
          <td class="py-2 pr-3 text-right tabular-nums">{{ formatCurrency(partner.profitShare) }}</td>
          <td class="py-2 pr-3 text-right font-semibold tabular-nums">{{ formatCurrency(partner.entitled) }}</td>
          <td class="py-2 pr-3 text-right tabular-nums">{{ formatCurrency(partner.held) }}</td>
          <td class="py-2 text-right font-medium tabular-nums" :class="balanceClass(partner)">{{ balanceText(partner) }}</td>
        </tr>
      </tbody>
    </table>

    <ul class="divide-y divide-base-100 rounded-lg border border-base-200 text-sm md:hidden">
      <li v-for="partner in partners" :key="partner.key" class="space-y-1 px-3 py-2.5">
        <p class="flex items-baseline justify-between gap-3">
          <span class="font-medium text-base-800">{{ partner.label || t('eventSettlement.partners.unnamed') }} <span class="text-xs font-normal text-base-500">{{ formatPercent(partner.profitSharePct) }}</span></span>
          <span class="shrink-0 font-medium tabular-nums" :class="balanceClass(partner)">{{ balanceText(partner) }}</span>
        </p>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-base-600">
          <div class="flex justify-between gap-2"><dt>{{ t('eventSettlement.result.costs') }}</dt><dd class="tabular-nums">{{ formatCurrency(partner.costs) }}</dd></div>
          <div class="flex justify-between gap-2"><dt>{{ t('eventSettlement.result.profitShare') }}</dt><dd class="tabular-nums">{{ formatCurrency(partner.profitShare) }}</dd></div>
          <div class="flex justify-between gap-2"><dt>{{ t('eventSettlement.result.entitled') }}</dt><dd class="tabular-nums">{{ formatCurrency(partner.entitled) }}</dd></div>
          <div class="flex justify-between gap-2"><dt>{{ t('eventSettlement.result.held') }}</dt><dd class="tabular-nums">{{ formatCurrency(partner.held) }}</dd></div>
        </dl>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import type { SettlementPartnerResult } from '~/utils/eventSettlement'

defineProps<{
  partners: SettlementPartnerResult[]
}>()

const { t } = useI18n()
const { formatCurrency, formatPercent } = useLocaleFormatters()

function balanceText(partner: SettlementPartnerResult) {
  if (partner.balance > 0) return t('eventSettlement.result.pays', { amount: formatCurrency(partner.balance) })
  if (partner.balance < 0) return t('eventSettlement.result.receives', { amount: formatCurrency(-partner.balance) })
  return '–'
}

function balanceClass(partner: SettlementPartnerResult) {
  if (partner.balance > 0) return 'text-danger-700'
  return partner.balance < 0 ? 'text-success-700' : 'text-base-400'
}
</script>
