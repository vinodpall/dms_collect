<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import TaskDrawer from '@/components/tasks/TaskDrawer.vue'
import TaskWizard from '@/components/tasks/TaskWizard.vue'
import UnassignedRecordingsDrawer from '@/components/tasks/UnassignedRecordingsDrawer.vue'
import TeleopControlPanel from '@/components/tasks/TeleopControlPanel.vue'
import ImportDialog from '@/components/tasks/ImportDialog.vue'
import EpisodeDrawer from '@/components/tasks/EpisodeDrawer.vue'
import { NO_PERM, TASK_ST, type TaskStatus } from '@/constants'
import {
  ApiError,
  episodesApi,
  importsApi,
  subscribeTeleopRecorded,
  teleopApi,
  type CollectTaskAction,
  type CollectTaskItem,
  type EpisodeListItem,
  type ImportJobListItem,
  type ImportKind,
  type ImportStatus,
  type TeleopMonitorOut,
  type TeleopProcessItem,
} from '@/api'
import { TASK_ACTION_META, taskCountSummary, useTasks } from '@/stores/tasks'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'
import { toast } from '@/composables/toast'
import { confirmDlg } from '@/composables/confirm'

const route = useRoute()
const tasksStore = useTasks()
const dict = useDict()
const session = useSession()
const ui = useUi()
const mayEdit = computed(() => session.can('tasks'))
const dis = computed(() => (mayEdit.value ? undefined : NO_PERM))

/* ---------- Tab 切换与抽屉状态 ---------- */
type MainTab = 'tasks' | 'hist' | 'imports'
const parseTab = (raw: unknown): MainTab =>
  raw === 'hist' || raw === 'imports' || raw === 'tasks' ? raw : 'tasks'
const tab = ref<MainTab>(parseTab(route.query.tab))

watch(
  () => route.query.tab,
  (v) => {
    if (v === 'hist' || v === 'imports' || v === 'tasks') {
      tab.value = v
    }
  },
)

const localUploadOpen = ref(false)
const serverImportOpen = ref(false)
const activeImportJobId = ref<number | null>(null)
const activeEpisodeId = ref<number | null>(null)
const editingTask = ref<CollectTaskItem | null>(null)
const unassignedOpen = ref(false)
const unassignedDefaultTaskId = ref<number | null>(null)

function openCreateTask() {
  editingTask.value = null
  ui.wizardOpen = true
}
function openEditTask(t: CollectTaskItem) {
  editingTask.value = t
  ui.wizardOpen = true
}
function openUnassigned(defaultTaskId?: number | null) {
  unassignedDefaultTaskId.value = defaultTaskId ?? tasksStore.runningTask?.id ?? null
  unassignedOpen.value = true
}
function openLocalUploadDrawer() {
  serverImportOpen.value = false
  activeImportJobId.value = null
  localUploadOpen.value = true
}
function openServerImportDrawer() {
  localUploadOpen.value = false
  activeImportJobId.value = null
  serverImportOpen.value = true
}
function openImportJob(id: number) {
  localUploadOpen.value = false
  serverImportOpen.value = false
  activeImportJobId.value = id
}

/* ---------- 遥操作实时状态轮询 & WS ---------- */
const teleopMonitor = ref<TeleopMonitorOut | null>(null)
const teleopProcesses = ref<TeleopProcessItem[]>([])
let monitorTimer: ReturnType<typeof setInterval> | null = null
let wsUnsub: (() => void) | null = null

async function fetchTeleopMonitor() {
  await Promise.allSettled([
    teleopApi
      .getMonitor()
      .then((res) => {
        teleopMonitor.value = res
      })
      .catch(() => {
        /* keep last state on transient errors */
      }),
    teleopApi
      .getProcesses()
      .then((res) => {
        if (Array.isArray(res)) teleopProcesses.value = res
      })
      .catch(() => {
        /* keep last state on transient errors */
      }),
  ])
}

/* ---------- Tab 1：采集任务（对接 /collect/tasks） ---------- */
const STATUS_KEYS: TaskStatus[] = ['running', 'ready', 'paused', 'draft', 'done', 'cancel']
const taskQuery = reactive({
  status: 'all' as 'all' | TaskStatus,
  sceneId: 'all' as 'all' | number,
  keyword: '',
  sort: 'updated_at',
  page: 1,
  size: 10,
})
const rowActionBusy = ref<string | null>(null)

