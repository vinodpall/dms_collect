<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import SaveBar from '@/components/SaveBar.vue'
import { api, datasetsApi, episodesApi, getToken, importsApi } from '@/api'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'
import { fmt, lsGet, lsSet } from '@/utils'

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
const DEFAULT_POLICY: StoragePolicy = {
  autoSync: true,
  syncTime: '02:00',
  dbBackupKeepDays: 30,
  tempCleanupDays: 7,
  stagingKeepDays: 30,
  primaryOffloadDays: 90,
  warnWatermarkPct: 85,
}

function loadCachedPolicy(): StoragePolicy {
  try {
    const raw = lsGet(POLICY_CACHE_KEY)
    if (raw) return { ...DEFAULT_POLICY, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_POLICY }
}

const session = useSession()
const mayEdit = computed(() => session.can('storage'))
const loading = ref(false)

const healthInfo = ref<{ apiOk: boolean; db: string; redis: string }>({ apiOk: true, db: 'ok', redis: 'ok' })
const episodesTotal = ref<number | null>(null)
const canceledImports = ref<number>(0)
const datasetCount = ref<number | null>(null)

const s1 = reactive({
  online: true as boolean | null,
  probeConnected: false,
  host: '主控业务与热数据服务',
  used_gb: null as number | null,
  total_gb: null as number | null,
  mounts: {} as Record<string, MountDir>,
})

const s2 = reactive({
  online: null as boolean | null,
  probeConnected: false,
  host: '解算算力与异机备份服务',
  used_gb: null as number | null,
  total_gb: null as number | null,
  last_sync_at: null as string | null,
  mounts: {} as Record<string, MountDir>,
})

const savedPolicy = reactive<StoragePolicy>(loadCachedPolicy())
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
  loading.value = true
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
      .list({ page: 1, size: 1 })
      .then((res) => {
        episodesTotal.value = res?.total ?? 0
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
  loading.value = false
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

function fmtCap(used?: number | null, total?: number | null): string {
  if (used == null || total == null || total <= 0) return '待接入磁盘探针'
  if (total >= 1024) return `${(used / 1024).toFixed(2)} / ${(total / 1024).toFixed(2)} TB`
  return `${used.toFixed(0)} / ${total.toFixed(0)} GB`
}

function usedPct(used?: number | null, total?: number | null): number {
  if (used == null || total == null || total <= 0) return 0
  return Math.min(100, Math.round((used / total) * 100))
}

function mountMeta(mounts: Record<string, MountDir>, path: string, fallback: string): string {
  const m = mounts[path]
  if (m && m.used_gb != null && m.total_gb != null && m.total_gb > 0) {
    return fmtCap(m.used_gb, m.total_gb)
  }
  return fallback
}

const s1Rows = computed(() => [
  {
    path: '/data/incoming',
    role: '导入与上传暂存区',
    meta: mountMeta(s1.mounts, '/data/incoming', `${draft.stagingKeepDays} 天自动回收`),
  },
  {
    path: '/data/episodes',
    role: '活跃原始与切片数据',
    meta: mountMeta(s1.mounts, '/data/episodes', episodesTotal.value !== null ? `${fmt(episodesTotal.value)} 条已入库` : '—'),
  },
  {
    path: '/var/lib/postgresql',
    role: '业务元数据主库',
    meta: mountMeta(s1.mounts, '/var/lib/postgresql', `DB ${healthInfo.value.db === 'ok' ? '正常' : healthInfo.value.db} · Redis ${healthInfo.value.redis === 'ok' ? '正常' : healthInfo.value.redis}`),
  },
])

const s2Rows = computed(() => [
  {
    path: '/data/datasets',
    role: '发布训练数据集',
    meta: mountMeta(s2.mounts, '/data/datasets', datasetCount.value !== null ? `${fmt(datasetCount.value)} 个数据集` : '—'),
  },
  {
    path: '/backup/episodes_mirror',
    role: '原始数据异机镜像',
    meta: mountMeta(s2.mounts, '/backup/episodes_mirror', draft.autoSync ? `每日 ${draft.syncTime} 增量` : '自动同步已关'),
  },
  {
    path: '/backup/pg_dump',
    role: '数据库跨机转储快照',
    meta: mountMeta(s2.mounts, '/backup/pg_dump', `保留 ${draft.dbBackupKeepDays} 天`),
  },
])

onMounted(() => {
  fetchStorageData()
})
</script>

<template>
  <PageHead title="存储管理">
    <a-button :loading="loading" @click="fetchStorageData">
      <AppIcon v-if="!loading" name="refresh" size="sm" />刷新
    </a-button>
  </PageHead>

  <!-- 第一行：双服务器节点与挂载卷状态 -->
  <div class="stg-grid">
    <!-- Server-01 -->
    <section class="card stg-card">
      <header class="stg-head">
        <div class="stg-node-id">
          <span class="stg-ico"><AppIcon name="drive" /></span>
          <div>
            <div class="stg-title-row">
              <h2>Server-01</h2>
              <span class="stg-role-tag">主节点</span>
            </div>
            <span class="stg-sub">{{ s1.host }}</span>
          </div>
        </div>
        <StatusBadge
          :kind="s1.online === true ? 'good' : s1.online === false ? 'crit' : ''"
          :text="s1.online === true ? '在线' : s1.online === false ? '离线' : '待检测'"
        />
      </header>

      <div class="stg-meter-block">
        <div class="stg-meter-top">
          <span class="muted">磁盘使用</span>
          <span class="mono" :class="{ muted: !s1.probeConnected }">
            {{ fmtCap(s1.used_gb, s1.total_gb) }}
            <template v-if="s1.probeConnected"> ({{ usedPct(s1.used_gb, s1.total_gb) }}%)</template>
          </span>
        </div>
        <div class="stg-bar">
          <i
            class="stg-bar-fill"
            :class="{ warn: usedPct(s1.used_gb, s1.total_gb) >= draft.warnWatermarkPct }"
            :style="{ width: `${usedPct(s1.used_gb, s1.total_gb)}%` }"
          />
          <em class="stg-bar-mark" :style="{ left: `${draft.warnWatermarkPct}%` }" :title="`预警线 ${draft.warnWatermarkPct}%`" />
        </div>
      </div>

      <div class="stg-vols">
        <div v-for="r in s1Rows" :key="r.path" class="stg-vol-row">
          <code class="stg-path">{{ r.path }}</code>
          <span class="stg-vol-role">{{ r.role }}</span>
          <span class="stg-vol-meta num">{{ r.meta }}</span>
        </div>
      </div>
    </section>

    <!-- Server-02 -->
    <section class="card stg-card">
      <header class="stg-head">
        <div class="stg-node-id">
          <span class="stg-ico"><AppIcon name="db" /></span>
          <div>
            <div class="stg-title-row">
              <h2>Server-02</h2>
              <span class="stg-role-tag">算力与备份</span>
            </div>
            <span class="stg-sub">{{ s2.host }}</span>
          </div>
        </div>
        <StatusBadge
          :kind="s2.online === true ? 'good' : s2.online === false ? 'crit' : ''"
          :text="s2.online === true ? '在线' : s2.online === false ? '离线' : '探针待接入'"
        />
      </header>

      <div class="stg-meter-block">
        <div class="stg-meter-top">
          <span class="muted">磁盘使用</span>
          <span class="mono" :class="{ muted: !s2.probeConnected }">
            {{ fmtCap(s2.used_gb, s2.total_gb) }}
            <template v-if="s2.probeConnected"> ({{ usedPct(s2.used_gb, s2.total_gb) }}%)</template>
          </span>
        </div>
        <div class="stg-bar">
          <i
            class="stg-bar-fill"
            :class="{ warn: usedPct(s2.used_gb, s2.total_gb) >= draft.warnWatermarkPct }"
            :style="{ width: `${usedPct(s2.used_gb, s2.total_gb)}%` }"
          />
          <em class="stg-bar-mark" :style="{ left: `${draft.warnWatermarkPct}%` }" :title="`预警线 ${draft.warnWatermarkPct}%`" />
        </div>
      </div>

      <div class="stg-vols">
        <div v-for="r in s2Rows" :key="r.path" class="stg-vol-row">
          <code class="stg-path">{{ r.path }}</code>
          <span class="stg-vol-role">{{ r.role }}</span>
          <span class="stg-vol-meta num">{{ r.meta }}</span>
        </div>
      </div>
    </section>
  </div>

  <!-- 第二行：异机备份策略 & 生命周期清理策略（左右紧凑对齐行） -->
  <div class="stg-grid">
    <section class="card stg-card">
      <header class="stg-sec-head">
        <div>
          <h2>异机备份与容量预警</h2>
          <span class="stg-sub">Server-01 新增入库数据与主库快照单向同步至 Server-02</span>
        </div>
        <span class="stg-flow-pill mono">S01 → S02</span>
      </header>

      <div class="stg-rows">
        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>启用每日跨机增量备份</b>
            <span>采用只增不删镜像策略，防止单机磁盘故障或误删</span>
          </div>
          <a-switch v-model:checked="draft.autoSync" :disabled="!mayEdit" />
        </div>

        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>自动同步执行时间</b>
            <span>避开日间产线上传与标注高峰</span>
          </div>
          <a-select
            v-model:value="draft.syncTime"
            style="width: 124px"
            :disabled="!mayEdit || !draft.autoSync"
            :options="[
              { value: '01:00', label: '每日 01:00' },
              { value: '02:00', label: '每日 02:00' },
              { value: '03:00', label: '每日 03:00' },
              { value: '04:00', label: '每日 04:00' },
            ]"
          />
        </div>

        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>数据库异机快照保留</b>
            <span>Server-02 跨机 PG 转储快照留存天数</span>
          </div>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.dbBackupKeepDays" :min="7" :max="365" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>

        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>磁盘高水位预警阈值</b>
            <span>超过阈值触发系统告警，达 95% 暂停新导入任务</span>
          </div>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.warnWatermarkPct" :min="60" :max="95" :disabled="!mayEdit" style="width: 88px" />
            <span>%</span>
          </div>
        </div>
      </div>
    </section>

    <section class="card stg-card">
      <header class="stg-sec-head">
        <div>
          <h2>生命周期与空间回收</h2>
          <span class="stg-sub">按阶段自动清理临时目录与超期冷数据，保障主节点空间充裕</span>
        </div>
        <span class="stg-meta-pill num">放弃记录 {{ canceledImports }} 条</span>
      </header>

      <div class="stg-rows">
        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>失败与已放弃导入缓存</b>
            <span>自动清理超期的临时分片与未入库校验缓存</span>
          </div>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.tempCleanupDays" :min="1" :max="90" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>

        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>上传暂存区回收（/data/incoming）</b>
            <span>确认入库且完成备机镜像后，超期回收源暂存目录</span>
          </div>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.stagingKeepDays" :min="3" :max="180" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>

        <div class="stg-set-row">
          <div class="stg-set-info">
            <b>主节点历史冷数据卸载</b>
            <span>已导出训练集且已在 Server-02 留档的超期原始包</span>
          </div>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.primaryOffloadDays" :min="14" :max="730" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>

        <div v-if="!mayEdit" class="stg-readonly-tip">
          <AppIcon name="lock" size="sm" />
          <span>当前角色仅可查看，调整策略请联系系统管理员</span>
        </div>
      </div>
    </section>
  </div>

  <SaveBar v-if="dirty && mayEdit" msg="有未保存的存储备份与回收策略" @save="savePolicy" @reset="resetPolicy" />
</template>

<style scoped>
.stg-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.stg-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.stg-head,
.stg-sec-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.stg-node-id {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.stg-ico {
  width: 38px;
  height: 38px;
  border-radius: 9px;
  background: var(--accent-soft);
  color: var(--accent-text);
  display: grid;
  place-items: center;
  flex: none;
}

.stg-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.stg-head h2,
.stg-sec-head h2 {
  font-size: 15.5px;
  font-weight: 600;
  color: var(--title);
  line-height: 1.3;
}

.stg-role-tag {
  font-size: 11.5px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--surface-3);
  color: var(--muted);
}

.stg-sub {
  display: block;
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--muted);
}

/* 简洁容量进度条（带高水位刻度线） */
.stg-meter-block {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2);
}

