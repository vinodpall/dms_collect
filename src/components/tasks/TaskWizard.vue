<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  datasetsApi,
  tasksApi,
  usersApi,
  type CollectTaskItem,
  type CollectTaskPayload,
  type DatasetOptionOut,
  type SceneItem,
  type UserItem,
} from '@/api'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'

const props = defineProps<{
  open: boolean
  task?: CollectTaskItem | null
}>()

const emit = defineEmits<{
  close: []
  saved: [task: CollectTaskItem]
}>()

const dict = useDict()
const session = useSession()

const isEdit = computed(() => Boolean(props.task?.id))
const modalTitle = computed(() => (isEdit.value ? `编辑采集任务 #${props.task?.id}` : '新建采集任务'))

const datasetOpts = ref<DatasetOptionOut[]>([])
const datasetLoading = ref(false)
const userOpts = ref<UserItem[]>([])
const usersLoading = ref(false)
const submitting = ref(false)
const langDirty = ref(false)

const canPickOperator = computed(() => session.allowed('users'))
const sceneList = computed<SceneItem[]>(() => (dict.scenes || []).filter((s) => s.is_active))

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
      // Keep original dataset visible if filtered out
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
    await Promise.all([loadDatasetOptions(form.scene_id), loadUsersIfAllowed()])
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

function validate(): boolean {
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

async function submit(draft?: boolean) {
  if (!validate() || submitting.value) return
  submitting.value = true
  try {
    let saved: CollectTaskItem
    if (isEdit.value && props.task) {
      const { draft: _ignore, ...updatePayload } = buildPayload()
      saved = await tasksApi.update(props.task.id, updatePayload)
      toast('任务信息已更新')
    } else {
      saved = await tasksApi.create(buildPayload(Boolean(draft)))
      toast(draft ? '草稿已保存' : '采集任务已创建')
    }
    emit('saved', saved)
    emit('close')
  } catch (e: any) {
    toast(e?.message || (isEdit.value ? '更新任务失败' : '创建任务失败'), { type: 'crit' })
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <a-modal
    :open="open"
    :title="modalTitle"
    :width="620"
    :footer="null"
    centered
    destroy-on-close
    @cancel="emit('close')"
  >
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

    <div class="tw-foot">
      <a-button @click="emit('close')">取消</a-button>
      <template v-if="isEdit">
        <a-button type="primary" :loading="submitting" @click="submit()">保存修改</a-button>
      </template>
      <template v-else>
        <a-button :loading="submitting" @click="submit(true)">存为草稿</a-button>
        <a-button type="primary" :loading="submitting" @click="submit(false)">创建任务</a-button>
      </template>
    </div>
  </a-modal>
</template>

<style scoped>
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
.tw-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 18px -24px -20px;
  padding: 14px 24px;
  border-top: 1px solid var(--line);
}
@media (max-width: 640px) {
  .tw-row-2,
  .tw-row-3 {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
