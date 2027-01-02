<template>
  <section v-if="visible" class="thread-view">
    <div class="thread-title-row">
      <h1 class="thread-title">{{ threadTitle }}</h1>
      <span class="thread-total">{{ t('threadMessageCount', {count: total}) }}</span>
    </div>

    <div v-if="busy && !messages.length" class="thread-loading">{{ t('threadLoading') }}</div>
    <div v-else class="thread-cards">
      <button v-if="hasMore" type="button" class="thread-load-older" :disabled="busy" @click="loadOlder">
        <Icon icon="mdi:chevron-up" width="18" height="18"/>
        <span>{{ busy ? t('threadLoading') : t('threadLoadOlder') }}</span>
      </button>

      <article
          v-for="item in messages"
          :key="item.emailId"
          class="thread-card"
          :class="[Number(item.type) === 1 ? 'sent' : 'received', { expanded: isExpanded(item) }]"
      >
        <div
            class="card-head"
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded(item)"
            @click="toggleCard(item)"
            @keydown.enter.self.prevent="toggleCard(item)"
            @keydown.space.self.prevent="toggleCard(item)"
        >
          <span class="avatar">{{ avatarText(item) }}</span>
          <span class="head-main">
            <span class="head-line">
              <span class="sender-name">{{ senderLabel(item) }}</span>
              <span v-if="item.autoReply" class="auto-tag">{{ t('threadAutoReply') }}</span>
              <EmailTrackingBadges
                  v-if="Number(item.type) === 1 && item.tracked"
                  class="head-tracking"
                  :open-count="Number(item.openCount) || 0"
                  :click-count="Number(item.clickCount) || 0"
              />
              <span class="head-time" :title="formatDetailDate(item.createTime)">{{ fromNow(item.createTime) }}</span>
            </span>
            <span v-if="!isExpanded(item)" class="head-snippet">{{ item.summary || '' }}</span>
          </span>
          <button
              type="button"
              class="message-delete"
              :title="t('delete')"
              :aria-label="t('delete')"
              @keydown.stop
              @click.stop="requestDelete(item)"
          >
            <Icon icon="uiw:delete" width="16" height="16"/>
          </button>
          <Icon class="expand-icon" :class="{open: isExpanded(item)}" icon="mdi:chevron-down" width="20" height="20"/>
        </div>

        <div v-if="isExpanded(item)" class="card-body">
          <div v-if="loadErrors[item.emailId]" class="body-state error">
            <span>{{ t('threadLoadDetailFailed') }}</span>
            <button type="button" class="retry-button" @click.stop="retryDetail(item.emailId)">{{ t('threadRetry') }}</button>
          </div>
          <div v-else-if="loadingIds[item.emailId] || !details[item.emailId]" class="body-state">
            {{ t('threadLoading') }}
          </div>
          <template v-else>
            <div class="card-addresses">
              <span><span class="address-label">{{ t('recipient') }}</span>{{ recipientLabel(details[item.emailId]) }}</span>
              <span v-if="ccLabel(details[item.emailId])"><span class="address-label">{{ t('cc') }}</span>{{ ccLabel(details[item.emailId]) }}</span>
            </div>
            <el-alert v-if="details[item.emailId].status === 3" :closable="false" :title="statusMessage(details[item.emailId].message)" class="message-alert" type="error" show-icon />
            <el-alert v-if="details[item.emailId].status === 4" :closable="false" :title="t('complained')" class="message-alert" type="warning" show-icon />
            <el-alert v-if="details[item.emailId].status === 5" :closable="false" :title="t('delayed')" class="message-alert" type="warning" show-icon />

            <ShadowHtml
                v-if="details[item.emailId].content"
                class="thread-html"
                :html="formatImage(details[item.emailId].content)"
                auto-height
            />
            <pre v-else class="thread-text">{{ details[item.emailId].text }}</pre>

            <div v-if="details[item.emailId].attList?.length" class="thread-att">
              <div class="att-title">
                <span>{{ t('attachments') }}</span>
                <span>{{ t('attCount', {total: details[item.emailId].attList.length}) }}</span>
              </div>
              <div class="att-box">
                <div v-for="att in details[item.emailId].attList" :key="att.attId" class="att-item">
                  <div class="att-icon" @click="showImage(att)">
                    <Icon v-bind="getIconByName(attachmentName(att))"/>
                  </div>
                  <div class="att-name" @click="showImage(att)">{{ attachmentName(att) }}</div>
                  <div class="att-size">{{ formatBytes(att.size) }}</div>
                  <div class="opt-icon att-icon">
                    <Icon v-if="isImage(att.filename)" icon="hugeicons:view" width="22" height="22" @click="showImage(att)"/>
                    <a :href="cvtR2Url(att.key)" download @click.stop>
                      <Icon icon="system-uicons:push-down" width="22" height="22"/>
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <EmailTracking
                v-if="Number(item.type) === 1 && item.tracked"
                :key="item.emailId + '-tracking'"
                :email-id="item.emailId"
                default-collapsed
            />
          </template>
        </div>
      </article>
    </div>

    <el-image-viewer
        v-if="showPreview"
        :url-list="srcList"
        show-progress
        @close="showPreview = false"
    />
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { emailThread } from '@/request/email.js'
import { formatDetailDate, fromNow } from '@/utils/day.js'
import { useEmailStore } from '@/store/email.js'
import { useSettingStore } from '@/store/setting.js'
import { recipients } from '@/utils/mail-recipients.js'
import { getExtName, formatBytes } from '@/utils/file-utils.js'
import { cvtR2Url, toOssDomain } from '@/utils/convert.js'
import { getIconByName } from '@/utils/icon-utils.js'
import { EmailUnreadEnum } from '@/enums/email-enum.js'
import ShadowHtml from '@/components/shadow-html/index.vue'
import EmailTracking from '@/components/email-tracking/index.vue'
import EmailTrackingBadges from '@/components/email-tracking-badges/index.vue'

