<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { teleopApi, type TeleopDebugOut } from '@/api'
import { copyToClipboard } from '@/utils'
import { toast } from '@/composables/toast'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const loading = ref(false)
const errorMsg = ref('')
const data = ref<TeleopDebugOut | null>(null)
const limit = ref<number>(50)
const activeTab = ref<'messages' | 'state'>('messages')
const keyword = ref('')
const expandedIdx = ref<Record<number, boolean>>({})

const LIMIT_OPTS = [20, 50, 100, 200]

async function loadDebug() {
  loading.value = true
  errorMsg.value = ''
  try {
    data.value = await teleopApi.getDebug(limit.value)
    expandedIdx.value = {}
  } catch (err: any) {
    errorMsg.value = err?.message || '获取遥操作调试信息失败'
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      loadDebug()
    }
  },
)

watch(limit, () => {
  if (props.open) {
    loadDebug()
  }
})

const gatewayOk = computed(() => data.value?.status?.gateway_ok !== false)
const online = computed(() => Boolean(data.value?.status?.online))
const maxAgeText = computed(() => {
  const v = data.value?.status?.max_age_ms
  return v != null && Number.isFinite(v) ? `${Math.round(v)} ms` : '—'
})

function fmtServerTime(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw.replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, ' UTC').slice(0, 19)
}

function pickStr(obj: Record<string, any>, keys: string[]): string {
  for (const k of keys) {
    const val = obj?.[k]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return ''
}

function fmtMsgTime(obj: Record<string, any>): string {
  const raw = obj?.ts ?? obj?.timestamp ?? obj?.time ?? obj?.at ?? obj?.created_at
  if (raw == null || raw === '') return ''
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000
    const d = new Date(ms)
    if (!Number.isNaN(d.getTime())) {
      return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0')
    }
    return String(raw)
  }
  const s = String(raw)
  return s.includes('T') ? s.split('T')[1].replace(/Z$/, '').slice(0, 12) : s
}

function msgDirectionMeta(obj: Record<string, any>): { label: string; cls: string } | null {
  const raw = pickStr(obj, ['dir', 'direction', 'source', 'src']).toLowerCase()
  if (!raw) return null
  if (raw.includes('in') || raw.includes('rx') || raw.includes('recv') || raw.includes('sub') || raw.includes('up')) {
    return { label: '接收', cls: 'info' }
  }
  if (raw.includes('out') || raw.includes('tx') || raw.includes('send') || raw.includes('pub') || raw.includes('down')) {
    return { label: '发送', cls: 'warn' }
  }
  return { label: raw, cls: '' }
}

const rawMessages = computed<Array<Record<string, any>>>(() =>
  Array.isArray(data.value?.messages) ? data.value!.messages! : [],
)

const filteredMessages = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return rawMessages.value
    .map((msg, idx) => {
      const topic = pickStr(msg, ['topic', 'channel', 'type', 'event', 'action', 'cmd'])
      const time = fmtMsgTime(msg)
      const dir = msgDirectionMeta(msg)
      const jsonText = JSON.stringify(msg, null, 2)
      const preview = JSON.stringify(msg)
      return { idx, msg, topic, time, dir, jsonText, preview }
    })
    .filter((item) => {
      if (!q) return true
      return (
        item.topic.toLowerCase().includes(q) ||
        (item.dir?.label || '').toLowerCase().includes(q) ||
        item.preview.toLowerCase().includes(q)
      )
    })
})

const runtimeStateJson = computed(() => {
  const st = data.value?.runtime_state
  if (!st || (typeof st === 'object' && !Object.keys(st).length)) return ''
  return JSON.stringify(st, null, 2)
})

function toggleExpand(idx: number) {
  expandedIdx.value = { ...expandedIdx.value, [idx]: !expandedIdx.value[idx] }
}

async function copyJson(text: string, label = '内容') {
  const ok = await copyToClipboard(text)
  if (ok) toast(`已复制${label}`)
  else toast('复制失败，请手动复制', { type: 'warn' })
}
</script>

