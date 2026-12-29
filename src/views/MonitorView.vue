<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import EpisodeDrawer from '@/components/tasks/EpisodeDrawer.vue'
import { useVisiblePoll } from '@/components/tasks/useVisiblePoll'
import MonitorPreview from '@/components/monitor/MonitorPreview.vue'
import MonitorTelemetry from '@/components/monitor/MonitorTelemetry.vue'
import { previewSources, selectSource } from '@/components/monitor/sources'
import {
  conveyorApi,
  episodesApi,
  teleopApi,
  type ConveyorStatusOut,
  type EpisodeListItem,
  type MonitorStreamItem,
  type StationItem,
  type TeleopMonitorOut,
  type TeleopProcessItem,
} from '@/api'
import { cfgText, DV_ST, useDevices, type Device } from '@/stores/devices'

const devicesStore = useDevices()

const loading = ref(false)
const autoRefresh = ref(true)
const selectedStationId = ref<'all' | number>('all')
const conveyor = ref<ConveyorStatusOut | null>(null)
const recentEpisodes = ref<EpisodeListItem[]>([])
const liveStreams = ref<MonitorStreamItem[]>([])
const teleopMonitor = ref<TeleopMonitorOut | null>(null)
const teleopProcesses = ref<TeleopProcessItem[]>([])
const activeEpisodeId = ref<number | null>(null)
const expanded = ref<number[]>([])
const monitorFailed = ref(false)
const streamsFailed = ref(false)
const processesFailed = ref(false)
const episodesFailed = ref(false)
const updatedAt = ref('')
const selectedKey = ref('')
const sources = computed(() => previewSources(
  liveStreams.value, devicesStore.stations, selectedStationId.value, teleopMonitor.value,
))

const activeSource = computed(() => selectSource(sources.value, selectedKey.value))
const previewRecording = computed(() => {
  const m = teleopMonitor.value
  return activeSource.value?.teleop && m?.gateway_ok !== false && m?.recording ? m.capture_label || '录制中' : ''
})

watch(sources, list => {
  if (selectedKey.value && !list.some(s => s.key === selectedKey.value)) selectedKey.value = ''
})

// 手动刷新和自动巡检共享进行中的请求，避免慢响应覆盖新数据。
function singleFlight(run: () => Promise<void>) {
  let pending: Promise<void> | undefined
  return () => {
    pending ??= run().finally(() => { pending = undefined })
    return pending
  }
}

const refreshStatus = singleFlight(async () => {
  try {
    teleopMonitor.value = await teleopApi.getMonitor(AbortSignal.timeout(8000))
    monitorFailed.value = false
    updatedAt.value = new Date().toTimeString().slice(0, 8)
  } catch {
    monitorFailed.value = true
    teleopMonitor.value = null
  }
})
const refreshStreams = singleFlight(async () => {
  try {
    const result = await teleopApi.getStreams()
    liveStreams.value = Array.isArray(result?.items) ? result.items : []
    streamsFailed.value = false
  } catch {
    streamsFailed.value = true
    liveStreams.value = []
  }
})
const refreshProcesses = singleFlight(async () => {
  try {
    const result = await teleopApi.getProcesses()
    teleopProcesses.value = Array.isArray(result) ? result : []
    processesFailed.value = false
  } catch {
    processesFailed.value = true
    teleopProcesses.value = []
  }
})

const refreshStatic = singleFlight(async () => {
  const [line, episodes] = await Promise.allSettled([
    conveyorApi.getStatus(),
    episodesApi.list({ page: 1, size: 6 }),
    devicesStore.fetchAll(),
  ])
  conveyor.value = line.status === 'fulfilled' ? line.value : null
  episodesFailed.value = episodes.status === 'rejected'
  recentEpisodes.value = episodes.status === 'fulfilled' ? episodes.value?.items ?? [] : []
})

async function refreshMonitor() {
  loading.value = true
  try {
    await Promise.all([refreshStatus(), refreshStreams(), refreshProcesses(), refreshStatic()])
  } finally {
    loading.value = false
  }
}

