<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import TeleopMonitorPanel from './TeleopMonitorPanel.vue'
import {
  ApiError,
  teleopApi,
  type CollectTaskItem,
  type TeleopControlAction,
  type TeleopMonitorOut,
  type TeleopProcessItem,
} from '@/api'
import { useSession } from '@/stores/session'
import { confirmDlg } from '@/composables/confirm'
import { toast } from '@/composables/toast'

const props = withDefaults(
  defineProps<{
    monitor: TeleopMonitorOut | null
    processes?: TeleopProcessItem[]
    runningTask: CollectTaskItem | null
    compact?: boolean
    showPreviewToggle?: boolean
  }>(),
  {
    processes: () => [],
    compact: false,
    showPreviewToggle: true,
  },
)

const emit = defineEmits<{
  refreshMonitor: []
  controlled: []
  openTask: [id: number]
}>()

const session = useSession()
const hasPerm = computed(() => session.can('tasks'))
const controlEnabled = computed(() => props.monitor?.control_enabled === true)
const canControl = computed(() => hasPerm.value && controlEnabled.value)
const online = computed(() => Boolean(props.monitor?.online))
const gatewayOk = computed(() => props.monitor?.gateway_ok !== false)
const paused = computed(() => Boolean(props.monitor?.paused || props.monitor?.loop_state === 'PAUSED'))
const recording = computed(() => Boolean(props.monitor?.recording))

const busyAction = ref<TeleopControlAction | null>(null)
const uncertainWarning = ref('')
const previewOpen = ref(false)
const recheckTimers: ReturnType<typeof setTimeout>[] = []

function clearRecheckTimers() {
  while (recheckTimers.length) {
    const t = recheckTimers.pop()
    if (t) clearTimeout(t)
  }
}

onBeforeUnmount(() => {
  clearRecheckTimers()
})

const disabledReason = computed(() => {
  if (!hasPerm.value) return '当前角色没有操作权限（需要 tasks:operate）'
  if (!props.monitor) return '正在获取遥操作状态…'
  if (!controlEnabled.value) return '当前环境未开放平台遥操作控制'
  return ''
})

const killRuntimeTip = computed(() => {
  if (!canControl.value) return disabledReason.value
  if (recording.value) return '当前正在录制中，强制终止可能导致未落盘数据丢失；仅在程序卡死时使用'
  return '仅在「停止控制程序」无响应或程序卡死时使用'
})

const canStartCapture = computed(() =>
  canControl.value && online.value && !recording.value && Boolean(props.runningTask) && !busyAction.value,
)
const startCaptureTip = computed(() => {
  if (!canControl.value) return disabledReason.value
  if (!online.value) return '控制程序当前不在线'
  if (recording.value) return '当前已在录制中'
  if (!props.runningTask) return '请先将目标采集任务启动为「采集中」'
  return '开始录制（将自动归属到当前采集中的任务）'
})

async function runAction(
  action: TeleopControlAction,
  opts?: { confirmTitle?: string; confirmMsg?: string; okText?: string },
) {
  if (!canControl.value || busyAction.value) return
  if (opts?.confirmTitle) {
    const ok = await confirmDlg({
      title: opts.confirmTitle,
      msg: opts.confirmMsg || '请确认现场设备处于安全状态后再继续。',
      ok: opts.okText || '确认执行',
      danger: action === 'stop_vr' || action === 'stop_runtime' || action === 'kill_runtime',
    })
    if (!ok) return
  }

  busyAction.value = action
  uncertainWarning.value = ''
  try {
    const res = await teleopApi.control(action)
    const msg = res?.message || `${res?.label || action} 已执行`
    toast(msg)
    emit('refreshMonitor')
    emit('controlled')
  } catch (err: any) {
    const code = err instanceof ApiError ? err.code : -1
    if (code === 40901) {
      toast(err?.message || '当前状态不允许执行该操作', { type: 'warn' })
      emit('refreshMonitor')
    } else if (code === 50201) {
      uncertainWarning.value =
        '指令未收到控制程序回应（可能已执行也可能未执行），请先观察实时设备状态确认结果，切勿盲目重试。'
      toast('指令超时未收到回应，不确定是否已执行，请核对实时状态', { type: 'warn' })
      clearRecheckTimers()
      emit('refreshMonitor')
      recheckTimers.push(setTimeout(() => emit('refreshMonitor'), 1500))
      recheckTimers.push(setTimeout(() => emit('refreshMonitor'), 3500))
    } else if (code === 50202) {
      toast('控制程序不在线，无法执行指令', { type: 'crit' })
      emit('refreshMonitor')
    } else if (code === 50203) {
      toast(err?.message || '遥操作指令执行失败', { type: 'crit' })
      emit('refreshMonitor')
    } else {
      toast(err?.message || '遥操作控制请求失败', { type: 'crit' })
    }
  } finally {
    busyAction.value = null
  }
}
</script>

