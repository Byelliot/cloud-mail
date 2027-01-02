<template>
  <span class="tracking-badges" :aria-label="t('emailTracking')">
    <span
        class="tracking-badge open"
        :class="{active: openCount > 0}"
        :title="t('emailTrackingOpenCount', {count: openCount})"
    >
      <Icon icon="mdi:email-open-outline" width="13" height="13"/>
      <span>{{ t('emailTrackingBadgeOpen', {count: openCount}) }}</span>
    </span>
    <span
        class="tracking-badge click"
        :class="{active: clickCount > 0}"
        :title="t('emailTrackingClickCount', {count: clickCount})"
    >
      <Icon icon="mdi:cursor-default-click-outline" width="13" height="13"/>
      <span>{{ t('emailTrackingBadgeClick', {count: clickCount}) }}</span>
    </span>
  </span>
</template>

<script setup>
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'

defineOptions({
  name: 'email-tracking-badges'
})

defineProps({
  openCount: {
    type: Number,
    default: 0
  },
  clickCount: {
    type: Number,
    default: 0
  }
})

const { t } = useI18n()
</script>

<style scoped lang="scss">
.tracking-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: normal;
  line-height: 1;
  white-space: nowrap;
}

.tracking-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1;

  &.open.active {
    color: var(--el-color-success);
    border-color: var(--el-color-success-light-7);
    background: var(--el-color-success-light-9);
  }

  &.click.active {
    color: var(--el-color-primary);
    border-color: var(--el-color-primary-light-7);
    background: var(--el-color-primary-light-9);
  }
}
</style>