const props = defineProps({
  emailId: {
    type: Number,
    required: true
  },
  focusEmailId: {
    type: Number,
    default: null
  },
  initialTotal: {
    type: Number,
    default: 0
  }
})

const emit = defineEmits(['active-change', 'thread-loaded', 'delete-message'])
const { t } = useI18n()
const emailStore = useEmailStore()
const settingStore = useSettingStore()

const messages = ref([])
const total = ref(Number(props.initialTotal) || 0)
const hasMore = ref(false)
const nextCursor = ref(null)
const threadId = ref('')
const activeId = ref(null)
const busy = ref(false)
const expandedIds = reactive(new Set())
const details = reactive({})
const loadingIds = reactive({})
const loadErrors = reactive({})
const detailPromises = new Map()
const showPreview = ref(false)
const srcList = reactive([])
let requestSeq = 0
let controller = null

const visible = computed(() => total.value > 1)

function stripSubjectPrefixes(value) {
  let text = String(value || '').trim()
  const patterns = [
    /^\s*(?:re|fwd?|fw|aw|sv|antw|res)\s*(?:\[\d+\])?\s*[:：]\s*/i,
    /^\s*(?:回复|回覆|答复|转发|轉發)\s*(?:\[\d+\])?\s*[:：]\s*/,
    /^\s*自动回复\s*[:：]\s*/
  ]
  let changed = true
  while (changed) {
    changed = false
    for (const pattern of patterns) {
      const next = text.replace(pattern, '').trim()
      if (next !== text) {
        text = next
        changed = true
      }
    }
  }
  return text
}

const threadTitle = computed(() => {
  const first = messages.value[0]
  if (!first) return ''
  return stripSubjectPrefixes(first.subject) || first.subject || ''
})

function senderLabel(item) {
  if (Number(item.type) === 1) return t('threadMeSent')
  return item.name || item.sendEmail || item.senderEmail || t('threadUnknownSender')
}

function avatarText(item) {
  const label = Number(item.type) === 1 ? t('threadMe') : (item.name || item.sendEmail || '?')
  return Array.from(String(label).trim())[0]?.toUpperCase() || '?'
}

