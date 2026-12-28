<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useVisiblePoll } from './useVisiblePoll'
import { useTaskControl } from '@/stores/taskControl'
import {
  ApiError,
  tasksApi,
  type CollectTaskAction,
  type CollectTaskDetail,
  type CollectTaskItem,
  type CollectTaskLogItem,
  type TaskRecordingItem,
} from '@/api'
import { TASK_ST } from '@/constants'
import { useTasks, taskStatusText, TASK_ACTION_META, taskCountSummary, getTaskEnvSnapshot, removeTaskEnvSnapshot } from '@/stores/tasks'
import { useDevices, DV_ST } from '@/stores/devices'
import { useSession } from '@/stores/session'
import { confirmDlg } from '@/composables/confirm'
import { toast } from '@/composables/toast'

const props = defineProps<{
  taskId: number | null
  initialTab: 'overview' | 'recordings'
  revision: number
  runningTask: CollectTaskItem | null
}>()

const emit = defineEmits<{
  close: []
  changed: []
  edit: [task: CollectTaskItem]
  openTask: [id: number]
  openImportJob: [importId: number]
  openEpisode: [episodeId: number]
  openUnassigned: [taskId: number]
}>()

const session = useSession()
const devicesStore = useDevices()
const tasks = useTasks()
const control = useTaskControl()
const mayOperate = computed(() => session.can('tasks'))

const open = computed(() => props.taskId !== null)
const tab = ref<'overview' | 'recordings' | 'logs'>('overview')

const loading = ref(false)
const detail = ref<CollectTaskDetail | null>(null)
const recordings = ref<TaskRecordingItem[]>([])
const recordingsLoading = ref(false)
const recStateFilter = ref<string>('all')
const logs = ref<CollectTaskLogItem[]>([])
const logsLoading = ref(false)

const actionBusy = ref<CollectTaskAction | 'delete' | 'import' | null>(null)
const recBusyKey = ref<string | null>(null)

let detailSeq = 0
let recSeq = 0
let logSeq = 0

async function loadDetail(silent = false) {
  const id = props.taskId
  if (!id) return
  const seq = ++detailSeq
  if (!silent) loading.value = true
  try {
    const data = await tasksApi.get(id)
    if (seq === detailSeq && id === props.taskId) detail.value = data
  } catch (err: any) {
    if (!silent && seq === detailSeq) toast(err?.message || '加载任务详情失败', { type: 'crit' })
  } finally {
    if (seq === detailSeq) loading.value = false
  }
}

async function loadRecordings(silent = false) {
  const id = props.taskId
  if (!id || tab.value !== 'recordings') return
  const seq = ++recSeq
  if (!silent) recordingsLoading.value = true
  try {
    const data = await tasks.fetchRecordings(id)
    if (seq === recSeq && id === props.taskId) recordings.value = data
  } catch (err: any) {
    if (!silent && seq === recSeq) toast(err?.message || '加载录制记录失败', { type: 'warn' })
  } finally {
    if (seq === recSeq) recordingsLoading.value = false
  }
}

async function loadLogs(silent = false) {
  const id = props.taskId
  if (!id || tab.value !== 'logs') return
  const seq = ++logSeq
  if (!silent) logsLoading.value = true
  try {
    const data = await tasksApi.getLogs(id)
    if (seq === logSeq && id === props.taskId) logs.value = data
  } catch (err: any) {
    if (!silent && seq === logSeq) toast(err?.message || '加载任务日志失败', { type: 'warn' })
  } finally {
    if (seq === logSeq) logsLoading.value = false
  }
}

watch(() => props.taskId, id => {
  detailSeq++
  recSeq++
  logSeq++
  detail.value = null
  recordings.value = []
  logs.value = []
  tab.value = props.initialTab
  recStateFilter.value = 'all'
  if (id && getTaskEnvSnapshot(id)) void devicesStore.fetchAll().catch(() => {})
}, { immediate: true })

