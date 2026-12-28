<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { tasksApi, type CollectTaskItem, type TaskRecordingItem } from '@/api'
import { useVisiblePoll } from './useVisiblePoll'
import { useTasks } from '@/stores/tasks'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'

const props = defineProps<{
  open: boolean
  defaultTaskId?: number | null
}>()

const emit = defineEmits<{
  close: []
  changed: []
  openEpisode: [episodeId: number]
}>()

const session = useSession()
const mayOperate = computed(() => session.can('tasks'))

const loading = ref(false)
const tasks = useTasks()
const items = computed(() => tasks.unassigned)
const options = ref<CollectTaskItem[]>([])
const searching = ref(false)
let searchVersion = 0
async function searchTasks(keyword = '') {
  const version = ++searchVersion
  searching.value = true
  try {
    const page = await tasksApi.list({ keyword: keyword.trim() || undefined, page: 1, size: 50 })
    if (version !== searchVersion || !props.open) return
    const rows = page.items.slice()
    const id = targetTaskId.value
    if (id && !rows.some(t => t.id === id)) {
      const selected = options.value.find(t => t.id === id) ?? await tasksApi.get(id)
      rows.unshift(selected)
    }
    if (version === searchVersion) options.value = rows
  } catch {
    if (props.open && version === searchVersion) toast('获取目标任务失败', { type: 'warn' })
  } finally {
    if (version === searchVersion) searching.value = false
  }
}
const selectedDirs = ref<string[]>([])
const targetTaskId = ref<number | undefined>(undefined)
const assigning = ref(false)
const busyId = ref<number | null>(null)

const taskOpts = computed(() =>
  options.value.map((t) => ({
    value: t.id,
    label: `${t.code ? `${t.code} · ` : '#' + t.id + ' · '}${t.name}${t.status === 'running' ? '（采集中）' : ''}`,
  })),
)

async function loadUnassigned() {
  loading.value = true
  try {
    await tasks.fetchRecordings(null)
  } catch (err: any) {
    toast(err?.message || '加载未归属录制失败', { type: 'warn' })
  } finally {
    loading.value = false
  }
}

const selectable = (rec: TaskRecordingItem) => rec.state === 'ready' && !rec.discarded
watch(items, rows => {
  const valid = new Set(rows.filter(selectable).map(r => r.dir))
  selectedDirs.value = selectedDirs.value.filter(dir => valid.has(dir))
})

watch(() => props.open, open => {
  if (!open) return
  selectedDirs.value = []
  targetTaskId.value = props.defaultTaskId ?? tasks.runningTask?.id
  void searchTasks()
  void loadUnassigned()
}, { immediate: true })

useVisiblePoll(() => props.open ? 5000 : 0, () => tasks.fetchRecordings(null), false)

const rowSelection = computed(() => ({
  selectedRowKeys: selectedDirs.value,
  getCheckboxProps: (r: TaskRecordingItem) => ({ disabled: !selectable(r) || assigning.value }),
  onChange: (keys: (string | number)[]) => {
    selectedDirs.value = keys.map(String)
  },
}))

function stateKind(state: string): 'good' | 'warn' | 'crit' | 'info' | '' {
  if (state === 'ready' || state === 'imported') return 'good'
  if (state === 'importing') return 'info'
  if (state === 'discarded') return 'warn'
  if (state === 'incomplete' || state === 'missing') return 'crit'
  return ''
}

function fmtDur(s?: number | null): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—'
  return `${s.toFixed(1)} s`
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 19)
}

async function doAssign() {
  if (!mayOperate.value || !selectedDirs.value.length || !targetTaskId.value) return
  assigning.value = true
  try {
    await tasksApi.assignRecordings(selectedDirs.value, targetTaskId.value)
    toast(`已将 ${selectedDirs.value.length} 条录制认领到任务 #${targetTaskId.value}`)
    selectedDirs.value = []
    emit('changed')
  } catch (err: any) {
    toast(err?.message || '认领录制失败', { type: 'crit' })
  } finally {
    assigning.value = false
  }
}

async function toggleDiscard(rec: TaskRecordingItem) {
  if (!mayOperate.value || rec.id == null) return
  const next = !(rec.discarded || rec.state === 'discarded')
  busyId.value = rec.id
  try {
    await tasksApi.discardRecording(rec.id, next)
    toast(next ? '已标为废品' : '已取消废品标记')
    emit('changed')
  } catch (err: any) {
    toast(err?.message || '更新废品标记失败', { type: 'crit' })
  } finally {
    busyId.value = null
  }
}

