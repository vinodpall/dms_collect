<script setup lang="ts">
/**
 * 新建采集任务弹窗（TaskWizard）—— 精简 2 步流程：
 * 步骤 1：基础信息与场景（场景、采集模式、任务名称、操作员、目标数据集、指令与备注）
 * 步骤 2：工位与设备绑定（按工位套装一键选定或按槽位勾选在线设备 + 底部紧凑任务摘要）
 * 注：当前入口在 TasksView 中按计划保持置灰态，待后端任务创建 API 就绪后可直接放开使用。
 */
import { computed, reactive, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { MODE_SLOTS, MODES, OPS, type DevSlot, type ModeKey, type ScenKey } from '@/constants'
import { DEF_PARAMS, useTasks } from '@/stores/tasks'
import { useDatasets } from '@/stores/datasets'
import { useSession } from '@/stores/session'
import { useDict } from '@/stores/dict'
import { DV_ST, KITS, sizeOf, useDevices, type Device } from '@/stores/devices'
import type { SceneItem } from '@/api'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; done: [id: string] }>()

const tasks = useTasks()
const dv = useDevices()
const ds = useDatasets()
const session = useSession()
const dict = useDict()

const step = ref<1 | 2>(1)
const STEP_LABELS = ['任务与场景配置', '工位与设备绑定']

const sceneList = computed<SceneItem[]>(() => {
  const active = (dict.scenes || []).filter((s) => s.is_active)
  if (active.length > 0) return active
  return [
    {
      id: 1,
      scene_key: 'qmd',
      code: 'VR_QMD',
      name: '轮毂气密性检测',
      short_name: '气密性检测',
      default_mode: 'vr',
      dur_min_s: 10,
      dur_max_s: 40,
      reset_desc: '轮毂工件摆放到位、气密工装复位、压力表归零',
      lang_template: '对轮毂进行气密性检测',
      specs: ['18', '19', '20'],
      is_active: true,
      sort_order: 1,
      created_at: '',
    },
    {
      id: 2,
      scene_key: 'fhd',
      code: 'UMI_FHD',
      name: '防护堵安装',
      short_name: '防护堵安装',
      default_mode: 'umi',
      dur_min_s: 6,
      dur_max_s: 30,
      reset_desc: '防护堵料盒补满、轮毂回到安装工位',
      lang_template: '将防护堵安装到轮毂气阀孔',
      specs: ['18', '19', '20'],
      is_active: true,
      sort_order: 2,
      created_at: '',
    },
  ]
})

const curScene = computed(() => sceneList.value.find((s) => s.scene_key === w.scen) || sceneList.value[0] || null)

const blank = () => ({
  scen: 'qmd' as ScenKey,
  mode: 'vr' as ModeKey,
  name: '',
  note: '',
  op: 0,
  devices: [] as string[],
  dsMode: 'pick' as 'pick' | 'new',
  datasetId: '',
  dsName: '',
  params: { ...DEF_PARAMS },
  lang: '',
})

const w = reactive(blank())
const err = reactive({ name: '', dataset: '', devices: '' })

const slots = computed<DevSlot[]>(() => MODE_SLOTS[w.mode] || MODE_SLOTS.vr || [])
const slotDevs = (s: DevSlot) => dv.ofTypes(s.types)
const picked = computed(() => w.devices.map((id) => dv.byId(id)).filter((d): d is Device => !!d))
const inSlot = (s: DevSlot) => picked.value.filter((d) => s.types.includes(d.type))
const occ = (d: Device) => tasks.occupant(d.id)
const selectable = (d: Device) => d.st === 'online' && !occ(d)
const kits = computed(() => KITS.filter((k) => k.mode === w.mode))
const allScenDs = computed(() => ds.list.filter((d) => d.scen === w.scen))

function applyKit(id: string) {
  const k = KITS.find((x) => x.id === id)
  if (!k) return
  w.devices = k.devices.filter((d) => {
    const x = dv.byId(d)
    return x && selectable(x)
  })
  err.devices = ''
}

function syncFromScene(sKey: string) {
  const s = sceneList.value.find((x) => x.scene_key === sKey) || sceneList.value[0]
  if (!s) return
  w.mode = (s.default_mode as ModeKey) || 'vr'
  w.lang = s.lang_template || ''
  w.name = `${s.short_name || s.name} · 新批次`
  const firstDs = allScenDs.value.find((d) => d.status !== 'published') ?? allScenDs.value[0]
  if (firstDs) {
    w.dsMode = 'pick'
    w.datasetId = firstDs.id
  } else {
    w.dsMode = 'new'
    w.dsName = `${s.short_name || s.name}数据集`
  }
}

watch(
  () => props.open,
  (v) => {
    if (!v) return
    step.value = 1
    Object.assign(w, blank())
    err.name = err.dataset = err.devices = ''
    const firstKey = sceneList.value[0]?.scene_key || 'qmd'
    w.scen = firstKey
    syncFromScene(firstKey)
    applyKit(kits.value[0]?.id ?? '')
  }
)

watch(
  () => w.scen,
  (newKey) => syncFromScene(newKey)
)

