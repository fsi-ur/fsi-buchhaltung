<template>
  <input
    type="text"
    inputmode="decimal"
    class="input text-right tabular-nums"
    :value="displayValue"
    :disabled="disabled"
    :placeholder="placeholder"
    @focus="onFocus"
    @blur="onBlur"
    @input="onInput"
  >
</template>

<script setup lang="ts" generic="T extends number | null">
import { focusAndSelectInput, sanitizeCurrencyInput } from '~/composables/useCurrencyInput'

/**
 * Amount field as on receipts: formatted ("12,50 €") while not focused, the plain number while
 * typing (selected on focus, comma or dot), rounded to cents on blur. `nullable` turns an empty
 * field into `null` instead of 0.
 */
const props = withDefaults(defineProps<{
  /** `number | null` together with `nullable`, otherwise `number`. */
  modelValue: T
  allowNegative?: boolean
  nullable?: boolean
  disabled?: boolean
  placeholder?: string
}>(), {
  allowNegative: false,
  nullable: false,
  disabled: false,
  placeholder: undefined,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: T): void
}>()

const { formatCurrency } = useLocaleFormatters()

const focused = ref(false)
// While typing, the field shows exactly what was typed ("12," stays "12,"), not the parsed number.
const text = ref('')

const hasValue = computed(() => props.modelValue !== null && props.modelValue !== undefined && !Number.isNaN(Number(props.modelValue)))

const displayValue = computed(() => {
  if (focused.value) return text.value
  return hasValue.value ? formatCurrency(Number(props.modelValue)) : ''
})

function onFocus(event: FocusEvent) {
  text.value = hasValue.value ? String(props.modelValue) : ''
  focused.value = true
  focusAndSelectInput(event)
}

function onInput(event: Event) {
  const input = event.target as HTMLInputElement
  const value = sanitizeCurrencyInput(input.value, { allowNegative: props.allowNegative })
  input.value = value
  text.value = value
  const parsed = parseFloat(value)
  emit('update:modelValue', (Number.isNaN(parsed) ? (props.nullable ? null : 0) : parsed) as T)
}

function onBlur() {
  focused.value = false
  if (hasValue.value) emit('update:modelValue', Number(Number(props.modelValue).toFixed(2)) as T)
}
</script>
