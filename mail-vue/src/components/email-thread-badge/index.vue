<template>
  <span v-if="count > 1" class="thread-badge" :title="t('threadBadgeTitle', {count})">
    <Icon icon="mdi:message-text-outline" width="13" height="13"/>
    <span>{{ t('threadBadge', {count}) }}</span>
  </span>
</template>

<script setup>
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'

defineOptions({
  name: 'email-thread-badge'
})

defineProps({
  count: {
    type: Number,
    default: 0
  }
})

const { t } = useI18n()
</script>

<style scoped lang="scss">
.thread-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
  height: 20px;
  padding: 0 7px;
  border-radius: 10px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
</style>
