<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import DeviceDrawer from '@/components/devices/DeviceDrawer.vue'
import AddDeviceDialog from '@/components/devices/AddDeviceDialog.vue'
import EditDeviceDialog from '@/components/devices/EditDeviceDialog.vue'
import FaultDialog from '@/components/devices/FaultDialog.vue'
import { NO_PERM } from '@/constants'
import { DEV_TYPES, DV_ST, TYPE_LABEL_TO_CODE, useDevices, type DevStatus } from '@/stores/devices'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'
import { copyToClipboard } from '@/utils'
import type { StationCredentials, StationItem } from '@/api'

const store = useDevices()
const session = useSession()
const mayEdit = computed(() => session.can('devices'))

const activeTab = ref<'devices' | 'stations'>('devices')

/* ================= 设备台账相关 ================= */
const devicePageSize = 8
const st = reactive({
  s: 'all' as 'all' | DevStatus,
  station: 'all',
  type: 'all',
  cal: 'all' as 'all' | 'yes' | 'no',
  q: '',
  page: 1,
})
const drawerId = ref<string | null>(null)
const editId = ref<string | null>(null)
const faultOpen = ref(false)
const addOpen = ref(false)

const stationFilterOpts = computed(() => [
  { value: 'all', label: '全部工位' },
  ...store.stations.map((s) => ({ value: String(s.id), label: s.name })),
])

const typeFilterOpts = computed(() => {
  if (store.types.length) {
    return [{ value: 'all', label: '全部类型' }, ...store.types.map((t) => ({ value: t.type, label: t.label }))]
  }
  return [
    { value: 'all', label: '全部类型' },
    ...DEV_TYPES.map((label) => ({ value: TYPE_LABEL_TO_CODE[label] || 'other', label })),
  ]
})

const rows = computed(() => {
  const q = st.q.trim().toLowerCase()
  const out = store.list.filter(
    (d) =>
      (st.s === 'all' || d.st === st.s) &&
      (st.station === 'all' || String(d.stationId) === st.station) &&
      (st.type === 'all' || d.typeCode === st.type || d.type === st.type) &&
      (st.cal === 'all' || (st.cal === 'yes') === !!d.calib) &&
      (!q || [d.id, d.name, d.loc, d.type, d.station, d.model, d.serialNo, d.teleopKey, d.statusNote].some((x) => (x || '').toLowerCase().includes(q)))
  )
  return out.slice().sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''), 'zh'))
})

watch(
  () => [st.s, st.station, st.type, st.cal, st.q],
  () => {
    st.page = 1
  }
)

const columns = computed(() => [
  { title: '序号', key: 'seq', width: 56, align: 'center' as const },
  { title: '设备编号', key: 'code', width: 96, ellipsis: true },
  { title: '设备名称', key: 'name', ellipsis: true },
  { title: '类型', dataIndex: 'type', key: 'type', width: 86, ellipsis: true },
  { title: '型号', key: 'model', ellipsis: true },
  { title: '所属工位', dataIndex: 'station', key: 'station', ellipsis: true },
  { title: '位置', key: 'loc', width: 92, ellipsis: true },
  { title: '状态', key: 'st', width: 98, align: 'center' as const },
  { title: '标定', key: 'calib', width: 106, align: 'center' as const },
  { title: '当前占用', key: 'occ', width: 86, ellipsis: true },
  { title: '固件', key: 'fw', width: 78, ellipsis: true },
  { title: '操作', key: 'act', width: 108, align: 'center' as const },
])

function onTableChange(p: { current?: number }) {
  st.page = p?.current ?? 1
}

/* ================= 工位配置管理 ================= */
const stationSearch = ref('')
const stationStatus = ref<'all' | 'online' | 'offline'>('all')
const stationPage = ref(1)
const stationPageSize = 6

const stationModal = reactive({
  open: false,
  isEdit: false,
  id: 0,
  code: '',
  name: '',
  api_base_url: '',
  api_token: '',
  remark: '',
  reset_mqtt_password: false,
  saving: false,
})

const credModal = reactive<{ open: boolean; stationName: string; creds: StationCredentials | null }>({
  open: false,
  stationName: '',
  creds: null,
})

function formatTime(raw: string | null) {
  if (!raw) return '—'
  return raw.includes('T') ? raw.replace('T', ' ').slice(0, 16) : raw
}