const taskSceneOpts = computed(() => [
  { value: 'all', label: '全部场景' },
  ...(dict.scenes || []).map((s) => ({ value: s.id, label: s.short_name || s.name })),
])

const TASK_STATUS_OPTS = [
  { value: 'all', label: '全部状态' },
  ...STATUS_KEYS.map((k) => ({ value: k, label: TASK_ST[k][1] })),
]

async function fetchTasks(silent = false) {
  try {
    await tasksStore.fetchList({
      status: taskQuery.status === 'all' ? undefined : taskQuery.status,
      scene_id: taskQuery.sceneId === 'all' ? undefined : taskQuery.sceneId,
      keyword: taskQuery.keyword.trim() || undefined,
      sort: taskQuery.sort || undefined,
      page: taskQuery.page,
      size: taskQuery.size,
    })
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载采集任务失败', { type: 'warn' })
  }
}

async function refreshTaskArea() {
  await Promise.allSettled([
    fetchTasks(true),
    tasksStore.fetchRunningTask(),
    tasksStore.fetchUnassigned(),
  ])
}

watch(
  () => [taskQuery.status, taskQuery.sceneId],
  () => {
    taskQuery.page = 1
    if (tab.value === 'tasks') fetchTasks()
  },
)

let taskSearchTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => taskQuery.keyword,
  () => {
    if (taskSearchTimer) clearTimeout(taskSearchTimer)
    taskSearchTimer = setTimeout(() => {
      taskQuery.page = 1
      if (tab.value === 'tasks') fetchTasks()
    }, 280)
  },
)

function onTaskTableChange(p: { current?: number }) {
  taskQuery.page = p.current ?? 1
  fetchTasks()
}

function handleImportMenu(info: { key: string | number }) {
  if (!mayEdit.value) return
  if (info.key === 'local') openLocalUploadDrawer()
  else if (info.key === 'server') openServerImportDrawer()
}

function taskPct(record: CollectTaskItem): number {
  const s = taskCountSummary(record)
  if (!s.target) return 0
  return Math.min(100, Math.round((s.recorded / s.target) * 100))
}

const taskCols = [
  { title: '任务', key: 'name', width: 250, ellipsis: true },
  { title: '场景 / 数据集', key: 'scene', width: 220, ellipsis: true },
  { title: '操作员', key: 'operator', width: 104, ellipsis: true },
  { title: '采集进度', key: 'progress', width: 168 },
  { title: '状态', key: 'status', width: 100, align: 'center' as const },
  { title: '更新时间', key: 'updated_at', width: 146, ellipsis: true },
  { title: '操作', key: 'act', width: 148, align: 'center' as const },
]

const taskCustomRow = (r: CollectTaskItem) => ({
  class: 'row-click',
  onClick: () => {
    ui.taskDrawerId = r.id
  },
})

function quickAction(r: CollectTaskItem): CollectTaskAction | null {
  const acts = r.actions || []
  const priority: CollectTaskAction[] = ['start', 'resume', 'submit', 'pause']
  return priority.find((a) => acts.includes(a)) ?? null
}

async function runQuickAction(r: CollectTaskItem, action: CollectTaskAction) {
  if (!mayEdit.value || rowActionBusy.value) return
  rowActionBusy.value = `${r.id}:${action}`
  try {
    await tasksStore.transitionTask(r.id, action)
    toast(`任务 #${r.id} 已执行：${TASK_ACTION_META[action]?.label || action}`)
    await refreshTaskArea()
  } catch (err: any) {
    const code = err instanceof ApiError ? err.code : -1
    if (code === 40902) {
      const src = err?.data?.task || err?.data
      const occId = Number(src?.id ?? src?.task_id)
      const occName = [src?.code ?? src?.task_code, src?.name ?? src?.task_name].filter(Boolean).join(' · ')
      if (Number.isFinite(occId) && occId > 0) {
        const go = await confirmDlg({
          title: '已有任务正在采集中',
          msg: `当前被「${occName || `任务 #${occId}`}」占用，同一时间只能有一个采集中任务。是否查看占用任务？`,
          ok: '查看占用任务',
        })
        if (go) ui.taskDrawerId = occId
      } else {
        toast(err?.message || '已有其他任务在采集中', { type: 'warn' })
      }
    } else if (code === 40901) {
      toast(err?.message || '当前正在录制中，请先停止录制后再操作', { type: 'warn' })
    } else {
      toast(err?.message || '操作失败', { type: 'crit' })
    }
  } finally {
    rowActionBusy.value = null
  }
}

