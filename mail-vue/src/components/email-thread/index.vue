<template>
  <section v-if="visible" class="email-thread">
    <button type="button" class="thread-head" :aria-expanded="!collapsed" @click="collapsed = !collapsed">
      <span class="head-main">
        <Icon icon="mdi:message-text-multiple-outline" width="18" height="18"/>
        <span class="head-title">{{ t('threadTitle') }}</span>
        <span class="head-count">{{ t('threadMessageCount', {count: total}) }}</span>
      </span>
      <span class="head-hint">{{ t('threadSwitchHint') }}</span>
      <Icon class="chevron" :class="{collapsed}" icon="mdi:chevron-down" width="20" height="20"/>
    </button>

    <div v-if="!collapsed" class="thread-body">
      <div v-if="busy && !messages.length" class="thread-loading">{{ t('threadLoading') }}</div>
      <div v-else class="thread-list" role="list">
        <button
            v-for="item in otherMessages"
            :key="item.emailId"
            type="button"
            role="listitem"
            class="thread-item"
            :class="item.type === 1 ? 'sent' : 'received'"
            @click="choose(item)"
        >
          <span class="thread-dot"></span>
          <span class="thread-card">
            <span class="thread-meta">
              <span class="thread-role">{{ senderLabel(item) }}</span>
              <span v-if="item.autoReply" class="auto-tag">{{ t('threadAutoReply') }}</span>
              <span class="thread-time" :title="formatDetailDate(item.createTime)">{{ fromNow(item.createTime) }}</span>
            </span>
            <span class="thread-subject">{{ item.subject }}</span>
            <span v-if="item.summary" class="thread-snippet">{{ item.summary }}</span>
          </span>
        </button>
      </div>
      <button v-if="hasMore" type="button" class="thread-more" :disabled="busy" @click="loadOlder">
        {{ busy ? t('threadLoading') : t('threadLoadOlder') }}
      </button>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { emailThread } from '@/request/email.js'
import { formatDetailDate, fromNow } from '@/utils/day.js'

const props = defineProps({
  emailId: {
    type: Number,
    required: true
  }
})

const emit = defineEmits(['select'])
const { t } = useI18n()

const messages = ref([])
const total = ref(0)
const hasMore = ref(false)
const nextCursor = ref(null)
const threadId = ref('')
const busy = ref(false)
const collapsed = ref(false)
let requestSeq = 0
let controller = null

const visible = computed(() => total.value > 1 || otherMessages.value.length > 0 || (busy.value && total.value > 0))
const otherMessages = computed(() => messages.value.filter(item => item.emailId !== props.emailId))

function senderLabel(item) {
  if (Number(item.type) === 1) return t('threadMeSent')
  return item.name || item.sendEmail || item.senderEmail || t('threadUnknownSender')
}

function choose(item) {
  if (!item?.emailId || item.emailId === props.emailId) return
  emit('select', item)
}

async function fetchPage({ cursor = null, appendOlder = false, refresh = false } = {}) {
  if (busy.value && !refresh) return false
  if (refresh) {
    requestSeq += 1
    controller?.abort()
  }
  controller = new AbortController()
  const seq = ++requestSeq
  busy.value = true
  try {
    const params = cursor
      ? { beforeTime: cursor.beforeTime, beforeId: cursor.beforeId }
      : {}
    const data = await emailThread(props.emailId, params, controller.signal)
    if (seq !== requestSeq) return false
    const incoming = Array.isArray(data?.messages) ? data.messages : []
    if (appendOlder) {
      const existing = new Set(messages.value.map(item => item.emailId))
      messages.value = [...incoming.filter(item => !existing.has(item.emailId)), ...messages.value]
    } else {
      messages.value = incoming
      threadId.value = data?.threadId || ''
    }
    total.value = Number(data?.total) || 0
    hasMore.value = Boolean(data?.hasMore)
    nextCursor.value = data?.nextCursor || null
    return true
  } catch (error) {
    if (seq === requestSeq && error?.name !== 'AbortError') console.error(error)
    return false
  } finally {
    if (seq === requestSeq) busy.value = false
  }
}

