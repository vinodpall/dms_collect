<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import dayjs from 'dayjs'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import DiskArt from '@/components/storage/DiskArt.vue'
import MetricTrend from '@/components/storage/MetricTrend.vue'
import StorageDialog from '@/components/storage/StorageDialog.vue'
import {
  storageApi,
  type BackupTaskOut,
  type DiskOut,
  type ServerOut,
  type StorageSettingsIn,
  type StorageSettingsOut,
} from '@/api'
import { useSession } from '@/stores/session'
import { NO_PERM } from '@/constants'
import { toast } from '@/composables/toast'

const session = useSession()
const mayOperate = computed(() => session.can('storage'))
const disTip = computed(() => (mayOperate.value ? undefined : NO_PERM))

const loading = ref(true)
const servers = ref<ServerOut[]>([])
const backupTasks = ref<BackupTaskOut[]>([])
const settings = ref<StorageSettingsOut | null>(null)
const selectedKey = ref<string>('')

const showFolders = ref(false)
const showBackups = ref(false)
const modal = ref<'settings' | 'alerts' | 'history' | 'confirm' | null>(null)
const activeTaskKey = ref<string>('database')
const savingSettings = ref(false)
const runningBackup = ref(false)

const server = computed<ServerOut | undefined>(() => {
  if (!servers.value.length) return undefined
  return servers.value.find((s) => s.key === selectedKey.value) ?? servers.value[0]
})

const serverTasks = computed<BackupTaskOut[]>(() => {
  if (!server.value) return []
  return backupTasks.value.filter((t) => t.source === server.value!.key || t.target === server.value!.key)
})

const activeTask = computed<BackupTaskOut | null>(() => {
  return backupTasks.value.find((t) => t.key === activeTaskKey.value) ?? backupTasks.value[0] ?? null
})

function fmtBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
  const abs = Math.abs(bytes)
  const sign = bytes < 0 ? '-' : ''
  if (abs < 1024) return `${sign}${abs} B`
  if (abs < 1024 * 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`
  if (abs < 1024 * 1024 * 1024) return `${sign}${(abs / 1024 / 1024).toFixed(1)} MB`
  if (abs < 1024 * 1024 * 1024 * 1024) return `${sign}${(abs / 1024 / 1024 / 1024).toFixed(1)} GB`
  return `${sign}${(abs / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`
}

function fmtMBps(bps?: number | null): string {
  if (bps === null || bps === undefined || Number.isNaN(bps)) return '—'
  const mb = bps / (1024 * 1024)
  return mb >= 100 ? String(Math.round(mb)) : String(+mb.toFixed(1))
}

function fmtUptime(sec?: number | null): string {
  if (sec === null || sec === undefined || sec < 0) return ''
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`
  return `${Math.max(1, mins)} 分钟`
}

function fmtSampleTime(iso?: string | null): string {
  if (!iso) return ''
  const d = dayjs(iso)
  if (!d.isValid()) return iso.replace('T', ' ').slice(0, 16)
  return d.isSame(dayjs(), 'day') ? d.format('HH:mm:ss') : d.format('MM-DD HH:mm')
}

function fmtRelativeTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = dayjs(iso)
  if (!d.isValid()) return iso.replace('T', ' ').slice(0, 16)
  const now = dayjs()
  if (d.isSame(now, 'day')) return '今天 ' + d.format('HH:mm')
  if (d.isSame(now.subtract(1, 'day'), 'day')) return '昨天 ' + d.format('HH:mm')
  if (d.isSame(now.add(1, 'day'), 'day')) return '明天 ' + d.format('HH:mm')
  return d.format('MM-DD HH:mm')
}

function diskKind(disk: DiskOut): 'HDD' | 'SSD' {
  return disk.kind === 'SSD' ? 'SSD' : 'HDD'
}

function serverBadgeKind(s: ServerOut): 'good' | 'crit' | '' {
  if (s.state === 'online') return 'good'
  if (s.state === 'offline') return 'crit'
  return ''
}

function taskBadgeKind(t: BackupTaskOut): 'good' | 'info' | 'crit' | '' {
  if (t.state === 'ok') return 'good'
  if (t.state === 'running' || t.state === 'queued') return 'info'
  if (t.state === 'failed') return 'crit'
  return ''
}

function taskStatusText(t: BackupTaskOut): string {
  if ((t.state === 'running' || t.state === 'queued') && t.progress != null) {
    return `${t.state_label} ${t.progress}%`
  }
  return t.state_label
}

function scopeLabel(scope?: string): string {
  if (scope === 'approved') return '仅审核通过的数据'
  if (scope === 'completed') return '已完成采集的数据'
  return scope || '—'
}

function growthText(disk: DiskOut): string {
  const g = disk.daily_growth_bytes
  if (g === null || g === undefined) return '近 7 天采样不足'
  if (g > 0) return `近 7 天日均净增 ${fmtBytes(g)}`
  if (g < 0) return `近 7 天日均净减 ${fmtBytes(Math.abs(g))}`
  return '近 7 天容量基本持平'
}

function folderShare(sizeBytes: number | null | undefined, disk: DiskOut): number {
  if (!sizeBytes || !disk.used_bytes || disk.used_bytes <= 0) return 0
  return Math.min(100, Math.max(0, +((sizeBytes / disk.used_bytes) * 100).toFixed(1)))
}

const metrics = computed(() => {
  const m = server.value?.metrics
  const s = m?.series
  const memTotal = m?.mem_total_bytes ?? null
  const memUsed = m?.mem_used_bytes ?? null
  const memPct = memTotal && memUsed != null ? Math.round((memUsed / memTotal) * 100) : null
  const memSeries = (s?.mem_used_bytes ?? []).map((v) =>
    v == null || !memTotal ? null : Math.round((v / memTotal) * 100),
  )

  const diskRead = m?.disk_read_bps ?? null
  const diskWrite = m?.disk_write_bps ?? null
  const diskTotalBps = diskRead != null || diskWrite != null ? (diskRead ?? 0) + (diskWrite ?? 0) : null
  const diskSeries = (s?.disk_read_bps ?? []).map((r, idx) => {
    const w = s?.disk_write_bps?.[idx] ?? null
    if (r == null && w == null) return null
    return +(((r ?? 0) + (w ?? 0)) / (1024 * 1024)).toFixed(1)
  })

  const netRx = m?.net_rx_bps ?? null
  const netTx = m?.net_tx_bps ?? null
  const netTotalBps = netRx != null || netTx != null ? (netRx ?? 0) + (netTx ?? 0) : null
  const netSeries = (s?.net_rx_bps ?? []).map((rx, idx) => {
    const tx = s?.net_tx_bps?.[idx] ?? null
    if (rx == null && tx == null) return null
    return +(((rx ?? 0) + (tx ?? 0)) / (1024 * 1024)).toFixed(1)
  })

  return [
    {
      label: 'CPU 使用率',
      unit: '%',
      current: m?.cpu_percent != null ? String(+m.cpu_percent.toFixed(1)) : '—',
      values: s?.cpu_percent ?? [],
      detail: m?.cpu_temperature != null ? `温度 ${m.cpu_temperature} °C` : '温度 —',
    },
    {
      label: '内存使用率',
      unit: '%',
      current: memPct != null ? String(memPct) : '—',
      values: memSeries,
      detail: memTotal != null ? `${fmtBytes(memUsed)} / ${fmtBytes(memTotal)}` : '—',
    },
    {
      label: '磁盘读写',
      unit: 'MB/s',
      current: diskTotalBps != null ? fmtMBps(diskTotalBps) : '—',
      values: diskSeries,
      detail: `读 ${fmtMBps(diskRead)} · 写 ${fmtMBps(diskWrite)}`,
    },
    {
      label: '网络吞吐',
      unit: 'MB/s',
      current: netTotalBps != null ? fmtMBps(netTotalBps) : '—',
      values: netSeries,
      detail: `接收 ${fmtMBps(netRx)} · 发送 ${fmtMBps(netTx)}`,
    },
  ]
})

let serverPollTimer: number | null = null
let backupPollTimer: number | null = null

function syncBackupPolling() {
  const hasRunning = backupTasks.value.some((t) => t.state === 'running' || t.state === 'queued')
  if (hasRunning && !backupPollTimer) {
    backupPollTimer = window.setInterval(async () => {
      const prevRunning = backupTasks.value.some((t) => t.state === 'running' || t.state === 'queued')
      await fetchBackups(true)
      const nowRunning = backupTasks.value.some((t) => t.state === 'running' || t.state === 'queued')
      if (prevRunning && !nowRunning) {
        fetchServers(true)
      }
    }, 3000)
  } else if (!hasRunning && backupPollTimer) {
    window.clearInterval(backupPollTimer)
    backupPollTimer = null
  }
}

async function fetchServers(silent = false) {
  try {
    const res = await storageApi.getServers()
    servers.value = res?.servers || []
    if (servers.value.length && !servers.value.some((s) => s.key === selectedKey.value)) {
      selectedKey.value = servers.value[0].key
    }
  } catch (err: any) {
    if (!silent) toast(err?.message || '获取服务器状态失败', { type: 'warn' })
  }
}

async function fetchBackups(silent = false) {
  try {
    const res = await storageApi.getBackups()
    backupTasks.value = res?.tasks || []
    syncBackupPolling()
  } catch (err: any) {
    if (!silent) toast(err?.message || '获取备份任务失败', { type: 'warn' })
  }
}

async function fetchSettings(silent = false) {
  try {
    settings.value = await storageApi.getSettings()
  } catch (err: any) {
    if (!silent) toast(err?.message || '获取存储设置失败', { type: 'warn' })
  }
}

async function loadAll() {
  loading.value = true
  try {
    await Promise.all([fetchServers(), fetchBackups(), fetchSettings()])
  } finally {
    loading.value = false
  }
}

async function handleSaveSettings(payload: StorageSettingsIn) {
  savingSettings.value = true
  try {
    settings.value = await storageApi.saveSettings(payload)
    modal.value = null
    toast('设置已保存')
    await Promise.all([fetchServers(true), fetchBackups(true)])
  } catch (err: any) {
    toast(err?.message || '保存设置失败', { type: 'crit' })
  } finally {
    savingSettings.value = false
  }
}

async function handleStartBackup(taskKey: string) {
  runningBackup.value = true
  try {
    await storageApi.runBackup(taskKey)
    modal.value = null
    toast('已提交手动备份任务')
    await fetchBackups(true)
  } catch (err: any) {
    toast(err?.message || '触发备份失败', { type: 'crit' })
  } finally {
    runningBackup.value = false
  }
}

function openSettingsModal(mode: 'settings' | 'alerts') {
  if (!settings.value) {
    fetchSettings().then(() => {
      if (settings.value) modal.value = mode
    })
    return
  }
  modal.value = mode
}

onMounted(() => {
  loadAll()
  serverPollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      fetchServers(true)
    }
  }, 30000)
})

