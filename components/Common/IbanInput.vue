<template>
  <div>
    <input
      type="text"
      class="input"
      autocomplete="off"
      autocapitalize="characters"
      spellcheck="false"
      :value="focused ? text : formatIban(modelValue)"
      :disabled="disabled"
      :aria-invalid="showError || undefined"
      @focus="onFocus"
      @blur="onBlur"
      @input="onInput"
    >
    <p v-if="showError" class="mt-1 text-xs text-danger-600">{{ t('common.invalidIban') }}</p>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '~/composables/useI18n'
import { formatIban, isAcceptableIban, normalizeIban } from '~/shared/iban'

/**
 * IBAN field: grouped in fours while not focused, normalized on blur, with a hint below when the
 * IBAN is invalid. The caller still has to block saving (`isAcceptableIban`).
 */
const props = defineProps<{
  modelValue: string | null | undefined
  /** IBAN already saved on the record; accepted unchanged even if invalid. */
  storedIban?: string | null
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string | null): void
}>()

const { t } = useI18n()

const focused = ref(false)
// While typing, the field shows exactly what was typed.
const text = ref('')

const showError = computed(() => !focused.value && !props.disabled && !isAcceptableIban(props.modelValue, props.storedIban))

function onFocus() {
  text.value = formatIban(props.modelValue)
  focused.value = true
}

function onInput(event: Event) {
  text.value = (event.target as HTMLInputElement).value
  emit('update:modelValue', text.value)
}

function onBlur() {
  focused.value = false
  const normalized = normalizeIban(props.modelValue)
  if (normalized !== (props.modelValue ?? null)) emit('update:modelValue', normalized)
}
</script>
