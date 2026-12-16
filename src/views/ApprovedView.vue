<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import VideoWall from '@/components/annotate/VideoWall.vue'
import SliceTimeline from '@/components/annotate/SliceTimeline.vue'
import EpisodeWorld3D from '@/components/tasks/EpisodeWorld3D.vue'
import { fmtT } from '@/components/annotate/motion'
import {
  annotationApi,
  episodesApi,
  type AnnotationItemOut,
  type EpisodeSignals,
} from '@/api'
import { colorOf, mapItemToClip, type Clip } from '@/stores/annotate'
import { useDict } from '@/stores/dict'
import { toast } from '@/composables/toast'

const props = defineProps<{ embedded?: boolean }>()
const dict = useDict()

/* 筛选与分页 */
const sceneId = ref<number | 'all'>('all')
const sampleFilter = ref<'all' | 'reviewed' | 'exempt'>('all')
const keyword = ref('')
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const loading = ref(false)
const items = ref<AnnotationItemOut[]>([])

const sceneOpts = computed(() => [
  { value: 'all', label: '全部场景' },
  ...dict.scenes.map((s) => ({ value: s.id, label: s.name })),
])

const visibleItems = computed(() => {
  if (sampleFilter.value === 'exempt') return items.value.filter((x) => x.sampled === false)
  if (sampleFilter.value === 'reviewed') return items.value.filter((x) => x.sampled !== false)
  return items.value
})

const stats = computed(() => {
  const list = items.value
  const exempt = list.filter((x) => x.sampled === false).length
  const reviewed = list.length - exempt
  return { total: total.value, reviewed, exempt }
})

async function fetchList(resetPage = false) {
  if (resetPage) page.value = 1
  loading.value = true
  try {
    const res = await annotationApi.listItems({
      view: 'all',
      status: 'approved',
      scene_id: sceneId.value !== 'all' ? sceneId.value : undefined,
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      size: pageSize.value,
      sort: '-approved_at',
    })
    items.value = res.items || []
    total.value = res.total || 0
  } catch (err: any) {
    toast(err?.message || '加载已审核数据失败', { type: 'warn' })
  } finally {
    loading.value = false
  }
}

watch(sceneId, () => fetchList(true))

/* 详情回放抽屉 */
const drawerOpen = ref(false)
const detailLoading = ref(false)
const activeClip = ref<Clip | null>(null)
const activeApprovedAt = ref<string | null>(null)
const signals = ref<EpisodeSignals | null>(null)
const signalsLoading = ref(false)
const t = ref(0)
const playing = ref(false)
const speed = ref(1)
const sel = ref<number | null>(null)
let timer: ReturnType<typeof setInterval> | undefined
let reqSeq = 0

const sortedSegs = computed(() => (activeClip.value ? activeClip.value.segs.slice().sort((a, b) => a.s - b.s) : []))
const coverage = computed(() => {
  if (!activeClip.value || !activeClip.value.dur) return 0
  const sum = sortedSegs.value.reduce((a, s) => a + Math.max(0, s.e - s.s), 0)
  return Math.min(100, Math.round((sum / activeClip.value.dur) * 100))
})

function fmtTime(iso: string | null | undefined) {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 16)
}

async function openDetail(row: AnnotationItemOut) {
  drawerOpen.value = true
  detailLoading.value = true
  activeClip.value = null
  activeApprovedAt.value = row.approved_at || row.updated_at || null
  signals.value = null
  t.value = 0
  playing.value = false
  sel.value = null
  const seq = ++reqSeq
  try {
    const detail = await annotationApi.getItem(row.id)
    if (seq !== reqSeq) return
    activeApprovedAt.value = detail.approved_at || detail.updated_at || activeApprovedAt.value
    const mapped = mapItemToClip(detail)
    activeClip.value = mapped
    if (mapped.preview?.has_signals && mapped.episodeId) {
      signalsLoading.value = true
      episodesApi
        .getSignals(mapped.episodeId)
        .then((s) => {
          if (seq === reqSeq) signals.value = s
        })
        .catch(() => {
          if (seq === reqSeq) signals.value = null
        })
        .finally(() => {
          if (seq === reqSeq) signalsLoading.value = false
        })
    }
  } catch (err: any) {
    toast(err?.message || '加载详情失败', { type: 'warn' })
  } finally {
    if (seq === reqSeq) detailLoading.value = false
  }
}

