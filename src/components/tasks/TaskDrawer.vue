<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import TeleopControlPanel from './TeleopControlPanel.vue'
import {
  ApiError,
  subscribeTeleopRecorded,
  tasksApi,
  type CollectTaskAction,
  type CollectTaskDetail,
  type CollectTaskItem,
  type CollectTaskLogItem,
  type TaskRecordingItem,
  type TeleopMonitorOut,
  type TeleopProcessItem,
} from '@/api'
import { TASK_ST } from '@/constants'
import { TASK_ACTION_META, taskCountSummary, getTaskEnvSnapshot, removeTaskEnvSnapshot } from '@/stores/tasks'
import { useDevices, DV_ST } from '@/stores/devices'
import { useSession } from '@/stores/session'
import { confirmDlg } from '@/composables/confirm'
import { toast } from '@/composables/toast'

const props = defineProps<{
  taskId: number | null
  monitor: TeleopMonitorOut | null
  processes?: TeleopProcessItem[]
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
  refreshMonitor: []
}>()

const session = useSession()
const devicesStore = useDevices()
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

let wsUnsub: (() => void) | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

function stopLiveSync() {
  if (wsUnsub) {
    wsUnsub()
    wsUnsub = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function startLiveSync() {
  stopLiveSync()
  if (!props.taskId) return
  wsUnsub = subscribeTeleopRecorded((ev) => {
    if (ev.task_id === props.taskId) {
      toast(`新录完 1 条：${ev.dir}（${ev.recorded_frames ?? 0} 帧，丢 ${ev.dropped_frames ?? 0} 帧）`)
      loadDetail(true)
      loadRecordings(true)
    }
  })
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && detail.value?.status === 'running') {
      loadRecordings(true)
      loadDetail(true)
    }
  }, 5000)
}

async function loadDetail(silent = false) {
  if (!props.taskId) return
  if (!silent) loading.value = true
  try {
    detail.value = await tasksApi.get(props.taskId)
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载任务详情失败', { type: 'crit' })
  } finally {
    if (!silent) loading.value = false
  }
}

async function loadRecordings(silent = false) {
  if (!props.taskId) return
  if (!silent) recordingsLoading.value = true
  try {
    recordings.value = await tasksApi.getRecordings(props.taskId)
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载任务录制失败', { type: 'warn' })
  } finally {
    if (!silent) recordingsLoading.value = false
  }
}

async function loadLogs(silent = false) {
  if (!props.taskId) return
  if (!silent) logsLoading.value = true
  try {
    logs.value = await tasksApi.getLogs(props.taskId)
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载任务日志失败', { type: 'warn' })
  } finally {
    if (!silent) logsLoading.value = false
  }
}

async function loadAll() {
  if (!props.taskId) return
  await Promise.allSettled([loadDetail(), loadRecordings(), loadLogs()])
}

