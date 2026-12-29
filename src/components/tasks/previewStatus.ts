import type { TeleopMonitorOut, TeleopProcessItem } from '@/api'

export interface PreviewProgramItem {
  key: string
  label: string
  online: boolean
  warn?: boolean
  statusText: string
  tooltip?: string
}

export interface PreviewProgramGroups {
  control: PreviewProgramItem
  algorithms: PreviewProgramItem[]
}

const HIDDEN_LABEL_RE = /预处理|标注|导出/
const HIDDEN_NAME_RE = /preprocess|pre_process|preproc|annotat|export/i
const CONTROL_LABEL_RE = /控制程序/
const CONTROL_NAME_RE = /^(?:teleop[_-]?)?(?:control[_-]?)?runtime$|^(?:teleop[_-]?)?control(?:ler)?(?:[_-]?(?:proc|process|service|daemon|app))?$/i

export function isHiddenPreviewProcess(proc: TeleopProcessItem): boolean {
  const label = (proc.label || '').trim()
  const name = (proc.name || '').trim()
  return HIDDEN_LABEL_RE.test(label) || HIDDEN_NAME_RE.test(name)
}

export function isControlProcess(proc: TeleopProcessItem): boolean {
  const label = (proc.label || '').trim()
  const name = (proc.name || '').trim()
  return CONTROL_LABEL_RE.test(label) || CONTROL_NAME_RE.test(name)
}

export function previewPrograms(
  monitor: TeleopMonitorOut | null,
  processes: TeleopProcessItem[] = [],
): PreviewProgramGroups {
  const gatewayOk = monitor?.gateway_ok !== false
  const online = Boolean(monitor?.online)

  const control: PreviewProgramItem = monitor && !gatewayOk
    ? {
        key: 'control',
        label: '控制程序',
        online: false,
        warn: true,
        statusText: '网关异常',
        tooltip: '平台消息网关异常，暂无法接收控制程序上报',
      }
    : {
        key: 'control',
        label: '控制程序',
        online,
        statusText: online ? '在线' : '离线',
      }

  const algorithms: PreviewProgramItem[] = []
  const seen = new Set<string>()
  const list = Array.isArray(processes) ? processes : []

  for (const proc of list) {
    if (!proc || isHiddenPreviewProcess(proc) || isControlProcess(proc)) continue
    const name = (proc.name || '').trim()
    const rawLabel = (proc.label || '').trim()
    const key = name || rawLabel
    if (!key || seen.has(key)) continue
    seen.add(key)

    const label = rawLabel || name
    const running = Boolean(proc.running)
    const tooltip = running && proc.pid != null
      ? (name ? `${name} · PID ${proc.pid}` : `PID ${proc.pid}`)
      : name && name !== label
        ? name
        : undefined

    algorithms.push({
      key,
      label,
      online: running,
      statusText: running ? '在线' : '离线',
      ...(tooltip ? { tooltip } : {}),
    })
  }

  return { control, algorithms }
}

export function vrRunning(processes: TeleopProcessItem[]): boolean | undefined {
  const vr = processes.find(p => /^vr(?:[_-]voice)?$/i.test(p?.name))
    ?? processes.find(p => /\bVR\b/i.test(p?.label))
  return typeof vr?.running === 'boolean' ? vr.running : undefined
}

export function teleopSession(m: TeleopMonitorOut | null) {
  if (!m || m.gateway_ok === false) return { text: '未知', kind: 'warn' }
  if (m.busy) return { text: '回零中', kind: 'warn' }
  if (!m.online) return { text: '未启动', kind: '' }
  if (m.paused) return { text: '已暂停', kind: 'warn' }
  return { text: m.session_label || '—', kind: m.session_state === 'RUNNING' ? 'good' : '' }
}
