import { api } from './client'

export interface DatasetOptionOut {
  id: number
  code: string
  name: string
  scene_id: number
  status: string
}

export type ExportItemState = 'none' | 'queued' | 'running' | 'ok' | 'failed' | 'timeout' | (string & {})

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
  messages?: string[]
  job_id?: number | null
  created_at?: string | null
  finished_at?: string | null
}

export interface ExportStatusOut {
  enabled: boolean
  dataset_id: number
  dataset_code: string
  dataset_name: string
  output_root?: string | null
  total: number
  exported: number
  active: number
  items: ExportItemOut[]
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
  getExports: (datasetId: number) =>
    api.get<ExportStatusOut>(`/datasets/${datasetId}/exports`),
  triggerExport: (datasetId: number, episodeIds?: number[]) =>
    api.post<ExportRequestOut>(
      `/datasets/${datasetId}/export`,
      episodeIds && episodeIds.length ? { episode_ids: episodeIds } : {}
    ),
}
