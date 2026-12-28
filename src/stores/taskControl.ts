import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { ApiError, teleopApi, type TeleopControlAction, type TeleopMonitorOut, type CollectTaskAction, type CollectTaskItem } from '@/api'
import { useSession } from './session'
import { useTasks } from './tasks'
import { captureKeys, savedRecording, savingReported, controlAllowed } from './taskControlState'
import { toast } from '@/composables/toast'

interface Capture {
  owner: number | null
  before?: Set<string>
  count?: number
  stoppedAt?: number
}

// 控制命令不随抽屉或页签销毁。只有采集任务页面负责启动读取定时器。
export const useTaskControl = defineStore('taskControl', () => {
  const session = useSession()
  const tasks = useTasks()
  const monitor = ref<TeleopMonitorOut | null>(null)
  const stale = ref(false)
  const checking = ref(false)
  const pending = ref<TeleopControlAction | null>(null)
  const transitioning = ref(false)
  const uncertain = ref('')
  const stopUnanswered = ref(false)
  const busySince = ref(0)
  const capture = ref<Capture | null>(null)
  const overdue = ref(false)
  const revision = ref(0)
  const unavailable = computed(() => stale.value || !monitor.value || monitor.value.gateway_ok === false)
  const moving = computed(() => !!monitor.value?.busy || pending.value === 'teleop_start')
  const saving = computed(() => !!capture.value?.stoppedAt || savingReported(monitor.value))
  const recording = computed(() => !!monitor.value?.recording || (!!capture.value && !saving.value))
  const ownerChanged = computed(() => !!capture.value && capture.value.owner !== (tasks.runningTask?.id ?? null))
  const canOperate = computed(() => session.can('tasks') && monitor.value?.control_enabled === true)
  const blocked = computed(() => {
    if (unavailable.value) return '当前状态待核对'
    if (uncertain.value) return '请先核对指令结果'
    if (moving.value) return '正在连接机械臂并回零'
    if (saving.value) return '正在保存录制'
    if (recording.value) return '请先停止录制'
    if (checking.value || pending.value || transitioning.value) return '正在执行操作'
    return ''
  })

  function taskBlock(task: CollectTaskItem, action: CollectTaskAction) {
    if (transitioning.value) return '正在更新任务'
    if (action === 'start' || action === 'resume') {
      if (tasks.runningTask && tasks.runningTask.id !== task.id) return '已有运行任务'
      return blocked.value
    }
    if (task.status === 'running' || task.id === tasks.runningTask?.id) return blocked.value
    return ''
  }

  async function transition(task: CollectTaskItem, action: CollectTaskAction) {
    const reason = taskBlock(task, action)
    if (task.actions && !task.actions.includes(action)) throw new ApiError('任务操作已变化，请刷新后再试', 40901)
    if (!session.can('tasks') || reason) throw new ApiError(reason || '没有操作权限', 40901)
    transitioning.value = true
    try {
      return await tasks.transitionTask(task.id, action)
    } finally {
      transitioning.value = false
      if (!document.hidden) void refresh(true)
    }
  }

  function allowed(action: TeleopControlAction) {
    const m = monitor.value
    if (!m || !canOperate.value || transitioning.value || pending.value || stale.value) return false
    return controlAllowed(action, m, {
      hasTask: !!tasks.runningTask,
      recording: recording.value,
      saving: saving.value,
      stopUnanswered: stopUnanswered.value,
      uncertain: !!uncertain.value,
    })
  }

  // 在录制期间记住原有目录。控制接口成功只代表停止生效，列表可晚于控制响应更新。
  function rememberCapture(task = tasks.runningTask) {
    capture.value = { owner: task?.id ?? null, count: task?.recording_count ?? undefined }
    const current = capture.value
    void tasks.fetchRecordings(current.owner).then(rows => {
      if (capture.value === current) current.before = captureKeys(rows)
    }).catch(() => { /* 基线缺失时用任务服务端计数核对 */ })
  }

  function waitForSave() {
    if (capture.value) capture.value.stoppedAt ??= Date.now()
  }

  async function checkSave() {
    const current = capture.value
    if (!current?.stoppedAt) return
    overdue.value = Date.now() - current.stoppedAt > 30_000
    const rows = await tasks.fetchRecordings(current.owner)
    if (capture.value !== current || unavailable.value || monitor.value?.recording || savingReported(monitor.value)) return
    const result = current.before && savedRecording(rows, current.before, current.owner)
    const countChanged = !current.before && rows.length > 0 && current.owner === tasks.runningTask?.id && current.count != null &&
      (tasks.runningTask.recording_count ?? 0) > current.count && !rows.some(r => r.state === 'copying')
    if (!result && !countChanged) return
    capture.value = null
    overdue.value = false
    revision.value++
    if (result && ['missing', 'incomplete'].includes(result.state)) {
      toast(`录制异常 · ${result.dir}，请检查录制记录`, { type: 'warn' })
    } else {
      toast(current.owner == null ? '录制已保存，可在未归属录制中认领' : '录制已保存')
    }
  }

  let version = 0
  let reading: Promise<void> | null = null
  async function read() {
    const requestVersion = version
    try {
      const [m] = await Promise.all([
        teleopApi.getMonitor(AbortSignal.timeout(8000)),
        tasks.fetchRunningTask(),
      ])
      if (requestVersion !== version) return
      if (!m || typeof m.online !== 'boolean') throw new Error('遥操作状态不可用')
      monitor.value = m
      stale.value = false
      if (m.gateway_ok === false) return
      if (m.busy) busySince.value ||= Date.now()
      else if (pending.value !== 'teleop_start') busySince.value = 0
      if (!m.online && !m.busy) stopUnanswered.value = false
      if (m.recording && !capture.value) rememberCapture()
      if (m.recording === false && capture.value && !pending.value && !m.busy) waitForSave()
    } catch {
      if (requestVersion === version) stale.value = true
    }
  }

  async function refresh(fresh = false) {
    if (fresh && reading) await reading
    reading ??= read().finally(() => { reading = null })
    await reading
  }

  async function poll() {
    await refresh()
    if (capture.value?.stoppedAt && !unavailable.value) await checkSave()
  }

  async function recheck() {
    await refresh(true)
    if (unavailable.value) return
    uncertain.value = ''
    if (capture.value?.stoppedAt) await checkSave().catch(() => toast('录制列表暂不可用', { type: 'warn' }))
  }

  function acknowledgeMissing() {
    if (!canOperate.value || !overdue.value || unavailable.value || monitor.value?.recording || savingReported(monitor.value)) return
    capture.value = null
    overdue.value = false
    revision.value++
  }

  // 确认框打开期间可能发生权限、运行任务或设备切换。发送前重新读取并校验。
  async function send(action: TeleopControlAction, expectedId?: number) {
    if (checking.value || !allowed(action)) return
    const startVersion = version
    checking.value = true
    try {
      await refresh(true)
      if (startVersion !== version) return
      if (document.hidden || !allowed(action) || tasks.runningTask?.id !== expectedId) {
        toast('任务或设备状态已变化，请核对后操作', { type: 'warn' })
        return
      }
      pending.value = action
      const owner = tasks.runningTask
      if (action !== 'kill_runtime') stopUnanswered.value = false
      if (action === 'teleop_start') busySince.value = Date.now()
      const res = await teleopApi.control(action)
      if (startVersion !== version) return
      if (action === 'capture_stop') waitForSave()
      if (action === 'capture_start' && !capture.value) rememberCapture(owner)
      if (action === 'kill_runtime') {
        stopUnanswered.value = false
        uncertain.value = ''
      }
      toast(res?.message || res?.label || '操作已生效')
    } catch (error) {
      if (startVersion !== version) return
      const code = error instanceof ApiError ? error.code : -1
      const msg = error instanceof ApiError ? error.message : '未收到控制程序回应'
      if (code === 50201 || code === -1 || code === 504) {
        uncertain.value = msg
        if (action === 'stop_runtime') stopUnanswered.value = true
      } else {
        toast(msg || (code === 50203 ? '指令执行失败' : '操作失败'), { type: code === 40901 ? 'warn' : 'crit' })
      }
    } finally {
      if (startVersion === version) {
        await refresh(true)
        if (startVersion === version) {
          pending.value = null
          checking.value = false
          if (!monitor.value?.busy) busySince.value = 0
          revision.value++
        }
      }
    }
  }

  window.addEventListener('dms:logout', () => {
    version++
    monitor.value = null
    stale.value = false
    pending.value = null
    capture.value = null
    busySince.value = 0
    uncertain.value = ''
    checking.value = transitioning.value = overdue.value = stopUnanswered.value = false
  })

  return {
    monitor, pending, checking, moving, recording, saving, ownerChanged, canOperate, blocked, taskBlock, transition, allowed,
    busySince, stopUnanswered, uncertain, unavailable, stale, overdue, transitioning, revision,
    refresh, poll, recheck, acknowledgeMissing, send,
  }
})
