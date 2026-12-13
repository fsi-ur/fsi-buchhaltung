<template>
  <SettlementEditableCard
    :step="5"
    :title="t('eventSettlement.transfers.title')"
    icon="material-symbols:swap-horiz-rounded"
    :edit-label="t('eventSettlement.transfers.edit')"
    :editing="editing"
    :can-start-edit="state.canStartEdit && !waiting"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <p v-if="waiting" class="text-sm text-base-600">{{ t('eventSettlement.transfers.waiting') }}</p>

    <template v-else>
      <p class="text-sm text-base-600">{{ t('eventSettlement.result.explanation') }}</p>
      <SettlementDistributionTable :partners="state.calculation.partners" />
    </template>

    <div v-if="!waiting || transfers.length" class="space-y-2">
      <h3 class="text-sm font-semibold text-base-800">{{ t('eventSettlement.transfers.listTitle') }}</h3>

      <!-- Read view -->
      <template v-if="!editing">
        <p v-if="!transfers.length" class="text-sm text-base-600">{{ t('eventSettlement.transfers.none') }}</p>
        <ul v-else class="divide-y divide-base-100 rounded-lg border border-base-200">
          <li v-for="(transfer, index) in transfers" :key="transfer.id ?? `suggested-${index}`" class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 text-sm">
            <div class="min-w-0 space-y-0.5">
              <p class="flex flex-wrap items-center gap-1.5">
                <span class="font-medium text-base-800">{{ partnerLabel(transfer.from_key) }}</span>
                <Icon name="material-symbols:arrow-right-alt-rounded" class="text-base-400" aria-hidden="true" />
                <span class="sr-only">{{ t('eventSettlement.transfers.to') }}</span>
                <span class="font-medium text-base-800">{{ partnerLabel(transfer.to_key) }}</span>
                <CommonStatusBadge :label="t(`eventSettlement.transfers.methods.${paidMethod(transfer)}`)" tone="baseMuted" />
              </p>
              <p v-if="locked || isTransferFrozen(transfer)" class="text-xs" :class="statusClass(transfer)">{{ statusText(transfer) }}</p>
            </div>
            <div class="ml-auto flex items-center gap-2">
              <button
                v-if="transfer.bank_statement_id && canOpenBankStatements"
                type="button"
                class="btn-outline px-3! py-1!"
                @click="$emit('open-bank-statement', transfer.bank_statement_id)"
              >
                {{ t('eventSettlement.transfers.openBankStatement') }}
              </button>
              <button
                v-if="transfer.method !== 'bank' && !transfer.bank_position_id && transfer.id && canSettle && isTransferTracked(transfer, selfKey)"
                type="button"
                class="btn-outline px-3! py-1!"
                @click="$emit('settle', transfer)"
              >
                {{ transfer.settled_on ? t('eventSettlement.transfers.editHandover') : t('eventSettlement.transfers.recordHandover') }}
              </button>
              <span class="min-w-20 text-right font-semibold tabular-nums">{{ formatCurrency(transfer.amount) }}</span>
            </div>
          </li>
        </ul>
        <p v-if="hasSuggestions && !locked" class="text-xs text-base-600">{{ t('eventSettlement.transfers.suggestedHint') }} {{ t('eventSettlement.transfers.methodHint') }}</p>
      </template>

      <!-- Edit view: fixed payments are rows; the rest is suggested below and follows every change -->
      <div v-else ref="formRef" class="space-y-3">
        <p class="text-sm text-base-600">{{ t('eventSettlement.transfers.editHint') }}</p>

        <div
          v-for="(transfer, index) in keptTransfers"
          :key="transfer.id ?? `new-${index}`"
          data-row
          class="rounded-lg border border-base-200 p-3"
        >
          <!-- Paid or handed over: nothing to edit, so no greyed-out fields -->
          <div v-if="isTransferFrozen(transfer)" class="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div>
              <p class="flex flex-wrap items-center gap-1.5 font-medium text-base-800">
                {{ partnerLabel(transfer.from_key) }}
                <Icon name="material-symbols:arrow-right-alt-rounded" class="text-base-400" aria-hidden="true" />
                {{ partnerLabel(transfer.to_key) }}
              </p>
              <p class="flex items-center gap-1 text-xs text-success-700">
                <Icon name="material-symbols:lock-outline" aria-hidden="true" />
                {{ statusText(transfer) }}
              </p>
            </div>
            <span class="font-semibold tabular-nums">{{ formatCurrency(transfer.amount) }}</span>
          </div>

          <template v-else>
            <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] items-end gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_8rem_2.25rem]">
              <div v-for="side in (['from_key', 'to_key'] as const)" :key="side" class="space-y-1">
                <span class="block text-xs font-medium text-base-600">{{ side === 'from_key' ? t('eventSettlement.transfers.from') : t('eventSettlement.transfers.to') }}</span>
                <MenuDropdown v-model="openDropdown" :id="`${side}-${index}`">
                  <template #trigger="{ styling }">
                    <button type="button" :class="[styling, 'cursor-pointer']">
                      <span class="truncate" :class="transfer[side] ? '' : 'text-base-500'">{{ transfer[side] ? partnerLabel(transfer[side]) : t('eventSettlement.transfers.choosePartner') }}</span>
                      <Icon name="material-symbols:keyboard-arrow-down-rounded" class="shrink-0 text-lg text-base-400" />
                    </button>
                  </template>
                  <template #default="{ styling }">
                    <button
                      v-for="partner in selectablePartners(transfer, side)"
                      :key="partner.key"
                      type="button"
                      :class="[styling, partner.key === transfer[side] ? 'font-medium text-link-600' : '']"
                      @click="setSide(transfer, side, partner.key)"
                    >
                      {{ partner.label || t('eventSettlement.partners.unnamed') }}
                    </button>
                  </template>
                </MenuDropdown>
              </div>
              <button
                type="button"
                class="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-base-500 transition hover:bg-danger-50 hover:text-danger-600 lg:order-last"
                :title="t('actions.remove')"
                :aria-label="t('actions.remove')"
                @click="removeTransfer(transfer)"
              >
                <Icon name="material-symbols:delete-outline-rounded" class="text-lg" />
              </button>
              <CommonSegmentedControl
                class="col-span-3 lg:col-span-1"
                :model-value="transfer.method"
                :options="methodOptions"
                :aria-label="t('eventSettlement.transfers.method')"
                @update:model-value="setMethod(transfer, $event as EventSettlementTransferMethod)"
              />
              <label class="col-span-2 space-y-1 lg:col-span-1">
                <span class="block text-xs font-medium text-base-600">{{ t('eventSettlement.transfers.amount') }}</span>
                <CommonCurrencyInput v-model="transfer.amount" />
              </label>
            </div>
            <p v-if="transfer.from_key && transfer.to_key && !isTransferTracked(transfer, selfKey)" class="mt-2 text-xs text-base-600">
              {{ t('eventSettlement.transfers.betweenPartners') }}
            </p>
          </template>
        </div>

        <ul v-if="suggestions.length" class="divide-y divide-base-100 rounded-lg border border-dashed border-base-300">
          <li v-for="(suggestion, index) in suggestions" :key="index" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span class="flex flex-wrap items-center gap-1.5">
              {{ partnerLabel(suggestion.from_key) }}
              <Icon name="material-symbols:arrow-right-alt-rounded" class="text-base-400" aria-hidden="true" />
              {{ partnerLabel(suggestion.to_key) }}
              <CommonStatusBadge :label="t(`eventSettlement.transfers.methods.${suggestion.method}`)" tone="baseMuted" />
              <CommonStatusBadge :label="t('eventSettlement.transfers.suggested')" tone="base" />
            </span>
            <span class="ml-auto flex items-center gap-2">
              <span class="font-semibold tabular-nums">{{ formatCurrency(suggestion.amount) }}</span>
              <button type="button" class="btn-outline px-3! py-1!" @click="adopt(suggestion)">{{ t('eventSettlement.transfers.adopt') }}</button>
            </span>
          </li>
        </ul>

        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn-outline inline-flex items-center gap-1.5" @click="addTransfer">
            <Icon name="material-symbols:add-rounded" class="text-lg" aria-hidden="true" />
            {{ t('eventSettlement.transfers.add') }}
          </button>
          <button v-if="keptTransfers.some(transfer => !isTransferFrozen(transfer))" type="button" class="btn-outline inline-flex items-center gap-1.5" @click="resetToSuggestions">
            <Icon name="material-symbols:restart-alt-rounded" class="text-lg" aria-hidden="true" />
            {{ t('eventSettlement.transfers.resetToSuggestions') }}
          </button>
        </div>
      </div>
    </div>

    <SettlementOwnBooksDetails v-if="!waiting && state.calculation.own" :own="state.calculation.own" :booked="state.context.booked_by_us" />

    <template #live>
      <span v-if="unbalanced" class="font-medium text-danger-700">
        {{ t('eventSettlement.steps.texts.transfersUnbalanced', { amount: formatCurrency(unbalanced.amount ?? 0) }) }}
      </span>
      <span v-else>{{ t('eventSettlement.transfers.balanced') }}</span>
    </template>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import SettlementDistributionTable from './DistributionTable.vue'
