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

function fmtSize(gb?: number | null): string {
  if (gb == null) return '—'
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`
  return `${gb.toFixed(0)} GB`
}

function fmtCapPair(used?: number | null, total?: number | null): string {
  if (used == null || total == null || total <= 0) return '—'
  if (total >= 1024) return `${(used / 1024).toFixed(2)} / ${(total / 1024).toFixed(2)} TB`
  return `${used.toFixed(0)} / ${total.toFixed(0)} GB`
}

function usedPct(used?: number | null, total?: number | null): number {
  if (used == null || total == null || total <= 0) return 0
  return Math.min(100, Math.round((used / total) * 100))
}

function mountCap(mounts: Record<string, MountDir>, path: string): { text: string; pct: number | null } {
  const m = mounts[path]
  if (m && m.used_gb != null && m.total_gb != null && m.total_gb > 0) {
    return { text: fmtCapPair(m.used_gb, m.total_gb), pct: usedPct(m.used_gb, m.total_gb) }
  }
  return { text: '—', pct: null }
}

const s1Mounts = computed(() => [
  { label: '上传暂存', path: '/data/incoming', ...mountCap(s1.mounts, '/data/incoming') },
  { label: '活跃数据', path: '/data/episodes', ...mountCap(s1.mounts, '/data/episodes') },
  { label: '元数据主库', path: '/var/lib/postgresql', ...mountCap(s1.mounts, '/var/lib/postgresql') },
])

const s2Mounts = computed(() => [
  { label: '训练数据集', path: '/data/datasets', ...mountCap(s2.mounts, '/data/datasets') },
  { label: '异机镜像', path: '/backup/episodes_mirror', ...mountCap(s2.mounts, '/backup/episodes_mirror') },
  { label: '数据库快照', path: '/backup/pg_dump', ...mountCap(s2.mounts, '/backup/pg_dump') },
])

onMounted(() => {
  fetchStorageData()
})
</script>

<template>
  <PageHead title="存储管理" />

  <!-- 第一排：双服务器 Dashboard 卡片 -->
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
        <StatusBadge
          :kind="s1.online === true ? 'good' : s1.online === false ? 'crit' : ''"
          :text="s1.online === true ? '在线' : s1.online === false ? '离线' : '待检测'"
        />
      </div>

      <div class="stg-body">
        <!-- 磁盘容量主仪表 -->
        <div class="stg-cap">
          <div class="stg-cap-row">
            <div class="stg-cap-val">
              <span class="stg-cap-label">磁盘容量</span>
              <div class="stg-cap-nums num">
                <template v-if="s1.probeConnected && s1.total_gb">
                  <b>{{ fmtSize(s1.used_gb) }}</b>
                  <span class="muted">/ {{ fmtSize(s1.total_gb) }}</span>
                </template>
                <span v-else class="stg-placeholder">待接入探针</span>
              </div>
            </div>
            <div class="stg-cap-pct num" :class="{ warn: usedPct(s1.used_gb, s1.total_gb) >= draft.warnWatermarkPct }">
              {{ s1.probeConnected && s1.total_gb ? `${usedPct(s1.used_gb, s1.total_gb)}%` : '—' }}
            </div>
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

        <!-- 节点核心指标 -->
        <div class="stg-metrics">
          <div class="stg-metric">
            <span class="stg-m-label">已入库采集</span>
            <b class="stg-m-val num">{{ episodesTotal !== null ? `${fmt(episodesTotal)} 条` : '—' }}</b>
          </div>
          <div class="stg-metric">
            <span class="stg-m-label">PostgreSQL</span>
            <b class="stg-m-val stg-status-val">
              <i class="stg-dot" :class="healthInfo.db === 'ok' ? 'ok' : 'err'" />
              {{ healthInfo.db === 'ok' ? '正常' : healthInfo.db }}
            </b>
          </div>
          <div class="stg-metric">
            <span class="stg-m-label">Redis</span>
            <b class="stg-m-val stg-status-val">
              <i class="stg-dot" :class="healthInfo.redis === 'ok' ? 'ok' : 'err'" />
              {{ healthInfo.redis === 'ok' ? '正常' : healthInfo.redis }}
            </b>
          </div>
        </div>

        <!-- 目录分布 -->
        <div class="stg-mounts">
          <div v-for="m in s1Mounts" :key="m.path" class="stg-mount-row">
            <span class="stg-mount-name">{{ m.label }}</span>
            <code class="stg-mount-path">{{ m.path }}</code>
            <span class="stg-mount-cap num">{{ m.text }}</span>
          </div>
        </div>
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
        <StatusBadge
          :kind="s2.online === true ? 'good' : s2.online === false ? 'crit' : ''"
          :text="s2.online === true ? '在线' : s2.online === false ? '离线' : '待接入'"
        />
      </div>

      <div class="stg-body">
        <!-- 磁盘容量主仪表 -->
        <div class="stg-cap">
          <div class="stg-cap-row">
            <div class="stg-cap-val">
              <span class="stg-cap-label">磁盘容量</span>
              <div class="stg-cap-nums num">
                <template v-if="s2.probeConnected && s2.total_gb">
                  <b>{{ fmtSize(s2.used_gb) }}</b>
                  <span class="muted">/ {{ fmtSize(s2.total_gb) }}</span>
                </template>
                <span v-else class="stg-placeholder">待接入探针</span>
              </div>
            </div>
            <div class="stg-cap-pct num" :class="{ warn: usedPct(s2.used_gb, s2.total_gb) >= draft.warnWatermarkPct }">
              {{ s2.probeConnected && s2.total_gb ? `${usedPct(s2.used_gb, s2.total_gb)}%` : '—' }}
            </div>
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

        <!-- 节点核心指标 -->
        <div class="stg-metrics">
          <div class="stg-metric">
            <span class="stg-m-label">训练数据集</span>
            <b class="stg-m-val num">{{ datasetCount !== null ? `${fmt(datasetCount)} 个` : '—' }}</b>
          </div>
          <div class="stg-metric">
            <span class="stg-m-label">跨机同步</span>
            <b class="stg-m-val num">
              {{ s2.last_sync_at || (draft.autoSync ? `每日 ${draft.syncTime}` : '已关闭') }}
            </b>
          </div>
          <div class="stg-metric">
            <span class="stg-m-label">快照留存</span>
            <b class="stg-m-val num">{{ draft.dbBackupKeepDays }} 天</b>
          </div>
        </div>

        <!-- 目录分布 -->
        <div class="stg-mounts">
          <div v-for="m in s2Mounts" :key="m.path" class="stg-mount-row">
            <span class="stg-mount-name">{{ m.label }}</span>
            <code class="stg-mount-path">{{ m.path }}</code>
            <span class="stg-mount-cap num">{{ m.text }}</span>
          </div>
        </div>
      </div>
    </section>
  </div>

  <!-- 第二排：简洁单行策略配置 -->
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
            style="width: 120px"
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
            <a-input-number v-model:value="draft.dbBackupKeepDays" :min="7" :max="365" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">磁盘高水位预警</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.warnWatermarkPct" :min="60" :max="95" :disabled="!mayEdit" style="width: 88px" />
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
            <a-input-number v-model:value="draft.tempCleanupDays" :min="1" :max="90" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">上传暂存区回收</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.stagingKeepDays" :min="3" :max="180" :disabled="!mayEdit" style="width: 88px" />
            <span>天</span>
          </div>
        </div>
        <div class="stg-policy-row">
          <span class="stg-policy-label">主节点冷数据卸载</span>
          <div class="stg-ctrl-unit">
            <a-input-number v-model:value="draft.primaryOffloadDays" :min="14" :max="730" :disabled="!mayEdit" style="width: 88px" />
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
  gap: 10px;
  min-width: 0;
}

.stg-ico {
  width: 30px;
  height: 30px;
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

.stg-body {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 磁盘容量主仪表 */
.stg-cap {
  padding: 14px 16px;
  border-radius: 8px;
  background: var(--surface-2);
}

.stg-cap-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.stg-cap-label {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 4px;
}

.stg-cap-nums {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
}

.stg-cap-nums b {
  font-size: 22px;
  font-weight: 600;
  color: var(--title);
  line-height: 1.1;
}

.stg-placeholder {
  font-size: 14px;
  font-weight: 500;
  color: var(--muted);
}

.stg-cap-pct {
  font-size: 22px;
  font-weight: 600;
  color: var(--accent-text);
  line-height: 1.1;
}

.stg-cap-pct.warn {
  color: var(--warn-solid);
}

.stg-bar {
  position: relative;
  height: 7px;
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

/* 3 列节点核心指标 */
.stg-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.stg-metric {
  padding: 11px 12px;
  border-radius: 8px;
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.stg-m-label {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}

.stg-m-val {
  font-size: 15px;
  font-weight: 600;
  color: var(--title);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stg-status-val {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

/* 挂载目录极简列表 */
.stg-mounts {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--row-line);
}

.stg-mount-row {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 9px 2px;
  border-bottom: 1px solid var(--row-line);
  font-size: 13px;
}

.stg-mount-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.stg-mount-name {
  color: var(--text);
  font-weight: 500;
  white-space: nowrap;
}

.stg-mount-path {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stg-mount-cap {
  font-size: 12.5px;
  color: var(--text);
  white-space: nowrap;
}

/* 策略配置单行列表 */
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
  padding: 6px 20px 14px;
  display: flex;
  flex-direction: column;
}

.stg-policy-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 11px 0;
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
  margin-top: 10px;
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

@media (max-width: 640px) {
  .stg-metrics {
    grid-template-columns: 1fr;
  }
}
</style>
