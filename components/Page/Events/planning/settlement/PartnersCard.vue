<template>
  <SettlementEditableCard
    :step="1"
    :title="t('eventSettlement.partners.title')"
    icon="material-symbols:groups-outline-rounded"
    :description="editing ? t('eventSettlement.partners.editHint') : ''"
    :editing="editing"
    :can-start-edit="state.canStartEdit"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <!-- Read view -->
    <ul v-if="!editing" class="divide-y divide-base-100 rounded-lg border border-base-200">
      <li v-for="partner in partners" :key="partner.key" class="flex items-center justify-between gap-3 px-3 py-2 text-sm">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-medium text-base-800">{{ partner.label }}</span>
            <CommonStatusBadge v-if="partner.is_self" :label="t('eventSettlement.partners.self')" tone="success" />
            <CommonStatusBadge v-if="state.settlement.issued_by_key === partner.key" :label="t('eventSettlement.partners.issuer')" tone="base" />
          </div>
          <p v-if="partner.company_name && partner.company_name !== partner.label" class="text-xs text-base-500">{{ partner.company_name }}</p>
        </div>
        <span class="shrink-0 font-medium tabular-nums">{{ formatPercent(partner.profit_share_pct) }}</span>
      </li>
    </ul>

    <!-- Edit view: one line per partner, on phones stacked with labels -->
    <div v-else ref="formRef" class="space-y-3">
      <div class="hidden gap-2 text-xs font-medium text-base-600 md:grid" :class="ROW_GRID">
        <span>{{ t('eventSettlement.partners.company') }}</span>
        <span>{{ t('eventSettlement.partners.label') }}</span>
        <span class="text-right">{{ t('eventSettlement.partners.share') }}</span>
      </div>

      <div
        v-for="(partner, index) in partners"
        :key="partner.key"
        :data-row="partner.key"
        class="grid grid-cols-[minmax(0,1fr)_2.25rem] items-end gap-2 rounded-lg border border-base-200 p-3 md:items-center md:rounded-none md:border-0 md:p-0"
        :class="ROW_GRID"
      >
        <div class="space-y-1" :class="partner.is_self ? 'col-span-2 md:col-span-1' : ''">
          <p v-if="partner.is_self" class="text-sm font-medium text-base-800">{{ t('eventSettlement.partners.self') }}</p>
          <template v-else>
            <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.partners.company') }}</span>
            <CommonSearchSelect
              v-model="companyQueries[partner.key]"
              :options="companyOptions"
              :selected-label="partner.company_name ?? ''"
              :placeholder="t('eventSettlement.partners.companyPlaceholder')"
              :empty-text="createCompany ? t('eventSettlement.partners.noCompanyMatch') : t('eventSettlement.partners.noCompanies')"
              :allow-create="Boolean(createCompany)"
              :create-action-label="t('actions.createNew')"
              @select="selectCompany(partner, $event as EventSettlementCompany)"
              @create="createAndSelect(partner)"
              @clear-selection="clearCompany(partner)"
            />
          </template>
        </div>
        <button
          v-if="!partner.is_self"
          type="button"
          class="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-base-500 transition hover:bg-danger-50 hover:text-danger-600 md:order-last"
          :title="t('actions.remove')"
          :aria-label="`${t('actions.remove')}: ${partner.label || t('eventSettlement.partners.unnamed')}`"
          @click="removePartner(index)"
        >
          <Icon name="material-symbols:delete-outline-rounded" class="text-lg" />
        </button>
        <label class="col-span-2 space-y-1 md:col-span-1">
          <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.partners.label') }}</span>
          <input v-model="partner.label" class="input" maxlength="127" :placeholder="partner.company_name ?? ''" :aria-label="t('eventSettlement.partners.label')">
        </label>
        <label class="col-span-2 space-y-1 md:col-span-1">
          <span class="text-xs font-medium text-base-600 md:hidden">{{ t('eventSettlement.partners.share') }}</span>
          <span class="relative block">
            <input
              v-model.number="partner.profit_share_pct"
              type="number"
              min="0"
              max="100"
              step="0.01"
              class="input pr-7! text-right tabular-nums"
              :aria-label="`${t('eventSettlement.partners.share')}: ${partner.label || t('eventSettlement.partners.unnamed')}`"
              @focus="($event.target as HTMLInputElement).select()"
            >
            <span class="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-base-500" aria-hidden="true">%</span>
          </span>
        </label>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn-outline inline-flex items-center gap-1.5" @click="addPartner">
          <Icon name="material-symbols:add-rounded" class="text-lg" aria-hidden="true" />
          {{ t('eventSettlement.partners.add') }}
        </button>
        <button v-if="partners.length > 1" type="button" class="btn-outline inline-flex items-center gap-1.5" @click="splitEvenly">
          <Icon name="material-symbols:balance-rounded" class="text-lg" aria-hidden="true" />
          {{ t('eventSettlement.partners.splitEvenly') }}
        </button>
      </div>
    </div>

    <template #live>
      <span v-if="missingShare === 0">{{ t('eventSettlement.partners.sharesComplete') }}</span>
      <span v-else class="font-medium text-danger-700">
        {{ missingShare > 0
          ? t('eventSettlement.steps.texts.sharesMissing', { amount: formatPercent(missingShare) })
          : t('eventSettlement.steps.texts.sharesExceeded', { amount: formatPercent(-missingShare) }) }}
      </span>
    </template>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import type { SettlementCardState } from './types'
