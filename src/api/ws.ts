import { getToken } from './client'

export interface TeleopRecordedPayload {
  dir: string
  task_id?: number | null
  recorded_frames?: number
  dropped_frames?: number
}

type RecordedHandler = (ev: TeleopRecordedPayload) => void

const handlers = new Set<RecordedHandler>()
let ws: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let retryCount = 0
let logoutBound = false
const MAX_RETRIES = 5
const CHANNEL = 'import:local'

function buildWsUrl(token: string): string {
  const customBase = (import.meta.env.VITE_WS_URL as string | undefined)?.trim()
  const base = customBase
    ? customBase.replace(/\/+$/, '')
    : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/v1`
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}token=${encodeURIComponent(token)}`
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
}

function closeSocket() {
  clearReconnectTimer()
  retryCount = 0
  if (ws) {
    const old = ws
    ws = null
    old.onopen = null
    old.onmessage = null
    old.onerror = null
    old.onclose = null
    try {
      old.close()
    } catch {
      /* ignore */
    }
  }
}

function bindLogoutListener() {
  if (logoutBound || typeof window === 'undefined') return
  logoutBound = true
  window.addEventListener('dms:logout', closeSocket)
}

function parseRecordedMessage(raw: string): TeleopRecordedPayload | null {
  try {
    const msg = JSON.parse(raw)
    if (!msg || typeof msg !== 'object') return null
    const eventName = msg.event || msg.type || msg.name
    if (eventName !== 'teleop.recorded') return null
    const payload =
      msg.data && typeof msg.data === 'object'
        ? msg.data
        : msg.payload && typeof msg.payload === 'object'
          ? msg.payload
          : msg
    const dir = typeof payload.dir === 'string' ? payload.dir : ''
    if (!dir) return null
    const rawTaskId = payload.task_id
    const taskId = rawTaskId === null || rawTaskId === undefined ? null : Number(rawTaskId)
    return {
      dir,
      task_id: Number.isFinite(taskId) ? taskId : null,
      recorded_frames:
        typeof payload.recorded_frames === 'number' ? payload.recorded_frames : undefined,
      dropped_frames:
        typeof payload.dropped_frames === 'number' ? payload.dropped_frames : undefined,
    }
  } catch {
    return null
  }
}

function scheduleReconnect() {
  if (!handlers.size || retryCount >= MAX_RETRIES) return
  clearReconnectTimer()
  const delay = Math.min(16000, 1000 * Math.pow(2, retryCount))
  retryCount += 1
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    if (handlers.size) ensureConnected()
  }, delay)
}

function ensureConnected() {
  if (typeof window === 'undefined' || !handlers.size) return
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return
  const token = getToken()
  if (!token) return
  bindLogoutListener()
  try {
    const socket = new WebSocket(buildWsUrl(token))
    ws = socket
    socket.onopen = () => {
      retryCount = 0
      try {
        socket.send(JSON.stringify({ action: 'subscribe', channel: CHANNEL }))
      } catch {
        /* ignore */
      }
    }
    socket.onmessage = (evt) => {
      if (typeof evt.data !== 'string') return
      const parsed = parseRecordedMessage(evt.data)
      if (!parsed) return
      handlers.forEach((fn) => {
        try {
          fn(parsed)
        } catch {
          /* ignore subscriber error */
        }
      })
    }
    socket.onerror = () => {
      /* rely on onclose for backoff */
    }
    socket.onclose = () => {
      if (ws === socket) ws = null
      scheduleReconnect()
    }
  } catch {
    scheduleReconnect()
  }
}

export function subscribeTeleopRecorded(handler: RecordedHandler): () => void {
  handlers.add(handler)
  ensureConnected()
  return () => {
    handlers.delete(handler)
    if (!handlers.size) {
      closeSocket()
    }
  }
}