watch([() => props.taskId, tab, () => props.revision], ([id, current], previous) => {
  if (!id) return
  const silent = previous?.[0] === id && previous?.[1] === current
  if (!detail.value || silent) void loadDetail(silent)
  if (current === 'recordings') void loadRecordings(silent)
  if (current === 'logs') void loadLogs(silent)
}, { immediate: true })

useVisiblePoll(() => open.value && detail.value && (detail.value.status === 'running' || tab.value === 'recordings') ? 5000 : 0,
  async () => {
    if (actionBusy.value || recBusyKey.value || loading.value || recordingsLoading.value) return
    await Promise.allSettled([loadDetail(true), loadRecordings(true)])
  }, false)

const canEdit = computed(() => detail.value?.status === 'draft' || detail.value?.status === 'ready')
const canDelete = computed(() => detail.value?.status === 'draft')
const otherTask = computed(() => props.runningTask && props.runningTask.id !== props.taskId &&
  (detail.value?.status === 'paused' || detail.value?.status === 'ready') ? props.runningTask : null)
const blockedReason = computed(() => detail.value?.status === 'running' ? control.blocked : '')

const statusBadge = computed(() => {
  const t = detail.value
  if (!t) return { kind: '' as const, text: '' }
  const def = TASK_ST[t.status]
  return { kind: def?.[0] || '', text: taskStatusText(t.status, t.status_label) }
})

const stats = computed(() => detail.value ? taskCountSummary(detail.value) : null)
const importableCount = computed(() => recordings.value.filter(r => r.state === 'ready' && !r.discarded && r.can_import !== false).length)

const filteredRecordings = computed(() => {
  if (recStateFilter.value === 'all') return recordings.value
  if (recStateFilter.value === 'discarded') {
    return recordings.value.filter((r) => r.state === 'discarded' || r.discarded)
  }
  return recordings.value.filter((r) => r.state === recStateFilter.value)
})

function recStateKind(state: string): 'good' | 'warn' | 'crit' | 'info' | '' {
  if (state === 'ready' || state === 'imported') return 'good'
  if (state === 'importing' || state === 'copying') return 'info'
  if (state === 'discarded') return 'warn'
  if (state === 'incomplete' || state === 'missing') return 'crit'
  return ''
}

function fmtDur(s?: number | null): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—'
  return `${s.toFixed(1)} s`
}

function fmtTime(iso?: string | null): string {
  if (!iso) return ''
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 19)
}

function extractOccupant(data: any): { id?: number; label: string } {
  const src = data?.task && typeof data.task === 'object' ? data.task : data
  const idRaw = src?.id ?? src?.task_id
  const id = typeof idRaw === 'number' ? idRaw : Number.isFinite(Number(idRaw)) ? Number(idRaw) : undefined
  const code = src?.code ?? src?.task_code
  const name = src?.name ?? src?.task_name
  const parts = [code, name].filter(Boolean)
  const label = parts.length ? parts.join(' · ') : id ? `任务 #${id}` : (typeof data === 'string' ? data : '另一项任务')
  return { id, label }
}

async function doTransition(action: CollectTaskAction) {
  if (!detail.value || !mayOperate.value || actionBusy.value) return
  const target = detail.value
  if (!target.actions?.includes(action) || control.taskBlock(target, action)) return
  const meta = TASK_ACTION_META[action]
  if (meta?.confirmTitle) {
    const ok = await confirmDlg({
      title: meta.confirmTitle,
      msg: meta.confirmMsg || '',
      ok: meta.label,
      danger: meta.danger,
    })
    if (!ok) return
  }

  if (props.taskId !== target.id) return
  actionBusy.value = action
  try {
    const updated = await control.transition(target, action)
    if (props.taskId === target.id) detail.value = updated
    toast(`${meta.label}成功`)
    emit('changed')
  } catch (err: any) {
    emit('changed')
    const code = err instanceof ApiError ? err.code : -1
    if (code === 40902) {
      const occ = extractOccupant(err?.data)
      if (occ.id) {
        const go = await confirmDlg({
          title: '已有任务正在采集中',
          msg: `同一时间只能有一个采集中任务，当前被「${occ.label}」占用。是否立即查看占用任务？`,
          ok: '查看占用任务',
        })
        if (go) emit('openTask', occ.id)
      } else {
        toast(`同一时间只能有一个采集中任务（占用：${occ.label}）`, { type: 'warn' })
      }
    } else if (code === 40901) {
      toast(err?.message || '当前正在录制中，请先停止录制后再变更任务状态', { type: 'warn' })
    } else {
      toast(err?.message || '操作失败', { type: 'crit' })
    }
  } finally {
    actionBusy.value = null
  }
}

