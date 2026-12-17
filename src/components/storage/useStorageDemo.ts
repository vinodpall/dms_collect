import { computed, onUnmounted, ref } from 'vue'
import dayjs from 'dayjs'
import { backupTasks, sampleHistory, snapshotTime, type BackupTask, type TaskId } from '@/data/storageExample'

export interface Schedule {
  enabled: boolean
  period: 'hourly' | 'daily' | 'weekly'
  time: string
  weekday: number
}

export const defaultSettings = {
  database: {
    enabled: true, period: 'daily', time: '02:00', weekday: 1,
    retention: 30, compress: true, verify: true,
  } as Schedule & { retention: number; compress: boolean; verify: boolean },
  episodes: {
    enabled: true, period: 'hourly', time: '03:00', weekday: 1,
    scope: '已完成采集的数据', limit: 0, retries: 3,
  } as Schedule & { scope: string; limit: number; retries: number },
  alerts: { warning: 80, critical: 90, days: 15, failed: true, offline: true },
}
export type Settings = typeof defaultSettings

const settingsKey = 'dms:storage-demo:settings:v1'
function loadSettings(): Settings {
  try {
    const saved = JSON.parse(sessionStorage.getItem(settingsKey) || 'null')
    if (saved?.database && saved.episodes && saved.alerts) return saved
  } catch { /* 嵌入预览可能禁用浏览器存储。 */ }
  return structuredClone(defaultSettings)
}

export function nextRun(plan: Schedule) {
  if (!plan.enabled) return '已关闭'
  if (!plan.time) return '请选择时间'
  const today = dayjs().format('YYYY-MM-DD')
  const now = dayjs(today + 'T' + snapshotTime)
  let next = dayjs(today + 'T' + plan.time)
  if (plan.period === 'hourly') {
    next = next.hour(now.hour())
    if (!next.isAfter(now)) next = next.add(1, 'hour')
  } else if (plan.period === 'daily') {
    if (!next.isAfter(now)) next = next.add(1, 'day')
  } else {
    next = next.day(plan.weekday)
    if (!next.isAfter(now)) next = next.add(1, 'week')
  }
  const day = next.isSame(now, 'day') ? '今天' : next.isSame(now.add(1, 'day'), 'day') ? '明天' : next.format('MM-DD')
  return day + ' ' + next.format('HH:mm')
}

export function useStorageDemo() {
  const settings = ref(loadSettings())
  const history = ref(structuredClone(sampleHistory))
  const progress = ref<Partial<Record<TaskId, number>>>({})
  const timers = new Set<number>()
  const message = ref('')
  let messageTimer: number
  function notify(text: string) {
    message.value = text
    window.clearTimeout(messageTimer)
    messageTimer = window.setTimeout(() => { message.value = '' }, 3200)
  }

  function save(value: Settings) {
    settings.value = value
    try {
      sessionStorage.setItem(settingsKey, JSON.stringify(value))
      notify('设置已保存，仅在当前浏览器标签页模拟生效')
    } catch {
      notify('已应用模拟设置，刷新页面后重置')
    }
  }

  const tasks = computed(() => backupTasks.map(task => {
    const records = history.value[task.id]
    const last = records.find(record => record.result === '成功')
    const percent = progress.value[task.id]
    const schedule = settings.value[task.id]
    return {
      ...task, last, progress: percent, next: nextRun(schedule),
      status: percent != null ? '备份中' : records[0]?.result ?? '未执行',
      frequency: { hourly: '每小时', daily: '每日', weekly: '每周' }[schedule.period],
      enabled: schedule.enabled,
    }
  }))

  // 仅演示执行流程。模拟记录随页面销毁，不连接真实服务器或启动定时任务。
  function start(task: BackupTask) {
    const id = task.id
    if (progress.value[id] != null) return
    const verify = id === 'episodes' || settings.value.database.verify
    const started = Date.now()
    progress.value[id] = 0
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - started
      progress.value[id] = Math.min(100, Math.floor(elapsed / 60))
      if (elapsed < 6000) return
      window.clearInterval(timer)
      timers.delete(timer)
      history.value[id].unshift({
        time: '今天 ' + snapshotTime, trigger: '手动', sizeGB: task.estimateGB,
        duration: '6 秒', result: '成功', detail: verify ? '校验通过' : '未启用校验',
      })
      delete progress.value[id]
      notify(task.name + '模拟完成，可在备份记录中查看')
    }, 200)
    timers.add(timer)
  }

  onUnmounted(() => {
    timers.forEach(timer => window.clearInterval(timer))
    window.clearTimeout(messageTimer)
  })
  return { settings, history, tasks, save, start, message }
}
