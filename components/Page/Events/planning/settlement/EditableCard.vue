<template>
  <CommonCard :title="step ? `${step}. ${title}` : title" :description="description" :icon="icon" class="scroll-mt-4">
    <template #actions>
      <slot name="actions" />
      <button
        v-if="!editing && canStartEdit"
        type="button"
        class="btn-outline inline-flex items-center gap-1.5"
        :aria-label="`${editLabel || t('actions.edit')}: ${title}`"
        :disabled="saving"
        @click="$emit('edit')"
      >
        <Icon name="material-symbols:edit-outline-rounded" class="text-lg" aria-hidden="true" />
        {{ editLabel || t('actions.edit') }}
      </button>
    </template>

    <!-- The scroll margin keeps a focused field clear of the save bar. -->
    <div class="space-y-3 sm:space-y-4" :class="editing ? '[&_:is(input,textarea,button)]:scroll-mb-24' : ''"><slot /></div>

    <!-- Stays in view while a long form is scrolled, with the figure the form changes. -->
    <div
      v-if="editing"
      class="sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-3 border-t border-base-200 bg-white px-4 py-3 sm:-mx-6 sm:-mb-6 sm:rounded-b-xl sm:px-6"
    >
      <div class="min-w-0 text-sm text-base-600"><slot name="live" /></div>
      <div class="ml-auto flex gap-2">
        <button type="button" class="btn-secondary" :disabled="saving" @click="$emit('cancel')">{{ t('actions.cancel') }}</button>
        <button type="button" class="btn-primary inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50" :disabled="saving" @click="$emit('save')">
          <Icon v-if="saving" name="material-symbols:progress-activity" class="animate-spin" aria-hidden="true" />
          {{ saving ? t('actions.saving') : t('actions.save') }}
        </button>
      </div>
    </div>
  </CommonCard>
</template>

<script setup lang="ts">
/** A settlement card: a read view with an edit button; editing shows the form and its own save bar. */
defineProps<{
  title: string
  icon: string
  /** Number of the section, as listed in the summary. */
  step?: number
  description?: string
  editLabel?: string
  editing: boolean
  canStartEdit: boolean
  saving: boolean
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'cancel'): void
  (e: 'save'): void
}>()

const { t } = useI18n()
</script>
