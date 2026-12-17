<script setup lang="ts">
/**
 * 实时监控（MonitorView）—— 双态自适应架构：
 * 1. 非采集时段（待机巡检态）：基于真实工位（stationsApi）、设备台账（devicesApi）、产线辊道（conveyorApi）与最近入库流水（episodesApi），
 *    展示各采集工位在线/磁盘/心跳、传感器通道就绪与标定状态、异常硬件预警及最近录制校验结果。
 * 2. 采集进行时段（实况推流态）：预留 GET /api/v1/monitor/streams（或 WebSocket /ws/v1/monitor/stations/:id），
 *    当工位上报活跃采集流时，自动切换至多画面实时预览与时序同步遥测面板。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import EpisodeDrawer from '@/components/tasks/EpisodeDrawer.vue'
import {
  api,
  conveyorApi,
  episodesApi,
  type ConveyorStatusOut,
  type EpisodeListItem,
  type StationItem,
} from '@/api'
import { cfgText, DV_ST, useDevices, type Device } from '@/stores/devices'
import { useSession } from '@/stores/session'

interface LiveStreamChannel {
  id: string
  name: string
  kind: 'video' | 'sensor'
  fps_or_hz: string
  latency_ms?: number
  drop_pct?: number
  preview_url?: string
}
interface StationLiveStream {
  station_id: number
  task_code: string
  scene_name: string
  operator_name?: string
  sync_offset_ms: number
  started_at: string
  channels: LiveStreamChannel[]
}

const router = useRouter()
const session = useSession()
const devicesStore = useDevices()

const loading = ref(false)
const autoRefresh = ref(true)
const selectedStationId = ref<'all' | number>('all')
const layoutMode = ref<'grid22' | 'pip' | 'single'>('grid22')

const conveyor = ref<ConveyorStatusOut | null>(null)
const recentEpisodes = ref<EpisodeListItem[]>([])
const liveStreams = ref<StationLiveStream[]>([])
const activeEpisodeId = ref<number | null>(null)

let pollTimer: ReturnType<typeof setInterval> | undefined

async function refreshMonitor(silent = false) {
  if (!silent) loading.value = true
  await Promise.allSettled([
    devicesStore.fetchAll(),
    conveyorApi
      .getStatus()
      .then((res) => {
        if (res) conveyor.value = res
      })
      .catch(() => {}),
    episodesApi
      .list({ page: 1, size: 6 })
      .then((res) => {
        recentEpisodes.value = Array.isArray(res?.items) ? res.items : []
      })
      .catch(() => {}),
    // 预留实时采集推流探针（后端未实现时保持空数组，即进入真实待机巡检态）
    api
      .get<{ items?: StationLiveStream[] }>('/monitor/streams')
      .then((res) => {
        liveStreams.value = Array.isArray(res?.items) ? res.items : []
      })
      .catch(() => {
        liveStreams.value = []
      }),
  ])
  if (!silent) loading.value = false
}

onMounted(() => {
  refreshMonitor()
  pollTimer = setInterval(() => {
    if (autoRefresh.value && document.visibilityState === 'visible') {
      refreshMonitor(true)
    }
  }, 10000)
})

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
})

const stations = computed<StationItem[]>(() => devicesStore.stations)
const stationOpts = computed(() => [
  { value: 'all' as const, label: `全部采集工位 (${stations.value.length})` },
  ...stations.value.map((s) => ({
    value: s.id,
    label: `${s.name} (${s.is_online ? '在线' : '离线'})`,
  })),
])

const visibleStations = computed(() =>
  selectedStationId.value === 'all'
    ? stations.value
    : stations.value.filter((s) => s.id === selectedStationId.value)
)

const activeStationStream = computed<StationLiveStream | null>(() => {
  if (selectedStationId.value === 'all') return liveStreams.value[0] || null
  return liveStreams.value.find((x) => x.station_id === selectedStationId.value) || null
})

function devicesOfStation(stationId: number): Device[] {
  return devicesStore.list.filter((d) => d.stationId === stationId)
}

function stationReadiness(s: StationItem): { kind: 'good' | 'warn' | 'crit' | 'info' | ''; text: string } {
  const streaming = liveStreams.value.some((x) => x.station_id === s.id)
  if (streaming) return { kind: 'info', text: '采集中' }
  if (!s.is_online) return { kind: '', text: '工位离线' }
  const devs = devicesOfStation(s.id)
  if (!devs.length) return { kind: 'warn', text: '未绑定设备' }
  if (devs.some((d) => d.st === 'fault')) return { kind: 'crit', text: '存在故障设备' }
  if (devs.some((d) => d.st === 'online' && !d.calib)) return { kind: 'warn', text: '待完成标定' }
  if (devs.every((d) => d.st !== 'online')) return { kind: 'warn', text: '设备离线' }
  return { kind: 'good', text: '待机就绪' }
}

/* 顶部汇总指标 */
const onlineStationCount = computed(() => stations.value.filter((s) => s.is_online).length)
const readyDeviceCount = computed(() => devicesStore.list.filter((d) => d.st === 'online' && !!d.calib).length)
const conveyorSummary = computed(() => {
  const c = conveyor.value
  if (!c || !c.online) return { text: c?.link === 'disabled' ? '未启用' : '离线', sub: c?.link_text || 'PLC 控制器未连接', kind: 'warn' as const }
  if (c.estop) return { text: '急停锁定', sub: '需现场物理复位后启动', kind: 'crit' as const }
  if (c.running) return { text: '运行中', sub: c.sensor_triggered ? '光电：物料到位' : '光电：畅通无遮挡', kind: 'good' as const }
  return { text: '待机停止', sub: c.photo_stop_enabled ? `光电停车已开 (${c.sensor_delay_ms} ms)` : '控制器在线就绪', kind: 'info' as const }
})

