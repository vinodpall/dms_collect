<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Grid } from 'ant-design-vue'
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
  type CollectTaskAction,
  type CollectTaskItem,
  type EpisodeListItem,
  type ImportJobListItem,
  type ImportKind,
  type ImportStatus,
} from '@/api'
import { taskStatusText, TASK_ACTION_META, taskCountSummary, useTasks } from '@/stores/tasks'
import { useTaskControl } from '@/stores/taskControl'
import { useVisiblePoll } from '@/components/tasks/useVisiblePoll'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'
import { toast } from '@/composables/toast'
import { confirmDlg } from '@/composables/confirm'

const route = useRoute()
const tasksStore = useTasks()
const control = useTaskControl()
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

const drawerTab = ref<'overview' | 'recordings'>('overview')
const detailRevision = ref(0)
function openTask(id: number, records = false) {
  drawerTab.value = records ? 'recordings' : 'overview'
  ui.taskDrawerId = id
}
function closeTask() {
  ui.taskDrawerId = null
  drawerTab.value = 'overview'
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
  ...STATUS_KEYS.map((k) => ({ value: k, label: taskStatusText(k) })),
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
    }, silent)
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载采集任务失败', { type: 'warn' })
  }
}

async function refreshTaskArea() {
  detailRevision.value++
  await Promise.allSettled([fetchTasks(true), control.refresh(), tasksStore.fetchRecordings(null)])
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

function onTaskTableChange(p: { current?: number }, _: unknown, sort: { order?: string }) {
  const next = sort.order === 'descend' ? '-updated_at' : 'updated_at'
  taskQuery.page = taskQuery.sort !== next ? 1 : p.current ?? 1
  taskQuery.sort = next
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

const screen = Grid.useBreakpoint()
const taskCols = computed(() => [
  { title: '任务名称', key: 'name', ellipsis: true },
  { title: '场景 / 数据集', key: 'scene', width: screen.value.xl ? '19%' : '16%', ellipsis: true },
  { title: '已录 / 目标', key: 'progress', width: screen.value.xl ? '14%' : 108 },
  { title: '任务状态', key: 'status', width: screen.value.xl ? 104 : 94 },
  { title: '操作员', key: 'operator', width: '10%', ellipsis: true },
  { title: '更新时间', key: 'updated_at', width: screen.value.xl ? 152 : 120, sorter: true, ellipsis: true,
    sortOrder: taskQuery.sort.startsWith('-') ? 'descend' as const : 'ascend' as const },
  { title: '操作', key: 'act', width: screen.value.xl ? 130 : 114, align: 'center' as const },
].filter(({ key }) => {
  if (key === 'operator') return screen.value.xl
  if (key === 'updated_at' || key === 'scene') return screen.value.lg
  if (key === 'progress') return screen.value.md
  return true
}))

const taskCustomRow = (r: CollectTaskItem) => ({
  class: r.id === tasksStore.runningTask?.id ? 'row-click tk-current' : 'row-click',
  onClick: () => openTask(r.id),
})

function quickAction(r: CollectTaskItem): CollectTaskAction | null {
  const acts = r.actions || []
  if (rowActionBusy.value?.startsWith(r.id + ':')) {
    return acts.find(a => rowActionBusy.value === r.id + ':' + a) ?? null
  }
  const priority: CollectTaskAction[] = ['start', 'resume', 'submit', 'pause']
  return priority.find((a) => acts.includes(a) && !control.taskBlock(r, a)) ?? null
}

async function runQuickAction(r: CollectTaskItem, action: CollectTaskAction) {
  if (!mayEdit.value || rowActionBusy.value) return
  rowActionBusy.value = `${r.id}:${action}`
  try {
    await control.transition(r, action)
    toast(`${TASK_ACTION_META[action].label}成功`)
    await refreshTaskArea()
  } catch (err: any) {
    void refreshTaskArea()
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
        if (go) openTask(occId)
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

function onTaskSaved(_saved: CollectTaskItem, autoStarted: boolean) {
  refreshTaskArea()
  if (autoStarted) {
    tab.value = 'tasks'
    closeTask()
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

let epVersion = 0
async function fetchEpisodes(silent = false) {
  if (silent && epLoading.value) return
  const request = ++epVersion
  epLoading.value = !silent
  try {
    const res = await episodesApi.list({
      page: epQuery.page,
      size: epQuery.size,
      keyword: epQuery.keyword.trim() || undefined,
      source: epQuery.source === 'all' ? undefined : epQuery.source,
      scene_id: epQuery.sceneId === 'all' ? undefined : epQuery.sceneId,
      verdict: epQuery.verdict === 'all' ? undefined : epQuery.verdict,
    })
    if (request !== epVersion) return
    epItems.value = Array.isArray(res?.items) ? res.items : []
    epTotal.value = res?.total ?? epItems.value.length
  } catch (err: any) {
    if (request !== epVersion || silent) return
    epItems.value = []
    epTotal.value = 0
    toast(err?.message || '加载采集历史失败', { type: 'warn' })
  } finally {
    if (request === epVersion) epLoading.value = false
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

let impVersion = 0
async function fetchImportJobs(silent = false) {
  if (silent && impLoading.value) return
  const request = ++impVersion
  impLoading.value = !silent
  try {
    const res = await importsApi.list({
      page: impQuery.page,
      size: impQuery.size,
      kind: impQuery.kind === 'all' ? undefined : impQuery.kind,
      status: impQuery.status === 'all' ? undefined : impQuery.status,
      mine: impQuery.mine ? true : undefined,
    })
    if (request !== impVersion) return
    impItems.value = Array.isArray(res?.items) ? res.items : []
    impTotal.value = res?.total ?? impItems.value.length
  } catch (err: any) {
    if (request !== impVersion || silent) return
    impItems.value = []
    impTotal.value = 0
    toast(err?.message || '加载导入记录失败', { type: 'warn' })
  } finally {
    if (request === impVersion) impLoading.value = false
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

const showTasks = computed(() => tab.value === 'tasks' || ui.taskDrawerId !== null || ui.wizardOpen)
useVisiblePoll(() => showTasks.value || control.saving || control.recording || control.pending
  ? control.saving ? 1000 : 2000
  : 0, control.poll)

useVisiblePoll(() => tab.value === 'tasks' ? 10_000 : 0, async () => {
  await Promise.allSettled([fetchTasks(tasksStore.items.length > 0), tasksStore.fetchRecordings(null)])
})
useVisiblePoll(() => tab.value === 'hist' ? 15_000 : 0, () => fetchEpisodes(epItems.value.length > 0))
useVisiblePoll(() => tab.value === 'imports' ? 6000 : 0, () => fetchImportJobs(impItems.value.length > 0))

watch(() => control.revision, () => {
  if (showTasks.value && !document.hidden) {
    detailRevision.value++
    void fetchTasks(true)
  }
})

function onImportChanged() {
  if (tab.value === 'hist') fetchEpisodes()
  if (tab.value === 'imports') fetchImportJobs()
  if (showTasks.value) refreshTaskArea()
}

onMounted(() => {
  if (!dict.scenes.length) dict.fetchAll()
})
onBeforeUnmount(() => {
  if (taskSearchTimer) clearTimeout(taskSearchTimer)
  if (epSearchTimer) clearTimeout(epSearchTimer)
})
</script>

<template>
  <PageHead title="采集任务" class="tk-head">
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

  </PageHead>

  <!-- TAB 1：采集任务 -->
  <template v-if="tab === 'tasks'">
    <div class="tk-live-wrap" :class="{ live: control.recording }">
      <TeleopControlPanel />
    </div>

    <div class="card task-list">
      <div class="toolbar">
        <a-input v-model:value="taskQuery.keyword" class="grow tk-search" allow-clear placeholder="任务名称或编号" aria-label="搜索任务">
          <template #prefix><AppIcon name="search" /></template>
        </a-input>
        <a-select v-model:value="taskQuery.status" class="tk-status" aria-label="状态" :options="TASK_STATUS_OPTS" />
        <a-select v-model:value="taskQuery.sceneId" class="tk-scene" aria-label="场景" :options="taskSceneOpts" />
        <a-button v-if="!screen.lg" type="text" title="按更新时间排序"
          @click="onTaskTableChange({}, null, { order: taskQuery.sort.startsWith('-') ? 'ascend' : 'descend' })">
          <AppIcon :name="taskQuery.sort.startsWith('-') ? 'down' : 'up'" size="sm" />更新时间
        </a-button>
        <a-button v-if="taskQuery.keyword || taskQuery.status !== 'all' || taskQuery.sceneId !== 'all'" type="link" @click="clearTaskFilters">重置</a-button>
        <span class="tk-space"></span>
        <a-button
          v-if="tasksStore.unassigned.length > 0"
          type="text"
          @click="openUnassigned()"
        >
          <AppIcon name="inbox" size="sm" />
          未归属录制
          <span class="tk-unassigned-cnt num">{{ tasksStore.unassigned.length }}</span>
        </a-button>
        <a-button v-if="mayEdit" :type="tasksStore.runningTask || control.recording ? 'default' : 'primary'" @click="openCreateTask">
          <AppIcon name="plus" size="sm" />新建任务
        </a-button>
      </div>

      <a-table
        row-key="id"
        size="middle"
        :loading="tasksStore.loading"
        :columns="taskCols"
        :scroll="{ x: screen.md ? 470 : 340 }"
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
              {{ record.code || `#${record.id}` }}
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
            {{ record.operator_name || '—' }}
          </span>

          <div v-else-if="column.key === 'progress'" class="tk-prog-cell">
            <div class="tk-prog-top">
              <span class="num">
                <b class="tk-prog-num">{{ taskCountSummary(record).recorded }}</b>
                <span v-if="taskCountSummary(record).target" class="muted"> / {{ taskCountSummary(record).target }}</span>
                <span v-else-if="taskCountSummary(record).recorded > 0" class="muted"> 条</span>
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
            :text="taskStatusText(record.status, record.status_label)"
          />

          <span v-else-if="column.key === 'updated_at'" class="muted num cell-ellipsis" :title="fmtTime(record.updated_at || record.created_at)">
            {{ fmtTime(record.updated_at || record.created_at).slice(screen.xl ? 0 : 5) }}
          </span>

          <div v-else-if="column.key === 'act'" class="act-links" @click.stop>
            <a-button v-if="mayEdit && quickAction(record)" size="small" type="link"
              :loading="rowActionBusy === `${record.id}:${quickAction(record)}`"
              @click="runQuickAction(record, quickAction(record)!)">
              {{ TASK_ACTION_META[quickAction(record)!].label }}
            </a-button>
            <a-button v-else-if="taskCountSummary(record).recorded" size="small" type="link" @click="openTask(record.id, true)">记录</a-button>
            <a-button v-else size="small" type="link" @click="openTask(record.id)">详情</a-button>
            <a-dropdown :trigger="['click']" placement="bottomRight">
              <a-button type="text" size="small" :aria-label="record.name + ' 更多操作'"><AppIcon name="more" /></a-button>
              <template #overlay>
                <a-menu>
                  <a-menu-item key="info" @click="openTask(record.id)">任务详情</a-menu-item>
                  <a-menu-item key="records" @click="openTask(record.id, true)">录制记录</a-menu-item>
                  <a-menu-item v-if="mayEdit && ['draft','ready'].includes(record.status)" key="edit" @click="openEditTask(record)">编辑任务</a-menu-item>
                </a-menu>
              </template>
            </a-dropdown>
          </div>
        </template>
        <template #emptyText>
          <EmptyState icon="inbox" title="没有符合条件的采集任务" />
        </template>
      </a-table>
    </div>
  </template>

  <!-- TAB 2：采集历史 -->
  <div v-else-if="tab === 'hist'" class="card tk-history">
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
      :scroll="{ x: 1040 }"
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
        <div v-else-if="column.key === 'file_name'" class="cell-main">
          <span class="mono cell-ellipsis" :title="record.file_name">{{ record.file_name }}</span>
          <small v-if="record.batch_code || record.batch_id" class="mono muted">{{ record.batch_code || record.batch_id }}</small>
        </div>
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
  <div v-else class="card tk-history">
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
      :scroll="{ x: 980 }"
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
        <div v-else-if="column.key === 'kind'" class="cell-main">
          <span>{{ impKindLabel(record) }}</span>
          <small v-if="record.batch_code || record.batch_id" class="mono muted">{{ record.batch_code || record.batch_id }}</small>
        </div>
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
    :initial-tab="drawerTab"
    :revision="detailRevision"
    :running-task="tasksStore.runningTask"
    @close="closeTask"
    @changed="refreshTaskArea"
    @edit="openEditTask"
    @open-task="openTask"
    @open-import-job="openImportJob"
    @open-episode="(id) => (activeEpisodeId = id)"
    @open-unassigned="(id) => openUnassigned(id)"
  />
  <TaskWizard
    :open="ui.wizardOpen"
    :task="editingTask"
    @close="() => { ui.wizardOpen = false; editingTask = null }"
    @saved="onTaskSaved"
    @open-task="openTask"
  />
  <UnassignedRecordingsDrawer
    :open="unassignedOpen"
    :default-task-id="unassignedDefaultTaskId"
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
  min-width: 340px;
  margin-bottom: -6px;
}
.tk-live-wrap.live {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--surface);
  border-radius: 8px;
}
.task-list :deep(.ant-table-tbody > tr.tk-current:not(:hover) > td) {
  background: var(--accent-soft) !important;
}
.tk-head, .task-list, .tk-history { min-width: 340px; }
.task-list .toolbar .tk-search { max-width: 280px; }
.tk-space { flex: 1 1 0; }
.tk-status { width: 128px; }
.tk-scene { width: 156px; }
@media (max-width: 1199px) {
  .task-list .toolbar { gap: 8px; padding: 12px; }
  .task-list .toolbar .tk-search { flex: 1 1 160px; min-width: 148px; }
  .tk-space { display: none; }
  .tk-status { width: 108px; }
  .tk-scene { width: 122px; }
  .task-list :deep(.ant-table-wrapper .ant-table-thead > tr > th),
  .task-list :deep(.ant-table-wrapper .ant-table-tbody > tr:not(.ant-table-measure-row) > td) {
    padding-inline: 9px !important;
  }
}
@media (max-width: 991px) {
  .tk-head { gap: 10px; }
  .task-list .toolbar .tk-search { max-width: none; }
  .task-list .toolbar .tk-status, .task-list .toolbar .tk-scene { flex: 1 1 110px; }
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
