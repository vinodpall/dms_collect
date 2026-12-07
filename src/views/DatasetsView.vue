<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { datasetsApi, type DatasetOptionOut, type ExportItemOut, type ExportStatusOut } from '@/api'
import { toast } from '@/composables/toast'
import { copyToClipboard } from '@/utils'
import type { BadgeKind } from '@/constants'

const options = ref<DatasetOptionOut[]>([])
const optionsLoading = ref(false)
const activeId = ref<number | undefined>(undefined)

const exportStatus = ref<ExportStatusOut | null>(null)
const listLoading = ref(false)
const submitting = ref(false)
const submittingRowId = ref<number | null>(null)

const q = ref('')
const stateFilter = ref<'all' | 'none' | 'active' | 'ok' | 'failed'>('all')
const page = ref(1)
const selectedRowKeys = ref<number[]>([])

const activeDataset = computed(() => options.value.find((d) => d.id === activeId.value) || null)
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
  if (!exportStatus.value) return '查看可入集数据条目并一键转换导出训练数据集'
  const parts = [`共 ${exportStatus.value.total} 条可入集，已导出 ${exportStatus.value.exported} 条`]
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
    if (stateFilter.value === 'failed' && it.state !== 'failed' && it.state !== 'timeout') return false
    if (!kw) return true
    const hay = [
      it.file_name,
      it.recording || '',
      it.output_path || '',
      String(it.episode_id),
      it.state_label,
      it.error_msg || '',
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
    { title: '数据条目', key: 'file', width: 225, ellipsis: true, align: 'left' as const },
    { title: '导出状态', key: 'state', width: 132, align: 'center' as const },
    { title: '标注', key: 'labeled', width: 96, align: 'center' as const },
    { title: '帧数 / 片段', key: 'stats', width: 120, align: 'center' as const },
    { title: '输出位置', key: 'output', ellipsis: true, align: 'left' as const },
    { title: '完成时间', key: 'finished', width: 152, align: 'center' as const },
    { title: '状态说明', key: 'remark', width: 215, ellipsis: true, align: 'left' as const },
  ]
  if (exportEnabled.value) {
    cols.push({ title: '操作', key: 'action', width: 82, align: 'center' as const })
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
  if (state === 'failed' || state === 'timeout') return 'crit'
  return ''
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
  try {
    const res = await datasetsApi.getExports(targetId)
    if (activeId.value !== targetId) return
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

  try {
    const res = await datasetsApi.triggerExport(activeId.value, episodeIds)
    exportStatus.value = res
    selectedRowKeys.value = []
    syncPoll()

    const qCount = res?.queued?.length ?? 0
    const sCount = res?.skipped?.length ?? 0
    if (qCount > 0 && sCount > 0) {
      toast(`已提交 ${qCount} 条数据进入导出队列，跳过 ${sCount} 条`)
    } else if (qCount > 0) {
      toast(`已提交 ${qCount} 条数据进入导出队列`)
    } else if (sCount > 0) {
      toast(res.skipped[0]?.reason || `未提交新任务（跳过 ${sCount} 条）`, { type: 'warn' })
    } else {
      toast('当前没有需要导出的新数据')
    }
  } catch (err: any) {
    toast(err?.message || '触发导出失败', { type: 'warn' })
    loadExports(true)
  } finally {
    submitting.value = false
    submittingRowId.value = null
  }
}

watch(activeId, () => {
  selectedRowKeys.value = []
  q.value = ''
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
    <a-button :loading="optionsLoading || listLoading" @click="activeId ? loadExports(false) : loadOptions()">
      <AppIcon name="refresh" size="sm" />
      <span>刷新</span>
    </a-button>
    <template v-if="exportEnabled && activeDataset">
      <a-button v-if="selectedRowKeys.length" :loading="submitting" @click="runExport(selectedRowKeys)">
        导出所选 ({{ selectedRowKeys.length }})
      </a-button>
      <a-button
        type="primary"
        :disabled="!exportableItems.length || submitting"
        :loading="submitting"
        @click="runExport()"
      >
        一键导出全部 ({{ exportableItems.length }})
      </a-button>
    </template>
  </PageHead>

  <div v-if="exportStatus && !exportStatus.enabled" class="ds-disabled-tip">
    当前服务器未配置数据导出功能，仅可查看已有记录。
  </div>

  <div class="card">
    <div class="toolbar">
      <a-input
        v-model:value="q"
        class="grow"
        allow-clear
        placeholder="搜索文件名、录制目录、输出路径"
        aria-label="搜索导出数据条目"
      >
        <template #prefix><AppIcon name="search" /></template>
      </a-input>

      <a-select
        v-model:value="activeId"
        style="width:200px"
        placeholder="选择数据集"
        aria-label="选择数据集"
        :loading="optionsLoading"
        :options="datasetOpts"
      />

      <a-select
        v-model:value="stateFilter"
        style="width:145px"
        aria-label="导出状态筛选"
        :options="[
          { value: 'all', label: '全部状态' },
          { value: 'none', label: '未导出' },
          { value: 'active', label: '排队 / 导出中' },
          { value: 'ok', label: '已导出' },
          { value: 'failed', label: '导出失败' },
        ]"
      />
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
        <div v-if="column.key === 'file'" class="ds-file-cell">
          <span class="ds-id-pill mono">#{{ record.episode_id }}</span>
          <span class="ds-file-name" :title="record.file_name">{{ record.file_name }}</span>
        </div>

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
          <a-tooltip v-else-if="record.labeled === false" title="转换成功，但未匹配到标注文件，已按未标注导出">
            <span class="ds-tag warn">未带标注</span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 帧数 / 片段 -->
        <template v-else-if="column.key === 'stats'">
          <span v-if="record.total_frames != null || record.segment_count != null" class="mono ds-stats">
            <template v-if="record.total_frames != null">{{ record.total_frames }} 帧</template>
            <template v-if="record.total_frames != null && record.segment_count != null"> / </template>
            <template v-if="record.segment_count != null">{{ record.segment_count }} 段</template>
          </span>
          <span v-else class="muted">—</span>
        </template>

        <!-- 输出位置 -->
        <div v-else-if="column.key === 'output'" class="ds-out-row">
          <template v-if="record.output_path">
            <span class="mono ds-out-path" :title="record.output_path">{{ record.output_path }}</span>
            <button type="button" class="ds-copy-btn" @click="copyText(record.output_path, '输出路径')">复制</button>
          </template>
          <span v-else class="muted">—</span>
        </div>

        <!-- 完成时间 -->
        <template v-else-if="column.key === 'finished'">
          <span class="mono ds-time">{{ fmtTime(record.finished_at) }}</span>
        </template>

        <!-- 状态说明（统一承接失败原因 / 当前阶段 / 提示） -->
        <template v-else-if="column.key === 'remark'">
          <a-tooltip v-if="getRemark(record).text" :title="getRemark(record).full" placement="topLeft">
            <span class="ds-remark" :class="getRemark(record).kind">
              {{ getRemark(record).text }}
            </span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>

        <!-- 操作 -->
        <div v-else-if="column.key === 'action'">
          <a-button
            v-if="record.exportable"
            size="small"
            type="link"
            :loading="submittingRowId === record.episode_id"
            :disabled="submitting"
            @click="runExport([record.episode_id])"
          >
            {{ record.state === 'failed' || record.state === 'timeout' ? '重试' : '导出' }}
          </a-button>
          <span v-else class="muted" style="font-size:12px">
            {{ record.state === 'ok' ? '已导出' : record.state === 'running' || record.state === 'queued' ? '导出中' : '不可导出' }}
          </span>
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
  background: rgba(255, 193, 92, 0.12);
  border: 1px solid rgba(255, 193, 92, 0.36);
  color: #FFD996;
  font-size: 12.5px;
}

.ds-file-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ds-id-pill {
  flex: none;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(var(--glow), 0.1);
  border: 1px solid rgba(var(--glow), 0.22);
  color: var(--muted);
}
.ds-file-name {
  min-width: 0;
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
  background: #2ED3E6;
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
  background: rgba(12, 27, 45, 0.7);
  overflow: hidden;
}
.ds-prog-pill-fill {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #17BFD4, #45E3A8);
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
  color: #45E3A8;
  background: rgba(69, 227, 168, 0.14);
  border: 1px solid rgba(69, 227, 168, 0.38);
}
.ds-tag.warn {
  color: #FFC15C;
  background: rgba(255, 193, 92, 0.15);
  border: 1px solid rgba(255, 193, 92, 0.45);
  cursor: help;
}

.ds-stats {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
}

.ds-out-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ds-out-path {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-copy-btn {
  flex: none;
  padding: 1px 7px;
  border-radius: 4px;
  border: 1px solid rgba(var(--glow), 0.35);
  background: rgba(var(--glow), 0.1);
  color: var(--accent-text);
  font-size: 11px;
  cursor: pointer;
}
.ds-copy-btn:hover {
  background: rgba(var(--glow), 0.22);
}

.ds-time {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}

.ds-remark {
  display: block;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
