<template>
  <section class="email-tracking" :aria-label="t('emailTracking')">
    <div class="tracking-head">
      <div class="tracking-heading">
        <div class="tracking-title">
          <Icon icon="mdi:chart-box-outline" width="18" height="18"/>
          <span>{{ t('emailTracking') }}</span>
          <span class="tracking-private">{{ t('emailTrackingOnlyVisibleToSender') }}</span>
        </div>
        <div v-if="!loading && !loadError && data?.tracked" class="tracking-summary">
          <span class="summary-open">{{ t('emailTrackingOpenCount', {count: data.openCount}) }}</span>
          <span class="summary-click">{{ t('emailTrackingClickCount', {count: data.clickCount}) }}</span>
        </div>
      </div>
      <button
          v-if="!loading && !loadError && data?.tracked"
          type="button"
          class="tracking-toggle"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
      >
        <span>{{ expanded ? t('emailTrackingCollapse') : t('emailTrackingExpand') }}</span>
        <Icon class="toggle-icon" :class="{open: expanded}" icon="mingcute:down-small-fill" width="18" height="18"/>
      </button>
    </div>

    <div v-if="loading" class="tracking-message">{{ t('emailTrackingLoading') }}</div>
    <div v-else-if="loadError" class="tracking-message">
      <span>{{ t('emailTrackingLoadFailed') }}</span>
      <button type="button" class="tracking-retry" @click="load">{{ t('emailTrackingRetry') }}</button>
    </div>
    <div v-else-if="!data?.tracked" class="tracking-message">{{ t('emailTrackingNotTracked') }}</div>
    <div v-else v-show="expanded" class="tracking-body">
      <div class="tracking-stats">
        <div class="tracking-stat">
          <span class="stat-value">{{ data.openCount }}</span>
          <span class="stat-label">{{ t('emailTrackingOpens') }}</span>
        </div>
        <div class="tracking-stat">
          <span class="stat-value">{{ data.clickCount }}</span>
          <span class="stat-label">{{ t('emailTrackingClicks') }}</span>
        </div>
        <div class="tracking-stat">
          <span class="stat-value">{{ data.uniqueVisitors }}</span>
          <span class="stat-label">{{ t('emailTrackingUniqueVisitors') }}</span>
        </div>
      </div>

      <div v-if="!data.openCount && !data.clickCount" class="tracking-empty">
        {{ t('emailTrackingNoEvents') }}
      </div>

      <div class="tracking-grid">
        <div class="tracking-group">
          <div class="group-title">
            <span>{{ t('emailTrackingOpensTitle') }}</span>
            <span class="group-count">{{ data.openCount }}</span>
          </div>
          <div v-if="!data.opens.length" class="group-empty">{{ t('emailTrackingEmptyOpens') }}</div>
          <div v-else class="event-list">
            <div v-for="item in data.opens" :key="item.eventId" class="event-item">
              <span class="event-dot open"></span>
              <div class="event-main">
                <div class="event-line">
                  <span class="event-time">{{ formatTime(item.createTime) }}</span>
                  <span class="event-ip">{{ item.ip || t('emailTrackingUnknownIp') }}</span>
                </div>
                <div class="event-device">{{ formatDevice(item) }}</div>
                <div v-if="item.userAgent" class="event-ua" :title="item.userAgent">{{ item.userAgent }}</div>
              </div>
            </div>
          </div>
        </div>

        <div class="tracking-group">
          <div class="group-title">
            <span>{{ t('emailTrackingClicksTitle') }}</span>
            <span class="group-count">{{ data.clickCount }}</span>
          </div>
          <div v-if="!data.clicks.length" class="group-empty">{{ t('emailTrackingEmptyClicks') }}</div>
          <div v-else class="event-list">
            <div v-for="item in data.clicks" :key="item.eventId" class="event-item">
              <span class="event-dot click"></span>
              <div class="event-main">
                <div class="event-line">
                  <span class="event-time">{{ formatTime(item.createTime) }}</span>
                  <span class="event-ip">{{ item.ip || t('emailTrackingUnknownIp') }}</span>
                </div>
                <div v-if="item.linkText && item.linkText !== item.url" class="event-target">
                  <span class="target-label">{{ t('emailTrackingLinkText') }}</span>
                  <span class="target-text">{{ item.linkText }}</span>
                </div>
                <div v-if="item.url" class="event-target">
                  <span class="target-label">{{ t('emailTrackingTarget') }}</span>
                  <span class="target-url">{{ item.url }}</span>
                </div>
                <div class="event-device">{{ formatDevice(item) }}</div>
                <div v-if="item.userAgent" class="event-ua" :title="item.userAgent">{{ item.userAgent }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="tracking-note">{{ t('emailTrackingAccuracyNote') }}</div>
    </div>
  </section>
</template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { emailTracking } from '@/request/tracking.js'
import { tzDayjs } from '@/utils/day.js'

defineOptions({
  name: 'email-tracking'
})

const props = defineProps({
  emailId: {
    type: Number,
    required: true
  },
  defaultCollapsed: {
    type: Boolean,
    default: false
  }
})

const { t } = useI18n()
const data = ref(null)
const loading = ref(true)
const loadError = ref(false)
const expanded = ref(!props.defaultCollapsed)
let requestVersion = 0
let active = true

function formatTime(value) {
  if (!value) return ''
  try {
    return tzDayjs(value).format('YYYY-MM-DD HH:mm:ss')
  } catch {
    return String(value)
  }
}

function formatDevice(item) {
  const label = [item.browser, item.os, item.device].filter(Boolean).join(' · ')
  return label || t('emailTrackingUnknownDevice')
}

async function load() {
  const version = ++requestVersion
  const emailId = props.emailId
  loading.value = true
  loadError.value = false
  data.value = null
  try {
    const result = await emailTracking(emailId)
    if (!active || version !== requestVersion) return
    data.value = result
    expanded.value = !props.defaultCollapsed
  } catch {
    if (!active || version !== requestVersion) return
    loadError.value = true
  } finally {
    if (active && version === requestVersion) loading.value = false
  }
}

watch(() => props.emailId, load, {immediate: true})

onBeforeUnmount(() => {
  active = false
})
</script>

<style scoped lang="scss">
.email-tracking {
  margin-top: 26px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
  font-size: 13px;
  color: var(--regular-text-color);
  overflow: hidden;
}

.tracking-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 18px;
  padding: 13px 16px;
  background: var(--el-fill-color-lighter);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.tracking-heading {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.tracking-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-weight: 600;
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.tracking-private {
  font-weight: normal;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding-left: 7px;
  border-left: 1px solid var(--el-border-color);
}

.tracking-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
}

.summary-open,
.summary-click {
  padding: 2px 8px;
  border-radius: 10px;
  line-height: 1.5;
}

.summary-open {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}

.summary-click {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.tracking-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font-size: 13px;
  cursor: pointer;
}

.toggle-icon {
  transition: transform .2s;
  &.open {
    transform: rotate(180deg);
  }
}

.tracking-message {
  padding: 16px;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}

.tracking-retry {
  margin-left: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
}

.tracking-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tracking-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.tracking-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
}

