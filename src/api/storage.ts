import { api } from './client'

export type BackupTaskKey = 'database' | 'episodes'
export type BackupPeriod = 'hourly' | 'daily' | 'weekly'
export type BackupScope = 'completed' | 'approved'

export interface FolderOut {
  key?: string | null
  label: string
  path?: string | null
  size_bytes?: number | null
}

export interface DiskOut {
  key: string
  kind: 'HDD' | 'SSD' | string
  label: string
  mount: string
  mounted: boolean
  total_bytes?: number | null
  used_bytes?: number | null
  free_bytes?: number | null
  used_percent?: number | null
  temperature?: number | null
  smart: 'ok' | 'bad' | 'unknown' | string
  smart_label: string
  smart_detail?: string | null
  daily_growth_bytes?: number | null
  days_left?: number | null
  level: 'ok' | 'warn' | 'crit' | string
  warnings?: string[]
  folders?: FolderOut[]
  folders_at?: string | null
}

export interface SeriesOut {
  cpu_percent: (number | null)[]
  mem_used_bytes: (number | null)[]
  disk_read_bps: (number | null)[]
  disk_write_bps: (number | null)[]
  net_rx_bps: (number | null)[]
  net_tx_bps: (number | null)[]
}

export interface MetricsOut {
  cpu_percent?: number | null
  cpu_temperature?: number | null
  mem_used_bytes?: number | null
  mem_total_bytes?: number | null
  disk_read_bps?: number | null
  disk_write_bps?: number | null
  net_rx_bps?: number | null
  net_tx_bps?: number | null
  series: SeriesOut
}

export interface ServerOut {
  key: string
  name: string
  role: string
  state: 'online' | 'offline' | 'pending' | string
  state_label: string
  online: boolean
  uptime_seconds?: number | null
  sampled_at?: string | null
  level: 'ok' | 'warn' | 'crit' | string
  warnings?: string[]
  disks?: DiskOut[]
  metrics: MetricsOut
}

export interface ServersOut {
  servers: ServerOut[]
}

export interface BackupRecordOut {
  id: number
  trigger: 'auto' | 'manual' | string
  trigger_label: string
  state: 'queued' | 'running' | 'ok' | 'failed' | string
  state_label: string
  progress?: number
  progress_text?: string | null
  size_bytes?: number
  file_count?: number
  duration_seconds?: number | null
  detail?: string | null
  target_path?: string | null
  created_by_name?: string | null
  created_at: string
  started_at?: string | null
  finished_at?: string | null
}

export interface BackupTaskOut {
  key: BackupTaskKey | string
  name: string
  mode: 'full' | 'incremental' | string
  mode_label: string
  source: string
  source_name: string
  target: string
  target_name: string
  target_path: string
  enabled: boolean
  period: BackupPeriod | string
  period_label: string
  next_run_at?: string | null
  state: 'never' | 'queued' | 'running' | 'ok' | 'failed' | string
  state_label: string
  progress?: number | null
  progress_text?: string | null
  last_record?: BackupRecordOut | null
  last_success?: BackupRecordOut | null
  can_run: boolean
  blocked_reason?: string | null
  estimate_bytes?: number | null
  target_free_bytes?: number | null
}

export interface BackupTasksOut {
  tasks: BackupTaskOut[]
}

export interface BackupRecordPageOut {
  items: BackupRecordOut[]
  total: number
  page: number
  size: number
  pages: number
}

export interface DatabasePlan {
  enabled: boolean
  period: BackupPeriod
  time: string
  weekday: number
  retention: number
  compress: boolean
  verify: boolean
}

export interface DatabasePlanOut extends DatabasePlan {
  next_run_at?: string | null
}

export interface EpisodesPlan {
  enabled: boolean
  period: BackupPeriod
  time: string
  weekday: number
  scope: BackupScope
  limit: number
  retries: number
}

export interface EpisodesPlanOut extends EpisodesPlan {
  next_run_at?: string | null
}

export interface AlertSettings {
  warning: number
  critical: number
  days: number
  failed: boolean
  offline: boolean
}

export interface StorageDefaultsOut {
  database: DatabasePlan
  episodes: EpisodesPlan
  alerts: AlertSettings
}

export interface StorageSettingsOut {
  database: DatabasePlanOut
  episodes: EpisodesPlanOut
  alerts: AlertSettings
  defaults: StorageDefaultsOut
}

export interface StorageSettingsIn {
  database?: DatabasePlan | null
  episodes?: EpisodesPlan | null
  alerts?: AlertSettings | null
}

export const storageApi = {
  getServers() {
    return api.get<ServersOut>('/storage/servers')
  },
  getBackups() {
    return api.get<BackupTasksOut>('/storage/backups')
  },
  getBackupRecords(
    taskKey: string,
    params?: { page?: number; size?: number; sort?: string },
  ) {
    return api.get<BackupRecordPageOut>(`/storage/backups/${taskKey}/records`, params)
  },
  runBackup(taskKey: string) {
    return api.post<BackupRecordOut>(`/storage/backups/${taskKey}/run`)
  },
  getSettings() {
    return api.get<StorageSettingsOut>('/storage/settings')
  },
  saveSettings(data: StorageSettingsIn) {
    return api.put<StorageSettingsOut>('/storage/settings', data)
  },
}
