import { api } from './client'

export interface AuditLogItem {
  id: number
  code: string
  trace_id: string
  user_id: number | null
  user_name: string
  role_name: string
  module: string
  action: string
  target_type: string | null
  target_id: string | null
  target_desc: string | null
  status: 'success' | 'warn' | 'failed'
  summary: string | null
  ip: string | null
  created_at: string
}

export interface AuditLogDetail extends AuditLogItem {
  before_data?: any
  after_data?: any
  user_agent?: string | null
  duration_ms?: number | null
}

export interface AuditLogPageResult {
  items: AuditLogItem[]
  total: number
  page: number
  size: number
  pages: number
}

export interface AuditLogStats {
  total: number
  success: number
  warn: number
  failed: number
}

export const logsApi = {
  list: (params?: {
    page?: number
    size?: number
    module?: string
    status?: string
    keyword?: string
    start_time?: string
    end_time?: string
  }) => api.get<AuditLogPageResult>('/audit-logs', params),
  getStats: () => api.get<AuditLogStats>('/audit-logs/stats'),
  get: (id: number) => api.get<AuditLogDetail>(`/audit-logs/${id}`),
  exportUrl: (params?: Record<string, any>) => {
    const q = new URLSearchParams(params).toString()
    return `/api/v1/audit-logs/export${q ? '?' + q : ''}`
  },
}

export interface ProcLogOption {
  value: string
  label: string
}

export interface ProcLogOptionsOut {
  stages: ProcLogOption[]
  levels: ProcLogOption[]
}

export interface ProcLogItem {
  id: number
  code: string
  batch_id?: number | null
  batch_code?: string | null
  episode_id?: number | null
  import_job_id?: number | null
  target?: string | null
  stage: string
  stage_label: string
  pipeline_stage?: number | null
  node?: string | null
  level: 'INFO' | 'WARN' | 'ERROR' | (string & {})
  state: string
  state_label: string
  attempt: number
  progress: number
  time: string
  started_at?: string | null
  finished_at?: string | null
  duration_ms?: number | null
  message: string
  user_name?: string | null
  triggered_by_name?: string | null
  operator_name?: string | null
}

export interface ProcLogDetail extends ProcLogItem {
  details: string
  error_code?: string | null
  result?: any
}

export interface ProcLogPageResult {
  items: ProcLogItem[]
  total: number
  page: number
  size: number
  pages?: number
}

export const procLogsApi = {
  list: (params?: {
    keyword?: string
    level?: string
    stage?: string
    state?: string
    batch_id?: number
    start?: string
    end?: string
    page?: number
    size?: number
    sort?: string
  }) => api.get<ProcLogPageResult>('/proc-logs', params),
  getOptions: () => api.get<ProcLogOptionsOut>('/proc-logs/options'),
  get: (id: number) => api.get<ProcLogDetail>(`/proc-logs/${id}`),
  exportUrl: (params?: Record<string, any>) => {
    const q = new URLSearchParams(params).toString()
    return `/api/v1/proc-logs/export${q ? '?' + q : ''}`
  },
}

