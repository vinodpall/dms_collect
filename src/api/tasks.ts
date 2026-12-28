import { api } from './client'

export type CollectTaskStatus = 'draft' | 'ready' | 'running' | 'paused' | 'done' | 'cancel'
export type CollectTaskAction = 'submit' | 'start' | 'pause' | 'resume' | 'complete' | 'cancel' | 'reopen'

export interface CollectTaskItem {
  id: number
  code?: string | null
  name: string
  status: CollectTaskStatus
  status_label?: string | null
  actions?: CollectTaskAction[]
  scene_id: number
  scene_name?: string | null
  scene_key?: string | null
  dataset_id?: number | null
  dataset_name?: string | null
  dataset_code?: string | null
  operator_id?: number | null
  operator_name?: string | null
  target_count?: number | null
  recording_count?: number | null
  valid_count?: number | null
  ready_count?: number | null
  imported_count?: number | null
  discarded_count?: number | null
  done_count?: number | null
  episode_count?: number | null
  lang_instruction?: string | null
  note?: string | null
  spec?: string | null
  created_at?: string | null
  updated_at?: string | null
  started_at?: string | null
  finished_at?: string | null
}

export type CollectTaskDetail = CollectTaskItem

export interface CollectTaskListParams {
  status?: string
  scene_id?: number
  keyword?: string
  page?: number
  size?: number
  sort?: string
}

export interface CollectTaskPageResult {
  items: CollectTaskItem[]
  total: number
  page: number
  size: number
  pages?: number
  status_counts?: Record<string, number>
}

export interface CollectTaskPayload {
  name: string
  scene_id: number
  dataset_id?: number
  dataset_name?: string
  operator_id?: number
  target_count?: number
  lang_instruction?: string
  note?: string
  spec?: string
  draft?: boolean
}

export interface CollectTaskLogItem {
  id?: number
  action?: string | null
  action_label?: string | null
  message?: string | null
  detail?: string | null
  operator_id?: number | null
  operator_name?: string | null
  user_name?: string | null
  created_at?: string | null
  time?: string | null
}

export interface RecordingQuality {
  passed: boolean
  text: string
}

export type TaskRecordingState =
  | 'ready'
  | 'copying'
  | 'incomplete'
  | 'importing'
  | 'imported'
  | 'discarded'
  | 'missing'
  | (string & {})

export interface TaskRecordingItem {
  id?: number | null
  dir: string
  task_id?: number | null
  state: TaskRecordingState
  state_label?: string | null
  can_import?: boolean
  discarded?: boolean
  quality?: RecordingQuality | null
  frames?: number | null
  dropped_frames?: number | null
  duration_s?: number | null
  started_from?: 'platform' | 'onsite' | string | null
  episode_id?: number | null
  import_job_id?: number | null
  size_bytes?: number | null
  recorded_at?: string | null
  created_at?: string | null
  messages?: string[]
}

export interface TaskImportResult {
  import_id: number
  recording_count: number
  remaining: number
}

function extractItems<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[]
  if (res && typeof res === 'object' && Array.isArray((res as { items?: unknown }).items)) {
    return (res as { items: T[] }).items
  }
  return []
}

export const tasksApi = {
  list(params?: CollectTaskListParams, signal?: AbortSignal) {
    return api.get<CollectTaskPageResult>('/collect/tasks', params, { signal })
  },
  create(payload: CollectTaskPayload) {
    return api.post<CollectTaskDetail>('/collect/tasks', payload)
  },
  get(id: number) {
    return api.get<CollectTaskDetail>(`/collect/tasks/${id}`)
  },
  update(id: number, payload: Omit<CollectTaskPayload, 'draft'>) {
    return api.put<CollectTaskDetail>(`/collect/tasks/${id}`, payload)
  },
  remove(id: number) {
    return api.del<null>(`/collect/tasks/${id}`)
  },
  transition(id: number, action: CollectTaskAction) {
    return api.post<CollectTaskDetail>(`/collect/tasks/${id}/${action}`)
  },
  async getLogs(id: number): Promise<CollectTaskLogItem[]> {
    const res = await api.get<CollectTaskLogItem[] | { items?: CollectTaskLogItem[] }>(`/collect/tasks/${id}/logs`)
    return extractItems<CollectTaskLogItem>(res)
  },
  async getRecordings(id: number): Promise<TaskRecordingItem[]> {
    const res = await api.get<TaskRecordingItem[] | { items?: TaskRecordingItem[] }>(
      `/collect/tasks/${id}/recordings`, undefined, { signal: AbortSignal.timeout(10000) },
    )
    return extractItems<TaskRecordingItem>(res)
  },
  async getUnassignedRecordings(): Promise<TaskRecordingItem[]> {
    const res = await api.get<TaskRecordingItem[] | { items?: TaskRecordingItem[] }>(
      '/collect/recordings/unassigned', undefined, { signal: AbortSignal.timeout(10000) },
    )
    return extractItems<TaskRecordingItem>(res)
  },
  assignRecordings(dirs: string[], taskId?: number | null) {
    return api.post<any>(
      '/collect/recordings/assign',
      taskId != null ? { dirs, task_id: taskId } : { dirs },
    )
  },
  discardRecording(id: number, discarded: boolean) {
    return api.post<TaskRecordingItem>(`/collect/recordings/${id}/discard`, { discarded })
  },
  importRecordings(taskId: number) {
    return api.post<TaskImportResult>(`/collect/tasks/${taskId}/import`)
  },
}
