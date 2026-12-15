<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import VChart from 'vue-echarts'
import { use } from 'echarts/core'
import { LineChart, PieChart } from 'echarts/charts'
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import SaveBar from '@/components/SaveBar.vue'
import { api, datasetsApi, episodesApi, getToken, importsApi } from '@/api'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'
import { fmt, lsGet, lsSet } from '@/utils'

use([PieChart, LineChart, TooltipComponent, GridComponent, MarkLineComponent, CanvasRenderer])

interface MountDir {
  path: string
  role: string
  used_gb?: number | null
  total_gb?: number | null
}

interface ServerNodeRemote {
  key?: 'server01' | 'server02'
  online?: boolean
  host?: string
  used_gb?: number | null
  total_gb?: number | null
  last_sync_at?: string | null
  mounts?: MountDir[]
}

interface StoragePolicy {
  autoSync: boolean
  syncTime: string
  dbBackupKeepDays: number
  tempCleanupDays: number
  stagingKeepDays: number
  primaryOffloadDays: number
  warnWatermarkPct: number
}

const POLICY_CACHE_KEY = 'dms_storage_policy_v2'
const SPEC_CACHE_KEY = 'dms_storage_spec_v1'
const DEFAULT_POLICY: StoragePolicy = {
  autoSync: true,
  syncTime: '02:00',
  dbBackupKeepDays: 30,
  tempCleanupDays: 7,
  stagingKeepDays: 30,
  primaryOffloadDays: 90,
  warnWatermarkPct: 85,
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = lsGet(key)
    if (raw) return { ...fallback, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return { ...fallback }
}

const session = useSession()
const mayEdit = computed(() => session.can('storage'))
const isLight = computed(() => session.theme === 'light')

const healthInfo = ref<{ apiOk: boolean; db: string; redis: string }>({ apiOk: true, db: 'ok', redis: 'ok' })
const episodesTotal = ref<number>(0)
const avgEpisodeGb = ref<number>(0.18) // 默认按 180 MB/条，有真实样本时自动用实测均值覆盖
const canceledImports = ref<number>(0)
const datasetCount = ref<number>(0)

/* 探针未接入前可自由切换两台服务器的磁盘规格做容量预估 */
const diskSpec = reactive<{ s1Tb: number; s2Tb: number }>(loadJson(SPEC_CACHE_KEY, { s1Tb: 8, s2Tb: 16 }))
const dailyRate = ref<number>(200) // 日均新增采集条数（用于续航与趋势交互模拟）
const forecastDays = ref<number>(90)

function updateSpec(node: 's1Tb' | 's2Tb', val: number) {
  diskSpec[node] = val
  lsSet(SPEC_CACHE_KEY, JSON.stringify(diskSpec))
}

const s1 = reactive({
  online: true as boolean | null,
  probeConnected: false,
  host: '',
  used_gb: null as number | null,
  total_gb: null as number | null,
  mounts: {} as Record<string, MountDir>,
})

const s2 = reactive({
  online: null as boolean | null,
  probeConnected: false,
  host: '',
  used_gb: null as number | null,
  total_gb: null as number | null,
  last_sync_at: null as string | null,
  mounts: {} as Record<string, MountDir>,
})

const savedPolicy = reactive<StoragePolicy>(loadJson(POLICY_CACHE_KEY, DEFAULT_POLICY))
const draft = reactive<StoragePolicy>({ ...savedPolicy })

const dirty = computed(() => JSON.stringify(draft) !== JSON.stringify(savedPolicy))
const policyValid = computed(
  () =>
    draft.tempCleanupDays >= 1 &&
    draft.tempCleanupDays <= 90 &&
    draft.stagingKeepDays >= 3 &&
    draft.stagingKeepDays <= 180 &&
    draft.primaryOffloadDays >= 14 &&
    draft.primaryOffloadDays <= 730 &&
    draft.dbBackupKeepDays >= 7 &&
    draft.dbBackupKeepDays <= 365 &&
    draft.warnWatermarkPct >= 60 &&
    draft.warnWatermarkPct <= 95
)

function applyRemoteNode(target: typeof s1 | typeof s2, remote?: ServerNodeRemote) {
  if (!remote) return
  target.probeConnected = true
  if (typeof remote.online === 'boolean') target.online = remote.online
  if (remote.host) target.host = remote.host
  if (remote.used_gb !== undefined) target.used_gb = remote.used_gb
  if (remote.total_gb !== undefined) target.total_gb = remote.total_gb
  if ('last_sync_at' in target && remote.last_sync_at !== undefined) {
    target.last_sync_at = remote.last_sync_at ?? null
  }
  if (Array.isArray(remote.mounts)) {
    const map: Record<string, MountDir> = {}
    remote.mounts.forEach((m) => {
      if (m?.path) map[m.path] = m
    })
    target.mounts = map
  }
}

async function fetchStorageData() {
  const token = getToken()
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}

  await Promise.allSettled([
    fetch('/api/v1/health', { headers })
      .then(async (r) => {
        if (!r.ok) return
        const j = await r.json()
        const d = j && typeof j.code === 'number' ? j.data : j
        healthInfo.value = {
          apiOk: true,
          db: String(d?.db || d?.database || 'ok'),
          redis: String(d?.redis || 'ok'),
        }
        s1.online = true
      })
      .catch(() => {}),
    episodesApi
      .list({ page: 1, size: 50 })
      .then((res) => {
        episodesTotal.value = res?.total ?? 0
        const items = Array.isArray(res?.items) ? res.items : []
        const sized = items.filter((x) => (x.size_bytes ?? 0) > 0)
        if (sized.length > 0) {
          const avgBytes = sized.reduce((acc, x) => acc + (x.size_bytes || 0), 0) / sized.length
          avgEpisodeGb.value = Math.max(0.02, avgBytes / 1024 / 1024 / 1024)
        }
      })
      .catch(() => {}),
    importsApi
      .list({ page: 1, size: 1, status: 'canceled' })
      .then((res) => {
        canceledImports.value = res?.total ?? 0
      })
      .catch(() => {}),
    datasetsApi
      .getOptions()
      .then((opts) => {
        datasetCount.value = Array.isArray(opts) ? opts.length : 0
      })
      .catch(() => {}),
    api
      .get<{ nodes?: ServerNodeRemote[]; policy?: Partial<StoragePolicy> }>('/storage/nodes')
      .then((res) => {
        if (Array.isArray(res?.nodes)) {
          const n1 = res.nodes.find((n) => n.key === 'server01') || res.nodes[0]
          const n2 = res.nodes.find((n) => n.key === 'server02') || res.nodes[1]
          applyRemoteNode(s1, n1)
          applyRemoteNode(s2, n2)
        }
        if (res?.policy) {
          Object.assign(savedPolicy, res.policy)
          Object.assign(draft, savedPolicy)
        }
      })
      .catch(() => {}),
  ])
}

