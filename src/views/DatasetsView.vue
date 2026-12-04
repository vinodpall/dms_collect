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
const activeId = ref<number | null>(null)

const exportStatus = ref<ExportStatusOut | null>(null)
const listLoading = ref(false)
const submitting = ref(false)
const submittingRowId = ref<number | null>(null)

const q = ref('')
const stateFilter = ref<'all' | 'none' | 'active' | 'ok' | 'failed'>('all')
const selectedRowKeys = ref<number[]>([])

const activeDataset = computed(() => options.value.find((d) => d.id === activeId.value) || null)
const exportEnabled = computed(() => exportStatus.value?.enabled !== false)
const allItems = computed(() => exportStatus.value?.items || [])

const exportableItems = computed(() => allItems.value.filter((it) => it.exportable))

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
      ...(it.messages || []),
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(kw)
  })
})

const columns = computed(() => {
  const cols: any[] = [
    { title: '数据条目', key: 'file', width: 240, ellipsis: true },
    { title: '导出状态', key: 'state', width: 170 },
    { title: '标注 / 帧数', key: 'labeled', width: 150 },
    { title: '输出位置', key: 'output', width: 250, ellipsis: true },
    { title: '提示信息', key: 'messages', width: 220 },
  ]
  if (exportEnabled.value) {
    cols.push({ title: '操作', key: 'action', width: 92, align: 'center' as const })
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
  if (!raw) return ''
  const s = String(raw)
  return s.includes('T') ? s.replace('T', ' ').slice(0, 19) : s.slice(0, 19)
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
      activeId.value = null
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
    // 清理已不再可导出的勾选项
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
  <PageHead title="数据集管理" desc="查看数据集可入集数据、一键转换导出训练数据集并实时追踪进度" />

  <!-- 数据集切换栏 -->
  <div class="ds-bar">
    <div class="ds-tabs">
      <button
        v-for="ds in options"
        :key="ds.id"
        type="button"
        class="ds-tab"
        :class="{ active: ds.id === activeId }"
        @click="activeId = ds.id"
      >
        <b>{{ ds.name }}</b>
        <span class="mono">{{ ds.code }}</span>
      </button>
      <span v-if="!optionsLoading && !options.length" class="muted" style="font-size:13px">暂无可用数据集</span>
    </div>
    <a-button size="small" :loading="optionsLoading || listLoading" @click="activeId ? loadExports(false) : loadOptions()">
      <template #icon><AppIcon name="refresh" size="sm" /></template>
      刷新
    </a-button>
  </div>

  <!-- 汇总 KPI -->
  <div v-if="exportStatus" class="pp-kpis">
    <div class="pp-kpi" style="--k:#2ED3E6">
      <small>可入集数据</small>
      <b>{{ exportStatus.total }}<em>条</em></b>
      <span class="bar" />
    </div>
    <div class="pp-kpi" style="--k:#45E3A8">
      <small>已导出</small>
      <b>{{ exportStatus.exported }}<em>条</em></b>
      <span class="bar" />
    </div>
    <div class="pp-kpi" style="--k:#4C8DFF">
      <small>
        排队 / 导出中
        <span v-if="exportStatus.active > 0" class="ds-live-dot" />
      </small>
      <b>{{ exportStatus.active }}<em>条</em></b>
      <span class="bar" />
    </div>
    <div class="pp-kpi ds-root-kpi" style="--k:#FFC15C">
      <small>导出根目录</small>
      <div class="ds-root-val">
        <span class="mono ds-root-path" :title="exportStatus.output_root || '未配置'">
          {{ exportStatus.output_root || '—' }}
        </span>
        <button
          v-if="exportStatus.output_root"
          type="button"
          class="ds-copy-btn"
          title="复制导出根目录"
          @click="copyText(exportStatus.output_root, '导出根目录')"
        >
          复制
        </button>
      </div>
      <span class="bar" />
    </div>
  </div>

  <!-- 未启用导出提示 -->
  <div v-if="exportStatus && !exportStatus.enabled" class="ds-disabled-tip">
    当前服务器未配置数据导出功能（<code>enabled: false</code>），仅可查看已有记录，导出入口已隐藏。
  </div>

  <!-- 数据条目导出表格 -->
  <div class="card">
    <div class="toolbar">
      <a-input
        v-model:value="q"
        class="grow"
        allow-clear
        placeholder="搜索文件名、录制目录、输出路径或提示信息"
        aria-label="搜索导出数据条目"
      >
        <template #prefix><AppIcon name="search" /></template>
      </a-input>

      <a-select
        v-model:value="stateFilter"
        style="width:150px"
        aria-label="导出状态筛选"
        :options="[
          { value: 'all', label: '全部状态' },
          { value: 'none', label: '未导出' },
          { value: 'active', label: '排队 / 导出中' },
          { value: 'ok', label: '已导出' },
          { value: 'failed', label: '导出失败' },
        ]"
      />

      <template v-if="exportEnabled && activeDataset">
        <a-button
          v-if="selectedRowKeys.length"
          type="primary"
          ghost
          :loading="submitting"
          @click="runExport(selectedRowKeys)"
        >
          导出所选 ({{ selectedRowKeys.length }})
        </a-button>
        <a-button
          type="primary"
          :disabled="!exportableItems.length || submitting"
          :loading="submitting"
          @click="runExport()"
        >
          一键导出全部未导出 ({{ exportableItems.length }})
        </a-button>
      </template>
    </div>

    <a-table
      row-key="episode_id"
      size="middle"
      :loading="listLoading"
      :columns="columns"
      :data-source="filteredRows"
      :row-selection="rowSelection"
      :pagination="{
        pageSize: 12,
        showSizeChanger: false,
        showTotal: (n: number) => `共 ${n} 条数据`,
      }"
    >
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'file'" class="ds-file-cell">
          <div class="ds-file-name" :title="record.file_name">{{ record.file_name }}</div>
          <div class="ds-file-sub mono">
            <span>#{{ record.episode_id }}</span>
            <template v-if="record.recording"> · {{ record.recording }}</template>
          </div>
        </div>

        <div v-else-if="column.key === 'state'" class="ds-state-cell">
          <StatusBadge :kind="stateKind(record.state)" :text="record.state_label" />
          <div v-if="record.state === 'running' || record.state === 'queued'" class="ds-prog-wrap">
            <div class="ds-prog-track">
              <div class="ds-prog-fill" :style="{ width: `${Math.min(100, Math.max(0, record.progress || 0))}%` }" />
            </div>
            <span class="ds-prog-txt mono">{{ record.progress || 0 }}%</span>
          </div>
          <div v-if="record.progress_text && (record.state === 'running' || record.state === 'queued')" class="ds-sub-txt" :title="record.progress_text">
            {{ record.progress_text }}
          </div>
          <div v-if="record.error_msg" class="ds-err-txt" :title="record.error_msg">
            {{ record.error_msg }}
          </div>
        </div>

        <div v-else-if="column.key === 'labeled'" class="ds-label-cell">
          <template v-if="record.labeled === true">
            <span class="ds-tag ok">已带标注</span>
          </template>
          <template v-else-if="record.labeled === false">
            <span class="ds-tag warn" title="转换成功但未匹配到标注文件，按未标注导出">未带标注</span>
          </template>
          <span v-else class="muted">—</span>
          <div v-if="record.segment_count != null || record.total_frames != null" class="ds-sub-txt mono">
            <template v-if="record.segment_count != null">{{ record.segment_count }} 段</template>
            <template v-if="record.segment_count != null && record.total_frames != null"> · </template>
            <template v-if="record.total_frames != null">{{ record.total_frames }} 帧</template>
          </div>
        </div>

        <div v-else-if="column.key === 'output'" class="ds-output-cell">
          <template v-if="record.output_path">
            <div class="ds-out-row">
              <span class="mono ds-out-path" :title="record.output_path">{{ record.output_path }}</span>
              <button type="button" class="ds-copy-btn" @click="copyText(record.output_path, '输出路径')">复制</button>
            </div>
            <div v-if="record.finished_at" class="ds-sub-txt mono">{{ fmtTime(record.finished_at) }}</div>
          </template>
          <span v-else class="muted">—</span>
        </div>

        <div v-else-if="column.key === 'messages'" class="ds-msg-cell">
          <template v-if="record.messages && record.messages.length">
            <div v-for="(m, idx) in record.messages" :key="idx" class="ds-msg-item">{{ m }}</div>
          </template>
          <span v-else class="muted">—</span>
        </div>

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
          :title="activeDataset ? '当前数据集下暂无符合条件的可入集数据' : '请先选择一个数据集'"
          :desc="q || stateFilter !== 'all' ? '可尝试清空搜索或切换状态筛选' : '通过审核的数据条目会自动出现在这里'"
        >
          <a-button v-if="q || stateFilter !== 'all'" size="small" @click="q = ''; stateFilter = 'all'">重置筛选</a-button>
        </EmptyState>
      </template>
    </a-table>
  </div>
</template>

<style scoped>
.ds-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.ds-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ds-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: rgba(18, 36, 58, 0.72);
  color: var(--muted);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.ds-tab b {
  font-size: 13px;
  font-weight: 600;
}
.ds-tab span {
  font-size: 11px;
  opacity: 0.78;
}
.ds-tab:hover {
  border-color: rgba(var(--glow), 0.48);
  color: var(--text);
}
.ds-tab.active {
  border-color: var(--cyan);
  background: linear-gradient(90deg, rgba(var(--glow), 0.22), rgba(var(--glow), 0.06));
  color: #fff;
}

.ds-live-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2ED3E6;
  box-shadow: 0 0 8px #2ED3E6;
  animation: ds-pulse 1.4s ease-in-out infinite;
}
@keyframes ds-pulse {
  50% { opacity: 0.3; }
}