/* 待排查硬件列表 */
const attentionDevices = computed(() =>
  devicesStore.list.filter((d) => d.st === 'fault' || d.st === 'offline' || (d.st === 'online' && !d.calib))
)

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
  <PageHead title="实时监控">
    <a-select v-model:value="selectedStationId" style="width:210px" :options="stationOpts" aria-label="选择监控工位" />
    <a-button @click="autoRefresh = !autoRefresh">
      <AppIcon :name="autoRefresh ? 'pause' : 'play'" size="sm" />
      <span>{{ autoRefresh ? '自动巡检中' : '已暂停巡检' }}</span>
    </a-button>
  </PageHead>

  <!-- 顶部硬件链路状态概览 -->
  <div class="grid g4 mon-kpis">
    <div class="card kpi" style="cursor:default">
      <span class="k">采集工位在线</span>
      <span class="v num">{{ onlineStationCount }}<small>/ {{ stations.length }} 个</small></span>
      <span class="d">
        <span class="dot-s" :class="onlineStationCount > 0 ? 'good' : ''" />
        {{ stations.length ? '边缘采集节点心跳巡检' : '暂未在设备管理中配置工位' }}
      </span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">传感器就绪（在线且已标定）</span>
      <span class="v num">{{ readyDeviceCount }}<small>/ {{ devicesStore.list.length }} 台</small></span>
      <span class="d">
        <template v-if="attentionDevices.length">
          <span class="dot-s warn" />{{ attentionDevices.length }} 台设备离线、故障或待标定
        </template>
        <template v-else>所有已登记传感器均就绪</template>
      </span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">产线辊道控制器</span>
      <span class="v">{{ conveyorSummary.text }}</span>
      <span class="d">
        <span class="dot-s" :class="conveyorSummary.kind" />{{ conveyorSummary.sub }}
      </span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">当前采集推流</span>
      <span class="v num">{{ liveStreams.length }}<small>个活跃工位</small></span>
      <span class="d">
        <span class="dot-s" :class="liveStreams.length ? 'good live' : ''" />
        {{ liveStreams.length ? '实时接收多模态遥测流' : '非采集时段 · 处于工位待机巡检态' }}
      </span>
    </div>
  </div>

  <div class="grid g-main mon-main">
    <!-- 态 A：有实时采集推流时展示多画面监控视窗 -->
    <div v-if="activeStationStream" class="card mon-live">
      <div class="card-head">
        <div class="row" style="gap:10px">
          <StatusBadge kind="info" text="实时采集中" />
          <h2>{{ activeStationStream.scene_name }} · {{ activeStationStream.task_code }}</h2>
        </div>
        <div class="row" style="gap:10px">
          <span class="muted" style="font-size:12.5px">同步偏差 <b class="mono">{{ activeStationStream.sync_offset_ms }} ms</b></span>
          <a-radio-group v-model:value="layoutMode" size="small" button-style="solid">
            <a-radio-button value="grid22">四宫格</a-radio-button>
            <a-radio-button value="pip">主辅画中画</a-radio-button>
            <a-radio-button value="single">单路特写</a-radio-button>
          </a-radio-group>
        </div>
      </div>
      <div class="card-body">
        <div class="mon-live-grid" :class="`mode-${layoutMode}`">
          <div v-for="ch in activeStationStream.channels" :key="ch.id" class="mon-live-tile">
            <div class="mon-live-head">
              <span>{{ ch.name }}</span>
              <span class="mono">{{ ch.fps_or_hz }}</span>
            </div>
            <img v-if="ch.preview_url" :src="ch.preview_url" :alt="ch.name" class="mon-live-img" />
            <div v-else class="mon-live-placeholder">遥测数据流接入中</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 工位就绪矩阵与右侧巡检、抽检面板 -->
    <div class="card">
      <div class="card-head">
        <div>
          <h2>工位就绪与通道巡检</h2>
          <span v-if="!activeStationStream" class="sub">非采集时段展示各工位主机连通性、磁盘余量及下属传感器通道标定状态；启动采集后自动切入实时推流</span>
        </div>
        <a-button v-if="session.allowed('devices')" size="small" type="text" @click="router.push({ name: 'devices' })">
          管理工位与设备 <AppIcon name="right" size="sm" />
        </a-button>
      </div>

      <div class="card-body">
        <div v-if="visibleStations.length" class="st-grid">
          <div v-for="s in visibleStations" :key="s.id" class="st-panel">
            <div class="st-panel-head">
              <div class="row" style="gap:8px;min-width:0">
                <span class="dot-s" :class="s.is_online ? 'good' : ''" />
                <b class="cell-ellipsis">{{ s.name }}</b>
                <span class="tag mono">{{ s.code }}</span>
              </div>
              <StatusBadge :kind="stationReadiness(s).kind" :text="stationReadiness(s).text" />
            </div>

            <div class="st-meta-strip">
              <span><em class="muted">主机地址</em> <b class="mono">{{ s.ip || '未上报' }}</b></span>
              <span><em class="muted">客户端</em> <b class="mono">{{ s.client_ver || '—' }}</b></span>
              <span><em class="muted">剩余磁盘</em> <b class="mono">{{ s.disk_free_gb != null ? `${s.disk_free_gb.toFixed(1)} GB` : '—' }}</b></span>
              <span><em class="muted">最近心跳</em> <b class="mono">{{ fmtTime(s.last_seen_at) }}</b></span>
            </div>

            <div v-if="devicesOfStation(s.id).length" class="st-dev-list">
              <div v-for="d in devicesOfStation(s.id)" :key="d.numericId" class="st-dev-row">
                <div class="st-dev-main">
                  <span class="st-dev-name">{{ d.name }}</span>
                  <span class="tag">{{ d.type }}</span>
                  <span class="mono muted" style="font-size:12px">{{ cfgText(d.type, d.cfg) }}</span>
                </div>
                <div class="row" style="gap:6px">
                  <StatusBadge :kind="d.calib ? 'good' : 'warn'" :text="d.calib ? '已标定' : '未标定'" plain />
                  <StatusBadge :kind="DV_ST[d.st][0]" :text="DV_ST[d.st][1]" />
                </div>
              </div>
            </div>
            <div v-else class="st-empty-devs muted">
              该工位暂未绑定传感器或机械臂，可在「设备管理」中分配设备
            </div>
          </div>
        </div>

        <EmptyState
          v-else
          icon="cpu"
          title="暂无已登记的采集工位"
          desc="请先前往「设备管理 → 采集工位」添加现场工位节点与传感器设备"
        />
      </div>
    </div>

    <div class="mon-side">
      <!-- 硬件异常与采前检查提醒 -->
      <div class="card">
        <div class="card-head">
          <div><h2>采前硬件巡检提醒</h2></div>
          <StatusBadge :kind="attentionDevices.length ? 'warn' : 'good'" :text="attentionDevices.length ? `${attentionDevices.length} 项需关注` : '全部正常'" />
        </div>
        <div class="card-body">
          <div v-if="attentionDevices.length" class="list-i">
            <div v-for="d in attentionDevices.slice(0, 5)" :key="d.numericId" class="li">
              <span class="alert-ico" :class="d.st === 'fault' ? 'crit' : 'warn'">
                <AppIcon :name="d.st === 'fault' ? 'alert' : 'wrench'" size="sm" />
              </span>
              <span class="grow">
                <span class="tt" style="display:block">{{ d.name }}（{{ d.station || '未分配工位' }}）</span>
                <span class="ss">
                  {{ d.st === 'fault' ? '设备上报故障，请排查连接或重启节点' : d.st === 'offline' ? '设备当前离线，无法参与采集' : '设备在线但尚未完成空间/内参标定' }}
                </span>
              </span>
              <StatusBadge :kind="d.st === 'online' ? 'warn' : DV_ST[d.st][0]" :text="d.st === 'online' ? '待标定' : DV_ST[d.st][1]" />
            </div>
          </div>
          <EmptyState
            v-else
            icon="check"
            title="硬件状态良好"
            desc="当前无故障、离线或未标定的传感器设备，可随时开始采集"
          />
        </div>
      </div>

      <!-- 最近归档录制数据质量速览（非采集时直接回看刚采完的数据质量） -->
      <div class="card">
        <div class="card-head">
          <div><h2>最近入库录制抽检</h2></div>
          <a-button v-if="session.allowed('tasks')" size="small" type="text" @click="router.push({ name: 'tasks' })">
            全部记录 <AppIcon name="right" size="sm" />
          </a-button>
        </div>
        <div class="card-body">
          <div v-if="recentEpisodes.length" class="list-i mon-episodes">
            <button
              v-for="ep in recentEpisodes"
              :key="ep.id"
              type="button"
              class="li mon-ep-item"
              @click="activeEpisodeId = ep.id"
            >
              <span class="grow">
                <span class="tt mono" :title="ep.file_name">{{ ep.file_name }}</span>
                <span class="ss">{{ ep.scene_name || '未分场景' }} · {{ fmtDurMs(ep.duration_ms) }} · {{ fmtBytes(ep.size_bytes) }}</span>
              </span>
              <StatusBadge :kind="verdictBadge(ep.verdict).kind" :text="verdictBadge(ep.verdict).text" />
            </button>
          </div>
          <EmptyState
            v-else
            icon="inbox"
            title="暂无最近录制条目"
            desc="完成采集导入后，可在此快速抽检多路画面与位姿同步质量"
          />
        </div>
      </div>
    </div>
  </div>

  <EpisodeDrawer :episode-id="activeEpisodeId" @close="activeEpisodeId = null" />
