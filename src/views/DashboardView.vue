<script setup lang="ts">
/**
 * 数据看板（DashboardView）
 * - 已直接对接现有真实接口：episodesApi / importsApi / datasetsApi / pipelineStore / annotateStore / reviewStore / devicesStore / dictStore
 * - 预留后端聚合扩展接口（可选）：GET /api/v1/dashboard/overview?range=today|7d|30d
 *   返回 { total_bytes?: number, today_episodes?: number, storage_used_pct?: number, scene_counts?: Record<number, number> } 即可自动增强展示
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import EmptyState from '@/components/EmptyState.vue'
import PageHead from '@/components/PageHead.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import BatchStateBadge from '@/components/pipeline/BatchStateBadge.vue'
import BatchTrack from '@/components/pipeline/BatchTrack.vue'
import { api, episodesApi, importsApi, type EpisodeListItem } from '@/api'
import { STAGES, type PageKey } from '@/constants'
import { useDevices } from '@/stores/devices'
import { useDict } from '@/stores/dict'
import { usePipeline, type Batch } from '@/stores/pipeline'
import { useReview } from '@/stores/review'
import { useSession } from '@/stores/session'
import { fmt } from '@/utils'

const router = useRouter()
const session = useSession()
const pipeline = usePipeline()
const review = useReview()
const devices = useDevices()
const dict = useDict()

const sampleEpisodes = ref<EpisodeListItem[]>([])
const pendingImportCount = ref(0)
const extOverview = ref<{ scene_counts?: Record<string, number> } | null>(null)

function go(p: PageKey, query?: Record<string, string>) {
  if (session.allowed(p)) router.push(query ? { name: p, query } : { name: p })
}

function fmtBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes < 1024 * 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
  return `${(bytes / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`
}

async function loadDashboard() {
  const jobs: Promise<unknown>[] = []

  jobs.push(
    api
      .get<any>('/dashboard/overview')
      .then((res) => {
        if (res && typeof res === 'object') extOverview.value = res
      })
      .catch(() => {
        extOverview.value = null
      })
  )

  if (!dict.scenes.length) {
    jobs.push(dict.fetchAll().catch(() => {}))
  }
  if (session.allowed('tasks')) {
    jobs.push(
      episodesApi
        .list({ page: 1, size: 50 })
        .then((res) => {
          sampleEpisodes.value = Array.isArray(res?.items) ? res.items : []
        })
        .catch(() => {})
    )
    jobs.push(
      importsApi
        .list({ page: 1, size: 1, status: 'validated' })
        .then((res) => {
          pendingImportCount.value = res?.total ?? 0
        })
        .catch(() => {})
    )
  }
  if (session.allowed('pipeline')) {
    jobs.push(pipeline.refreshAll(undefined, true).catch(() => {}))
  }
  if (session.allowed('review')) {
    jobs.push(review.fetchSummary().catch(() => {}))
  }
  if (session.allowed('devices')) {
    jobs.push(devices.fetchAll().catch(() => {}))
  }

  await Promise.allSettled(jobs)
}

onMounted(() => {
  loadDashboard()
})

const revPending = computed(() => {
  const s = review.summary
  if (!s) return null
  return (s.pool ?? 0) + (s.mine ?? 0)
})
const failedBatches = computed(() => pipeline.failedCount())
const deviceFault = computed(() => devices.list.filter((d) => d.st === 'fault').length)
const deviceUncal = computed(() => devices.list.filter((d) => d.st === 'online' && !d.calib).length)

/* 场景入库分布（基于真实场景字典 + 批次/采集记录聚合） */
const sceneDist = computed(() => {
  const map = new Map<string, { name: string; count: number; bytes: number }>()
  for (const s of dict.scenes) {
    const label = s.short_name || s.name
    map.set(label, { name: label, count: extOverview.value?.scene_counts?.[String(s.id)] ?? 0, bytes: 0 })
  }
  if (!extOverview.value?.scene_counts) {
    if (pipeline.batches.length) {
      for (const b of pipeline.batches) {
        const key = b.sceneName || '未分类场景'
        const cur = map.get(key) || { name: key, count: 0, bytes: 0 }
        cur.count += b.count || 0
        map.set(key, cur)
      }
    } else {
      for (const ep of sampleEpisodes.value) {
        const key = ep.scene_name || '未分类场景'
        const cur = map.get(key) || { name: key, count: 0, bytes: 0 }
        cur.count += 1
        cur.bytes += ep.size_bytes || 0
        map.set(key, cur)
      }
    }
  }
  const rows = Array.from(map.values()).sort((a, b) => b.count - a.count)
  const max = Math.max(1, ...rows.map((r) => r.count))
  return rows.slice(0, 6).map((r) => ({ ...r, pct: Math.round((r.count / max) * 100) }))
})

