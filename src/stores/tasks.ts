import { defineStore } from 'pinia'
import { ref } from 'vue'
import { TASK_ST } from '@/constants'
import { lsGet, lsSet } from '@/utils'
import {
  getToken,
  tasksApi,
  type CollectTaskAction,
  type CollectTaskDetail,
  type CollectTaskItem,
  type CollectTaskListParams,
  type CollectTaskPayload,
  type TaskRecordingItem,
} from '@/api'

const TASK_ENV_STORAGE_KEY = 'dms_task_env_binding'

export interface TaskEnvSnapshot {
  mode: 'vr' | 'umi'
  stationId?: number | null
  stationName?: string
  deviceIds: number[]
  deviceLabels: string[]
  checkedAt?: string | null
}

function readEnvMap(): Record<string, TaskEnvSnapshot> {
  try {
    const raw = lsGet(TASK_ENV_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, TaskEnvSnapshot>) : {}
  } catch {
    return {}
  }
}

function writeEnvMap(map: Record<string, TaskEnvSnapshot>) {
  try {
    lsSet(TASK_ENV_STORAGE_KEY, JSON.stringify(map))
  } catch {
    /* ignore storage errors */
  }
}

export function saveTaskEnvSnapshot(taskId: number, snap: TaskEnvSnapshot) {
  const map = readEnvMap()
  map[String(taskId)] = snap
  writeEnvMap(map)
}

export function getTaskEnvSnapshot(taskId: number): TaskEnvSnapshot | null {
  const map = readEnvMap()
  return map[String(taskId)] ?? null
}

export function removeTaskEnvSnapshot(taskId: number) {
  const map = readEnvMap()
  if (String(taskId) in map) {
    delete map[String(taskId)]
    writeEnvMap(map)
  }
}

export interface TaskActionMeta {
  label: string
  btnType?: 'primary' | 'default'
  danger?: boolean
  confirmTitle?: string
  confirmMsg?: string
}

export const TASK_ACTION_META: Record<CollectTaskAction, TaskActionMeta> = {
  submit: { label: '提交任务', btnType: 'primary' },
  start: { label: '启动任务', btnType: 'primary' },
  pause: { label: '暂停任务' },
  resume: { label: '恢复任务', btnType: 'primary' },
  complete: {
    label: '完成任务',
    confirmTitle: '确认完成该采集任务？',
    confirmMsg: '完成后任务不再接收新录制数据（之后仍可重新开启）。',
  },
  cancel: {
    label: '取消任务',
    danger: true,
    confirmTitle: '确认取消该采集任务？',
    confirmMsg: '取消后任务不再接收新录制数据，已有录制会保留（之后仍可重新开启）。',
  },
  reopen: { label: '重新开启', btnType: 'primary' },
}

// 任务运行与设备是否在录制是两个维度。
export function taskStatusText(status: CollectTaskItem['status'], label?: string | null) {
  return status === 'running' ? '运行中' : label || TASK_ST[status]?.[1] || status
}

export function taskCountSummary(t: CollectTaskItem): {
  recorded: number
  imported: number
  ready: number
  target: number
} {
  const recorded = t.recording_count ?? t.valid_count ?? t.done_count ?? t.episode_count ?? 0
  const imported = t.imported_count ?? t.episode_count ?? t.done_count ?? 0
  const ready = t.ready_count ?? 0
  const target = t.target_count ?? 0
  return { recorded, imported, ready, target }
}

export const useTasks = defineStore('tasks', () => {
  const items = ref<CollectTaskItem[]>([])
  const total = ref(0)
  const statusCounts = ref<Record<string, number>>({})
  const loading = ref(false)
  const runningTask = ref<CollectTaskItem | null>(null)
  const unassigned = ref<TaskRecordingItem[]>([])
  const unassignedLoading = ref(false)

  let listRequest: AbortController | undefined
  let runningVersion = 0
  let unassignedVersion = 0

  async function fetchList(params: CollectTaskListParams, silent = false) {
    if (!getToken()) return
    // 筛选和翻页可取代后台刷新。分页结果不能决定当前录制归属。
    if (silent && listRequest) return
    listRequest?.abort()
    const request = new AbortController()
    listRequest = request
    loading.value = !silent
    try {
      const res = await tasksApi.list(params, request.signal)
      if (request !== listRequest) return
      items.value = res.items ?? []
      total.value = res.total ?? items.value.length
      statusCounts.value = res.status_counts ?? {}
    } catch (err) {
      if (!request.signal.aborted) throw err
    } finally {
      if (listRequest === request) {
        listRequest = undefined
        loading.value = false
      }
    }
  }

  async function fetchRunningTask() {
    const version = ++runningVersion
    const res = await tasksApi.list({ status: 'running', page: 1, size: 1 }, AbortSignal.timeout(8000))
    if (version !== runningVersion) return
    if (!Array.isArray(res?.items)) throw new Error('运行任务信息不可用')
    runningTask.value = res.items.find((item) => item.status === 'running') ?? null
  }

  // 详情、保存核对及未归属抽屉复用同一轮列表请求，不缓存已完成的读数。
  const pending = new Map<number | null, Promise<TaskRecordingItem[]>>()
  function fetchRecordings(id: number | null): Promise<TaskRecordingItem[]> {
    const existing = pending.get(id)
    if (existing) return existing
    const request = (id == null ? fetchUnassigned() : tasksApi.getRecordings(id)).finally(() => {
      if (pending.get(id) === request) pending.delete(id)
    })
    pending.set(id, request)
    return request
  }

  async function fetchUnassigned() {
    const version = ++unassignedVersion
    unassignedLoading.value = true
    try {
      const list = await tasksApi.getUnassignedRecordings()
      if (version === unassignedVersion) unassigned.value = list
      return list
    } finally {
      if (version === unassignedVersion) unassignedLoading.value = false
    }
  }

  async function createTask(payload: CollectTaskPayload): Promise<CollectTaskDetail> {
    return tasksApi.create(payload)
  }

  async function updateTask(
    id: number,
    payload: Omit<CollectTaskPayload, 'draft'>,
  ): Promise<CollectTaskDetail> {
    return tasksApi.update(id, payload)
  }

  async function deleteTask(id: number): Promise<void> {
    await tasksApi.remove(id)
  }

  async function transitionTask(
    id: number,
    action: CollectTaskAction,
  ): Promise<CollectTaskDetail> {
    const updated = await tasksApi.transition(id, action)
    runningVersion++
    if (updated?.status === 'running') {
      runningTask.value = updated
    } else if (runningTask.value?.id === id) {
      runningTask.value = null
    }
    return updated
  }

  function reset() {
    listRequest?.abort()
    runningVersion++
    unassignedVersion++
    unassignedLoading.value = false
    pending.clear()
    items.value = []
    total.value = 0
    statusCounts.value = {}
    runningTask.value = null
    unassigned.value = []
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('dms:logout', reset)
  }

  return {
    items,
    total,
    statusCounts,
    loading,
    runningTask,
    unassigned,
    unassignedLoading,
    fetchList,
    fetchRunningTask,
    fetchRecordings,
    createTask,
    updateTask,
    deleteTask,
    transitionTask,
    reset,
  }
})
