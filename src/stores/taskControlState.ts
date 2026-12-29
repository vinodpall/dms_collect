import type { TaskRecordingItem, TeleopControlAction, TeleopMonitorOut } from '@/api'

/** 只读机器状态。session_label / capture_label 仅供展示，不能据此发送动作。 */
export function sessionReady(m: TeleopMonitorOut) {
  return m.online && m.gateway_ok !== false && !m.busy && !m.paused &&
    m.session_state?.toUpperCase() === 'RUNNING'
}

export function savingReported(m: TeleopMonitorOut | null) {
  return ['SAVING', 'COPYING'].includes(m?.capture_state?.toUpperCase() ?? '')
}

// 只有明确的在线上报能纠正本地的停止时间，离线、回零和保存中的旧读数不能放行操作。
export function saveMonitorState(m: TeleopMonitorOut | null) {
  if (!m || m.gateway_ok === false || m.busy) return 'unknown'
  if (savingReported(m)) return 'saving'
  if (m.recording === false) return 'stopped'
  return m.online && m.recording === true ? 'recording' : 'unknown'
}

interface ControlContext {
  hasTask: boolean
  recording: boolean
  saving: boolean
  uncertain: boolean
}

/** 页面按钮与发指令前的二次校验使用相同规则。 */
export function controlAllowed(action: TeleopControlAction, m: TeleopMonitorOut, ctx: ControlContext) {
  if (!m.control_enabled || m.gateway_ok === false) return false
  if (action === 'kill_runtime') return m.online || !!m.busy
  if (ctx.uncertain || m.busy || ctx.saving || savingReported(m)) return false
  if (action === 'capture_stop') return m.online && !!m.recording
  if (ctx.recording || m.recording) return false
  switch (action) {
    case 'start_vr':
    case 'stop_vr':
    case 'start_runtime': return !m.online
    case 'stop_runtime': return m.online
    case 'pause': return sessionReady(m)
    case 'teleop_start': return ctx.hasTask && m.online && m.motion_enabled === true && !m.paused && !sessionReady(m)
    case 'capture_start': return ctx.hasTask && sessionReady(m)
  }
}

export function captureKeys(list: TaskRecordingItem[]) {
  return new Set(list.map(r => r.dir))
}

/** 已存在的目录改状态、同一条重复上报，均不应产生新的保存回执。 */
export function savedRecording(list: TaskRecordingItem[], before: Set<string>, owner: number | null) {
  const added = list.filter(r => !before.has(r.dir) && (r.task_id == null || r.task_id === owner))
  if (added.some(r => r.state === 'copying')) return
  return added.find(r => ['ready', 'importing', 'imported', 'incomplete', 'missing', 'discarded'].includes(r.state))
}
