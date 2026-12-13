<template>
  <div class="space-y-6">
    <div v-if="loading" class="flex items-center justify-center p-10 text-base-400">
      <Icon name="material-symbols:progress-activity" class="animate-spin text-2xl" />
    </div>

    <CommonCard v-else-if="loadError" tone="danger" :title="t('eventSettlement.loadError')" :description="loadError" />

    <!-- No settlement yet -->
    <CommonCard
      v-else-if="!view && context"
      :title="t('eventSettlement.empty.title')"
      icon="material-symbols:handshake-outline-rounded"
      :description="t('eventSettlement.empty.description')"
    >
      <div v-if="canEdit" class="flex flex-wrap gap-2">
        <button v-if="canImport" type="button" class="btn-primary inline-flex items-center gap-1.5" :disabled="importing" @click="importRegister">
          <Icon :name="importing ? 'material-symbols:progress-activity' : 'material-symbols:sync-rounded'" class="text-lg" :class="importing ? 'animate-spin' : ''" />
          {{ t('eventSettlement.empty.import') }}
        </button>
        <button type="button" :class="canImport ? 'btn-outline' : 'btn-primary'" class="inline-flex items-center gap-1.5" @click="startNew">
          <Icon name="material-symbols:add-rounded" class="text-lg" />
          {{ t('eventSettlement.empty.create') }}
        </button>
      </div>
      <p v-else class="text-sm text-base-500">{{ t('eventSettlement.empty.readOnly') }}</p>
    </CommonCard>

    <template v-else-if="view && context && calculation">
      <SettlementSummaryCard
        :settlement="view"
        :context="context"
        :calculation="calculation"
        :steps="steps"
        :transfers="displayTransfers"
        :locked="locked"
        :can-edit="canEdit"
        :can-unlock="canUnlock"
        :can-finalize="canFinalize"
        :editing="editing !== null"
        :busy="busy"
        @go-to="goToStep"
        @finalize="finalizeOpen = true"
        @unlock="unlockOpen = true"
      >
        <template #actions>
          <button v-if="view.id" type="button" class="btn-secondary inline-flex items-center gap-1.5" :disabled="downloading" :title="t('eventSettlement.downloadPdf')" @click="downloadPdf">
            <Icon :name="downloading ? 'material-symbols:progress-activity' : 'material-symbols:picture-as-pdf-outline-rounded'" class="h-4 w-4" :class="downloading ? 'animate-spin' : ''" aria-hidden="true" />
            PDF
          </button>
          <PageAuditScopedHistoryButton
            v-if="view.id"
            :tables="HISTORY_TABLES"
            :parent-id="view.id"
            :context="t('eventSettlement.title')"
          />
        </template>
      </SettlementSummaryCard>

      <SettlementPartnersCard
        :id="settlementCardId('partners')"
        :state="cardState('partners')"
        :companies="companies"
        :create-company="hasPermission(['companies.edit']) ? createCompany : null"
        @edit="startEdit('partners')"
        @cancel="closeEdit"
        @save="save()"
      />

      <SettlementRevenueCard
        :id="settlementCardId('revenue')"
        v-model:expanded="expandedLists.revenue"
        :state="cardState('revenue')"
        :can-import="canImport && !locked && !editing"
        :importing="importing"
        @edit="startEdit('revenue')"
        @cancel="closeEdit"
        @save="save()"
        @import="importRegister"
      />

      <SettlementHoldingsCard
        :id="settlementCardId('holdings')"
        :state="cardState('holdings')"
        @edit="startEdit('holdings')"
        @cancel="closeEdit"
        @save="save()"
      />

      <SettlementCostsCard
        :id="settlementCardId('costs')"
        v-model:expanded="expandedLists.costs"
        :state="cardState('costs')"
        :can-open-receipts="hasPermission(['receipts.view'])"
        @edit="startEdit('costs')"
        @cancel="closeEdit"
        @save="save()"
        @open-receipt="openReceipt"
      />

      <SettlementTransfersCard
        :id="settlementCardId('transfers')"
        :state="cardState('transfers')"
        :transfers="displayTransfers"
        :suggestions="liveSuggestions"
        :waiting="transfersWaiting"
        :locked="locked"
        :can-settle="canEdit && !editing"
        :can-open-bank-statements="hasPermission(['bank_statements.view'])"
        @edit="startEdit('transfers')"
        @cancel="closeEdit"
        @save="save()"
        @settle="openSettle"
        @open-bank-statement="openBankStatement"
      />

      <SettlementGeneralCard
        :id="settlementCardId('general')"
        :state="cardState('general')"
        @edit="startEdit('general')"
        @cancel="closeEdit"
        @save="save()"
      />
    </template>

    <CommonModal v-model="finalizeOpen" :title="t('eventSettlement.finalizeConfirm.title')">
      <div class="space-y-3 text-sm text-base-600">
        <p>{{ t('eventSettlement.finalizeConfirm.text') }}</p>
        <div v-if="displayTransfers.length" class="space-y-1">
          <p class="font-medium text-base-800">{{ t('eventSettlement.finalizeConfirm.transfers') }}</p>
          <ul class="divide-y divide-base-100 rounded-lg border border-base-200">
            <li v-for="transfer in displayTransfers" :key="transfer.id ?? undefined" class="flex justify-between gap-3 px-3 py-2">
              <span>{{ partnerLabel(transfer.from_key) }} → {{ partnerLabel(transfer.to_key) }} ({{ t(`eventSettlement.transfers.methods.${paidMethod(transfer)}`) }})</span>
              <span class="shrink-0 tabular-nums">{{ formatCurrency(transfer.amount) }}</span>
            </li>
          </ul>
        </div>
        <p v-if="missingDocuments" class="flex items-start gap-2 text-warning-800">
          <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0 text-lg" aria-hidden="true" />
          {{ t('eventSettlement.finalizeConfirm.missingDocuments', { count: missingDocuments }) }}
        </p>
        <p v-if="bookedDifference > 0" class="flex items-start gap-2 text-warning-800">
          <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0 text-lg" aria-hidden="true" />
          {{ t('eventSettlement.finalizeConfirm.overbooked', { amount: formatCurrency(bookedDifference), section: t('eventSettlement.holdings.title') }) }}
        </p>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn-secondary" :disabled="busy" @click="finalizeOpen = false">{{ t('actions.cancel') }}</button>
          <button type="button" class="btn-primary" :disabled="busy" @click="finalize">{{ t('eventSettlement.finalize') }}</button>
        </div>
      </template>
    </CommonModal>

    <CommonModal v-model="unlockOpen" :title="t('eventSettlement.unlockConfirm.title')">
      <p class="text-sm text-base-600">{{ t('eventSettlement.unlockConfirm.text') }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn-secondary" :disabled="busy" @click="unlockOpen = false">{{ t('actions.cancel') }}</button>
          <button type="button" class="btn-primary" :disabled="busy" @click="unlock">{{ t('eventSettlement.unlock') }}</button>
        </div>
      </template>
    </CommonModal>

    <SettlementSettleTransferModal
      v-model="settleOpen"
      :transfer="settleTransfer"
      :partners="view?.partners ?? []"
      :members="members"
      :register-numbers="context?.register_numbers ?? []"
      :event-register-numbers="context?.event_register_numbers ?? []"
      :saving="busy"
      @submit="settle"
    />
  </div>
</template>

<script setup lang="ts">
import SettlementSummaryCard from './settlement/SummaryCard.vue'
import SettlementGeneralCard from './settlement/GeneralCard.vue'
import SettlementPartnersCard from './settlement/PartnersCard.vue'
import SettlementRevenueCard from './settlement/RevenueCard.vue'
import SettlementHoldingsCard from './settlement/HoldingsCard.vue'
import SettlementCostsCard from './settlement/CostsCard.vue'
import SettlementTransfersCard from './settlement/TransfersCard.vue'
import SettlementSettleTransferModal from './settlement/SettleTransferModal.vue'
import { keepSettlementDraft, settlementExpandedLists, takeSettlementDraft } from './settlement/keptDrafts'
import { isTransferFrozen, isTransferOpen, paidMethod, settlementCardId, type EventSettlementSummary, type SettleTransferPayload, type SettlementCardKey, type SettlementCardState } from './settlement/types'
import type { GetEventSettlementResponse } from '~/server/api/events/[id]/settlement/index.get'
import type { SaveEventSettlementResponse } from '~/server/api/events/[id]/settlement/index.put'
import type { FinalizeEventSettlementResponse } from '~/server/api/events/[id]/settlement/finalize.post'
import type { UnlockEventSettlementResponse } from '~/server/api/events/[id]/settlement/unlock.post'
import type { ImportRegisterResponse } from '~/server/api/events/[id]/settlement/import-register.post'
import type { SettleTransferResponse } from '~/server/api/events/[id]/settlement/transfers/[transferId]/settle.post'
import type { GetEventOptionsResponse } from '~/server/api/events/options.get'
import type { EventMemberOption } from '~/types/event'
import type { EventSettlement, EventSettlementCompany, EventSettlementContext, EventSettlementTransfer, SaveEventSettlementBody } from '~/types/eventSettlement'
import { calculateSettlement, settlementCalcInput, type SettlementCalcTransfer } from '~/utils/eventSettlement'
import { bookedHeldDifference, settlementSteps, withoutBlankRows, type SettlementStep } from '~/utils/eventSettlementEditing'
import { downloadEventSettlementPdf } from '~/utils/eventSettlementPdfDownload'
import { keepInPlace } from '~/utils/pageScroll'

const props = defineProps<{
  eventId: number
  /** Unsaved state of the surrounding workspace, carried along when this tab opens another page. */
  returnMeta?: Record<string, unknown> | null
}>()

const emit = defineEmits<{
  (e: 'status', summary: EventSettlementSummary): void
}>()

/** Settlement tables of this settlement (scoped by its id); cost lines via their partner. */
const HISTORY_TABLES = [
  'event_settlements:id',
  'event_settlement_partners',
  'event_settlement_revenue_lines',
  'event_settlement_transfers',
  'event_settlement_cost_lines>event_settlement_partners:settlement_id',
]

const { t } = useI18n()
const toast = useToast()
const { hasPermission, user } = useAuth()
const { formatCurrency } = useLocaleFormatters()
const { pageMeta, setPage } = usePage()
const { today } = useAppTimeZone()

const loading = ref(true)
const loadError = ref('')
const saved = ref<EventSettlement | null>(null)
const context = ref<EventSettlementContext | null>(null)
const draft = ref<EventSettlement | null>(null)
/** The draft as editing started, to tell whether there is anything to save. */
const draftBaseline = ref('')
const editing = ref<SettlementCardKey | null>(null)
const saving = ref(false)
const busy = ref(false)
const importing = ref(false)
const downloading = ref(false)
const finalizeOpen = ref(false)
const unlockOpen = ref(false)
const settleOpen = ref(false)
const settleTransfer = ref<EventSettlementTransfer | null>(null)
const companies = ref<EventSettlementCompany[]>([])
const members = ref<EventMemberOption[]>([])

const expandedLists = computed(() => settlementExpandedLists(props.eventId))

const canEdit = computed(() => hasPermission(['settlements.edit']))
const canUnlock = computed(() => hasPermission(['settlements.unlock']))
const locked = computed(() => saved.value?.status === 'final')
const canImport = computed(() => canEdit.value && Boolean(context.value?.can_import_register))

/** What the cards show: the edit copy while editing, else the saved settlement. */
const view = computed(() => (editing.value && draft.value) ? draft.value : saved.value)

/** Hand-made transfers, and suggestions that were paid / handed over already (fixed now). */
function isKept(transfer: EventSettlementTransfer) {
  return !transfer.is_suggested || isTransferFrozen(transfer)
}

function toCalcTransfer(transfer: EventSettlementTransfer): SettlementCalcTransfer {
  return { fromKey: transfer.from_key, toKey: transfer.to_key, amount: transfer.amount, method: transfer.method, isSuggested: transfer.is_suggested && !isTransferFrozen(transfer) }
}

function fromCalcTransfer(transfer: SettlementCalcTransfer): EventSettlementTransfer {
  return {
    id: null,
    from_key: transfer.fromKey,
    to_key: transfer.toKey,
    amount: transfer.amount,
    method: transfer.method,
    cash_booking: transfer.method !== 'bank' ? 'handover' : null,
    register_number: null,
    settled_on: null,
    settled_by: null,
    is_suggested: true,
  }
}

/**
 * While editing, the server will drop the stored suggestions and suggest anew on save:
 * the preview does the same, so the result shows what saving will store.
 */
const liveSuggestions = computed<EventSettlementTransfer[]>(() => {
  if (!editing.value || !view.value || !context.value) return []
  const kept = view.value.transfers.filter(isKept).map(transfer => ({ ...transfer, is_suggested: false }))
  const base = calculateSettlement(settlementCalcInput({ ...view.value, transfers: kept }, context.value.own_costs, context.value.booked_by_us))
  return base.suggestedTransfers.map(fromCalcTransfer)
})

const displayTransfers = computed<EventSettlementTransfer[]>(() => {
  if (!view.value) return []
  if (!editing.value) return view.value.transfers
  return [...view.value.transfers.filter(isKept), ...liveSuggestions.value]
})

const calculation = computed(() => {
  if (!view.value || !context.value) return null
  const input = settlementCalcInput(view.value, context.value.own_costs, context.value.booked_by_us)
  input.transfers = displayTransfers.value.map(toCalcTransfer)
  return calculateSettlement(input)
})

const bookedDifference = computed(() => context.value && calculation.value
  ? bookedHeldDifference(
      calculation.value.partners.find(partner => partner.isSelf)?.held ?? 0,
      context.value.booked_by_us.revenue,
      context.value.register_card_fees,
    )
  : 0)

const steps = computed<SettlementStep[]>(() => view.value && context.value && calculation.value
  ? settlementSteps(view.value, calculation.value, {
      transferCount: displayTransfers.value.length,
      hasCostCentre: context.value.event.cost_centres.length > 0,
      bookedDifference: bookedDifference.value,
    })
  : [])

const transfersWaiting = computed(() => !locked.value && steps.value.some(step => step.code === 'transfersWaiting'))

const canFinalize = computed(() => Boolean(calculation.value)
  && !calculation.value!.issues.some(issue => issue.blocking)
  && !steps.value.some(step => step.status === 'open'))

const missingDocuments = computed(() =>
  (view.value?.partners ?? []).reduce((sum, partner) => sum + partner.cost_lines.filter(line => line.document_missing).length, 0))

const dirty = computed(() => Boolean(editing.value && draft.value) && JSON.stringify(draft.value) !== draftBaseline.value)

function partnerLabel(key: string) {
  return view.value?.partners.find(partner => partner.key === key)?.label || t('eventSettlement.partners.unnamed')
}

function cardState(key: SettlementCardKey): SettlementCardState {
  return {
    settlement: view.value!,
    context: context.value!,
    calculation: calculation.value!,
    editing: editing.value === key,
    canStartEdit: canEdit.value && !locked.value,
    saving: saving.value,
  }
}

function emitSummary() {
  const settlement = saved.value
  const selfKey = settlement?.partners.find(partner => partner.is_self)?.key ?? null
  emit('status', {
    status: settlement?.status ?? null,
    openTransfers: settlement?.status === 'final' ? settlement.transfers.filter(transfer => isTransferOpen(transfer, selfKey)).length : 0,
  })
}

async function load() {
  loadError.value = ''
  try {
    const res = await apiFetch<GetEventSettlementResponse>(`/api/events/${props.eventId}/settlement`)
    if (!res.ok) {
      loadError.value = res.error
      return
    }
    saved.value = res.settlement
    context.value = res.context
    emitSummary()
  } catch {
    loadError.value = t('eventSettlement.loadErrorGeneric')
  } finally {
    loading.value = false
  }
}

async function loadCompanies() {
  if (companies.value.length || !hasPermission(['settlements.edit'])) return
  const res = await apiFetch<ApiResponse<'/api/settlements/companies', 'get'>>('/api/settlements/companies')
  if (res.ok) companies.value = res.companies
}

async function createCompany(name: string): Promise<EventSettlementCompany | null> {
  const res = await apiFetch<ApiResponse<'/api/companies/create', 'post'>>('/api/companies/create', { method: 'POST', body: { name } })
  if (!res.ok) {
    toast.error(t('eventSettlement.partners.companyCreateFailed'))
    return null
  }
  const company: EventSettlementCompany = { id: res.id, name }
  companies.value = [...companies.value, company].sort((a, b) => a.name.localeCompare(b.name))
  return company
}

async function loadMembers() {
  if (members.value.length) return
  const res = await apiFetch<GetEventOptionsResponse>('/api/events/options')
  if (res.ok) members.value = res.members
}

function beginEdit(key: SettlementCardKey, settlement: EventSettlement) {
  // JSON instead of structuredClone: the edit copy may hold reactive proxies, which that refuses.
  const serialized = JSON.stringify(settlement)
  draft.value = JSON.parse(serialized)
  draftBaseline.value = serialized
  editing.value = key
  if (key === 'partners') loadCompanies()
}

/** Space above a card that is brought back into view (its `scroll-mt-4`). */
const CARD_TOP = 16

/** Forms are much longer than read views: the card in question stays put while they open and close. */
function changeInPlace(key: SettlementCardKey, change: () => void) {
  return keepInPlace(() => document.getElementById(settlementCardId(key)), change, CARD_TOP)
}

/** Opening a card while another one is being edited saves that one first. */
async function startEdit(key: SettlementCardKey) {
  if (editing.value === key || saving.value) return
  if (editing.value && dirty.value && !(await save(key))) return
  const settlement = saved.value
  if (!settlement || locked.value) return
  await changeInPlace(key, () => beginEdit(key, settlement))
}

function closeEdit() {
  if (editing.value) changeInPlace(editing.value, cancelEdit)
}

/** Jumps to a section of the summary's list; one with something left to do opens for editing. */
async function goToStep(step: SettlementStep) {
  const needsWork = step.status === 'open' || step.code === 'noRevenue' || step.code === 'documentsMissing'
  if (needsWork && canEdit.value && !locked.value) await startEdit(step.key)
  await nextTick()
  scrollToCard(step.key)
}

function scrollToCard(key: SettlementCardKey) {
  document.getElementById(settlementCardId(key))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** A new settlement starts with us and one empty partner row; the partners card opens for editing. */
async function startNew() {
  if (!context.value) return
  beginEdit('partners', {
    id: 0,
    event_id: props.eventId,
    status: 'draft',
    issued_by_key: null,
    settlement_date: today(),
    register_imported_at: null,
    notes: null,
    finalized_at: null,
    finalized_by_name: null,
    finalized_own_costs: null,
    partners: [{
      id: null,
      key: 'new-partner',
      is_self: false,
      company_id: null,
      company_name: null,
      label: '',
      profit_share_pct: 0,
      holds_card: 0,
      holds_cash: 0,
      retained_stock: 0,
      cost_lines: [],
    }, {
      id: null,
      key: 'new-self',
      is_self: true,
      company_id: null,
      company_name: null,
      label: context.value.self_label,
      profit_share_pct: 100,
      holds_card: 0,
      holds_cash: 0,
      retained_stock: 0,
      cost_lines: [],
    }],
    revenue_lines: [],
    transfers: [],
    attachments: { documentIds: [], fileIds: [] },
  })
  await nextTick()
  scrollToCard('partners')
}

function cancelEdit() {
  editing.value = null
  draft.value = null
}

function bodyOf(edited: EventSettlement): SaveEventSettlementBody {
  const settlement = withoutBlankRows(edited)
  return {
    issued_by_key: settlement.issued_by_key,
    settlement_date: settlement.settlement_date,
    notes: settlement.notes,
    partners: settlement.partners,
    revenue_lines: settlement.revenue_lines,
    // Open suggestions are rebuilt by the server; paid ones are kept like hand-made transfers.
    transfers: settlement.transfers.filter(isKept).map(transfer => ({ ...transfer, is_suggested: false })),
    attachments: settlement.attachments,
  }
}

/** Saves the open section; `stayAt` is the card that keeps its place on the screen (default: that one). */
async function save(stayAt = editing.value): Promise<boolean> {
  if (!draft.value || !stayAt || saving.value) return false
  saving.value = true
  try {
    const res = await apiFetch<SaveEventSettlementResponse>(`/api/events/${props.eventId}/settlement`, {
      method: 'PUT',
      body: bodyOf(draft.value),
    })
    if (!res.ok) {
      toast.error(res.error)
      return false
    }
    // Short: the message sits where the next section's save bar is.
    toast.success(t('eventSettlement.saved'), 3000)
    // The form stays until the saved figures are here, so the card changes once instead of twice.
    await load()
    await changeInPlace(stayAt, cancelEdit)
    return !loadError.value
  } catch {
    toast.error(t('eventSettlement.saveError'))
    return false
  } finally {
    saving.value = false
  }
}

async function importRegister() {
  if (importing.value) return
  importing.value = true
  try {
    const res = await apiFetch<ImportRegisterResponse>(`/api/events/${props.eventId}/settlement/import-register`, { method: 'POST' })
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    const { summary } = res
    toast.success(summary.first
      ? t('eventSettlement.importDoneFirst', { added: summary.added })
      : t('eventSettlement.importDone', { added: summary.added, updated: summary.updated, conflicts: summary.conflicts, missing: summary.missing }))
    await load()
  } catch {
    toast.error(t('eventSettlement.importError'))
  } finally {
    importing.value = false
  }
}

async function runAction(url: string, successKey: string) {
  if (busy.value) return
  busy.value = true
  try {
    const res = await apiFetch<FinalizeEventSettlementResponse | UnlockEventSettlementResponse>(url, { method: 'POST' })
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    toast.success(t(successKey))
    finalizeOpen.value = false
    unlockOpen.value = false
    await load()
  } catch {
    toast.error(t('eventSettlement.saveError'))
  } finally {
    busy.value = false
  }
}

function finalize() {
  return runAction(`/api/events/${props.eventId}/settlement/finalize`, 'eventSettlement.finalized')
}

function unlock() {
  return runAction(`/api/events/${props.eventId}/settlement/unlock`, 'eventSettlement.unlocked')
}

function openSettle(transfer: EventSettlementTransfer) {
  settleTransfer.value = transfer
  settleOpen.value = true
  loadMembers()
}

async function settle(payload: SettleTransferPayload) {
  if (!settleTransfer.value?.id || busy.value) return
  busy.value = true
  try {
    const res = await apiFetch<SettleTransferResponse>(
      `/api/events/${props.eventId}/settlement/transfers/${settleTransfer.value.id}/settle`,
      { method: 'POST', body: payload },
    )
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    toast.success(payload.settled_on ? t('eventSettlement.settle.done') : t('eventSettlement.settle.cleared'))
    settleOpen.value = false
    await load()
  } catch {
    toast.error(t('eventSettlement.saveError'))
  } finally {
    busy.value = false
  }
}

async function downloadPdf() {
  if (downloading.value || !context.value) return
  downloading.value = true
  try {
    const res = await downloadEventSettlementPdf(props.eventId, context.value.event.name)
    if (!res.ok) toast.error(res.error || t('eventSettlement.pdfError'))
  } catch {
    toast.error(t('eventSettlement.pdfError'))
  } finally {
    downloading.value = false
  }
}

/** Unsaved input survives leaving the tab (another tab, a receipt, another page) and is back on return. */
function keepDraft(eventId: number) {
  if (!editing.value || !draft.value || !user.value) return
  keepSettlementDraft(user.value.id, eventId, {
    editing: editing.value,
    draft: JSON.parse(JSON.stringify(draft.value)),
    baseline: draftBaseline.value,
    savedState: JSON.stringify(saved.value),
  })
}

function restoreDraft() {
  const kept = user.value ? takeSettlementDraft(user.value.id, props.eventId) : null
  if (!kept || loadError.value) return
  // Someone saved in the meantime: restoring would overwrite their changes on the next save.
  const changed = JSON.stringify(kept.draft) !== kept.baseline
  if (kept.savedState !== JSON.stringify(saved.value)) {
    if (changed) toast.info(t('eventSettlement.draftOutdated'))
    return
  }
  beginEdit(kept.editing, kept.draft)
  draftBaseline.value = kept.baseline
  if (changed) toast.info(t('eventSettlement.draftRestored'), 5000)
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value) event.preventDefault()
}

onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  keepDraft(props.eventId)
})

function returnHere() {
  return buildReturnTarget('EventCreate', {
    ...(pageMeta.value ?? {}),
    ...(props.returnMeta ?? {}),
    eventId: props.eventId,
    tab: 'settlement',
  })
}

function openReceipt(receiptId: number) {
  setPage('ReceiptCreate', { receiptId, returnTarget: returnHere() })
}

function openBankStatement(bankStatementId: number) {
  setPage('BankStatementCreate', { bankStatementId, returnTarget: returnHere() })
}

watch(() => props.eventId, async (eventId, previousId) => {
  if (previousId) keepDraft(previousId)
  loading.value = true
  cancelEdit()
  await load()
  if (eventId === props.eventId) restoreDraft()
}, { immediate: true })
</script>