// 各路读数独立更新，进程查询慢时画面和控制状态仍可刷新。
for (const read of [refreshStatus, refreshStreams, refreshProcesses]) {
  useVisiblePoll(() => autoRefresh.value ? 2000 : 0, read)
}
useVisiblePoll(() => autoRefresh.value ? 10000 : 0, refreshStatic)

const stations = computed<StationItem[]>(() => devicesStore.stations)
const stationOpts = computed(() => [
  { value: 'all' as const, label: `全部工位 (${stations.value.length})` },
  ...stations.value.map((s) => ({
    value: s.id,
    label: `${s.name} (${s.is_online ? '在线' : '离线'})`,
  })),
])

const visibleStations = computed(() =>
  selectedStationId.value === 'all'
    ? stations.value
    : stations.value.filter((s) => s.id === selectedStationId.value),
)

watch(selectedStationId, id => {
  selectedKey.value = ''
  expanded.value = id === 'all' ? [] : [id]
})
function toggleStation(id: number) {
  expanded.value = expanded.value.includes(id) ? expanded.value.filter(key => key !== id) : [...expanded.value, id]
}

function devicesOfStation(stationId: number): Device[] {
  return devicesStore.list.filter((d) => d.stationId === stationId)
}

function stationReadiness(s: StationItem, devs: Device[]): { kind: 'good' | 'warn' | 'crit' | 'info' | ''; text: string } {
  const streaming = liveStreams.value.some((x) => x.station_id === s.id)
  if (streaming) return { kind: 'info', text: '采集中' }
  if (!s.is_online) return { kind: '', text: '工位离线' }
  if (!devs.length) return { kind: 'warn', text: '未绑定设备' }
  if (devs.some((d) => d.st === 'fault')) return { kind: 'crit', text: '存在故障设备' }
  if (devs.some((d) => d.st === 'online' && !d.calib)) return { kind: 'warn', text: '待完成标定' }
  if (devs.some(d => d.st === 'maint')) return { kind: 'warn', text: '设备维护中' }
  const offline = devs.filter(d => d.st === 'offline').length
  if (offline) return { kind: 'warn', text: offline === devs.length ? '设备离线' : `${offline} 台离线` }
  return { kind: 'good', text: '待机就绪' }
}