<template>
  <a-drawer
    :open="open"
    :width="740"
    :closable="false"
    :body-style="{ padding: '16px 24px 24px' }"
    :header-style="{ padding: '16px 24px 12px' }"
    destroy-on-close
    @close="emit('close')"
  >
    <template #title>
      <div class="dbg-head">
        <div class="dbg-head-left">
          <h2 class="dbg-title">遥操作调试信息</h2>
          <span v-if="data?.status?.server_time" class="mono muted dbg-time">
            {{ fmtServerTime(data.status.server_time) }}
          </span>
        </div>
        <div class="dbg-head-right">
          <a-radio-group v-model:value="limit" size="small" button-style="solid" aria-label="消息条数">
            <a-radio-button v-for="n in LIMIT_OPTS" :key="n" :value="n">{{ n }}</a-radio-button>
          </a-radio-group>
          <a-button size="small" :loading="loading" @click="loadDebug">
            <AppIcon name="refresh" size="sm" />刷新
          </a-button>
          <button type="button" class="icon-btn" aria-label="关闭" @click="emit('close')">
            <AppIcon name="x" />
          </button>
        </div>
      </div>
    </template>

    <a-spin :spinning="loading">
      <div class="dbg-body">
        <a-alert v-if="errorMsg" type="error" show-icon :message="errorMsg" />

        <!-- 链路摘要条 -->
        <div class="dbg-strip">
          <div class="dbg-strip-item">
            <span class="muted">消息网关</span>
            <StatusBadge
              :kind="data ? (data.bridge ? 'good' : 'crit') : ''"
              :text="data ? (data.bridge ? '运行中' : '未运行') : '—'"
            />
          </div>
          <div class="dbg-strip-item">
            <span class="muted">MQTT 连接</span>
            <StatusBadge
              :kind="data ? (data.mqtt ? 'good' : 'crit') : ''"
              :text="data ? (data.mqtt ? '已连接' : '未连接') : '—'"
            />
          </div>
          <div class="dbg-strip-item">
            <span class="muted">控制程序</span>
            <StatusBadge
              v-if="data && !gatewayOk"
              kind="warn"
              text="网关异常"
            />
            <StatusBadge
              v-else-if="data"
              :kind="online ? 'good' : ''"
              :text="online ? '在线' : '离线'"
            />
            <span v-else class="muted">—</span>
          </div>
          <div class="dbg-strip-item">
            <span class="muted">最大延迟</span>
            <b
              class="mono"
              :style="data?.status?.max_age_ms != null && data.status.max_age_ms > 200 ? 'color:var(--warn)' : ''"
            >
              {{ maxAgeText }}
            </b>
          </div>
        </div>

        <!-- 视图切换 -->
        <div class="dbg-tabs-row">
          <div class="cyber-tabs" role="tablist">
            <button
              type="button"
              class="cyber-tab-item"
              :class="{ active: activeTab === 'messages' }"
              role="tab"
              :aria-selected="activeTab === 'messages'"
              @click="activeTab = 'messages'"
            >
              <span>往来消息</span>
              <span class="count-badge num">{{ rawMessages.length }}</span>
            </button>
            <button
              type="button"
              class="cyber-tab-item"
              :class="{ active: activeTab === 'state' }"
              role="tab"
              :aria-selected="activeTab === 'state'"
              @click="activeTab = 'state'"
            >
              <span>状态原文</span>
            </button>
          </div>

          <a-button
            v-if="activeTab === 'state' && runtimeStateJson"
            size="small"
            @click="copyJson(runtimeStateJson, '状态原文')"
          >
            <AppIcon name="copy" size="sm" />复制原文
          </a-button>
        </div>

        <!-- 往来消息 -->
        <template v-if="activeTab === 'messages'">
          <div class="dbg-filter-row">
            <a-input
              v-model:value="keyword"
              allow-clear
              placeholder="筛选方向、主题或消息内容"
              aria-label="筛选往来消息"
            >
              <template #prefix><AppIcon name="search" size="sm" /></template>
            </a-input>
            <span class="muted dbg-filter-note">按时间倒序，内容未变的状态不重复列</span>
          </div>

          <div v-if="filteredMessages.length" class="dbg-msg-list">
            <div v-for="item in filteredMessages" :key="item.idx" class="dbg-msg-card">
              <div class="dbg-msg-head" @click="toggleExpand(item.idx)">
                <div class="dbg-msg-meta">
                  <AppIcon
                    :name="expandedIdx[item.idx] ? 'down' : 'right'"
                    size="sm"
                    class="dbg-caret"
                  />
                  <span v-if="item.dir" class="tag" :class="item.dir.cls">{{ item.dir.label }}</span>
                  <span v-if="item.topic" class="mono dbg-topic" :title="item.topic">{{ item.topic }}</span>
                  <span v-else class="mono muted dbg-topic">#{{ item.idx + 1 }}</span>
                  <span v-if="item.time" class="mono muted dbg-msg-time">{{ item.time }}</span>
                </div>
                <a-button
                  size="small"
                  type="text"
                  @click.stop="copyJson(item.jsonText, '消息内容')"
                >
                  <AppIcon name="copy" size="sm" />复制
                </a-button>
              </div>
              <div
                v-if="!expandedIdx[item.idx]"
                class="dbg-msg-preview mono"
                @click="toggleExpand(item.idx)"
              >
                {{ item.preview }}
              </div>
              <pre v-else class="dbg-pre mono">{{ item.jsonText }}</pre>
            </div>
          </div>
          <EmptyState
            v-else
            icon="inbox"
            :title="rawMessages.length ? '没有匹配的往来消息' : '暂无往来消息'"
          />
        </template>

        <!-- 状态原文 -->
        <template v-else>
          <div class="muted dbg-state-hint">控制程序最近一条状态原文（程序停了也保留）</div>
          <pre v-if="runtimeStateJson" class="dbg-pre dbg-pre-tall mono">{{ runtimeStateJson }}</pre>
          <EmptyState v-else icon="file" title="暂无状态原文" />
        </template>
      </div>
    </a-spin>
  </a-drawer>
</template>

<style scoped>
.dbg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  flex-wrap: wrap;
}
.dbg-head-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.dbg-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--title);
  margin: 0;
}
.dbg-time {
  font-size: 12px;
}
.dbg-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dbg-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dbg-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 20px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 12.5px;
}
.dbg-strip-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.dbg-tabs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dbg-filter-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.dbg-filter-row :deep(.ant-input-affix-wrapper) {
  flex: 1 1 240px;
  min-width: 200px;
}
.dbg-filter-note {
  font-size: 12px;
  white-space: nowrap;
}
.dbg-msg-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dbg-msg-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  overflow: hidden;
  transition: border-color 0.15s ease;
}
.dbg-msg-card:hover {
  border-color: var(--line-strong);
}
.dbg-msg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 10px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--row-line);
  cursor: pointer;
}
.dbg-msg-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.dbg-caret {
  color: var(--muted);
  flex: none;
}
.dbg-topic {
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dbg-msg-time {
  font-size: 11.5px;
  margin-left: auto;
  flex: none;
}
.dbg-msg-preview {
  padding: 7px 12px;
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.dbg-pre {
  margin: 0;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  background: var(--surface);
  overflow: auto;
  max-height: 280px;
  white-space: pre-wrap;
  word-break: break-word;
}
.dbg-pre-tall {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  max-height: calc(100vh - 280px);
  min-height: 200px;
}
.dbg-state-hint {
  font-size: 12px;
}
</style>
