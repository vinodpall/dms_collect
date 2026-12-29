<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import TeleopMonitorPanel from './TeleopMonitorPanel.vue'
import { teleopApi, type TeleopControlAction, type TeleopProcessItem } from '@/api'
import { useTasks } from '@/stores/tasks'
import { useTaskControl } from '@/stores/taskControl'
import { confirmDlg } from '@/composables/confirm'
import StatusBadge from '@/components/StatusBadge.vue'
import { teleopSession, vrRunning } from './previewStatus'
import { useVisiblePoll } from './useVisiblePoll'

const tasks = useTasks()
const control = useTaskControl()
const task = computed(() => tasks.runningTask)
const monitor = computed(() => control.monitor)
const preview = ref(false)
const devices = ref(false)
const processes = ref<TeleopProcessItem[]>([])
let processRequest = 0
const refreshing = ref(false)
async function refreshPrograms() {
  const id = ++processRequest
  refreshing.value = true
  try {
    const res = await teleopApi.getProcesses()
    if (id === processRequest) processes.value = Array.isArray(res) ? res : []
  } catch {
    if (id === processRequest) processes.value = []
  } finally {
    if (id === processRequest) refreshing.value = false
  }
}
watch(devices, open => { if (open) processes.value = [] })
useVisiblePoll(() => devices.value ? 2000 : preview.value ? 5000 : 0, async () => {
  if (!refreshing.value) await refreshPrograms()
})
const vr = computed(() => vrRunning(processes.value))
const vrAction = computed(() => vr.value === undefined ? null : vr.value ? 'stop_vr' : 'start_vr')
const runtimeAction = computed(() => monitor.value?.online || control.moving ? 'stop_runtime' : 'start_runtime')

