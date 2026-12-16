<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { datasetsApi, type DatasetOptionOut, type ExportFormat, type ExportFormatOut, type ExportItemOut, type ExportStatusOut } from '@/api'
import { toast } from '@/composables/toast'
import { copyToClipboard } from '@/utils'
import type { BadgeKind } from '@/constants'

const DEFAULT_FORMATS: ExportFormatOut[] = [
  { value: 'lerobot', label: 'LeRobot v3.0 (ACT)', enabled: true },
  { value: 'hdf5', label: 'robomimic HDF5 (DP)', enabled: true },
  { value: 'mcap', label: 'ROS 2 MCAP', enabled: true },
]

const options = ref<DatasetOptionOut[]>([])
const optionsLoading = ref(false)
const activeId = ref<number | undefined>(undefined)
const activeFormat = ref<ExportFormat>('lerobot')

const exportStatus = ref<ExportStatusOut | null>(null)
const listLoading = ref(false)
const submitting = ref(false)
const submittingRowId = ref<number | null>(null)

const q = ref('')
const stateFilter = ref<'all' | 'none' | 'active' | 'ok' | 'unlabeled' | 'failed'>('all')
const page = ref(1)
const selectedRowKeys = ref<number[]>([])

const activeDataset = computed(() => options.value.find((d) => d.id === activeId.value) || null)
const formatList = computed<ExportFormatOut[]>(() =>
  exportStatus.value?.formats?.length ? exportStatus.value.formats : DEFAULT_FORMATS
)
const formatOpts = computed(() =>
  formatList.value.map((f) => ({
    value: f.value,
    label: f.enabled ? f.label : `${f.label}（未开启）`,
    disabled: !f.enabled,
  }))
)
const activeFormatLabel = computed(
  () =>
    exportStatus.value?.format_label ||
    formatList.value.find((f) => f.value === activeFormat.value)?.label ||
    String(activeFormat.value).toUpperCase()
)
const exportEnabled = computed(() => exportStatus.value?.enabled !== false)
const allItems = computed(() => exportStatus.value?.items || [])
const exportableItems = computed(() => allItems.value.filter((it) => it.exportable))

const datasetOpts = computed(() =>
  options.value.map((d) => ({
    value: d.id,
    label: `${d.name} (${d.code})`,
  }))
)

const pageDesc = computed(() => {
  if (!exportStatus.value) return '查看可入集数据条目并按格式一键转换导出训练数据集'
  const parts = [
    `${activeFormatLabel.value}：共 ${exportStatus.value.total} 条可入集，已导出 ${exportStatus.value.exported} 条`,
  ]
  if (exportStatus.value.active > 0) parts.push(`导出中 ${exportStatus.value.active} 条`)
  if (exportStatus.value.output_root) parts.push(`输出目录：${exportStatus.value.output_root}`)
  return parts.join(' · ')
})