import SettlementOwnBooksDetails from './OwnBooksDetails.vue'
import { isTransferFrozen, isTransferOpen, isTransferTracked, paidMethod, type SettlementCardState } from './types'
import type { EventSettlementTransfer, EventSettlementTransferMethod } from '~/types/eventSettlement'

const props = defineProps<{
  state: SettlementCardState
  /** What to list: saved transfers, or (while another card is edited) the kept ones plus the live suggestions. */
  transfers: EventSettlementTransfer[]
  /** Live suggestions for what the kept transfers leave open (edit view). */
  suggestions: EventSettlementTransfer[]
  /** Shares or money held aren't complete yet, so there is no result to distribute. */
  waiting: boolean
  locked: boolean
  canSettle: boolean
  canOpenBankStatements: boolean
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
  (e: 'settle', transfer: EventSettlementTransfer): void
  (e: 'open-bank-statement', bankStatementId: number): void
}>()

const { t } = useI18n()
const { formatCurrency, formatDate } = useLocaleFormatters()

const formRef = ref<HTMLElement | null>(null)
const openDropdown = ref<string | number | null>(null)
const editing = computed(() => props.state.editing)
const partners = computed(() => props.state.settlement.partners)
const selfKey = computed(() => partners.value.find(p => p.is_self)?.key ?? null)
const keptTransfers = computed(() => props.state.settlement.transfers.filter(transfer => !transfer.is_suggested || isTransferFrozen(transfer)))
const hasSuggestions = computed(() => props.transfers.some(transfer => transfer.is_suggested))
const unbalanced = computed(() => props.state.calculation.issues.find(issue => issue.code === 'unbalanced') ?? null)