const cols = [
  { title: '录制目录', key: 'dir', width: 210, ellipsis: true },
  { title: '状态', key: 'state', width: 92, align: 'center' as const },
  { title: '质检', key: 'quality', width: 96, align: 'center' as const },
  { title: '帧 / 丢帧', key: 'frames', width: 108, align: 'right' as const },
  { title: '时长', key: 'duration', width: 78, align: 'right' as const },
  { title: '触发来源', key: 'started_from', width: 88, align: 'center' as const },
  { title: '操作', key: 'act', width: 132, align: 'center' as const },
]
</script>

<template>
  <a-drawer
    :open="open"
    title="未归属录制"
    placement="right"
    :width="'min(860px, 94vw)'"
    destroy-on-close
    @close="emit('close')"
  >
    <div class="un-bar">
      <div class="row wrap" style="gap:8px;align-items:center">
        <span class="muted" style="font-size:12.5px">目标任务</span>
        <a-select
          v-model:value="targetTaskId"
          style="width:min(280px,72vw)"
          show-search
          :loading="searching"
          :filter-option="false"
          @search="searchTasks"
          placeholder="选择要认领到的采集任务"
          :options="taskOpts"
        />
        <a-button
          type="primary"
          :loading="assigning"
          :disabled="!mayOperate || !selectedDirs.length || !targetTaskId"
          @click="doAssign"
        >
          认领所选 ({{ selectedDirs.length }})
        </a-button>
      </div>
      <a-button :loading="loading" @click="loadUnassigned">
        <AppIcon name="refresh" size="sm" />刷新
      </a-button>
    </div>

    <a-table
      size="small"
      row-key="dir"
      :loading="loading"
      :columns="cols"
      :scroll="{ x: 824 }"
      :data-source="items"
      :row-selection="mayOperate ? rowSelection : undefined"
      :pagination="{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: false, showTotal: (n: number) => `共 ${n} 条` }"
    >
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'dir'" class="cell-main">
          <span class="mono" :title="record.dir">{{ record.dir }}</span>
          <small class="muted">{{ fmtTime(record.recorded_at || record.created_at) }}</small>
        </div>
        <StatusBadge
          v-else-if="column.key === 'state'"
          :kind="stateKind(record.state)"
          :text="record.state_label || record.state"
        />
        <template v-else-if="column.key === 'quality'">
          <a-tooltip v-if="record.quality" :title="record.quality.text || undefined">
            <StatusBadge :kind="record.quality.passed ? 'good' : 'crit'" :text="record.quality.passed ? '通过' : '未通过'" />
          </a-tooltip>
          <span v-else class="muted">待质检</span>
        </template>
        <span v-else-if="column.key === 'frames'" class="mono">
          {{ record.frames ?? '—' }}
          <span :style="record.dropped_frames && record.dropped_frames > 0 ? 'color:var(--warn);font-weight:600' : 'color:var(--muted)'">
            / {{ record.dropped_frames ?? 0 }}
          </span>
        </span>
        <span v-else-if="column.key === 'duration'" class="mono">{{ fmtDur(record.duration_s) }}</span>
        <span v-else-if="column.key === 'started_from'" class="tag">
          {{ record.started_from === 'onsite' ? '现场' : record.started_from === 'platform' ? '平台' : (record.started_from || '—') }}
        </span>
        <div v-else-if="column.key === 'act'" class="row" style="gap:4px;justify-content:center">
          <a-button
            v-if="record.episode_id"
            size="small"
            type="link"
            style="padding:0 4px"
            @click="emit('openEpisode', record.episode_id)"
          >
            回放
          </a-button>
          <a-button
            v-if="record.id != null"
            size="small"
            type="link"
            :danger="!(record.discarded || record.state === 'discarded')"
            :loading="busyId === record.id"
            :disabled="!mayOperate"
            style="padding:0 4px"
            @click="toggleDiscard(record)"
          >
            {{ record.discarded || record.state === 'discarded' ? '取消废品' : '标为废品' }}
          </a-button>
          <span v-if="!record.episode_id && record.id == null" class="muted">—</span>
        </div>
      </template>
      <template #emptyText>
        <EmptyState icon="inbox" title="暂无未归属录制" desc="采集中录完的数据会自动归属到当前采集中的任务" />
      </template>
    </a-table>
  </a-drawer>
</template>

<style scoped>
.un-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
</style>