/* 真实待处置事项汇总 */
interface TodoNotice {
  key: string
  level: 'crit' | 'warn' | 'info'
  title: string
  desc: string
  route: PageKey
  query?: Record<string, string>
  btnText: string
}
const actionNotices = computed<TodoNotice[]>(() => {
  const list: TodoNotice[] = []
  if (failedBatches.value > 0 && session.allowed('pipeline')) {
    list.push({
      key: 'pipe-fail',
      level: 'crit',
      title: `${failedBatches.value} 个流水线批次处理异常`,
      desc: `共涉及 ${pipeline.overview?.failed_episodes ?? 0} 条失败数据，建议排查日志或重试`,
      route: 'pipeline',
      btnText: '去处理',
    })
  }
  if (deviceFault.value > 0 && session.allowed('devices')) {
    list.push({
      key: 'dev-fault',
      level: 'crit',
      title: `${deviceFault.value} 台采集设备处于故障状态`,
      desc: '可能影响对应工位采集任务，请及时检修或替换',
      route: 'devices',
      btnText: '查看设备',
    })
  }
  if (pendingImportCount.value > 0 && session.allowed('tasks')) {
    list.push({
      key: 'imp-wait',
      level: 'warn',
      title: `${pendingImportCount.value} 个导入任务已完成校验待确认`,
      desc: '确认入库后将自动创建批次进入流水线与标注池',
      route: 'tasks',
      query: { tab: 'imports' },
      btnText: '去确认',
    })
  }
  if (deviceUncal.value > 0 && session.allowed('devices')) {
    list.push({
      key: 'dev-uncal',
      level: 'warn',
      title: `${deviceUncal.value} 台在线设备尚未完成标定`,
      desc: '采集前需完成内参/外参标定以保障多模态空间对齐',
      route: 'devices',
      btnText: '去标定',
    })
  }
  if ((revPending.value ?? 0) > 0 && session.allowed('review')) {
    list.push({
      key: 'rev-todo',
      level: 'info',
      title: `待审池与名下共有 ${revPending.value} 条标注待质检`,
      desc: `今日已完成审核 ${review.summary?.done_today ?? 0} 条`,
      route: 'review',
      btnText: '去审核',
    })
  }
  return list
})

const recentBatches = computed<Batch[]>(() => pipeline.batches.slice(0, 5))

const batchCols = [
  { title: '批次编号', key: 'id', width: 155, ellipsis: true },
  { title: '来源 / 场景', key: 'scene', ellipsis: true },
  { title: '规模', key: 'size', width: 155, align: 'right' as const },
  { title: '阶段进度', key: 'trk', width: 240, align: 'center' as const },
  { title: '状态', key: 'state', width: 120, align: 'center' as const },
  { title: '更新时间', key: 'updated', width: 165 },
]
</script>

