<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import EmptyState from '@/components/EmptyState.vue'
import {
  ApiError,
  datasetsApi,
  tasksApi,
  usersApi,
  type CollectTaskItem,
  type CollectTaskPayload,
  type DatasetOptionOut,
  type SceneItem,
  type StationItem,
  type UserItem,
} from '@/api'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { useDevices, type Device } from '@/stores/devices'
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
const modalWidth = computed(() => (isEdit.value ? 580 : 660))

const STEP_LABELS = ['基础配置', '选择设备', '环境自检']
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

/* 步骤 1：采集方式与基础配置 */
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

/* 步骤 3：人工确认 */
const envConfirmed = ref(false)

const curScene = computed(() =>
  sceneList.value.find((s) => s.id === form.scene_id) ||
  (dict.scenes || []).find((s) => s.id === form.scene_id) ||
  null,
)

const sceneSelectOpts = computed(() =>
  sceneList.value.map((s) => ({ value: s.id, label: s.name })),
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
  stations.value.map((s) => ({
    value: s.id,
    label: s.name || s.code,
  })),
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
  const stillExists =
    selectedStationId.value != null && stations.value.some((s) => s.id === selectedStationId.value)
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

async function loadDatasetOptions(sceneId?: number) {
  datasetLoading.value = true
  try {
    const opts = await datasetsApi.getOptions(sceneId ? { scene_id: sceneId } : undefined)
    datasetOpts.value = Array.isArray(opts) ? opts : []
    if (!isEdit.value) {
      if (datasetOpts.value.length === 0) {
        form.dataset_id = undefined
        if (form.dsMode === 'existing') form.dsMode = 'new'
      } else if (
        form.dsMode === 'existing' &&
        !datasetOpts.value.some((d) => d.id === form.dataset_id)
      ) {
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

function goStep3() {
  if (stationDevices.value.length > 0 && selectedDeviceIds.value.length === 0) {
    toast('当前工位下有设备，请至少勾选 1 台设备后再继续', { type: 'warn' })
    return
  }
  step.value = 3
  envConfirmed.value = false
}

function nowTimeStr(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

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
    deviceLabels: selectedDevices.value.map((d) => d.name),
    checkedAt: nowTimeStr(),
  })
}

function extractOccupant(data: any): { id?: number; label: string } {
  const src = data?.task && typeof data.task === 'object' ? data.task : data
  const idRaw = src?.id ?? src?.task_id
  const id =
    typeof idRaw === 'number' ? idRaw : Number.isFinite(Number(idRaw)) ? Number(idRaw) : undefined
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
    toast('请先确认已完成设备与环境检查', { type: 'warn' })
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
        toast(`任务已创建为「待开始」，但当前被「${occ.label}」占用无法立即启动`, {
          type: 'warn',
        })
      }
    } else {
      toast(
        `任务已创建（待开始），自动启动失败：${e?.message || '请稍后在任务详情中启动'}`,
        { type: 'warn' },
      )
    }
  } finally {
    submitting.value = false
    submitMode.value = null
  }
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
    <div v-if="isEdit || step === 1" class="tw-body">
      <div v-if="!isEdit" class="tw-mode-block">
        <div class="tw-field-lbl">采集方式 <span class="tw-req">*</span></div>
        <div class="tw-mode-grid">
          <button
            type="button"
            class="tw-mode-card"
            :class="{ active: collectMode === 'vr' }"
            @click="collectMode = 'vr'"
          >
            <span class="tw-radio" />
            <span class="tw-mode-title">VR 遥操作</span>
          </button>

          <button
            type="button"
            class="tw-mode-card is-disabled"
            disabled
            aria-disabled="true"
            title="暂不支持"
          >
            <span class="tw-radio" />
            <span class="tw-mode-title">UMI 手持</span>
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
            <a-input v-model:value="form.name" :maxlength="80" placeholder="请输入任务名称" />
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
              :options="sceneSelectOpts"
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
                  已有
                </a-radio-button>
                <a-radio-button value="new">新建</a-radio-button>
              </a-radio-group>
            </div>
          </template>
          <a-select
            v-if="form.dsMode === 'existing'"
            v-model:value="form.dataset_id"
            :loading="datasetLoading"
            show-search
            option-filter-prop="label"
            placeholder="请选择数据集"
            :options="datasetSelectOpts"
          />
          <a-input
            v-else
            v-model:value="form.dataset_name"
            :maxlength="80"
            allow-clear
            placeholder="请输入新数据集名称"
          />
        </a-form-item>

        <div class="tw-row-3">
          <a-form-item label="工件规格">
            <a-auto-complete
              v-model:value="form.spec"
              :options="specOptions"
              allow-clear
              placeholder="选填"
            />
          </a-form-item>

          <a-form-item label="目标条数">
            <a-input-number
              v-model:value="form.target_count"
              :min="1"
              :max="10000"
              style="width: 100%"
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
            <a-input v-else :value="session.info.user || '当前用户'" disabled />
          </a-form-item>
        </div>

        <a-form-item label="语言指令">
          <a-input
            v-model:value="form.lang_instruction"
            :maxlength="200"
            placeholder="选填"
            @change="langDirty = true"
          />
        </a-form-item>

        <a-form-item label="备注" style="margin-bottom: 0">
          <a-textarea v-model:value="form.note" :rows="2" :maxlength="200" placeholder="选填" />
        </a-form-item>
      </a-form>
    </div>

    <!-- 步骤 2：工位与设备选择 -->
    <div v-else-if="step === 2" class="tw-body">
      <div class="tw-station-bar">
        <span class="tw-field-lbl" style="white-space: nowrap">采集工位</span>
        <a-select
          v-if="stations.length"
          :value="selectedStationId"
          style="flex: 1; max-width: 340px"
          placeholder="请选择采集工位"
          :options="stationSelectOpts"
          @change="(val: any) => applyStation(Number(val))"
        />
        <span v-else class="muted" style="font-size: 13px">暂未登记工位</span>
      </div>

      <a-spin :spinning="devicesLoading">
        <template v-if="stationDevices.length">
          <div class="tw-dev-head">
            <div class="row" style="gap: 8px; align-items: baseline">
              <span class="tw-field-lbl">采集设备</span>
              <span class="tw-count num">{{ selectedDevices.length }} / {{ stationDevices.length }}</span>
            </div>
            <div class="row" style="gap: 2px">
              <a-button size="small" type="link" style="padding: 0 6px" @click="selectAllStationDevices">
                全选
              </a-button>
              <a-button size="small" type="link" style="padding: 0 6px" @click="clearStationDevices">
                清空
              </a-button>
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
                <span class="tw-dev-name cell-ellipsis" :title="d.name">{{ d.name }}</span>
                <span class="tw-dev-type cell-ellipsis">{{ d.type }}</span>
              </span>
            </button>
          </div>
        </template>
        <EmptyState v-else icon="cpu" title="当前工位暂无设备" />
      </a-spin>
    </div>

    <!-- 步骤 3：环境自检 -->
    <div v-else class="tw-body">
      <div class="tw-check-list">
        <div class="tw-check-card">
          <div class="tw-check-icon">
            <AppIcon name="cpu" />
          </div>
          <div class="tw-check-content">
            <div class="tw-check-title">设备检查</div>
            <p class="tw-check-desc">
              <template v-if="selectedDevices.length > 0">
                请检查已选的 {{ selectedDevices.length }} 台设备，确保连接稳固、供电正常且状态就绪。
              </template>
              <template v-else>
                请检查现场采集设备，确保连接稳固、供电正常且状态就绪。
              </template>
            </p>
            <div v-if="selectedDevices.length > 0" class="tw-dev-tags">
              <span v-for="d in selectedDevices" :key="d.numericId" class="tw-dev-tag">
                {{ d.name }}
              </span>
            </div>
          </div>
        </div>

        <div class="tw-check-card">
          <div class="tw-check-icon">
            <AppIcon name="shield" />
          </div>
          <div class="tw-check-content">
            <div class="tw-check-title">环境检查</div>
            <p class="tw-check-desc">
              请检查工位及作业区域，确保无异物阻碍，工件与工装无明显损坏且已复位到位。
            </p>
            <p v-if="curScene?.reset_desc" class="tw-check-reset">
              复位要求：{{ curScene.reset_desc }}
            </p>
          </div>
        </div>
      </div>

      <label class="tw-confirm-row" :class="{ checked: envConfirmed }">
        <a-checkbox v-model:checked="envConfirmed">
          <span class="tw-confirm-text">已完成设备与环境检查，确认无误</span>
        </a-checkbox>
      </label>
    </div>

    <!-- 底部操作栏 -->
    <div class="tw-foot">
      <span v-if="!isEdit" class="tw-step-txt">步骤 {{ step }} / 3</span>

      <template v-if="isEdit">
        <a-button @click="emit('close')">取消</a-button>
        <a-button
          type="primary"
          :loading="submitMode === 'update'"
          :disabled="submitting"
          @click="saveEdit"
        >
          保存修改
        </a-button>
      </template>

      <template v-else-if="step === 1">
        <a-button @click="emit('close')">取消</a-button>
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">
          存为草稿
        </a-button>
        <a-button type="primary" @click="goStep2">下一步</a-button>
      </template>

      <template v-else-if="step === 2">
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">
          存为草稿
        </a-button>
        <a-button @click="step = 1">上一步</a-button>
        <a-button type="primary" @click="goStep3">下一步</a-button>
      </template>

      <template v-else>
        <a-button :loading="submitMode === 'draft'" :disabled="submitting" @click="saveDraft">
          存为草稿
        </a-button>
        <a-button @click="step = 2">上一步</a-button>
        <a-button
          :loading="submitMode === 'ready'"
          :disabled="!envConfirmed || submitting"
          @click="createTask(false)"
        >
          仅创建
        </a-button>
        <a-button
          type="primary"
          :loading="submitMode === 'start'"
          :disabled="!envConfirmed || submitting"
          @click="createTask(true)"
        >
          创建并开始采集
        </a-button>
      </template>
    </div>
  </a-modal>
</template>

<style scoped>
.tw-steps {
  margin: 4px 0 20px;
}
.tw-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 64vh;
  overflow-y: auto;
  padding-right: 2px;
}
.tw-mode-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tw-field-lbl {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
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
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.tw-mode-card:hover:not(.is-disabled):not(.active) {
  border-color: var(--line-strong);
}
.tw-mode-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.tw-mode-card.is-disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.tw-radio {
  width: 15px;
  height: 15px;
  flex: none;
  border-radius: 999px;
  border: 1.5px solid var(--line-strong);
  background: var(--surface);
  display: grid;
  place-items: center;
  transition: border-color 0.15s ease;
}
.tw-mode-card.active .tw-radio {
  border-color: var(--accent);
}
.tw-mode-card.active .tw-radio::after {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--accent);
}
.tw-mode-title {
  font-size: 13.5px;
  font-weight: 500;
}
.tw-form :deep(.ant-form-item) {
  margin-bottom: 14px;
}
.tw-form :deep(.ant-form-item-label) {
  padding-bottom: 5px;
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
  gap: 12px;
}
.tw-dev-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.tw-count {
  font-size: 12px;
  color: var(--muted);
}
.tw-dev-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.tw-dev-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.tw-dev-card:hover:not(.on) {
  border-color: var(--line-strong);
}
.tw-dev-card.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.tw-ck {
  width: 16px;
  height: 16px;
  flex: none;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  display: grid;
  place-items: center;
  background: var(--surface);
  color: #fff;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.tw-dev-card.on .tw-ck {
  border-color: var(--accent-solid);
  background: var(--accent-solid);
}
.tw-dev-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tw-dev-name {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.35;
}
.tw-dev-type {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.3;
}
.tw-check-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tw-check-card {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
}
.tw-check-icon {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent-text);
  display: grid;
  place-items: center;
}
.tw-check-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tw-check-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.4;
}
.tw-check-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--muted);
}
.tw-check-reset {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
  opacity: 0.9;
}
.tw-dev-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.tw-dev-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line);
}
.tw-confirm-row {
  display: flex;
  align-items: center;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.tw-confirm-row.checked {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  background: var(--accent-soft);
}
.tw-confirm-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}
.tw-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 18px -24px -20px;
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