onMounted(async () => {
  try {
    await Promise.all([store.fetchAll(), store.fetchTeleopOptions().catch(() => {})])
  } catch (err: any) {
    toast('加载设备与工位数据失败：' + (err?.message || '网络异常'), { type: 'crit' })
  }
})

const filteredStations = computed(() => {
  const q = stationSearch.value.trim().toLowerCase()
  return store.stations.filter((s) => {
    if (stationStatus.value === 'online' && !s.is_online) return false
    if (stationStatus.value === 'offline' && s.is_online) return false
    if (!q) return true
    return (
      s.name.toLowerCase().includes(q) ||
      s.code.toLowerCase().includes(q) ||
      (s.ip && s.ip.includes(q)) ||
      (s.remark && s.remark.toLowerCase().includes(q))
    )
  })
})

watch(
  () => [stationSearch.value, stationStatus.value],
  () => {
    stationPage.value = 1
  }
)

const paginatedStations = computed(() => {
  const start = (stationPage.value - 1) * stationPageSize
  return filteredStations.value.slice(start, start + stationPageSize)
})

function openAddStation() {
  Object.assign(stationModal, {
    open: true,
    isEdit: false,
    id: 0,
    code: '',
    name: '',
    api_base_url: '',
    api_token: '',
    remark: '',
    reset_mqtt_password: false,
    saving: false,
  })
}

function openEditStation(s: StationItem) {
  Object.assign(stationModal, {
    open: true,
    isEdit: true,
    id: s.id,
    code: s.code,
    name: s.name,
    api_base_url: s.api_base_url || '',
    api_token: '',
    remark: s.remark || '',
    reset_mqtt_password: false,
    saving: false,
  })
}

async function copyText(txt: string) {
  const ok = await copyToClipboard(txt)
  if (ok) toast('已复制到剪贴板')
  else toast('复制失败，请手动复制', { type: 'warn' })
}

const STATION_CODE_RE = /^[a-z][a-z0-9_]{1,31}$/

async function saveStation() {
  if (!stationModal.name.trim() || !stationModal.code.trim()) {
    return toast('请填写工位名称与工位代码', { type: 'warn' })
  }
  const normalizedCode = stationModal.code.trim().toLowerCase()
  if (!stationModal.isEdit && !STATION_CODE_RE.test(normalizedCode)) {
    return toast('工位代码须以小写字母开头，仅含小写字母、数字或下划线（2~32 位，如 ws_03）', { type: 'warn' })
  }
  stationModal.saving = true
  try {
    if (stationModal.isEdit) {
      const res = await store.updateStation(stationModal.id, {
        name: stationModal.name.trim(),
        api_base_url: stationModal.api_base_url.trim() || null,
        api_token: stationModal.api_token ? stationModal.api_token.trim() : null,
        remark: stationModal.remark.trim() || null,
        reset_mqtt_password: stationModal.reset_mqtt_password || undefined,
      })
      toast('工位「' + stationModal.name.trim() + '」已更新')
      stationModal.open = false
      if (res?.credentials && (res.credentials.mqtt_password || res.credentials.api_token)) {
        Object.assign(credModal, { open: true, stationName: stationModal.name.trim(), creds: res.credentials })
      }
    } else {
      const res = await store.createStation({
        code: normalizedCode,
        name: stationModal.name.trim(),
        api_base_url: stationModal.api_base_url.trim() || null,
        api_token: stationModal.api_token ? stationModal.api_token.trim() : null,
        remark: stationModal.remark.trim() || null,
      })
      toast('工位「' + stationModal.name.trim() + '」已创建')
      stationModal.open = false
      if (res?.credentials) {
        Object.assign(credModal, { open: true, stationName: res.station?.name || stationModal.name.trim(), creds: res.credentials })
      }
    }
  } catch (err: any) {
    toast('保存失败: ' + (err?.message || '网络异常'), { type: 'crit' })
  } finally {
    stationModal.saving = false
  }
}
</script>

