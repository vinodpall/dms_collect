<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import {
  storageApi,
  type AlertSettings,
  type BackupPeriod,
  type BackupRecordOut,
  type BackupTaskKey,
  type BackupTaskOut,
  type DatabasePlan,
  type EpisodesPlan,
  type StorageSettingsIn,
  type StorageSettingsOut,
} from '@/api'

const props = defineProps<{
  mode: 'settings' | 'alerts' | 'history' | 'confirm'
  task: BackupTaskOut | null
  tasks: BackupTaskOut[]
  settings: StorageSettingsOut
  saving?: boolean
}>()

const emit = defineEmits<{
  close: []
  save: [payload: StorageSettingsIn]
  start: [taskKey: string]
}>()

const dialog = ref<HTMLDialogElement>()
const tab = ref<BackupTaskKey>(props.task?.key === 'episodes' ? 'episodes' : 'database')

interface DraftSettings {
  database: DatabasePlan
  episodes: EpisodesPlan
  alerts: AlertSettings
}

function toDraft(s: StorageSettingsOut): DraftSettings {
  return {
    database: {
      enabled: s.database.enabled,
      period: s.database.period,
      time: s.database.time,
      weekday: s.database.weekday ?? 1,
      retention: s.database.retention,
      compress: s.database.compress,
      verify: s.database.verify,
    },
    episodes: {
      enabled: s.episodes.enabled,
      period: s.episodes.period,
      time: s.episodes.time,
      weekday: s.episodes.weekday ?? 1,
      scope: s.episodes.scope,
      limit: s.episodes.limit,
      retries: s.episodes.retries,
    },
    alerts: { ...s.alerts },
  }
}

const draft = ref<DraftSettings>(toDraft(props.settings))
const plan = computed(() => draft.value[tab.value])
const activeTaskInTab = computed(() => props.tasks.find((t) => t.key === tab.value) ?? props.task)
const editing = computed(() => props.mode === 'settings' || props.mode === 'alerts')

const title = computed(
  () =>
    ({
      settings: '备份设置',
      alerts: '告警设置',
      history: (props.task?.name || '备份') + '记录',
      confirm: '立即备份',
    })[props.mode],
)

const isTaskRunning = computed(() => props.task?.state === 'running' || props.task?.state === 'queued')

const blocked = computed(() => {
  if (!props.task) return '未选择备份任务'
  if (isTaskRunning.value) return '该任务正在执行中'
  if (!props.task.can_run) return props.task.blocked_reason || '当前暂不可执行备份'
  return ''
})

const invalidAlerts = computed(() => draft.value.alerts.warning >= draft.value.alerts.critical)

const alertOptions = [
  { key: 'failed', text: '备份失败提醒' },
  { key: 'offline', text: '服务器离线提醒' },
] as const

/* 备份记录分页加载 */
const recordsLoading = ref(false)
const recordsError = ref('')
const records = ref<BackupRecordOut[]>([])
const recPage = ref(1)
const recTotal = ref(0)
const recPages = ref(0)
const REC_PAGE_SIZE = 15

async function loadRecords(page = 1) {
  if (!props.task?.key) return
  recordsLoading.value = true
  recordsError.value = ''
  try {
    const res = await storageApi.getBackupRecords(props.task.key, { page, size: REC_PAGE_SIZE })
    records.value = res?.items || []
    recPage.value = res?.page ?? page
    recTotal.value = res?.total ?? records.value.length
    recPages.value = res?.pages ?? 1
  } catch (err: any) {
    recordsError.value = err?.message || '获取备份记录失败'
  } finally {
    recordsLoading.value = false
  }
}

function fmtBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes < 1024 * 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
  return `${(bytes / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`
}

function fmtDur(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—'
  if (sec < 60) return `${sec} 秒`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = dayjs(iso)
  if (!d.isValid()) return iso.replace('T', ' ').slice(0, 16)
  const now = dayjs()
  if (d.isSame(now, 'day')) return '今天 ' + d.format('HH:mm')
  if (d.isSame(now.subtract(1, 'day'), 'day')) return '昨天 ' + d.format('HH:mm')
  return d.format('MM-DD HH:mm')
}

