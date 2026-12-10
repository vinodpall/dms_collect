<script setup lang="ts">
/**
 * 存储管理（StorageView）—— 面向双物理服务器架构设计：
 * - Server-01（主控业务与热数据节点）：承载平台前后端、PostgreSQL/Redis、采集上传暂存区 (/data/incoming) 与活跃原始数据 (/data/episodes)
 * - Server-02（算力处理与异机备份节点）：承载位姿解算/导出转换 Worker、发布数据集 (/data/datasets) 与主节点异机增量备份 (/backup/mirror, /backup/pg_dump)
 * - 已对接现有真实业务计数：/api/v1/health、episodesApi、importsApi、datasetsApi
 * - 预留后端磁盘探针与策略接口：
 *   1) GET  /api/v1/storage/nodes   -> 返回两台服务器的实时磁盘总容量/已用容量与最近一次跨机备份时间
 *   2) PUT  /api/v1/storage/policy  -> 保存异机备份周期与四类目录的生命周期清理阈值
 */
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
  desc: string
  used_gb?: number | null
  total_gb?: number | null
}
interface ServerNodeInfo {
  key: 'server01' | 'server02'
  name: string
  badge: string
  host: string
  online: boolean | null
  probeConnected: boolean
  services: string[]
  used_gb: number | null
  total_gb: number | null
  last_sync_at?: string | null
  mounts: MountDir[]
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

/* 真实已对接业务统计 */
const healthInfo = ref<{ apiOk: boolean; db: string; redis: string }>({ apiOk: true, db: '正常', redis: '正常' })
const episodesTotal = ref<number | null>(null)
const canceledImports = ref<number>(0)
const datasetCount = ref<number | null>(null)

/* 双服务器节点状态（默认展示真实拓扑规划，若后端提供 /api/v1/storage/nodes 则自动填充实时磁盘容量） */
const nodes = ref<ServerNodeInfo[]>([
  {
    key: 'server01',
    name: 'Server-01 · 主控业务与热数据节点',
    badge: '主节点 (Primary)',
    host: '主业务服务器',
    online: true,
    probeConnected: false,
    services: ['Web / FastAPI', 'PostgreSQL', 'Redis', '采集接入服务'],
    used_gb: null,
    total_gb: null,
    mounts: [
      { path: '/data/incoming', role: '上传与目录暂存区', desc: '接收工位落盘与浏览器上传原始目录，完成校验入库后按策略定期回收' },
      { path: '/data/episodes', role: '活跃原始与标准数据区', desc: '存放近期入库的多路预览视频、对齐位姿及子任务标注切片' },
      { path: '/var/lib/postgresql', role: '核心业务元数据', desc: '账号权限、设备标定、批次状态、标注切片与审计日志主库' },
    ],
  },
  {
    key: 'server02',
    name: 'Server-02 · 算力解算与异机备份节点',
    badge: '备节点 (Compute & Backup)',
    host: '算力与归档服务器',
    online: null,
    probeConnected: false,
    services: ['VIO 位姿解算 Worker', '数据集格式转换', 'Rsync 异机备份舱'],
    used_gb: null,
    total_gb: null,
    last_sync_at: null,
    mounts: [
      { path: '/data/datasets', role: '发布级训练数据集区', desc: '存放审核通过后导出的 LeRobot / HDF5 训练标准集，供训练集群挂载读取' },
      { path: '/backup/episodes_mirror', role: '原始数据异机镜像区', desc: '定时从 Server-01 单向增量同步已入库 Episode，防单机硬盘损坏或误删' },
      { path: '/backup/pg_dump', role: '数据库跨机转储区', desc: '每日自动接收主库全量转储快照与 WAL 归档，支持时间点恢复' },
    ],
  },
])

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
        nodes.value[0].online = true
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
    // 预留后端双机磁盘探针接口（若后端实现则覆盖实时磁盘容量）
    api
      .get<{ nodes?: Partial<ServerNodeInfo>[]; policy?: Partial<StoragePolicy> }>('/storage/nodes')
      .then((res) => {
        if (Array.isArray(res?.nodes)) {
          res.nodes.forEach((remote, idx) => {
            const target = nodes.value.find((n) => n.key === remote.key) || nodes.value[idx]
            if (target) {
              Object.assign(target, remote, { probeConnected: true })
            }
          })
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
    toast('双机备份与生命周期策略已保存生效')
  } catch {
    // 后端尚未实现 /storage/policy 时，保存在本地配置并明确提示
    Object.assign(savedPolicy, draft)
    lsSet(POLICY_CACHE_KEY, JSON.stringify(savedPolicy))
    toast('策略已暂存（待后端对接 /api/v1/storage/policy 后自动下发至双机定时任务）')
  }
}

function resetPolicy() {
  Object.assign(draft, savedPolicy)
}

function fmtCap(used?: number | null, total?: number | null): string {
  if (used == null || total == null || total <= 0) return '待接入宿主机磁盘探针'
  if (total >= 1024) return `${(used / 1024).toFixed(2)} / ${(total / 1024).toFixed(2)} TB`
  return `${used.toFixed(0)} / ${total.toFixed(0)} GB`
}

function usedPct(used?: number | null, total?: number | null): number {
  if (used == null || total == null || total <= 0) return 0
  return Math.min(100, Math.round((used / total) * 100))
}

onMounted(() => {
  fetchStorageData()
})
</script>

<template>
  <PageHead title="存储管理">
    <a-button :loading="loading" @click="fetchStorageData">
      <AppIcon v-if="!loading" name="refresh" size="sm" />刷新状态
    </a-button>
  </PageHead>

  <!-- 顶部双机存储与业务归档概览 -->
  <div class="grid g4">
    <div class="card kpi" style="cursor:default">
      <span class="k">服务器拓扑架构</span>
      <span class="v num">2<small>台节点</small></span>
      <span class="d">
        <span class="dot-s good" />主业务热存储 + 算力与异机备份双机协同
      </span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">已入库原始条目</span>
      <span class="v num">{{ episodesTotal !== null ? fmt(episodesTotal) : '—' }}<small>条</small></span>
      <span class="d">主库 DB: {{ healthInfo.db }} · Redis: {{ healthInfo.redis }}</span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">导出训练数据集</span>
      <span class="v num">{{ datasetCount !== null ? fmt(datasetCount) : '—' }}<small>个数据集</small></span>
      <span class="d">独立归档并支持跨机镜像留存</span>
    </div>

    <div class="card kpi" style="cursor:default">
      <span class="k">跨机备份与高水位阈值</span>
      <span class="v num">{{ draft.warnWatermarkPct }}<small>% 预警</small></span>
      <span class="d">
        {{ draft.autoSync ? `每日 ${draft.syncTime} 自动跨机增量同步` : '自动跨机备份已暂停' }}
      </span>
    </div>
  </div>

  <!-- 双服务器节点面板（Server-01 & Server-02） -->
  <div class="grid g2">
    <div v-for="node in nodes" :key="node.key" class="card stg-node">
      <div class="card-head stg-node-head">
        <div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <h2>{{ node.name }}</h2>
            <span class="tag info">{{ node.badge }}</span>
          </div>
          <div class="stg-services">
            <span v-for="svc in node.services" :key="svc" class="tag">{{ svc }}</span>
          </div>
        </div>
        <StatusBadge
          :kind="node.online === true ? 'good' : node.online === false ? 'crit' : ''"
          :text="node.online === true ? '服务在线' : node.online === false ? '节点离线' : '探针待接入'"
        />
      </div>

      <div class="card-body stg-node-body">
        <!-- 节点总体磁盘水位 -->
        <div class="stg-cap-box">
          <div class="row between" style="margin-bottom:6px;font-size:12.5px">
            <span class="muted">节点磁盘容量</span>
            <span class="mono" :class="{ muted: !node.probeConnected }">{{ fmtCap(node.used_gb, node.total_gb) }}</span>
          </div>
          <a-progress
            :percent="usedPct(node.used_gb, node.total_gb)"
            :show-info="node.probeConnected"
            :stroke-color="usedPct(node.used_gb, node.total_gb) >= draft.warnWatermarkPct ? 'var(--warn-solid)' : undefined"
          />
        </div>

        <!-- 目录职责与挂载划分 -->
        <div class="stg-mounts">
          <div v-for="m in node.mounts" :key="m.path" class="stg-mount-row">
            <div class="row between" style="gap:8px">
              <div class="row" style="gap:8px;min-width:0">
                <code class="tok">{{ m.path }}</code>
                <b style="font-size:13px">{{ m.role }}</b>
              </div>
              <span v-if="m.total_gb" class="mono muted" style="font-size:12px">{{ fmtCap(m.used_gb, m.total_gb) }}</span>
            </div>
            <p class="stg-mount-desc">{{ m.desc }}</p>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- 双机数据流转与互备机制 + 数据生命周期回收策略 -->
  <div class="grid g-main">
    <div class="card">
      <div class="card-head">
        <div>
          <h2>双机互备与容灾流程</h2>
          <span class="sub">无需复杂外部对象存储，依托两台物理服务器实现业务隔离与异机防丢</span>
        </div>
        <StatusBadge :kind="draft.autoSync ? 'good' : 'warn'" :text="draft.autoSync ? '每日定时同步开启' : '自动同步关闭'" />
      </div>
      <div class="card-body stg-flow-list">
        <div class="stg-flow-item">
          <span class="stg-step-no">1</span>
          <div class="grow">
            <b>采集接入与热处理（Server-01 主节点）</b>
            <p>工位录制的原始目录先落入 <code>/data/incoming</code>，经结构校验与操作员确认入库后归档至 <code>/data/episodes</code>，供标注员与审核员低延迟回放切片。</p>
          </div>
        </div>
        <div class="stg-flow-item">
          <span class="stg-step-no">2</span>
          <div class="grow">
            <b>夜间异机单向增量镜像（Server-01 → Server-02）</b>
            <p>每日 <b>{{ draft.syncTime }}</b> 自动将新增已入库 Episode 与导出的训练数据集增量同步至备机 <code>/backup/episodes_mirror</code>（采用只增不删策略，防止主节点误操作级联删除）。</p>
          </div>
        </div>
        <div class="stg-flow-item">
          <span class="stg-step-no">3</span>
          <div class="grow">
            <b>数据库跨机快照保留 {{ draft.dbBackupKeepDays }} 天（PG Dump + WAL）</b>
            <p>主节点 PostgreSQL 标注切片、字典词条与用户权限数据每日定时转储并推送至 Server-02 <code>/backup/pg_dump</code>，单机故障时可快速拉起备机接管。</p>
          </div>
        </div>

        <div class="stg-sync-cfg">
          <div class="row between">
            <div>
              <b>启用每日跨机自动增量备份</b>
              <div class="muted" style="font-size:12px">建议安排在夜间非采集时段执行，避免抢占局域网上传带宽</div>
            </div>
            <a-switch v-model:checked="draft.autoSync" :disabled="!mayEdit" />
          </div>
          <div class="form-row-2" style="margin-top:14px">
            <a-form-item label="每日自动同步时间" style="margin-bottom:0 !important">
              <a-select
                v-model:value="draft.syncTime"
                :disabled="!mayEdit || !draft.autoSync"
                :options="[
                  { value: '01:00', label: '每日 01:00（凌晨）' },
                  { value: '02:00', label: '每日 02:00（推荐）' },
                  { value: '03:00', label: '每日 03:00（凌晨）' },
                  { value: '04:00', label: '每日 04:00（凌晨）' },
                ]"
              />
            </a-form-item>
            <a-form-item label="数据库异机快照保留（天）" style="margin-bottom:0 !important">
              <a-input-number v-model:value="draft.dbBackupKeepDays" :min="7" :max="365" :disabled="!mayEdit" style="width:100%" />
            </a-form-item>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div>
          <h2>数据生命周期与空间回收</h2>
          <span class="sub">针对高频占盘目录按阶段自动清理，保障主节点高速盘长期充裕</span>
        </div>
      </div>
      <div class="card-body">
        <a-form layout="vertical">
          <a-form-item
            label="失败 / 已放弃导入缓存清理（天）"
            :extra="`自动清理超过阈值的临时分片与失败预览（当前有 ${canceledImports} 条已放弃导入记录）`"
          >
            <a-input-number v-model:value="draft.tempCleanupDays" :min="1" :max="90" :disabled="!mayEdit" style="width:100%" />
          </a-form-item>

