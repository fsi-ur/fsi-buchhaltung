<template>
  <CommonCard :title="t('eventSettlement.title')" icon="material-symbols:handshake-outline-rounded">
    <template #actions>
      <CommonStatusBadge :label="locked ? t('eventSettlement.badge.final') : t('eventSettlement.badge.draft')" :tone="locked ? 'success' : 'warning'" />
      <slot name="actions" />
    </template>

    <!-- The answer: what we pay or get -->
    <div class="rounded-lg bg-base-50 px-4 py-3">
      <template v-if="resultKnown">
        <p class="text-xl font-semibold text-base-900">{{ headline }}</p>
        <ul v-if="ownTransfers.length" class="mt-1 space-y-0.5 text-sm text-base-600">
          <li v-for="(transfer, index) in ownTransfers" :key="transfer.id ?? `new-${index}`">{{ transferText(transfer) }}</li>
        </ul>
      </template>
      <template v-else>
        <p class="font-semibold text-base-800">{{ t('eventSettlement.summary.unknown') }}</p>
        <p class="text-sm text-base-600">{{ t('eventSettlement.summary.unknownHint') }}</p>
      </template>
    </div>

    <dl class="grid grid-cols-2 gap-x-6 gap-y-3 px-1 lg:grid-cols-4">
      <div v-for="stat in stats" :key="stat.label">
        <dt class="text-xs text-base-500">{{ stat.label }}</dt>
        <dd class="font-semibold tabular-nums" :class="stat.value !== null && stat.value < 0 ? 'text-danger-700' : 'text-base-900'">
          {{ stat.value === null ? '–' : formatCurrency(stat.value) }}
        </dd>
      </div>
    </dl>

    <p v-if="context.own_costs_changed_by !== null" class="flex items-start gap-2 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2 text-sm text-warning-800">
      <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0 text-lg" aria-hidden="true" />
      {{ t('eventSettlement.summary.ownCostsChanged', { amount: formatCurrency(context.own_costs_changed_by) }) }}
    </p>

    <!-- Draft: what is there and what is missing; each row leads to its section -->
    <ol v-if="!locked" class="divide-y divide-base-100 overflow-hidden rounded-lg border border-base-200">
      <li v-for="(step, index) in steps" :key="step.key">
        <button
          type="button"
          class="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm transition hover:bg-base-50"
          @click="$emit('go-to', step)"
        >
          <Icon :name="STATUS_STYLES[step.status].icon" class="shrink-0 text-xl" :class="STATUS_STYLES[step.status].color" aria-hidden="true" />
          <span class="sr-only">{{ t(`eventSettlement.steps.status.${step.status}`) }}:</span>
          <span class="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-3">
            <span class="block font-medium text-base-800">{{ index + 1 }}. {{ stepTitles[step.key] }}</span>
            <span class="block tabular-nums sm:text-right" :class="STATUS_STYLES[step.status].text">{{ stepText(step) }}</span>
          </span>
          <Icon name="material-symbols:chevron-right-rounded" class="shrink-0 text-lg text-base-400" aria-hidden="true" />
        </button>
      </li>
    </ol>

    <button
      v-else-if="openTransfers"
      type="button"
      class="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2.5 text-left text-sm text-warning-800 transition hover:bg-warning-100"
      @click="$emit('go-to', steps.find(step => step.key === 'transfers')!)"
    >
      <Icon name="material-symbols:payments-outline-rounded" class="shrink-0 text-xl" aria-hidden="true" />
      <span class="flex-1">{{ t('eventSettlement.summary.openTransfers', { count: openTransfers }) }}</span>
      <Icon name="material-symbols:chevron-right-rounded" class="shrink-0 text-lg" aria-hidden="true" />
    </button>

    <div v-if="locked" class="flex flex-wrap items-center justify-between gap-3 text-sm text-base-600">
      <span class="flex items-center gap-2">
        <Icon name="material-symbols:lock-outline" class="shrink-0 text-lg" aria-hidden="true" />
        {{ t('eventSettlement.lockedHint') }}
      </span>
      <button v-if="canUnlock" type="button" class="btn-outline" :disabled="busy" @click="$emit('unlock')">{{ t('eventSettlement.unlock') }}</button>
    </div>
    <div v-else-if="canEdit" class="flex flex-wrap items-center justify-end gap-3">
      <p v-if="finalizeHint" id="settlement-finalize-hint" class="text-sm text-base-600">{{ finalizeHint }}</p>
      <button
        type="button"
        class="btn-primary inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="busy || Boolean(finalizeHint)"
        :aria-describedby="finalizeHint ? 'settlement-finalize-hint' : undefined"
        @click="$emit('finalize')"
      >
        <Icon name="material-symbols:task-alt-rounded" class="text-lg" aria-hidden="true" />
        {{ t('eventSettlement.finalize') }}
      </button>
    </div>
  </CommonCard>
