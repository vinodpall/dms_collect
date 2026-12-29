<script setup lang="ts">
import { computed, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import TeleopDebugDrawer from '@/components/tasks/TeleopDebugDrawer.vue'
import type { TeleopDeviceItem, TeleopMonitorOut, TeleopProcessItem } from '@/api'

const props = defineProps<{
  monitor: TeleopMonitorOut | null
  processes: TeleopProcessItem[]
  failed: boolean
  processesFailed: boolean
  showRecording: boolean
}>()
const debug = ref(false)
const tabs = [
  { key: 'devices', label: '设备明细', icon: 'cpu' },
  { key: 'arms', label: '机械臂', icon: 'robot' },
  { key: 'processes', label: '程序状态', icon: 'activity' },
] as const
const detail = ref<typeof tabs[number]['key'] | null>(null)
const connected = computed(() => props.monitor?.gateway_ok !== false && !!props.monitor?.online)
const runtime = computed(() => {
  const m = props.monitor
  if (props.failed || m?.gateway_ok === false) return { label: '状态未知', kind: 'warn' }
  if (!m) return { label: '正在读取', kind: '' }
  if (m.busy) return { label: '忙碌', kind: 'warn' }
  return m.online ? { label: '在线', kind: 'good' } : { label: '离线', kind: '' }
})
const session = computed(() => {
  const m = props.monitor
  if (m?.gateway_ok === false || !m) return '—'
  if (m.busy) return '回零中'
  if (!m.online) return '—'
  if (m.paused ?? m.loop_state === 'PAUSED') return '控制环已暂停'
  return m.session_label || '—'
})
const notice = computed(() => {
  if (props.failed) return '遥操作状态更新失败'
  if (props.monitor?.gateway_ok === false) return '消息网关异常，暂时无法接收上报'
  return props.monitor?.error
})
const deviceType: Record<string, string> = { arm: '机械臂', camera: '相机', hand: '灵巧手' }
const devices = computed(() => connected.value ? props.monitor?.devices ?? [] : [])
const arms = computed(() => connected.value ? props.monitor?.arms ?? [] : [])
const connectedCount = computed(() => devices.value.filter(d => d.connected).length)
const noDeviceText = computed(() => props.monitor?.busy ? '回零完成后更新设备状态' : '暂无设备上报')
function severity(d: TeleopDeviceItem) {
  if (d.error || !d.connected) return 2
  return (d.age_ms ?? 0) > 200 || (d.dropped_frames ?? 0) > 0 ? 1 : 0
}
const sorted = computed(() => [...devices.value].sort((a, b) => severity(b) - severity(a)))
function numberText(n?: number | null, digits = 0, unit = '') {
  return n != null && Number.isFinite(n) ? n.toFixed(digits) + unit : '—'
}
</script>

<template>
  <aside class="telemetry" aria-label="全局遥操作">
    <section class="card status">
      <header>
        <h2>全局遥操作</h2>
        <button type="button" class="link" @click="debug = true">
          <AppIcon name="activity" size="sm" />调试信息
        </button>
      </header>
      <p v-if="notice" role="alert" class="notice"><AppIcon name="alert" size="sm" />{{ notice }}</p>
      <dl>
        <div><dt>控制程序</dt><dd :class="runtime.kind"><i class="dot-s" :class="runtime.kind" />{{ runtime.label }}</dd></div>
        <div><dt>遥操作会话</dt><dd :class="{ warn: monitor?.paused && connected }">{{ session }}</dd></div>
        <div v-if="showRecording && connected">
          <dt>录制状态</dt><dd :class="{ crit: monitor?.recording }">{{ monitor?.capture_label || (monitor?.recording ? '录制中' : '未录制') }}</dd>
        </div>
        <div>
          <dt>最近上报</dt>
          <dd :class="{ warn: !monitor?.busy && monitor?.gateway_ok !== false && (monitor?.reported_age_s ?? 0) > 5 }">
            {{ monitor?.gateway_ok === false ? '—' : numberText(monitor?.reported_age_s, 1, ' s 前') }}
          </dd>
        </div>
        <div>
          <dt>最大延迟</dt>
          <dd :class="{ warn: connected && !monitor?.busy && (monitor?.max_age_ms ?? 0) > 200 }">
            {{ connected ? numberText(monitor?.max_age_ms, 0, ' ms') : '—' }}
          </dd>
        </div>
      </dl>
      <div class="quick">
        <button v-for="t in tabs.slice(1)" :key="t.key" type="button" @click="detail = t.key">
          <AppIcon :name="t.icon" size="sm" />{{ t.label }}<AppIcon name="right" size="sm" />
        </button>
      </div>
    </section>
    <section class="card device-card">
      <header>
        <h2>遥操作设备</h2>
        <span v-if="devices.length" class="muted num">{{ connectedCount }} / {{ devices.length }} 已连接</span>
        <button type="button" class="link" @click="detail = 'devices'">详情<AppIcon name="right" size="sm" /></button>
      </header>
      <div v-if="devices.length" class="device-list">
        <div v-for="d in sorted" :key="d.key" class="device">
          <div class="device-row">
            <i class="dot-s" :class="['good', 'warn', 'crit'][severity(d)]" />
            <span class="cell-ellipsis" :title="d.name">{{ d.name }}</span>
            <span v-if="d.dropped_frames" class="warn num">丢帧 {{ d.dropped_frames }}</span>
            <span class="num" :class="!d.connected ? 'crit' : (d.age_ms ?? 0) > 200 ? 'warn' : 'muted'">
              {{ !d.connected ? '已断开' : numberText(d.age_ms, 0, ' ms') }}
            </span>
          </div>
          <div v-if="d.error && (d.connected || !['未连接', '已断开'].includes(d.error))" class="error crit" :title="d.error">{{ d.error }}</div>
        </div>
      </div>
      <p v-else class="nothing">{{ noDeviceText }}</p>
    </section>
  </aside>

  <a-drawer title="遥操作详情" :width="'min(620px, 96vw)'" :open="!!detail" @close="detail = null">
    <div class="seg detail-tabs" role="group" aria-label="遥操作数据">
      <button v-for="t in tabs" :key="t.key" type="button" :aria-pressed="detail === t.key" @click="detail = t.key">
        {{ t.label }}
      </button>
    </div>
    <p v-if="notice" class="notice">{{ notice }}</p>
    <template v-if="detail === 'devices'">
      <div v-if="sorted.length" class="device-table">
        <table>
          <thead><tr><th>设备</th><th>类型</th><th>状态</th><th>延迟</th><th>丢帧</th></tr></thead>
          <tbody v-for="d in sorted" :key="d.key">
            <tr>
              <td>{{ d.name }}<small>{{ d.key }}</small></td>
              <td>{{ deviceType[d.type] || d.type }}</td>
              <td :class="d.connected ? 'good' : 'crit'">{{ d.connected ? '已连接' : '已断开' }}</td>
              <td :class="{ warn: (d.age_ms ?? 0) > 200 }">{{ numberText(d.age_ms, 0, ' ms') }}</td>
              <td :class="{ warn: d.dropped_frames }">{{ d.dropped_frames ?? '—' }}</td>
            </tr>
            <tr v-if="d.error"><td colspan="5" class="crit issue">{{ d.error }}</td></tr>
          </tbody>
        </table>
      </div>
      <p v-else class="nothing">{{ noDeviceText }}</p>
    </template>
    <template v-if="detail === 'arms'">
      <section v-for="arm in arms" :key="arm.side" class="details">
        <header>
          <h2>{{ arm.side === 'left' ? '左臂' : arm.side === 'right' ? '右臂' : arm.side }}</h2>
          <span :class="arm.enabled ? 'good' : 'muted'">{{ arm.enabled ? '已使能' : '未使能' }}</span>
        </header>
        <div v-if="arm.joint_deg?.length" class="joints num">
          <span v-for="(deg, i) in arm.joint_deg" :key="i"><small>J{{ i + 1 }}</small>{{ numberText(deg, 1, '°') }}</span>
        </div>
        <table>
          <thead><tr><th>末端读数</th><th v-for="axis in ['X', 'Y', 'Z']" :key="axis">{{ axis }}</th></tr></thead>
          <tbody>
            <tr><td>力 (N)</td><td v-for="i in 3" :key="i">{{ numberText(arm.force_n?.[i - 1], 2) }}</td></tr>
            <tr><td>力矩 (N·m)</td><td v-for="i in 3" :key="i">{{ numberText(arm.torque_nm?.[i - 1], 2) }}</td></tr>
          </tbody>
        </table>
      </section>
      <p v-if="!arms.length" class="nothing">{{ monitor?.busy ? noDeviceText : '暂无机械臂数据' }}</p>
    </template>
    <template v-if="detail === 'processes'">
      <p v-if="connected && monitor?.control_enabled != null" class="control">平台控制<span>{{ monitor.control_enabled ? '已启用' : '未启用' }}</span></p>
      <p class="muted">仅显示进程管理器识别的程序，手动启动的程序可能显示为未运行。</p>
      <section v-for="proc in processes" :key="proc.name" class="details">
        <header>
          <h2>{{ proc.label || proc.name }}</h2>
          <span :class="proc.running ? 'good' : 'muted'">{{ proc.running ? '运行中' : '未运行' }}</span>
        </header>
        <dl>
          <div><dt>程序标识</dt><dd>{{ proc.name }}</dd></div>
          <div v-if="proc.pid != null"><dt>PID</dt><dd>{{ proc.pid }}</dd></div>
          <div v-if="proc.log_path"><dt>日志路径</dt><dd>{{ proc.log_path }}</dd></div>
        </dl>
      </section>
      <p v-if="!processes.length" class="nothing">{{ processesFailed ? '程序状态获取失败' : '暂无程序数据' }}</p>
    </template>
  </a-drawer>
  <TeleopDebugDrawer :open="debug" @close="debug = false" />
</template>

<style scoped>
.telemetry { display: flex; flex-direction: column; min-width: 0; gap: 16px; font-size: 13px; }
header, .link, .quick button, dl > div, dd, .control, .quick, .notice, .device-row { display: flex; align-items: center; gap: 8px; }
header { min-height: 50px; border-bottom: 1px solid var(--row-line); padding: 0 16px; }
h2 { color: var(--title); font-size: 15px; font-weight: 600; }
.link, .quick button { border: 0; background: none; justify-content: center; padding: 0; gap: 5px; }
.link { margin-left: auto; color: var(--accent-text); height: 32px; font-size: 13px; gap: 3px; }
.link:hover { color: var(--accent-hover); }
.good { color: var(--good); }
.warn, .notice { color: var(--warn); }
.crit { color: var(--crit); }
.notice { margin: 10px 14px 0; padding: 7px 10px; border-radius: 5px; background: var(--warn-soft); overflow-wrap: anywhere; }
dl { margin: 0; padding: 8px 16px; }
dl > div, .control { min-height: 31px; justify-content: space-between; }
dt { color: var(--muted); flex: none; }
dd { margin: 0; text-align: right; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.quick { border-top: 1px solid var(--row-line); gap: 0; padding: 5px; }
.quick button { flex: 1; height: 32px; border-radius: 5px; }
.quick button:hover { background: var(--btn-hover-bg); color: var(--accent-text); }
.quick button .ic:last-child { color: var(--muted); width: 12px; }
.quick::before { content: ''; background: var(--line); width: 1px; height: 14px; order: 1; }
.quick button:last-child { order: 2; }
.device-list { padding: 0 16px; max-height: 300px; overflow-y: auto; }
.device + .device { border-top: 1px solid var(--row-line); }
.device-row { min-height: 38px; white-space: nowrap; }
.device-row .num { flex: none; font-size: 12.5px; text-align: right; }
.device-row .num:last-child { min-width: 52px; }
.dot-s { width: 7px; height: 7px; }
.error { margin: -4px 0 8px 15px; font-size: 12px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.nothing { color: var(--muted); padding: 32px 8px; text-align: center; }
.detail-tabs { margin-bottom: 18px; }
.detail-tabs button { padding: 0 clamp(7px, 2vw, 15px); }
.details { margin-top: 16px; border: 1px solid var(--line); border-radius: 8px; }
.details header { justify-content: space-between; }
.details dl { font-size: 13px; }
.control { margin-bottom: 10px; }
.device-table { overflow-x: auto; }
table { width: 100%; font-size: 13px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.device-table table { min-width: 420px; table-layout: fixed; }
.device-table th:first-child { width: 32%; }
th, td { text-align: right; padding: 10px; overflow-wrap: anywhere; }
th { color: var(--muted); font-weight: 500; background: var(--surface-2); }
th:first-child, td:first-child { text-align: left; }
thead, tbody { border-bottom: 1px solid var(--row-line); }
.issue { padding-top: 0; }
small { color: var(--muted); font-size: 12px; display: block; }
.joints { display: grid; grid-template-columns: repeat(auto-fit, minmax(66px, 1fr)); text-align: center; padding: 14px 8px; gap: 8px; }
@container monitor (min-width: 585px) and (max-width: 859px) {
  .telemetry { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
}
</style>