.stat-value {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--el-text-color-primary);
}

.stat-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.tracking-empty,
.group-empty {
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}

.tracking-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.tracking-group {
  min-width: 0;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  padding: 10px;
}

.group-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1px 2px 9px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.group-count {
  min-width: 24px;
  padding: 1px 7px;
  border-radius: 10px;
  text-align: center;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
}

.event-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 280px;
  overflow-y: auto;
}

.event-item {
  display: flex;
  gap: 8px;
  padding: 8px 2px;

  & + .event-item {
    border-top: 1px solid var(--el-border-color-extra-light);
  }
}

.event-dot {
  width: 6px;
  height: 6px;
  margin-top: 6px;
  border-radius: 50%;
  flex: none;

  &.open {
    background: var(--el-color-success);
  }

  &.click {
    background: var(--el-color-primary);
  }
}

.event-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.event-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.event-time {
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-regular);
}

.event-ip {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.event-device {
  color: var(--el-text-color-regular);
  line-height: 1.45;
}

.event-target {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  line-height: 1.45;
}

.target-label {
  color: var(--el-text-color-secondary);
  flex: none;
}

.target-url {
  color: var(--el-color-primary);
  word-break: break-all;
}

.target-text {
  color: var(--el-text-color-primary);
  word-break: break-word;
}

.event-ua {
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1.45;
  word-break: break-all;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tracking-note {
  font-size: 12px;
  line-height: 1.55;
  color: var(--el-text-color-secondary);
}

@media (max-width: 767px) {
  .tracking-head,
  .tracking-body {
    padding: 12px;
  }

  .tracking-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .stat-value {
    font-size: 19px;
  }
}
</style>