watch(
  () => w.mode,
  () => {
    applyKit(kits.value[0]?.id ?? '')
    if (!kits.value.length) w.devices = []
  }
)

function toggleDevice(d: Device, s: DevSlot) {
  if (!selectable(d)) return
  if (w.devices.includes(d.id)) {
    w.devices = w.devices.filter((x) => x !== d.id)
    return
  }
  const cur = inSlot(s)
  if (cur.length >= s.max) {
    w.devices = w.devices.filter((x) => x !== (s.max === 1 ? cur[0].id : cur[cur.length - 1].id))
  }
  w.devices = [...w.devices, d.id]
  err.devices = ''
}

function slotErr(s: DevSlot): string {
  const n = inSlot(s).length
  if (n < s.min) return `至少选择 ${s.min} 台`
  if (s.key === 'arm' && n === 2 && new Set(inSlot(s).map((d) => d.station)).size > 1) {
    return '双臂协同需选择同一工位的两台机械臂'
  }
  return ''
}

const uncal = computed(() => picked.value.filter((d) => !d.calib))
const sizeGb = computed(() => picked.value.reduce((a, d) => a + sizeOf(d), 0))

function validateStep1(): boolean {
  w.name = w.name.trim()
  err.name = w.name ? '' : '请填写任务名称'
  err.dataset =
    w.dsMode === 'new'
      ? w.dsName.trim()
        ? ''
        : '请填写新数据集名称'
      : w.datasetId
        ? ''
        : '请选择目标数据集'
  return !err.name && !err.dataset
}

function validateStep2(): boolean {
  err.devices = slots.value.map(slotErr).find(Boolean) ?? ''
  return !err.devices
}

function nextStep() {
  if (validateStep1()) step.value = 2
}

function create(status: 'ready' | 'draft') {
  if (status === 'draft') {
    w.name = w.name.trim() || '未命名任务'
  } else {
    if (!validateStep1()) {
      step.value = 1
      return
    }
    if (!validateStep2()) {
      step.value = 2
      return
    }
  }
  let datasetId = w.datasetId
  if (w.dsMode === 'new' && w.dsName.trim()) {
    datasetId = ds.create(w.dsName.trim(), w.scen, session.info.user).id
  }
  const t = tasks.create(
    {
      scen: w.scen,
      mode: w.mode,
      name: w.name,
      note: w.note.trim(),
      op: w.op,
      devices: w.devices,
      datasetId,
      params: w.params,
      lang: w.lang.trim(),
    },
    status
  )
  emit('close')
  emit('done', t.id)
}
</script>