<template>
  <div class="tctrl-card" :class="{ compact }">
    <div class="tctrl-top">
      <div class="row wrap" style="gap:8px;align-items:center">
        <b>遥操作远程控制</b>
        <StatusBadge v-if="monitor && !gatewayOk" kind="warn" text="消息网关异常" />
        <StatusBadge v-else :kind="online ? 'good' : ''" :text="online ? '控制程序在线' : '控制程序离线'" />
        <a-tooltip
          v-if="online && paused"
          :title="monitor?.session_label ? `会话：${monitor.session_label}（控制环已暂停）` : '控制环处于暂停态'"
        >
          <StatusBadge kind="warn" text="已暂停" />
        </a-tooltip>
        <StatusBadge
          v-else-if="online && monitor?.session_label"
          kind="info"
          :text="monitor.session_label"
        />
        <span v-if="online && recording" class="tctrl-rec-pill">
          <i class="tctrl-rec-dot" />
          {{ monitor?.capture_label || '录制中' }}
        </span>
        <span v-if="runningTask" class="tctrl-task-link">
          <span class="muted">归属任务：</span>
          <a @click="emit('openTask', runningTask.id)">
            {{ runningTask.code ? `${runningTask.code} · ` : '' }}{{ runningTask.name }}
          </a>
        </span>
        <span v-else-if="controlEnabled" class="muted" style="font-size:12px">
          暂无采集中的任务
        </span>
      </div>
      <div class="row" style="gap:6px">
        <a-button v-if="showPreviewToggle" size="small" @click="previewOpen = !previewOpen">
          <AppIcon :name="previewOpen ? 'up' : 'eye'" size="sm" />
          {{ previewOpen ? '收起实时状态' : '实时状态与画面' }}
        </a-button>
        <a-button size="small" type="text" @click="emit('refreshMonitor')">
          <AppIcon name="refresh" size="sm" />
        </a-button>
      </div>
    </div>

    <a-alert
      v-if="monitor && !gatewayOk"
      type="warning"
      show-icon
      message="平台消息网关异常，暂无法确认控制程序状态，控制指令可能无法送达"
    />

    <a-alert
      v-if="uncertainWarning"
      type="warning"
      show-icon
      closable
      :message="uncertainWarning"
      @close="uncertainWarning = ''"
    />

    <a-alert
      v-if="!canControl && disabledReason"
      type="info"
      show-icon
      :message="disabledReason"
    />

    <div class="tctrl-groups">
      <div class="tctrl-group">
        <span class="tctrl-glabel">系统进程</span>
        <div class="row wrap" style="gap:6px">
          <a-button
            size="small"
            :loading="busyAction === 'start_vr'"
            :disabled="!canControl || !!busyAction"
            :title="disabledReason || undefined"
            @click="runAction('start_vr')"
          >
            启动 VR/语音
          </a-button>
          <a-button
            size="small"
            danger
            :loading="busyAction === 'stop_vr'"
            :disabled="!canControl || recording || !!busyAction"
            :title="recording ? '录制中禁止停止 VR/语音' : (disabledReason || undefined)"
            @click="runAction('stop_vr', { confirmTitle: '停止 VR 与语音服务？', confirmMsg: '停止后现场头显和语音触发将不可用。' })"
          >
            停止 VR/语音
          </a-button>
          <a-button
            size="small"
            :loading="busyAction === 'start_runtime'"
            :disabled="!canControl || !!busyAction"
            :title="disabledReason || undefined"
            @click="runAction('start_runtime')"
          >
            启动控制程序
          </a-button>
          <a-button
            size="small"
            danger
            :loading="busyAction === 'stop_runtime'"
            :disabled="!canControl || recording || !!busyAction"
            :title="recording ? '录制中禁止停止控制程序' : (disabledReason || undefined)"
            @click="runAction('stop_runtime', { confirmTitle: '停止遥操作控制程序？', confirmMsg: '停止后控制程序将离线，请确保机械臂已安全就位。' })"
          >
            停止控制程序
          </a-button>
          <a-tooltip :title="killRuntimeTip">
            <a-button
              size="small"
              danger
              type="dashed"
              :loading="busyAction === 'kill_runtime'"
              :disabled="!canControl || !!busyAction"
              @click="runAction('kill_runtime', {
                confirmTitle: '强制终止控制程序？',
                confirmMsg: recording
                  ? '当前正处于录制状态，强制终止可能导致未落盘数据丢失！仅建议在「停止控制程序」无响应或程序卡死时使用。'
                  : '将直接强制结束遥操作控制程序进程，仅建议在正常停止无响应或程序卡死时使用，请确保机械臂处于安全位置。',
                okText: '确认强制终止',
              })"
            >
              强制终止
            </a-button>
          </a-tooltip>
        </div>
      </div>

      <div class="tctrl-group">
        <span class="tctrl-glabel">遥操作与录制</span>
        <div class="row wrap" style="gap:6px">
          <a-button
            size="small"
            :loading="busyAction === 'pause'"
            :disabled="!canControl || !online || paused || !!busyAction"
            :title="paused ? '遥操作当前已处于暂停状态' : (!online ? '控制程序当前不在线' : (disabledReason || undefined))"
            @click="runAction('pause')"
          >
            <AppIcon name="pause" size="sm" />{{ paused ? '已暂停' : '暂停遥操作' }}
          </a-button>
          <a-tooltip :title="startCaptureTip">
            <a-button
              size="small"
              type="primary"
              :loading="busyAction === 'capture_start'"
              :disabled="!canStartCapture"
              @click="runAction('capture_start')"
            >
              <AppIcon name="play" size="sm" />开始录制
            </a-button>
          </a-tooltip>
          <a-button
            size="small"
            type="primary"
            danger
            :loading="busyAction === 'capture_stop'"
            :disabled="!canControl || !online || !recording || !!busyAction"
            :title="!recording ? '当前未在录制中' : (disabledReason || undefined)"
            @click="runAction('capture_stop')"
          >
            <AppIcon name="stop" size="sm" />停止录制
          </a-button>
        </div>
      </div>
    </div>

    <div v-if="busyAction" class="muted" style="font-size:12px">
      正在下发指令，等待设备回应（最多 8 秒）…
    </div>

    <div v-if="showPreviewToggle && previewOpen" class="tctrl-preview">
      <TeleopMonitorPanel :monitor="monitor" :processes="processes" :compact="compact" :stream-active="previewOpen" />
    </div>
  </div>
</template>

<style scoped>
.tctrl-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tctrl-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.tctrl-task-link {
  font-size: 12.5px;
}
.tctrl-rec-pill {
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
.tctrl-rec-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--crit-solid);
  animation: tctrl-pulse 1.5s infinite;
}
@keyframes tctrl-pulse {
  0% { box-shadow: 0 0 0 0 rgba(229, 72, 77, 0.55); }
  70% { box-shadow: 0 0 0 6px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
.tctrl-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 24px;
  align-items: center;
}
.tctrl-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tctrl-glabel {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}
.tctrl-preview {
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
</style>
