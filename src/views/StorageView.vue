<script setup lang="ts">
import { computed, ref } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import DiskArt from '@/components/storage/DiskArt.vue'
import MetricTrend from '@/components/storage/MetricTrend.vue'
import StorageDialog from '@/components/storage/StorageDialog.vue'
import { useStorageDemo } from '@/components/storage/useStorageDemo'
import { servers, snapshotTime, type StorageDisk, type TaskId } from '@/data/storageExample'

const selected = ref(0)
const showFolders = ref(false)
const showBackups = ref(false)
const { settings, tasks, history, save, start, message } = useStorageDemo()
const modal = ref<'settings' | 'alerts' | 'history' | 'confirm' | null>(null)
const activeId = ref<TaskId>('database')
const activeTask = computed(() => tasks.value.find(t => t.id === activeId.value)!)
const target = computed(() => nodes.value.find(n => n.name === activeTask.value.target))
const source = computed(() => nodes.value.find(n => n.name === activeTask.value.source))

function diskSummary(disk: StorageDisk) {
  const used = disk.folders.reduce((sum, folder) => sum + folder.sizeGB, 0)
  const free = disk.totalGB - used
  const days = disk.dailyGrowthGB > 0 ? Math.floor(free / disk.dailyGrowthGB) : null
  const percent = +(used / disk.totalGB * 100).toFixed(1)
  const alerts = settings.value.alerts
  const critical = percent >= alerts.critical
  const low = percent >= alerts.warning || (days !== null && days <= alerts.days)
  const label = disk.kind === 'HDD' ? '机械硬盘' : '固态硬盘'
  return { ...disk, label, low, critical, used, free, days, percent }
}

const nodes = computed(() => servers.map(node => {
  const disks = node.disks.map(diskSummary)
  const related = tasks.value.filter(task => task.source === node.name || task.target === node.name)
  const warnings: string[] = []
  if (!node.online && settings.value.alerts.offline) warnings.push('服务器离线')
  for (const disk of disks) {
    if (disk.smart === '异常') warnings.push(disk.label + '健康异常')
    if (disk.critical) warnings.push(disk.label + '空间严重不足')
    else if (disk.low) warnings.push(disk.label + '空间偏低')
  }
  for (const task of related) {
    if (settings.value.alerts.failed && task.status === '失败') warnings.push(task.name + task.status)
  }
  return { ...node, disks, tasks: related, critical: disks.some(disk => disk.critical), warning: warnings.join('、') }
}))
const server = computed(() => nodes.value[selected.value])

function capacity(gb: number) {
  return gb >= 1000 ? Number((gb / 1000).toFixed(2)) + ' TB' : gb + ' GB'
}

function latest(values: number[]) {
  return values[values.length - 1]
}

const metrics = computed(() => {
  const m = server.value.metrics
  const memory = m.memoryGB.map(gb => Math.round(gb / m.totalMemoryGB * 100))
  return [
    { label: 'CPU 使用率', unit: '%', values: m.cpu, detail: '温度 ' + m.cpuTemperature + ' °C' },
    { label: '内存使用率', unit: '%', values: memory, detail: latest(m.memoryGB) + ' / ' + m.totalMemoryGB + ' GB' },
    { label: '磁盘读写', unit: 'MB/s', values: m.diskMBps, detail: '读 ' + m.readMBps + ' · 写 ' + (latest(m.diskMBps) - m.readMBps) },
    { label: '网络吞吐', unit: 'MB/s', values: m.networkMBps, detail: '接收 ' + m.inboundMBps + ' · 发送 ' + (latest(m.networkMBps) - m.inboundMBps) },
  ]
})
</script>