function onTaskSaved(saved: CollectTaskItem, autoStarted: boolean) {
  refreshTaskArea()
  fetchTeleopMonitor()
  if (autoStarted) {
    ui.taskDrawerId = saved.id
  } else if (!editingTask.value) {
    toast(`任务「${saved.name}」已创建`, { action: '查看', onAction: () => (ui.taskDrawerId = saved.id) })
  }
  editingTask.value = null
}

function clearTaskFilters() {
  taskQuery.status = 'all'
  taskQuery.sceneId = 'all'
  taskQuery.keyword = ''
}

/* ---------- Tab 2：采集历史（对接 GET /api/v1/episodes） ---------- */
const epQuery = reactive({
  keyword: '',
  source: 'all' as string,
  sceneId: 'all' as 'all' | number,
  verdict: 'all' as string,
  page: 1,
  size: 10,
})
const epLoading = ref(false)
const epItems = ref<EpisodeListItem[]>([])
const epTotal = ref(0)

const EP_SOURCE_LABELS: Record<string, string> = {
  vr: 'VR 遥操作',
  umi: 'UMI 手持',
  video: '历史视频',
  lerobot: 'LeRobot 导入',
}
const EP_SRC_OPTS = [
  { value: 'all', label: '全部来源' },
  { value: 'vr', label: 'VR 遥操作' },
  { value: 'umi', label: 'UMI 手持' },
  { value: 'lerobot', label: 'LeRobot 导入' },
]
const EP_SCENE_OPTS = computed(() => [
  { value: 'all', label: '全部场景' },
  ...(dict.scenes || []).map((s) => ({ value: s.id, label: s.short_name || s.name })),
])
const EP_VERDICT_OPTS = [
  { value: 'all', label: '全部校验结论' },
  { value: 'ok', label: '通过' },
  { value: 'warn', label: '警告' },
  { value: 'fail', label: '不通过' },
]

function epVerdictBadge(v: EpisodeListItem['verdict']): { kind: 'good' | 'warn' | 'crit' | 'muted'; text: string } {
  if (v === 'ok') return { kind: 'good', text: '通过' }
  if (v === 'warn') return { kind: 'warn', text: '警告' }
  if (v === 'fail') return { kind: 'crit', text: '不通过' }
  return { kind: 'muted', text: '未校验' }
}

function fmtDurMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return ''
  return `${(ms / 1000).toFixed(1)} s`
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return ''
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 16)
}

async function fetchEpisodes() {
  epLoading.value = true
  try {
    const res = await episodesApi.list({
      page: epQuery.page,
      size: epQuery.size,
      keyword: epQuery.keyword.trim() || undefined,
      source: epQuery.source === 'all' ? undefined : epQuery.source,
      scene_id: epQuery.sceneId === 'all' ? undefined : epQuery.sceneId,
      verdict: epQuery.verdict === 'all' ? undefined : epQuery.verdict,
    })
    epItems.value = Array.isArray(res?.items) ? res.items : []
    epTotal.value = res?.total ?? epItems.value.length
  } catch (err: any) {
    epItems.value = []
    epTotal.value = 0
    toast(err?.message || '加载采集历史失败', { type: 'warn' })
  } finally {
    epLoading.value = false
  }
}

let epSearchTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [epQuery.source, epQuery.sceneId, epQuery.verdict],
  () => {
    epQuery.page = 1
    if (tab.value === 'hist') fetchEpisodes()
  },
)
watch(
  () => epQuery.keyword,
  () => {
    if (epSearchTimer) clearTimeout(epSearchTimer)
    epSearchTimer = setTimeout(() => {
      epQuery.page = 1
      if (tab.value === 'hist') fetchEpisodes()
    }, 280)
  },
)

function onEpTableChange(p: { current?: number }) {
  epQuery.page = p.current ?? 1
  fetchEpisodes()
}

const epCustomRow = (r: EpisodeListItem) => ({
  class: 'row-click',
  onClick: () => {
    activeEpisodeId.value = r.id
  },
})