<template>
  <a-modal
    :open="open"
    title="新建采集任务"
    :width="680"
    :footer="null"
    centered
    destroy-on-close
    @cancel="emit('close')"
  >
    <div class="steps" style="margin:2px 0 18px">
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

    <!-- 步骤 1：基础信息、场景模式与数据集 -->
    <div v-if="step === 1" class="wz-body">
      <a-form layout="vertical">
        <div class="form-row-2">
          <a-form-item label="采集场景" required>
            <a-select
              v-model:value="w.scen"
              :options="sceneList.map((s) => ({ value: s.scene_key, label: `${s.name} (${s.code})` }))"
            />
          </a-form-item>

          <a-form-item label="采集模式" required>
            <a-select
              v-model:value="w.mode"
              :options="Object.entries(MODES).map(([k, m]) => ({ value: k, label: curScene?.default_mode === k ? `${m.name}（推荐）` : m.name }))"
            />
          </a-form-item>
        </div>

        <div class="form-row-2">
          <a-form-item label="任务名称" required :validate-status="err.name ? 'error' : ''" :help="err.name || undefined">
            <a-input v-model:value="w.name" :maxlength="40" placeholder="如：轮毂气密性检测 · 早班批次" />
          </a-form-item>

          <a-form-item label="指派操作员">
            <a-select v-model:value="w.op" :options="OPS.map((o, i) => ({ value: i, label: `${o.n} (${o.c})` }))" />
          </a-form-item>
        </div>

        <a-form-item required :validate-status="err.dataset ? 'error' : ''" :help="err.dataset || undefined">
          <template #label>
            <div class="wz-ds-label">
              <span>目标数据集</span>
              <a-radio-group v-model:value="w.dsMode" size="small" button-style="solid">
                <a-radio-button value="pick" :disabled="!allScenDs.length">选择已有</a-radio-button>
                <a-radio-button value="new">新建草稿</a-radio-button>
              </a-radio-group>
            </div>
          </template>
          <a-select
            v-if="w.dsMode === 'pick'"
            v-model:value="w.datasetId"
            placeholder="请选择归属数据集"
            :options="allScenDs.map((d) => ({ value: d.id, label: `${d.name} · ${d.ver} (${d.id})` }))"
          />
          <a-input v-else v-model:value="w.dsName" :maxlength="40" placeholder="输入新建数据集名称" />
        </a-form-item>

        <a-form-item label="任务语义指令">
          <a-input v-model:value="w.lang" :maxlength="80" placeholder="选填，用于训练样本的语言动作描述" />
        </a-form-item>

        <a-form-item label="备注说明" style="margin-bottom:0 !important">
          <a-textarea v-model:value="w.note" :rows="2" :maxlength="100" placeholder="选填，如工件规格、工装复位注意事项等" />
        </a-form-item>
      </a-form>
    </div>

    <!-- 步骤 2：工位套装与传感器选择 -->
    <div v-else class="wz-body">
      <div v-if="kits.length" class="row wrap" style="gap:8px">
        <span class="muted" style="font-size:12.5px">快捷工位套装：</span>
        <a-button v-for="k in kits" :key="k.id" size="small" @click="applyKit(k.id)">
          <AppIcon name="layers" size="sm" />{{ k.name }}
        </a-button>
      </div>

      <div v-for="s in slots" :key="s.key" class="wz-slot">
        <div class="row between wz-slot-head">
          <span><b>{{ s.label }}</b><span class="muted"> · {{ s.hint }}</span></span>
          <span class="num" :class="slotErr(s) ? 'wz-bad' : 'muted'">
            已选 {{ inSlot(s).length }} / {{ s.min === s.max ? s.max : `${s.min}–${s.max}` }}
            <template v-if="slotErr(s)"> · {{ slotErr(s) }}</template>
          </span>
        </div>
        <div class="wz-dev-grid">
          <button
            v-for="d in slotDevs(s)"
            :key="d.id"
            type="button"
            class="wz-dev"
            :class="{ on: w.devices.includes(d.id), off: !selectable(d) }"
            :disabled="!selectable(d) && !w.devices.includes(d.id)"
            @click="toggleDevice(d, s)"
          >
            <span class="wz-ck"><AppIcon v-if="w.devices.includes(d.id)" name="check" size="sm" /></span>
            <span class="grow" style="min-width:0">
              <b class="cell-ellipsis">{{ d.name }}</b>
              <small class="muted cell-ellipsis">
                {{ d.station }} · {{ d.id }}<template v-if="!d.calib"> · <span style="color:var(--warn)">未标定</span></template>
              </small>
            </span>
            <StatusBadge v-if="occ(d)" kind="info" :text="`占用 ${occ(d)}`" />
            <StatusBadge v-else :kind="DV_ST[d.st][0]" :text="DV_ST[d.st][1]" />
          </button>
          <div v-if="!slotDevs(s).length" class="muted" style="padding:8px;font-size:12.5px">暂无此类设备</div>
        </div>
      </div>

      <span v-if="err.devices" class="wz-bad" style="font-size:12.5px">{{ err.devices }}</span>

      <div v-if="uncal.length" class="callout warn">
        <AppIcon name="alert" size="sm" />
        <span>{{ uncal.map((d) => d.name).join('、') }} 尚未标定，正式采集前请先在「设备管理」完成标定。</span>
      </div>

      <div class="wz-summary">
        <span><em class="muted">场景</em> <b>{{ curScene?.name || '—' }}</b></span>
        <span><em class="muted">模式</em> <b>{{ MODES[w.mode]?.name || w.mode }}</b></span>
        <span><em class="muted">绑定设备</em> <b class="num">{{ picked.length }} 台</b></span>
        <span><em class="muted">预估单条</em> <b class="num">≈ {{ sizeGb.toFixed(2) }} GB</b></span>
      </div>
    </div>

    <div class="wz-foot">
      <span class="wz-step-txt">步骤 {{ step }} / 2</span>
      <a-button type="text" @click="create('draft')">存为草稿</a-button>
      <a-button v-if="step === 2" @click="step = 1">上一步</a-button>
      <a-button v-if="step === 1" type="primary" @click="nextStep">下一步：选择设备</a-button>
      <a-button v-else type="primary" @click="create('ready')">创建任务</a-button>
    </div>
  </a-modal>
</template>

<style scoped>
.wz-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 66vh;
  overflow-y: auto;
  padding-right: 2px;
}
.wz-ds-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
}
.wz-slot {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 12px;
  background: var(--surface-2);
}
.wz-slot-head {
  font-size: 12.5px;
  margin-bottom: 8px;
  gap: 10px;
}
.wz-bad {
  color: var(--crit);
}
.wz-dev-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.wz-dev {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  cursor: pointer;
  text-align: left;
  color: inherit;
  transition: border-color 0.15s, background-color 0.15s;
}
.wz-dev.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.wz-dev.off:not(.on) {
  opacity: 0.5;
  cursor: not-allowed;
}
.wz-ck {
  width: 16px;
  height: 16px;
  flex: none;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--accent-text);
}
.wz-dev.on .wz-ck {
  border-color: var(--accent);
}
.wz-dev b {
  display: block;
  font-weight: 500;
  font-size: 13px;
}
.wz-dev small {
  display: block;
  font-size: 11.5px;
}
.wz-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
.wz-summary em {
  font-style: normal;
  margin-right: 4px;
}
.wz-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 18px -24px -20px;
  padding: 14px 24px;
  border-top: 1px solid var(--line);
}
.wz-step-txt {
  margin-right: auto;
  color: var(--muted);
  font-size: 12.5px;
}
@media (max-width: 640px) {
  .wz-dev-grid {
    grid-template-columns: 1fr;
  }
}
</style>