const filteredRows = computed(() => {
  const kw = q.value.trim().toLowerCase()
  return allItems.value.filter((it) => {
    if (stateFilter.value === 'none' && it.state !== 'none') return false
    if (stateFilter.value === 'active' && it.state !== 'queued' && it.state !== 'running') return false
    if (stateFilter.value === 'ok' && it.state !== 'ok') return false
    if (stateFilter.value === 'unlabeled' && it.state !== 'unlabeled') return false
    if (stateFilter.value === 'failed' && it.state !== 'failed' && it.state !== 'timeout') return false
    if (!kw) return true
    const hay = [
      it.file_name,
      it.recording || '',
      it.output_path || '',
      String(it.episode_id),
      it.state_label,
      it.error_msg || '',
      it.task_failure_reason || '',
      ...(it.messages || []),
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(kw)
  })
})

watch([q, stateFilter], () => {
  page.value = 1
})

const columns = computed(() => {
  const cols: any[] = [
    { title: '数据条目', key: 'file', ellipsis: true },
    { title: '导出状态', key: 'state', width: 112, align: 'center' as const },
    { title: '标注', key: 'labeled', width: 86, align: 'center' as const },
    { title: '任务结果', key: 'outcome', width: 86, align: 'center' as const },
    { title: '帧数 / 规格', key: 'stats', width: 132 },
    { title: '输出位置', key: 'output', ellipsis: true },
    { title: '完成时间', key: 'finished', width: 154 },
    { title: '状态说明', key: 'remark', ellipsis: true },
  ]
  if (exportEnabled.value) {
    cols.push({ title: '操作', key: 'action', width: 88, align: 'center' as const })
  }
  return cols
})

const rowSelection = computed(() => {
  if (!exportEnabled.value) return undefined
  return {
    selectedRowKeys: selectedRowKeys.value,
    onChange: (keys: (string | number)[]) => {
      selectedRowKeys.value = keys.map((k) => Number(k))
    },
    getCheckboxProps: (record: ExportItemOut) => ({
      disabled: !record.exportable,
    }),
  }
})

function stateKind(state: string): BadgeKind {
  if (state === 'ok') return 'good'
  if (state === 'running' || state === 'queued') return 'info'
  if (state === 'unlabeled') return 'warn'
  if (state === 'failed' || state === 'timeout') return 'crit'
  return ''
}

function fmtBytes(bytes?: number | null): string {
  if (bytes == null || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtTime(raw?: string | null) {
  if (!raw) return '—'
  const s = String(raw)
  return s.includes('T') ? s.replace('T', ' ').slice(0, 19) : s.slice(0, 19)
}

/** 统一归纳每行的状态说明（失败原因 / 正在执行的步骤 / 后端提示） */
function getRemark(r: ExportItemOut): { kind: 'err' | 'info' | 'warn' | ''; text: string; full: string } {
  if (r.error_msg) {
    return { kind: 'err', text: r.error_msg, full: r.error_msg }
  }
  if ((r.state === 'running' || r.state === 'queued') && r.progress_text) {
    return { kind: 'info', text: r.progress_text, full: r.progress_text }
  }
  if (r.messages && r.messages.length) {
    const text = r.messages.length > 1 ? `${r.messages[0]}（共 ${r.messages.length} 条提示）` : r.messages[0]
    return { kind: 'warn', text, full: r.messages.join('\n') }
  }
  return { kind: '', text: '', full: '' }
}

async function copyText(text?: string | null, label = '路径') {
  if (!text) return
  const ok = await copyToClipboard(text)
  toast(ok ? `${label}已复制` : '复制失败，请手动复制', { type: ok ? undefined : 'warn' })
}

let pollTimer = 0
let pollingInFlight = false

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = 0
  }
}

function syncPoll() {
  stopPoll()
  if ((exportStatus.value?.active ?? 0) > 0 && activeId.value != null) {
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadExports(true)
      }
    }, 3000)
  }
}

async function loadOptions() {
  optionsLoading.value = true
  try {
    const list = await datasetsApi.getOptions()
    options.value = Array.isArray(list) ? list : []
    if (options.value.length && (activeId.value == null || !options.value.some((d) => d.id === activeId.value))) {
      activeId.value = options.value[0].id
    } else if (!options.value.length) {
      activeId.value = undefined
      exportStatus.value = null
    }
  } catch (err: any) {
    toast(err?.message || '加载数据集列表失败', { type: 'warn' })
  } finally {
    optionsLoading.value = false
  }
}

async function loadExports(silent = false) {
  if (activeId.value == null) {
    exportStatus.value = null
    stopPoll()
    return
  }
  if (silent && pollingInFlight) return
  pollingInFlight = true
  if (!silent) listLoading.value = true
  const targetId = activeId.value
  const targetFormat = activeFormat.value
  try {
    const res = await datasetsApi.getExports(targetId, targetFormat)
    if (activeId.value !== targetId || activeFormat.value !== targetFormat) return
    exportStatus.value = res
    const exportableSet = new Set((res?.items || []).filter((i) => i.exportable).map((i) => i.episode_id))
    selectedRowKeys.value = selectedRowKeys.value.filter((id) => exportableSet.has(id))
    syncPoll()
  } catch (err: any) {
    if (!silent) toast(err?.message || '加载导出状态失败', { type: 'warn' })
  } finally {
    pollingInFlight = false
    if (!silent) listLoading.value = false
  }
}

async function runExport(episodeIds?: number[]) {
  if (activeId.value == null || !exportEnabled.value) return
  const isSingle = episodeIds && episodeIds.length === 1
  if (isSingle) submittingRowId.value = episodeIds[0]
  else submitting.value = true

  const targetId = activeId.value
  const targetFormat = activeFormat.value
  try {
    const res = await datasetsApi.triggerExport(targetId, episodeIds, targetFormat)
    if (activeId.value === targetId && activeFormat.value === targetFormat) {
      exportStatus.value = res
      selectedRowKeys.value = []
      syncPoll()
    }

    const qCount = res?.queued?.length ?? 0
    const sCount = res?.skipped?.length ?? 0
    if (qCount > 0 && sCount > 0) {
      toast(`已提交 ${qCount} 条数据按「${activeFormatLabel.value}」导出，跳过 ${sCount} 条`)
    } else if (qCount > 0) {
      toast(`已提交 ${qCount} 条数据按「${activeFormatLabel.value}」进入导出队列`)
    } else if (sCount > 0) {
      toast(res.skipped[0]?.reason || `未提交新任务（跳过 ${sCount} 条）`, { type: 'warn' })
    } else {
      toast('当前格式下没有需要导出的新数据')
    }
  } catch (err: any) {
    toast(err?.message || '触发导出失败', { type: 'warn' })
    loadExports(true)
  } finally {
    submitting.value = false
    submittingRowId.value = null
  }
}

