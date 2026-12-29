<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { previewPrograms, teleopSession } from './previewStatus'
import type { TeleopArmItem, TeleopDeviceItem, TeleopMonitorOut, TeleopProcessItem } from '@/api'

const props = withDefaults(
  defineProps<{
    monitor: TeleopMonitorOut | null
    processes?: TeleopProcessItem[]
    loading?: boolean
    compact?: boolean
    streamActive?: boolean
  }>(),
  {
    processes: () => [],
    loading: false,
    compact: false,
    streamActive: true,
  },
)

const streamImgRef = ref<HTMLImageElement | null>(null)
const streamPaused = ref(false)
const streamNonce = ref(0)
const streamFailed = ref(false)

const session = computed(() => teleopSession(props.monitor))
const online = computed(() => props.monitor?.online && gatewayOk.value && !props.monitor.busy)
const gatewayOk = computed(() => props.monitor?.gateway_ok !== false)
const programGroups = computed(() => previewPrograms(props.monitor, props.processes))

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
      v-if="!compact && monitor && !gatewayOk"
      type="warning"
      show-icon
      message="平台消息网关异常，暂无法接收控制程序上报，当前离线状态仅供参考"
    />
    <a-alert
      v-if="!compact && monitor?.error"
      type="error"
      show-icon
      :message="`控制程序报错：${monitor.error}`"
    />

    <!-- 程序在线状态单行条 -->
    <div class="tlp-status-row">
      <a-tooltip v-if="programGroups.control.tooltip" :title="programGroups.control.tooltip">
        <span class="tlp-status-item">
          <span class="tlp-status-name">{{ programGroups.control.label }}</span>
          <StatusBadge
            :kind="programGroups.control.warn ? 'warn' : programGroups.control.online ? 'good' : ''"
            :text="programGroups.control.statusText"
          />
        </span>
      </a-tooltip>
      <span v-else class="tlp-status-item">
        <span class="tlp-status-name">{{ programGroups.control.label }}</span>
        <StatusBadge
          :kind="programGroups.control.warn ? 'warn' : programGroups.control.online ? 'good' : ''"
          :text="programGroups.control.statusText"
        />
      </span>

      <template v-if="programGroups.algorithms.length">
        <span class="tlp-status-sep" aria-hidden="true" />
        <template v-for="proc in programGroups.algorithms" :key="proc.key">
          <a-tooltip v-if="proc.tooltip" :title="proc.tooltip">
            <span class="tlp-status-item">
              <span class="tlp-status-name">{{ proc.label }}</span>
              <StatusBadge :kind="proc.online ? 'good' : ''" :text="proc.statusText" />
            </span>
          </a-tooltip>
          <span v-else class="tlp-status-item">
            <span class="tlp-status-name">{{ proc.label }}</span>
            <StatusBadge :kind="proc.online ? 'good' : ''" :text="proc.statusText" />
          </span>
        </template>
      </template>
      <span class="tlp-status-sep" aria-hidden="true" />
      <span class="tlp-status-item">
        <span class="tlp-status-name">遥操作</span>
        <StatusBadge v-bind="session" />
      </span>
    </div>

    <a-spin :spinning="loading && !monitor">
      <div v-if="!monitor || !online" class="tlp-offline-hint muted">
        <AppIcon name="cpu" size="sm" />
        <span>{{ !monitor ? '等待状态上报…' : !gatewayOk ? '消息网关异常，暂无法获取实时画面与设备状态' : monitor.busy ? '回零完成后恢复预览' : '控制程序离线，启动后可查看实时画面与设备状态' }}</span>
      </div>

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
  gap: 10px;
}
.tlp-status-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  padding: 7px 12px;
  border-radius: 6px;
  border: 1px solid var(--row-line);
  background: var(--surface);
  font-size: 12.5px;
}
.tlp-status-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.tlp-status-name {
  color: var(--muted);
  font-weight: 500;
}
.tlp-status-sep {
  width: 1px;
  height: 14px;
  background: var(--line);
  flex: none;
}
.tlp-offline-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px dashed var(--row-line);
  font-size: 12.5px;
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
