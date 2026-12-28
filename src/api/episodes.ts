import { api } from './client'

export type EpisodeSource = 'vr' | 'umi' | 'video' | 'lerobot' | (string & {})
export type EpisodeVerdict = 'ok' | 'warn' | 'fail' | null

export interface EpisodeListItem {
  batch_code?: string | null
  batch_id?: number | string | null
  id: number
  file_name: string
  source: EpisodeSource
  scene_id: number | null
  scene_name: string | null
  spec: string | null
  dataset_id: number | null
  dataset_name: string | null
  task_id: number | null
  import_job_id: number | null
  station_id: number | null
  operator_id: number | null
  operator_name: string | null
  duration_ms: number | null
  size_bytes: number | null
  frame_count: number | null
  verdict: EpisodeVerdict
  quality_score: number | null
  ingest_state: string | null
  is_releasable: boolean
  recorded_at: string | null
  created_at: string | null
  has_preview: boolean
  thumb_url: string | null
}

export interface EpisodePageResult {
  items: EpisodeListItem[]
  total: number
  page: number
  size: number
}

export interface EpisodeChannel {
  name: string
  type: 'video' | 'encoder' | 'imu' | 'audio' | 'tactile' | 'trajectory' | string
  side?: 'left' | 'right' | string | null
  rate?: number | null
  frames?: number | null
}

export interface EpisodePreviewVideo {
  camera: string
  label: string
  side?: 'left' | 'right' | string | null
  url: string
  width: number
  height: number
  fps: number
  duration_ms: number
  offset_ms: number
  data_start_ms: number
  data_end_ms: number
}

export interface EpisodePreviewAudio {
  url: string
  duration_ms: number
  offset_ms: number
  offset_estimated?: boolean
}

export interface EpisodePreview {
  expires_at: string
  duration_ms: number
  thumb_url: string | null
  has_signals: boolean
  videos: EpisodePreviewVideo[]
  audio: EpisodePreviewAudio | null
}

export interface EpisodeDetail extends EpisodeListItem {
  channels?: EpisodeChannel[]
  meta?: Record<string, any> | null
  integrity?: number | null
  sync_err_ms?: number | null
  drop_max_ms?: number | null
  verify_detail?: Record<string, any> | null
  session_id?: number | string | null
  seq_in_session?: number | null
  storage_tier?: string | null
  preview: EpisodePreview | null
}

export interface SignalSeries {
  key: string
  label: string
  data: (number | null)[]
}

export interface SignalGroup {
  key: string
  label: string
  unit: string | null
  series: SignalSeries[]
}

export interface EpisodeSignals {
  rate_hz: number
  duration_ms: number
  start_time: string | null
  count: number
  t: number[]
  groups: SignalGroup[]
}

export interface EpisodeListParams {
  page?: number
  size?: number
  sort?: string
  source?: string
  scene_id?: number
  dataset_id?: number
  task_id?: number
  import_job_id?: number
  verdict?: string
  ingest_state?: string
  has_preview?: boolean
  keyword?: string
  recorded_from?: string
  recorded_to?: string
}

export interface DatasetOption {
  id: number
  code: string
  name: string
  scene_id: number
  status: string
}

export type ImportKind = 'video' | 'umi' | 'teleop'
export type LocalRecordingKind = 'umi' | 'teleop'
export type ImportOrigin = 'upload' | 'server'
export type ImportStatus = 'uploading' | 'validating' | 'validated' | 'confirmed' | 'failed' | 'canceled'

export interface LocalRecordingQuality {
  passed: boolean
  text: string
}

export interface ImportFileEntry {
  name: string
  size: number
  uploaded?: boolean
  episode_id?: number | null
}

export interface ImportUploadTarget {
  name: string
  size: number
  upload_url: string
}

export interface ImportCheckItem {
  key: 'format' | 'video' | 'duration' | 'duplicate' | 'quality' | string
  label: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
}