</template>

<style>
/* 只限定监控页，随主内容区高度变化，保留窄屏的自然纵向布局。 */
@media (min-width: 1000px) and (min-height: 560px) {
  .cl-content > .page:has(> .mon-main) {
    height: 100%;
    gap: clamp(12px, 1.8vh, 20px);
  }
}
</style>

<style scoped>
/* 与数据看板的管线阶段数值保持一致，数字和文字状态共用同一行高。 */
.mon-kpis .v {
  font-size: 22px;
  line-height: 1.2;
}
.mon-side {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.st-grid {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.st-panel {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.st-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.st-meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
.st-meta-strip em {
  font-style: normal;
  margin-right: 4px;
}
.st-meta-strip b {
  font-weight: 500;
  color: var(--text);
}
.st-dev-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.st-dev-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface);
  border: 1px solid var(--row-line);
  flex-wrap: wrap;
}
.st-dev-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.st-dev-name {
  font-weight: 500;
  font-size: 13px;
}
.st-empty-devs {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px dashed var(--line);
  font-size: 12.5px;
  text-align: center;
}
.mon-ep-item {
  width: 100%;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  border-radius: 6px;
  padding-inline: 6px;
  transition: background-color 0.15s;
}
.mon-ep-item .grow {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  line-height: 1.35;
}
.mon-ep-item .tt { font-size: inherit; }
.mon-ep-item .ss { font-size: 13px; }
.mon-ep-item:hover {
  background: var(--surface-2);
}

/* 实时推流视窗网格（接入 /monitor/streams 后自动激活） */
.mon-live-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.mon-live-grid.mode-pip {
  grid-template-columns: 2fr 1fr;
}
.mon-live-grid.mode-single {
  grid-template-columns: 1fr;
}
.mon-live-tile {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  background: #0c1726;
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
}
.mon-live-head {
  position: absolute;
  left: 10px;
  right: 10px;
  top: 8px;
  z-index: 2;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #e6f2ff;
}
.mon-live-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.mon-live-placeholder {
  margin: auto;
  color: #8ea6be;
  font-size: 12.5px;
}

@media (min-width: 1000px) and (min-height: 560px) {
  .mon-kpis {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
  }
  .mon-main {
    flex: 1;
    min-height: 0;
    grid-template-columns: minmax(0, 1.7fr) minmax(310px, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: 16px;
  }
  .mon-main:has(.mon-live) {
    grid-template-rows: minmax(0, 1.6fr) minmax(0, 1fr);
  }
  .mon-side {
    grid-column: 2;
    grid-row: 1 / -1;
    min-height: 0;
    gap: 16px;
  }
  .mon-main .card {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .mon-main .card-head {
    flex: none;
    padding: 14px 16px 8px;
  }
  .mon-main .card-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 6px 16px 12px;
    overflow-wrap: anywhere;
  }
  .mon-main :deep(.empty) {
    min-height: 100%;
    padding: 0;
    align-content: center;
  }
  .mon-side .card { flex: 1; }
  .mon-side:has(.mon-ep-item) .card:first-child:has(.empty) {
    flex: 0 0 clamp(158px, 32%, 250px);
  }
  .mon-side :deep(.empty) { font-size: 13px; gap: 4px; }
  .mon-side :deep(.empty .ico) { width: 36px; height: 36px; }
  .mon-side .li { padding-block: 6px; }
  /* 记录较少时沿用普通双行列表的间距，空间不足时只收紧行间留白。 */
  .mon-episodes {
    display: grid;
    height: 100%;
    grid-template-columns: minmax(0, 1fr);
    grid-auto-rows: minmax(max-content, 64px);
    align-content: start;
  }
  .mon-side .li.mon-ep-item { padding-block: 2px; }
  .mon-live .card-head, .mon-live .row { flex-wrap: wrap; }
  .mon-live-grid { height: 100%; grid-auto-rows: minmax(96px, 1fr); }
  .mon-live-tile { aspect-ratio: auto; min-height: 0; }
}
@media (min-width: 1000px) and (min-height: 560px) and ((max-height: 800px) or (max-width: 1280px)) {
  .mon-kpis { gap: 12px; }
  .mon-kpis .kpi { padding: 10px 12px; gap: 3px; }
  .mon-main .card-head { padding: 10px 12px 4px; }
  .mon-main .card-body { padding: 4px 12px 8px; }
  .mon-side .li { padding-block: 4px; }
  .mon-side:has(.mon-ep-item) .card:first-child:has(.empty) {
    flex-basis: clamp(130px, 28%, 158px);
  }
  .mon-side :deep(.empty) {
    grid-template-columns: auto auto;
    justify-content: center;
  }
  .mon-side :deep(.empty .ico) { width: 28px; height: 28px; justify-self: end; }
  .mon-side :deep(.empty b) { justify-self: start; }
  .mon-side :deep(.empty > span) { grid-column: 1 / -1; }
}
</style>
