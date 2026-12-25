import { api } from './client'

export interface MonitorStreamChannel {
  id: string
  name: string
  kind?: string
  fps_or_hz: string
  latency_ms?: number
  drop_pct?: number
  preview_url?: string | null
}

export interface MonitorStreamItem {
  station_id: number | null
  scene_name: string
  task_code: string
  operator_name?: string | null
  sync_offset_ms: number
  started_at?: string | null
  channels: MonitorStreamChannel[]
}

export interface MonitorStreamsOut {
  items: MonitorStreamItem[]
}

export interface TeleopDeviceItem {
  key: string
  name: string
  type: 'arm' | 'hand' | 'camera' | string
  connected: boolean
  age_ms?: number | null
  dropped_frames?: number | null
  error?: string | null
}

export interface TeleopArmItem {
  side: 'left' | 'right' | string
  enabled: boolean
  joint_deg: (number | null)[]
  force_n: (number | null)[]
  torque_nm: (number | null)[]
}

export interface TeleopMonitorOut {
  online: boolean
  control_enabled?: boolean
  reported_age_s?: number | null
  session_state?: string | null
  session_label?: string | null
  capture_state?: string | null
  capture_label?: string | null
  recording?: boolean
  error?: string | null
  stream_url?: string | null
  devices?: TeleopDeviceItem[]
  arms?: TeleopArmItem[]
}

export type TeleopControlAction =
  | 'start_vr'
  | 'stop_vr'
  | 'start_runtime'
  | 'stop_runtime'
  | 'pause'
  | 'capture_start'
  | 'capture_stop'

export interface TeleopControlOut {
  action: TeleopControlAction | string
  label?: string
  state?: string
  message?: string
}

export const teleopApi = {
  getStreams() {
    return api.get<MonitorStreamsOut>('/monitor/streams')
  },
  getMonitor() {
    return api.get<TeleopMonitorOut>('/monitor/teleop')
  },
  control(action: TeleopControlAction) {
    return api.post<TeleopControlOut>('/teleop/control', { action })
  },
}
