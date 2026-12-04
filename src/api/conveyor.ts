import { api } from './client'

export type ConveyorLinkState = 'online' | 'silent' | 'disconnected' | 'gateway_down' | 'disabled' | (string & {})
export type ConveyorStopReason = 'none' | 'estop' | 'photo' | 'remote' | 'local' | (string & {})

export interface ConveyorStatusOut {
  online: boolean
  link: ConveyorLinkState
  link_text: string
  updated_at?: string | null
  running?: boolean | null
  estop?: boolean | null
  sensor_triggered?: boolean | null
  photo_stop_enabled?: boolean | null
  sensor_delay_ms?: number | null
  stop_reason?: ConveyorStopReason | null
  stop_reason_text?: string | null
}

export const conveyorApi = {
  getStatus: () => api.get<ConveyorStatusOut>('/conveyor/status'),
  start: () => api.post<ConveyorStatusOut>('/conveyor/start'),
  stop: () => api.post<ConveyorStatusOut>('/conveyor/stop'),
  setSensorDelay: (delay_ms: number) =>
    api.put<ConveyorStatusOut>('/conveyor/sensor-delay', { delay_ms }),
  setPhotoStop: (enabled: boolean) =>
    api.put<ConveyorStatusOut>('/conveyor/photo-stop', { enabled }),
}
