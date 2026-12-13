<template>
  <PageFinancesEditorLayout
    :headline1="t('bankStatement.title')"
    :can-view-files="canViewFiles"
    :model-value="file"
    :existing-file="existingFile"
    :can-edit="canEdit"
    @open-menu="$emit('openMenu')"
    @update:model-value="file = $event"
    @remove-existing="onRemoveFile"
  >
    <div v-if="isEditMode && bankStatementId" class="mb-3 flex justify-end">
      <PageAuditHistoryButton table="bank_statements" :record-id="bankStatementId" />
    </div>

    <PageFinancesRecordLockBanner
      v-if="recordLocked && !pageMeta?.forceReadonly && hasPermission('bank_statements.edit')"
      v-model="unlocked"
      :can-unlock="hasPermission('bank_statements.unlock')"
    />

    <BankStatementForm
      v-model="form"
      :has-file="!!file || (!!existingFile && !removeExistingFile)"
      :file="file"
      :remove-existing-file="removeExistingFile"
      :record-unlocked="recordLocked && unlocked"
      :disabled="!canEdit"
      :saving="isSaving"
      :opening-balance="openingBalance"
      :open-items="openItems"
      :can-create-receipt="canCreateReceipt"
      :can-create-invoice="canCreateInvoice"
      :can-edit-receipt="canEditReceipt"
      :can-edit-invoice="canEditInvoice"
      :can-view-receipt="canViewReceipt"
      :can-view-invoice="canViewInvoice"
      @submit="submit"
      @cancel="cancel"
    />

    <!-- Differences of confirmed transfers/reimbursements, as saved (like cash differences of a count) -->
    <BankStatementDiscrepancyPanel
      v-if="isEditMode && bankStatementId"
      class="mt-6"
      :bank-statement-id="bankStatementId"
      :can-edit="!pageMeta?.forceReadonly && hasPermission('bank_statements.edit') && financeAccounts.bankEnabled.value"
      :unlock="recordLocked && unlocked"
    />
  </PageFinancesEditorLayout>
</template>

<script setup lang="ts">
import { useI18n } from '~/composables/useI18n'
import { useToast } from '~/composables/useToast'
import { useReturnTarget } from '~/composables/useReturnTarget'
import { usePage } from '~/composables/usePage'
import { useAuth } from '~/composables/useAuth'
import BankStatementForm from './Form.vue'
import BankStatementDiscrepancyPanel from './DiscrepancyPanel.vue'
import type { BankOpenItem, CreateBankStatementBody, CreateBankStatementPositionBody } from '~/types/bankStatement'
import type { GetBankStatementResponse } from '~/server/api/bank_statements/[id].get'
import type { BalancePreviewResponse } from '~/server/api/bank_statements/balance-preview.get'
import { useFinanceAccounts } from '~/composables/useFinanceAccounts'
const { nowLocal } = useAppTimeZone()

defineEmits<{
  (e: 'openMenu'): void
}>()

const { pageMeta } = usePage()
const { t } = useI18n()
const toast = useToast()
const { hasPermission } = useAuth()
const { goToReturnTarget } = useReturnTarget('BankStatementList')

// Booked records are read-only until an unlock holder deliberately unlocks them (SEC-22).
const recordLocked = ref(false)
const unlocked = ref(false)
const lockedForUser = computed(() => recordLocked.value && !(unlocked.value && hasPermission('bank_statements.unlock')))
// Without an active account bank records can only be viewed (the server refuses changes as well).
const canEdit = computed(() => !pageMeta.value?.forceReadonly && hasPermission('bank_statements.edit') && !lockedForUser.value
  && !(financeAccounts.loaded.value && !financeAccounts.bankEnabled.value))
const canViewFiles = computed(() => hasPermission(['files.view', 'bank_statements.view']) && (canEdit.value || existingFile.value !== null))
const canCreateReceipt = computed(() => hasPermission('receipts.edit'))
const canCreateInvoice = computed(() => hasPermission('invoices.edit'))
const canEditReceipt = computed(() => !pageMeta.value?.forceReadonly && hasPermission('receipts.edit'))
const canViewReceipt = computed(() => hasPermission('receipts.view'))
const canEditInvoice = computed(() => !pageMeta.value?.forceReadonly && hasPermission('invoices.edit'))
const canViewInvoice = computed(() => hasPermission('invoices.view'))