watch([activeId, activeFormat], () => {
  selectedRowKeys.value = []
  stateFilter.value = 'all'
  page.value = 1
  stopPoll()
  loadExports(false)
})

function onVisibilityChange() {
  if (document.visibilityState === 'visible' && (exportStatus.value?.active ?? 0) > 0) {
    loadExports(true)
  }
}

onMounted(() => {
  loadOptions()
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  stopPoll()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <PageHead title="数据集管理" :desc="pageDesc">
    <a-button
      v-if="exportEnabled && activeDataset && selectedRowKeys.length"
      type="primary"
      :loading="submitting"
      @click="runExport(selectedRowKeys)"
    >
      导出所选 ({{ selectedRowKeys.length }})
    </a-button>
    <a-button
      v-else-if="exportEnabled && activeDataset && exportableItems.length"
      type="primary"
      :loading="submitting"
      @click="runExport()"
    >
      导出全部待导 ({{ exportableItems.length }})
    </a-button>
  </PageHead>

  <div v-if="exportStatus && !exportStatus.enabled" class="ds-disabled-tip">
    当前服务器未开启「{{ activeFormatLabel }}」格式导出，可切换其他已开启格式或仅查看已有记录。
  </div>

  <div class="card">
    <div class="toolbar">
      <a-select
        v-model:value="activeId"
        style="width:200px"
        placeholder="选择数据集"
        aria-label="选择数据集"
        :loading="optionsLoading"
        :options="datasetOpts"
      />

      <a-select
        v-model:value="activeFormat"
        style="width:190px"
        aria-label="导出格式"
        :options="formatOpts"
      />

      <a-select
        v-model:value="stateFilter"
        style="width:140px"
        aria-label="导出状态筛选"
        :options="[
          { value: 'all', label: '全部状态' },
          { value: 'none', label: '未导出' },
          { value: 'active', label: '排队 / 导出中' },
          { value: 'ok', label: '已导出' },
          { value: 'unlabeled', label: '未带标注' },
          { value: 'failed', label: '导出失败' },
        ]"
      />

      <a-input
        v-model:value="q"
        class="grow"
        allow-clear
        placeholder="搜索文件名、录制目录、输出路径"
        aria-label="搜索导出数据条目"
      >
        <template #prefix><AppIcon name="search" /></template>
      </a-input>
    </div>

    <a-table
      row-key="episode_id"
      size="middle"
      :loading="listLoading"
      :columns="columns"
      :data-source="filteredRows"
      :row-selection="rowSelection"
      :pagination="{
        current: page,
        pageSize: 10,
        showSizeChanger: false,
        hideOnSinglePage: false,
        showTotal: (n: number) => `共 ${n} 条数据`,
        onChange: (p: number) => { page = p },
      }"
    >
      <template #bodyCell="{ column, record }">
        <!-- 数据条目 -->
        <template v-if="column.key === 'file'">
          <span class="ds-file-name" :title="record.file_name">{{ record.file_name }}</span>
        </template>

        <!-- 导出状态：统一单行胶囊，进行中时内置底边进度条 -->
        <div v-else-if="column.key === 'state'" class="ds-state-cell">
          <div v-if="record.state === 'running' || record.state === 'queued'" class="ds-prog-pill">
            <span class="ds-prog-pill-top">
              <i class="ds-prog-dot" />
              <span>{{ record.state_label }}</span>
              <b class="mono">{{ record.progress || 0 }}%</b>
            </span>
            <span class="ds-prog-pill-bar">
              <span class="ds-prog-pill-fill" :style="{ width: `${Math.min(100, Math.max(0, record.progress || 0))}%` }" />
            </span>
          </div>
          <StatusBadge v-else :kind="stateKind(record.state)" :text="record.state_label" />
        </div>

        <!-- 标注情况 -->
        <template v-else-if="column.key === 'labeled'">
          <span v-if="record.labeled === true" class="ds-tag ok">已带标注</span>
          <a-tooltip v-else-if="record.labeled === false" title="转换成功，但未匹配到标注文件，已按未标注导出，可重新导出">
            <span class="ds-tag warn">未带标注</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 任务结果 -->
        <template v-else-if="column.key === 'outcome'">
          <span v-if="record.task_success === true" class="ds-tag ok">成功</span>
          <a-tooltip v-else-if="record.task_success === false" :title="record.task_failure_reason || '任务失败'">
            <span class="ds-tag crit">失败</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 帧数 / 规格（HDF5、MCAP 额外显示输出文件大小） -->
        <template v-else-if="column.key === 'stats'">
          <span v-if="record.total_frames != null || record.segment_count != null || record.size_bytes" class="mono ds-stats">
            <template v-if="record.total_frames != null">{{ record.total_frames }} 帧</template>
            <template v-if="record.total_frames != null && record.segment_count != null"> / </template>
            <template v-if="record.segment_count != null">{{ record.segment_count }} 段</template>
            <template v-if="record.size_bytes">
              <template v-if="record.total_frames != null || record.segment_count != null"> · </template>{{ fmtBytes(record.size_bytes) }}
            </template>
          </span>
          <span v-else class="muted">—</span>
        </template>

        <!-- 输出位置（点击路径即可复制） -->
        <template v-else-if="column.key === 'output'">
          <a-tooltip v-if="record.output_path" :title="`点击复制：${record.output_path}`" placement="topLeft">
            <span class="mono ds-out-path" @click="copyText(record.output_path, '输出路径')">{{ record.output_path }}</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 完成时间 -->
        <template v-else-if="column.key === 'finished'">
          <span class="mono ds-time">{{ fmtTime(record.finished_at) }}</span>
        </template>

        <!-- 状态说明（最多两行展示，悬浮看全文） -->
        <template v-else-if="column.key === 'remark'">
          <a-tooltip v-if="getRemark(record).text" :title="getRemark(record).full" placement="topLeft">
            <span class="ds-remark" :class="getRemark(record).kind">
              {{ getRemark(record).full }}
            </span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 操作（避免与导出状态重复写“已导出/导出中”） -->
        <div v-else-if="column.key === 'action'">
          <a-button
            v-if="record.exportable"
            size="small"
            type="link"
            :loading="submittingRowId === record.episode_id"
            :disabled="submitting"
            @click="runExport([record.episode_id])"
          >
            {{ record.state === 'failed' || record.state === 'timeout' ? '重试' : record.state === 'unlabeled' ? '重新导出' : '导出' }}
          </a-button>
          <a-button
            v-else-if="record.state === 'ok' && record.output_path"
            size="small"
            type="link"
            @click="copyText(record.output_path, '输出路径')"
          >
            复制路径
          </a-button>
          <span v-else class="muted">—</span>
        </div>
      </template>

      <template #emptyText>
        <EmptyState
          icon="db"
          :title="activeDataset ? '当前数据集下暂无符合条件的可入集数据' : '暂无可用数据集'"
          :desc="q || stateFilter !== 'all' ? '可尝试清空搜索或切换状态筛选' : '通过审核的数据条目会自动出现在这里'"
        >
          <a-button v-if="q || stateFilter !== 'all'" size="small" @click="q = ''; stateFilter = 'all'">重置筛选</a-button>
        </EmptyState>
      </template>
    </a-table>
  </div>