<template>
  <PageHead
    title="设备与工位管理"
    desc="统一管理硬件设备台账、网络通信参数与物理数采工位（可跨任务灵活调配）"
  >
    <template #desc>
      <div style="margin-top:10px">
        <div class="cyber-tabs">
          <button
            type="button"
            class="cyber-tab-item"
            :class="{ active: activeTab === 'devices' }"
            @click="activeTab = 'devices'"
          >
            <AppIcon name="cpu" size="sm" />
            <span>设备台账管理</span>
          </button>
          <button
            type="button"
            class="cyber-tab-item"
            :class="{ active: activeTab === 'stations' }"
            @click="activeTab = 'stations'"
          >
            <AppIcon name="layers" size="sm" />
            <span>采集工位配置</span>
          </button>
        </div>
      </div>
    </template>

    <template v-if="activeTab === 'devices'">
      <a-button
        type="primary"
        :disabled="!mayEdit"
        :title="mayEdit ? undefined : NO_PERM"
        @click="addOpen = true"
      >
        <AppIcon name="plus" />新增设备
      </a-button>
      <a-button :disabled="!mayEdit" :title="mayEdit ? undefined : NO_PERM" @click="faultOpen = true">
        <AppIcon name="wrench" />登记故障
      </a-button>
    </template>
    <template v-else>
      <a-button
        type="primary"
        :disabled="!mayEdit"
        :title="mayEdit ? undefined : NO_PERM"
        @click="openAddStation"
      >
        <AppIcon name="plus" />新增采集工位
      </a-button>
    </template>
  </PageHead>

  <!-- TAB 1: 设备台账 -->
  <template v-if="activeTab === 'devices'">
    <div class="card">
      <div class="toolbar">
        <a-select
          v-model:value="st.station"
          style="width:150px"
          aria-label="按工位筛选"
          :options="stationFilterOpts"
        />
        <a-select
          v-model:value="st.type"
          style="width:130px"
          aria-label="按类型筛选"
          :options="typeFilterOpts"
        />
        <a-select
          v-model:value="st.cal"
          style="width:120px"
          aria-label="按标定筛选"
          :options="[
            { value: 'all', label: '标定状态' },
            { value: 'yes', label: '已标定' },
            { value: 'no', label: '未标定' },
          ]"
        />
        <a-select
          v-model:value="st.s"
          style="width:130px"
          aria-label="按状态筛选"
          :options="[
            { value: 'all', label: '全部状态' },
            { value: 'online', label: '在线' },
            { value: 'offline', label: '离线' },
            { value: 'maint', label: '维护中' },
            { value: 'fault', label: '故障' },
          ]"
        />
        <a-input
          v-model:value="st.q"
          class="grow"
          allow-clear
          placeholder="搜索设备名称、编号、位置、序列号"
          aria-label="搜索设备"
        >
          <template #prefix><AppIcon name="search" /></template>
        </a-input>
      </div>
      <a-table
        row-key="id"
        size="middle"
        :columns="columns"
        :data-source="rows"
        :loading="store.loading"
        :pagination="{ current: st.page, pageSize: devicePageSize, showSizeChanger: false, hideOnSinglePage: false, showTotal: (n: number) => `共 ${n} 台设备` }"
        @change="onTableChange as never"
      >
        <template #bodyCell="{ column, record, index }">
          <span v-if="column.key === 'seq'" class="num muted">{{ (st.page - 1) * devicePageSize + index + 1 }}</span>
          <span v-else-if="column.key === 'code'" class="mono muted cell-ellipsis" :title="record.id">{{ record.id }}</span>
          <span v-else-if="column.key === 'name'" class="dev-name-cell">
            <span class="cell-ellipsis" :title="record.name">{{ record.name }}</span>
            <a-tooltip
              v-if="record.teleopKey"
              :title="`已关联遥操作设备：${store.teleopLabel(record.teleopKey)} (${record.teleopKey})`"
            >
              <span class="dev-link-ico"><AppIcon name="link" size="sm" /></span>
            </a-tooltip>
          </span>
          <span v-else-if="column.key === 'model'" class="muted cell-ellipsis" :title="record.model || ''">{{ record.model || '—' }}</span>
          <span v-else-if="column.key === 'station'" class="cell-ellipsis" :title="record.station || ''">{{ record.station || '—' }}</span>
          <span v-else-if="column.key === 'loc'" class="muted cell-ellipsis" :title="record.loc || ''">{{ record.loc || '—' }}</span>
          <StatusBadge
            v-else-if="column.key === 'calib'"
            :kind="record.calib ? 'good' : 'warn'"
            :text="record.calib ? (record.calib.at ? '已标定 · ' + record.calib.at.slice(5, 10) : '已标定') : '未标定'"
          />
          <span v-else-if="column.key === 'occ'" class="cell-ellipsis" :class="record.occupiedTaskCode ? 'mono' : 'muted'" :title="record.occupiedTaskCode || '空闲'">
            {{ record.occupiedTaskCode || '空闲' }}
          </span>
          <template v-else-if="column.key === 'st'">
            <a-tooltip v-if="record.statusNote" :title="record.statusNote">
              <span class="dev-st-tip">
                <StatusBadge
                  :kind="DV_ST[record.st as DevStatus][0]"
                  :text="DV_ST[record.st as DevStatus][1]"
                />
                <AppIcon name="info" size="sm" class="dev-st-ico" />
              </span>
            </a-tooltip>
            <StatusBadge
              v-else
              :kind="DV_ST[record.st as DevStatus][0]"
              :text="DV_ST[record.st as DevStatus][1]"
            />
          </template>
          <span v-else-if="column.key === 'fw'" class="mono muted cell-ellipsis" :title="record.fw || ''">{{ record.fw || '—' }}</span>
          <div v-else-if="column.key === 'act'" class="act-links">
            <a-button size="small" type="link" @click="drawerId = record.id">详情</a-button>
            <a-button size="small" type="link" :disabled="!mayEdit" :title="mayEdit ? undefined : NO_PERM" @click="editId = record.id">编辑</a-button>
          </div>
        </template>
        <template #emptyText>
          <EmptyState icon="cpu" title="没有符合条件的设备" />
        </template>
      </a-table>
    </div>
  </template>

  <!-- TAB 2: 采集工位配置 -->
  <template v-else-if="activeTab === 'stations'">
    <div class="card">
      <div class="toolbar">
        <a-select
          v-model:value="stationStatus"
          style="width:140px"
          aria-label="按工位状态筛选"
          :options="[
            { value: 'all', label: '全部状态' },
            { value: 'online', label: '在线就绪' },
            { value: 'offline', label: '离线断连' },
          ]"
        />
        <a-input
          v-model:value="stationSearch"
          class="grow"
          allow-clear
          placeholder="搜索工位名称、编号代码、IP 或备注"
        >
          <template #prefix><AppIcon name="search" /></template>
        </a-input>
      </div>

      <div v-if="paginatedStations.length" class="stations-grid">
        <div v-for="stn in paginatedStations" :key="stn.id" class="station-card" :class="{ online: stn.is_online }">
          <div class="stn-header">
            <div class="stn-title-wrap">
              <span class="stn-ico" :class="{ online: stn.is_online }">
                <AppIcon name="layers" size="sm" />
              </span>
              <div class="stn-title-text">
                <div class="stn-name-row">
                  <h3 class="stn-name" :title="stn.name">{{ stn.name }}</h3>
                  <span class="mono stn-code">{{ stn.code }}</span>
                </div>
                <div v-if="stn.remark" class="stn-sub" :title="stn.remark">{{ stn.remark }}</div>
              </div>
            </div>
            <StatusBadge
              :kind="stn.is_online ? 'good' : 'crit'"
              :text="stn.is_online ? '在线就绪' : '离线断连'"
            />
          </div>

          <div class="stn-body">
            <div class="stn-kpi-row">
              <div class="stn-kpi">
                <span class="stn-kpi-lb">挂载设备</span>
                <div class="stn-kpi-val num">{{ stn.device_count }}<small>台</small></div>
              </div>
              <div class="stn-kpi">
                <span class="stn-kpi-lb">本地剩余存储</span>
                <div class="stn-kpi-val num">
                  <template v-if="stn.disk_free_gb !== null && stn.disk_free_gb !== undefined">{{ stn.disk_free_gb }}<small>GB</small></template>
                  <template v-else>—</template>
                </div>
              </div>
              <div class="stn-kpi">
                <span class="stn-kpi-lb">客户端版本</span>
                <div class="stn-kpi-val mono">{{ stn.client_ver || '—' }}</div>
              </div>
            </div>

            <div class="stn-meta">
              <div class="stn-meta-row">
                <span class="stn-meta-k">工位 IP</span>
                <span class="stn-meta-v mono" :title="stn.ip || ''">{{ stn.ip || '—' }}</span>
              </div>
              <div class="stn-meta-row">
                <span class="stn-meta-k">MQTT 账号</span>
                <span class="stn-meta-v mono" :title="stn.mqtt_username || ''">{{ stn.mqtt_username || '—' }}</span>
              </div>
              <div class="stn-meta-row">
                <span class="stn-meta-k">边缘 API</span>
                <span class="stn-meta-v stn-api-val">
                  <span class="mono url" :title="stn.api_base_url || ''">{{ stn.api_base_url || '未配置' }}</span>
                  <span v-if="stn.has_api_token" class="stn-token-pill">Token</span>
                </span>
              </div>
            </div>
          </div>

          <div class="stn-foot">
            <span class="stn-beat">
              <AppIcon name="clock" size="sm" />
              <span>心跳 {{ formatTime(stn.last_seen_at) }}</span>
            </span>
            <a-button
              size="small"
              type="link"
              :disabled="!mayEdit"
              :title="mayEdit ? undefined : NO_PERM"
              @click="openEditStation(stn)"
            >
              <AppIcon name="settings" size="sm" />配置工位
            </a-button>
          </div>
        </div>
      </div>
      <EmptyState v-else icon="layers" :title="store.loadingStations ? '正在加载工位…' : '暂无采集工位'" style="padding:32px 16px" />

      <div class="grid-pager">
        <a-pagination
          v-model:current="stationPage"
          :page-size="stationPageSize"
          :total="filteredStations.length"
          :show-size-changer="false"
          :hide-on-single-page="false"
          :show-total="(n: number) => `共 ${n} 个工位`"
        />
      </div>
    </div>
  </template>

  <!-- 对话框与抽屉 -->
  <AddDeviceDialog :open="addOpen" @close="addOpen = false" @done="() => {}" />
  <EditDeviceDialog :id="editId" @close="editId = null" />
  <DeviceDrawer :id="drawerId" @close="drawerId = null" />
  <FaultDialog :open="faultOpen" :dev-id="null" @close="faultOpen = false" @done="() => {}" />

  <!-- 工位配置弹窗 -->
  <a-modal
    v-model:open="stationModal.open"
    :title="stationModal.isEdit ? '编辑工位配置' : '新增采集工位'"
    :width="660"
    centered
    :confirm-loading="stationModal.saving"
    ok-text="保存工位"
    cancel-text="取消"
    @ok="saveStation"
  >
    <a-form layout="vertical">
      <div class="form-row-2">
        <a-form-item required>
          <template #label>
            <span>工位代码</span>
            <small class="hint-text">小写字母/数字/下划线，如 ws_03</small>
          </template>
          <a-input
            v-model:value="stationModal.code"
            :disabled="stationModal.isEdit"
            placeholder="如 ws_03"
          />
        </a-form-item>
        <a-form-item label="工位名称" required>
          <a-input v-model:value="stationModal.name" placeholder="如 工位 3（双臂遥操）" />
        </a-form-item>
      </div>

      <a-form-item label="边缘端 API Base URL" extra="边缘采集站的 HTTP 服务地址，用于下发配置与自检">
        <a-input v-model:value="stationModal.api_base_url" placeholder="如 http://192.168.10.101:9000" />
      </a-form-item>

      <a-form-item label="API 访问令牌 (Token)" extra="留空则保持原密钥不变">
        <a-input-password v-model:value="stationModal.api_token" placeholder="输入工位边缘端通信鉴权 Token" />
      </a-form-item>

      <a-form-item v-if="stationModal.isEdit">
        <a-checkbox v-model:checked="stationModal.reset_mqtt_password">同时重置该工位的 MQTT 连接密码</a-checkbox>
      </a-form-item>

      <a-form-item label="工位说明与配置备注" style="margin-bottom:0">
        <a-textarea
          v-model:value="stationModal.remark"
          :rows="2"
          placeholder="如 配备双臂协作机械臂与多目深度视觉套件"
        />
      </a-form-item>
    </a-form>
  </a-modal>

  <!-- 工位认证凭据提示弹窗 -->
  <a-modal
    v-model:open="credModal.open"
    :title="`工位「${credModal.stationName}」连接凭据`"
    ok-text="我已保存"
    :cancel-button-props="{ style: { display: 'none' } }"
    width="480px"
    centered
    @ok="credModal.open = false"
  >
    <p class="muted" style="margin:6px 0 12px">请记录以下凭据并配置到工位边缘客户端，关闭后密钥将不再明文显示：</p>
    <div v-if="credModal.creds" style="display:flex;flex-direction:column;gap:10px">
      <div class="row between"><span class="muted">MQTT 用户名</span><span class="mono">{{ credModal.creds.mqtt_username }}</span></div>
      <div v-if="credModal.creds.mqtt_password" class="row between">
        <span class="muted">MQTT 密码</span>
        <div class="row" style="gap:6px"><code class="mono">{{ credModal.creds.mqtt_password }}</code><a-button size="small" @click="copyText(credModal.creds!.mqtt_password!)">复制</a-button></div>
      </div>
      <div v-if="credModal.creds.api_token" class="row between">
        <span class="muted">API Token</span>
        <div class="row" style="gap:6px"><code class="mono">{{ credModal.creds.api_token }}</code><a-button size="small" @click="copyText(credModal.creds!.api_token!)">复制</a-button></div>
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
.stations-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
  gap: 18px;
  padding: 18px;
  align-items: stretch;
}
.station-card {
  position: relative;
  overflow: hidden;
  background: linear-gradient(180deg, rgba(20, 36, 58, 0.72) 0%, var(--surface-2) 100%);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 16px 18px 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: border-color 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease;
}
.station-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: rgba(148, 163, 184, 0.25);
}
.station-card.online::before {
  background: linear-gradient(90deg, var(--good, #22c55e), var(--accent, #2ed3e6));
}
.station-card:hover {
  border-color: rgba(46, 211, 230, 0.42);
  transform: translateY(-2px);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.24);
}
.stn-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.stn-title-wrap {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1;
}
.stn-ico {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--muted);
  background: rgba(148, 163, 184, 0.1);
  border: 1px solid rgba(148, 163, 184, 0.18);
}
.stn-ico.online {
  color: var(--accent);
  background: rgba(46, 211, 230, 0.12);
  border-color: rgba(46, 211, 230, 0.3);
}
.stn-title-text {
  min-width: 0;
  flex: 1;
}
.stn-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.stn-name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stn-code {
  flex: none;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--accent-text, var(--accent));
  background: var(--accent-soft, rgba(46, 211, 230, 0.12));
  border: 1px solid rgba(46, 211, 230, 0.22);
}
.stn-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stn-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
}
.stn-kpi-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.stn-kpi {
  background: rgba(9, 19, 34, 0.5);
  border: 1px solid rgba(148, 163, 184, 0.12);
  border-radius: 8px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stn-kpi-lb {
  font-size: 11px;
  color: var(--muted);
}
.stn-kpi-val {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stn-kpi-val small {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--muted);
  margin-left: 3px;
}
.stn-meta {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(9, 19, 34, 0.35);
  border: 1px solid rgba(148, 163, 184, 0.1);
}
.stn-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
}
.stn-meta-k {
  flex: none;
  color: var(--muted);
  font-size: 12px;
}
.stn-meta-v {
  min-width: 0;
  text-align: right;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stn-api-val {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.stn-api-val .url {
  color: var(--accent);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stn-token-pill {
  flex: none;
  font-size: 10.5px;
  line-height: 1.3;
  padding: 1px 6px;
  border-radius: 999px;
  color: var(--good, #22c55e);
  background: rgba(34, 197, 94, 0.12);
  border: 1px solid rgba(34, 197, 94, 0.28);
}
.stn-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
.stn-beat {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--muted);
}
.hint-text {
  font-size: 11.5px;
  color: var(--muted, #B6CADC);
  margin-left: 6px;
  font-weight: 400;
}
.dev-name-cell {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-width: 0;
}
.dev-name-cell .cell-ellipsis {
  width: auto;
  min-width: 0;
}
.dev-link-ico {
  display: inline-flex;
  align-items: center;
  color: var(--accent-text);
  flex: none;
  cursor: help;
}
.dev-st-tip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: help;
}
.dev-st-ico {
  color: var(--faint);
  flex: none;
  transition: color 0.15s ease;
}
.dev-st-tip:hover .dev-st-ico {
  color: var(--muted);
}
@media (max-width: 640px) {
  .stations-grid {
    grid-template-columns: 1fr;
  }
  .stn-kpi-row {
    grid-template-columns: 1fr;
  }
}
</style>