onBeforeUnmount(() => {
  if (serverPollTimer) window.clearInterval(serverPollTimer)
  if (backupPollTimer) window.clearInterval(backupPollTimer)
})
</script>

<template>
  <div class="storage num">
    <PageHead title="存储管理">
      <span v-if="server?.sampled_at" class="sample">
        <AppIcon name="clock" size="sm" /> 采样时间 {{ fmtSampleTime(server.sampled_at) }}
      </span>
      <button
        type="button"
        class="btn sm"
        :disabled="!mayOperate"
        :title="disTip"
        @click="openSettingsModal('alerts')"
      >
        <AppIcon name="bell" size="sm" />告警设置
      </button>
    </PageHead>

    <a-spin :spinning="loading && !servers.length">
      <template v-if="server">
        <div class="server-strip">
          <div class="seg" role="group" aria-label="切换服务器">
            <button
              v-for="item in servers"
              :key="item.key"
              type="button"
              :class="{ 'is-off': !item.online }"
              :aria-pressed="server.key === item.key"
              @click="selectedKey = item.key"
            >
              <span class="srv-dot" :class="item.state" :title="item.state_label" />
              <span>{{ item.name }}</span>
              <span v-if="!item.online" class="srv-state" :class="item.state === 'offline' ? 'critical' : 'muted'">
                {{ item.state_label }}
              </span>
              <span
                v-else-if="item.warnings?.length"
                :class="item.level === 'crit' ? 'critical' : 'notice'"
                :title="item.warnings.join('、')"
              >
                <AppIcon name="alert" size="sm" /><span class="sr">{{ item.warnings.join('、') }}</span>
              </span>
            </button>
          </div>
          <div class="identity" aria-live="polite">
            <span class="sr">{{ server.name }}</span>
            <b>{{ server.role }}</b>
            <StatusBadge :kind="serverBadgeKind(server)" :text="server.state_label" />
            <span v-if="server.state === 'online' && server.uptime_seconds != null">已运行 {{ fmtUptime(server.uptime_seconds) }}</span>
            <span v-else-if="server.state === 'offline'">显示上次采样数据</span>
            <span v-else-if="server.state === 'pending'">尚未接入监控上报</span>
            <span
              v-if="server.warnings?.length && server.online"
              :class="server.level === 'crit' ? 'critical' : 'notice'"
            >
              {{ server.warnings.join('、') }}
            </span>
          </div>
        </div>

        <div class="overview" style="margin-top:16px">
          <section class="card drives">
            <header>
              <h2><AppIcon name="layers" />磁盘空间</h2>
              <button
                v-if="server.disks?.length"
                class="toggle"
                type="button"
                @click="showFolders = true"
              >
                空间明细<AppIcon name="right" size="sm" />
              </button>
            </header>
            <div v-if="server.disks?.length" id="volumes">
              <article v-for="disk in server.disks" :key="disk.key" :class="diskKind(disk)">
                <div class="drive-content">
                  <DiskArt :kind="diskKind(disk)" />
                  <div class="readings">
                    <div class="disk-name">
                      <h3>{{ disk.label }}</h3>
                      <span class="type">{{ disk.kind }}</span>
                      <span v-if="disk.temperature != null" class="temp">{{ disk.temperature }} °C</span>
                      <span
                        :class="disk.smart === 'ok' ? 'healthy' : disk.smart === 'bad' ? 'notice' : ''"
                        :title="disk.smart_detail || undefined"
                        :style="disk.temperature == null ? 'margin-left:auto' : undefined"
                      >
                        SMART {{ disk.smart_label }}
                      </span>
                    </div>

                    <template v-if="disk.mounted">
                      <div class="capacity">
                        <strong>{{ fmtBytes(disk.free_bytes) }}</strong> 可用
                        <span>共 {{ fmtBytes(disk.total_bytes) }}</span>
                      </div>
                      <div
                        class="meter"
                        role="meter"
                        :aria-label="disk.kind + ' 使用率'"
                        aria-valuemin="0"
                        aria-valuemax="100"
                        :aria-valuenow="disk.used_percent ?? 0"
                      >
                        <div
                          :class="{ high: disk.level === 'warn', critical: disk.level === 'crit' }"
                          :style="{ width: Math.min(100, Math.max(0, disk.used_percent ?? 0)) + '%' }"
                        />
                      </div>
                      <div class="disk-summary">
                        <span>已用 {{ fmtBytes(disk.used_bytes) }} · {{ disk.used_percent != null ? disk.used_percent.toFixed(1) + '%' : '—' }}</span>
                        <span
                          v-if="disk.days_left !== null && disk.days_left !== undefined"
                          :class="{ notice: disk.level === 'warn', critical: disk.level === 'crit' }"
                        >
                          预计{{ disk.days_left === 0 ? '不足 1 天' : '可用 ' + disk.days_left + ' 天' }}
                        </span>
                      </div>
                    </template>
                    <template v-else>
                      <div class="capacity">
                        <strong style="font-size:18px;color:var(--muted)">未挂载</strong>
                        <span class="mono">{{ disk.mount }}</span>
                      </div>
                    </template>
                  </div>
                </div>
              </article>
            </div>
            <div v-else class="empty-wrap">
              <EmptyState icon="drive" :title="server.state === 'pending' ? '服务器尚未上线' : '暂无磁盘数据'" />
            </div>
          </section>

          <section class="card performance">
            <header>
              <h2><AppIcon name="activity" />性能监测</h2>
              <span>近 30 分钟</span>
            </header>
            <div v-for="metric in metrics" :key="metric.label" class="metric">
              <div>
                <h3>{{ metric.label }}</h3>
                <div class="reading">
                  <strong>{{ metric.current }}<small v-if="metric.current !== '—'">{{ metric.unit }}</small></strong>
                  <span>{{ metric.detail }}</span>
                </div>
              </div>
              <MetricTrend :values="metric.values" :label="metric.label" :unit="metric.unit" />
            </div>
          </section>
        </div>

        <section class="card backups" style="margin-top:16px">
          <header>
            <h2><AppIcon name="shield" />数据备份</h2>
            <div class="tools">
              <button
                class="toggle"
                type="button"
                :aria-expanded="showBackups"
                aria-controls="backup-list"
                @click="showBackups = !showBackups"
              >
                {{ showBackups ? '收起详情' : '备份详情' }}<AppIcon name="down" size="sm" />
              </button>
              <button
                class="btn sm"
                type="button"
                :disabled="!mayOperate"
                :title="disTip"
                @click="openSettingsModal('settings')"
              >
                <AppIcon name="settings" size="sm" />备份设置
              </button>
            </div>
          </header>
          <div id="backup-list">
            <div class="backup-grid columns">
              <span>备份任务</span><span>传输方向</span><span>上次成功</span>
              <span>上次大小</span><span>下次计划</span><span>当前状态</span><span>操作</span>
            </div>
            <article v-for="task in serverTasks" :key="task.key">
              <div class="backup-grid">
                <h3><AppIcon :name="task.key === 'database' ? 'db' : 'layers'" />{{ task.name }}</h3>
                <span>{{ task.source === server.key ? '发送至 ' + task.target_name : '接收自 ' + task.source_name }}</span>
                <span><small>上次成功</small>{{ fmtRelativeTime(task.last_success?.finished_at || task.last_success?.created_at) }}</span>
                <span><small>上次大小</small>{{ task.last_success ? fmtBytes(task.last_success.size_bytes) : '—' }}</span>
                <span><small>下次计划</small>{{ task.next_run_at ? fmtRelativeTime(task.next_run_at) : (task.enabled ? '待调度' : '已关闭') }}</span>
                <StatusBadge :kind="taskBadgeKind(task)" :text="taskStatusText(task)" />
                <div class="tools">
                  <button
                    type="button"
                    class="toggle"
                    :disabled="!mayOperate || task.state === 'running' || task.state === 'queued'"
                    :title="!mayOperate ? NO_PERM : (task.blocked_reason || undefined)"
                    @click="activeTaskKey = task.key; modal = 'confirm'"
                  >
                    {{ task.state === 'running' || task.state === 'queued' ? '执行中' : '立即备份' }}
                  </button>
                  <button
                    type="button"
                    class="toggle"
                    @click="activeTaskKey = task.key; modal = 'history'"
                  >
                    备份记录
                  </button>
                </div>
              </div>
              <div v-if="showBackups" class="task-detail">
                <span>{{ task.enabled ? task.period_label : '手动' }}{{ task.mode_label }}</span>
                <span v-if="task.key === 'database' && settings">
                  保留 {{ settings.database.retention }} 天 · {{ settings.database.compress ? '自动压缩' : '不压缩' }}
                </span>
                <span v-else-if="task.key === 'episodes' && settings">
                  {{ scopeLabel(settings.episodes.scope) }} · {{ settings.episodes.limit ? settings.episodes.limit + ' MB/s' : '不限速' }}
                  · 失败重试 {{ settings.episodes.retries }} 次
                </span>
                <span>上次结果：{{ task.last_record?.detail || task.last_record?.state_label || '无记录' }}</span>
                <span>目标目录 <code>{{ task.target_path }}</code></span>
              </div>
            </article>
            <div v-if="!serverTasks.length" style="padding:20px">
              <EmptyState icon="shield" title="暂无备份任务" />
            </div>
          </div>
        </section>
      </template>

      <div v-else-if="!loading" class="card" style="padding:48px 16px">
        <EmptyState icon="drive" title="暂无存储服务器数据" />
      </div>
    </a-spin>

    <StorageDialog
      v-if="modal && settings"
      :mode="modal"
      :task="activeTask"
      :tasks="backupTasks"
      :settings="settings"
      :saving="savingSettings || runningBackup"
      @close="modal = null"
      @save="handleSaveSettings"
      @start="handleStartBackup"
    />

    <a-drawer
      :open="showFolders"
      placement="right"
      :width="'min(580px, 94vw)'"
      :destroy-on-close="true"
      @close="showFolders = false"
    >
      <template #title>
        <div class="row" style="gap:8px;align-items:center">
          <span>空间明细</span>
          <span v-if="server" class="tag mono" style="font-size:11.5px;font-weight:500">{{ server.name }}</span>
          <span v-if="server" class="muted" style="font-size:12px;font-weight:400">{{ server.role }}</span>
        </div>
      </template>

      <div v-if="server?.disks?.length" class="fd-list">
        <section v-for="disk in server.disks" :key="disk.key" class="fd-card" :class="diskKind(disk)">
          <div class="fd-top">
            <div class="fd-title">
              <b>{{ disk.label }}</b>
              <span class="fd-kind">{{ disk.kind }}</span>
              <span class="mono muted fd-mount">{{ disk.mount }}</span>
            </div>
            <span v-if="disk.mounted" class="mono fd-pct" :class="{ notice: disk.level === 'warn', critical: disk.level === 'crit' }">
              {{ disk.used_percent != null ? disk.used_percent.toFixed(1) + '%' : '—' }}
            </span>
            <span v-else class="muted" style="font-size:12.5px">未挂载</span>
          </div>

          <template v-if="disk.mounted">
            <div class="meter fd-meter">
              <div
                :class="{ high: disk.level === 'warn', critical: disk.level === 'crit' }"
                :style="{ width: Math.min(100, Math.max(0, disk.used_percent ?? 0)) + '%' }"
              />
            </div>

            <div class="fd-kpis">
              <span>已用 <b class="mono">{{ fmtBytes(disk.used_bytes) }}</b></span>
              <span>可用 <b class="mono">{{ fmtBytes(disk.free_bytes) }}</b></span>
              <span>共 <b class="mono">{{ fmtBytes(disk.total_bytes) }}</b></span>
              <span class="fd-growth muted">{{ growthText(disk) }}</span>
            </div>

            <div v-if="disk.folders?.length" class="fd-section">
              <div class="fd-sec-head muted">
                <span>目录分布（{{ disk.folders.length }}）</span>
                <span v-if="disk.folders_at">统计于 {{ fmtRelativeTime(disk.folders_at) }}</span>
              </div>
              <div class="fd-rows">
                <div v-for="folder in disk.folders" :key="folder.key || folder.label" class="fd-row">
                  <div class="fd-row-top">
                    <div class="fd-row-left">
                      <span class="fd-row-name">{{ folder.label }}</span>
                      <code v-if="folder.path" class="fd-row-path" :title="folder.path">{{ folder.path }}</code>
                    </div>
                    <div class="fd-row-right mono">
                      <b>{{ fmtBytes(folder.size_bytes) }}</b>
                      <span v-if="folderShare(folder.size_bytes, disk) >= 0.1" class="muted">
                        {{ folderShare(folder.size_bytes, disk) }}%
                      </span>
                    </div>
                  </div>
                  <div class="fd-row-bar">
                    <i :style="{ width: Math.max(folder.size_bytes ? 1 : 0, folderShare(folder.size_bytes, disk)) + '%' }" />
                  </div>
                </div>
              </div>
            </div>
            <div v-else class="fd-empty-note muted">暂无目录占用明细</div>
          </template>
        </section>
      </div>
      <EmptyState v-else icon="drive" title="暂无磁盘数据" />
    </a-drawer>
  </div>
