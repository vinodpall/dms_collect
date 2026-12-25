<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import type { TeleopArmItem, TeleopDeviceItem, TeleopMonitorOut } from '@/api'

const props = withDefaults(
  defineProps<{
    monitor: TeleopMonitorOut | null
    loading?: boolean
    compact?: boolean
    streamActive?: boolean
  }>(),
  {
    loading: false,
    compact: false,
    streamActive: true,
  },
)

const streamImgRef = ref<HTMLImageElement | null>(null)
const streamPaused = ref(false)
const streamNonce = ref(0)
const streamFailed = ref(false)

const online = computed(() => Boolean(props.monitor?.online))
const reportedAge = computed(() => props.monitor?.reported_age_s)
const ageIsStale = computed(() => reportedAge.value != null && reportedAge.value > 5)

const rawStreamUrl = computed(() => (online.value ? props.monitor?.stream_url || null : null))
const liveStreamSrc = computed(() => {
  if (!props.streamActive || streamPaused.value || !rawStreamUrl.value) return ''
  const sep = rawStreamUrl.value.includes('?') ? '&' : '?'
  return streamNonce.value > 0 ? `${rawStreamUrl.value}${sep}_r=${streamNonce.value}` : rawStreamUrl.value
})

function releaseStream() {
  if (streamImgRef.value) {
    streamImgRef.value.src = ''
  }
}

function reconnectStream() {
  streamFailed.value = false
  streamPaused.value = false
  streamNonce.value += 1
}

function toggleStreamPause() {
  if (streamPaused.value) {
    reconnectStream()
  } else {
    streamPaused.value = true
    releaseStream()
  }
}

watch(
  () => [props.streamActive, streamPaused.value, rawStreamUrl.value],
  ([active, paused, url]) => {
    if (!active || paused || !url) {
      releaseStream()
    } else {
      streamFailed.value = false
    }
  },
)

onBeforeUnmount(() => {
  releaseStream()
})

const devices = computed<TeleopDeviceItem[]>(() => props.monitor?.devices ?? [])
const arms = computed<TeleopArmItem[]>(() => props.monitor?.arms ?? [])

const DEVICE_TYPE_LABEL: Record<string, string> = {
  arm: '机械臂',
  hand: '灵巧手',
  camera: '相机',
}

function armSideLabel(side: string): string {
  if (side === 'left') return '左臂 (Left)'
  if (side === 'right') return '右臂 (Right)'
  return side
}

function fmtNum(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return v.toFixed(digits)
}

function fmtAgeSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—'
  return `${sec.toFixed(1)}s 前`
}

const deviceCols = [
  { title: '设备', key: 'name', ellipsis: true },
  { title: '类型', key: 'type', width: 76, align: 'center' as const },
  { title: '连接', key: 'connected', width: 82, align: 'center' as const },
  { title: '延迟', key: 'age_ms', width: 78, align: 'right' as const },
  { title: '丢帧', key: 'dropped_frames', width: 72, align: 'right' as const },
  { title: '异常', key: 'error', ellipsis: true },
]
</script>