const envSnapshot = computed(() => (detail.value ? getTaskEnvSnapshot(detail.value.id) : null))

const envDeviceTags = computed(() => {
  const snap = envSnapshot.value
  if (!snap) return []
  return snap.deviceIds.map((id, idx) => {
    const live = devicesStore.list.find((d) => d.numericId === id)
    if (live) {
      const statusText = DV_ST[live.st]?.[1] || live.st
      return {
        key: String(id),
        name: live.name,
        note: live.statusNote,
        tip: `${live.id} · ${statusText}${live.statusNote ? ` · ${live.statusNote}` : ''}`,
        kind: DV_ST[live.st]?.[0] || '',
      }
    }
    return {
      key: String(id),
      name: snap.deviceLabels[idx] || `设备 #${id}`,
      tip: `设备 #${id}`,
      kind: '',
    }
  })
})

const basicInfoItems = computed(() => {
  const d = detail.value
  if (!d) return []
  const items: Array<{ key: string; label: string; value: string; sub?: string; mono?: boolean }> = []
  const sceneText = d.scene_name || (d.scene_id ? `场景 #${d.scene_id}` : '')
  if (sceneText) items.push({ key: 'scene', label: '采集场景', value: sceneText })
  const dsText = d.dataset_name || (d.dataset_id ? `数据集 #${d.dataset_id}` : '')
  if (dsText) items.push({ key: 'dataset', label: '目标数据集', value: dsText, sub: d.dataset_code || undefined })
  if (d.spec) items.push({ key: 'spec', label: '工件规格', value: d.spec })
  if (d.operator_name) items.push({ key: 'operator', label: '操作员', value: d.operator_name })
  const created = fmtTime(d.created_at)
  if (created) items.push({ key: 'created', label: '创建时间', value: created, mono: true })
  const updated = fmtTime(d.updated_at)
  if (updated) items.push({ key: 'updated', label: '最近更新', value: updated, mono: true })
  return items
})

const fullRowInfoItems = computed(() => {
  const d = detail.value
  if (!d) return []
  const items: Array<{ key: string; label: string; value: string }> = []
  if (d.lang_instruction?.trim()) items.push({ key: 'lang', label: '语言指令', value: d.lang_instruction.trim() })
  if (d.note?.trim()) items.push({ key: 'note', label: '备注', value: d.note.trim() })
  return items
})

async function doDelete() {
  if (!detail.value || !mayOperate.value || actionBusy.value) return
  const id = detail.value.id
  const ok = await confirmDlg({
    title: `删除草稿「${detail.value.name}」？`,
    msg: '草稿删除后无法恢复。',
    ok: '确认删除',
    danger: true,
  })
  if (!ok) return
  actionBusy.value = 'delete'
  try {
    await tasksApi.remove(id)
    removeTaskEnvSnapshot(id)
    toast('草稿已删除')
    emit('changed')
    if (props.taskId === id) emit('close')
  } catch (err: any) {
    toast(err?.message || '删除草稿失败', { type: 'crit' })
  } finally {
    actionBusy.value = null
  }
}