watch(
  () => props.taskId,
  (id) => {
    if (id !== null) {
      tab.value = 'overview'
      recStateFilter.value = 'all'
      detail.value = null
      recordings.value = []
      logs.value = []
      loadAll()
      startLiveSync()
    } else {
      stopLiveSync()
      detail.value = null
      recordings.value = []
      logs.value = []
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopLiveSync()
})

const canEdit = computed(() => detail.value?.status === 'draft' || detail.value?.status === 'ready')
const canDelete = computed(() => detail.value?.status === 'draft')
const showTeleopControl = computed(() =>
  detail.value?.status === 'running' || detail.value?.status === 'paused',
)

const statusBadge = computed(() => {
  const t = detail.value
  if (!t) return { kind: '' as const, text: '' }
  const def = TASK_ST[t.status]
  return { kind: def?.[0] || '', text: t.status_label || def?.[1] || t.status }
})

const stats = computed(() => {
  const list = recordings.value
  const fromRec = {
    total: list.length,
    importable: list.filter((r) => r.state === 'ready' && r.can_import !== false).length,
    imported: list.filter((r) => r.state === 'imported').length,
    discarded: list.filter((r) => r.state === 'discarded' || r.discarded).length,
  }
  const summary = detail.value ? taskCountSummary(detail.value) : { recorded: 0, imported: 0, ready: 0, target: 0 }
  return {
    total: fromRec.total || summary.recorded,
    importable: fromRec.importable,
    imported: fromRec.imported || summary.imported,
    discarded: fromRec.discarded || (detail.value?.discarded_count ?? 0),
    target: summary.target,
  }
})

const progressPct = computed(() => {
  if (!stats.value.target) return 0
  return Math.min(100, Math.round((stats.value.total / stats.value.target) * 100))
})

const filteredRecordings = computed(() => {
  if (recStateFilter.value === 'all') return recordings.value
  if (recStateFilter.value === 'discarded') {
    return recordings.value.filter((r) => r.state === 'discarded' || r.discarded)
  }
  return recordings.value.filter((r) => r.state === recStateFilter.value)
})

function recStateKind(state: string): 'good' | 'warn' | 'crit' | 'info' | '' {
  if (state === 'ready' || state === 'imported') return 'good'
  if (state === 'importing') return 'info'
  if (state === 'discarded') return 'warn'
  if (state === 'incomplete' || state === 'missing') return 'crit'
  return ''
}

function fmtDur(s?: number | null): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—'
  return `${s.toFixed(1)} s`
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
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

  actionBusy.value = action
  try {
    const updated = await tasksApi.transition(detail.value.id, action)
    detail.value = updated
    toast(`已执行：${meta?.label || action}`)
    emit('changed')
    loadLogs(true)
  } catch (err: any) {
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
      return {
        key: String(id),
        label: `${live.name} (${live.id})`,
        kind: DV_ST[live.st]?.[0] || '',
        statusText: DV_ST[live.st]?.[1] || live.st,
      }
    }
    return {
      key: String(id),
      label: snap.deviceLabels[idx] || `设备 #${id}`,
      kind: '',
      statusText: '',
    }
  })
})

async function doDelete() {
  if (!detail.value || !mayOperate.value || actionBusy.value) return
  const ok = await confirmDlg({
    title: `删除草稿「${detail.value.name}」？`,
    msg: '草稿删除后无法恢复。',
    ok: '确认删除',
    danger: true,
  })
  if (!ok) return
  actionBusy.value = 'delete'
  try {
    await tasksApi.remove(detail.value.id)
    removeTaskEnvSnapshot(detail.value.id)
    toast('草稿已删除')
    emit('changed')
    emit('close')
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
    const tip =
      res.remaining > 0
        ? `已创建导入任务 #${res.import_id}（本次 ${res.recording_count} 条，尚余 ${res.remaining} 条可继续导入）`
        : `已创建导入任务 #${res.import_id}（共 ${res.recording_count} 条），正在进入校验`
    toast(tip)
    await Promise.allSettled([loadDetail(true), loadRecordings(true), loadLogs(true)])
    emit('changed')
    emit('openImportJob', res.import_id)
  } catch (err: any) {
    toast(err?.message || '提交导入失败', { type: 'crit' })
  } finally {
    actionBusy.value = null
  }
}

