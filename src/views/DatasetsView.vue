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
  { value: 'lerobot', label: 'LeRobot v3.0', enabled: true },
  { value: 'hdf5', label: 'robomimic HDF5', enabled: true },
  { value: 'mcap', label: 'MCAP', enabled: true },
]

function formatName(label: string, value: ExportFormat) {
  return label.replace(/[（(][^()（）]*[）)]/g, '').replace(/\s+/g, ' ').trim() || value.toUpperCase()
}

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
    label: formatName(f.label, f.value) + (f.enabled ? '' : ' · 未开启'),
    disabled: !f.enabled,
  }))
)
const activeFormatLabel = computed(() => {
  const label = exportStatus.value?.format_label || formatList.value.find((f) => f.value === activeFormat.value)?.label
  return formatName(label || '', activeFormat.value)
})
const exportEnabled = computed(() => exportStatus.value?.enabled !== false)
const isMerged = computed(() => Boolean(exportStatus.value?.merged))
const mergedExports = computed(() => exportStatus.value?.exports ?? [])
const hasActiveMerged = computed(() =>
  mergedExports.value.some((e) => e.state === 'queued' || e.state === 'running'),
)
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
  if (isMerged.value) {
    const parts = [
      `${activeFormatLabel.value}（合并导出）：共 ${exportStatus.value.total} 条可入集，已生成 ${mergedExports.value.length} 份合并导出`,
    ]
    if (hasActiveMerged.value) parts.push('有合并任务正在执行')
    if (exportStatus.value.output_root) parts.push(`输出目录：${exportStatus.value.output_root}`)
    return parts.join(' · ')
  }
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
    { title: '帧数 / 规格', key: 'stats', width: 160 },
    { title: '输出位置', key: 'output', ellipsis: true },
    { title: '完成时间', key: 'finished', width: 154 },
    { title: '状态说明', key: 'remark', ellipsis: true },
  ]
  if (exportEnabled.value && !isMerged.value) {
    cols.push({ title: '操作', key: 'action', width: 88, align: 'center' as const })
  }
  return cols
})

