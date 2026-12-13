<template>
  <CommonModal :model-value="modelValue" :title="t('eventSettlement.settle.title')" width-class="max-w-lg" @update:model-value="$emit('update:modelValue', $event)">
    <div v-if="transfer" class="space-y-4">
      <p class="text-sm text-base-600">
        {{ t('eventSettlement.settle.intro', { from: fromLabel, to: toLabel, amount: formatCurrency(transfer.amount) }) }}
      </p>

      <div class="space-y-1">
        <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.settle.date') }}</label>
        <CommonDateInput v-model="form.settled_on" />
      </div>

      <div class="space-y-1">
        <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.settle.by') }}</label>
        <CommonSearchSelect
          v-model="memberQuery"
          :options="memberOptions"
          :selected-label="selectedMemberName"
          :placeholder="t('eventSettlement.settle.byPlaceholder')"
          :empty-text="t('eventSettlement.settle.noMembers')"
          @select="form.settled_by = ($event as EventMemberOption).id; memberQuery = ''"
          @clear-selection="form.settled_by = null"
        />
      </div>

      <div class="space-y-2">
        <label class="text-sm font-medium text-base-600">{{ bookingQuestion }}</label>
        <CommonSegmentedControl v-model="form.cash_booking" :options="bookingOptions" :aria-label="bookingQuestion" wrap />
        <p class="text-xs text-base-500">{{ t(`eventSettlement.settle.bookingHint.${form.cash_booking}`) }}</p>

        <p v-if="form.cash_booking === 'handover' && suggested.cash_booking === 'register'" class="flex items-start gap-2 rounded-lg border border-warning-200 bg-warning-50 px-3 py-2 text-sm text-warning-800">
          <Icon name="material-symbols:warning-outline-rounded" class="mt-0.5 shrink-0 text-lg" aria-hidden="true" />
          {{ weReceive ? t('eventSettlement.settle.handoverWarningIn') : t('eventSettlement.settle.handoverWarningOut') }}
        </p>

        <div v-if="form.cash_booking === 'register'" class="space-y-1">
          <label class="text-sm font-medium text-base-600">{{ t('eventSettlement.settle.register') }}</label>
          <MenuDropdown v-if="registerNumbers.length" v-model="openDropdown" id="settle-register">
            <template #trigger="{ styling }">
              <button type="button" :class="[styling, 'cursor-pointer']">
                <span :class="form.register_number === null ? 'text-base-400' : ''">
                  {{ form.register_number === null ? t('eventSettlement.settle.registerPlaceholder') : t('eventSettlement.settle.registerLabel', { number: form.register_number }) }}
                </span>
                <Icon name="material-symbols:keyboard-arrow-down-rounded" class="shrink-0 text-lg text-base-400" />
              </button>
            </template>
            <template #default="{ styling }">
              <button
                v-for="number in registerNumbers"
                :key="number"
                type="button"
                :class="[styling, number === form.register_number ? 'font-medium text-link-600' : '']"
                @click="form.register_number = number; openDropdown = null"
              >
                {{ t('eventSettlement.settle.registerLabel', { number }) }}
              </button>
            </template>
          </MenuDropdown>
          <input v-else v-model.number="form.register_number" type="number" min="0" step="1" class="input">
        </div>
      </div>
    </div>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2">
        <button v-if="transfer?.settled_on" type="button" class="btn-secondary mr-auto" :disabled="saving" @click="submit(true)">
          {{ t('eventSettlement.settle.clear') }}
        </button>
        <button type="button" class="btn-secondary" :disabled="saving" @click="$emit('update:modelValue', false)">{{ t('actions.cancel') }}</button>
        <button type="button" class="btn-primary" :disabled="saving || !form.settled_on || (form.cash_booking === 'register' && form.register_number === null)" @click="submit(false)">{{ t('actions.save') }}</button>
      </div>
    </template>
  </CommonModal>
</template>

<script setup lang="ts">
import type { EventMemberOption } from '~/types/event'
import { defaultCashBooking } from '~/utils/eventSettlementEditing'
import type { SettleTransferPayload } from './types'
import type { EventSettlementCashBooking, EventSettlementPartner, EventSettlementTransfer } from '~/types/eventSettlement'

const props = defineProps<{
  modelValue: boolean
  transfer: EventSettlementTransfer | null
  partners: EventSettlementPartner[]
  members: EventMemberOption[]
  registerNumbers: number[]
  /** Registers counted for the event. */
  eventRegisterNumbers: number[]
  saving: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'submit', payload: SettleTransferPayload): void
}>()

const { t } = useI18n()
const { formatCurrency } = useLocaleFormatters()
const { today } = useAppTimeZone()

const openDropdown = ref<string | number | null>(null)
const memberQuery = ref('')
const form = reactive<{ settled_on: string | null, settled_by: number | null, cash_booking: EventSettlementCashBooking, register_number: number | null }>({
  settled_on: null,
  settled_by: null,
  cash_booking: 'handover',
  register_number: null,
})

const weReceive = computed(() => props.partners.some(p => p.is_self && p.key === props.transfer?.to_key))
const suggested = computed(() => defaultCashBooking(weReceive.value, props.registerNumbers, props.eventRegisterNumbers))

watch(() => [props.modelValue, props.transfer] as const, ([open, transfer]) => {
  if (!open || !transfer) return
  form.settled_on = transfer.settled_on ?? today()
  form.settled_by = transfer.settled_by
  // Until the handover is recorded, the stored booking is only a default nobody has chosen.
  const booking = transfer.settled_on && transfer.cash_booking ? transfer : suggested.value
  form.cash_booking = booking.cash_booking ?? 'handover'
  form.register_number = booking.register_number
  memberQuery.value = ''
}, { immediate: true })

function labelOf(key: string | undefined) {
  return props.partners.find(p => p.key === key)?.label ?? ''
}

const fromLabel = computed(() => labelOf(props.transfer?.from_key))
const toLabel = computed(() => labelOf(props.transfer?.to_key))

const bookingQuestion = computed(() => weReceive.value ? t('eventSettlement.settle.bookingIn') : t('eventSettlement.settle.bookingOut'))

const memberOptions = computed(() => props.members.map(member => ({ key: member.id, label: member.full_name, value: member })))
const selectedMemberName = computed(() => props.members.find(member => member.id === form.settled_by)?.full_name ?? '')

const bookingOptions = computed(() => [
  { value: 'handover', label: t('eventSettlement.settle.bookingOptions.handover') },
  { value: 'register', label: t('eventSettlement.settle.bookingOptions.register') },
])

function submit(clear: boolean) {
  const booking = form.cash_booking
  emit('submit', {
    settled_on: clear ? null : form.settled_on,
    settled_by: clear ? null : form.settled_by,
    cash_booking: booking,
    register_number: booking === 'register' ? form.register_number : null,
  })
}
</script>