<template>
  <div class="tlp-panel" :class="{ compact }">
    <a-alert
      v-if="monitor?.error"
      type="error"
      show-icon
      :message="`控制程序报错：${monitor.error}`"
      style="margin-bottom:10px"
    />

    <!-- 顶部状态概览条 -->
    <div class="tlp-strip">
      <div class="tlp-strip-item">
        <span class="muted">控制程序</span>
        <StatusBadge :kind="online ? 'good' : ''" :text="online ? '在线' : '离线'" />
      </div>
      <div class="tlp-strip-item">
        <span class="muted">最近上报</span>
        <b class="mono" :style="ageIsStale ? 'color:var(--warn)' : ''">
          {{ fmtAgeSec(reportedAge) }}
        </b>
      </div>
      <div class="tlp-strip-item">
        <span class="muted">遥操作状态</span>
        <StatusBadge
          v-if="online && (monitor?.session_label || monitor?.session_state)"
          kind="info"
          :text="monitor.session_label || monitor.session_state || '—'"
        />
        <span v-else class="muted">—</span>
      </div>
      <div class="tlp-strip-item">
        <span class="muted">录制状态</span>
        <span v-if="online && monitor?.recording" class="tlp-rec-chip">
          <i class="tlp-rec-dot" />
          {{ monitor.capture_label || monitor.capture_state || '录制中' }}
        </span>
        <StatusBadge
          v-else-if="online && (monitor?.capture_label || monitor?.capture_state)"
          kind=""
          :text="monitor.capture_label || monitor.capture_state || '未录制'"
        />
        <span v-else class="muted">—</span>
      </div>
    </div>

    <a-spin :spinning="loading && !monitor">
      <EmptyState
        v-if="!monitor || !online"
        icon="cpu"
        :title="!monitor ? '等待遥操作状态上报…' : '控制程序当前不在线'"
        desc="控制程序离线时无法获取实时画面、设备状态与双臂遥测数据"
      />

      <div v-else class="tlp-body" :class="{ 'tlp-compact': compact }">
        <!-- 头部相机实时画面 (MJPEG) -->
        <div v-if="rawStreamUrl" class="tlp-video-card">
          <div class="tlp-sub-head">
            <div class="row" style="gap:6px">
              <AppIcon name="camera" size="sm" />
              <b>头部相机实时画面</b>
              <span class="tag mono">MJPEG</span>
            </div>
            <div class="row" style="gap:4px">
              <a-button size="small" type="text" @click="toggleStreamPause">
                <AppIcon :name="streamPaused ? 'play' : 'pause'" size="sm" />
                {{ streamPaused ? '恢复画面' : '暂停画面' }}
              </a-button>
              <a-button size="small" type="text" @click="reconnectStream">
                <AppIcon name="refresh" size="sm" />重连
              </a-button>
            </div>
          </div>
          <div class="tlp-video-stage">
            <img
              v-if="liveStreamSrc && !streamFailed"
              ref="streamImgRef"
              :src="liveStreamSrc"
              alt="头部相机实时画面"
              class="tlp-video-img"
              @error="streamFailed = true"
            />
            <div v-else-if="streamPaused || !streamActive" class="tlp-video-empty">
              <span>实时画面已暂停</span>
              <a-button size="small" @click="toggleStreamPause">恢复预览</a-button>
            </div>
            <div v-else class="tlp-video-empty">
              <span>实时画面连接失败或暂不可用</span>
              <a-button size="small" @click="reconnectStream">重新连接</a-button>
            </div>
          </div>
        </div>

        <div class="tlp-telemetry-col">
          <!-- 设备状态列表 -->
          <div class="tlp-section">
            <div class="tlp-sub-head">
              <b>遥操作设备 ({{ devices.length }})</b>
              <span class="muted" style="font-size:12px">
                在线 {{ devices.filter((d) => d.connected).length }} / {{ devices.length }}
              </span>
            </div>
            <a-table
              v-if="devices.length"
              size="small"
              row-key="key"
              :columns="deviceCols"
              :data-source="devices"
              :pagination="false"
            >
              <template #bodyCell="{ column, record }">
                <span v-if="column.key === 'name'" class="cell-ellipsis" :title="`${record.name} (${record.key})`">
                  {{ record.name }}
                </span>
                <span v-else-if="column.key === 'type'" class="tag">
                  {{ DEVICE_TYPE_LABEL[record.type] || record.type }}
                </span>
                <StatusBadge
                  v-else-if="column.key === 'connected'"
                  :kind="record.connected ? 'good' : 'crit'"
                  :text="record.connected ? '已连接' : '断开'"
                />
                <span
                  v-else-if="column.key === 'age_ms'"
                  class="mono"
                  :style="record.age_ms != null && record.age_ms > 200 ? 'color:var(--warn)' : ''"
                >
                  {{ record.age_ms != null ? `${Math.round(record.age_ms)} ms` : '—' }}
                </span>
                <span
                  v-else-if="column.key === 'dropped_frames'"
                  class="mono"
                  :style="record.dropped_frames && record.dropped_frames > 0 ? 'color:var(--warn);font-weight:600' : ''"
                >
                  {{ record.dropped_frames ?? '—' }}
                </span>
                <template v-else-if="column.key === 'error'">
                  <a-tooltip v-if="record.error" :title="record.error">
                    <span class="cell-ellipsis" style="color:var(--crit);font-size:12px">{{ record.error }}</span>
                  </a-tooltip>
                  <span v-else class="muted">—</span>
                </template>
              </template>
            </a-table>
            <div v-else class="tlp-empty-inline muted">暂无设备遥测数据</div>
          </div>

          <!-- 双臂关节角与力觉遥测 -->
          <div class="tlp-arms-grid">
            <div v-for="arm in arms" :key="arm.side" class="tlp-arm-card">
              <div class="tlp-sub-head">
                <div class="row" style="gap:6px">
                  <span class="tlp-side-badge" :class="arm.side === 'left' ? 'left' : 'right'">
                    {{ arm.side === 'left' ? 'L' : arm.side === 'right' ? 'R' : '?' }}
                  </span>
                  <b>{{ armSideLabel(arm.side) }}</b>
                </div>
                <StatusBadge :kind="arm.enabled ? 'good' : ''" :text="arm.enabled ? '已使能' : '未使能'" />
              </div>

              <div class="tlp-joint-grid">
                <div
                  v-for="(deg, idx) in arm.joint_deg || []"
                  :key="idx"
                  class="tlp-joint-cell"
                >
                  <span class="muted">J{{ idx + 1 }}</span>
                  <b class="mono">{{ fmtNum(deg, 1) }}°</b>
                </div>
              </div>

              <div class="tlp-wrench-row">
                <div class="tlp-wrench-box">
                  <span class="muted">末端力 (N)</span>
                  <span class="mono">
                    X {{ fmtNum(arm.force_n?.[0], 2) }} · Y {{ fmtNum(arm.force_n?.[1], 2) }} · Z {{ fmtNum(arm.force_n?.[2], 2) }}
                  </span>
                </div>
                <div class="tlp-wrench-box">
                  <span class="muted">末端力矩 (N·m)</span>
                  <span class="mono">
                    X {{ fmtNum(arm.torque_nm?.[0], 2) }} · Y {{ fmtNum(arm.torque_nm?.[1], 2) }} · Z {{ fmtNum(arm.torque_nm?.[2], 2) }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </a-spin>
  </div>
</template>

<style scoped>
.tlp-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tlp-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 20px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 12.5px;
}
.tlp-strip-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.tlp-rec-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 9px;
  border-radius: 11px;
  background: var(--crit-soft);
  color: var(--crit);
  font-size: 12px;
  font-weight: 600;
}
.tlp-rec-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--crit-solid);
  animation: tlp-pulse 1.5s infinite;
}
@keyframes tlp-pulse {
  0% { box-shadow: 0 0 0 0 rgba(229, 72, 77, 0.55); }
  70% { box-shadow: 0 0 0 6px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
.tlp-body {
  display: grid;
  grid-template-columns: minmax(260px, 1.05fr) minmax(0, 1.35fr);
  gap: 12px;
  align-items: start;
}
.tlp-body.tlp-compact {
  grid-template-columns: 1fr;
}
.tlp-telemetry-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.tlp-video-card,
.tlp-section,
.tlp-arm-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 10px 12px;
  min-width: 0;
}
.tlp-sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12.5px;
  flex-wrap: wrap;
}
.tlp-video-stage {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 6px;
  overflow: hidden;
  background: #081220;
  border: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: center;
}
.tlp-video-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.tlp-video-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 12.5px;
}
.tlp-empty-inline {
  font-size: 12.5px;
  text-align: center;
  padding: 10px;
  border: 1px dashed var(--line);
  border-radius: 6px;
}
.tlp-arms-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 10px;
}
.tlp-side-badge {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: inline-grid;
  place-items: center;
  font: 700 11px var(--font-mono);
}
.tlp-side-badge.left {
  background: var(--accent-soft);
  color: var(--accent-text);
}
.tlp-side-badge.right {
  background: var(--warn-soft);
  color: var(--warn);
}
.tlp-joint-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 8px;
}
.tlp-joint-cell {
  background: var(--surface);
  border: 1px solid var(--row-line);
  border-radius: 5px;
  padding: 4px 6px;
  display: flex;
  flex-direction: column;
  font-size: 11px;
  line-height: 1.3;
}
.tlp-joint-cell b {
  font-size: 12px;
  color: var(--text);
}
.tlp-wrench-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
}
.tlp-wrench-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 5px;
  background: var(--surface);
  border: 1px solid var(--row-line);
  flex-wrap: wrap;
}
@media (max-width: 1120px) {
  .tlp-body {
    grid-template-columns: 1fr;
  }
}
</style>
