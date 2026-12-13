<template>
  <SettlementEditableCard
    :step="2"
    :title="t('eventSettlement.revenue.title')"
    icon="material-symbols:point-of-sale-rounded"
    :description="importStatus"
    :editing="editing"
    :can-start-edit="state.canStartEdit"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <template #actions>
      <button
        v-if="canImport && !editing"
        type="button"
        class="btn-outline inline-flex items-center gap-1.5"
        :disabled="importing"
        @click="$emit('import')"
      >
        <Icon :name="importing ? 'material-symbols:progress-activity' : 'material-symbols:sync-rounded'" class="text-lg" :class="importing ? 'animate-spin' : ''" aria-hidden="true" />
        {{ state.settlement.register_imported_at ? t('eventSettlement.revenue.reimport') : t('eventSettlement.revenue.import') }}
      </button>
    </template>

    <div v-if="conflictCount" class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2 text-sm text-warning-800">
      <span class="flex min-w-0 flex-1 items-start gap-2">
        <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0 text-lg" aria-hidden="true" />
        {{ t('eventSettlement.revenue.conflictHint', { count: conflictCount }) }}
      </span>
      <button v-if="editing || state.canStartEdit" type="button" class="btn-outline" @click="showConflict">
        {{ t('eventSettlement.revenue.showConflict') }}
      </button>
    </div>

    <p v-if="!lines.length && !editing" class="text-sm text-base-600">{{ t('eventSettlement.revenue.empty') }}</p>

    <!-- Read view -->
    <template v-if="!editing && lines.length">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-base-200 text-left text-xs text-base-500">
            <th class="py-2 pr-3 font-medium">{{ t('eventSettlement.revenue.name') }}</th>
            <th class="hidden py-2 pr-3 text-right font-medium sm:table-cell">{{ t('eventSettlement.revenue.quantity') }}</th>
            <th class="hidden py-2 pr-3 text-right font-medium sm:table-cell">{{ t('eventSettlement.revenue.unitPrice') }}</th>
            <th class="py-2 text-right font-medium">{{ t('eventSettlement.revenue.amount') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(line, index) in visibleLines" :key="line.id ?? `new-${index}`" class="border-b border-base-100 align-top">
            <td class="py-2 pr-3">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-base-800">{{ line.name }}</span>
                <span v-if="line.kind !== 'item'" class="text-xs text-base-500">({{ t(`eventSettlement.revenue.kinds.${line.kind}`) }})</span>
                <CommonStatusBadge v-if="line.register_conflict" :label="t('eventSettlement.revenue.conflict')" tone="danger" />
                <CommonStatusBadge v-else-if="isRevenueLineEdited(line)" :label="t('eventSettlement.revenue.edited')" tone="warning" />
                <CommonStatusBadge v-if="line.register_missing" :label="t('eventSettlement.revenue.missing')" tone="warning" />
                <CommonStatusBadge v-if="line.source === 'manual' && hasTillLines" :label="t('eventSettlement.revenue.manual')" tone="baseMuted" />
              </div>
              <p v-if="line.quantity !== null" class="text-xs tabular-nums text-base-500 sm:hidden">
                {{ line.quantity }}<template v-if="line.unit_price !== null"> × {{ formatCurrency(line.unit_price) }}</template>
              </p>
              <p v-if="line.register_conflict || isRevenueLineEdited(line)" class="text-xs text-base-500">
                {{ t('eventSettlement.revenue.tillVsSettlement', { till: formatCurrency(line.imported_amount ?? 0), settlement: formatCurrency(line.amount) }) }}
              </p>
            </td>
            <td class="hidden py-2 pr-3 text-right tabular-nums sm:table-cell">{{ line.quantity ?? '' }}</td>
            <td class="hidden py-2 pr-3 text-right tabular-nums sm:table-cell">{{ line.unit_price !== null ? formatCurrency(line.unit_price) : '' }}</td>
            <td class="py-2 text-right tabular-nums">{{ formatCurrency(line.amount) }}</td>
          </tr>
        </tbody>
      </table>
      <button
        v-if="expanded || visibleLines.length < lines.length"
        type="button"
        class="cursor-pointer text-sm font-medium text-link-600 hover:underline"
        ref="toggleRef"
        @click="toggleExpanded"
      >
        {{ expanded ? t('actions.showLess') : t('eventSettlement.revenue.showAll', { count: lines.length }) }}
      </button>
      <p class="flex justify-between gap-3 border-t border-base-200 pt-3 text-sm font-semibold text-base-800">
        <span>{{ t('eventSettlement.revenue.total') }}</span>
        <span class="tabular-nums">{{ formatCurrency(state.calculation.sharedRevenue) }}</span>
      </p>
    </template>

    <!-- Edit view: one line per item, on phones stacked with labels -->
    <div v-if="editing" ref="formRef" class="space-y-2">
      <div v-if="lines.length" class="hidden gap-2 border-x border-transparent px-1.5 text-xs font-medium text-base-600 md:grid" :class="ROW_GRID">
        <span>{{ t('eventSettlement.revenue.name') }}</span>
        <span>{{ t('eventSettlement.revenue.kind') }}</span>
        <span class="text-right">{{ t('eventSettlement.revenue.quantity') }}</span>
        <span class="text-right">{{ t('eventSettlement.revenue.unitPrice') }}</span>
        <span class="text-right">{{ t('eventSettlement.revenue.amount') }}</span>
      </div>

      <div
        v-for="(line, index) in lines"
        :key="line.id ?? `new-${index}`"
        data-row
        :data-conflict="line.register_conflict || undefined"
        class="scroll-mt-4 rounded-lg border p-3 md:p-1.5"
        :class="line.register_conflict ? 'border-danger-200 bg-danger-50/40' : 'border-base-200 md:border-transparent'"
      >
        <div class="grid grid-cols-2 items-end gap-2 md:items-center" :class="ROW_GRID">
          <label class="col-span-2 space-y-1 md:col-span-1">
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.revenue.name') }}</span>
            <input v-model="line.name" class="input" maxlength="255" :aria-label="t('eventSettlement.revenue.name')">
          </label>
          <div class="space-y-1">
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.revenue.kind') }}</span>
            <MenuDropdown v-model="openDropdown" :id="`kind-${index}`">
              <template #trigger="{ styling }">
                <button type="button" :class="[styling, 'cursor-pointer']" :aria-label="`${t('eventSettlement.revenue.kind')}: ${t(`eventSettlement.revenue.kinds.${line.kind}`)}`">
                  <span class="truncate">{{ t(`eventSettlement.revenue.kinds.${line.kind}`) }}</span>
                  <Icon name="material-symbols:keyboard-arrow-down-rounded" class="shrink-0 text-lg text-base-400" />
                </button>
              </template>
              <template #default="{ styling }">
                <button
                  v-for="kind in EVENT_SETTLEMENT_REVENUE_KINDS"
                  :key="kind"
                  type="button"
                  :class="[styling, kind === line.kind ? 'font-medium text-link-600' : '']"
                  @click="line.kind = kind; openDropdown = null"
                >
                  {{ t(`eventSettlement.revenue.kinds.${kind}`) }}
                </button>
              </template>
            </MenuDropdown>
          </div>
          <label class="space-y-1">
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.revenue.quantity') }}</span>
            <input
              :value="line.quantity ?? ''"
              type="number"
              step="1"
              class="input text-right tabular-nums"
              :aria-label="t('eventSettlement.revenue.quantity')"
              @input="setQuantity(line, optionalNumber($event))"
            >
          </label>
          <label class="space-y-1">
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.revenue.unitPrice') }}</span>
            <CommonCurrencyInput :model-value="line.unit_price" allow-negative nullable :aria-label="t('eventSettlement.revenue.unitPrice')" @update:model-value="setUnitPrice(line, $event)" />
          </label>
          <div class="space-y-1">
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.revenue.amount') }}</span>
            <!-- A computed total is text, not a greyed-out field that looks like it could be unlocked. -->
            <p v-if="isCalculated(line)" class="py-2 pr-2 text-right text-sm tabular-nums text-base-800" :title="t('eventSettlement.revenue.calculatedHint')">
              = {{ formatCurrency(line.amount) }}
            </p>
            <CommonCurrencyInput v-else v-model="line.amount" allow-negative :aria-label="t('eventSettlement.revenue.amount')" />
          </div>
          <button
            type="button"
            class="col-span-2 inline-flex h-9 w-9 cursor-pointer items-center justify-center justify-self-end rounded-lg text-base-500 transition hover:bg-danger-50 hover:text-danger-600 md:col-span-1"
            :title="t('actions.remove')"
            :aria-label="`${t('actions.remove')}: ${line.name}`"
            @click="lines.splice(index, 1)"
          >
            <Icon name="material-symbols:delete-outline-rounded" class="text-lg" />
          </button>
        </div>

        <div v-if="line.register_conflict || isRevenueLineEdited(line)" class="mt-2 flex flex-wrap items-center gap-2 text-sm text-base-600">
          <span>{{ t('eventSettlement.revenue.tillValue', { amount: formatCurrency(line.imported_amount ?? 0) }) }}</span>
          <button type="button" class="btn-outline px-3! py-1!" @click="takeTillValue(line)">{{ t('eventSettlement.revenue.takeTillValue') }}</button>
          <button v-if="line.register_conflict" type="button" class="btn-outline px-3! py-1!" @click="line.register_conflict = false">
            {{ t('eventSettlement.revenue.keepValue') }}
          </button>
        </div>
      </div>

      <button type="button" class="btn-outline inline-flex items-center gap-1.5" @click="addLine">
        <Icon name="material-symbols:add-rounded" class="text-lg" aria-hidden="true" />
        {{ t('eventSettlement.revenue.add') }}
      </button>
    </div>

    <template #live>
      {{ t('eventSettlement.revenue.total') }}: <span class="font-semibold tabular-nums text-base-900">{{ formatCurrency(state.calculation.sharedRevenue) }}</span>
    </template>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import type { SettlementCardState } from './types'
import { EVENT_SETTLEMENT_REVENUE_KINDS, type EventSettlementRevenueLine } from '~/types/eventSettlement'
import { isRevenueLineEdited, revenueLineAmount } from '~/utils/eventSettlement'
import { collapseList, tillValuePatch } from '~/utils/eventSettlementEditing'
import { keepInPlace } from '~/utils/pageScroll'

const ROW_GRID = 'md:grid-cols-[minmax(0,1fr)_8rem_5rem_7rem_7rem_2.25rem]'
const COLLAPSED_LINES = 8

const props = defineProps<{
  state: SettlementCardState
  canImport: boolean
  importing: boolean
}>()

const emit = defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
  (e: 'import'): void
}>()

const { t } = useI18n()
const { formatCurrency, formatDateTime } = useLocaleFormatters()

const formRef = ref<HTMLElement | null>(null)
const openDropdown = ref<string | number | null>(null)
const expanded = defineModel<boolean>('expanded', { default: false })
const toggleRef = ref<HTMLElement | null>(null)

/** Folding a long list keeps the button under the pointer instead of jumping further down the page. */
function toggleExpanded() {
  keepInPlace(() => toggleRef.value, () => { expanded.value = !expanded.value })
}

const editing = computed(() => props.state.editing)
const lines = computed(() => props.state.settlement.revenue_lines)
/** "Manual" only tells lines apart where others come from the till. */
const hasTillLines = computed(() => lines.value.some(line => line.source === 'register'))
const conflictCount = computed(() => lines.value.filter(line => line.register_conflict).length)

/** A long till list is folded; lines that differ from the till always show. */
const visibleLines = computed(() => expanded.value
  ? lines.value
  : collapseList(lines.value, COLLAPSED_LINES, line => line.register_conflict || line.register_missing || isRevenueLineEdited(line)))

const importStatus = computed(() => {
  const importedAt = props.state.settlement.register_imported_at
  if (importedAt) return t('eventSettlement.revenue.importedAt', { date: formatDateTime(importedAt) })
  return props.canImport ? t('eventSettlement.revenue.notImported') : ''
})

/** Opens the form if needed (which may save another section first) and jumps to the conflict. */
const jumpToConflict = ref(false)
function showConflict() {
  if (editing.value) {
    scrollToConflict()
    return
  }
  jumpToConflict.value = true
  emit('edit')
}

function scrollToConflict() {
  formRef.value?.querySelector('[data-conflict]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

watch(editing, async (isEditing) => {
  if (!isEditing || !jumpToConflict.value) return
  jumpToConflict.value = false
  await nextTick()
  scrollToConflict()
})

function optionalNumber(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  if (raw === '') return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

/** With quantity and unit price the total is their product; it can't be typed then. */
function isCalculated(line: EventSettlementRevenueLine) {
  return line.quantity !== null && line.unit_price !== null
}

function setQuantity(line: EventSettlementRevenueLine, quantity: number | null) {
  line.quantity = quantity
  line.amount = revenueLineAmount(line)
}

function setUnitPrice(line: EventSettlementRevenueLine, unitPrice: number | null) {
  line.unit_price = unitPrice
  line.amount = revenueLineAmount(line)
}

function takeTillValue(line: EventSettlementRevenueLine) {
  Object.assign(line, tillValuePatch(line))
  line.register_conflict = false
}

async function addLine() {
  lines.value.push({
    id: null,
    kind: 'other',
    source: 'manual',
    source_key: null,
    name: '',
    quantity: null,
    unit_price: null,
    amount: 0,
    imported_amount: null,
    payment: null,
    register_conflict: false,
    register_missing: false,
  })
  await nextTick()
  const rows = formRef.value?.querySelectorAll('[data-row]')
  rows?.[rows.length - 1]?.querySelector('input')?.focus()
}
</script>