async function doImportRecordings() {
  if (!detail.value || !mayOperate.value || actionBusy.value) return
  actionBusy.value = 'import'
  try {
    const res = await tasksApi.importRecordings(detail.value.id)
    toast(`已提交 ${res.recording_count} 条录制${res.remaining ? '，剩余 ' + res.remaining + ' 条' : ''}`)
    emit('changed')
    emit('openImportJob', res.import_id)
  } catch (err: any) {
    toast(err?.message || '提交导入失败', { type: 'crit' })
  } finally {
    actionBusy.value = null
  }
}

async function toggleDiscard(rec: TaskRecordingItem) {
  if (!mayOperate.value || recBusyKey.value || rec.id == null) return
  const next = !(rec.discarded || rec.state === 'discarded')
  recBusyKey.value = `discard:${rec.id}`
  try {
    await tasksApi.discardRecording(rec.id, next)
    toast(next ? '已标为废品' : '已取消废品标记')
    emit('changed')
  } catch (err: any) {
    toast(err?.message || '更新废品标记失败', { type: 'crit' })
  } finally {
    recBusyKey.value = null
  }
}

async function unassignRecording(rec: TaskRecordingItem) {
  if (!mayOperate.value) return
  const ok = await confirmDlg({
    title: '取消录制归属？',
    msg: `将「${rec.dir}」移出当前任务并退回「未归属录制」，不会删除原始文件。`,
    ok: '确认移出',
  })
  if (!ok) return
  recBusyKey.value = `unassign:${rec.dir}`
  try {
    await tasksApi.assignRecordings([rec.dir])
    toast('已取消归属')
    emit('changed')
  } catch (err: any) {
    toast(err?.message || '取消归属失败', { type: 'crit' })
  } finally {
    recBusyKey.value = null
  }
}

const recCols = [
  { title: '录制目录', key: 'dir', width: 205, ellipsis: true },
  { title: '状态', key: 'state', width: 88, align: 'center' as const },
  { title: '质检', key: 'quality', width: 88, align: 'center' as const },
  { title: '帧 / 丢帧', key: 'frames', width: 100, align: 'right' as const },
  { title: '时长', key: 'duration', width: 72, align: 'right' as const },
  { title: '来源', key: 'started_from', width: 70, align: 'center' as const },
  { title: '操作', key: 'act', width: 152, align: 'center' as const },
]
</script>

