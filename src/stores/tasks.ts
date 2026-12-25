import { defineStore } from 'pinia'
import { ref } from 'vue'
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
  start: { label: '开始采集', btnType: 'primary' },
  pause: { label: '暂停任务' },
  resume: { label: '继续采集', btnType: 'primary' },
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

  async function fetchList(params?: CollectTaskListParams) {
    if (!getToken()) return { items: [], total: 0, page: 1, size: 10, status_counts: {} }
    loading.value = true
    try {
      const res = await tasksApi.list(params)
      const list = Array.isArray(res?.items) ? res.items : []
      items.value = list
      total.value = res?.total ?? list.length
      if (res?.status_counts && typeof res.status_counts === 'object') {
        statusCounts.value = res.status_counts
      }
      const runningInList = list.find((t) => t.status === 'running')
      if (runningInList) {
        runningTask.value = runningInList
      } else if (runningTask.value) {
        const refreshed = list.find((t) => t.id === runningTask.value?.id)
        if (refreshed && refreshed.status !== 'running') {
          runningTask.value = null
        }
      }
      return res
    } finally {
      loading.value = false
    }
  }

  async function fetchRunningTask(): Promise<CollectTaskItem | null> {
    if (!getToken()) {
      runningTask.value = null
      return null
    }
    try {
      const res = await tasksApi.list({ status: 'running', page: 1, size: 1 })
      const hit = Array.isArray(res?.items) ? res.items[0] || null : null
      runningTask.value = hit
      return hit
    } catch {
      return runningTask.value
    }
  }

  async function fetchUnassigned(): Promise<TaskRecordingItem[]> {
    if (!getToken()) {
      unassigned.value = []
      return []
    }
    unassignedLoading.value = true
    try {
      const list = await tasksApi.getUnassignedRecordings()
      unassigned.value = list
      return list
    } finally {
      unassignedLoading.value = false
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
    if (updated?.status === 'running') {
      runningTask.value = updated
    } else if (runningTask.value?.id === id) {
      runningTask.value = null
    }
    return updated
  }

  function reset() {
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
    fetchUnassigned,
    createTask,
    updateTask,
    deleteTask,
    transitionTask,
    reset,
  }
})