</template>

<script setup lang="ts">
import { isTransferOpen, paidMethod } from './types'
import type { EventSettlement, EventSettlementContext, EventSettlementTransfer } from '~/types/eventSettlement'
import type { SettlementResult } from '~/utils/eventSettlement'
import type { SettlementStep, SettlementStepKey, SettlementStepStatus } from '~/utils/eventSettlementEditing'

const props = defineProps<{
  settlement: EventSettlement
  context: EventSettlementContext
  calculation: SettlementResult
  steps: SettlementStep[]
  /** What will be paid: saved transfers, or while editing the live ones. */
  transfers: EventSettlementTransfer[]
  locked: boolean
  canEdit: boolean
  canUnlock: boolean
  canFinalize: boolean
  editing: boolean
  busy: boolean
}>()

defineEmits<{
  (e: 'go-to', step: SettlementStep): void
  (e: 'finalize'): void
  (e: 'unlock'): void
}>()

const STATUS_STYLES: Record<SettlementStepStatus, { icon: string, color: string, text: string }> = {
  done: { icon: 'material-symbols:check-circle-rounded', color: 'text-success-600', text: 'text-base-600' },
  open: { icon: 'material-symbols:error-rounded', color: 'text-danger-600', text: 'font-medium text-danger-700' },
  hint: { icon: 'material-symbols:info-rounded', color: 'text-warning-600', text: 'text-warning-800' },
  idle: { icon: 'material-symbols:radio-button-unchecked', color: 'text-base-300', text: 'text-base-500' },
}

const { t } = useI18n()
const { formatCurrency, formatPercent } = useLocaleFormatters()

const stepTitles = computed<Record<SettlementStepKey, string>>(() => ({
  partners: t('eventSettlement.partners.title'),
  revenue: t('eventSettlement.revenue.title'),
  holdings: t('eventSettlement.holdings.title'),
  costs: t('eventSettlement.costs.title'),
  transfers: t('eventSettlement.transfers.title'),
}))

const self = computed(() => props.calculation.partners.find(partner => partner.isSelf) ?? null)

/** With shares, money or a till conflict still open (or no figures at all), any amount shown here would be wrong. */
const resultKnown = computed(() => props.locked
  || ((props.calculation.sharedRevenue !== 0 || props.calculation.sharedCosts !== 0)
    && props.steps.every(step => step.status !== 'open' || step.key === 'transfers')))

const headline = computed(() => {
  const balance = self.value?.balance ?? 0
  if (balance > 0) return t('eventSettlement.summary.wePay', { amount: formatCurrency(balance) })
  if (balance < 0) return t('eventSettlement.summary.weReceive', { amount: formatCurrency(-balance) })
  return t('eventSettlement.summary.even')
})

const stats = computed(() => [
  { label: t('eventSettlement.result.revenue'), value: props.calculation.sharedRevenue },
  { label: t('eventSettlement.result.costs'), value: props.calculation.sharedCosts },
  { label: t('eventSettlement.result.profit'), value: props.calculation.profit },
  {
    label: t('eventSettlement.summary.ownProfit', { share: formatPercent(self.value?.profitSharePct ?? 0) }),
    value: resultKnown.value ? self.value?.profitShare ?? null : null,
  },
])

const ownTransfers = computed(() => props.transfers.filter(transfer => transfer.from_key === self.value?.key || transfer.to_key === self.value?.key))
const openTransfers = computed(() => props.transfers.filter(transfer => isTransferOpen(transfer, self.value?.key ?? null)).length)

function labelOf(key: string) {
  return props.settlement.partners.find(partner => partner.key === key)?.label || t('eventSettlement.partners.unnamed')
}

function transferText(transfer: EventSettlementTransfer) {
  const method = t(`eventSettlement.transfers.methods.${paidMethod(transfer)}`)
  const amount = formatCurrency(transfer.amount)
  return transfer.from_key === self.value?.key
    ? t('eventSettlement.summary.transferTo', { amount, partner: labelOf(transfer.to_key), method })
    : t('eventSettlement.summary.transferFrom', { amount, partner: labelOf(transfer.from_key), method })
}

function stepText(step: SettlementStep) {
  const isShare = step.code === 'sharesMissing' || step.code === 'sharesExceeded'
  return t(`eventSettlement.steps.texts.${step.code}`, {
    amount: isShare ? formatPercent(step.amount) : formatCurrency(step.amount),
    count: step.count,
  })
}

const finalizeHint = computed(() => {
  if (props.editing) return t('eventSettlement.finalizeEditing')
  return props.canFinalize ? '' : t('eventSettlement.finalizeBlocked')
})
</script>