function previewNextRun(p: { enabled: boolean; period: BackupPeriod; time: string; weekday: number }): string {
  if (!p.enabled) return '已关闭'
  if (!p.time) return '请选择时间'
  const now = dayjs()
  const [hh, mm] = p.time.split(':').map(Number)
  let next = now.hour(hh || 0).minute(mm || 0).second(0)
  if (p.period === 'hourly') {
    next = now.minute(mm || 0).second(0)
    if (!next.isAfter(now)) next = next.add(1, 'hour')
  } else if (p.period === 'daily') {
    if (!next.isAfter(now)) next = next.add(1, 'day')
  } else {
    next = next.day(p.weekday ?? 1)
    if (!next.isAfter(now)) next = next.add(1, 'week')
  }
  const day = next.isSame(now, 'day') ? '今天' : next.isSame(now.add(1, 'day'), 'day') ? '明天' : next.format('MM-DD')
  return day + ' ' + next.format('HH:mm')
}

function recordBadgeKind(state: string): 'good' | 'info' | 'crit' | '' {
  if (state === 'ok') return 'good'
  if (state === 'running' || state === 'queued') return 'info'
  if (state === 'failed') return 'crit'
  return ''
}

onMounted(() => {
  dialog.value?.showModal()
  if (props.mode === 'history') {
    loadRecords(1)
  }
})

watch(
  () => props.task?.state,
  (next, prev) => {
    if (props.mode === 'history' && prev && next !== prev) {
      loadRecords(recPage.value)
    }
  },
)

function switchTab(id: BackupTaskKey) {
  if (dialog.value?.querySelector('form')?.reportValidity()) tab.value = id
}

function reset() {
  const defs = props.settings.defaults
  if (!defs) return
  if (props.mode === 'alerts') draft.value.alerts = { ...defs.alerts }
  else if (tab.value === 'database') draft.value.database = { ...defs.database, weekday: defs.database.weekday ?? 1 }
  else draft.value.episodes = { ...defs.episodes, weekday: defs.episodes.weekday ?? 1 }
}