function isExpanded(item) {
  return expandedIds.has(item.emailId)
}

function recipientLabel(detail) {
  if (!detail) return ''
  return [...new Set(recipients(detail).map(item => item.name?.trim() || item.address))]
    .filter(Boolean)
    .join(', ')
}

function ccLabel(detail) {
  if (!detail) return ''
  return [...new Set(recipients({recipient: detail.cc, toEmail: ''})
    .map(item => item.name?.trim() || item.address))]
    .filter(Boolean)
    .join(', ')
}

function formatImage(content) {
  content = content || ''
  const domain = settingStore.settings.r2Domain
  return content.replace(/{{domain}}/g, toOssDomain(domain) + '/')
}

function statusMessage(message) {
  if (!message) return ''
  try {
    return JSON.parse(message).message
  } catch {
    return String(message)
  }
}

function isImage(filename) {
  return ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'jfif'].includes(getExtName(filename))
}

function attachmentName(att) {
  return String(att?.filename ?? '').trim() || t('threadUnnamedAttachment')
}

function showImage(att) {
  if (!isImage(att.filename)) return
  srcList.length = 0
  srcList.push(cvtR2Url(att.key))
  showPreview.value = true
}

async function ensureDetail(emailId, force = false) {
  if (!force && details[emailId]) return details[emailId]
  if (detailPromises.has(emailId)) return detailPromises.get(emailId)
  loadingIds[emailId] = true
  loadErrors[emailId] = false
  const promise = emailStore.loadDetail(emailId, false)
    .then(detail => {
      if (!detail) throw new Error('missing detail')
      details[emailId] = detail
      return detail
    })
    .catch(error => {
      loadErrors[emailId] = true
      throw error
    })
    .finally(() => {
      delete loadingIds[emailId]
      detailPromises.delete(emailId)
    })
  detailPromises.set(emailId, promise)
  return promise
}

async function retryDetail(emailId) {
  delete details[emailId]
  try {
    await ensureDetail(emailId, true)
  } catch {
    // The error state is rendered inside the expanded message.
  }
}

async function activate(item) {
  if (!item) return
  activeId.value = item.emailId
  try {
    const detail = await ensureDetail(item.emailId)
    if (activeId.value !== item.emailId) return
    emit('active-change', {
      summary: { ...item, threadCount: total.value },
      detail
    })
  } catch {
    // Keep the current toolbar target if the message body cannot be loaded.
  }
}

function toggleCard(item) {
  const id = item.emailId
  if (expandedIds.has(id)) {
    expandedIds.delete(id)
    return
  }
  expandedIds.add(id)
  void activate(item)
}

function emitThreadLoaded() {
  emit('thread-loaded', {
    total: total.value,
    threadId: threadId.value,
    unreadIds: messages.value
      .filter(item => Number(item.unread) === EmailUnreadEnum.UNREAD)
      .map(item => item.emailId)
  })
}

async function requestThread(cursor, signal, anchorEmailId = props.emailId) {
  const params = cursor
    ? { beforeTime: cursor.beforeTime, beforeId: cursor.beforeId }
    : {}
  return emailThread(anchorEmailId, params, signal)
}