const mergedCols = [
  { title: '任务编号', key: 'job_id', width: 92 },
  { title: '状态 / 进度', key: 'state', width: 136, align: 'center' as const },
  { title: '数据规模', key: 'scale', width: 220, ellipsis: true },
  { title: '输出位置', key: 'output', ellipsis: true },
  { title: '操作人', key: 'operator', width: 96, ellipsis: true },
  { title: '创建 / 完成时间', key: 'time', width: 168 },
  { title: '错误说明', key: 'error', ellipsis: true },
]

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
  const step = r.progress_text?.trim()
  if ((r.state === 'running' || r.state === 'queued') && step && step !== r.state_label) {
    return { kind: 'info', text: step, full: step }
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
  const active = (exportStatus.value?.active ?? 0) > 0 || hasActiveMerged.value
  if (active && activeId.value != null) {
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

    if (res?.merged || isMerged.value) {
      const countText = episodeIds?.length ? `已选 ${episodeIds.length} 条数据` : '全部可入集数据'
      toast(`已提交「${activeFormatLabel.value}」合并导出任务（${countText}）`)
      return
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
  if (document.visibilityState === 'visible' && ((exportStatus.value?.active ?? 0) > 0 || hasActiveMerged.value)) {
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
    <a-tooltip
      v-if="exportEnabled && activeDataset && selectedRowKeys.length"
      :title="isMerged && hasActiveMerged ? '当前格式正在导出中，请等待完成' : undefined"
    >
      <a-button
        type="primary"
        :loading="submitting"
        :disabled="isMerged && hasActiveMerged"
        @click="runExport(selectedRowKeys)"
      >
        {{ isMerged ? `合并导出所选 (${selectedRowKeys.length})` : `导出所选 (${selectedRowKeys.length})` }}
      </a-button>
    </a-tooltip>
    <a-tooltip
      v-else-if="exportEnabled && activeDataset && exportableItems.length"
      :title="isMerged && hasActiveMerged ? '当前格式正在导出中，请等待完成' : undefined"
    >
      <a-button
        type="primary"
        :loading="submitting"
        :disabled="isMerged && hasActiveMerged"
        @click="runExport()"
      >
        {{ isMerged ? `合并导出全部可入集 (${exportableItems.length})` : `导出全部待导 (${exportableItems.length})` }}
      </a-button>
    </a-tooltip>
  </PageHead>

  <div v-if="exportStatus && !exportStatus.enabled" class="ds-disabled-tip">
    当前服务器未开启「{{ activeFormatLabel }}」格式导出，可切换其他已开启格式或仅查看已有记录。
  </div>

  <!-- 合并导出记录（teleop 数据集：merged = true） -->
  <div v-if="isMerged" class="card" style="margin-bottom:14px">
    <div class="card-head" style="padding:12px 16px 10px">
      <div class="row" style="gap:8px;align-items:center">
        <h2 style="font-size:14.5px">合并导出记录</h2>
        <span class="tag info">合并为单份</span>
        <span v-if="hasActiveMerged" class="tag">导出执行中</span>
      </div>
      <a-button size="small" type="text" :loading="listLoading" @click="loadExports(false)">
        <AppIcon name="refresh" size="sm" />刷新
      </a-button>
    </div>
    <a-table
      size="small"
      row-key="job_id"
      :columns="mergedCols"
      :data-source="mergedExports"
      :pagination="{ pageSize: 5, showSizeChanger: false, hideOnSinglePage: true }"
    >
      <template #bodyCell="{ column, record }">
        <span v-if="column.key === 'job_id'" class="mono">#{{ record.job_id }}</span>
        <template v-else-if="column.key === 'state'">
          <div v-if="record.state === 'running'" class="ds-progress">
            <div class="ds-progress-label">
              <span>{{ record.state_label }}</span>
              <span class="num">{{ record.progress || 0 }}%</span>
            </div>
            <div class="progress" aria-hidden="true">
              <i :style="{ width: Math.min(100, Math.max(0, record.progress || 0)) + '%' }" />
            </div>
          </div>
          <StatusBadge v-else :kind="stateKind(record.state)" :text="record.state_label" />
        </template>
        <span v-else-if="column.key === 'scale'" class="mono ds-stats">
          {{ record.episode_count }} 条
          <template v-if="record.segment_count != null"> / {{ record.segment_count }} 段</template>
          <template v-if="record.total_frames != null"> / {{ record.total_frames }} 帧</template>
          <template v-if="record.size_bytes"> · {{ fmtBytes(record.size_bytes) }}</template>
        </span>
        <template v-else-if="column.key === 'output'">
          <a-tooltip v-if="record.output_path" :title="`点击复制：${record.output_path}`" placement="topLeft">
            <span class="mono ds-out-path" @click="copyText(record.output_path, '输出路径')">{{ record.output_path }}</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>
        <span v-else-if="column.key === 'operator'" class="cell-ellipsis">{{ record.operator_name || '—' }}</span>
        <div v-else-if="column.key === 'time'" class="mono ds-time" style="line-height:1.35">
          <div>{{ fmtTime(record.created_at) }}</div>
          <div v-if="record.finished_at" class="muted">{{ fmtTime(record.finished_at) }}</div>
        </div>
        <template v-else-if="column.key === 'error'">
          <a-tooltip v-if="record.error_msg" :title="record.error_msg" placement="topLeft">
            <span class="ds-remark err">{{ record.error_msg }}</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>
      </template>
      <template #emptyText>
        <EmptyState icon="db" title="暂无合并导出记录" desc="可勾选下方数据或直接点击右上角「合并导出全部可入集」" />
      </template>
    </a-table>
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
      :scroll="{ x: 1160 }"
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

        <template v-else-if="column.key === 'state'">
          <div v-if="record.state === 'running'" class="ds-progress">
            <div class="ds-progress-label">
              <span>{{ record.state_label }}</span>
              <span class="num">{{ record.progress || 0 }}%</span>
            </div>
            <div class="progress" aria-hidden="true">
              <i :style="{ width: Math.min(100, Math.max(0, record.progress || 0)) + '%' }" />
            </div>
          </div>
          <StatusBadge v-else :kind="stateKind(record.state)" :text="record.state_label" />
        </template>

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
          <span v-if="record.total_frames != null || record.segment_count != null || record.size_bytes" class="mono ds-item-stats">
            <span v-if="record.total_frames != null">{{ record.total_frames }}&nbsp;帧</span>
            <template v-if="record.total_frames != null && record.segment_count != null"> / </template>
            <span v-if="record.segment_count != null">{{ record.segment_count }}&nbsp;段</span>
            <span v-if="record.size_bytes" class="muted ds-item-size">{{ fmtBytes(record.size_bytes) }}</span>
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

.ds-progress {
  display: grid;
  gap: 4px;
}
.ds-progress-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
}
.ds-progress .progress {
  height: 3px;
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

.ds-stats, .ds-item-stats {
  font-size: 12px;
  color: var(--text);
}
.ds-stats {
  white-space: nowrap;
}
.ds-item-stats {
  display: block;
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: normal;
}
.ds-item-size {
  display: block;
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
  color: var(--accent-text);
}
</style>