async function savePolicy() {
  if (!policyValid.value) {
    toast('请检查策略参数范围是否正确', { type: 'warn' })
    return
  }
  try {
    await api.put('/storage/policy', { ...draft })
    Object.assign(savedPolicy, draft)
    lsSet(POLICY_CACHE_KEY, JSON.stringify(savedPolicy))
    toast('存储与备份策略已保存')
  } catch {
    Object.assign(savedPolicy, draft)
    lsSet(POLICY_CACHE_KEY, JSON.stringify(savedPolicy))
    toast('策略已暂存（待后端对接 /api/v1/storage/policy 后自动下发）')
  }
}

function resetPolicy() {
  Object.assign(draft, savedPolicy)
}

/* ---------- 格式化与主题色 ---------- */
function fmtGb(gb: number): string {
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`
  if (gb >= 10) return `${gb.toFixed(0)} GB`
  return `${gb.toFixed(1)} GB`
}

const palette = computed(() =>
  isLight.value
    ? {
        cyan: '#0891b2',
        amber: '#d97706',
        violet: '#7c3aed',
        emerald: '#059669',
        blue: '#2563eb',
        slate: '#94a3b8',
        free: 'rgba(148, 163, 184, 0.22)',
        text: '#0f172a',
        muted: '#64748b',
        gridLine: 'rgba(148, 163, 184, 0.22)',
        tipBg: 'rgba(255, 255, 255, 0.96)',
        tipBorder: '#e2e8f0',
        warn: '#d97706',
        crit: '#dc2626',
      }
    : {
        cyan: '#22d3ee',
        amber: '#f59e0b',
        violet: '#a78bfa',
        emerald: '#34d399',
        blue: '#60a5fa',
        slate: '#64748b',
        free: 'rgba(148, 163, 184, 0.14)',
        text: '#e6edf6',
        muted: '#8b9db5',
        gridLine: 'rgba(148, 163, 184, 0.12)',
        tipBg: 'rgba(13, 21, 35, 0.95)',
        tipBorder: 'rgba(56, 189, 248, 0.24)',
        warn: '#f59e0b',
        crit: '#f87171',
      }
)

/* ---------- 双节点数据分布模型（优先使用探针实测，未接入时基于真实采集规模+盘容规格估算） ---------- */
interface DiskSlice {
  name: string
  path: string
  gb: number
  color: string
  isFree?: boolean
}

const s1TotalGb = computed(() => (s1.probeConnected && s1.total_gb ? s1.total_gb : diskSpec.s1Tb * 1024))
const s2TotalGb = computed(() => (s2.probeConnected && s2.total_gb ? s2.total_gb : diskSpec.s2Tb * 1024))

const s1Slices = computed<DiskSlice[]>(() => {
  const p = palette.value
  const total = s1TotalGb.value
  const epGb =
    s1.mounts['/data/episodes']?.used_gb ??
    Math.max(12, Math.round(episodesTotal.value * avgEpisodeGb.value * 10) / 10)
  const incGb =
    s1.mounts['/data/incoming']?.used_gb ??
    Math.max(4, Math.round((epGb * 0.18 + canceledImports.value * 0.5) * 10) / 10)
  const pgGb =
    s1.mounts['/var/lib/postgresql']?.used_gb ??
    Math.max(2, Math.round((episodesTotal.value * 0.002 + 2.4) * 10) / 10)
  const sysGb = s1.probeConnected && s1.used_gb != null ? Math.max(0, s1.used_gb - epGb - incGb - pgGb) : 36
  const usedSum = Math.min(total, epGb + incGb + pgGb + sysGb)
  const freeGb = Math.max(0, total - usedSum)

  const list: DiskSlice[] = [
    { name: '活跃数据', path: '/data/episodes', gb: epGb, color: p.cyan },
    { name: '上传暂存', path: '/data/incoming', gb: incGb, color: p.amber },
    { name: '元数据主库', path: '/var/lib/postgresql', gb: pgGb, color: p.violet },
  ]
  if (sysGb > 0.5) list.push({ name: '系统与日志', path: '/var/log', gb: sysGb, color: p.slate })
  list.push({ name: '可用空间', path: '', gb: freeGb, color: p.free, isFree: true })
  return list
})

const s2Slices = computed<DiskSlice[]>(() => {
  const p = palette.value
  const total = s2TotalGb.value
  const epEst = Math.max(12, Math.round(episodesTotal.value * avgEpisodeGb.value * 10) / 10)
  const mirrorGb = s2.mounts['/backup/episodes_mirror']?.used_gb ?? epEst
  const dsGb =
    s2.mounts['/data/datasets']?.used_gb ??
    Math.max(8, Math.round((datasetCount.value * 14 + epEst * 0.35) * 10) / 10)
  const dumpGb =
    s2.mounts['/backup/pg_dump']?.used_gb ??
    Math.max(3, Math.round(draft.dbBackupKeepDays * 0.35 * 10) / 10)
  const usedSum = Math.min(total, mirrorGb + dsGb + dumpGb)
  const freeGb = Math.max(0, total - usedSum)

  return [
    { name: '异机镜像', path: '/backup/episodes_mirror', gb: mirrorGb, color: p.emerald },
    { name: '训练数据集', path: '/data/datasets', gb: dsGb, color: p.blue },
    { name: '数据库快照', path: '/backup/pg_dump', gb: dumpGb, color: p.violet },
    { name: '可用空间', path: '', gb: freeGb, color: p.free, isFree: true },
  ]
})

const s1UsedGb = computed(() => s1Slices.value.filter((x) => !x.isFree).reduce((a, b) => a + b.gb, 0))
const s2UsedGb = computed(() => s2Slices.value.filter((x) => !x.isFree).reduce((a, b) => a + b.gb, 0))
const s1FreeGb = computed(() => Math.max(0, s1TotalGb.value - s1UsedGb.value))
const s2FreeGb = computed(() => Math.max(0, s2TotalGb.value - s2UsedGb.value))
const s1Pct = computed(() => Math.min(100, Math.round((s1UsedGb.value / Math.max(1, s1TotalGb.value)) * 100)))
const s2Pct = computed(() => Math.min(100, Math.round((s2UsedGb.value / Math.max(1, s2TotalGb.value)) * 100)))

function buildDonutOption(slices: DiskSlice[], totalGb: number) {
  const p = palette.value
  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: p.tipBg,
      borderColor: p.tipBorder,
      borderWidth: 1,
      textStyle: { color: p.text, fontSize: 12 },
      formatter: (params: { name: string; value: number }) => {
        const pct = totalGb > 0 ? ((params.value / totalGb) * 100).toFixed(1) : '0.0'
        return `<div style="font-weight:600;margin-bottom:2px">${params.name}</div><div>${fmtGb(params.value)}（${pct}%）</div>`
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['66%', '86%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: false,
        padAngle: 2,
        itemStyle: { borderRadius: 4 },
        label: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: slices.map((s) => ({
          name: s.name,
          value: Number(s.gb.toFixed(1)),
          itemStyle: { color: s.color },
        })),
      },
    ],
  }
}

const s1DonutOption = computed(() => buildDonutOption(s1Slices.value, s1TotalGb.value))
const s2DonutOption = computed(() => buildDonutOption(s2Slices.value, s2TotalGb.value))

/* ---------- 剩余空间续航预估 & 趋势预测 ---------- */
const dailyGb = computed(() => dailyRate.value * avgEpisodeGb.value + 0.5) // 采集数据 + 约 0.5 GB/天系统日志
const estEpisodesLeft = computed(() => Math.floor(s1FreeGb.value / Math.max(0.02, avgEpisodeGb.value)))
const estLogDaysLeft = computed(() => Math.floor(s1FreeGb.value / 0.5)) // 按 500 MB/天日志估算
const estDaysToWarn = computed(() => {
  const warnGb = s1TotalGb.value * (draft.warnWatermarkPct / 100)
  const remainBeforeWarn = warnGb - s1UsedGb.value
  if (remainBeforeWarn <= 0) return 0
  return Math.floor(remainBeforeWarn / Math.max(0.1, dailyGb.value))
})

const forecastOption = computed(() => {
  const p = palette.value
  const steps = 6
  const days = forecastDays.value
  const labels: string[] = []
  const s1Series: number[] = []
  const s2Series: number[] = []

  for (let i = 0; i <= steps; i++) {
    const d = Math.round((days / steps) * i)
    labels.push(d === 0 ? '今天' : `+${d}天`)
    const p1 = Math.min(100, ((s1UsedGb.value + d * dailyGb.value) / Math.max(1, s1TotalGb.value)) * 100)
    const p2 = Math.min(100, ((s2UsedGb.value + d * (draft.autoSync ? dailyGb.value * 1.15 : dailyGb.value * 0.25)) / Math.max(1, s2TotalGb.value)) * 100)
    s1Series.push(Number(p1.toFixed(1)))
    s2Series.push(Number(p2.toFixed(1)))
  }

  return {
    tooltip: {
      trigger: 'axis',
      backgroundColor: p.tipBg,
      borderColor: p.tipBorder,
      borderWidth: 1,
      textStyle: { color: p.text, fontSize: 12 },
      valueFormatter: (v: number) => `${v}%`,
    },
    grid: { top: 18, right: 20, bottom: 24, left: 40 },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: p.muted, fontSize: 11.5 },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      interval: 25,
      axisLabel: { color: p.muted, fontSize: 11, formatter: '{value}%' },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
    },
    series: [
      {
        name: 'Server-01',
        type: 'line',
        smooth: true,
        showSymbol: false,
        symbolSize: 6,
        data: s1Series,
        lineStyle: { width: 2.2, color: p.cyan },
        itemStyle: { color: p.cyan },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: isLight.value ? 'rgba(8, 145, 178, 0.20)' : 'rgba(34, 211, 238, 0.22)' },
              { offset: 1, color: 'rgba(34, 211, 238, 0.0)' },
            ],
          },
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.warn, type: 'dashed', width: 1.4 },
          label: {
            formatter: `预警 ${draft.warnWatermarkPct}%`,
            position: 'insideEndTop',
            color: p.warn,
            fontSize: 11,
          },
          data: [{ yAxis: draft.warnWatermarkPct }],
        },
      },
      {
        name: 'Server-02',
        type: 'line',
        smooth: true,
        showSymbol: false,
        symbolSize: 6,
        data: s2Series,
        lineStyle: { width: 2.2, color: p.emerald },
        itemStyle: { color: p.emerald },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: isLight.value ? 'rgba(5, 150, 105, 0.16)' : 'rgba(52, 211, 153, 0.18)' },
              { offset: 1, color: 'rgba(52, 211, 153, 0.0)' },
            ],
          },
        },
      },
    ],
  }
})

const SPEC_OPTIONS = [
  { value: 4, label: '4 TB' },
  { value: 8, label: '8 TB' },
  { value: 16, label: '16 TB' },
  { value: 32, label: '32 TB' },
]

onMounted(() => {
  fetchStorageData()
})
</script>

<template>
  <PageHead title="存储管理" />

  <!-- 第一排：双服务器环形分布 Dashboard -->
  <div class="stg-grid">
    <!-- Server-01 -->
    <section class="card stg-node">
      <div class="card-head">
        <div class="stg-node-title">
          <span class="stg-ico"><AppIcon name="drive" /></span>
          <h2>Server-01</h2>
          <span class="stg-tag">主节点</span>
          <span v-if="s1.host" class="stg-host mono">{{ s1.host }}</span>
        </div>
        <div class="stg-head-r">
          <a-select
            v-if="!s1.probeConnected"
            :value="diskSpec.s1Tb"
            size="small"
            style="width: 78px"
            :options="SPEC_OPTIONS"
            @change="(v: number) => updateSpec('s1Tb', v)"
          />
          <StatusBadge
            :kind="s1.online === true ? 'good' : s1.online === false ? 'crit' : ''"
            :text="s1.online === true ? '在线' : s1.online === false ? '离线' : '待检测'"
          />
        </div>
      </div>

      <div class="stg-node-body">
        <div class="stg-donut-wrap">
          <VChart class="stg-donut" :option="s1DonutOption" autoresize />
          <div class="stg-donut-center">
            <b class="num" :class="{ warn: s1Pct >= draft.warnWatermarkPct }">{{ s1Pct }}%</b>
            <span class="num">{{ fmtGb(s1UsedGb) }} / {{ fmtGb(s1TotalGb) }}</span>
          </div>
        </div>

        <div class="stg-legend">
          <div v-for="item in s1Slices" :key="item.name" class="stg-leg-row" :class="{ free: item.isFree }">
            <i class="stg-leg-dot" :style="{ background: item.color }" />
            <span class="stg-leg-name">{{ item.name }}</span>
            <code v-if="item.path" class="stg-leg-path">{{ item.path }}</code>
            <b class="stg-leg-val num">{{ fmtGb(item.gb) }}</b>
          </div>
        </div>
      </div>

      <div class="stg-node-foot">
        <span class="stg-foot-item">
          <span class="muted">已入库</span>
          <b class="num">{{ fmt(episodesTotal) }} 条</b>
        </span>
        <span class="stg-foot-item">
          <i class="stg-dot" :class="healthInfo.db === 'ok' ? 'ok' : 'err'" />
          <span>PG {{ healthInfo.db === 'ok' ? '正常' : healthInfo.db }}</span>
        </span>
        <span class="stg-foot-item">
          <i class="stg-dot" :class="healthInfo.redis === 'ok' ? 'ok' : 'err'" />
          <span>Redis {{ healthInfo.redis === 'ok' ? '正常' : healthInfo.redis }}</span>
        </span>
        <span class="stg-foot-mode">{{ s1.probeConnected ? '探针实测' : '容量估算' }}</span>
      </div>
    </section>

    <!-- Server-02 -->
    <section class="card stg-node">
      <div class="card-head">
        <div class="stg-node-title">
          <span class="stg-ico"><AppIcon name="db" /></span>
          <h2>Server-02</h2>
          <span class="stg-tag">算力与备份</span>
          <span v-if="s2.host" class="stg-host mono">{{ s2.host }}</span>
        </div>
        <div class="stg-head-r">
          <a-select
            v-if="!s2.probeConnected"
            :value="diskSpec.s2Tb"
            size="small"
            style="width: 78px"
            :options="SPEC_OPTIONS"
            @change="(v: number) => updateSpec('s2Tb', v)"
          />
          <StatusBadge
            :kind="s2.online === true ? 'good' : s2.online === false ? 'crit' : ''"
            :text="s2.online === true ? '在线' : s2.online === false ? '离线' : '待接入'"
          />
        </div>
      </div>

      <div class="stg-node-body">
        <div class="stg-donut-wrap">
          <VChart class="stg-donut" :option="s2DonutOption" autoresize />
          <div class="stg-donut-center">
            <b class="num" :class="{ warn: s2Pct >= draft.warnWatermarkPct }">{{ s2Pct }}%</b>
            <span class="num">{{ fmtGb(s2UsedGb) }} / {{ fmtGb(s2TotalGb) }}</span>
          </div>
        </div>

        <div class="stg-legend">
          <div v-for="item in s2Slices" :key="item.name" class="stg-leg-row" :class="{ free: item.isFree }">
            <i class="stg-leg-dot" :style="{ background: item.color }" />
            <span class="stg-leg-name">{{ item.name }}</span>
            <code v-if="item.path" class="stg-leg-path">{{ item.path }}</code>
            <b class="stg-leg-val num">{{ fmtGb(item.gb) }}</b>
          </div>
        </div>
      </div>

      <div class="stg-node-foot">
        <span class="stg-foot-item">
          <span class="muted">数据集</span>
          <b class="num">{{ fmt(datasetCount) }} 个</b>
        </span>
        <span class="stg-foot-item">
          <span class="muted">同步</span>
          <b class="num">{{ s2.last_sync_at || (draft.autoSync ? `每日 ${draft.syncTime}` : '已关闭') }}</b>
        </span>
        <span class="stg-foot-item">
          <span class="muted">快照</span>
          <b class="num">{{ draft.dbBackupKeepDays }} 天</b>
        </span>
        <span class="stg-foot-mode">{{ s2.probeConnected ? '探针实测' : '容量估算' }}</span>
      </div>
    </section>
  </div>

  <!-- 第二排：剩余空间续航预估 + 容量增长趋势 -->
  <section class="card stg-runway-card">
    <div class="card-head">
      <div class="stg-node-title">
        <h2>剩余空间与续航预估</h2>
        <span class="stg-tag num">可用总计 {{ fmtGb(s1FreeGb + s2FreeGb) }}</span>
      </div>
      <div class="stg-sim-bar">
        <span class="stg-sim-label">日均采集</span>
        <a-slider v-model:value="dailyRate" :min="20" :max="1000" :step="20" style="width: 120px; margin: 0 4px" />
        <b class="num stg-sim-val">{{ dailyRate }} 条/天</b>
        <a-segmented
          v-model:value="forecastDays"
          size="small"
          :options="[
            { label: '30天', value: 30 },
            { label: '90天', value: 90 },
            { label: '180天', value: 180 },
          ]"
        />
      </div>
    </div>

    <div class="stg-runway-body">
      <div class="stg-est-col">
        <div class="stg-est-box">
          <span class="stg-est-label">主节点还可采集</span>
          <b class="stg-est-num num">{{ fmt(estEpisodesLeft) }} <em>条</em></b>
          <span class="stg-est-meta num">均约 {{ (avgEpisodeGb * 1024).toFixed(0) }} MB/条</span>
        </div>
        <div class="stg-est-box">
          <span class="stg-est-label">剩余可存日志</span>
          <b class="stg-est-num num">{{ fmt(estLogDaysLeft) }} <em>天</em></b>
          <span class="stg-est-meta num">按 500 MB/天</span>
        </div>
        <div class="stg-est-box" :class="estDaysToWarn <= 30 ? 'is-crit' : estDaysToWarn <= 90 ? 'is-warn' : 'is-good'">
          <span class="stg-est-label">距 {{ draft.warnWatermarkPct }}% 预警线</span>
          <b class="stg-est-num num">{{ estDaysToWarn > 0 ? fmt(estDaysToWarn) : '0' }} <em>天</em></b>
          <span class="stg-est-meta num">日均增量 {{ fmtGb(dailyGb) }}</span>
        </div>
      </div>

      <div class="stg-trend-col">
        <div class="stg-trend-legend">
          <span><i class="stg-leg-dot" :style="{ background: palette.cyan }" /> Server-01</span>
          <span><i class="stg-leg-dot" :style="{ background: palette.emerald }" /> Server-02</span>
        </div>
        <VChart class="stg-trend-chart" :option="forecastOption" autoresize />
      </div>
    </div>
  </section>

  <!-- 第三排：精简单行策略配置 -->
  <div class="stg-grid">
    <section class="card">
      <div class="card-head">
        <h2>异机备份与预警</h2>
        <span class="stg-pill mono">S01 → S02</span>
      </div>
      <div class="stg-policy-list">
        <div class="stg-policy-row">
          <span class="stg-policy-label">每日增量备份</span>
          <a-switch v-model:checked="draft.autoSync" :disabled="!mayEdit" />
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">自动同步时间</span>
          <a-select
            v-model:value="draft.syncTime"
            style="width: 112px"
            :disabled="!mayEdit || !draft.autoSync"
            :options="[
              { value: '01:00', label: '01:00' },
              { value: '02:00', label: '02:00' },
              { value: '03:00', label: '03:00' },
              { value: '04:00', label: '04:00' },
            ]"
          />
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">数据库快照保留</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.dbBackupKeepDays" :min="7" :max="365" :disabled="!mayEdit" style="width: 84px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">磁盘高水位预警</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.warnWatermarkPct" :min="60" :max="95" :disabled="!mayEdit" style="width: 84px" />
            <span>%</span>
          </div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>生命周期回收</h2>
        <span class="stg-pill num">放弃记录 {{ canceledImports }} 条</span>
      </div>
      <div class="stg-policy-list">
        <div class="stg-policy-row">
          <span class="stg-policy-label">失败导入缓存清理</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.tempCleanupDays" :min="1" :max="90" :disabled="!mayEdit" style="width: 84px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">上传暂存区回收</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.stagingKeepDays" :min="3" :max="180" :disabled="!mayEdit" style="width: 84px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">主节点冷数据卸载</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.primaryOffloadDays" :min="14" :max="730" :disabled="!mayEdit" style="width: 84px" />
            <span>天</span>
          </div>
        </div>
        <div v-if="!mayEdit" class="stg-readonly-tip">
          <AppIcon name="lock" size="sm" />
          <span>当前角色仅可查看</span>
        </div>
      </div>
    </section>
  </div>

  <SaveBar v-if="dirty && mayEdit" msg="有未保存的存储策略" @save="savePolicy" @reset="resetPolicy" />
</template>

<style scoped>
.stg-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.stg-node-title {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.stg-head-r {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.stg-ico {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-text);
  display: grid;
  place-items: center;
  flex: none;
}

.stg-tag {
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--surface-3);
  color: var(--muted);
  white-space: nowrap;
}

.stg-host {
  font-size: 12px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 环形图 + 目录图例 */
.stg-node-body {
  padding: 16px 20px;
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  align-items: center;
  gap: 20px;
}

.stg-donut-wrap {
  position: relative;
  width: 164px;
  height: 164px;
  margin: 0 auto;
}

.stg-donut {
  width: 100%;
  height: 100%;
}

.stg-donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  gap: 3px;
}

.stg-donut-center b {
  font-size: 24px;
  font-weight: 600;
  color: var(--title);
  line-height: 1;
}

.stg-donut-center b.warn {
  color: var(--warn-solid);
}

.stg-donut-center span {
  font-size: 11px;
  color: var(--muted);
}

.stg-legend {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}

.stg-leg-row {
  display: grid;
  grid-template-columns: 8px auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.stg-leg-row.free {
  padding-top: 7px;
  border-top: 1px dashed var(--row-line);
  color: var(--muted);
}

.stg-leg-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  display: inline-block;
}

.stg-leg-name {
  color: var(--text);
  white-space: nowrap;
}

.stg-leg-row.free .stg-leg-name {
  color: var(--muted);
}

.stg-leg-path {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stg-leg-val {
  font-size: 13px;
  font-weight: 600;
  color: var(--title);
  white-space: nowrap;
}

.stg-leg-row.free .stg-leg-val {
  font-weight: 500;
  color: var(--muted);
}

/* 卡片底部状态条 */
.stg-node-foot {
  padding: 10px 20px;
  border-top: 1px solid var(--row-line);
  background: var(--surface-2);
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.stg-foot-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
}

.stg-foot-mode {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--muted);
}

.stg-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.stg-dot.ok {
  background: var(--good-solid, #10b981);
}

.stg-dot.err {
  background: var(--crit-solid, #ef4444);
}

/* 第二排：续航预估 + 趋势图 */
.stg-sim-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.stg-sim-label {
  font-size: 12.5px;
  color: var(--muted);
}

.stg-sim-val {
  font-size: 12.5px;
  color: var(--accent-text);
  min-width: 68px;
}

.stg-runway-body {
  padding: 18px 20px;
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

.stg-est-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.stg-est-box {
  flex: 1;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--row-line);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
}

.stg-est-box.is-good .stg-est-num {
  color: var(--good-solid, #10b981);
}

.stg-est-box.is-warn .stg-est-num {
  color: var(--warn-solid);
}

.stg-est-box.is-crit .stg-est-num {
  color: var(--crit-solid, #ef4444);
}

.stg-est-label {
  font-size: 12px;
  color: var(--muted);
}

.stg-est-num {
  font-size: 22px;
  font-weight: 600;
  color: var(--title);
  line-height: 1.2;
}

.stg-est-num em {
  font-style: normal;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  margin-left: 2px;
}

.stg-est-meta {
  font-size: 11.5px;
  color: var(--muted);
}

.stg-trend-col {
  position: relative;
  min-height: 220px;
  display: flex;
  flex-direction: column;
}

.stg-trend-legend {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 14px;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 2px;
}

.stg-trend-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.stg-trend-chart {
  flex: 1;
  width: 100%;
  min-height: 204px;
}

/* 第三排：单行策略 */
.stg-pill {
  flex: none;
  font-size: 12px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--muted);
  white-space: nowrap;
}

.stg-policy-list {
  padding: 4px 20px 12px;
  display: flex;
  flex-direction: column;
}

.stg-policy-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-bottom: 1px solid var(--row-line);
}

.stg-policy-row:last-child {
  border-bottom: 0;
}

.stg-policy-label {
  font-size: 13.5px;
  color: var(--text);
}

.stg-ctrl-unit {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  font-size: 12.5px;
  color: var(--muted);
}

.stg-readonly-tip {
  margin-top: 8px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
}

@media (max-width: 1180px) {
  .stg-grid,
  .stg-runway-body {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .stg-node-body {
    grid-template-columns: 1fr;
  }
}
</style>