async function loadThread({
  refresh = false,
  fromMail = false,
  activateSingle = false,
  anchorEmailId = null,
  preferredActiveId = null
} = {}) {
  if (busy.value && !refresh) return
  if (refresh) {
    requestSeq += 1
    controller?.abort()
  }
  controller = new AbortController()
  const seq = ++requestSeq
  const signal = controller.signal
  busy.value = true
  try {
    const sourceId = anchorEmailId || props.emailId
    const data = await requestThread(null, signal, sourceId)
    if (seq !== requestSeq) return
    let list = Array.isArray(data?.messages) ? [...data.messages] : []
    let more = Boolean(data?.hasMore)
    let cursor = data?.nextCursor || null
    const focusId = fromMail ? null : (Number(props.focusEmailId) || null)
    let attempts = 0
    while (focusId && more && cursor && !list.some(item => item.emailId === focusId) && attempts < 10) {
      const older = await requestThread(cursor, signal, sourceId)
      if (seq !== requestSeq) return
      const existing = new Set(list.map(item => item.emailId))
      list = [...(older.messages || []).filter(item => !existing.has(item.emailId)), ...list]
      more = Boolean(older.hasMore)
      cursor = older.nextCursor || null
      attempts += 1
    }
    messages.value = list
    total.value = Number(data?.total) || list.length
    hasMore.value = more
    nextCursor.value = cursor
    threadId.value = data?.threadId || ''
    const active = (preferredActiveId && list.some(item => item.emailId === preferredActiveId))
      ? preferredActiveId
      : (focusId && list.some(item => item.emailId === focusId))
        ? focusId
        : list[list.length - 1]?.emailId || null
    expandedIds.clear()
    if (active) expandedIds.add(active)
    activeId.value = active
    emitThreadLoaded()
    if ((total.value > 1 || activateSingle) && active) {
      await activate(list.find(item => item.emailId === active))
    }
  } catch (error) {
    if (seq === requestSeq && error?.name !== 'AbortError') console.error(error)
  } finally {
    if (seq === requestSeq) busy.value = false
  }
}

function requestDelete(item) {
  emit('delete-message', item)
}

async function refresh(excludedId = null) {
  const excluded = Number(excludedId)
  const preferredActiveId = activeId.value && activeId.value !== excluded
    && messages.value.some(item => item.emailId === activeId.value)
    ? activeId.value
    : null
  if (excluded && excluded === Number(props.emailId)) {
    const fallback = messages.value.filter(item => item.emailId !== excluded).at(-1)?.emailId || null
    if (!fallback) {
      messages.value = []
      total.value = 0
      hasMore.value = false
      nextCursor.value = null
      activeId.value = null
      expandedIds.clear()
      emitThreadLoaded()
      return 0
    }
    await loadThread({ refresh: true, activateSingle: true, anchorEmailId: fallback, preferredActiveId })
    return total.value
  }
  await loadThread({ refresh: true, activateSingle: true, preferredActiveId })
  return total.value
}

async function loadOlder() {
  if (!nextCursor.value || busy.value) return
  controller = new AbortController()
  const seq = ++requestSeq
  busy.value = true
  try {
    const data = await requestThread(nextCursor.value, controller.signal)
    if (seq !== requestSeq) return
    const existing = new Set(messages.value.map(item => item.emailId))
    const older = (data?.messages || []).filter(item => !existing.has(item.emailId))
    messages.value = [...older, ...messages.value]
    total.value = Number(data?.total) || total.value
    hasMore.value = Boolean(data?.hasMore)
    nextCursor.value = data?.nextCursor || null
    emitThreadLoaded()
  } catch (error) {
    if (seq === requestSeq && error?.name !== 'AbortError') console.error(error)
  } finally {
    if (seq === requestSeq) busy.value = false
  }
}

watch(() => props.emailId, id => {
  if (!id) return
  if (messages.value.some(item => item.emailId === id)) return
  void loadThread({ refresh: true })
}, { immediate: true })

watch(() => props.focusEmailId, id => {
  if (!id || id === props.emailId) return
  const item = messages.value.find(message => message.emailId === id)
  if (item) {
    expandedIds.add(id)
    void activate(item)
  } else if (threadId.value) {
    void loadThread({ refresh: true })
  }
})

function onMailAdded(event) {
  if (!props.emailId) return
  const detail = event?.detail || {}
  if (detail.emailId === props.emailId || (detail.threadId && detail.threadId === threadId.value)) {
    void loadThread({ refresh: true, fromMail: true })
  }
}

onMounted(() => window.addEventListener('cloudmail:mail-added', onMailAdded))
onUnmounted(() => {
  controller?.abort()
  window.removeEventListener('cloudmail:mail-added', onMailAdded)
})

defineExpose({ refresh })
</script>