async function loadInitial({ refresh = true, includeCurrent = true } = {}) {
  messages.value = []
  nextCursor.value = null
  const loaded = await fetchPage({ refresh })
  if (!loaded) return
  let attempts = 0
  while (includeCurrent && hasMore.value && nextCursor.value && attempts < 10
      && !messages.value.some(item => item.emailId === props.emailId)) {
    const olderLoaded = await fetchPage({ cursor: nextCursor.value, appendOlder: true })
    if (!olderLoaded) break
    attempts += 1
  }
}

async function loadOlder() {
  if (!nextCursor.value || busy.value) return
  await fetchPage({ cursor: nextCursor.value, appendOlder: true })
}

watch(() => props.emailId, async id => {
  if (!id) {
    messages.value = []
    total.value = 0
    hasMore.value = false
    nextCursor.value = null
    threadId.value = ''
    return
  }
  if (threadId.value && messages.value.some(item => item.emailId === id)) return
  await loadInitial()
}, { immediate: true })

function onMailAdded(event) {
  if (!props.emailId) return
  const detail = event?.detail || {}
  if (detail.emailId === props.emailId || (detail.threadId && detail.threadId === threadId.value)) {
    void loadInitial()
  }
}

onMounted(() => window.addEventListener('cloudmail:mail-added', onMailAdded))
onUnmounted(() => {
  controller?.abort()
  window.removeEventListener('cloudmail:mail-added', onMailAdded)
})
</script>

<style scoped lang="scss">
.email-thread {
  margin-bottom: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-bg-color);
  overflow: hidden;
}

.thread-head {
  width: 100%;
  border: 0;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--el-fill-color);
  }
}

.head-main {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  color: var(--el-color-primary);
}

.head-title {
  font-size: 14px;
  font-weight: 600;
}

.head-count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.head-hint {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.chevron {
  flex: none;
  color: var(--el-text-color-secondary);
  transition: transform .18s ease;

  &.collapsed {
    transform: rotate(-90deg);
  }
}

.thread-body {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.thread-loading {
  padding: 14px 4px 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  text-align: center;
}

.thread-list {
  max-height: 300px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 4px 2px 2px;
}

.thread-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover .thread-card {
    border-color: var(--el-color-primary-light-5);
    background: var(--el-color-primary-light-9);
  }
}

.thread-dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 14px;
  border-radius: 50%;
  background: var(--el-text-color-placeholder);
}

.thread-item.sent .thread-dot {
  background: var(--el-color-primary);
}

.thread-item.received .thread-dot {
  background: var(--el-color-success);
}

.thread-card {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
  transition: border-color .15s ease, background-color .15s ease;
}

.thread-item.sent .thread-card {
  border-left: 3px solid var(--el-color-primary);
}

.thread-item.received .thread-card {
  border-left: 3px solid var(--el-color-success);
}

.thread-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.thread-role {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.thread-item.sent .thread-role {
  color: var(--el-color-primary);
}

.thread-time {
  flex: none;
  margin-left: auto;
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.auto-tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 1.4;
  color: var(--el-color-warning);
  background: var(--el-color-warning-light-9);
}

.thread-subject {
  font-size: 12px;
  color: var(--el-text-color-regular);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.thread-snippet {
  font-size: 12px;
  line-height: 1.45;
  color: var(--el-text-color-secondary);
  word-break: break-word;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.thread-more {
  width: 100%;
  margin-top: 7px;
  padding: 6px 8px;
  border: 1px dashed var(--el-border-color);
  border-radius: 7px;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;

  &:hover:not(:disabled) {
    border-color: var(--el-color-primary);
    background: var(--el-color-primary-light-9);
  }

  &:disabled {
    cursor: default;
    color: var(--el-text-color-secondary);
  }
}

@media (max-width: 767px) {
  .head-hint {
    display: none;
  }

  .chevron {
    margin-left: auto;
  }
}
</style>