const methodOptions = computed(() => [
  { value: 'bank', label: t('eventSettlement.transfers.methods.bank') },
  { value: 'cash', label: t('eventSettlement.transfers.methods.cash') },
  { value: 'any', label: t('eventSettlement.transfers.methodAny') },
])

function partnerLabel(key: string) {
  return partners.value.find(p => p.key === key)?.label || t('eventSettlement.partners.unnamed')
}

/** Nobody pays themselves: the partner on the other side isn't offered. */
function selectablePartners(transfer: EventSettlementTransfer, side: 'from_key' | 'to_key') {
  const other = side === 'from_key' ? transfer.to_key : transfer.from_key
  return partners.value.filter(partner => partner.key !== other)
}

function statusClass(transfer: EventSettlementTransfer) {
  if (!isTransferTracked(transfer, selfKey.value)) return 'text-base-600'
  return isTransferOpen(transfer, selfKey.value) ? 'text-warning-800' : 'text-success-700'
}

function statusText(transfer: EventSettlementTransfer) {
  if (!isTransferTracked(transfer, selfKey.value)) return t('eventSettlement.transfers.betweenPartners')
  if (transfer.bank_position_id) return t('eventSettlement.transfers.bankBooked')
  if (!transfer.settled_on) {
    if (transfer.method === 'bank') return t('eventSettlement.transfers.bankOpen')
    return transfer.method === 'any' ? t('eventSettlement.transfers.anyOpen') : t('eventSettlement.transfers.cashOpen')
  }
  const via = transfer.cash_booking === 'register' && transfer.register_number !== null
    ? t('eventSettlement.transfers.viaRegister', { number: transfer.register_number })
    : ''
  return t('eventSettlement.transfers.cashHandedOver', {
    date: formatDate(transfer.settled_on),
    name: transfer.settled_by_name || '–',
    via,
  })
}

function setSide(transfer: EventSettlementTransfer, side: 'from_key' | 'to_key', key: string) {
  transfer[side] = key
  if (!isTransferTracked(transfer, selfKey.value)) {
    transfer.cash_booking = transfer.method !== 'bank' ? 'handover' : null
    transfer.register_number = null
  }
  openDropdown.value = null
}

function setMethod(transfer: EventSettlementTransfer, method: EventSettlementTransferMethod) {
  transfer.method = method
  transfer.cash_booking = method !== 'bank' ? 'handover' : null
  transfer.register_number = null
}

function blankTransfer(): EventSettlementTransfer {
  return {
    id: null,
    from_key: '',
    to_key: '',
    amount: 0,
    method: 'bank',
    cash_booking: null,
    register_number: null,
    settled_on: null,
    settled_by: null,
    is_suggested: false,
  }
}

async function addTransfer() {
  props.state.settlement.transfers.push(blankTransfer())
  await nextTick()
  const rows = formRef.value?.querySelectorAll('[data-row]')
  rows?.[rows.length - 1]?.querySelector('button')?.focus()
}

function removeTransfer(transfer: EventSettlementTransfer) {
  const list = props.state.settlement.transfers
  const index = list.indexOf(transfer)
  if (index >= 0) list.splice(index, 1)
}

/** Turns a suggestion into a payment of its own that can be changed and stays as it is. */
function adopt(suggestion: EventSettlementTransfer) {
  props.state.settlement.transfers.push({
    ...blankTransfer(),
    from_key: suggestion.from_key,
    to_key: suggestion.to_key,
    amount: suggestion.amount,
    method: suggestion.method,
    cash_booking: suggestion.method !== 'bank' ? 'handover' : null,
  })
}

function resetToSuggestions() {
  const settlement = props.state.settlement
  settlement.transfers = settlement.transfers.filter(isTransferFrozen)
}
</script>