import type { EventSettlementCompany, EventSettlementPartner } from '~/types/eventSettlement'
import { fromCents, toCents } from '~/utils/eventSettlement'
import { evenShares } from '~/utils/eventSettlementEditing'

const ROW_GRID = 'md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem_2.25rem]'

const props = defineProps<{
  state: SettlementCardState
  companies: EventSettlementCompany[]
  /** Set when the user may create companies: creates one from the typed name. */
  createCompany?: ((name: string) => Promise<EventSettlementCompany | null>) | null
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
}>()

const { t } = useI18n()
const { formatPercent } = useLocaleFormatters()

const formRef = ref<HTMLElement | null>(null)
const editing = computed(() => props.state.editing)
const partners = computed(() => props.state.settlement.partners)
const companyQueries = reactive<Record<string, string>>({})

/** Percentage points still to hand out; negative when the shares exceed 100 %. */
const missingShare = computed(() => fromCents(10000 - partners.value.reduce((sum, partner) => sum + toCents(partner.profit_share_pct), 0)))

const companyOptions = computed(() => {
  const taken = new Set(partners.value.map(p => p.company_id).filter(Boolean))
  return props.companies
    .filter(company => !taken.has(company.id))
    .map(company => ({ key: company.id, label: company.name, value: company }))
})

function selectCompany(partner: EventSettlementPartner, company: EventSettlementCompany) {
  const previousName = partner.company_name
  partner.company_id = company.id
  partner.company_name = company.name
  if (!partner.label || partner.label === previousName) partner.label = company.name
  companyQueries[partner.key] = ''
}

async function createAndSelect(partner: EventSettlementPartner) {
  const name = (companyQueries[partner.key] ?? '').trim()
  if (!name || !props.createCompany) return
  const company = await props.createCompany(name)
  if (company) selectCompany(partner, company)
}

function clearCompany(partner: EventSettlementPartner) {
  if (partner.label === partner.company_name) partner.label = ''
  partner.company_id = null
  partner.company_name = null
}

function splitEvenly() {
  const shares = evenShares(partners.value.length)
  partners.value.forEach((partner, index) => { partner.profit_share_pct = shares[index]! })
}

let newPartnerCounter = 0
async function addPartner() {
  newPartnerCounter += 1
  const key = `new-${Date.now()}-${newPartnerCounter}`
  // New partners go before us, so our row stays last like on the partners' documents.
  const selfIndex = partners.value.findIndex(p => p.is_self)
  const partner: EventSettlementPartner = {
    id: null,
    key,
    is_self: false,
    company_id: null,
    company_name: null,
    label: '',
    profit_share_pct: 0,
    holds_card: 0,
    holds_cash: 0,
    retained_stock: 0,
    cost_lines: [],
  }
  if (selfIndex === -1) partners.value.push(partner)
  else partners.value.splice(selfIndex, 0, partner)
  await nextTick()
  formRef.value?.querySelector<HTMLInputElement>(`[data-row="${key}"] input`)?.focus()
}

function removePartner(index: number) {
  const partner = partners.value[index]
  // Money and costs are entered in other sections, so nobody sees here that they go with the partner.
  const hasFigures = partner && (partner.cost_lines.length > 0 || toCents(partner.holds_card) !== 0 || toCents(partner.holds_cash) !== 0)
  if (hasFigures && !window.confirm(t('eventSettlement.partners.removeConfirm', { partner: partner.label }))) return
  const [removed] = partners.value.splice(index, 1)
  if (!removed) return
  const settlement = props.state.settlement
  settlement.transfers = settlement.transfers.filter(transfer => transfer.from_key !== removed.key && transfer.to_key !== removed.key)
  if (settlement.issued_by_key === removed.key) settlement.issued_by_key = null
}
</script>
