<template>
  <SettlementEditableCard
    :step="4"
    :title="t('eventSettlement.costs.title')"
    icon="material-symbols:receipt-long-outline-rounded"
    :editing="editing"
    :can-start-edit="state.canStartEdit"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <!-- Our receipts: live from the event's cost centres, so there is nothing to type here -->
    <div class="space-y-2">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-sm font-semibold text-base-800"><span class="font-normal tabular-nums text-base-500">1.</span> {{ self?.label || state.context.self_label }}</h3>
        <span class="text-sm font-semibold tabular-nums text-base-800">{{ formatCurrency(resultFor(self?.key)?.costs ?? state.context.own_costs) }}</span>
      </div>
      <p v-if="!state.context.event.cost_centres.length" class="flex items-start gap-1.5 text-sm text-warning-800">
        <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0" aria-hidden="true" />
        {{ t('eventSettlement.costs.noCostCentres') }}
      </p>
      <template v-else>
        <p class="text-xs text-base-500">{{ t('eventSettlement.costs.ownHint') }}</p>
        <p v-if="!state.context.own_receipts.length" class="text-sm text-base-600">{{ t('eventSettlement.costs.noOwnReceipts') }}</p>
        <ul v-else class="divide-y divide-base-100 overflow-hidden rounded-lg border border-base-200">
          <li v-for="(receipt, index) in visibleReceipts" :key="receipt.receipt_id">
            <component
              :is="canOpenReceipts ? 'button' : 'div'"
              :type="canOpenReceipts ? 'button' : undefined"
              class="flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
              :class="canOpenReceipts ? 'cursor-pointer transition hover:bg-base-50' : ''"
              @click="canOpenReceipts && $emit('open-receipt', receipt.receipt_id)"
            >
              <span class="w-8 shrink-0 tabular-nums text-base-500">{{ settlementCostNumber(1, index) }}</span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-base-800">{{ receipt.company_name || t('eventSettlement.costs.receiptWithoutCompany') }}</span>
                <span class="block text-xs text-base-500">
                  {{ formatDate(receipt.receipt_date) }}<template v-if="receipt.receipt_number"> · {{ receipt.receipt_number }}</template>
                </span>
              </span>
              <span class="shrink-0 tabular-nums">{{ formatCurrency(receipt.amount) }}</span>
              <Icon v-if="canOpenReceipts" name="material-symbols:chevron-right-rounded" class="shrink-0 text-lg text-base-400" aria-hidden="true" />
            </component>
          </li>
        </ul>
        <button
          v-if="expanded || visibleReceipts.length < state.context.own_receipts.length"
          type="button"
          class="cursor-pointer text-sm font-medium text-link-600 hover:underline"
          ref="toggleRef"
          @click="toggleExpanded"
        >
          {{ expanded ? t('actions.showLess') : t('eventSettlement.costs.showAllReceipts', { count: state.context.own_receipts.length }) }}
        </button>
      </template>
      <div v-if="unsettledCosts !== 0" class="space-y-1 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2">
        <p class="flex justify-between gap-3 text-sm text-warning-800">
          <span>{{ t('eventSettlement.costs.unsettledLine') }}</span>
          <span class="shrink-0 tabular-nums">{{ formatCurrency(-unsettledCosts) }}</span>
        </p>
        <p class="text-xs text-warning-800">{{ t('eventSettlement.costs.unsettledHint') }}</p>
      </div>
      <p v-if="state.context.register_card_fees" class="flex items-start gap-1.5 text-xs text-base-600">
        <Icon name="material-symbols:info-outline-rounded" class="mt-0.5 shrink-0" aria-hidden="true" />
        {{ t('eventSettlement.costs.cardFeesHint', { amount: formatCurrency(state.context.register_card_fees) }) }}
      </p>
      <template v-if="self">
        <label v-if="editing" class="flex flex-wrap items-center justify-between gap-2 text-sm text-base-600">
          {{ t('eventSettlement.costs.retainedStock') }}
          <CommonCurrencyInput v-model="self.retained_stock" class="w-32!" />
        </label>
        <div v-else-if="self.retained_stock" class="space-y-1 rounded-lg border border-base-200 px-3 py-2">
          <p class="flex justify-between gap-3 text-sm">
            <span class="text-base-800">{{ t('eventSettlement.costs.retainedStockLine') }}</span>
            <span class="shrink-0 tabular-nums">{{ formatCurrency(-self.retained_stock) }}</span>
          </p>
          <p class="text-xs text-base-600">{{ t('eventSettlement.costs.retainedStockHint', { partner: partnerName(self) }) }}</p>
        </div>
      </template>
    </div>

    <!-- Partner costs -->
    <div v-for="{ partner, number } in otherGroups" :key="partner.key" :data-partner="partner.key" class="space-y-2 border-t border-base-100 pt-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-sm font-semibold text-base-800"><span class="font-normal tabular-nums text-base-500">{{ number }}.</span> {{ partner.label || t('eventSettlement.partners.unnamed') }}</h3>
        <span class="text-sm tabular-nums" :class="hasCosts(partner) ? 'font-semibold text-base-800' : 'text-base-500'">
          {{ hasCosts(partner) || editing ? formatCurrency(resultFor(partner.key)?.costs ?? 0) : t('eventSettlement.costs.none') }}
        </span>
      </div>

      <template v-if="!editing">
        <ul v-if="partner.cost_lines.length" class="divide-y divide-base-100 rounded-lg border border-base-200">
          <li v-for="(line, index) in partner.cost_lines" :key="line.id ?? `new-${index}`" class="space-y-1 px-3 py-2 text-sm">
            <div class="flex items-center justify-between gap-3">
              <span class="w-8 shrink-0 tabular-nums text-base-500">{{ settlementCostNumber(number, index) }}</span>
              <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <span class="text-base-800">{{ line.description }}</span>
                <CommonStatusBadge v-if="line.document_missing" :label="t('eventSettlement.costs.documentMissing')" tone="warning" />
              </span>
              <span class="shrink-0 tabular-nums">{{ formatCurrency(line.amount) }}</span>
            </div>
            <CommonAttachmentPicker
              v-if="line.attachments.fileIds.length"
              :model-value="line.attachments"
              scope="event_settlement"
              :known-files="line.attachment_items ?? []"
              :allow-documents="false"
              read-only
            />
          </li>
        </ul>
        <div v-if="partner.retained_stock" class="space-y-1 rounded-lg border border-base-200 px-3 py-2">
          <p class="flex justify-between gap-3 text-sm">
            <span class="text-base-800">{{ t('eventSettlement.costs.retainedStockLine') }}</span>
            <span class="shrink-0 tabular-nums">{{ formatCurrency(-partner.retained_stock) }}</span>
          </p>
          <p class="text-xs text-base-600">{{ t('eventSettlement.costs.retainedStockHint', { partner: partnerName(partner) }) }}</p>
        </div>
      </template>

      <template v-else>
        <div
          v-for="(line, index) in partner.cost_lines"
          :key="line.id ?? `new-${index}`"
          data-row
          class="space-y-2 rounded-lg border border-base-200 p-3"
        >
          <div class="grid grid-cols-[minmax(0,1fr)_7rem_2.25rem] items-center gap-2">
            <input
              v-model="line.description"
              class="input"
              maxlength="255"
              :placeholder="t('eventSettlement.costs.description')"
              :aria-label="t('eventSettlement.costs.description')"
            >
            <CommonCurrencyInput v-model="line.amount" allow-negative :aria-label="t('eventSettlement.costs.amount')" />
            <button
              type="button"
              class="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-base-500 transition hover:bg-danger-50 hover:text-danger-600"
              :title="t('actions.remove')"
              :aria-label="`${t('actions.remove')}: ${line.description}`"
              @click="partner.cost_lines.splice(index, 1)"
            >
              <Icon name="material-symbols:delete-outline-rounded" class="text-lg" />
            </button>
          </div>
          <div class="flex flex-wrap items-end justify-between gap-3">
            <CommonAttachmentPicker
              v-model="line.attachments"
              scope="event_settlement"
              :entity-id="state.settlement.id || null"
              :known-files="line.attachment_items ?? []"
              :allow-documents="false"
              :disabled="state.saving"
            />
            <!-- With a receipt attached there is nothing to hand in later. -->
            <div v-if="!line.attachments.fileIds.length || line.document_missing" class="flex items-center gap-2 text-sm text-base-700">
              <CommonToggleSwitch v-model="line.document_missing" :label="t('eventSettlement.costs.documentMissingLabel')" />
              <span aria-hidden="true">{{ t('eventSettlement.costs.documentMissingLabel') }}</span>
            </div>
          </div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <button type="button" class="btn-outline inline-flex items-center gap-1.5" :aria-label="`${t('eventSettlement.costs.add')}: ${partner.label}`" @click="addLine(partner, $event)">
            <Icon name="material-symbols:add-rounded" class="text-lg" aria-hidden="true" />
            {{ t('eventSettlement.costs.add') }}
          </button>
          <label class="flex items-center gap-2 text-sm text-base-600">
            {{ t('eventSettlement.costs.retainedStock') }}
            <CommonCurrencyInput v-model="partner.retained_stock" class="w-32!" />
          </label>
        </div>
      </template>
    </div>

    <p v-if="!editing" class="flex items-baseline justify-between gap-2 border-t border-base-200 pt-3 text-sm font-semibold text-base-800">
      <span>{{ t('eventSettlement.costs.total') }}</span>
      <span class="tabular-nums">{{ formatCurrency(state.calculation.sharedCosts) }}</span>
    </p>

    <template #live>
      {{ t('eventSettlement.costs.total') }}: <span class="font-semibold tabular-nums text-base-900">{{ formatCurrency(state.calculation.sharedCosts) }}</span>
    </template>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import type { SettlementCardState } from './types'
