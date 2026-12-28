import { api } from './client'

export interface MonitorStreamChannel {
  id: string
  name: string
  fps_or_hz: string
  preview_url?: string | null
}

export interface MonitorStreamItem {
  station_id: number | null
  scene_name: string
  task_code: string
  sync_offset_ms?: number | null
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
  joint_deg?: (number | null)[] | null
  force_n?: (number | null)[]
  torque_nm?: (number | null)[]
}

export interface TeleopMonitorOut {
  online: boolean
  reported_age_s?: number | null
  server_time?: string
  control_enabled?: boolean
  motion_enabled?: boolean
  busy?: boolean
  gateway_ok?: boolean
  session_state?: string | null
  loop_state?: string | null
  paused?: boolean
  session_label?: string | null
  capture_state?: string | null
  capture_label?: string | null
  recording?: boolean
  error?: string | null
  max_age_ms?: number | null
  stream_url?: string | null
  devices?: TeleopDeviceItem[]
  arms?: TeleopArmItem[]
}

export interface TeleopProcessItem {
  name: string
  label: string
  running: boolean
  pid?: number | null
  log_path?: string | null
}

export interface TeleopDebugOut {
  bridge: boolean
  mqtt: boolean
  status: TeleopMonitorOut
  runtime_state?: Record<string, any> | null
  messages?: Array<Record<string, any>>
}

export type TeleopControlAction =
  | 'start_vr'
  | 'stop_vr'
  | 'start_runtime'
  | 'stop_runtime'
  | 'kill_runtime'
  | 'teleop_start'
  | 'pause'
  | 'capture_start'
  | 'capture_stop'

export interface TeleopControlOut {
  action: TeleopControlAction | string
  label?: string
  state?: string | null
  message?: string
}

export const teleopApi = {
  getStreams() {
    return api.get<MonitorStreamsOut>('/monitor/streams')
  },
  getMonitor(signal?: AbortSignal) {
    return api.get<TeleopMonitorOut>('/monitor/teleop', undefined, { signal })
  },
  getProcesses() {
    return api.get<TeleopProcessItem[]>('/monitor/teleop/processes')
  },
  getDebug(limit = 50) {
    return api.get<TeleopDebugOut>('/monitor/teleop/debug', { limit })
  },
  control(action: TeleopControlAction) {
    const timeout = action === 'teleop_start' ? 100_000 : 45_000
    return api.post<TeleopControlOut>('/teleop/control', { action }, { signal: AbortSignal.timeout(timeout) })
  },
}
