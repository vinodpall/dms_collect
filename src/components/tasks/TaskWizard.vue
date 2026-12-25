<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import {
  ApiError,
  conveyorApi,
  datasetsApi,
  tasksApi,
  teleopApi,
  usersApi,
  type CollectTaskItem,
  type CollectTaskPayload,
  type ConveyorStatusOut,
  type DatasetOptionOut,
  type SceneItem,
  type StationItem,
  type TeleopMonitorOut,
  type UserItem,
} from '@/api'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { cfgText, DV_ST, useDevices, type Device } from '@/stores/devices'
import { saveTaskEnvSnapshot } from '@/stores/tasks'
import { confirmDlg } from '@/composables/confirm'
import { toast } from '@/composables/toast'

const props = defineProps<{
  open: boolean
  task?: CollectTaskItem | null
}>()

const emit = defineEmits<{
  close: []
  saved: [task: CollectTaskItem, autoStarted: boolean]
  openTask: [id: number]
}>()

const dict = useDict()
const session = useSession()
const devicesStore = useDevices()

const isEdit = computed(() => Boolean(props.task?.id))
const modalTitle = computed(() => (isEdit.value ? `编辑采集任务 #${props.task?.id}` : '新建采集任务'))
const modalWidth = computed(() => (isEdit.value ? 620 : 740))

const STEP_LABELS = ['采集方式与配置', '工位与设备选择', '环境自检与确认']
const step = ref<1 | 2 | 3>(1)

const datasetOpts = ref<DatasetOptionOut[]>([])
const datasetLoading = ref(false)
const userOpts = ref<UserItem[]>([])
const usersLoading = ref(false)
const submitting = ref(false)
const submitMode = ref<'draft' | 'ready' | 'start' | 'update' | null>(null)
const langDirty = ref(false)

const canPickOperator = computed(() => session.allowed('users'))
const sceneList = computed<SceneItem[]>(() => (dict.scenes || []).filter((s) => s.is_active))

/* 步骤 1：方式与配置 */
const collectMode = ref<'vr' | 'umi'>('vr')
const form = reactive({
  name: '',
  scene_id: undefined as number | undefined,
  spec: '',
  dsMode: 'existing' as 'existing' | 'new',
  dataset_id: undefined as number | undefined,
  dataset_name: '',
  target_count: 50 as number | undefined,
  operator_id: undefined as number | undefined,
  lang_instruction: '',
  note: '',
})

const err = reactive({
  name: '',
  scene: '',
  dataset: '',
})

/* 步骤 2：工位与设备 */
const selectedStationId = ref<number | null>(null)
const selectedDeviceIds = ref<number[]>([])
const devicesLoading = ref(false)

/* 步骤 3：环境自检 */
const checking = ref(false)
const checkedAt = ref<string | null>(null)
const teleopMonitor = ref<TeleopMonitorOut | null>(null)
const conveyorStatus = ref<ConveyorStatusOut | null>(null)
const envConfirmed = ref(false)

const curScene = computed(() =>
  sceneList.value.find((s) => s.id === form.scene_id) ||
  (dict.scenes || []).find((s) => s.id === form.scene_id) ||
  null,
)

const specOptions = computed(() =>
  (curScene.value?.specs || []).map((v) => ({ value: String(v) })),
)

const datasetSelectOpts = computed(() =>
  datasetOpts.value.map((d) => ({ value: d.id, label: `${d.code} · ${d.name}` })),
)

const operatorSelectOpts = computed(() =>
  userOpts.value.map((u) => ({
    value: u.id,
    label: `${u.full_name} (${u.username})`,
  })),
)

const stations = computed<StationItem[]>(() => devicesStore.stations)
const stationSelectOpts = computed(() =>
  stations.value.map((s) => {
    const devCount = devicesStore.list.filter((d) => d.stationId === s.id).length
    return {
      value: s.id,
      label: `${s.name} (${s.code}) · ${s.is_online ? '在线' : '离线'} · ${devCount} 台设备`,
    }
  }),
)

const selectedStation = computed<StationItem | null>(() =>
  selectedStationId.value != null
    ? stations.value.find((s) => s.id === selectedStationId.value) || null
    : null,
)

const stationDevices = computed<Device[]>(() => {
  if (selectedStationId.value != null) {
    return devicesStore.list.filter((d) => d.stationId === selectedStationId.value)
  }
  if (!stations.value.length) return devicesStore.list
  return []
})

const selectedDevices = computed<Device[]>(() => {
  const idSet = new Set(selectedDeviceIds.value)
  return stationDevices.value.filter((d) => idSet.has(d.numericId))
})

const selectedRiskDevices = computed(() =>
  selectedDevices.value.filter((d) => d.st !== 'online' || !d.calib || d.occupiedTaskId != null),
)

function selectAllStationDevices() {
  selectedDeviceIds.value = stationDevices.value.map((d) => d.numericId)
}

function clearStationDevices() {
  selectedDeviceIds.value = []
}

function toggleDevice(id: number) {
  if (selectedDeviceIds.value.includes(id)) {
    selectedDeviceIds.value = selectedDeviceIds.value.filter((x) => x !== id)
  } else {
    selectedDeviceIds.value = [...selectedDeviceIds.value, id]
  }
}

