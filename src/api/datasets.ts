import { api } from './client'

export interface DatasetOptionOut {
  id: number
  code: string
  name: string
  scene_id: number
  status: string
}

export type ExportFormat = 'lerobot' | 'hdf5' | 'mcap' | (string & {})

export interface ExportFormatOut {
  value: ExportFormat
  label: string
  enabled: boolean
}

export type ExportItemState = 'none' | 'queued' | 'running' | 'ok' | 'unlabeled' | 'failed' | 'timeout' | (string & {})

export interface ExportItemOut {
  episode_id: number
  file_name: string
  recording?: string | null
  exportable: boolean
  state: ExportItemState
  state_label: string
  progress: number
  progress_text?: string | null
  error_msg?: string | null
  output_path?: string | null
  labeled?: boolean | null
  segment_count?: number | null
  total_frames?: number | null
  size_bytes?: number | null
  task_success?: boolean | null
  task_failure_reason?: string | null
  messages?: string[]
  job_id?: number | null
  created_at?: string | null
  finished_at?: string | null
}

export interface MergedExportRecordOut {
  job_id: number
  state: ExportItemState
  state_label: string
  progress: number
  episode_count: number
  segment_count?: number | null
  total_frames?: number | null
  size_bytes?: number | null
  output_path?: string | null
  error_msg?: string | null
  operator_name?: string | null
  created_at?: string | null
  finished_at?: string | null
}

export interface ExportStatusOut {
  enabled: boolean
  merged?: boolean
  format?: ExportFormat
  format_label?: string
  formats?: ExportFormatOut[]
  dataset_id: number
  dataset_code: string
  dataset_name: string
  output_root?: string | null
  total: number
  exported: number
  active: number
  items: ExportItemOut[]
  exports?: MergedExportRecordOut[]
}

export interface ExportSkippedOut {
  episode_id: number
  reason: string
}

export interface ExportRequestOut extends ExportStatusOut {
  queued: number[]
  skipped: ExportSkippedOut[]
}

export const datasetsApi = {
  getOptions: (params?: { scene_id?: number; keyword?: string }) =>
    api.get<DatasetOptionOut[]>('/datasets/options', params),
  getExports: (datasetId: number, format: ExportFormat = 'lerobot') =>
    api.get<ExportStatusOut>(`/datasets/${datasetId}/exports`, { format }),
  triggerExport: (datasetId: number, episodeIds?: number[], format: ExportFormat = 'lerobot') =>
    api.post<ExportRequestOut>(`/datasets/${datasetId}/export`, {
      format,
      ...(episodeIds && episodeIds.length ? { episode_ids: episodeIds } : {}),
    }),
}