const histCols = [
  { title: '封面', key: 'thumb', width: 68, align: 'center' as const },
  { title: '文件名', key: 'file_name', ellipsis: true },
  { title: '来源', key: 'source', width: 98, ellipsis: true },
  { title: '场景', key: 'scene_name', ellipsis: true },
  { title: '数据集', key: 'dataset_name', ellipsis: true },
  { title: '时长', key: 'duration_ms', width: 84, align: 'right' as const },
  { title: '体量', key: 'size_bytes', width: 96, align: 'right' as const },
  { title: '校验结论', key: 'verdict', width: 92, align: 'center' as const },
  { title: '录制时间', key: 'recorded_at', width: 138, ellipsis: true },
  { title: '操作', key: 'act', width: 86, align: 'center' as const },
]

/* ---------- Tab 3：导入记录（对接 GET /api/v1/collect/imports） ---------- */
const impQuery = reactive({
  kind: 'all' as 'all' | ImportKind,
  status: 'all' as 'all' | ImportStatus,
  mine: false,
  page: 1,
  size: 10,
})
const impLoading = ref(false)
const impItems = ref<ImportJobListItem[]>([])
const impTotal = ref(0)

const IMP_KIND_OPTS = [
  { value: 'all', label: '全部导入方式' },
  { value: 'teleop', label: '遥操作目录' },
  { value: 'umi', label: 'UMI 手持' },
  { value: 'video', label: '历史视频' },
]

function impKindLabel(r: ImportJobListItem): string {
  if (r.kind === 'teleop') return '遥操作目录导入'
  if (r.kind === 'video') return '历史视频导入'
  return r.origin === 'server' ? '服务器目录导入' : '本地目录上传'
}

const IMP_STATUS_MAP: Record<ImportStatus, ['good' | 'warn' | 'crit' | 'accent' | 'muted', string]> = {
  uploading: ['accent', '上传中'],
  validating: ['accent', '校验中'],
  validated: ['warn', '待确认'],
  confirmed: ['good', '已入库'],
  failed: ['crit', '失败'],
  canceled: ['muted', '已放弃'],
}
const IMP_STATUS_OPTS = [
  { value: 'all', label: '全部状态' },
  { value: 'uploading', label: '上传中' },
  { value: 'validating', label: '校验中' },
  { value: 'validated', label: '待确认' },
  { value: 'confirmed', label: '已入库' },
  { value: 'failed', label: '失败' },
  { value: 'canceled', label: '已放弃' },
]

async function fetchImportJobs() {
  impLoading.value = true
  try {
    const res = await importsApi.list({
      page: impQuery.page,
      size: impQuery.size,
      kind: impQuery.kind === 'all' ? undefined : impQuery.kind,
      status: impQuery.status === 'all' ? undefined : impQuery.status,
      mine: impQuery.mine ? true : undefined,
    })
    impItems.value = Array.isArray(res?.items) ? res.items : []
    impTotal.value = res?.total ?? impItems.value.length
  } catch (err: any) {
    impItems.value = []
    impTotal.value = 0
    toast(err?.message || '加载导入记录失败', { type: 'warn' })
  } finally {
    impLoading.value = false
  }
}

watch(
  () => [impQuery.kind, impQuery.status, impQuery.mine],
  () => {
    impQuery.page = 1
    if (tab.value === 'imports') fetchImportJobs()
  },
)

function onImpTableChange(p: { current?: number }) {
  impQuery.page = p.current ?? 1
  fetchImportJobs()
}

const impCustomRow = (r: ImportJobListItem) => ({
  class: 'row-click',
  onClick: () => openImportJob(r.id),
})

const impCols = [
  { title: '导入编号', key: 'id', width: 88 },
  { title: '导入方式', key: 'kind', width: 136, ellipsis: true },
  { title: '状态', key: 'status', width: 92, align: 'center' as const },
  { title: '进度', key: 'progress', ellipsis: true },
  { title: '文件数 / 体量', key: 'size', width: 136, ellipsis: true },
  { title: '校验 / 入库', key: 'summary', ellipsis: true },
  { title: '创建时间', key: 'created_at', width: 140, ellipsis: true },
  { title: '操作', key: 'act', width: 84, align: 'center' as const },
]

watch(tab, (v) => {
  if (v === 'tasks') refreshTaskArea()
  else if (v === 'hist') fetchEpisodes()
  else if (v === 'imports') fetchImportJobs()
})

function onImportChanged() {
  if (tab.value === 'hist') fetchEpisodes()
  if (tab.value === 'imports') fetchImportJobs()
  if (tab.value === 'tasks') refreshTaskArea()
}