function applyStation(stationId: number | null) {
  selectedStationId.value = stationId
  selectedDeviceIds.value = stationDevices.value.map((d) => d.numericId)
}

function pickDefaultStation() {
  if (!stations.value.length) {
    selectedStationId.value = null
    selectedDeviceIds.value = devicesStore.list.map((d) => d.numericId)
    return
  }
  const stillExists = selectedStationId.value != null && stations.value.some((s) => s.id === selectedStationId.value)
  if (!stillExists) {
    const preferred = stations.value.find((s) => s.is_online) ?? stations.value[0]
    applyStation(preferred.id)
  }
}

async function ensureDevicesLoaded(force = false) {
  if (!force && (devicesStore.stations.length || devicesStore.list.length)) {
    if (selectedStationId.value === null && (stations.value.length || devicesStore.list.length)) {
      pickDefaultStation()
    }
    return
  }
  devicesLoading.value = true
  try {
    await devicesStore.fetchAll()
    pickDefaultStation()
  } catch {
    /* keep existing state */
  } finally {
    devicesLoading.value = false
  }
}

async function refreshDeviceLedger() {
  const prevStation = selectedStationId.value
  const prevSelected = new Set(selectedDeviceIds.value)
  devicesLoading.value = true
  try {
    await devicesStore.fetchAll()
    if (prevStation != null && stations.value.some((s) => s.id === prevStation)) {
      selectedStationId.value = prevStation
      const validIds = stationDevices.value.map((d) => d.numericId)
      const kept = validIds.filter((id) => prevSelected.has(id))
      selectedDeviceIds.value = kept.length ? kept : validIds
    } else {
      pickDefaultStation()
    }
    toast('设备台账已刷新')
  } catch {
    toast('刷新设备台账失败', { type: 'warn' })
  } finally {
    devicesLoading.value = false
  }
}

async function loadDatasetOptions(sceneId?: number) {
  datasetLoading.value = true
  try {
    const opts = await datasetsApi.getOptions(sceneId ? { scene_id: sceneId } : undefined)
    datasetOpts.value = Array.isArray(opts) ? opts : []
    if (!isEdit.value) {
      if (datasetOpts.value.length === 0) {
        form.dataset_id = undefined
        if (form.dsMode === 'existing') form.dsMode = 'new'
      } else if (form.dsMode === 'existing' && !datasetOpts.value.some((d) => d.id === form.dataset_id)) {
        form.dataset_id = datasetOpts.value[0]?.id
      }
    } else if (
      form.dsMode === 'existing' &&
      form.dataset_id != null &&
      !datasetOpts.value.some((d) => d.id === form.dataset_id) &&
      props.task?.dataset_name
    ) {
      datasetOpts.value = [
        {
          id: form.dataset_id,
          code: props.task.dataset_code || `#${form.dataset_id}`,
          name: props.task.dataset_name,
          scene_id: form.scene_id || 0,
          status: '',
        },
        ...datasetOpts.value,
      ]
    }
  } catch {
    datasetOpts.value = []
    if (!isEdit.value) form.dataset_id = undefined
  } finally {
    datasetLoading.value = false
  }
}

async function loadUsersIfAllowed() {
  if (!canPickOperator.value || userOpts.value.length) return
  usersLoading.value = true
  try {
    const res = await usersApi.list({ page: 1, size: 100, is_active: true })
    userOpts.value = Array.isArray(res?.items) ? res.items : []
  } catch {
    userOpts.value = []
  } finally {
    usersLoading.value = false
  }
}

function clearErrors() {
  err.name = ''
  err.scene = ''
  err.dataset = ''
}

function initForm() {
  clearErrors()
  langDirty.value = false
  step.value = 1
  collectMode.value = 'vr'
  selectedStationId.value = null
  selectedDeviceIds.value = []
  checkedAt.value = null
  teleopMonitor.value = null
  conveyorStatus.value = null
  envConfirmed.value = false
  submitMode.value = null

  if (props.task) {
    form.name = props.task.name || ''
    form.scene_id = props.task.scene_id
    form.spec = props.task.spec || ''
    form.dsMode = props.task.dataset_id ? 'existing' : 'new'
    form.dataset_id = props.task.dataset_id ?? undefined
    form.dataset_name = ''
    form.target_count = props.task.target_count ?? 50
    form.operator_id = props.task.operator_id ?? undefined
    form.lang_instruction = props.task.lang_instruction || ''
    form.note = props.task.note || ''
    langDirty.value = true
  } else {
    const firstScene = sceneList.value[0] || dict.scenes[0]
    form.name = ''
    form.scene_id = firstScene?.id
    form.spec = firstScene?.specs?.[0] ? String(firstScene.specs[0]) : ''
    form.dsMode = 'existing'
    form.dataset_id = undefined
    form.dataset_name = ''
    form.target_count = 50
    form.operator_id = undefined
    form.lang_instruction = firstScene?.lang_template || ''
    form.note = ''
  }
}