export interface ImportItemResult {
  index: number
  name: string
  verdict: 'ok' | 'warn' | 'fail'
  messages: string[]
  duration_ms: number | null
  size_bytes: number | null
  file_count: number | null
  recorded_at: string | null
  video?: {
    codec: string
    width: number
    height: number
    fps: number
  } | null
  camera_count: number | null
  has_trajectory?: boolean | null
  duplicate_of: number | null
  thumb_url: string | null
  episode_id: number | null
}

export interface ImportSummary {
  total: number
  ok: number
  warn: number
  fail: number
}

export interface ImportJobListItem {
  batch_code?: string | null
  batch_id?: number | string | null
  id: number
  kind: ImportKind
  origin?: ImportOrigin
  status: ImportStatus
  scene_id?: number | null
  scene_name?: string | null
  dataset_id?: number | null
  dataset_name?: string | null
  file_count: number
  size_bytes: number
  progress: number
  progress_text: string | null
  summary: ImportSummary | null
  episode_count: number
  error_msg: string | null
  operator_id?: number | null
  operator_name?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface ImportJobDetail extends ImportJobListItem {
  files?: ImportFileEntry[]
  checks?: ImportCheckItem[]
  items?: ImportItemResult[]
  ignored?: string[]
  uploads?: ImportUploadTarget[]
  upload_expires_at?: string | null
  skipped?: string[]
}

export interface ImportJobPageResult {
  items: ImportJobListItem[]
  total: number
  page: number
  size: number
}

export interface CreateImportPayload {
  kind: ImportKind
  scene_id: number
  dataset_id?: number
  dataset_name?: string
  files?: { name: string; size: number }[]
  recordings?: string[]
}

export interface UploadUrlsResult {
  uploads: ImportUploadTarget[]
  upload_expires_at: string
}

export type LocalRecordingState = 'ready' | 'copying' | 'incomplete' | 'importing' | 'solving' | 'imported'

export interface LocalRecordingDevice {
  dir: string
  side: 'left' | 'right' | string
  role?: string | null
  sn?: string | null
  has_trajectory?: boolean
}

export interface LocalVioInfo {
  job_id: number
  state: 'queued' | 'running' | 'failed' | 'timeout' | string
  progress: number
  progress_text?: string | null
  error_msg?: string | null
  force?: boolean
  created_at: string
  started_at?: string | null
  finished_at?: string | null
}

export interface LocalRecordingItem {
  dir: string
  kind?: LocalRecordingKind
  state: LocalRecordingState
  state_label: string
  can_import?: boolean
  quality?: LocalRecordingQuality | null
  messages: string[]
  recorded_at: string | null
  duration_s: number | null
  devices: LocalRecordingDevice[]
  has_trajectory: boolean
  size_bytes: number
  file_count: number
  changed_at: string | null
  episode_ids?: number[]
  import_job_id?: number | null
  vio?: LocalVioInfo | null
}

export interface LocalRecordingsResult {
  enabled: boolean
  kind?: LocalRecordingKind
  vio_enabled?: boolean
  stable_seconds: number
  total: number
  items: LocalRecordingItem[]
}

export interface LocalVioRequestResult {
  queued: string[]
  skipped: string[]
  items: LocalRecordingItem[]
}

export interface LocalVioCancelResult {
  canceled: string[]
  items: LocalRecordingItem[]
}

export type EpisodeTimelinePhase = 'collect' | 'import' | 'process' | 'annotate' | 'review' | 'export' | string
export type EpisodeTimelineState = 'ok' | 'running' | 'failed' | 'canceled' | 'rejected' | string

export interface EpisodeTimelineCurrent {
  phase: EpisodeTimelinePhase
  phase_label: string
  label: string
  since?: string | null
  actor_id?: number | null
  actor_name?: string | null
  error_msg?: string | null
}

export interface EpisodeTimelineEvent {
  key: string
  phase: EpisodeTimelinePhase
  phase_label: string
  action: string
  label: string
  at?: string | null
  end_at?: string | null
  duration_seconds?: number | null
  state: EpisodeTimelineState
  state_label: string
  actor_id?: number | null
  actor_name?: string | null
  round?: number | null
  detail?: string | null
  reason_labels?: string[] | null
  comment?: string | null
  modifications?: string[] | null
  total_score?: number | null
  issue_count?: number | null
  review_seconds?: number | null
  review_record_id?: number | null
  task_success?: boolean | null
  task_failure_reason?: string | null
  proc_log_id?: number | null
  proc_log_code?: string | null
}

export interface EpisodeTimelineOut {
  episode_id: number
  file_name: string
  source?: string | null
  recording?: string | null
  item_id?: number | null
  item_code?: string | null
  rounds: number
  current: EpisodeTimelineCurrent
  events: EpisodeTimelineEvent[]
}

export const episodesApi = {
  list(params?: EpisodeListParams) {
    return api.get<EpisodePageResult>('/episodes', params)
  },
  get(id: number) {
    return api.get<EpisodeDetail>(`/episodes/${id}`)
  },
  getSignals(id: number) {
    return api.get<EpisodeSignals>(`/episodes/${id}/signals`)
  },
  getPreview(id: number) {
    return api.get<EpisodePreview>(`/episodes/${id}/preview`)
  },
  getTimeline(id: number) {
    return api.get<EpisodeTimelineOut>(`/episodes/${id}/timeline`)
  },
}

export const importsApi = {
  getDatasetOptions(params?: { scene_id?: number; keyword?: string }) {
    return api.get<DatasetOption[]>('/datasets/options', params)
  },
  list(params?: { page?: number; size?: number; kind?: ImportKind; status?: ImportStatus; mine?: boolean }) {
    return api.get<ImportJobPageResult>('/collect/imports', params)
  },
  get(id: number) {
    return api.get<ImportJobDetail>(`/collect/imports/${id}`)
  },
  create(payload: CreateImportPayload) {
    return api.post<ImportJobDetail>('/collect/imports', payload)
  },
  refreshUploadUrls(id: number, names?: string[]) {
    return api.post<UploadUrlsResult>(`/collect/imports/${id}/upload-urls`, names?.length ? { names } : {})
  },
  validate(id: number) {
    return api.post<ImportJobDetail>(`/collect/imports/${id}/validate`)
  },
  confirm(id: number, keepWarn: boolean = true) {
    return api.post<ImportJobDetail>(`/collect/imports/${id}/confirm`, { keep_warn: keepWarn })
  },
  abandon(id: number) {
    return api.post<ImportJobDetail>(`/collect/imports/${id}/abandon`)
  },
  getLocalRecordings(params?: LocalRecordingState | { kind?: LocalRecordingKind; state?: LocalRecordingState }) {
    const query = typeof params === 'string' ? { state: params } : params
    return api.get<LocalRecordingsResult>('/collect/imports/local-recordings', query)
  },
  runLocalVio(recordings: string[], force: boolean = false) {
    return api.post<LocalVioRequestResult>('/collect/imports/local-recordings/vio', { recordings, force })
  },
  cancelLocalVio(recordings: string[]) {
    return api.post<LocalVioCancelResult>('/collect/imports/local-recordings/vio/cancel', { recordings })
  },
}

export class DirectUploadError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'DirectUploadError'
    this.status = status
  }
}

/** 直接 PUT 上传文件到对象存储签名地址（不带 Authorization 请求头） */
export function uploadFileDirect(
  url: string,
  file: Blob,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url, true)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(e.loaded, e.total)
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) onProgress(file.size, file.size)
        resolve()
      } else {
        reject(new DirectUploadError(`上传失败 (HTTP ${xhr.status})`, xhr.status))
      }
    }
    xhr.onerror = () => reject(new DirectUploadError('网络异常，上传中断', 0))
    xhr.onabort = () => reject(new DirectUploadError('已取消上传', -1))
    if (signal) {
      if (signal.aborted) {
        xhr.abort()
        return
      }
      signal.addEventListener('abort', () => xhr.abort(), { once: true })
    }
    xhr.send(file)
  })
}