          <a-form-item
            label="上传暂存区 (/data/incoming) 保留（天）"
            extra="确认入库且完成备机镜像后，超过该天数自动回收源上传暂存目录"
          >
            <a-input-number v-model:value="draft.stagingKeepDays" :min="3" :max="180" :disabled="!mayEdit" style="width:100%" />
          </a-form-item>

          <a-form-item
            label="主节点历史原始包卸载阈值（天）"
            extra="已导出训练集且已在 Server-02 留存副本的历史原始大包，超期可从 Server-01 释放空间"
          >
            <a-input-number v-model:value="draft.primaryOffloadDays" :min="14" :max="730" :disabled="!mayEdit" style="width:100%" />
          </a-form-item>

          <a-form-item
            label="磁盘高水位告警阈值（%）"
            extra="任一服务器分区超过该使用率时触发系统通知，达 95% 时暂停新导入任务"
            style="margin-bottom:0 !important"
          >
            <a-input-number v-model:value="draft.warnWatermarkPct" :min="60" :max="95" :disabled="!mayEdit" style="width:100%" />
          </a-form-item>
        </a-form>

        <div v-if="!mayEdit" class="callout info" style="margin-top:14px">
          <AppIcon name="lock" size="sm" />
          <span>当前角色仅可查看存储拓扑，如需调整备份与清理策略请联系管理员。</span>
        </div>
      </div>
    </div>
  </div>

  <SaveBar v-if="dirty && mayEdit" msg="有未保存的双机备份与生命周期策略修改" @save="savePolicy" @reset="resetPolicy" />
</template>

<style scoped>
.stg-node {
  display: flex;
  flex-direction: column;
}
.stg-node-head {
  align-items: flex-start;
}
.stg-services {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.stg-node-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.stg-cap-box {
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.stg-mounts {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.stg-mount-row {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--row-line);
}
.stg-mount-desc {
  margin-top: 6px;
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.45;
}
.stg-flow-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.stg-flow-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--row-line);
}
.stg-flow-item b {
  font-size: 13.5px;
  color: var(--title);
}
.stg-flow-item p {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.55;
}
.stg-flow-item code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent-text);
  background: var(--accent-soft);
  padding: 1px 5px;
  border-radius: 4px;
}
.stg-step-no {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  color: var(--accent-text);
  font: 600 12px var(--font-mono);
  flex: none;
  margin-top: 1px;
}
.stg-sync-cfg {
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
}
</style>