watch(
  () => props.open,
  async (open) => {
    if (!open) return
    if (!dict.scenes.length) {
      await dict.fetchAll().catch(() => {})
    }
    initForm()
    await Promise.allSettled([
      loadDatasetOptions(form.scene_id),
      loadUsersIfAllowed(),
      !isEdit.value ? ensureDevicesLoaded(false) : Promise.resolve(),
    ])
  },
  { immediate: true },
)

watch(
  () => form.scene_id,
  (newId, oldId) => {
    if (!props.open || newId === oldId) return
    if (!isEdit.value) {
      const sc = curScene.value
      if (sc && !langDirty.value) {
        form.lang_instruction = sc.lang_template || ''
      }
      if (sc?.specs?.length && !form.spec) {
        form.spec = String(sc.specs[0])
      }
      form.dataset_id = undefined
    }
    loadDatasetOptions(newId)
  },
)

function validateStep1(): boolean {
  clearErrors()
  form.name = form.name.trim()
  if (!form.name) err.name = '请填写任务名称'
  if (!form.scene_id) err.scene = '请选择采集场景'
  if (form.dsMode === 'existing') {
    if (!form.dataset_id) err.dataset = '请选择目标数据集'
  } else if (!form.dataset_name.trim()) {
    err.dataset = '请输入新数据集名称'
  }
  return !err.name && !err.scene && !err.dataset
}

async function goStep2() {
  if (!validateStep1()) return
  step.value = 2
  await ensureDevicesLoaded(false)
}

async function goStep3() {
  if (stationDevices.value.length > 0 && selectedDeviceIds.value.length === 0) {
    toast('当前工位下有设备，请至少勾选 1 台设备后再继续', { type: 'warn' })
    return
  }
  step.value = 3
  envConfirmed.value = false
  await runEnvCheck()
}