const elapsed = ref(0)
watch(() => control.busySince, (start, _, cleanup) => {
  if (!start) return
  const tick = () => { elapsed.value = Math.floor((Date.now() - start) / 1000) }
  tick()
  const timer = setInterval(tick, 1000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })

const labels: Record<TeleopControlAction, string> = {
  start_runtime: '启动控制程序', stop_runtime: '停止控制程序', kill_runtime: '强制停止',
  start_vr: '启动 VR', stop_vr: '停止 VR', pause: '暂停控制环',
  teleop_start: '准备操作', capture_start: '开始录制', capture_stop: '停止录制',
}
const primary = computed(() => {
  const options: TeleopControlAction[] = ['capture_stop', 'start_runtime', 'teleop_start', 'capture_start']
  return options.find(a => (task.value || a === 'capture_stop') && control.allowed(a))
})
const warning = computed(() => {
  if (control.uncertain) return `${control.uncertain}，执行结果待核对`
  if (control.stale) return '状态更新失败，暂时无法确认当前任务和设备状态'
  if (monitor.value?.gateway_ok === false) return '消息网关异常，设备状态未知'
  if (control.ownerChanged) return '运行任务已变化，请核对本次录制归属'
  if (control.overdue) return control.saveIssue || '尚未找到本次录制结果，请核对录制记录和现场状态'
  return monitor.value?.error
})
const needsCheck = computed(() => control.stale || control.uncertain || monitor.value?.gateway_ok === false)
const previewStatus = computed(() => {
  const m = monitor.value
  if (!m || control.stale) return null
  return control.moving ? { ...m, busy: true } : m
})
const session = computed(() => teleopSession(previewStatus.value))

const confirmations: Partial<Record<TeleopControlAction, [string, string, string]>> = {
  teleop_start: ['确认准备操作？', '机械臂将连接并回零，期间会移动。请确认人员已离开运动范围，现场可以安全启动。最长约 80 秒。', '确认并回零'],
  stop_runtime: ['停止控制程序？', '请确认机械臂已安全就位。停止后将退出遥操作。', '停止程序'],
  kill_runtime: ['确认强制停止控制程序？', '强制停止将中断控制程序，未保存的数据可能丢失。请核对现场状态。', '确认强制停止'],
  stop_vr: ['停止 VR 与语音？', '头显和语音触发将不可用。', '停止 VR'],
  pause: ['暂停控制环？', '暂停后无法开始录制，需在现场恢复。', '暂停控制环'],
}

let active = true
onBeforeUnmount(() => { active = false })
async function run(action: TeleopControlAction) {
  if (!control.allowed(action) || (control.checking && action !== 'kill_runtime')) return
  const expected = task.value?.id
  const confirm = confirmations[action] ?? (action === 'capture_stop' && (!expected || control.ownerChanged)
    ? ['停止现场录制？', '录制归属尚未确定，请核实现场录制后再停止。', '停止录制'] : null)
  if (confirm && !await confirmDlg({ title: confirm[0], msg: confirm[1], ok: confirm[2], danger: action !== 'pause' })) return
  if (!active || document.hidden || (action === 'capture_stop' && !confirm && control.ownerChanged)) return
  const isVr = action === 'start_vr' || action === 'stop_vr'
  if (isVr) {
    const request = refreshPrograms()
    const id = processRequest
    await request
    if (id !== processRequest || !active || !devices.value || action !== vrAction.value) return
  }
  await control.send(action, expected)
  if (isVr && active && (devices.value || preview.value)) await refreshPrograms()
}

const verifying = ref(false)
async function verifyMissing() {
  if (verifying.value) return
  verifying.value = true
  try {
    const release = await control.recheck()
    if (!active || !release) return
    const confirmed = await confirmDlg({
      title: '已在现场确认保存结束？',
      msg: '平台仍未核对到新增记录。请先核查现场文件。解除等待不会增加已录条数，也不会重新发送停止指令。',
      ok: '已核实，解除等待',
    })
    if (active && confirmed) release()
  } finally {
    verifying.value = false
  }
}
</script>

<template>
  <section class="tctrl-widget" :class="{ live: control.recording }" aria-label="遥操作控制">
    <div class="tctrl-bar">
      <div class="tctrl-title">
        <span class="tctrl-icon" aria-hidden="true"><AppIcon name="robot" size="sm" /></span>
        <span>遥操作控制</span>
      </div>
      <div class="actions">
        <a-button type="text" :aria-expanded="preview" @click="preview = !preview">
          <AppIcon :name="preview ? 'up' : 'eye'" size="sm" />{{ preview ? '收起预览' : '预览' }}
        </a-button>
        <a-button @click="devices = true"><AppIcon name="settings" size="sm" />设备操作</a-button>
        <div class="main-act" aria-live="polite">
          <a-button v-if="needsCheck" :disabled="control.checking" @click="control.recheck()">核对状态</a-button>
          <a-button v-else-if="control.moving" loading disabled>回零中 {{ elapsed }} s</a-button>
          <a-button v-else-if="control.pending" loading disabled>{{ labels[control.pending] }}中</a-button>
          <a-button v-else-if="control.overdue && control.canOperate" :loading="verifying" :disabled="verifying" @click="verifyMissing">核对保存</a-button>
          <a-button v-else-if="control.saving" loading disabled>保存中</a-button>
          <span v-else-if="!control.canOperate" class="muted">{{ control.recording ? '录制中 · 只读' : '仅查看' }}</span>
          <a-button v-else-if="primary" :danger="primary === 'capture_stop'" type="primary"
            :loading="control.checking" @click="run(primary)">
            <AppIcon :name="primary === 'capture_stop' ? 'stop' : primary === 'teleop_start' ? 'robot' : 'play'" size="sm" />
            {{ labels[primary] }}
          </a-button>
          <span v-else-if="monitor?.paused" class="muted">控制环已暂停，请现场恢复</span>
          <span v-else-if="task && !control.transitioning" class="muted">{{ control.recording ? '等待录制状态更新' : '等待现场准备' }}</span>
        </div>
      </div>
    </div>
    <div v-if="warning" class="warning" role="alert"><AppIcon name="alert" size="sm" />{{ warning }}</div>
    <div v-if="preview" class="preview">
      <TeleopMonitorPanel v-if="previewStatus" :monitor="previewStatus" :processes="processes" compact />
      <span v-else class="muted">预览暂不可用</span>
    </div>
  </section>

  <a-modal v-model:open="devices" title="设备操作" :footer="null" :width="480" centered>
    <div class="device-row">
      <div><span class="device-name">控制程序</span><StatusBadge :kind="control.unavailable || control.moving ? 'warn' : monitor?.online ? 'good' : ''"
        :text="control.unavailable ? '未知' : control.moving ? '回零中' : monitor?.online ? '在线' : '离线'" /></div>
      <a-button :disabled="!control.allowed(runtimeAction)" :loading="control.pending === runtimeAction"
        @click="run(runtimeAction)">{{ labels[runtimeAction] }}</a-button>
    </div>
    <div class="device-row">
      <div><span class="device-name">遥操作</span><StatusBadge v-bind="session" />
        <small v-if="monitor?.paused && monitor.online && !control.unavailable">需在现场恢复控制环</small>
      </div>
      <a-button :disabled="!control.allowed('pause')" :loading="control.pending === 'pause'" @click="run('pause')">暂停控制环</a-button>
    </div>
    <div class="device-row">
      <div><span class="device-name">VR 与语音</span><StatusBadge :kind="vr ? 'good' : ''"
        :text="vr === undefined ? (refreshing ? '查询中' : '未知') : vr ? '在线' : '离线'" />
        <small v-if="monitor?.online || control.moving">停止控制程序后可操作</small>
      </div>
      <a-button v-if="vrAction" :disabled="!control.allowed(vrAction)" :loading="control.pending === vrAction"
        @click="run(vrAction)">{{ labels[vrAction] }}</a-button>
      <a-button v-else :loading="refreshing" @click="refreshPrograms">刷新状态</a-button>
    </div>
    <div v-if="control.canOperate" class="device-row">
      <div>异常处理<small>强制停止可能丢失未保存的数据</small></div>
      <a-button danger :disabled="!control.allowed('kill_runtime')" :loading="control.pending === 'kill_runtime'"
        @click="run('kill_runtime')">强制停止</a-button>
    </div>
  </a-modal>
</template>

<style scoped>
.tctrl-widget {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--line-strong) 75%, transparent);
  background: var(--tab-track);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--line-strong) 22%, transparent);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.tctrl-widget.live {
  border-color: color-mix(in srgb, var(--crit-solid) 55%, var(--line));
  background: var(--surface);
}
.tctrl-bar, .actions, .device-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tctrl-bar { justify-content: space-between; gap: 8px 14px; min-height: 30px; }
.tctrl-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
  user-select: none;
}
.tctrl-icon {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  display: inline-grid;
  place-items: center;
  background: var(--accent-soft);
  color: var(--accent-text);
  flex: none;
}
.tctrl-widget.live .tctrl-icon {
  background: var(--crit-soft);
  color: var(--crit);
}
.tctrl-bar :deep(.ant-btn) {
  height: 30px;
  padding-inline: 10px;
  font-size: 13px;
}
.main-act, .device-row small { color: var(--muted); font-size: 12.5px; }
.actions { margin-left: auto; gap: 8px; }
.main-act:empty { display: none; }
.main-act :deep(.ant-btn) { min-width: 104px; }
.main-act :deep(.ant-btn-loading:disabled) {
  opacity: 1;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: progress;
}
.warning {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--row-line);
  font-size: 12.5px;
  color: var(--warn);
}
.preview {
  margin-top: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--row-line);
  font-size: 12.5px;
}
.device-row { justify-content: space-between; padding-block: 15px; border-bottom: 1px solid var(--line); }
.device-row small { display: block; margin-top: 4px; }
.device-row:last-child { border-bottom: 0; padding-bottom: 0; }
.device-name { display: inline-block; min-width: 74px; }
.device-row .ant-btn:disabled { color: var(--muted); opacity: 1; }
.device-row .ant-btn { min-width: 136px; }
@media (max-width: 991px) {
  .tctrl-widget { padding: 6px 10px; }
  .actions { gap: 6px; }
  .tctrl-bar :deep(.ant-btn) { padding-inline: 8px; }
}
@media (max-width: 560px) {
  .actions { width: 100%; margin-left: 0; gap: 4px; }
  .main-act { margin-left: auto; }
  .main-act :deep(.ant-btn) { min-width: auto; }
}
</style>