onMounted(() => {
  if (!dict.scenes.length) {
    dict.fetchAll()
  }
  refreshTaskArea()
  if (tab.value === 'hist') fetchEpisodes()
  else if (tab.value === 'imports') fetchImportJobs()
  fetchTeleopMonitor()

  monitorTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && (tab.value === 'tasks' || ui.taskDrawerId !== null)) {
      fetchTeleopMonitor()
    }
  }, 2500)

  wsUnsub = subscribeTeleopRecorded((ev) => {
    if (!ev.task_id) {
      toast(`收到新未归属录制：${ev.dir}（${ev.recorded_frames ?? 0} 帧）`)
    }
    refreshTaskArea()
  })
})

onBeforeUnmount(() => {
  if (monitorTimer) clearInterval(monitorTimer)
  if (wsUnsub) wsUnsub()
  if (taskSearchTimer) clearTimeout(taskSearchTimer)
  if (epSearchTimer) clearTimeout(epSearchTimer)
})

const showActiveControlBar = computed(() =>
  Boolean(
    tasksStore.runningTask ||
    teleopMonitor.value?.online ||
    teleopMonitor.value?.control_enabled ||
    teleopMonitor.value?.gateway_ok === false ||
    teleopProcesses.value.some((p) => p.running),
  ),
)
</script>