function nowTimeStr(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function runEnvCheck() {
  checking.value = true
  try {
    const [, monRes, cvRes] = await Promise.allSettled([
      devicesStore.fetchAll(),
      teleopApi.getMonitor(),
      conveyorApi.getStatus(),
    ])
    if (monRes.status === 'fulfilled') teleopMonitor.value = monRes.value
    if (cvRes.status === 'fulfilled') conveyorStatus.value = cvRes.value
    checkedAt.value = nowTimeStr()
  } finally {
    checking.value = false
  }
}

interface EnvCheckRow {
  key: string
  label: string
  detail: string
  level: 'ok' | 'warn' | 'crit'
  statusText: string
}

const envCheckRows = computed<EnvCheckRow[]>(() => {
  const rows: EnvCheckRow[] = []
  const st = selectedStation.value
  if (st) {
    rows.push({
      key: 'station-online',
      label: `工位「${st.name}」在线状态`,
      detail: st.ip ? `主机 ${st.ip}${st.client_ver ? ` · 客户端 ${st.client_ver}` : ''}` : '主机地址未上报',
      level: st.is_online ? 'ok' : 'crit',
      statusText: st.is_online ? '在线' : '离线',
    })
    const disk = st.disk_free_gb
    rows.push({
      key: 'station-disk',
      label: '工位剩余磁盘空间',
      detail: disk != null ? `剩余 ${disk.toFixed(1)} GB（建议 ≥ 50 GB）` : '暂未上报磁盘信息，请现场确认',
      level: disk == null ? 'warn' : disk >= 50 ? 'ok' : 'warn',
      statusText: disk == null ? '待确认' : disk >= 50 ? '充足' : '偏低',
    })
  } else {
    rows.push({
      key: 'station-none',
      label: '采集工位',
      detail: '未选择已登记工位，请确认现场工作站运行正常',
      level: 'warn',
      statusText: '待确认',
    })
  }

  const mon = teleopMonitor.value
  if (!mon) {
    rows.push({
      key: 'teleop-online',
      label: '遥操作控制程序',
      detail: '暂未获取到状态上报',
      level: 'warn',
      statusText: '待检测',
    })
  } else {
    const ageTxt = mon.reported_age_s != null ? `最近上报 ${mon.reported_age_s.toFixed(1)}s 前` : ''
    rows.push({
      key: 'teleop-online',
      label: '遥操作控制程序',
      detail: mon.online
        ? [mon.session_label || '在线就绪', mon.capture_label, ageTxt].filter(Boolean).join(' · ')
        : '控制程序当前离线，创建开始后可在任务控制台一键启动控制程序与 VR/语音',
      level: mon.online ? 'ok' : 'warn',
      statusText: mon.online ? '在线' : '离线',
    })
    if (mon.error) {
      rows.push({
        key: 'teleop-error',
        label: '控制程序异常信息',
        detail: mon.error,
        level: 'crit',
        statusText: '异常',
      })
    }
  }

  if (conveyorStatus.value?.online && conveyorStatus.value.estop) {
    rows.push({
      key: 'conveyor-estop',
      label: '产线辊道急停状态',
      detail: '检测到急停已触发，请先现场物理复位',
      level: 'crit',
      statusText: '急停锁定',
    })
  }

  return rows
})

const selectedDeviceChecks = computed<EnvCheckRow[]>(() =>
  selectedDevices.value.map((d) => {
    const issues: string[] = []
    let level: 'ok' | 'warn' | 'crit' = 'ok'
    if (d.st !== 'online') {
      issues.push(`状态：${DV_ST[d.st][1]}`)
      level = 'crit'
    }
    if (!d.calib) {
      issues.push('未完成标定')
      if (level === 'ok') level = 'warn'
    }
    if (d.occupiedTaskId != null) {
      issues.push(`被 ${d.occupiedTaskCode || `任务#${d.occupiedTaskId}`} 占用`)
      if (level === 'ok') level = 'warn'
    }
    return {
      key: `dev-${d.numericId}`,
      label: `${d.name} (${d.id})`,
      detail: issues.length ? issues.join(' · ') : `${d.type} · ${cfgText(d.type, d.cfg)} · 已标定且空闲`,
      level,
      statusText: level === 'ok' ? '正常' : level === 'warn' ? '需注意' : '异常',
    }
  }),
)

const teleopDeviceChecks = computed(() => {
  const devs = teleopMonitor.value?.online ? teleopMonitor.value.devices ?? [] : []
  return devs.map((d) => {
    const level: 'ok' | 'warn' | 'crit' = !d.connected || d.error ? 'crit' : (d.dropped_frames ?? 0) > 0 ? 'warn' : 'ok'
    return {
      key: d.key,
      name: d.name,
      type: d.type === 'arm' ? '机械臂' : d.type === 'hand' ? '灵巧手' : d.type === 'camera' ? '相机' : d.type,
      connected: d.connected,
      age_ms: d.age_ms,
      dropped_frames: d.dropped_frames,
      error: d.error,
      level,
    }
  })
})

const attentionCount = computed(() => {
  const envBad = envCheckRows.value.filter((r) => r.level !== 'ok').length
  const devBad = selectedDeviceChecks.value.filter((r) => r.level !== 'ok').length
  const liveBad = teleopDeviceChecks.value.filter((r) => r.level !== 'ok').length
  return envBad + devBad + liveBad
})

function buildPayload(draft?: boolean): CollectTaskPayload {
  const payload: CollectTaskPayload = {
    name: form.name.trim(),
    scene_id: form.scene_id!,
    target_count:
      typeof form.target_count === 'number' && Number.isFinite(form.target_count)
        ? Math.max(1, Math.round(form.target_count))
        : 50,
    lang_instruction: form.lang_instruction.trim(),
    note: form.note.trim(),
    spec: form.spec.trim(),
  }
  if (form.dsMode === 'existing') {
    payload.dataset_id = form.dataset_id
  } else {
    payload.dataset_name = form.dataset_name.trim()
  }
  if (form.operator_id != null) {
    payload.operator_id = form.operator_id
  }
  if (draft !== undefined) {
    payload.draft = draft
  }
  return payload
}

function persistSnapshot(taskId: number) {
  if (isEdit.value) return
  saveTaskEnvSnapshot(taskId, {
    mode: collectMode.value,
    stationId: selectedStationId.value,
    stationName: selectedStation.value?.name || undefined,
    deviceIds: selectedDevices.value.map((d) => d.numericId),
    deviceLabels: selectedDevices.value.map((d) => `${d.name} (${d.id})`),
    checkedAt: checkedAt.value,
  })
}

function extractOccupant(data: any): { id?: number; label: string } {
  const src = data?.task && typeof data.task === 'object' ? data.task : data
  const idRaw = src?.id ?? src?.task_id
  const id = typeof idRaw === 'number' ? idRaw : Number.isFinite(Number(idRaw)) ? Number(idRaw) : undefined
  const code = src?.code ?? src?.task_code
  const name = src?.name ?? src?.task_name
  const parts = [code, name].filter(Boolean)
  const label = parts.length ? parts.join(' · ') : id ? `任务 #${id}` : '另一项任务'
  return { id, label }
}

async function saveDraft() {
  if (!validateStep1()) {
    step.value = 1
    return
  }
  if (submitting.value) return
  submitting.value = true
  submitMode.value = 'draft'
  try {
    const created = await tasksApi.create(buildPayload(true))
    persistSnapshot(created.id)
    toast('草稿已保存')
    emit('saved', created, false)
    emit('close')
  } catch (e: any) {
    toast(e?.message || '保存草稿失败', { type: 'crit' })
  } finally {
    submitting.value = false
    submitMode.value = null
  }
}

async function saveEdit() {
  if (!validateStep1() || submitting.value || !props.task) return
  submitting.value = true
  submitMode.value = 'update'
  try {
    const { draft: _ignore, ...updatePayload } = buildPayload()
    const updated = await tasksApi.update(props.task.id, updatePayload)
    toast('任务信息已更新')
    emit('saved', updated, false)
    emit('close')
  } catch (e: any) {
    toast(e?.message || '更新任务失败', { type: 'crit' })
  } finally {
    submitting.value = false
    submitMode.value = null
  }
}

async function createTask(autoStart: boolean) {
  if (!validateStep1()) {
    step.value = 1
    return
  }
  if (!envConfirmed.value) {
    toast('请先勾选确认已完成环境与硬件检查', { type: 'warn' })
    return
  }
  if (submitting.value) return
  submitting.value = true
  submitMode.value = autoStart ? 'start' : 'ready'

  let created: CollectTaskItem | null = null
  try {
    created = await tasksApi.create(buildPayload(false))
    persistSnapshot(created.id)
  } catch (e: any) {
    toast(e?.message || '创建任务失败', { type: 'crit' })
    submitting.value = false
    submitMode.value = null
    return
  }

  if (!autoStart) {
    toast('采集任务已创建为「待开始」')
    emit('saved', created, false)
    emit('close')
    submitting.value = false
    submitMode.value = null
    return
  }

  try {
    const started = await tasksApi.transition(created.id, 'start')
    toast('任务已创建并开始采集')
    emit('saved', started, true)
    emit('close')
  } catch (e: any) {
    emit('saved', created, false)
    emit('close')
    const code = e instanceof ApiError ? e.code : -1
    if (code === 40902) {
      const occ = extractOccupant(e?.data)
      if (occ.id) {
        const go = await confirmDlg({
          title: '已有任务正在采集中',
          msg: `任务已创建为「待开始」，但当前被「${occ.label}」占用无法立即启动采集。是否前往查看占用任务？`,
          ok: '查看占用任务',
        })
        if (go) emit('openTask', occ.id)
      } else {
        toast(`任务已创建为「待开始」，但当前被「${occ.label}」占用无法立即启动`, { type: 'warn' })
      }
    } else {
      toast(`任务已创建（待开始），自动启动失败：${e?.message || '请稍后在任务详情中启动'}`, { type: 'warn' })
    }
  } finally {
    submitting.value = false
    submitMode.value = null
  }
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 16)
}
</script>

<template>
  <a-modal
    :open="open"
    :title="modalTitle"
    :width="modalWidth"
    :footer="null"
    centered
    destroy-on-close
    @cancel="emit('close')"
  >
    <!-- 新建模式：3 步进度条 -->
    <div v-if="!isEdit" class="steps tw-steps">
      <div
        v-for="(label, idx) in STEP_LABELS"
        :key="label"
        class="step"
        :class="idx + 1 < step ? 'done' : idx + 1 === step ? 'cur' : ''"
      >
        <span class="n">
          <AppIcon v-if="idx + 1 < step" name="check" size="sm" />
          <template v-else>{{ idx + 1 }}</template>
        </span>
        <span class="t">{{ label }}</span>
        <span class="bar" />
      </div>
    </div>

    <!-- 步骤 1（以及编辑模式）：采集方式与基础配置 -->
    <div v-if="isEdit || step === 1" class="tw-scroll-body">
      <div v-if="!isEdit" class="tw-mode-block">
        <div class="tw-field-lbl">采集方式 <span class="tw-req">*</span></div>
        <div class="tw-mode-grid">
          <button
            type="button"
            class="tw-mode-card"
            :class="{ active: collectMode === 'vr' }"
            @click="collectMode = 'vr'"
          >
            <div class="row between" style="width:100%">
              <span class="tw-mode-title">VR 遥操作</span>
              <StatusBadge kind="info" text="已支持" />
            </div>
            <p class="muted">VR 头显 + 遥操作机械臂/灵巧手 + 头部相机，对接实时采集任务</p>
          </button>

          <button
            type="button"
            class="tw-mode-card is-disabled"
            disabled
            aria-disabled="true"
          >
            <div class="row between" style="width:100%">
              <span class="tw-mode-title">UMI 手持</span>
              <span class="tag">暂不可选</span>
            </div>
            <p class="muted">当前阶段暂不支持新建 UMI 采集任务，请使用服务器目录导入或本地目录上传</p>
          </button>
        </div>
      </div>

      <a-form layout="vertical" class="tw-form">
        <div class="tw-row-2">
          <a-form-item
            label="任务名称"
            required
            :validate-status="err.name ? 'error' : ''"
            :help="err.name || undefined"
          >
            <a-input
              v-model:value="form.name"
              :maxlength="80"
              placeholder="如：轮毂第 1 批"
            />
          </a-form-item>

          <a-form-item
            label="采集场景"
            required
            :validate-status="err.scene ? 'error' : ''"
            :help="err.scene || undefined"
          >
            <a-select
              v-model:value="form.scene_id"
              placeholder="请选择场景"
              show-search
              option-filter-prop="label"
              :options="sceneList.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))"
            />
          </a-form-item>
        </div>

        <a-form-item
          required
          :validate-status="err.dataset ? 'error' : ''"
          :help="err.dataset || undefined"
        >
          <template #label>
            <div class="tw-ds-label">
              <span>目标数据集</span>
              <a-radio-group v-model:value="form.dsMode" size="small" button-style="solid">
                <a-radio-button value="existing" :disabled="!datasetOpts.length">
                  已有数据集{{ datasetOpts.length ? ` (${datasetOpts.length})` : '' }}
                </a-radio-button>
                <a-radio-button value="new">新建数据集</a-radio-button>
              </a-radio-group>
            </div>
          </template>
          <a-select
            v-if="form.dsMode === 'existing'"
            v-model:value="form.dataset_id"
            :loading="datasetLoading"
            show-search
            option-filter-prop="label"
            placeholder="选择该场景下的已有数据集"
            :options="datasetSelectOpts"
          />
          <a-input
            v-else
            v-model:value="form.dataset_name"
            :maxlength="80"
            allow-clear
            placeholder="输入新数据集名称（不可与 UMI 等其他来源混用）"
          />
        </a-form-item>

        <div class="tw-row-3">
          <a-form-item label="工件规格 (spec)">
            <a-auto-complete
              v-model:value="form.spec"
              :options="specOptions"
              allow-clear
              placeholder="如：19"
            />
          </a-form-item>

          <a-form-item label="目标条数">
            <a-input-number
              v-model:value="form.target_count"
              :min="1"
              :max="10000"
              style="width:100%"
              placeholder="50"
            />
          </a-form-item>

          <a-form-item label="指派操作员">
            <a-select
              v-if="canPickOperator"
              v-model:value="form.operator_id"
              :loading="usersLoading"
              allow-clear
              show-search
              option-filter-prop="label"
              placeholder="默认当前用户"
              :options="operatorSelectOpts"
            />
            <a-input
              v-else
              :value="session.info.user ? `${session.info.user}（当前用户）` : '当前登录用户'"
              disabled
            />
          </a-form-item>
        </div>

        <a-form-item label="语言指令 (lang_instruction)">
          <a-input
            v-model:value="form.lang_instruction"
            :maxlength="200"
            placeholder="选填，用于训练样本语言描述"
            @change="langDirty = true"
          />
        </a-form-item>

        <a-form-item label="备注" style="margin-bottom:0 !important">
          <a-textarea
            v-model:value="form.note"
            :rows="2"
            :maxlength="200"
            placeholder="选填，记录批次注意事项、工装状态等"
          />
        </a-form-item>
      </a-form>
    </div>

    <!-- 步骤 2：工位与设备选择 -->
    <div v-else-if="step === 2" class="tw-scroll-body">
      <div class="tw-station-bar">
        <div class="row wrap" style="gap:8px;flex:1;min-width:0">
          <span class="muted" style="font-size:12.5px;white-space:nowrap">采集工位</span>
          <a-select
            v-if="stations.length"
            :value="selectedStationId"
            style="min-width:260px;flex:1;max-width:400px"
            placeholder="选择采集工位"
            :options="stationSelectOpts"
            @change="(val: any) => applyStation(Number(val))"
          />
          <span v-else class="muted" style="font-size:12.5px">暂未登记工位，以下展示全部设备台账</span>
        </div>
        <a-button size="small" :loading="devicesLoading" @click="refreshDeviceLedger">
          <AppIcon name="refresh" size="sm" />刷新设备台账
        </a-button>
      </div>

      <div v-if="selectedStation" class="tw-meta-strip">
        <span><em class="muted">状态</em> <StatusBadge :kind="selectedStation.is_online ? 'good' : 'crit'" :text="selectedStation.is_online ? '在线' : '离线'" /></span>
        <span><em class="muted">主机地址</em> <b class="mono">{{ selectedStation.ip || '未上报' }}</b></span>
        <span><em class="muted">客户端</em> <b class="mono">{{ selectedStation.client_ver || '—' }}</b></span>
        <span><em class="muted">剩余磁盘</em> <b class="mono">{{ selectedStation.disk_free_gb != null ? `${selectedStation.disk_free_gb.toFixed(1)} GB` : '—' }}</b></span>
        <span><em class="muted">最近心跳</em> <b class="mono">{{ fmtTime(selectedStation.last_seen_at) }}</b></span>
      </div>

      <a-spin :spinning="devicesLoading">
        <template v-if="stationDevices.length">
          <div class="row between" style="margin-bottom:8px">
            <span style="font-size:13px;font-weight:500">
              本工位设备（默认全部选中，可取消勾选）
            </span>
            <div class="row" style="gap:4px">
              <a-button size="small" type="link" style="padding:0 4px" @click="selectAllStationDevices">全选本工位</a-button>
              <a-button size="small" type="link" style="padding:0 4px" @click="clearStationDevices">清空选择</a-button>
            </div>
          </div>

          <div class="tw-dev-grid">
            <button
              v-for="d in stationDevices"
              :key="d.numericId"
              type="button"
              class="tw-dev-card"
              :class="{ on: selectedDeviceIds.includes(d.numericId) }"
              @click="toggleDevice(d.numericId)"
            >
              <span class="tw-ck">
                <AppIcon v-if="selectedDeviceIds.includes(d.numericId)" name="check" size="sm" />
              </span>
              <span class="tw-dev-info">
                <b class="cell-ellipsis" :title="d.name">{{ d.name }}</b>
                <small class="muted cell-ellipsis">
                  <span class="mono">{{ d.id }}</span> · {{ d.type }} · {{ cfgText(d.type, d.cfg) }}
                </small>
                <span class="row wrap" style="gap:4px;margin-top:4px">
                  <StatusBadge :kind="DV_ST[d.st][0]" :text="DV_ST[d.st][1]" />
                  <StatusBadge :kind="d.calib ? 'good' : 'warn'" :text="d.calib ? '已标定' : '未标定'" plain />
                  <StatusBadge v-if="d.occupiedTaskId != null" kind="warn" :text="`占用 ${d.occupiedTaskCode || `#${d.occupiedTaskId}`}`" plain />
                </span>
              </span>
            </button>
          </div>
        </template>
        <EmptyState
          v-else
          icon="cpu"
          :title="selectedStation ? '该工位下暂无已绑定设备' : '设备管理中暂无已登记设备'"
          desc="可前往「设备管理」维护工位与设备台账，或直接进入下一步进行实时环境自检"
        />
      </a-spin>

      <div v-if="selectedRiskDevices.length" class="callout warn">
        <AppIcon name="alert" size="sm" />
        <span>
          已选设备中有 {{ selectedRiskDevices.length }} 台存在离线、故障、维护中、未标定或被占用情况，建议在下一步环境自检中重点确认。
        </span>
      </div>

      <div class="tw-summary">
        <span><em class="muted">采集方式</em> <b>VR 遥操作</b></span>
        <span><em class="muted">采集工位</em> <b>{{ selectedStation?.name || '未指定工位' }}</b></span>
        <span><em class="muted">已选设备</em> <b class="num">{{ selectedDevices.length }} / {{ stationDevices.length }} 台</b></span>
      </div>
    </div>

    <!-- 步骤 3：环境自检与硬件检查 -->
    <div v-else class="tw-scroll-body">
      <div class="row between" style="gap:10px;flex-wrap:wrap">
        <div class="row" style="gap:8px;align-items:center">
          <b style="font-size:14px">环境与硬件自检</b>
          <span v-if="checkedAt" class="muted mono" style="font-size:12px">检测时间 {{ checkedAt }}</span>
        </div>
        <a-button size="small" :loading="checking" @click="runEnvCheck">
          <AppIcon v-if="!checking" name="refresh" size="sm" />重新自检
        </a-button>
      </div>

      <a-alert
        v-if="attentionCount > 0"
        type="warning"
        show-icon
        :message="`当前发现 ${attentionCount} 项需关注或异常，建议现场排查后点击「重新自检」`"
      />
      <a-alert
        v-else-if="checkedAt"
        type="success"
        show-icon
        message="当前所检环境与硬件状态均正常"
      />

      <a-spin :spinning="checking">
        <div class="tw-chk-sections">
          <!-- 1. 环境与控制程序检查 -->
          <div class="tw-chk-box">
            <div class="tw-chk-title">1. 环境与控制程序检查</div>
            <div class="tw-chk-list">
              <div v-for="r in envCheckRows" :key="r.key" class="tw-chk-row" :class="r.level">
                <AppIcon :name="r.level === 'ok' ? 'check' : 'alert'" size="sm" />
                <span class="grow">
                  <b>{{ r.label }}</b>
                  <span class="muted" style="margin-left:6px;font-size:12px">{{ r.detail }}</span>
                </span>
                <StatusBadge :kind="r.level === 'ok' ? 'good' : r.level === 'warn' ? 'warn' : 'crit'" :text="r.statusText" />
              </div>
            </div>
          </div>

          <!-- 2. 已选台账设备硬件检查 -->
          <div class="tw-chk-box">
            <div class="tw-chk-title">2. 已选台账设备检查（{{ selectedDeviceChecks.length }} 台）</div>
            <div v-if="selectedDeviceChecks.length" class="tw-chk-list">
              <div v-for="r in selectedDeviceChecks" :key="r.key" class="tw-chk-row" :class="r.level">
                <AppIcon :name="r.level === 'ok' ? 'check' : 'alert'" size="sm" />
                <span class="grow">
                  <b>{{ r.label }}</b>
                  <span class="muted" style="margin-left:6px;font-size:12px">{{ r.detail }}</span>
                </span>
                <StatusBadge :kind="r.level === 'ok' ? 'good' : r.level === 'warn' ? 'warn' : 'crit'" :text="r.statusText" />
              </div>
            </div>
            <div v-else class="muted" style="font-size:12.5px">未选择台账设备，请在现场确认硬件连接正常</div>
          </div>

          <!-- 3. 遥操作实时硬件检查 -->
          <div class="tw-chk-box">
            <div class="tw-chk-title">3. 遥操作实时硬件检查</div>
            <div v-if="teleopDeviceChecks.length" class="tw-chk-list">
              <div v-for="d in teleopDeviceChecks" :key="d.key" class="tw-chk-row" :class="d.level">
                <AppIcon :name="d.level === 'ok' ? 'check' : 'alert'" size="sm" />
                <span class="grow">
                  <b>{{ d.name }}</b>
                  <span class="tag" style="margin-left:6px">{{ d.type }}</span>
                  <span class="muted mono" style="margin-left:6px;font-size:12px">
                    <template v-if="d.age_ms != null">延迟 {{ Math.round(d.age_ms) }} ms</template>
                    <template v-if="d.dropped_frames != null"> · 丢帧 {{ d.dropped_frames }}</template>
                    <template v-if="d.error"> · {{ d.error }}</template>
                  </span>
                </span>
                <StatusBadge :kind="d.connected ? 'good' : 'crit'" :text="d.connected ? '已连接' : '断开'" />
              </div>
            </div>
            <div v-else class="muted" style="font-size:12.5px">
              {{ teleopMonitor?.online ? '控制程序暂未上报具体子设备清单' : '控制程序当前离线，无法读取子设备实时状态；创建开始后可在任务控制台一键启动控制程序与 VR/语音。' }}
            </div>
          </div>

          <!-- 4. 现场复位指引与人工确认 -->
          <div v-if="curScene?.reset_desc" class="callout info">
            <AppIcon name="info" size="sm" />
            <span><b>现场环境复位指引：</b>{{ curScene.reset_desc }}</span>
          </div>

          <div class="tw-confirm-box">
            <a-checkbox v-model:checked="envConfirmed">
              <b>我已完成环境与硬件检查，确认状态正常，准备新建并开始采集</b>
            </a-checkbox>
            <span class="muted" style="font-size:12px;margin-left:24px">
              注：开始采集后，平台或现场语音/按键录完的数据将自动归属到本任务。所选工位与设备暂存于当前浏览器本地用于展示，待后端任务接口扩展设备绑定字段后可无缝透传。
            </span>
          </div>
        </div>
      </a-spin>
    </div>

    <!-- 底部操作栏 -->
    <div class="tw-foot">
      <span v-if="!isEdit" class="tw-step-txt">步骤 {{ step }} / 3</span>

      <template v-if="isEdit">
        <a-button @click="emit('close')">取消</a-button>
        <a-button type="primary" :loading="submitMode === 'update'" :disabled="submitting" @click="saveEdit">
          保存修改
        </a-button>
      </template>

      <template v-else-if="step === 1">
        <a-button @click="emit('close')">取消</a-button>
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">存为草稿</a-button>
        <a-button type="primary" @click="goStep2">下一步：选择设备</a-button>
      </template>

      <template v-else-if="step === 2">
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">存为草稿</a-button>
        <a-button @click="step = 1">上一步</a-button>
        <a-button type="primary" @click="goStep3">下一步：环境自检</a-button>
      </template>

      <template v-else>
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">存为草稿</a-button>
        <a-button @click="step = 2">上一步</a-button>
        <a-button
          :loading="submitMode === 'ready'"
          :disabled="!envConfirmed || submitting"
          @click="createTask(false)"
        >
          仅创建待开始
        </a-button>
        <a-button
          type="primary"
          :loading="submitMode === 'start'"
          :disabled="!envConfirmed || submitting"
          @click="createTask(true)"
        >
          确认正常 · 创建并开始采集
        </a-button>
      </template>
    </div>
  </a-modal>
</template>

<style scoped>
.tw-steps {
  margin: 2px 0 16px;
}
.tw-scroll-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 66vh;
  overflow-y: auto;
  padding-right: 2px;
}
.tw-mode-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tw-field-lbl {
  font-size: 13px;
  font-weight: 500;
}
.tw-req {
  color: var(--crit);
}
.tw-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.tw-mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  text-align: left;
  color: inherit;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.tw-mode-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.tw-mode-card.is-disabled {
  opacity: 0.52;
  cursor: not-allowed;
  filter: grayscale(0.5);
}
.tw-mode-title {
  font-size: 13.5px;
  font-weight: 600;
}
.tw-mode-card p {
  font-size: 12px;
  line-height: 1.4;
  margin: 0;
}
.tw-form {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tw-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.tw-row-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.tw-ds-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
}
.tw-station-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.tw-meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  align-items: center;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
.tw-meta-strip em {
  font-style: normal;
  margin-right: 4px;
}
.tw-dev-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.tw-dev-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  cursor: pointer;
  text-align: left;
  color: inherit;
  transition: border-color 0.15s, background-color 0.15s;
}
.tw-dev-card.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.tw-ck {
  width: 16px;
  height: 16px;
  margin-top: 2px;
  flex: none;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--accent-text);
  background: var(--surface);
}
.tw-dev-card.on .tw-ck {
  border-color: var(--accent);
}
.tw-dev-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tw-dev-info b {
  font-size: 13px;
  font-weight: 500;
}
.tw-dev-info small {
  font-size: 11.5px;
}
.tw-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
.tw-summary em {
  font-style: normal;
  margin-right: 4px;
}
.tw-chk-sections {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tw-chk-box {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 10px 12px;
}
.tw-chk-title {
  font-size: 12.5px;
  font-weight: 600;
  margin-bottom: 8px;
}
.tw-chk-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tw-chk-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12.5px;
  background: var(--surface);
  border: 1px solid var(--row-line);
}
.tw-chk-row.ok {
  color: var(--good);
}
.tw-chk-row.ok b {
  color: var(--text);
}
.tw-chk-row.warn {
  color: var(--warn);
}
.tw-chk-row.warn b {
  color: var(--text);
}
.tw-chk-row.crit {
  color: var(--crit);
  background: var(--crit-soft);
}
.tw-chk-row.crit b {
  color: var(--text);
}
.tw-confirm-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
}
.tw-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 16px -24px -20px;
  padding: 14px 24px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
}
.tw-step-txt {
  margin-right: auto;
  color: var(--muted);
  font-size: 12.5px;
}
@media (max-width: 640px) {
  .tw-mode-grid,
  .tw-row-2,
  .tw-row-3,
  .tw-dev-grid {
    grid-template-columns: 1fr;
  }
}
</style>