.stg-meter-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  margin-bottom: 8px;
}

.stg-bar {
  position: relative;
  height: 6px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: visible;
}

.stg-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 0.25s ease;
}

.stg-bar-fill.warn {
  background: var(--warn-solid);
}

.stg-bar-mark {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  border-radius: 1px;
  background: var(--warn-solid);
  opacity: 0.7;
}

/* 扁平化目录行（无嵌套边框盒子） */
.stg-vols {
  display: flex;
  flex-direction: column;
}

.stg-vol-row {
  display: grid;
  grid-template-columns: 176px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--row-line);
  font-size: 13px;
}

.stg-vol-row:first-child {
  border-top: 1px solid var(--row-line);
}

.stg-vol-row:last-child {
  border-bottom: 0;
  padding-bottom: 2px;
}

.stg-path {
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: var(--accent-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stg-vol-role {
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stg-vol-meta {
  font-size: 12.5px;
  color: var(--muted);
  white-space: nowrap;
}

/* 策略设置水平行 */
.stg-flow-pill,
.stg-meta-pill {
  flex: none;
  font-size: 12px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--muted);
  white-space: nowrap;
}

.stg-rows {
  display: flex;
  flex-direction: column;
}

.stg-set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-top: 1px solid var(--row-line);
}

.stg-set-row:last-child {
  padding-bottom: 0;
}

.stg-set-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stg-set-info b {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text);
}

.stg-set-info span {
  font-size: 12px;
  color: var(--muted);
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
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
}

@media (max-width: 1080px) {
  .stg-grid {
    grid-template-columns: 1fr;
  }
}
</style>