import type { EventSettlementPartner } from '~/types/eventSettlement'
import { settlementCostGroups, settlementCostNumber } from '~/utils/eventSettlement'
import { collapseList } from '~/utils/eventSettlementEditing'
import { keepInPlace } from '~/utils/pageScroll'

const COLLAPSED_RECEIPTS = 5

const props = defineProps<{
  state: SettlementCardState
  canOpenReceipts: boolean
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
  (e: 'open-receipt', receiptId: number): void
}>()

const { t } = useI18n()
const { formatCurrency, formatDate } = useLocaleFormatters()

const expanded = defineModel<boolean>('expanded', { default: false })
const toggleRef = ref<HTMLElement | null>(null)

/** Folding a long list keeps the button under the pointer instead of jumping further down the page. */
function toggleExpanded() {
  keepInPlace(() => toggleRef.value, () => { expanded.value = !expanded.value })
}

const editing = computed(() => props.state.editing)
const otherGroups = computed(() => settlementCostGroups(props.state.settlement.partners).filter(group => !group.partner.is_self))
const self = computed(() => props.state.settlement.partners.find(p => p.is_self) ?? null)
const visibleReceipts = computed(() => expanded.value
  ? props.state.context.own_receipts
  : collapseList(props.state.context.own_receipts, COLLAPSED_RECEIPTS))

/** Receipts changed after finalizing: listed above, but not part of the settlement's costs. */
const unsettledCosts = computed(() => props.state.calculation.own?.unsettledCosts ?? 0)

function resultFor(key: string | undefined) {
  return props.state.calculation.partners.find(p => p.key === key)
}

function partnerName(partner: EventSettlementPartner) {
  return partner.label || t('eventSettlement.partners.unnamed')
}

function hasCosts(partner: EventSettlementPartner) {
  return partner.cost_lines.length > 0 || partner.retained_stock !== 0
}

async function addLine(partner: EventSettlementPartner, event: MouseEvent) {
  const section = (event.currentTarget as HTMLElement).closest('[data-partner]')
  partner.cost_lines.push({ id: null, description: '', amount: 0, document_missing: false, attachments: { documentIds: [], fileIds: [] } })
  await nextTick()
  const rows = section?.querySelectorAll('[data-row]')
  rows?.[rows.length - 1]?.querySelector('input')?.focus()
}
</script>