const stationRows = computed(() => visibleStations.value.map(station => {
  const devices = devicesOfStation(station.id)
  return { station, devices, status: stationReadiness(station, devices) }
}))
const onlineStationCount = computed(() => stations.value.filter((s) => s.is_online).length)
const readyDeviceCount = computed(() => devicesStore.list.filter((d) => d.st === 'online' && !!d.calib).length)
const conveyorSummary = computed(() => {
  const c = conveyor.value
  if (!c) return '未知'
  if (!c.online) return c.link === 'disabled' ? '未启用' : '离线'
  if (c.estop) return '急停锁定'
  if (c.running) return '运行中'
  return '待机停止'
})

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 16)
}
function fmtDurMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  return `${(ms / 1000).toFixed(1)} s`
}
function fmtBytes(bytes: number | null | undefined): string {
  if (!bytes) return '—'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
function verdictBadge(v: EpisodeListItem['verdict']): { kind: 'good' | 'warn' | 'crit' | ''; text: string } {
  if (v === 'ok') return { kind: 'good', text: '通过' }
  if (v === 'warn') return { kind: 'warn', text: '警告' }
  if (v === 'fail') return { kind: 'crit', text: '不通过' }
  return { kind: '', text: '未校验' }
}
</script>

<template>
  <div class="monitor-page">
    <PageHead title="实时监控" class="monitor-header">
      <span v-if="updatedAt" class="time muted num" title="遥操作状态最后刷新时间">更新于 {{ updatedAt }}</span>
      <a-button type="text" aria-label="立即刷新" title="立即刷新" :loading="loading" @click="refreshMonitor">
        <AppIcon v-if="!loading" name="refresh" />
      </a-button>
      <label class="auto">自动刷新<a-switch v-model:checked="autoRefresh" size="small" aria-label="自动刷新" /></label>
      <a-select v-model:value="selectedStationId" class="station-filter" :options="stationOpts" aria-label="选择监控工位" />
    </PageHead>

    <div class="monitor-grid">
      <div class="monitor-column">
        <MonitorPreview :sources="sources" :source="activeSource" :station-id="selectedStationId" :monitor="teleopMonitor"
          :live-label="previewRecording" @select="selectedKey = $event"
          :stream-error="streamsFailed" :loading="!updatedAt && !streamsFailed && !monitorFailed"
          @reset="selectedStationId = 'all'" @refresh="refreshMonitor" />

        <section class="card stations">
          <header>
            <h2>工位巡检</h2>
            <div class="summary num" title="全部工位汇总">
              <span>工位在线 <b>{{ onlineStationCount }}/{{ stations.length }}</b></span>
              <span>设备就绪 <b>{{ readyDeviceCount }}/{{ devicesStore.list.length }}</b></span>
              <span>辊道 <b :class="{ crit: conveyor?.estop, warn: conveyor && !conveyor.online && conveyor.link !== 'disabled' }">{{ conveyorSummary }}</b></span>
            </div>
          </header>
          <article v-for="{ station: s, devices, status } in stationRows" :key="s.id" class="station">
            <button type="button" class="station-head" :aria-expanded="expanded.includes(s.id)" @click="toggleStation(s.id)">
              <AppIcon :name="expanded.includes(s.id) ? 'down' : 'right'" size="sm" />
              <span class="station-name"><b class="cell-ellipsis" :title="s.name">{{ s.name }}</b><small class="mono">{{ s.code }}</small></span>
              <span class="muted num device-count">{{ devices.length }} 台设备</span>
              <span class="muted num disk">{{ s.disk_free_gb != null ? '剩余 ' + s.disk_free_gb.toFixed(1) + ' GB' : '—' }}</span>
              <StatusBadge :kind="status.kind" :text="status.text" plain />
            </button>
            <div v-if="expanded.includes(s.id)" class="station-body">
              <div class="meta">
                <span>主机地址 <b>{{ s.ip || '未上报' }}</b></span>
                <span>客户端 <b>{{ s.client_ver || '—' }}</b></span>
                <span>剩余磁盘 <b>{{ s.disk_free_gb != null ? s.disk_free_gb.toFixed(1) + ' GB' : '—' }}</b></span>
                <span>心跳 <b>{{ fmtTime(s.last_seen_at) }}</b></span>
              </div>
              <div v-for="d in devices" :key="d.numericId" class="station-device">
                <div class="device-info">
                  <b>{{ d.name }}</b><small>{{ d.type }} · {{ cfgText(d.type, d.cfg) }}</small>
                </div>
                <span :class="d.calib ? 'muted' : 'warn'">{{ d.calib ? '已标定' : '未标定' }}</span>
                <StatusBadge :kind="DV_ST[d.st][0]" :text="DV_ST[d.st][1]" plain />
                <small v-if="d.statusNote" class="note">{{ d.statusNote }}</small>
              </div>
              <p v-if="!devices.length" class="muted">该工位暂未绑定设备</p>
            </div>
          </article>
          <EmptyState v-if="!stationRows.length" icon="cpu" :title="devicesStore.loading ? '正在加载工位' : '暂无采集工位'" />
        </section>
      </div>
      <div class="monitor-column">
        <MonitorTelemetry :monitor="teleopMonitor" :processes="teleopProcesses" :failed="monitorFailed"
          :processes-failed="processesFailed" :show-recording="!previewRecording" />

        <section class="card recent">
          <header><h2>最近入库</h2><span class="muted">全部工位</span></header>
          <button v-for="ep in recentEpisodes" :key="ep.id" type="button" class="episode" @click="activeEpisodeId = ep.id">
            <span class="filename">
              <b class="cell-ellipsis" :title="ep.file_name">{{ ep.file_name }}</b>
              <small class="cell-ellipsis">{{ ep.scene_name || '未分场景' }} · {{ fmtDurMs(ep.duration_ms) }} · {{ fmtBytes(ep.size_bytes) }}</small>
            </span>
            <StatusBadge :kind="verdictBadge(ep.verdict).kind" :text="verdictBadge(ep.verdict).text" plain />
            <AppIcon name="right" size="sm" />
          </button>
          <EmptyState v-if="!recentEpisodes.length" icon="inbox" :title="episodesFailed ? '入库记录获取失败' : '暂无入库记录'" />
        </section>
      </div>
    </div>
  </div>
  <EpisodeDrawer :episode-id="activeEpisodeId" @close="activeEpisodeId = null" />
</template>

<style scoped>
.monitor-page { container: monitor / inline-size; min-width: 0; }
.monitor-header { align-items: center; margin-bottom: 16px; }
.monitor-header :deep(.head-actions) { gap: 8px; }
.time { font-size: 12.5px; }
.auto { display: flex; gap: 10px; align-items: center; padding-inline: 16px; border-left: 1px solid var(--line); font-size: 13px; }
.station-filter { width: 186px; }
.monitor-grid {
  display: grid; grid-template-columns: minmax(0, 1fr) clamp(300px, 30%, 420px);
  gap: 16px; align-items: start; font-size: 13px;
}
.monitor-column { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
header, .summary, .meta, .station-device, .episode {
  display: flex; align-items: center; gap: 12px;
}
header { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--row-line); min-height: 52px; padding: 10px 16px; }
h2 { font-size: 15px; color: var(--title); font-weight: 600; }
b { font-weight: 500; }
small, .meta, .summary { color: var(--muted); font-size: 12.5px; }
.summary { gap: 20px; flex-wrap: wrap; }
.meta b, .summary b { color: var(--text); margin-left: 4px; }
.summary b.crit { color: var(--crit); }
.summary b.warn, .warn { color: var(--warn); }
.station + .station, .episode + .episode { border-top: 1px solid var(--row-line); }
.station-head, .episode { width: 100%; padding: 12px 16px; border: 0; background: transparent; text-align: left; }
.station-head:hover, .episode:hover, .station-head[aria-expanded="true"] { background: var(--btn-hover-bg); }
.station-head { display: grid; grid-template-columns: auto minmax(0, 1fr) 15% 23% 100px; align-items: center; gap: 8px; min-height: 55px; }
.station-name, .device-info { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.station-name b { width: auto; }
.station-name small { flex: none; }
.station-head :deep(.badge) { justify-self: end; }
.station-head .ic, .episode .ic { color: var(--muted); }
.station-body { background: var(--surface); padding: 0 16px 8px; border-radius: 0 0 8px 8px; }
.meta { flex-wrap: wrap; gap: 5px 20px; padding: 12px 0; }
.station-device { border-top: 1px solid var(--row-line); padding: 10px 0; flex-wrap: wrap; row-gap: 3px; }
.device-info { flex: 1; flex-wrap: wrap; gap: 2px 10px; overflow-wrap: anywhere; }
.note { flex: 1 0 100%; overflow-wrap: anywhere; }
.episode { gap: 6px; padding-block: 10px; }
.episode .filename { min-width: 0; flex: 1; }
.filename small { margin-top: 2px; }
@container monitor (max-width: 980px) {
  .station-name { flex-direction: column; gap: 1px; }
  .station-name b { max-width: 100%; }
  .summary { gap: 5px 14px; }
}
@container monitor (max-width: 859px) {
  .monitor-grid { grid-template-columns: minmax(0, 1fr); }
  .monitor-column { display: contents; }
  .stations { order: 1; }
  .recent { order: 2; }
}
@container monitor (max-width: 660px) {
  .time, .disk { display: none; }
  .station-head { grid-template-columns: auto minmax(0, 1fr) auto 96px; }
  .auto { padding-inline: 10px; }
  .station-filter { width: 152px; }
}
@container monitor (max-width: 470px) {
  .monitor-header { gap: 10px; }
  .monitor-header :deep(.head-actions) { width: 100%; gap: 4px; }
  .station-filter { flex: 1; min-width: 110px; }
  .auto { padding-inline: 6px; gap: 6px; }
  .station-head { grid-template-columns: auto minmax(0, 1fr) auto; }
  .device-count { display: none; }
  .monitor-grid { gap: 12px; }
}
</style>