<style scoped lang="scss">
.thread-view {
  padding-bottom: 30px;
}

.thread-title-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 14px;
}

.thread-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--el-text-color-primary);
  word-break: break-word;
}

.thread-total {
  flex: none;
  margin-top: 4px;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
}

.thread-loading {
  padding: 24px 0;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.thread-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.thread-load-older {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  align-self: center;
  padding: 5px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 16px;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;

  &:hover:not(:disabled) {
    border-color: var(--el-color-primary-light-5);
    background: var(--el-color-primary-light-9);
  }

  &:disabled {
    color: var(--el-text-color-secondary);
    cursor: default;
  }
}

.thread-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-bg-color);
  overflow: hidden;
  transition: border-color .15s ease, box-shadow .15s ease;

  &.received {
    border-left: 3px solid var(--el-color-success);
  }

  &.sent {
    border-left: 3px solid var(--el-color-primary);
  }

  &.expanded {
    box-shadow: 0 2px 10px rgba(0, 0, 0, .04);
  }
}

.card-head {
  width: 100%;
  margin: 0;
  padding: 10px 12px;
  border: 0;
  background: var(--el-fill-color-lighter);
  color: inherit;
  font: inherit;
  text-align: left;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;

  .thread-card.expanded & {
    background: var(--el-fill-color-light);
  }

  &:hover {
    background: var(--el-fill-color-light);
  }
}

.avatar {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}

.thread-card.sent .avatar {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.head-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.head-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 20px;
}

.sender-name {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);

  .thread-card.sent & {
    color: var(--el-color-primary);
  }
}

.head-tracking {
  flex: none;
}

.head-time {
  flex: none;
  margin-left: auto;
  padding-left: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  font-weight: normal;
  white-space: nowrap;
}

.auto-tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
  font-size: 10px;
  line-height: 1.4;
}

.head-snippet {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.message-delete {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;

  &:hover {
    color: var(--el-color-danger);
    background: var(--el-color-danger-light-9);
  }
}

.expand-icon {
  flex: none;
  margin-top: 6px;
  color: var(--el-text-color-secondary);
  transition: transform .18s ease;

  &.open {
    transform: rotate(180deg);
  }
}

.card-body {
  padding: 10px 16px 16px 54px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
}

.body-state {
  padding: 14px 0 4px;
  color: var(--el-text-color-secondary);
  font-size: 13px;

  &.error {
    color: var(--el-color-danger);
  }
}

.retry-button {
  margin-left: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  cursor: pointer;
}

.card-addresses {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 10px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.address-label {
  margin-right: 6px;
  color: var(--el-text-color-regular);
  font-weight: 600;
}

.message-alert {
  max-width: 480px;
  margin-bottom: 10px;
}

.thread-html {
  margin-top: 8px;
}

.thread-text {
  margin: 8px 0 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: 14px;
  line-height: 1.6;
  color: var(--el-text-color-primary);
}

.thread-att {
  width: fit-content;
  max-width: 100%;
  margin-top: 22px;
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 7px;
}

.att-title {
  display: flex;
  justify-content: space-between;
  gap: 30px;
  margin-bottom: 8px;
  font-size: 13px;

  span:first-child {
    font-weight: 600;
  }
}

.att-box {
  display: grid;
  gap: 8px;
  min-width: min(380px, calc(100vw - 110px));
  max-width: 600px;
}

.att-item {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  align-items: center;
  gap: 0;
  padding: 5px 7px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  cursor: pointer;

  > div {
    align-self: center;
  }
}

.att-name {
  margin: 0 8px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.att-size {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.att-icon {
  display: grid;
}

.opt-icon {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 10px;
  color: var(--el-text-color-secondary);

  a {
    display: flex;
    align-items: center;
    color: var(--el-text-color-secondary);
  }
}

@media (max-width: 767px) {
  .card-body {
    padding-left: 14px;
    padding-right: 12px;
  }

  .head-tracking {
    display: none;
  }

  .thread-title {
    font-size: 18px;
  }
}
</style>