<template>
  <PageHead title="数据看板" />

  <!-- 第一排：6 阶段数据处理管线 -->
  <div v-if="session.allowed('pipeline')" class="card">
    <div class="card-head">
      <div><h2>数据处理管线</h2></div>
      <a-button type="text" size="small" @click="go('pipeline')">
        查看流水线 <AppIcon name="right" size="sm" />
      </a-button>
    </div>
    <div class="card-body">
      <div class="pipe">
        <button
          v-for="(s, i) in STAGES"
          :key="s"
          type="button"
          class="pipe-stage"
          :class="{ fail: pipeline.stageFailed(i) }"
          @click="go('pipeline')"
        >
          <div class="row between" style="margin-bottom:4px">
            <span class="l">{{ pipeline.overview?.stages?.find((x) => x.stage === i)?.name || s }}</span>
            <StatusBadge v-if="pipeline.stageFailed(i)" kind="crit" text="异常" />
          </div>
          <div class="n num">{{ fmt(pipeline.countAtStage(i)) }}</div>
        </button>
      </div>
    </div>
  </div>

  <!-- 第三排：场景入库分布 + 待处置事项 -->
  <div class="grid g-main">
    <div class="card">
      <div class="card-head">
        <div><h2>场景数据分布</h2></div>
        <a-button v-if="session.allowed('dict')" type="text" size="small" @click="go('dict')">
          场景与字典 <AppIcon name="right" size="sm" />
        </a-button>
      </div>
      <div class="card-body">
        <div v-if="sceneDist.length && sceneDist.some((x) => x.count > 0)" class="db-scenes">
          <div v-for="sc in sceneDist" :key="sc.name" class="db-scene-row">
            <div class="row between" style="margin-bottom:6px">
              <span style="font-weight:500">{{ sc.name }}</span>
              <span class="num muted" style="font-size:12.5px">
                <b style="color:var(--text)">{{ fmt(sc.count) }}</b> 条
                <template v-if="sc.bytes > 0"> · {{ fmtBytes(sc.bytes) }}</template>
              </span>
            </div>
            <div class="progress">
              <i :style="{ width: `${Math.max(sc.count > 0 ? 4 : 0, sc.pct)}%` }" />
            </div>
          </div>
        </div>
        <EmptyState
          v-else
          icon="layers"
          title="暂无场景统计数据"
        />
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>待处置事项</h2></div>
        <StatusBadge :kind="actionNotices.length ? 'warn' : 'good'" :text="actionNotices.length ? `${actionNotices.length} 项待跟进` : '运行正常'" />
      </div>
      <div class="card-body">
        <div v-if="actionNotices.length" class="list-i">
          <div v-for="item in actionNotices" :key="item.key" class="li">
            <span class="alert-ico" :class="item.level">
              <AppIcon :name="item.level === 'info' ? 'info' : 'alert'" size="sm" />
            </span>
            <span class="grow">
              <span class="tt" style="display:block">{{ item.title }}</span>
              <span class="ss">{{ item.desc }}</span>
            </span>
            <a-button size="small" @click="go(item.route, item.query)">{{ item.btnText }}</a-button>
          </div>
        </div>
        <EmptyState
          v-else
          icon="check"
          title="全链路运行正常"
        />
      </div>
    </div>
  </div>

  <!-- 第四排：最近流水线批次 -->
  <div v-if="session.allowed('pipeline')" class="card">
    <div class="card-head">
      <div><h2>最近处理批次</h2></div>
      <a-button type="text" size="small" @click="go('pipeline')">
        全部批次 <AppIcon name="right" size="sm" />
      </a-button>
    </div>
    <a-table
      v-if="recentBatches.length || pipeline.loadingBatches"
      size="middle"
      row-key="numericId"
      :loading="pipeline.loadingBatches"
      :columns="batchCols"
      :data-source="recentBatches"
      :pagination="false"
      :custom-row="() => ({ class: 'row-click', onClick: () => go('pipeline') })"
    >
      <template #bodyCell="{ column, record }">
        <span v-if="column.key === 'id'" class="mono">{{ (record as Batch).id }}</span>
        <div v-else-if="column.key === 'scene'" class="cell-main">
          <span>{{ (record as Batch).sceneName }}</span>
          <small v-if="(record as Batch).task && (record as Batch).task !== '-'" class="mono">{{ (record as Batch).task }}</small>
        </div>
        <span v-else-if="column.key === 'size'" class="num">{{ (record as Batch).count }} 条 · {{ (record as Batch).sizeText }}</span>
        <template v-else-if="column.key === 'trk'">
          <BatchTrack :b="record as Batch" />
          <div class="muted" style="font-size:11.5px;margin-top:4px">{{ (record as Batch).stageName }}</div>
        </template>
        <BatchStateBadge v-else-if="column.key === 'state'" :b="record as Batch" />
        <span v-else-if="column.key === 'updated'" class="mono muted">{{ (record as Batch).updatedAt || (record as Batch).createdAt || '—' }}</span>
      </template>
    </a-table>
    <div v-else class="card-body">
      <EmptyState icon="inbox" title="暂无流水线批次" />
    </div>
  </div>
</template>

<style scoped>
.kpi:disabled {
  cursor: default;
}
.db-scenes {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.db-scene-row {
  padding: 2px 0;
}
</style>
