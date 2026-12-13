<template>
  <SettlementEditableCard
    :title="t('eventSettlement.general.title')"
    icon="material-symbols:description-outline-rounded"
    :editing="editing"
    :can-start-edit="state.canStartEdit"
    :saving="state.saving"
    @edit="$emit('edit')"
    @cancel="$emit('cancel')"
    @save="$emit('save')"
  >
    <dl v-if="!editing" class="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      <div>
        <dt class="text-xs text-base-500">{{ t('eventSettlement.general.date') }}</dt>
        <dd class="mt-0.5 text-base-800">{{ formatDate(settlement.settlement_date) }}</dd>
      </div>
      <div>
        <dt class="text-xs text-base-500">{{ t('eventSettlement.general.issuedBy') }}</dt>
        <dd class="mt-0.5 text-base-800">{{ issuerLabel }}</dd>
      </div>
      <div v-if="settlement.finalized_at">
        <dt class="text-xs text-base-500">{{ t('eventSettlement.general.finalized') }}</dt>
        <dd class="mt-0.5 text-base-800">{{ formatDateTime(settlement.finalized_at) }}<template v-if="settlement.finalized_by_name"> · {{ settlement.finalized_by_name }}</template></dd>
      </div>
      <div v-if="settlement.attachments.fileIds.length" class="sm:col-span-2">
        <dt class="text-xs text-base-500">{{ t('eventSettlement.general.original') }}</dt>
        <dd class="mt-1">
          <CommonAttachmentPicker
            :model-value="settlement.attachments"
            scope="event_settlement"
            :known-files="settlement.attachment_items ?? []"
            :allow-documents="false"
            read-only
          />
        </dd>
      </div>
      <div v-if="settlement.notes" class="sm:col-span-2">
        <dt class="text-xs text-base-500">{{ t('eventSettlement.general.notes') }}</dt>
        <dd class="mt-0.5 whitespace-pre-line text-base-800">{{ settlement.notes }}</dd>
      </div>
    </dl>

    <div v-else class="space-y-4">
      <div class="grid gap-4 md:grid-cols-2">
        <div class="space-y-1">
          <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.general.date') }}</label>
          <CommonDateInput v-model="settlement.settlement_date" />
        </div>
        <div class="space-y-1">
          <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.general.issuedBy') }}</label>
          <MenuDropdown v-model="openDropdown" id="settlement-issuer">
            <template #trigger="{ styling }">
              <button type="button" :class="[styling, 'cursor-pointer']">
                <span class="truncate">{{ issuerLabel }}</span>
                <Icon name="material-symbols:keyboard-arrow-down-rounded" class="shrink-0 text-lg text-base-400" />
              </button>
            </template>
            <template #default="{ styling }">
              <button
                type="button"
                :class="[styling, !settlement.issued_by_key ? 'font-medium text-link-600' : '']"
                @click="settlement.issued_by_key = null; openDropdown = null"
              >
                {{ t('eventSettlement.general.issuedByUs') }}
              </button>
              <button
                v-for="partner in otherPartners"
                :key="partner.key"
                type="button"
                :class="[styling, partner.key === settlement.issued_by_key ? 'font-medium text-link-600' : '']"
                @click="settlement.issued_by_key = partner.key; openDropdown = null"
              >
                {{ partner.label || t('eventSettlement.partners.unnamed') }}
              </button>
            </template>
          </MenuDropdown>
          <p class="text-xs text-base-500">{{ t('eventSettlement.general.issuedByHint') }}</p>
        </div>
      </div>

      <CommonAttachmentPicker
        v-if="settlement.issued_by_key || settlement.attachments.fileIds.length"
        v-model="settlement.attachments"
        scope="event_settlement"
        :entity-id="settlement.id || null"
        :known-files="settlement.attachment_items ?? []"
        :label="t('eventSettlement.general.original')"
        :allow-documents="false"
        :max="3"
        :disabled="state.saving"
      />

      <div class="space-y-1">
        <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.general.notes') }}</label>
        <textarea v-model="settlement.notes" class="input min-h-20" maxlength="5000" />
      </div>
    </div>
  </SettlementEditableCard>
</template>

<script setup lang="ts">
import SettlementEditableCard from './EditableCard.vue'
import type { SettlementCardState } from './types'

const props = defineProps<{
  state: SettlementCardState
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
}>()

const { t } = useI18n()
const { formatDate, formatDateTime } = useLocaleFormatters()

const openDropdown = ref<string | number | null>(null)
const editing = computed(() => props.state.editing)
const settlement = computed(() => props.state.settlement)
const otherPartners = computed(() => settlement.value.partners.filter(p => !p.is_self))

const issuerLabel = computed(() => {
  const issuer = settlement.value.partners.find(p => p.key === settlement.value.issued_by_key)
  return issuer && !issuer.is_self ? issuer.label : t('eventSettlement.general.issuedByUs')
})
</script>
