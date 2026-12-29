<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import TeleopMonitorPanel from './TeleopMonitorPanel.vue'
import { teleopApi, type TeleopControlAction, type TeleopProcessItem } from '@/api'
import { useTasks, taskCountSummary } from '@/stores/tasks'
import { useTaskControl } from '@/stores/taskControl'
import { confirmDlg } from '@/composables/confirm'
import { useVisiblePoll } from './useVisiblePoll'

const emit = defineEmits<{ openTask: [id: number, records?: boolean] }>()
const tasks = useTasks()
const control = useTaskControl()
const task = computed(() => tasks.runningTask)
const counts = computed(() => task.value ? taskCountSummary(task.value) : null)
const monitor = computed(() => control.monitor)
const preview = ref(false)
const devices = ref(false)
const processes = ref<TeleopProcessItem[]>([])
useVisiblePoll(() => preview.value ? 5000 : 0, async () => {
  processes.value = await teleopApi.getProcesses()
})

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
  if (control.overdue) return '尚未找到本次录制结果，请核对录制记录和现场状态'
  return monitor.value?.error
})
const needsCheck = computed(() => control.stale || control.uncertain || monitor.value?.gateway_ok === false)
const previewStatus = computed(() => {
  const m = monitor.value
  if (!m || control.unavailable || control.moving) return null
  // 共用预览组件在旧接口下有枚举回退，任务页只显示服务端给出的名称。
  return { ...m, session_state: null, loop_state: null }
})

const confirmations: Partial<Record<TeleopControlAction, [string, string, string]>> = {
  teleop_start: ['确认准备操作？', '机械臂将连接并回零，期间会移动。请确认人员已离开运动范围，现场可以安全启动。最长约 80 秒。', '确认并回零'],
  stop_runtime: ['停止控制程序？', '请确认机械臂已安全就位。停止后将退出遥操作。', '停止程序'],
  kill_runtime: ['确认正常停止无响应？', '强制停止将中断控制程序，未保存的数据可能丢失。请核对现场状态。', '确认强制停止'],
  stop_vr: ['停止 VR 与语音？', '头显和语音触发将不可用。', '停止 VR'],
  pause: ['暂停控制环？', '暂停后无法开始录制，需在现场恢复。', '暂停控制环'],
}

let active = true
onBeforeUnmount(() => { active = false })
async function run(action: TeleopControlAction) {
  if (!control.allowed(action) || control.checking) return
  const expected = task.value?.id
  const confirm = confirmations[action] ?? (action === 'capture_stop' && (!expected || control.ownerChanged)
    ? ['停止现场录制？', '录制归属尚未确定，请核实现场录制后再停止。', '停止录制'] : null)
  if (confirm && !await confirmDlg({ title: confirm[0], msg: confirm[1], ok: confirm[2], danger: action !== 'pause' })) return
  if (!active || document.hidden || (action === 'capture_stop' && !confirm && control.ownerChanged)) return
  devices.value = false
  await control.send(action, expected)
}

async function verifyMissing() {
  await control.recheck()
  if (!control.overdue || control.unavailable) return
  if (await confirmDlg({
    title: '已在现场确认保存结束？',
    msg: '平台仍未核对到新增记录。请先核查现场文件。解除等待不会增加已录条数，也不会重新发送停止指令。',
    ok: '已核实，解除等待',
  })) control.acknowledgeMissing()
}
</script>