<template>
  <div class="storage num">
    <PageHead title="存储管理">
      <span class="sample"><AppIcon name="clock" size="sm" /> 采样时间 {{ snapshotTime }}</span>
      <StatusBadge text="示例数据" plain />
      <button type="button" class="btn sm" @click="modal = 'alerts'"><AppIcon name="bell" size="sm" />告警设置</button>
    </PageHead>

    <div class="server-strip">
      <div class="seg" role="group" aria-label="切换服务器">
        <button v-for="(item, i) in nodes" :key="item.name" type="button"
                :aria-pressed="selected === i" @click="selected = i">
          <AppIcon name="drive" />{{ item.name }}
          <span v-if="item.warning" :class="item.critical ? 'critical' : 'notice'" :title="item.warning">
            <AppIcon name="alert" size="sm" /><span class="sr">{{ item.warning }}</span>
          </span>
        </button>
      </div>
      <div class="identity" aria-live="polite">
        <span class="sr">{{ server.name }}</span>
        <b>{{ server.role }}</b>
        <StatusBadge :kind="server.online ? 'good' : 'crit'" :text="server.online ? '在线' : '离线'" />
        <span v-if="server.online">已运行 {{ server.uptime }}</span>
        <span v-else>显示上次采样数据</span>
        <span v-if="server.warning && server.online" :class="server.critical ? 'critical' : 'notice'">{{ server.warning }}</span>
      </div>
    </div>

    <div class="overview">
      <section class="card drives">
        <header>
          <h2><AppIcon name="layers" />磁盘空间</h2>
          <button class="toggle" type="button" :aria-expanded="showFolders" aria-controls="volumes"
                  @click="showFolders = !showFolders">
            {{ showFolders ? '收起明细' : '空间明细' }}<AppIcon name="down" size="sm" />
          </button>
        </header>
        <div id="volumes">
          <article v-for="disk in server.disks" :key="disk.kind" :class="disk.kind">
            <div class="drive-content">
              <DiskArt :kind="disk.kind" />
              <div class="readings">
                <div class="disk-name">
                  <h3>{{ disk.label }}</h3>
                  <span class="type">{{ disk.kind }}</span>
                  <span class="temp">{{ disk.temperature }} °C</span>
                  <span :class="disk.smart === '正常' ? 'healthy' : 'notice'">SMART {{ disk.smart }}</span>
                </div>
                <div class="capacity">
                  <strong>{{ capacity(disk.free) }}</strong> 可用
                  <span>共 {{ capacity(disk.totalGB) }}</span>
                </div>
                <div class="meter" role="meter" :aria-label="disk.kind + ' 使用率'"
                     aria-valuemin="0" aria-valuemax="100" :aria-valuenow="disk.percent">
                  <div :class="{ high: disk.low, critical: disk.critical }" :style="{ width: disk.percent + '%' }" />
                </div>
                <div class="disk-summary">
                  <span>已用 {{ capacity(disk.used) }} · {{ disk.percent }}%</span>
                  <span v-if="disk.days !== null" :class="{ notice: disk.low, critical: disk.critical }">
                    预计{{ disk.days === 0 ? '不足 1 天' : '可用 ' + disk.days + ' 天' }}
                  </span>
                </div>
              </div>
            </div>
            <div v-if="showFolders" class="folders">
              <p>近 7 天日均净增 {{ capacity(disk.dailyGrowthGB) }}，用于估算可用天数</p>
              <div v-for="folder in disk.folders" :key="folder.path" class="folder">
                <span>{{ folder.label }}</span><code>{{ folder.path }}</code><b>{{ capacity(folder.sizeGB) }}</b>
              </div>
            </div>
          </article>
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
              <strong>{{ latest(metric.values) }}<small>{{ metric.unit }}</small></strong>
              <span>{{ metric.detail }}</span>
            </div>
          </div>
          <MetricTrend :values="metric.values" :label="metric.label" :unit="metric.unit" />
        </div>
      </section>
    </div>

    <section class="card backups">
      <header>
        <h2><AppIcon name="shield" />数据备份</h2>
        <div class="tools">
          <button class="toggle" type="button" :aria-expanded="showBackups" aria-controls="backup-list"
                  @click="showBackups = !showBackups">
            {{ showBackups ? '收起详情' : '备份详情' }}<AppIcon name="down" size="sm" />
          </button>
          <button class="btn sm" type="button" @click="modal = 'settings'"><AppIcon name="settings" size="sm" />备份设置</button>
        </div>
      </header>
      <div id="backup-list">
        <div class="backup-grid columns">
          <span>备份任务</span><span>传输方向</span><span>上次成功</span>
          <span>上次大小</span><span>下次计划</span><span>当前状态</span><span>操作</span>
        </div>
        <article v-for="task in server.tasks" :key="task.name">
          <div class="backup-grid">
            <h3><AppIcon :name="task.id === 'database' ? 'db' : 'layers'" />{{ task.name }}</h3>
            <span>{{ task.source === server.name ? '发送至 ' + task.target : '接收自 ' + task.source }}</span>
            <span><small>上次成功</small>{{ task.last?.time ?? '—' }}</span>
            <span><small>上次大小</small>{{ task.last ? capacity(task.last.sizeGB) : '—' }}</span>
            <span><small>下次计划</small>{{ task.next }}</span>
            <StatusBadge :kind="task.status === '成功' ? 'good' : task.status === '备份中' ? 'info' : 'crit'"
                         :text="task.progress == null ? task.status : task.status + ' ' + task.progress + '%'" />
            <div class="tools">
              <button type="button" class="toggle" :disabled="task.progress != null"
                      @click="activeId = task.id; modal = 'confirm'">{{ task.progress != null ? '执行中' : '立即备份' }}</button>
              <button type="button" class="toggle" @click="activeId = task.id; modal = 'history'">备份记录</button>
            </div>
          </div>
          <div v-if="showBackups" class="task-detail">
            <span>{{ task.enabled ? task.frequency : '手动' }}{{ task.mode }}</span>
            <span v-if="task.id === 'database'">
              保留 {{ settings.database.retention }} 天 · {{ settings.database.compress ? '自动压缩' : '不压缩' }}
            </span>
            <span v-else>
              {{ settings.episodes.scope }} · {{ settings.episodes.limit ? settings.episodes.limit + ' MB/s' : '不限速' }}
              · 失败重试 {{ settings.episodes.retries }} 次
            </span>
            <span>上次备份{{ task.last?.detail ?? '无记录' }}</span>
            <span>目标目录 <code>{{ task.path }}</code></span>
          </div>
        </article>
        <p v-if="!server.tasks.length">暂无备份任务</p>
      </div>
    </section>
    <div v-if="message" class="feedback" role="status">{{ message }}</div>
    <StorageDialog v-if="modal" :mode="modal" :task="activeTask" :settings="settings"
                   :records="history[activeId]" :percent="activeTask.progress"
                   :available-gb="target?.disks.find(d => d.kind === 'HDD')?.free ?? 0"
                   :connected="!!source?.online && !!target?.online"
                   @close="modal = null" @save="save" @start="start(activeTask)" />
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
.seg > button { height: 34px; gap: 9px; padding: 0 18px; font-size: 14px; }
.identity { flex-wrap: wrap; gap: 10px; }
.identity b { font-weight: 500; color: var(--text); font-size: 14px; }
.identity .badge { margin-right: 4px; }
.overview {
  display: grid;
  gap: 16px;
  grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr);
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
}
.toggle:hover { color: var(--accent-hover); }
.toggle[aria-expanded="true"] .ic { transform: rotate(180deg); }
.drives { display: flex; flex-direction: column; }
#volumes { margin: 0 20px; display: grid; flex: 1; grid-template-rows: 1fr 1fr; }
#volumes article { display: grid; align-content: center; padding: 22px 0; }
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
.feedback {
  position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 100;
  background: var(--surface-elevated); color: var(--text); border: 1px solid var(--line-strong);
  border-radius: 8px; padding: 10px 18px; box-shadow: var(--shadow-pop); width: max-content; max-width: 92%;
}
.capacity { margin: 15px 0 9px; align-items: baseline; }
.capacity span { margin-left: auto; }
strong { font-size: 27px; font-weight: 600; line-height: 1.2; color: var(--title); }
.meter { height: 9px; border-radius: 3px; overflow: hidden; background: var(--surface-3); }
.meter div { height: 100%; background: var(--disk); border-radius: inherit; }
.meter .high { background: var(--warn); }
.meter .critical { background: var(--crit); }
.disk-summary { margin-top: 9px; justify-content: space-between; }
.folders { margin-top: 16px; }
.folders p { margin-bottom: 6px; }
.folder { display: grid; grid-template-columns: 7em 1fr auto; gap: 10px; padding: 5px 0; }
.folder b { font-weight: 500; color: var(--text); }
code { font: 12px/1.6 var(--font-mono); overflow-wrap: anywhere; }
.performance { display: flex; flex-direction: column; }
.metric {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(185px, 1fr) 1fr;
  gap: 14px;
  min-height: 82px;
  margin: 0 20px;
  flex: 1;
  padding: 12px 0;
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
