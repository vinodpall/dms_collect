import type { MonitorStreamChannel, MonitorStreamItem, StationItem, TeleopMonitorOut } from '@/api'

export interface PreviewSource {
  key: string
  label: string
  teleop: boolean
  channels: MonitorStreamChannel[]
  stream?: MonitorStreamItem
}

// 工位画面必须属于所选工位。无工位编号的推流和独立的头部预览仅在全局视图提供。
export function previewSources(
  streams: MonitorStreamItem[],
  stations: StationItem[],
  stationId: number | 'all',
  monitor: TeleopMonitorOut | null,
): PreviewSource[] {
  const sources: PreviewSource[] = []
  for (const stream of streams) {
    const id = stream.station_id
    if (stationId !== 'all' && id !== stationId) continue
    const label = id == null ? '全局遥操作' : stations.find(s => s.id === id)?.name || `工位 #${id}`
    sources.push({
      key: `${id ?? 'teleop'}:${stream.task_code}`,
      label,
      teleop: id == null,
      channels: stream.channels ?? [],
      stream,
    })
  }
  if (stationId === 'all' && monitor?.online && monitor.gateway_ok !== false && monitor.stream_url) {
    sources.push({
      key: 'head',
      label: '头部相机',
      teleop: true,
      channels: [{ id: 'head', name: '头部相机', fps_or_hz: 'MJPEG', preview_url: monitor.stream_url }],
    })
  }
  return sources
}

export function selectSource(sources: PreviewSource[], key: string) {
  const playable = sources.filter(s => s.channels.some(ch => ch.preview_url))
  return sources.find(s => s.key === key) ?? playable.find(s => s.stream && s.teleop) ??
    playable[0] ?? sources[0]
}