<template>
  <section class="card tctrl-card" aria-label="当前任务">
    <div class="tctrl-bar">
      <div class="identity">
        <div class="tk-caption">
          <span>{{ task ? '当前任务' : control.recording ? '现场录制' : '当前任务' }}</span>
          <span v-if="task" class="mono">{{ task.code || '#' + task.id }}</span>
        </div>
        <button v-if="task" class="task-name cell-ellipsis" :title="task.name" @click="emit('openTask', task.id)">{{ task.name }}</button>
        <b v-else class="idle">{{ control.unavailable ? '等待状态更新' : control.recording ? '录制归属待核对' : '暂无运行任务' }}</b>
      </div>
      <div v-if="task && counts" class="counts">
        <div class="row between">
          <span class="num"><b>{{ counts.recorded }}</b><span v-if="counts.target"> / {{ counts.target }}</span> 条</span>
          <a-button type="link" size="small" @click="emit('openTask', task.id, true)">录制记录<AppIcon name="right" size="sm" /></a-button>
        </div>
        <div v-if="counts.target" class="meter"><i :style="{ width: Math.min(100, counts.recorded * 100 / counts.target) + '%' }" /></div>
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
          <a-button v-else-if="control.overdue && control.canOperate" @click="verifyMissing">核对保存</a-button>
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
      <span v-else class="muted">{{ control.moving ? '回零完成后恢复预览' : '预览暂不可用' }}</span>
    </div>
  </section>

  <a-modal v-model:open="devices" title="设备操作" :footer="null" :width="480" centered>
    <div class="device-row">
      <div>控制程序<small>{{ control.unavailable ? '状态未知' : control.moving ? '正在回零' : monitor?.online ? '在线' : '离线' }}</small></div>
      <a-button v-if="monitor?.online || control.moving" :disabled="!control.allowed('stop_runtime')" @click="run('stop_runtime')">停止控制程序</a-button>
      <a-button v-else :disabled="!control.allowed('start_runtime')" @click="run('start_runtime')">启动控制程序</a-button>
    </div>
    <div class="device-row">
      <div>遥操作<small>{{ control.unavailable ? '—' : monitor?.session_label || '—' }}</small></div>
      <a-button :disabled="!control.allowed('pause')" @click="run('pause')">暂停控制环</a-button>
    </div>
    <div class="device-row">
      <div>VR 与语音<small v-if="monitor?.online">停止控制程序后可操作</small></div>
      <div class="row" style="gap:8px">
        <a-button :disabled="!control.allowed('start_vr')" @click="run('start_vr')">启动 VR</a-button>
        <a-button :disabled="!control.allowed('stop_vr')" @click="run('stop_vr')">停止 VR</a-button>
      </div>
    </div>
    <details v-if="control.canOperate" class="emergency">
      <summary>异常处理</summary>
      <div class="device-row"><small>仅在正常停止无响应时可用</small>
        <a-button danger :disabled="!control.allowed('kill_runtime')" @click="run('kill_runtime')">强制停止</a-button>
      </div>
    </details>
  </a-modal>
</template>

<style scoped>
.tctrl-card { padding: 16px 20px; }
.tctrl-bar, .actions, .device-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.tctrl-bar { gap: 16px 28px; }
.identity { flex: 1 1 190px; min-width: 0; }
.tk-caption, .counts, .main-act, .device-row small { color: var(--muted); font-size: 13px; }
.tk-caption { display: flex; gap: 10px; font-size: 12px; margin-bottom: 4px; }
.task-name, .idle { font: inherit; font-size: 17px; color: var(--title); font-weight: 600; }
.task-name { border: none; background: transparent; text-align: left; padding: 0; cursor: pointer; }
.task-name:hover { color: var(--accent-text); }
.counts { flex: 1 1 170px; max-width: 248px; min-width: 0; }
.counts b { color: var(--title); font-size: 18px; }
.counts .row { align-items: center; gap: 6px; }
.counts .ant-btn { padding: 0; font-size: 12px; }
.meter { margin-top: 6px; background: var(--surface-3); border-radius: 3px; overflow: hidden; height: 4px; }
.meter i { display: block; height: 100%; background: var(--accent); }
.actions { margin-left: auto; gap: 8px; }
.main-act:empty { display: none; }
.main-act .ant-btn { min-width: 112px; }
.main-act .ant-btn-loading:disabled {
  opacity: 1;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: progress;
}
.warning { display: flex; gap: 8px; align-items: center; margin-top: 12px; font-size: 13px; color: var(--warn); }
.preview { margin-top: 16px; }
.device-row { justify-content: space-between; padding-block: 15px; border-bottom: 1px solid var(--line); }
.device-row small { display: block; margin-top: 4px; }
.emergency { margin-top: 14px; font-size: 13px; color: var(--muted); }
.emergency summary { cursor: pointer; }
@media (min-width: 992px) and (max-width: 1199px) {
  .tctrl-card { padding: 14px; }
  .tctrl-bar { gap: 14px; }
  .identity { flex-basis: 155px; }
  .counts { flex-basis: 150px; }
  .actions { gap: 6px; }
  .actions .ant-btn { padding-inline: 10px; }
}
@media (max-width: 991px) {
  .counts { max-width: none; }
  .actions { width: 100%; }
  .main-act { margin-left: auto; }
}
@media (max-width: 560px) {
  .tctrl-card { padding: 12px; }
  .actions { gap: 4px; }
  .actions .ant-btn { padding-inline: 8px; }
  .main-act .ant-btn { min-width: auto; }
}
</style>