.ds-root-kpi .ds-root-val {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}
.ds-root-path {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-disabled-tip {
  margin-bottom: 14px;
  padding: 9px 14px;
  border-radius: 6px;
  background: rgba(255, 193, 92, 0.12);
  border: 1px solid rgba(255, 193, 92, 0.36);
  color: #FFD996;
  font-size: 12.5px;
}

.ds-file-cell {
  min-width: 0;
}
.ds-file-name {
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-file-sub {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-state-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ds-prog-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ds-prog-track {
  flex: 1;
  height: 5px;
  border-radius: 3px;
  background: rgba(43, 74, 109, 0.65);
  overflow: hidden;
}
.ds-prog-fill {
  height: 100%;
  background: linear-gradient(90deg, #17BFD4, #45E3A8);
  transition: width 0.3s ease;
}
.ds-prog-txt {
  font-size: 11px;
  color: var(--cyan);
}
.ds-sub-txt {
  font-size: 11.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-err-txt {
  font-size: 11.5px;
  color: #FF9C9C;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-label-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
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
  background: rgba(255, 193, 92, 0.16);
  border: 1px solid rgba(255, 193, 92, 0.48);
}

.ds-output-cell {
  min-width: 0;
}
.ds-out-row {
  display: flex;
  align-items: center;
  gap: 6px;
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
  padding: 1px 6px;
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

.ds-msg-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ds-msg-item {
  font-size: 12px;
  color: #FFD996;
  line-height: 1.35;
}
</style>