<template>
  <PageHead title="采集任务">
    <template #desc>
      <div style="margin-top:10px">
        <div class="cyber-tabs" role="tablist" aria-label="视图切换">
          <button
            type="button"
            role="tab"
            class="cyber-tab-item"
            :class="{ active: tab === 'tasks' }"
            :aria-selected="tab === 'tasks'"
            @click="tab = 'tasks'"
          >
            <AppIcon name="task" size="sm" />
            <span>采集任务</span>
          </button>
          <button
            type="button"
            role="tab"
            class="cyber-tab-item"
            :class="{ active: tab === 'hist' }"
            :aria-selected="tab === 'hist'"
            @click="tab = 'hist'"
          >
            <AppIcon name="clock" size="sm" />
            <span>采集历史</span>
          </button>
          <button
            type="button"
            role="tab"
            class="cyber-tab-item"
            :class="{ active: tab === 'imports' }"
            :aria-selected="tab === 'imports'"
            @click="tab = 'imports'"
          >
            <AppIcon name="download" size="sm" />
            <span>导入记录</span>
          </button>
        </div>
      </div>
    </template>

    <a-dropdown :trigger="['click']" placement="bottomRight" :disabled="!mayEdit">
      <a-button :disabled="!mayEdit" :title="dis">
        <AppIcon name="download" size="sm" />离线导入<AppIcon name="down" size="sm" />
      </a-button>
      <template #overlay>
        <a-menu @click="handleImportMenu">
          <a-menu-item key="local">
            <AppIcon name="layers" size="sm" />本地目录上传
          </a-menu-item>
          <a-menu-item key="server">
            <AppIcon name="drive" size="sm" />服务器目录导入
          </a-menu-item>
        </a-menu>
      </template>
    </a-dropdown>

    <a-button type="primary" :disabled="!mayEdit" :title="dis" @click="openCreateTask">
      <AppIcon name="plus" size="sm" />新建任务
    </a-button>
  </PageHead>

  <!-- TAB 1：采集任务 -->
  <template v-if="tab === 'tasks'">
    <div v-if="showActiveControlBar" class="tk-live-wrap">
      <TeleopControlPanel
        :monitor="teleopMonitor"
        :processes="teleopProcesses"
        :running-task="tasksStore.runningTask"
        @refresh-monitor="fetchTeleopMonitor"
        @controlled="refreshTaskArea"
        @open-task="(id) => (ui.taskDrawerId = id)"
      />
    </div>

    <div class="card">
      <div class="toolbar">
        <a-select v-model:value="taskQuery.status" style="width:128px" aria-label="状态" :options="TASK_STATUS_OPTS" />
        <a-select v-model:value="taskQuery.sceneId" style="width:156px" aria-label="场景" :options="taskSceneOpts" />
        <a-input
          v-model:value="taskQuery.keyword"
          class="grow"
          allow-clear
          placeholder="搜索任务名称或编号"
          aria-label="搜索任务"
        >
          <template #prefix><AppIcon name="search" /></template>
        </a-input>
        <a-button
          v-if="tasksStore.unassigned.length > 0"
          @click="openUnassigned()"
        >
          <AppIcon name="inbox" size="sm" />
          未归属录制
          <span class="tk-unassigned-cnt num">{{ tasksStore.unassigned.length }}</span>
        </a-button>
      </div>

      <a-table
        row-key="id"
        size="middle"
        :loading="tasksStore.loading"
        :columns="taskCols"
        :data-source="tasksStore.items"
        :custom-row="taskCustomRow"
        :pagination="{
          current: taskQuery.page,
          pageSize: taskQuery.size,
          total: tasksStore.total,
          showSizeChanger: false,
          hideOnSinglePage: false,
          showTotal: (n: number) => `共 ${n} 个任务`,
        }"
        @change="onTaskTableChange as never"
      >
        <template #bodyCell="{ column, record }">
          <div v-if="column.key === 'name'" class="cell-main tk-name-cell">
            <b class="tk-task-title cell-ellipsis" :title="record.name">{{ record.name }}</b>
            <small class="mono muted cell-ellipsis">
              {{ record.code || `#${record.id}` }}<template v-if="record.spec"> · 规格 {{ record.spec }}</template>
            </small>
          </div>

          <div v-else-if="column.key === 'scene'" class="cell-main">
            <span class="cell-ellipsis" :title="record.scene_name || ''">{{ record.scene_name || `场景 #${record.scene_id}` }}</span>
            <small
              v-if="record.dataset_name || record.dataset_id"
              class="muted cell-ellipsis"
              :title="record.dataset_name || ''"
            >
              {{ record.dataset_name || `数据集 #${record.dataset_id}` }}
            </small>
          </div>

          <span v-else-if="column.key === 'operator'" class="cell-ellipsis">
            {{ record.operator_name || '' }}
          </span>

          <div v-else-if="column.key === 'progress'" class="tk-prog-cell">
            <div class="tk-prog-top">
              <span class="num">
                <b class="tk-prog-num">{{ taskCountSummary(record).recorded }}</b>
                <span v-if="taskCountSummary(record).target" class="muted"> / {{ taskCountSummary(record).target }}</span>
                <span v-else-if="taskCountSummary(record).recorded > 0" class="muted"> 条</span>
              </span>
              <span v-if="taskCountSummary(record).imported > 0" class="tk-prog-sub num">
                已入库 {{ taskCountSummary(record).imported }}
              </span>
            </div>
            <div v-if="taskCountSummary(record).target > 0" class="tk-prog-track" aria-hidden="true">
              <div
                class="tk-prog-fill"
                :class="{ done: taskPct(record) >= 100 }"
                :style="{ width: `${taskPct(record)}%` }"
              />
            </div>
          </div>

          <StatusBadge
            v-else-if="column.key === 'status'"
            :kind="TASK_ST[record.status as TaskStatus]?.[0] || ''"
            :text="record.status_label || TASK_ST[record.status as TaskStatus]?.[1] || record.status"
          />

          <span v-else-if="column.key === 'updated_at'" class="muted num cell-ellipsis">
            {{ fmtTime(record.updated_at || record.created_at) }}
          </span>

          <div v-else-if="column.key === 'act'" class="act-links" @click.stop>
            <a-button size="small" type="link" @click="ui.taskDrawerId = record.id">
              详情
            </a-button>
            <a-button
              v-if="mayEdit && (record.status === 'draft' || record.status === 'ready')"
              size="small"
              type="link"
              @click="openEditTask(record)"
            >
              编辑
            </a-button>
            <a-button
              v-if="mayEdit && quickAction(record)"
              size="small"
              type="link"
              :loading="rowActionBusy === `${record.id}:${quickAction(record)}`"
              @click="runQuickAction(record, quickAction(record)!)"
            >
              {{ TASK_ACTION_META[quickAction(record)!]?.label }}
            </a-button>
          </div>
        </template>
        <template #emptyText>
          <EmptyState icon="inbox" title="没有符合条件的采集任务">
            <div class="row" style="gap:8px;margin-top:6px">
              <a-button v-if="taskQuery.status !== 'all' || taskQuery.sceneId !== 'all' || taskQuery.keyword" size="small" @click="clearTaskFilters">
                清除筛选
              </a-button>
              <a-button v-if="mayEdit" size="small" type="primary" @click="openCreateTask">新建任务</a-button>
            </div>
          </EmptyState>
        </template>
      </a-table>
    </div>
  </template>

  <!-- TAB 2：采集历史 -->
  <div v-else-if="tab === 'hist'" class="card">
    <div class="toolbar">
      <a-select v-model:value="epQuery.source" style="width:130px" aria-label="来源" :options="EP_SRC_OPTS" />
      <a-select v-model:value="epQuery.sceneId" style="width:148px" aria-label="场景" :options="EP_SCENE_OPTS" />
      <a-select v-model:value="epQuery.verdict" style="width:136px" aria-label="校验结论" :options="EP_VERDICT_OPTS" />
      <a-input v-model:value="epQuery.keyword" class="grow" allow-clear placeholder="搜索文件名关键词" aria-label="搜索采集历史">
        <template #prefix><AppIcon name="search" /></template>
      </a-input>
    </div>
    <a-table
      size="middle"
      row-key="id"
      :loading="epLoading"
      :columns="histCols"
      :data-source="epItems"
      :custom-row="epCustomRow"
      :pagination="{
        current: epQuery.page,
        pageSize: epQuery.size,
        total: epTotal,
        showSizeChanger: false,
        hideOnSinglePage: false,
        showTotal: (n: number) => `共 ${n} 条`,
      }"
      @change="onEpTableChange as never"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'thumb'">
          <img v-if="record.thumb_url" :src="record.thumb_url" alt="" class="ep-list-thumb" />
          <span v-else class="ep-list-thumb-empty"><AppIcon name="camera" size="sm" /></span>
        </template>
        <span v-else-if="column.key === 'file_name'" class="mono cell-ellipsis" style="font-size:12.5px" :title="record.file_name">{{ record.file_name }}</span>
        <span v-else-if="column.key === 'source'" class="cell-ellipsis">{{ EP_SOURCE_LABELS[record.source] || record.source }}</span>
        <span v-else-if="column.key === 'scene_name'" class="cell-ellipsis" :title="record.scene_name || ''">{{ record.scene_name || '' }}</span>
        <span v-else-if="column.key === 'dataset_name'" class="muted cell-ellipsis" :title="record.dataset_name || ''">{{ record.dataset_name || '' }}</span>
        <span v-else-if="column.key === 'duration_ms'" class="num">{{ fmtDurMs(record.duration_ms) }}</span>
        <span v-else-if="column.key === 'size_bytes'" class="num muted">{{ fmtBytes(record.size_bytes) }}</span>
        <StatusBadge v-else-if="column.key === 'verdict'" :kind="epVerdictBadge(record.verdict).kind" :text="epVerdictBadge(record.verdict).text" />
        <span v-else-if="column.key === 'recorded_at'" class="muted num cell-ellipsis">{{ fmtTime(record.recorded_at || record.created_at) }}</span>
        <a-button v-else-if="column.key === 'act'" size="small" type="link" @click.stop="activeEpisodeId = record.id">
          {{ record.has_preview ? '回放' : '详情' }}
        </a-button>
      </template>
      <template #emptyText><EmptyState icon="inbox" title="暂无数据条目" /></template>
    </a-table>
  </div>

  <!-- TAB 3：导入记录 -->
  <div v-else class="card">
    <div class="toolbar">
      <a-select v-model:value="impQuery.kind" style="width:140px" aria-label="导入方式" :options="IMP_KIND_OPTS" />
      <a-select v-model:value="impQuery.status" style="width:140px" aria-label="导入状态" :options="IMP_STATUS_OPTS" />
      <a-checkbox v-model:checked="impQuery.mine">仅看我的</a-checkbox>
    </div>
    <a-table
      size="middle"
      row-key="id"
      :loading="impLoading"
      :columns="impCols"
      :data-source="impItems"
      :custom-row="impCustomRow"
      :pagination="{
        current: impQuery.page,
        pageSize: impQuery.size,
        total: impTotal,
        showSizeChanger: false,
        hideOnSinglePage: false,
        showTotal: (n: number) => `共 ${n} 条`,
      }"
      @change="onImpTableChange as never"
    >
      <template #bodyCell="{ column, record }">
        <span v-if="column.key === 'id'" class="mono">#{{ record.id }}</span>
        <span v-else-if="column.key === 'kind'" class="cell-ellipsis">
          {{ impKindLabel(record) }}
        </span>
        <StatusBadge
          v-else-if="column.key === 'status'"
          :kind="IMP_STATUS_MAP[record.status as ImportStatus]?.[0] || 'muted'"
          :text="IMP_STATUS_MAP[record.status as ImportStatus]?.[1] || record.status"
        />
        <span v-else-if="column.key === 'progress'" class="mono muted cell-ellipsis" :title="record.progress_text || `${record.progress}%`">
          {{ record.progress }}%<template v-if="record.progress_text"> · {{ record.progress_text }}</template>
        </span>
        <span v-else-if="column.key === 'size'" class="mono muted">
          {{ record.file_count }} 个<template v-if="fmtBytes(record.size_bytes)"> · {{ fmtBytes(record.size_bytes) }}</template>
        </span>
        <span v-else-if="column.key === 'summary'" class="cell-ellipsis">
          <template v-if="record.status === 'confirmed'">入库 {{ record.episode_count }} 条</template>
          <template v-else-if="record.summary">通过 {{ record.summary.ok }} / 警告 {{ record.summary.warn }} / 失败 {{ record.summary.fail }}</template>
        </span>
        <span v-else-if="column.key === 'created_at'" class="muted num cell-ellipsis">{{ fmtTime(record.created_at) }}</span>
        <a-button v-else-if="column.key === 'act'" size="small" type="link" @click.stop="openImportJob(record.id)">
          {{ record.status === 'validated' ? '去确认' : '查看' }}
        </a-button>
      </template>
      <template #emptyText><EmptyState icon="download" title="暂无导入记录" /></template>
    </a-table>
  </div>

  <TaskDrawer
    :task-id="ui.taskDrawerId"
    :monitor="teleopMonitor"
    :processes="teleopProcesses"
    :running-task="tasksStore.runningTask"
    @close="ui.taskDrawerId = null"
    @changed="refreshTaskArea"
    @edit="openEditTask"
    @open-task="(id) => (ui.taskDrawerId = id)"
    @open-import-job="openImportJob"
    @open-episode="(id) => (activeEpisodeId = id)"
    @open-unassigned="(id) => openUnassigned(id)"
    @refresh-monitor="fetchTeleopMonitor"
  />
  <TaskWizard
    :open="ui.wizardOpen"
    :task="editingTask"
    @close="() => { ui.wizardOpen = false; editingTask = null }"
    @saved="onTaskSaved"
    @open-task="(id) => (ui.taskDrawerId = id)"
  />
  <UnassignedRecordingsDrawer
    :open="unassignedOpen"
    :default-task-id="unassignedDefaultTaskId"
    :tasks="tasksStore.items"
    @close="unassignedOpen = false"
    @changed="refreshTaskArea"
    @open-episode="(id) => (activeEpisodeId = id)"
  />
  <ImportDialog
    :open="localUploadOpen"
    mode="umi_upload"
    @close="localUploadOpen = false"
    @changed="onImportChanged"
    @open-server-import="openServerImportDrawer"
    @open-episode="(id) => (activeEpisodeId = id)"
  />
  <ImportDialog
    :open="serverImportOpen"
    mode="umi_server"
    @close="serverImportOpen = false"
    @changed="onImportChanged"
    @open-episode="(id) => (activeEpisodeId = id)"
  />
  <ImportDialog
    :open="activeImportJobId !== null"
    :job-id="activeImportJobId"
    @close="activeImportJobId = null"
    @changed="onImportChanged"
    @open-episode="(id) => (activeEpisodeId = id)"
  />
  <EpisodeDrawer :episode-id="activeEpisodeId" @close="activeEpisodeId = null" />
</template>

<style scoped>
.tk-live-wrap {
  margin-bottom: 14px;
}
.tk-unassigned-cnt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
}
.tk-name-cell {
  gap: 2px;
}
.tk-task-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--title);
}
.tk-prog-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 100%;
  max-width: 140px;
}
.tk-prog-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  line-height: 1.25;
}
.tk-prog-num {
  font-weight: 600;
  color: var(--text);
}
.tk-prog-sub {
  font-size: 11.5px;
  color: var(--good);
  white-space: nowrap;
}
.tk-prog-track {
  height: 3px;
  border-radius: 2px;
  background: var(--surface-3);
  overflow: hidden;
}
.tk-prog-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
  transition: width 0.25s ease;
}
.tk-prog-fill.done {
  background: var(--good);
}
.ep-list-thumb {
  width: 56px;
  height: 36px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--line);
  display: block;
  margin: 0 auto;
}
.ep-list-thumb-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 36px;
  border-radius: 4px;
  background: var(--surface-2);
  border: 1px solid var(--row-line);
  color: var(--faint);
}
</style>
