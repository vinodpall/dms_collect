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
    hideTaskLink?: boolean
  }>(),
  {
    processes: () => [],
    compact: false,
    showPreviewToggle: true,
    hideTaskLink: false,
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

const readonlyHint = computed(() => {
  if (!hasPerm.value) return '当前仅支持查看'
  if (props.monitor && !controlEnabled.value) return '未开放远程控制'
  return ''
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

const killRuntimeTip = computed(() => {
  if (recording.value) return '当前正在录制中，强制终止可能导致未落盘数据丢失；仅在程序卡死时使用'
  return '仅在「停止控制程序」无响应或程序卡死时使用'
})

const processActionBusy = computed(() =>
  busyAction.value === 'start_runtime' ||
  busyAction.value === 'stop_runtime' ||
  busyAction.value === 'kill_runtime' ||
  busyAction.value === 'start_vr' ||
  busyAction.value === 'stop_vr',
)

function handleProcessMenu(info: { key: string | number }) {
  const key = String(info.key) as TeleopControlAction
  if (key === 'start_runtime') {
    runAction('start_runtime')
  } else if (key === 'start_vr') {
    runAction('start_vr')
  } else if (key === 'stop_runtime') {
    if (recording.value) return
    runAction('stop_runtime', {
      confirmTitle: '停止遥操作控制程序？',
      confirmMsg: '停止后控制程序将离线，请确保机械臂已安全就位。',
    })
  } else if (key === 'stop_vr') {
    if (recording.value) return
    runAction('stop_vr', {
      confirmTitle: '停止 VR 与语音服务？',
      confirmMsg: '停止后现场头显和语音触发将不可用。',
    })
  } else if (key === 'kill_runtime') {
    runAction('kill_runtime', {
      confirmTitle: '强制终止控制程序？',
      confirmMsg: recording.value
        ? '当前正处于录制状态，强制终止可能导致未落盘数据丢失！仅建议在「停止控制程序」无响应或程序卡死时使用。'
        : '将直接强制结束遥操作控制程序进程，仅建议在正常停止无响应或程序卡死时使用，请确保机械臂处于安全位置。',
      okText: '确认强制终止',
    })
  }
}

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
    <div class="tctrl-bar">
      <!-- 左侧：标题 + 核心状态 + 可选归属任务 -->
      <div class="tctrl-left">
        <span class="tctrl-title">遥操作控制</span>
        <StatusBadge v-if="monitor && !gatewayOk" kind="warn" text="消息网关异常" />
        <StatusBadge v-else :kind="online ? 'good' : ''" :text="online ? '控制程序在线' : '控制程序离线'" />
        <span v-if="online && recording" class="tctrl-rec-pill">
          <i class="tctrl-rec-dot" />
          {{ monitor?.capture_label || '录制中' }}
        </span>
        <a-tooltip
          v-else-if="online && paused"
          :title="monitor?.session_label ? `会话：${monitor.session_label}（控制环已暂停）` : '控制环处于暂停态'"
        >
          <StatusBadge kind="warn" text="已暂停" />
        </a-tooltip>
        <StatusBadge
          v-else-if="online && monitor?.session_label"
          kind="info"
          :text="monitor.session_label"
        />

        <template v-if="!hideTaskLink && runningTask">
          <span class="tctrl-sep" aria-hidden="true" />
          <a class="tctrl-task-link" @click="emit('openTask', runningTask.id)">
            <span class="mono">{{ runningTask.code || `#${runningTask.id}` }}</span>
            <span>{{ runningTask.name }}</span>
          </a>
        </template>
      </div>

      <!-- 右侧：状态感知主操作 + 进程控制下拉 + 画面切换 -->
      <div class="tctrl-right">
        <a-tooltip v-if="readonlyHint" :title="disabledReason">
          <span class="tctrl-ro-hint">{{ readonlyHint }}</span>
        </a-tooltip>

        <template v-if="online && recording">
          <a-button
            size="small"
            type="primary"
            danger
            :loading="busyAction === 'capture_stop'"
            :disabled="!canControl || !!busyAction"
            :title="disabledReason || undefined"
            @click="runAction('capture_stop')"
          >
            <AppIcon name="stop" size="sm" />停止录制
          </a-button>
        </template>
        <template v-else-if="online">
          <a-button
            v-if="!paused"
            size="small"
            :loading="busyAction === 'pause'"
            :disabled="!canControl || !!busyAction"
            :title="disabledReason || undefined"
            @click="runAction('pause')"
          >
            <AppIcon name="pause" size="sm" />暂停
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
        </template>
        <template v-else>
          <a-tooltip :title="disabledReason || undefined">
            <a-button
              size="small"
              type="primary"
              :loading="busyAction === 'start_runtime'"
              :disabled="!canControl || !!busyAction"
              @click="runAction('start_runtime')"
            >
              <AppIcon name="play" size="sm" />启动控制程序
            </a-button>
          </a-tooltip>
        </template>

        <a-dropdown
          :trigger="['click']"
          placement="bottomRight"
          :disabled="!canControl || !!busyAction"
        >
          <a-button
            size="small"
            :loading="processActionBusy && !( !online && busyAction === 'start_runtime' )"
            :disabled="!canControl || !!busyAction"
            :title="disabledReason || undefined"
          >
            进程控制<AppIcon name="down" size="sm" />
          </a-button>
          <template #overlay>
            <a-menu @click="handleProcessMenu">
              <a-menu-item key="start_runtime">启动控制程序</a-menu-item>
              <a-menu-item key="start_vr">启动 VR / 语音</a-menu-item>
              <a-menu-divider />
              <a-menu-item key="stop_runtime" danger :disabled="recording">
                停止控制程序
              </a-menu-item>
              <a-menu-item key="stop_vr" danger :disabled="recording">
                停止 VR / 语音
              </a-menu-item>
              <a-menu-divider />
              <a-menu-item key="kill_runtime" danger :title="killRuntimeTip">
                强制终止控制程序
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>

        <a-button
          v-if="showPreviewToggle"
          size="small"
          type="text"
          @click="previewOpen = !previewOpen"
        >
          <AppIcon :name="previewOpen ? 'up' : 'eye'" size="sm" />
          {{ previewOpen ? '收起画面' : '实时画面' }}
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

    <div v-if="busyAction" class="tctrl-busy muted">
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
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow-card);
  padding: 11px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tctrl-card.compact {
  border-radius: 8px;
  background: var(--surface-2);
  box-shadow: none;
  padding: 10px 14px;
}
.tctrl-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.tctrl-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.tctrl-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--title);
  white-space: nowrap;
}
.tctrl-sep {
  width: 1px;
  height: 14px;
  background: var(--line-strong);
  flex: none;
}
.tctrl-task-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--accent-text);
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tctrl-task-link:hover {
  color: var(--accent-hover);
}
.tctrl-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
.tctrl-ro-hint {
  font-size: 12px;
  color: var(--muted);
  cursor: help;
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
.tctrl-busy {
  font-size: 12px;
}
.tctrl-preview {
  padding-top: 10px;
  border-top: 1px solid var(--row-line);
}
</style>