async function refreshPreview() {
  if (!activeClip.value) return
  try {
    const preview = await annotationApi.refreshUrls(activeClip.value.numericId)
    activeClip.value.preview = preview
    toast('预览地址已刷新')
  } catch (err: any) {
    toast(err?.message || '刷新预览地址失败', { type: 'warn' })
  }
}

function togglePlay() {
  if (!activeClip.value || !activeClip.value.dur) return
  if (t.value >= activeClip.value.dur) t.value = 0
  playing.value = !playing.value
}

function closeDrawer() {
  drawerOpen.value = false
  playing.value = false
}

const columns = [
  { title: '序号', key: 'seq', width: 56, align: 'center' as const },
  { title: '编号 / 文件', key: 'file', ellipsis: true },
  { title: '所属场景', key: 'scene', ellipsis: true },
  { title: '时长 / 切片', key: 'dur', width: 126 },
  { title: '覆盖率', key: 'cov', width: 76, align: 'center' as const },
  { title: '任务结果', key: 'outcome', width: 86, align: 'center' as const },
  { title: '标注员', key: 'owner', width: 92, ellipsis: true },
  { title: '审核方式 / 审核员', key: 'review', ellipsis: true },
  { title: '通过时间', key: 'approved_at', width: 140, ellipsis: true },
  { title: '操作', key: 'act', width: 86, align: 'center' as const },
]