</template>

<style scoped>
.storage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  container-type: inline-size;
  --blue: color-mix(in srgb, var(--chart-2) 70%, var(--title));
}
.storage :deep(.page-head) { align-items: center; }
.sample, .identity, .server-strip, header, h2, h3, .toggle, .disk-name, .capacity, .disk-summary, .reading {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sample, .identity, header, .disk-name, .capacity, .disk-summary, .reading, .task-detail, .folders {
  color: var(--muted);
  font-size: 13px;
}
.sample { margin-right: 6px; }
.server-strip { flex-wrap: wrap; gap: 12px 20px; }
.seg > button { height: 34px; gap: 8px; padding: 0 16px; font-size: 14px; }
.seg > button.is-off:not([aria-pressed="true"]) { opacity: 0.78; }
.srv-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--muted); }
.srv-dot.online { background: var(--good-solid); box-shadow: 0 0 0 2px color-mix(in srgb, var(--good-solid) 24%, transparent); }
.srv-dot.offline { background: var(--crit); box-shadow: 0 0 0 2px color-mix(in srgb, var(--crit) 24%, transparent); }
.srv-state { font-size: 11.5px; font-weight: 500; }
.identity { flex-wrap: wrap; gap: 10px; }
.identity b { font-weight: 500; color: var(--text); font-size: 14px; }
.identity .badge { margin-right: 4px; }
.overview {
  display: grid;
  gap: 16px;
  grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr);
  align-items: stretch;
}
header {
  min-height: 54px;
  padding: 0 20px;
  justify-content: space-between;
  border-bottom: 1px solid var(--row-line);
}
h2, h3 { font-size: 15px; font-weight: 600; color: var(--title); }
h2 .ic { color: var(--accent-text); }
.toggle {
  border: none;
  background: none;
  color: var(--accent-text);
  padding: 8px 0;
  gap: 4px;
  cursor: pointer;
}
.toggle:hover { color: var(--accent-hover); }
.toggle[aria-expanded="true"] .ic { transform: rotate(180deg); }
.drives { display: flex; flex-direction: column; }
.empty-wrap { flex: 1; display: grid; place-items: center; padding: 36px 16px; }
#volumes { margin: 0 20px; display: flex; flex-direction: column; flex: 1; }
#volumes article { display: flex; flex-direction: column; justify-content: center; flex: 1; padding: 20px 0; }
article + article, .metric + .metric { border-top: 1px solid var(--row-line); }
.HDD { --disk: var(--cyan); }
.SSD { --disk: var(--blue); }
.drive-content {
  display: grid;
  grid-template-columns: min(24%, 142px) 1fr;
  align-items: center;
  gap: 5%;
}
.disk-art { color: var(--disk); }
.disk-name, .capacity, .disk-summary { flex-wrap: wrap; gap: 5px 8px; }
.type { color: var(--disk); font: 12px var(--font-mono); }
.temp { margin-left: auto; }
.healthy { color: var(--good); }
.notice { color: var(--warn); }
.critical { color: var(--crit); }
.tools { display: flex; align-items: center; gap: 14px; font-size: 13px; }
.toggle:disabled { color: var(--muted); cursor: default; }
.capacity { margin: 15px 0 9px; align-items: baseline; }
.capacity span { margin-left: auto; }
strong { font-size: 27px; font-weight: 600; line-height: 1.2; color: var(--title); }
.meter { height: 9px; border-radius: 3px; overflow: hidden; background: var(--surface-3); }
.meter div { height: 100%; background: var(--disk); border-radius: inherit; }
.meter .high { background: var(--warn); }
.meter .critical { background: var(--crit); }
.disk-summary { margin-top: 9px; justify-content: space-between; }
.fd-list { display: flex; flex-direction: column; gap: 16px; }
.fd-card {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-2);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fd-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.fd-title { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.fd-title b { font-size: 14.5px; color: var(--title); font-weight: 600; }
.fd-kind {
  font: 600 11px var(--font-mono);
  color: var(--disk);
  background: color-mix(in srgb, var(--disk) 12%, transparent);
  padding: 1px 6px;
  border-radius: 4px;
}
.fd-mount { font-size: 11.5px; }
.fd-pct { font-size: 16px; font-weight: 600; color: var(--title); }
.fd-meter { height: 6px; border-radius: 999px; }
.fd-kpis {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--muted);
}
.fd-kpis b { font-weight: 500; color: var(--text); }
.fd-growth { margin-left: auto; }
.fd-section {
  margin-top: 2px;
  padding-top: 10px;
  border-top: 1px solid var(--row-line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fd-sec-head { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; }
.fd-rows { display: flex; flex-direction: column; gap: 4px; }
.fd-row {
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fd-row-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.fd-row-left { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex: 1; }
.fd-row-name { font-size: 12.5px; font-weight: 500; color: var(--text); white-space: nowrap; flex: none; }
.fd-row-path {
  font-size: 11.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.fd-row-right {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12.5px;
  white-space: nowrap;
  flex: none;
}
.fd-row-right b { font-weight: 600; color: var(--text); }
.fd-row-right span { font-size: 11px; }
.fd-row-bar {
  height: 3px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
}
.fd-row-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--disk);
  opacity: 0.85;
}
.fd-empty-note { font-size: 12px; padding-top: 4px; }
code { font: 12px/1.6 var(--font-mono); overflow-wrap: anywhere; }
.performance { display: flex; flex-direction: column; }
.metric {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(185px, 1fr) 1fr;
  gap: 14px;
  min-height: 82px;
  margin: 0 20px;
  padding: 14px 0;
}
.metric h3 { font-size: 13px; font-weight: 500; color: var(--muted); }
.reading { margin-top: 4px; align-items: baseline; flex-wrap: wrap; gap: 3px 12px; }
.reading strong { font-size: 23px; }
.reading small { font-size: 13px; font-weight: 500; margin-left: 4px; }
.reading span { font-size: 12px; }
.metric svg { width: 100%; height: 48px; color: var(--cyan); }
.metric:nth-child(3) svg { color: var(--blue); }
.metric:nth-child(4) svg { color: var(--good); }
.metric:nth-child(5) svg { color: color-mix(in srgb, #9569ee 70%, var(--title)); }
.backup-grid {
  display: grid;
  grid-template-columns: 1.18fr 1.35fr 1fr .9fr 1fr minmax(104px, .95fr) minmax(122px, 1fr);
  gap: 12px;
  align-items: center;
  padding: 10px 20px;
  font-size: 14px;
}
.backup-grid h3 { font-size: 14px; font-weight: 500; }
.backup-grid .ic { color: var(--accent-text); }
.backup-grid .badge { justify-self: start; }
.backup-grid small { display: none; }
.columns { background: var(--th-bg); color: var(--muted); font-size: 13px; padding-block: 10px; }
.task-detail { display: flex; gap: 6px 24px; flex-wrap: wrap; padding: 0 20px 16px; }
@container (max-width: 920px) {
  .overview { grid-template-columns: 1fr; }
  .performance { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .performance header { grid-column: 1 / -1; }
  .metric:nth-child(3) { border: 0; }
  .metric { gap: 8px; grid-template-columns: 1.3fr 1fr; }
  .reading { display: grid; }
  .backup-grid { font-size: 13px; }
}
@container (max-width: 880px) {
  .columns { display: none; }
  .backup-grid .tools { grid-column: 1 / -1; }
  .backups article + article { border-color: var(--line); }
  article .backup-grid { grid-template-columns: 1.2fr 1fr auto; gap: 14px 6px; }
  .backup-grid small { display: block; color: var(--muted); font-size: 12px; margin-bottom: 2px; }
  .backup-grid .badge { grid-area: 1 / 3; justify-self: end; }
}
@container (max-width: 570px) {
  .storage :deep(.page-head) { gap: 8px; }
  .storage :deep(.page-head h1) { font-size: 18px; }
  .seg { width: 100%; }
  .seg > button > .ic { display: none; }
  .seg > button { flex: 1; padding: 0 4px; gap: 5px; }
  .identity, .sample, .disk-name, .disk-summary { font-size: 12px; }
  .sample { margin-right: 0; gap: 4px; }
  .drive-content { grid-template-columns: 1fr; position: relative; }
  .disk-art { position: absolute; top: -2px; width: 56px; }
  .disk-name { padding-left: 66px; display: grid; grid-template-columns: auto 1fr; }
  .temp { margin-left: 0; }
  .performance { display: flex; }
  .metric { grid-template-columns: 120px 1fr; }
  .metric:nth-child(3) { border-top: 1px solid var(--row-line); }
  header, article .backup-grid, .task-detail { padding-inline: 14px; }
  article .backup-grid { grid-template-columns: 1fr 1fr; }
  .backup-grid .badge { grid-area: 1 / 2; }
  .backup-grid span:nth-child(2) { grid-column: 1/-1; color: var(--muted); }
  .metric, #volumes { margin-inline: 14px; }
  .folder { grid-template-columns: 1fr auto; gap: 2px; }
  .folder code { grid-row: 2; grid-column: span 2; }
}
@container (max-width: 420px) {
  .backups header { flex-wrap: wrap; padding-block: 10px; }
  .tools { gap: 10px; }
}
</style>