function submit() {
  if (props.saving) return
  if (props.mode === 'settings') {
    emit('save', {
      database: { ...draft.value.database },
      episodes: { ...draft.value.episodes },
    })
  } else if (props.mode === 'alerts') {
    if (invalidAlerts.value) return
    emit('save', { alerts: { ...draft.value.alerts } })
  } else if (props.mode === 'confirm' && !blocked.value && props.task) {
    emit('start', props.task.key)
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="storage-dialog num"
    :class="{ side: editing }"
    aria-labelledby="storage-dialog-title"
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
  >
    <form @submit.prevent="submit">
      <div class="heading">
        <h2 id="storage-dialog-title">{{ title }}</h2>
        <button class="btn ghost sm" type="button" aria-label="关闭" @click="emit('close')"><AppIcon name="x" /></button>
      </div>
      <div class="body">
        <!-- 备份设置 -->
        <template v-if="mode === 'settings'">
          <div class="seg" role="group" aria-label="备份类型">
            <button
              type="button"
              :aria-pressed="tab === 'database'"
              @click="switchTab('database')"
            >
              <AppIcon name="db" size="sm" />数据库备份
            </button>
            <button
              type="button"
              :aria-pressed="tab === 'episodes'"
              @click="switchTab('episodes')"
            >
              <AppIcon name="layers" size="sm" />采集数据备份
            </button>
          </div>
          <div v-if="activeTaskInTab" class="destination">
            <b>{{ activeTaskInTab.source_name }} → {{ activeTaskInTab.target_name }}</b>
            <code>{{ activeTaskInTab.target_path }}</code>
          </div>
          <div class="line">
            <b>自动备份</b>
            <button
              type="button"
              role="switch"
              class="switch"
              aria-label="自动备份"
              :aria-checked="plan.enabled"
              @click="plan.enabled = !plan.enabled"
            />
          </div>
          <div v-if="plan.enabled" :key="tab" class="fields">
            <label>备份周期
              <select v-model="plan.period" class="input">
                <option value="hourly">每小时</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
              </select>
            </label>
            <label v-if="plan.period === 'weekly'">执行日
              <select v-model.number="plan.weekday" class="input">
                <option v-for="(day, i) in ['一', '二', '三', '四', '五', '六', '日']" :key="day" :value="(i + 1) % 7">
                  星期{{ day }}
                </option>
              </select>
            </label>
            <label v-if="plan.period === 'hourly'">执行时间
              <select
                class="input"
                :value="plan.time.slice(-2)"
                @change="plan.time = plan.time.slice(0, 3) + ($event.target as HTMLSelectElement).value"
              >
                <option v-for="n in 60" :key="n" :value="String(n - 1).padStart(2, '0')">
                  每小时 {{ String(n - 1).padStart(2, '0') }} 分
                </option>
              </select>
            </label>
            <label v-else>执行时间<input v-model="plan.time" class="input" type="time" required /></label>
          </div>
          <p class="hint">{{ plan.enabled ? '预计下次计划　' + previewNextRun(plan) : '关闭自动备份后，仍可手动执行。' }}</p>
          <hr />
          <template v-if="tab === 'database'">
            <div class="line"><b>数据库全量备份</b></div>
            <label>备份保留天数<input v-model.number="draft.database.retention" class="input" type="number" min="1" max="3650" required /></label>
            <label class="check"><input v-model="draft.database.compress" type="checkbox" />自动压缩（gzip）</label>
            <label class="check"><input v-model="draft.database.verify" type="checkbox" />完成后校验文件完整性</label>
          </template>
          <template v-else>
            <div class="line"><b>采集数据增量备份</b></div>
            <label>备份范围
              <select v-model="draft.episodes.scope" class="input">
                <option value="completed">已完成采集的数据</option>
                <option value="approved">仅审核通过的数据</option>
              </select>
            </label>
            <div class="fields">
              <label>限速（MB/s）<input v-model.number="draft.episodes.limit" class="input" type="number" min="0" max="10000" required /></label>
              <label>失败重试次数<input v-model.number="draft.episodes.retries" class="input" type="number" min="0" max="10" required /></label>
            </div>
            <p class="hint">限速为 0 时不限速。目标端保留最新镜像。</p>
          </template>
        </template>

        <!-- 告警设置 -->
        <template v-else-if="mode === 'alerts'">
          <p class="hint">以下阈值与开关对两台服务器的告警判断同时生效。</p>
          <b>磁盘容量</b>
          <div class="fields">
            <label>预警使用率（%）<input v-model.number="draft.alerts.warning" class="input" type="number" min="1" max="99" required /></label>
            <label>严重使用率（%）<input v-model.number="draft.alerts.critical" class="input" type="number" min="2" max="100" required /></label>
          </div>
          <p v-if="invalidAlerts" class="error" role="alert">严重使用率必须高于预警使用率。</p>
          <label>剩余天数预警（天）<input v-model.number="draft.alerts.days" class="input" type="number" min="1" max="365" required /></label>
          <hr />
          <div v-for="option in alertOptions" :key="option.key" class="line">
            <span>{{ option.text }}</span>
            <button
              type="button"
              role="switch"
              class="switch"
              :aria-label="option.text"
              :aria-checked="draft.alerts[option.key]"
              @click="draft.alerts[option.key] = !draft.alerts[option.key]"
            />
          </div>
        </template>

        <!-- 立即备份确认 -->
        <template v-else-if="mode === 'confirm' && task">
          <h3>{{ task.name }} · {{ task.mode_label }}</h3>
          <div class="destination">
            <b>{{ task.source_name }} → {{ task.target_name }}</b>
            <code>{{ task.target_path }}</code>
          </div>
          <div class="line"><span>预计传输</span><b>{{ fmtBytes(task.estimate_bytes) }}</b></div>
          <div class="line"><span>目标盘可用</span><b>{{ fmtBytes(task.target_free_bytes) }}</b></div>
          <p v-if="blocked" class="error" role="alert">{{ blocked }}</p>
          <p v-else class="hint">将立即排入一次手动备份任务，不影响原有自动备份计划。</p>
        </template>

        <!-- 备份记录 -->
        <template v-else-if="task">
          <p class="hint">{{ task.source_name }} → {{ task.target_name }}　·　共 {{ recTotal }} 条记录</p>
          <div v-if="isTaskRunning" class="destination" aria-live="polite">
            <div class="line">
              <span>{{ task.progress_text || task.state_label }}</span>
              <b v-if="task.progress != null">{{ task.progress }}%</b>
            </div>
            <progress v-if="task.progress != null" :value="task.progress" max="100" aria-label="备份进度" />
          </div>

          <a-spin :spinning="recordsLoading">
            <p v-if="recordsError" class="error" role="alert">{{ recordsError }}</p>
            <template v-else-if="records.length">
              <div v-for="item in records" :key="item.id" class="record">
                <div class="line">
                  <b>
                    {{ fmtTime(item.finished_at || item.started_at || item.created_at) }} · {{ item.trigger_label }}
                    <template v-if="item.created_by_name">（{{ item.created_by_name }}）</template>
                  </b>
                  <StatusBadge :kind="recordBadgeKind(item.state)" :text="item.state_label" />
                </div>
                <p :class="item.state === 'failed' ? 'error' : 'hint'">
                  {{ fmtBytes(item.size_bytes) }}
                  <template v-if="item.file_count"> · {{ item.file_count }} 个文件</template>
                  <template v-if="item.duration_seconds != null"> · {{ fmtDur(item.duration_seconds) }}</template>
                  <template v-if="item.detail"> · {{ item.detail }}</template>
                </p>
              </div>
              <div v-if="recPages > 1" class="rec-pager">
                <button type="button" class="btn sm" :disabled="recPage <= 1 || recordsLoading" @click="loadRecords(recPage - 1)">上一页</button>
                <span class="hint">{{ recPage }} / {{ recPages }}</span>
                <button type="button" class="btn sm" :disabled="recPage >= recPages || recordsLoading" @click="loadRecords(recPage + 1)">下一页</button>
              </div>
            </template>
            <EmptyState v-else-if="!recordsLoading" icon="clock" title="暂无备份记录" />
          </a-spin>
        </template>
      </div>
      <div class="actions">
        <button v-if="editing" type="button" class="btn ghost" :disabled="saving" @click="reset">恢复默认</button>
        <button type="button" class="btn" :disabled="saving" @click="emit('close')">{{ mode === 'history' ? '关闭' : '取消' }}</button>
        <button
          v-if="mode !== 'history'"
          type="submit"
          class="btn primary"
          :disabled="saving || (editing ? invalidAlerts : !!blocked)"
        >
          {{ saving ? '提交中…' : editing ? '保存设置' : '确认立即备份' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.storage-dialog {
  color: var(--text); background: var(--surface); padding: 0; margin: auto;
  border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow-pop);
  width: min(480px, 96%); max-width: 100%; max-height: 94%; overflow: hidden;
}
.storage-dialog.side { margin: 0 0 0 auto; width: min(466px, 100%); height: 100%; max-height: 100%; border-radius: 0; }
.storage-dialog::backdrop { background: var(--overlay); }
form { display: flex; flex-direction: column; height: 100%; max-height: 92dvh; }
.side form { max-height: 100%; }
.heading, .actions, .line, .check { display: flex; align-items: center; gap: 10px; }
.heading { border-bottom: 1px solid var(--line); padding: 16px 20px; }
.heading button { margin-left: auto; }
h2 { font-size: 17px; }
h2, h3, b { font-weight: 600; color: var(--title); }
.body { padding: 20px; overflow: auto; display: flex; flex-direction: column; gap: 16px; flex: 1 1 auto; }
.body > * { flex: none; }
.seg button { flex: 1; padding: 0 4px; }
.destination { background: var(--accent-soft); border-radius: 7px; display: grid; gap: 6px; padding: 14px; }
.destination b { color: var(--accent-text); }
code, .hint, .footnote, .error { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.footnote { margin-top: auto; }
.error { color: var(--crit); }
.line { justify-content: space-between; }
label:not(.check) { display: grid; gap: 7px; font-size: 13px; min-width: 0; }
.input { border-radius: 6px; min-width: 0; background: var(--input-bg, var(--surface)); }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
hr { border: none; margin: 2px 0; border-top: 1px solid var(--line); }
.actions { padding: 14px 20px; border-top: 1px solid var(--line); justify-content: flex-end; }
.actions .ghost { margin-right: auto; padding: 0; color: var(--accent-text); }
.record + .record { border-top: 1px solid var(--line); padding-top: 14px; }
.record p { margin-top: 6px; }
.rec-pager { display: flex; align-items: center; justify-content: center; gap: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
progress { accent-color: var(--accent); width: 100%; }
@media (max-width: 400px) {
  .body, .heading, .actions { padding: 14px; }
  .actions { gap: 6px; }
  .seg button { gap: 3px; }
  .fields { grid-template-columns: 1fr; }
}
</style>