onMounted(async () => {
  timer = setInterval(() => {
    if (!playing.value || !activeClip.value || !activeClip.value.dur) return
    t.value = Math.min(activeClip.value.dur, +(t.value + 0.1 * speed.value).toFixed(2))
    if (t.value >= activeClip.value.dur) playing.value = false
  }, 100)
  if (!dict.items.length) dict.fetchAll().catch(() => {})
  await fetchList(true)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <PageHead v-if="!props.embedded" title="已审核数据" desc="全局查看所有审核通过及免检通过的标注数据，支持多视角与位姿轨迹回看">
    <span class="muted" style="font-size:12.5px">共 {{ stats.total }} 条已通过</span>
  </PageHead>

  <div class="card ap-card">
    <div class="ap-toolbar">
      <a-select v-model:value="sceneId" style="width:170px" :options="sceneOpts" aria-label="场景筛选" />
      <a-radio-group v-model:value="sampleFilter" button-style="solid" size="middle">
        <a-radio-button value="all">全部 ({{ items.length }})</a-radio-button>
        <a-radio-button value="reviewed">人工审核 ({{ stats.reviewed }})</a-radio-button>
        <a-radio-button value="exempt">免检通过 ({{ stats.exempt }})</a-radio-button>
      </a-radio-group>
      <div class="grow" />
      <a-input-search
        v-model:value="keyword"
        placeholder="搜索条目编号或文件名"
        style="width:240px"
        allow-clear
        @search="() => fetchList(true)"
      />
    </div>

    <a-table
      size="middle"
      row-key="id"
      :loading="loading"
      :columns="columns"
      :data-source="visibleItems"
      :pagination="{
        current: page,
        pageSize,
        total,
        showSizeChanger: true,
        showTotal: (n: number) => `共 ${n} 条`,
        onChange: (p: number, s: number) => {
          page = p
          pageSize = s
          fetchList()
        },
      }"
    >
      <template #bodyCell="{ column, record, index }">
        <template v-if="column.key === 'seq'">
          <span class="mono muted">{{ (page - 1) * pageSize + index + 1 }}</span>
        </template>
        <template v-else-if="column.key === 'file'">
          <div class="ap-file">
            <a class="mono" @click="openDetail(record)">{{ record.code }}</a>
            <span class="muted ap-ell" :title="record.file_name || ''">{{ record.file_name || '—' }}</span>
          </div>
        </template>
        <template v-else-if="column.key === 'scene'">
          <span>{{ record.scene_name || '—' }}</span>
        </template>
        <template v-else-if="column.key === 'dur'">
          <span class="mono">{{ record.duration_ms ? (record.duration_ms / 1000).toFixed(1) + 's' : '—' }}</span>
          <span class="muted"> · {{ record.segment_count ?? 0 }} 段</span>
        </template>
        <template v-else-if="column.key === 'cov'">
          <span class="mono">{{ record.coverage != null ? `${Math.round(record.coverage)}%` : '—' }}</span>
        </template>
        <template v-else-if="column.key === 'outcome'">
          <StatusBadge v-if="record.task_success === true" kind="good" text="成功" />
          <a-tooltip v-else-if="record.task_success === false" :title="record.task_failure_reason || '任务失败'">
            <span><StatusBadge kind="crit" text="失败" /></span>
          </a-tooltip>
          <span v-else class="muted">—</span>
        </template>
        <template v-else-if="column.key === 'owner'">
          <span>{{ record.owner_name || '—' }}</span>
        </template>
        <template v-else-if="column.key === 'review'">
          <div class="row" style="gap:6px;align-items:center">
            <StatusBadge
              :kind="record.sampled === false ? 'info' : 'good'"
              :text="record.status_label || (record.sampled === false ? '免检通过' : '已通过')"
            />
            <span v-if="record.sampled !== false && record.reviewer_name" class="muted" style="font-size:12px">
              {{ record.reviewer_name }}
            </span>
          </div>
        </template>
        <template v-else-if="column.key === 'approved_at'">
          <span class="mono muted">{{ fmtTime(record.approved_at || record.updated_at) }}</span>
        </template>
        <template v-else-if="column.key === 'act'">
          <a-button size="small" type="link" @click="openDetail(record)">查看回放</a-button>
        </template>
      </template>
      <template #emptyText>
        <EmptyState icon="inbox" title="暂无已审核数据" desc="标注提交并通过审核（或免检通过）的数据将汇总展示在此" />
      </template>
    </a-table>
  </div>

  <!-- 详情只读回放抽屉 -->
  <a-drawer
    :open="drawerOpen"
    :width="1040"
    placement="right"
    destroy-on-close
    @close="closeDrawer"
  >
    <template #title>
      <div v-if="activeClip" class="row" style="gap:8px;align-items:center">
        <span class="mono">{{ activeClip.id }} · {{ activeClip.file }}</span>
        <StatusBadge :kind="activeClip.sampled === false ? 'info' : 'good'" :text="activeClip.statusLabel || '已通过'" />
        <a-tooltip v-if="activeClip.taskSuccess === false" :title="activeClip.taskFailureReason || '任务失败'">
          <span><StatusBadge kind="crit" text="任务失败" /></span>
        </a-tooltip>
        <StatusBadge v-else-if="activeClip.taskSuccess === true" kind="good" text="任务成功" />
      </div>
      <span v-else>已审核数据回放</span>
    </template>

    <a-spin :spinning="detailLoading">
      <div v-if="activeClip" class="ap-drawer-body">
        <div class="ap-meta-grid">
          <div class="ap-meta-item"><span class="muted">场景</span><b>{{ activeClip.sceneName || activeClip.scen || '—' }}</b></div>
          <div class="ap-meta-item"><span class="muted">批次</span><b class="mono">{{ activeClip.batch || '—' }}</b></div>
          <div class="ap-meta-item"><span class="muted">时长 / 覆盖率</span><b class="mono">{{ activeClip.dur.toFixed(1) }}s · {{ coverage }}%</b></div>
          <div class="ap-meta-item"><span class="muted">标注员</span><b>{{ activeClip.owner || '—' }}</b></div>
          <div class="ap-meta-item"><span class="muted">审核员</span><b>{{ activeClip.sampled === false ? '免检通过' : (activeClip.reviewer || '—') }}</b></div>
          <div class="ap-meta-item"><span class="muted">通过时间</span><b class="mono">{{ fmtTime(activeApprovedAt) }}</b></div>
        </div>

        <div class="ap-playbar">
          <a-button size="small" type="primary" :disabled="!activeClip.dur" @click="togglePlay">
            <AppIcon :name="playing ? 'pause' : 'play'" size="sm" />{{ playing ? '暂停' : '播放' }}
          </a-button>
          <span class="mono num" style="font-size:12.5px">{{ fmtT(t) }} / {{ fmtT(activeClip.dur) }}</span>
          <a-select v-model:value="speed" size="small" style="width:72px" :options="[{ value: 0.5, label: '0.5×' }, { value: 1, label: '1×' }, { value: 2, label: '2×' }]" />
          <span class="grow" />
          <span class="muted" style="font-size:12px">共 {{ sortedSegs.length }} 个子任务切片</span>
        </div>

        <VideoWall :clip="activeClip" :t="t" :playing="playing" :speed="speed" :loading="detailLoading" @refresh="refreshPreview" />

        <SliceTimeline v-model:t="t" :clip="activeClip" :selected="sel" :editable="false" @select="sel = $event" />

        <EpisodeWorld3D
          v-if="activeClip.preview?.has_signals"
          style="min-height:320px"
          :signals="signals"
          :current-ms="t * 1000"
          :loading="signalsLoading"
        />

        <div>
          <div style="font-weight:600;font-size:13px;margin-bottom:8px">子任务切片明细 ({{ sortedSegs.length }})</div>
          <table class="stbl">
            <thead>
              <tr>
                <th style="width:26px" />
                <th>子任务名称</th>
                <th style="width:110px">开始 (s)</th>
                <th style="width:110px">结束 (s)</th>
                <th style="width:80px">时长</th>
                <th style="width:80px">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in sortedSegs" :key="s.id" :class="{ sel: sel === s.id }" @click="sel = s.id">
                <td><i class="dot" :style="{ background: colorOf(activeClip.scen, s.n) }" /></td>
                <td>{{ s.n }}</td>
                <td class="mono">{{ s.s.toFixed(1) }}</td>
                <td class="mono">{{ s.e.toFixed(1) }}</td>
                <td class="mono muted">{{ (s.e - s.s).toFixed(1) }} s</td>
                <td><a-button size="small" type="text" @click.stop="t = s.s">定位</a-button></td>
              </tr>
              <tr v-if="!sortedSegs.length">
                <td colspan="6" class="muted" style="text-align:center;padding:18px">暂无切片</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </a-spin>
  </a-drawer>
</template>

<style scoped>
.ap-card { padding: 14px 16px; }
.ap-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
.ap-file { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ap-ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; font-size: 12.5px; }
.ap-drawer-body { display: flex; flex-direction: column; gap: 12px; }
.ap-meta-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; }
.ap-meta-item { padding: 8px 10px; border-radius: 6px; border: 1px solid var(--line); background: var(--surface-2); display: flex; flex-direction: column; gap: 3px; font-size: 12px; min-width: 0; }
.ap-meta-item b { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-playbar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface-2); }
.stbl { width: 100%; border-collapse: collapse; font-size: 13px; }
.stbl th { text-align: left; font-weight: 500; color: var(--muted); padding: 8px; border-bottom: 1px solid var(--line); background: var(--surface-2); }
.stbl td { padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.stbl tr.sel td { background: var(--accent-soft); }
.dot { display: block; width: 10px; height: 10px; border-radius: 3px; }
@media (max-width: 900px) { .ap-meta-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
</style>