<template>
  <a-drawer
    :open="open"
    placement="right"
    :width="'min(880px, 96vw)'"
    :closable="false"
    :body-style="{ padding: '18px 24px 24px' }"
    :header-style="{ padding: '18px 24px 0', borderBottom: 0 }"
    destroy-on-close
    @close="emit('close')"
  >
    <template #title>
      <div v-if="detail" class="td-head">
        <div class="row between" style="align-items:center">
          <div class="row" style="gap:8px;align-items:center">
            <span class="mono muted">{{ detail.code || `#${detail.id}` }}</span>
            <StatusBadge :kind="statusBadge.kind" :text="statusBadge.text" />
          </div>
          <div class="row" style="gap:6px">
            <button type="button" class="icon-btn" aria-label="关闭" @click="emit('close')">
              <AppIcon name="x" />
            </button>
          </div>
        </div>
        <h2 class="td-title">{{ detail.name }}</h2>
        <a-tabs v-model:active-key="tab" :tab-bar-style="{ marginBottom: 0 }">
          <a-tab-pane key="overview" tab="任务信息" />
          <a-tab-pane key="recordings" tab="录制记录" />
          <a-tab-pane key="logs" tab="任务日志" />
        </a-tabs>
      </div>
      <div v-else class="row between">
        <span>采集任务详情</span>
        <button type="button" class="icon-btn" aria-label="关闭" @click="emit('close')">
          <AppIcon name="x" />
        </button>
      </div>
    </template>

    <a-spin :spinning="loading && !detail">
      <div v-if="detail" class="td-body">
        <template v-if="tab === 'overview'">
          <div v-if="stats" class="td-summary num">
            <span>已录 <b>{{ stats.recorded }}</b><template v-if="stats.target"> / {{ stats.target }}</template> 条</span>
            <span>已入库 <b>{{ stats.imported }}</b> 条</span>
            <span v-if="stats.ready">可导入 {{ stats.ready }} 条</span>
            <span v-if="detail.discarded_count">已标废 {{ detail.discarded_count }} 条</span>
            <a-button type="link" size="small" @click="tab = 'recordings'">查看记录</a-button>
          </div>
          <section v-if="basicInfoItems.length || fullRowInfoItems.length" class="td-section">
            <div class="td-info-card">
              <div v-if="basicInfoItems.length" class="td-info-grid">
                <div v-for="item in basicInfoItems" :key="item.key" class="td-info-item">
                  <span class="td-info-k">{{ item.label }}</span>
                  <span class="td-info-v" :class="{ mono: item.mono }">
                    {{ item.value }}
                    <small v-if="item.sub" class="mono muted td-info-sub">{{ item.sub }}</small>
                  </span>
                </div>
              </div>
              <div
                v-if="fullRowInfoItems.length"
                class="td-info-full-list"
                :class="{ 'with-divider': basicInfoItems.length > 0 }"
              >
                <div v-for="item in fullRowInfoItems" :key="item.key" class="td-info-item full">
                  <span class="td-info-k">{{ item.label }}</span>
                  <span class="td-info-v td-info-text">{{ item.value }}</span>
                </div>
              </div>
            </div>
          </section>

          <!-- 4. 采集环境 -->
          <section v-if="envSnapshot" class="td-section">
            <div class="td-sec-head">
              <h3 class="td-sec-title">采集环境 · 仅本机</h3>
              <span v-if="envSnapshot.checkedAt" class="mono muted td-sec-meta">
                现场确认于 {{ envSnapshot.checkedAt }}
              </span>
            </div>
            <div class="td-info-card">
              <div class="td-info-grid">
                <div class="td-info-item">
                  <span class="td-info-k">采集方式</span>
                  <span class="td-info-v">{{ envSnapshot.mode === 'vr' ? 'VR 遥操作' : 'UMI 手持' }}</span>
                </div>
                <div
                  v-if="envSnapshot.stationName || envSnapshot.stationId != null"
                  class="td-info-item"
                >
                  <span class="td-info-k">采集工位</span>
                  <span class="td-info-v">{{ envSnapshot.stationName || `工位 #${envSnapshot.stationId}` }}</span>
                </div>
              </div>
              <div v-if="envDeviceTags.length" class="td-env-devs">
                <span class="td-info-k">所选设备</span>
                <div class="row wrap" style="gap:6px">
                  <a-tooltip v-for="t in envDeviceTags" :key="t.key" :title="t.tip">
                    <span class="td-dev-chip">
                      <span v-if="t.kind" class="dot-s" :class="t.kind" />
                      {{ t.name }}<small v-if="t.note" class="muted">{{ t.note }}</small>
                    </span>
                  </a-tooltip>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- Tab 2：录制记录 -->
        <template v-else-if="tab === 'recordings'">
          <div class="td-rec-bar">
            <div class="row wrap" style="gap:8px">
              <a-select
                v-if="recordings.length > 0"
                v-model:value="recStateFilter"
                size="small"
                style="width:128px"
                :options="[
                  { value: 'all', label: '全部状态' },
                  { value: 'ready', label: '可导入' },
                  { value: 'copying', label: '保存中' },
                  { value: 'imported', label: '已入库' },
                  { value: 'importing', label: '导入中' },
                  { value: 'discarded', label: '废品' },
                  { value: 'incomplete', label: '不完整' },
                  { value: 'missing', label: '缺失' },
                ]"
              />
              <a-button v-if="mayOperate" size="small" @click="emit('openUnassigned', detail.id)">
                认领录制
              </a-button>
            </div>
            <a-button
              v-if="importableCount > 0"
              size="small"
              type="primary"
              :loading="actionBusy === 'import'"
              :disabled="!mayOperate || !!actionBusy"
              @click="doImportRecordings"
            >
              导入可用项 ({{ importableCount }})
            </a-button>
          </div>

          <a-table
            size="small"
            row-key="dir"
            :loading="recordingsLoading"
            :columns="recCols"
            :scroll="{ x: 780 }"
            :data-source="filteredRecordings"
            :pagination="{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true, showTotal: (n: number) => `共 ${n} 条` }"
          >
            <template #bodyCell="{ column, record }">
              <div v-if="column.key === 'dir'" class="cell-main">
                <span class="mono cell-ellipsis" :title="record.dir">{{ record.dir }}</span>
                <small v-if="fmtTime(record.recorded_at || record.created_at)" class="muted">
                  {{ fmtTime(record.recorded_at || record.created_at) }}
                </small>
              </div>
              <StatusBadge
                v-else-if="column.key === 'state'"
                :kind="recStateKind(record.state)"
                :text="record.state_label || record.state"
              />
              <template v-else-if="column.key === 'quality'">
                <a-tooltip v-if="record.quality" :title="record.quality.text || undefined">
                  <span :style="{ color: record.quality.passed ? 'var(--muted)' : 'var(--crit)' }">{{ record.quality.passed ? '通过' : '未通过' }}</span>
                </a-tooltip>
                <span v-else class="muted">待质检</span>
              </template>
              <span v-else-if="column.key === 'frames'" class="mono">
                <template v-if="record.frames != null">{{ record.frames }}</template>
                <span v-if="record.dropped_frames && record.dropped_frames > 0" style="color:var(--warn);font-weight:600">
                  / {{ record.dropped_frames }}
                </span>
                <span v-else-if="record.frames != null" class="muted"> / 0</span>
              </span>
              <span v-else-if="column.key === 'duration'" class="mono">
                {{ record.duration_s != null ? fmtDur(record.duration_s) : '' }}
              </span>
              <span v-else-if="column.key === 'started_from' && record.started_from" class="muted">
                {{ record.started_from === 'onsite' ? '现场' : record.started_from === 'platform' ? '平台' : record.started_from }}
              </span>
              <div v-else-if="column.key === 'act'" class="act-links" style="flex-wrap:wrap">
                <a-button
                  v-if="record.episode_id"
                  size="small"
                  type="link"
                  @click="emit('openEpisode', record.episode_id)"
                >
                  回放
                </a-button>
                <a-button
                  v-else-if="record.import_job_id"
                  size="small"
                  type="link"
                  @click="emit('openImportJob', record.import_job_id)"
                >
                  导入#{{ record.import_job_id }}
                </a-button>
                <a-button
                  v-if="record.id != null && !['imported', 'importing', 'copying'].includes(record.state)"
                  size="small"
                  type="link"
                  :danger="!(record.discarded || record.state === 'discarded')"
                  :loading="recBusyKey === `discard:${record.id}`"
                  :disabled="!mayOperate || !!recBusyKey"
                  @click="toggleDiscard(record)"
                >
                  {{ record.discarded || record.state === 'discarded' ? '恢复' : '标废' }}
                </a-button>
                <a-button
                  v-if="!['imported', 'importing', 'copying'].includes(record.state)"
                  size="small"
                  type="link"
                  :loading="recBusyKey === `unassign:${record.dir}`"
                  :disabled="!mayOperate || !!recBusyKey"
                  @click="unassignRecording(record)"
                >
                  移出
                </a-button>
              </div>
            </template>
            <template #emptyText>
              <EmptyState icon="inbox" title="暂无录制记录" />
            </template>
          </a-table>
        </template>

        <!-- Tab 3：任务日志 -->
        <template v-else>
          <a-spin :spinning="logsLoading">
            <div v-if="logs.length" class="list-i">
              <div v-for="(lg, idx) in logs" :key="lg.id ?? idx" class="li td-log-row">
                <span v-if="fmtTime(lg.created_at || lg.time)" class="mono muted td-log-time">
                  {{ fmtTime(lg.created_at || lg.time) }}
                </span>
                <div class="grow">
                  <div class="row wrap" style="gap:6px">
                    <b v-if="lg.action_label || lg.action">{{ lg.action_label || lg.action }}</b>
                    <span v-if="lg.operator_name || lg.user_name" class="muted" style="font-size:12px">
                      · {{ lg.operator_name || lg.user_name }}
                    </span>
                  </div>
                  <div v-if="lg.message || lg.detail" class="td-log-msg">
                    {{ lg.message || lg.detail }}
                  </div>
                </div>
              </div>
            </div>
            <EmptyState v-else icon="file" title="暂无任务日志" />
          </a-spin>
        </template>
      </div>
    </a-spin>

    <template #footer>
      <div class="td-actions">
        <div v-if="otherTask" class="td-context">
          <span class="cell-ellipsis">当前任务 · {{ otherTask.name }}</span>
          <a-button type="link" size="small" @click="emit('openTask', otherTask.id)">查看当前任务</a-button>
        </div>
        <div v-else-if="blockedReason" class="td-context">{{ blockedReason }}</div>
        <div v-if="detail" class="td-footer">
          <div>
            <a-button
              v-if="canDelete && mayOperate"
              danger
              :loading="actionBusy === 'delete'"
              :disabled="!mayOperate || !!actionBusy"
              @click="doDelete"
            >
              删除草稿
            </a-button>
          </div>
          <div class="row wrap" style="gap:8px;justify-content:flex-end">
            <a-button
              v-if="canEdit && mayOperate"
              @click="emit('edit', detail)"
            >编辑</a-button>
            <a-button
              v-for="act in mayOperate ? detail.actions || [] : []"
              :key="act"
              :type="TASK_ACTION_META[act]?.btnType || 'default'"
              :danger="TASK_ACTION_META[act]?.danger"
              :loading="actionBusy === act"
              :disabled="!!actionBusy || !!control.taskBlock(detail, act)"
              :title="control.taskBlock(detail, act) || undefined"
              @click="doTransition(act)"
            >
              {{ TASK_ACTION_META[act]?.label || act }}
            </a-button>
            <a-button @click="emit('close')">关闭</a-button>
          </div>
        </div>
      </div>
    </template>
  </a-drawer>