</template>

<style scoped>
.ds-disabled-tip {
  margin-bottom: 12px;
  padding: 8px 14px;
  border-radius: 6px;
  background: var(--warn-soft);
  border: 1px solid var(--line);
  color: var(--warn);
  font-size: 12.5px;
}

.ds-file-name {
  display: block;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-state-cell {
  display: flex;
  justify-content: center;
  align-items: center;
}
.ds-prog-pill {
  display: inline-flex;
  flex-direction: column;
  gap: 3px;
  min-width: 102px;
  padding: 3px 8px 4px;
  border-radius: 5px;
  background: rgba(46, 211, 230, 0.12);
  border: 1px solid rgba(46, 211, 230, 0.34);
}
.ds-prog-pill-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  font-size: 11.5px;
  line-height: 1.2;
  color: #8BEFFF;
}
.ds-prog-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
}
.ds-prog-pill-top b {
  font-weight: 600;
  font-size: 11px;
}
.ds-prog-pill-bar {
  display: block;
  width: 100%;
  height: 3px;
  border-radius: 2px;
  background: var(--surface-3);
  overflow: hidden;
}
.ds-prog-pill-fill {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.3s ease;
}

.ds-tag {
  display: inline-block;
  font-size: 11.5px;
  padding: 1px 7px;
  border-radius: 4px;
  font-weight: 500;
}
.ds-tag.ok {
  color: var(--good);
  background: var(--good-soft);
  border: 1px solid var(--line);
}
.ds-tag.warn {
  color: var(--warn);
  background: var(--warn-soft);
  border: 1px solid var(--line);
  cursor: help;
}
.ds-tag.crit {
  color: var(--crit);
  background: var(--crit-soft);
  border: 1px solid var(--line);
  cursor: help;
}

.ds-stats {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
}

.ds-out-path {
  display: block;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s;
}
.ds-out-path:hover {
  color: var(--cyan);
}

.ds-time {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}

.ds-remark {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 1.45;
  word-break: break-word;
  cursor: help;
}
.ds-remark.err {
  color: #FF9C9C;
}
.ds-remark.warn {
  color: #FFD996;
}
.ds-remark.info {
  color: #8BEFFF;
}
</style>
