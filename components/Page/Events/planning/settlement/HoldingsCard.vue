<template>
  <SettlementEditableCard
    :step="3"
    :title="t('eventSettlement.holdings.title')"
    icon="material-symbols:account-balance-wallet-outline-rounded"
    :description="t('eventSettlement.holdings.hint')"
    :editing="editing"
    :can-start-edit="state.canStartEdit"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <div
      v-if="rest !== 0"
      class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2 text-sm text-warning-800"
    >
      <span>{{ restText }}</span>
      <MenuDropdown v-if="editing && rest > 0" v-model="openDropdown" id="assign-rest" wrapper-class="relative">
        <template #trigger>
          <button type="button" class="btn-outline inline-flex items-center gap-1">
            {{ t('eventSettlement.holdings.assignRest') }}
            <Icon name="material-symbols:keyboard-arrow-down-rounded" class="shrink-0 text-lg" aria-hidden="true" />
          </button>
        </template>
        <template #default="{ styling }">
          <button v-for="partner in partners" :key="partner.key" type="button" :class="styling" @click="assignRest(partner)">
            {{ partner.label || t('eventSettlement.partners.unnamed') }}
          </button>
        </template>
      </MenuDropdown>
    </div>

    <div v-if="bookedDifference !== 0" class="space-y-1 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2 text-sm text-warning-800">
      <p class="font-medium">{{ t('eventSettlement.holdings.bookedVsHeld', { booked: formatCurrency(bookedRevenue), held: formatCurrency(selfHeld) }) }}</p>
      <p>{{ bookedDifference > 0 ? t('eventSettlement.holdings.overbookedHint') : t('eventSettlement.holdings.notBookedHint') }}</p>
      <p v-if="bookedRevenue !== 0" class="text-xs">{{ t('eventSettlement.holdings.bookedSources', {
        cash: formatCurrency(sources.cash),
        bank: formatCurrency(sources.bank),
        invoices: formatCurrency(sources.invoices),
      }) }}</p>
    </div>

    <table v-if="!editing" class="w-full text-sm">
      <thead>
        <tr class="border-b border-base-200 text-left text-xs text-base-500">
          <th class="py-2 pr-3 font-medium">{{ t('eventSettlement.partners.partner') }}</th>
          <th class="py-2 pr-3 text-right font-medium">{{ t('eventSettlement.holdings.card') }}</th>
          <th class="py-2 text-right font-medium">{{ t('eventSettlement.holdings.cash') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="partner in partners" :key="partner.key" class="border-b border-base-100">
          <td class="py-2 pr-3 text-base-800">{{ partner.label || t('eventSettlement.partners.unnamed') }}</td>
          <td class="py-2 pr-3 text-right tabular-nums" :class="partner.holds_card ? '' : 'text-base-400'">{{ formatCurrency(partner.holds_card) }}</td>
          <td class="py-2 text-right tabular-nums" :class="partner.holds_cash ? '' : 'text-base-400'">{{ formatCurrency(partner.holds_cash) }}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr class="font-semibold text-base-800">
          <td class="pt-2 pr-3">{{ t('eventSettlement.sum') }}</td>
          <td class="pt-2 pr-3 text-right tabular-nums">{{ formatCurrency(sum(partners.map(p => p.holds_card))) }}</td>
          <td class="pt-2 text-right tabular-nums">{{ formatCurrency(sum(partners.map(p => p.holds_cash))) }}</td>
        </tr>
      </tfoot>
    </table>

    <div v-else class="space-y-2">
      <div class="grid grid-cols-2 gap-2 text-right text-xs font-medium text-base-600 sm:grid-cols-[minmax(0,1fr)_9rem_9rem]">
        <span class="hidden text-left sm:block">{{ t('eventSettlement.partners.partner') }}</span>
        <span>{{ t('eventSettlement.holdings.card') }}</span>
        <span>{{ t('eventSettlement.holdings.cash') }}</span>
      </div>
      <div
        v-for="partner in partners"
        :key="partner.key"
        class="grid grid-cols-2 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem]"
      >
        <span class="col-span-2 truncate text-sm font-medium text-base-800 sm:col-span-1">{{ partner.label }}</span>
        <CommonCurrencyInput v-model="partner.holds_card" allow-negative :aria-label="`${partner.label}: ${t('eventSettlement.holdings.card')}`" />
        <CommonCurrencyInput v-model="partner.holds_cash" allow-negative :aria-label="`${partner.label}: ${t('eventSettlement.holdings.cash')}`" />
      </div>
    </div>

    <template #live>
      {{ t('eventSettlement.holdings.live', { held: formatCurrency(state.calculation.totalHeld), revenue: formatCurrency(state.calculation.sharedRevenue) }) }}
    </template>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import type { SettlementCardState } from './types'
import type { EventSettlementPartner } from '~/types/eventSettlement'
import { fromCents, toCents } from '~/utils/eventSettlement'
import { bookedHeldDifference, unassignedMoney } from '~/utils/eventSettlementEditing'

const props = defineProps<{
  state: SettlementCardState
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
}>()

const { t } = useI18n()
const { formatCurrency } = useLocaleFormatters()

const openDropdown = ref<string | number | null>(null)
const editing = computed(() => props.state.editing)
const partners = computed(() => props.state.settlement.partners)
const bookedRevenue = computed(() => props.state.context.booked_by_us.revenue)
const sources = computed(() => props.state.context.booked_revenue_sources)
const selfHeld = computed(() => props.state.calculation.partners.find(partner => partner.isSelf)?.held ?? 0)
const bookedDifference = computed(() => bookedHeldDifference(selfHeld.value, bookedRevenue.value, props.state.context.register_card_fees))
const rest = computed(() => unassignedMoney(props.state.calculation))
const restText = computed(() => rest.value > 0
  ? t('eventSettlement.holdings.restMissing', { amount: formatCurrency(rest.value) })
  : t('eventSettlement.holdings.restExceeded', { amount: formatCurrency(-rest.value) }))

function sum(values: number[]) {
  return fromCents(values.reduce((total, value) => total + toCents(value), 0))
}

/** Card money is known from the terminal, so what is left over is cash. */
function assignRest(partner: EventSettlementPartner) {
  partner.holds_cash = fromCents(toCents(partner.holds_cash) + toCents(rest.value))
  openDropdown.value = null
}
</script>