async function toggleDiscard(rec: TaskRecordingItem) {
  if (!mayOperate.value || rec.id == null) return
  const next = !(rec.discarded || rec.state === 'discarded')
  recBusyKey.value = `discard:${rec.id}`
  try {
    await tasksApi.discardRecording(rec.id, next)
    toast(next ? '已标为废品' : '已取消废品标记')
    await Promise.allSettled([loadRecordings(true), loadDetail(true)])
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
    await Promise.allSettled([loadRecordings(true), loadDetail(true)])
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
    :width="'min(820px, 95vw)'"
    :closable="false"
    :body-style="{ padding: '16px 22px 24px' }"
    :header-style="{ padding: '16px 22px 0', borderBottom: 0 }"
    destroy-on-close
    @close="emit('close')"
  >
    <template #title>
      <div v-if="detail" class="td-head">
        <div class="row between" style="align-items:center">
          <div class="row" style="gap:8px;align-items:center">
            <span class="mono">{{ detail.code || `#${detail.id}` }}</span>
            <StatusBadge :kind="statusBadge.kind" :text="statusBadge.text" />
          </div>
          <div class="row" style="gap:6px">
            <a-button
              v-if="canEdit && mayOperate"
              size="small"
              @click="emit('edit', detail)"
            >
              <AppIcon name="pencil" size="sm" />编辑
            </a-button>
            <button type="button" class="icon-btn" aria-label="关闭" @click="emit('close')">
              <AppIcon name="x" />
            </button>
          </div>
        </div>
        <div>
          <h2 style="font-size:19px;font-weight:600">{{ detail.name }}</h2>
          <p class="muted" style="margin-top:2px;font-weight:400;font-size:13px">
            {{ detail.scene_name || `场景 #${detail.scene_id}` }}
            <template v-if="detail.spec"> · 规格 {{ detail.spec }}</template>
            <template v-if="detail.dataset_name"> · {{ detail.dataset_name }}</template>
            <template v-if="detail.operator_name"> · {{ detail.operator_name }}</template>
          </p>
        </div>
        <a-tabs v-model:active-key="tab" :tab-bar-style="{ marginBottom: 0 }">
          <a-tab-pane key="overview" tab="概览与执行" />
          <a-tab-pane key="recordings" :tab="`录制记录 (${recordings.length})`" />
          <a-tab-pane key="logs" :tab="`任务日志 (${logs.length})`" />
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
        <!-- Tab 1：概览与执行 -->
        <template v-if="tab === 'overview'">
          <div class="td-stats-card">
            <div class="td-kpi-row">
              <div>
                <span class="muted">已录制</span>
                <b class="num">{{ stats.total }}<small v-if="stats.target"> / {{ stats.target }}</small></b>
              </div>
              <div>
                <span class="muted">可导入</span>
                <b class="num" style="color:var(--accent-text)">{{ stats.importable }}</b>
              </div>
              <div>
                <span class="muted">已入库</span>
                <b class="num" style="color:var(--good)">{{ stats.imported }}</b>
              </div>
              <div>
                <span class="muted">废品</span>
                <b class="num" :style="stats.discarded ? 'color:var(--warn)' : ''">{{ stats.discarded }}</b>
              </div>
            </div>
            <a-progress v-if="stats.target > 0" :percent="progressPct" size="small" style="margin-top:8px" />
          </div>

          <div v-if="showTeleopControl" class="td-ctrl-wrap">
            <div class="muted" style="font-size:12px;margin-bottom:6px">
              任务状态动作只修改任务本身，不会自动启停设备；设备与录制控制请在下方操作。
            </div>
            <TeleopControlPanel
              :monitor="monitor"
              :processes="processes"
              :running-task="detail.status === 'running' ? detail : runningTask"
              compact
              @refresh-monitor="emit('refreshMonitor')"
              @controlled="() => { loadRecordings(true); loadDetail(true) }"
              @open-task="(id) => emit('openTask', id)"
            />
          </div>

          <dl class="kv">
            <dt>采集场景</dt><dd>{{ detail.scene_name || `#${detail.scene_id}` }}</dd>
            <template v-if="envSnapshot">
              <dt>采集方式</dt><dd>{{ envSnapshot.mode === 'vr' ? 'VR 遥操作' : 'UMI 手持' }}</dd>
              <dt>采集工位</dt><dd>{{ envSnapshot.stationName || (envSnapshot.stationId != null ? `工位 #${envSnapshot.stationId}` : '—') }}</dd>
              <dt>关联设备</dt>
              <dd>
                <div v-if="envDeviceTags.length" class="row wrap" style="gap:6px">
                  <span v-for="t in envDeviceTags" :key="t.key" class="tag" style="gap:5px">
                    <span v-if="t.kind" class="dot-s" :class="t.kind" :title="t.statusText" />
                    {{ t.label }}
                  </span>
                </div>
                <span v-else class="muted">未记录台账设备</span>
              </dd>
              <dt>采前自检</dt><dd class="mono">{{ envSnapshot.checkedAt || '—' }}</dd>
            </template>
            <dt>工件规格</dt><dd>{{ detail.spec || '—' }}</dd>
            <dt>目标数据集</dt>
            <dd>
              {{ detail.dataset_name || (detail.dataset_id ? `#${detail.dataset_id}` : '—') }}
              <span v-if="detail.dataset_code" class="muted mono" style="margin-left:6px">{{ detail.dataset_code }}</span>
            </dd>
            <dt>操作员</dt><dd>{{ detail.operator_name || '—' }}</dd>
            <dt>目标条数</dt><dd class="num">{{ detail.target_count ?? '—' }}</dd>
            <dt>语言指令</dt><dd>{{ detail.lang_instruction || '—' }}</dd>
            <dt>备注</dt><dd>{{ detail.note || '—' }}</dd>
            <dt>创建时间</dt><dd class="mono">{{ fmtTime(detail.created_at) }}</dd>
            <dt>最近更新</dt><dd class="mono">{{ fmtTime(detail.updated_at) }}</dd>
          </dl>
        </template>

        <!-- Tab 2：录制记录 -->
        <template v-else-if="tab === 'recordings'">
          <div class="td-rec-bar">
            <div class="row wrap" style="gap:8px">
              <a-select
                v-model:value="recStateFilter"
                size="small"
                style="width:130px"
                :options="[
                  { value: 'all', label: '全部状态' },
                  { value: 'ready', label: '可导入' },
                  { value: 'imported', label: '已入库' },
                  { value: 'importing', label: '导入中' },
                  { value: 'discarded', label: '废品' },
                  { value: 'incomplete', label: '不完整' },
                  { value: 'missing', label: '缺失' },
                ]"
              />
              <a-button size="small" @click="emit('openUnassigned', detail.id)">
                认领未归属
              </a-button>
              <a-button size="small" :loading="recordingsLoading" @click="loadRecordings()">
                <AppIcon name="refresh" size="sm" />
              </a-button>
            </div>
            <a-button
              size="small"
              type="primary"
              :loading="actionBusy === 'import'"
              :disabled="!mayOperate || stats.importable === 0 || !!actionBusy"
              @click="doImportRecordings"
            >
              导入可导入录制 ({{ stats.importable }})
            </a-button>
          </div>

          <a-table
            size="small"
            row-key="dir"
            :loading="recordingsLoading"
            :columns="recCols"
            :data-source="filteredRecordings"
            :pagination="{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: false, showTotal: (n: number) => `共 ${n} 条` }"
          >
            <template #bodyCell="{ column, record }">
              <div v-if="column.key === 'dir'" class="cell-main">
                <span class="mono" :title="record.dir">{{ record.dir }}</span>
                <small class="muted">{{ fmtTime(record.recorded_at || record.created_at) }}</small>
              </div>
              <StatusBadge
                v-else-if="column.key === 'state'"
                :kind="recStateKind(record.state)"
                :text="record.state_label || record.state"
              />
              <template v-else-if="column.key === 'quality'">
                <a-tooltip v-if="record.quality" :title="record.quality.text || undefined">
                  <StatusBadge
                    :kind="record.quality.passed ? 'good' : 'crit'"
                    :text="record.quality.passed ? '通过' : '未通过'"
                  />
                </a-tooltip>
                <span v-else class="muted">待质检</span>
              </template>
              <span v-else-if="column.key === 'frames'" class="mono">
                {{ record.frames ?? '—' }}
                <span :style="record.dropped_frames && record.dropped_frames > 0 ? 'color:var(--warn);font-weight:600' : 'color:var(--muted)'">
                  / {{ record.dropped_frames ?? 0 }}
                </span>
              </span>
              <span v-else-if="column.key === 'duration'" class="mono">{{ fmtDur(record.duration_s) }}</span>
              <span v-else-if="column.key === 'started_from'" class="tag">
                {{ record.started_from === 'onsite' ? '现场' : record.started_from === 'platform' ? '平台' : (record.started_from || '—') }}
              </span>
              <div v-else-if="column.key === 'act'" class="row" style="gap:2px;justify-content:center;flex-wrap:wrap">
                <a-button
                  v-if="record.episode_id"
                  size="small"
                  type="link"
                  style="padding:0 4px"
                  @click="emit('openEpisode', record.episode_id)"
                >
                  回放
                </a-button>
                <a-button
                  v-else-if="record.import_job_id"
                  size="small"
                  type="link"
                  style="padding:0 4px"
                  @click="emit('openImportJob', record.import_job_id)"
                >
                  导入#{{ record.import_job_id }}
                </a-button>
                <a-button
                  v-if="record.id != null && record.state !== 'imported' && record.state !== 'importing'"
                  size="small"
                  type="link"
                  :danger="!(record.discarded || record.state === 'discarded')"
                  :loading="recBusyKey === `discard:${record.id}`"
                  :disabled="!mayOperate"
                  style="padding:0 4px"
                  @click="toggleDiscard(record)"
                >
                  {{ record.discarded || record.state === 'discarded' ? '恢复' : '标废' }}
                </a-button>
                <a-button
                  v-if="record.state !== 'imported' && record.state !== 'importing'"
                  size="small"
                  type="link"
                  :loading="recBusyKey === `unassign:${record.dir}`"
                  :disabled="!mayOperate"
                  style="padding:0 4px"
                  @click="unassignRecording(record)"
                >
                  移出
                </a-button>
              </div>
            </template>
            <template #emptyText>
              <EmptyState icon="inbox" title="暂无任务录制" desc="任务处于「采集中」时，平台或现场录完的数据会自动归属到此任务" />
            </template>
          </a-table>
        </template>

        <!-- Tab 3：任务日志 -->
        <template v-else>
          <a-spin :spinning="logsLoading">
            <div v-if="logs.length" class="list-i">
              <div v-for="(lg, idx) in logs" :key="lg.id ?? idx" class="li" style="align-items:flex-start;gap:12px">
                <span class="mono muted" style="width:136px;flex:none;font-size:12px">
                  {{ fmtTime(lg.created_at || lg.time) }}
                </span>
                <div class="grow">
                  <div class="row wrap" style="gap:6px">
                    <b v-if="lg.action_label || lg.action">{{ lg.action_label || lg.action }}</b>
                    <span v-if="lg.operator_name || lg.user_name" class="muted" style="font-size:12px">
                      · {{ lg.operator_name || lg.user_name }}
                    </span>
                  </div>
                  <div v-if="lg.message || lg.detail" style="font-size:13px;margin-top:2px">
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
      <div v-if="detail" class="td-footer">
        <div>
          <a-button
            v-if="canDelete"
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
            v-for="act in detail.actions || []"
            :key="act"
            :type="TASK_ACTION_META[act]?.btnType || 'default'"
            :danger="TASK_ACTION_META[act]?.danger"
            :loading="actionBusy === act"
            :disabled="!mayOperate || !!actionBusy"
            @click="doTransition(act)"
          >
            {{ TASK_ACTION_META[act]?.label || act }}
          </a-button>
          <a-button @click="emit('close')">关闭</a-button>
        </div>
      </div>
    </template>
  </a-drawer>
</template>

<style scoped>
.td-head {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
}
.td-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.td-stats-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 12px 14px;
}
.td-kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.td-kpi-row > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}
.td-kpi-row b {
  font-size: 20px;
  line-height: 1.2;
}
.td-kpi-row small {
  font-size: 12.5px;
  font-weight: 400;
  color: var(--muted);
}
.td-rec-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.td-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
</style>