const isEditMode = ref(false)
const bankStatementId = ref<number | null>(null)
const file = ref<File | null>(null)
const existingFile = ref<{ id: number, url: string, name: string, mime_type: string, size: number } | null>(null)
const removeExistingFile = ref(false)
const isSaving = ref(false)
const openingBalance = ref(0)
const openItems = ref<BankOpenItem[]>([])
const financeAccounts = useFinanceAccounts()

const form = ref<CreateBankStatementBody>({
  account_id: 0,
  statement_number: '',
  checked_by: 0,
  statement_date: nowLocal().slice(0, 16),
  positions: [{ position_type: 'receipt', position_date: '', receipt_id: null, invoice_id: null, event_id: null, counter_account_id: null, amount: 0, notes: null }],
})

function mapPosition(p: Partial<CreateBankStatementPositionBody>): CreateBankStatementPositionBody {
  return {
    id: p.id,
    position_type: p.position_type ?? 'receipt',
    position_date: p.position_date || '',
    receipt_id: p.receipt_id ?? null,
    invoice_id: p.invoice_id ?? null,
    event_id: p.event_id ?? null,
    counter_account_id: p.counter_account_id ?? null,
    linked_position_id: p.linked_position_id ?? null,
    reimbursement_id: p.reimbursement_id ?? null,
    settlement_transfer_id: p.settlement_transfer_id ?? null,
    amount: Number(p.amount || 0),
    notes: p.notes ?? null,
    link: p.link ?? null,
  }
}

/**
 * Opening balance and open items depend on the account and date — recomputed by the server
 * whenever either changes, for new and edited statements alike.
 */
let previewSeq = 0
async function refreshBalancePreview() {
  const seq = ++previewSeq
  if (!form.value.account_id || !form.value.statement_date) {
    openingBalance.value = 0
    openItems.value = []
    return
  }
  try {
    const res = await apiFetch<BalancePreviewResponse>('/api/bank_statements/balance-preview', {
      method: 'GET',
      query: {
        accountId: form.value.account_id,
        statementDate: form.value.statement_date,
        ...(bankStatementId.value ? { statementId: bankStatementId.value } : {}),
      },
    })
    if (seq !== previewSeq || !res.ok) return
    openingBalance.value = res.opening_balance
    openItems.value = res.open_items
  } catch {
    // Keep the last preview.
  }
}

let previewTimer: ReturnType<typeof setTimeout> | null = null
watch(() => [form.value.account_id, form.value.statement_date], () => {
  if (previewTimer) clearTimeout(previewTimer)
  previewTimer = setTimeout(refreshBalancePreview, 250)
})

async function preselectAccount() {
  if (form.value.account_id) return
  await financeAccounts.ensureLoaded()
  if (!form.value.account_id) form.value.account_id = financeAccounts.preselectedAccountId.value ?? 0
}

function applyDraft(draft: Partial<CreateBankStatementBody>) {
  form.value = {
    account_id: Number(draft.account_id || 0),
    statement_number: draft.statement_number || '',
    checked_by: Number(draft.checked_by || 0),
    statement_date: draft.statement_date || nowLocal().slice(0, 16),
    positions: Array.isArray(draft.positions) ? draft.positions.map(mapPosition) : [],
  }
}

function mergeNewEntity(type: 'receipt' | 'invoice', entityId: number, positionIndex: number) {
  const position = form.value.positions[positionIndex]
  if (!position) return
  if (type === 'receipt') {
    position.position_type = 'receipt'
    position.receipt_id = entityId
    position.invoice_id = null
    position.event_id = null
  } else {
    position.position_type = 'invoice'
    position.invoice_id = entityId
    position.receipt_id = null
    position.event_id = null
  }
}