</template>

<style scoped>
.td-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.td-title {
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 600;
  color: var(--title);
  line-height: 1.3;
  margin: 2px 0 4px;
}
.td-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.td-context, .td-summary {
  display: flex;
  align-items: center;
  gap: 16px;
  color: var(--muted);
  font-size: 13px;
}
.td-context { margin-bottom: 8px; color: var(--muted); }
.td-summary { flex-wrap: wrap; padding: 0 0 14px; border-bottom: 1px solid var(--line); }
.td-summary b { color: var(--title); font-size: 16px; }
.td-summary .ant-btn { margin-left: auto; }
.td-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.td-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.td-sec-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
  margin: 0;
}
.td-sec-meta {
  font-size: 11.5px;
}
.td-info-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.td-info-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 24px;
}
.td-info-full-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.td-info-full-list.with-divider {
  padding-top: 12px;
  border-top: 1px solid var(--row-line);
}
.td-info-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.td-info-k {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.3;
}
.td-info-v {
  font-size: 13.5px;
  color: var(--text);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.td-info-text {
  white-space: pre-wrap;
}
.td-info-sub {
  margin-left: 6px;
  font-size: 11.5px;
}
.td-env-devs {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--row-line);
}
.td-dev-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 4px 10px;
  flex-wrap: wrap;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-size: 12.5px;
  cursor: default;
}
.td-rec-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.td-log-row {
  align-items: flex-start;
  gap: 14px;
}
.td-log-time {
  width: 140px;
  flex: none;
  font-size: 12px;
}
.td-log-msg {
  font-size: 13px;
  color: var(--text);
  margin-top: 3px;
}
.td-actions { width: 100%; min-width: 0; }
.td-footer {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
@media (max-width: 600px) {
  .td-info-grid {
    grid-template-columns: 1fr;
  }
}
</style>