onMounted(async () => {
  bankStatementId.value = pageMeta.value?.bankStatementId || null

  if (pageMeta.value?.bankStatementDraft) {
    applyDraft(pageMeta.value.bankStatementDraft as Partial<CreateBankStatementBody>)

    if (pageMeta.value?.bankStatementFile instanceof File) file.value = pageMeta.value.bankStatementFile
    if (pageMeta.value?.bankStatementRemoveExistingFile) removeExistingFile.value = true

    if (bankStatementId.value) {
      isEditMode.value = true
      const res = await apiFetch<GetBankStatementResponse>(String(`/api/bank_statements/${bankStatementId.value}`), { method: 'GET' })
      if (res.ok) {
        recordLocked.value = Boolean(res.locked)
        unlocked.value = pageMeta.value?.recordUnlocked === true
        if (res.file && !removeExistingFile.value) {
          existingFile.value = {
            id: res.file.id,
            url: `/api/files/${res.file.id}`,
            name: res.file.original_name,
            mime_type: res.file.mime_type,
            size: res.file.file_size,
          }
        }
      }
    } else {
      await preselectAccount()
    }
    await refreshBalancePreview()

    const positionIndex = Number(pageMeta.value?.bankStatementPositionIndex ?? -1)
    const newReceiptId = pageMeta.value?.newReceiptId ? Number(pageMeta.value.newReceiptId) : null
    const newInvoiceId = pageMeta.value?.newInvoiceId ? Number(pageMeta.value.newInvoiceId) : null

    if (positionIndex >= 0 && (newReceiptId || newInvoiceId)) {
      const optionsRes = await apiFetch<ApiResponse<'/api/bank_statements/options'>>('/api/bank_statements/options', {
        method: 'GET',
        query: bankStatementId.value ? { currentStatementId: bankStatementId.value } : undefined,
      })

      if (newReceiptId) {
        mergeNewEntity('receipt', newReceiptId, positionIndex)
        if (optionsRes.ok) {
          const r = optionsRes.receipts.find(x => x.id === newReceiptId)
          const pos = form.value.positions[positionIndex]
          if (r && pos) pos.position_date = String(r.receipt_date).slice(0, 10)
        }
      } else if (newInvoiceId) {
        mergeNewEntity('invoice', newInvoiceId, positionIndex)
        if (optionsRes.ok) {
          const inv = optionsRes.invoices.find(x => x.id === newInvoiceId)
          const pos = form.value.positions[positionIndex]
          if (inv && pos) pos.position_date = String(inv.invoice_date).slice(0, 10)
        }
      }
    }
    return
  }

  if (bankStatementId.value) {
    isEditMode.value = true

    const res = await apiFetch<GetBankStatementResponse>(String(`/api/bank_statements/${bankStatementId.value}`), { method: 'GET' })

    if (!res.ok) {
      isEditMode.value = false
      return
    }

    recordLocked.value = Boolean(res.locked)
    form.value = {
      account_id: res.bankStatement.account_id,
      statement_number: res.bankStatement.statement_number,
      checked_by: res.bankStatement.checked_by,
      statement_date: res.bankStatement.statement_date,
      positions: res.positions.map(mapPosition),
    }

    openingBalance.value = res.bankStatement.opening_balance

    if (res.file) {
      existingFile.value = {
        id: res.file.id,
        url: `/api/files/${res.file.id}`,
        name: res.file.original_name,
        mime_type: res.file.mime_type,
        size: res.file.file_size,
      }
    }
  } else {
    await preselectAccount()
    await refreshBalancePreview()
  }
})

function onRemoveFile() {
  existingFile.value = null
  removeExistingFile.value = true
}

async function submit() {
  if (isSaving.value) return
  if (!canEdit.value) {
    toast.error(t('common.notAuthorized'))
    return
  }

  const body = new FormData()
  if (file.value) body.append('file', file.value)
  body.append('bankStatement', JSON.stringify(form.value))

  try {
    isSaving.value = true

    if (isEditMode.value && bankStatementId.value) {
      body.append('removeExistingFile', String(removeExistingFile.value))
      if (recordLocked.value && unlocked.value) body.append('unlock', 'true')
      const res = await apiFetch<{ ok: boolean, error?: string }>(String(`/api/bank_statements/${bankStatementId.value}`), {
        method: 'PUT',
        body,
      })
      if (!res.ok) throw new Error(res.error || t('bankStatement.saved.failedUpdate'))
    } else {
      const res = await apiFetch<{ ok: boolean, error?: string }>('/api/bank_statements/create', {
        method: 'POST',
        body,
      })
      if (!res.ok) throw new Error(res.error || t('bankStatement.saved.failedCreate'))
    }

    toast.success(isEditMode.value ? t('bankStatement.saved.updated') : t('bankStatement.saved.created'))
    goToReturnTarget()
  } catch (err: any) {
    toast.error(err?.message || t('bankStatement.saved.failedSave'))
  } finally {
    isSaving.value = false
  }
}

function cancel() {
  goToReturnTarget()
}
</script>
