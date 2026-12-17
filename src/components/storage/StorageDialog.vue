<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { backupTasks, type BackupTask, type BackupRecord, type TaskId } from '@/data/storageExample'
import { nextRun, defaultSettings, type Settings } from './useStorageDemo'

const props = defineProps<{
  mode: 'settings' | 'alerts' | 'history' | 'confirm'
  task: BackupTask
  settings: Settings
  records: BackupRecord[]
  percent?: number
  availableGb: number
  connected: boolean
}>()
const emit = defineEmits<{ close: []; save: [settings: Settings]; start: [] }>()
const dialog = ref<HTMLDialogElement>()
const tab = ref<TaskId>(props.task.id)
const draft = ref<Settings>(JSON.parse(JSON.stringify(props.settings)))
const plan = computed(() => draft.value[tab.value])
const active = computed(() => backupTasks.find(item => item.id === tab.value)!)
const editing = computed(() => props.mode === 'settings' || props.mode === 'alerts')
const title = computed(() => ({
  settings: '备份设置', alerts: '告警设置', history: props.task.name + '记录', confirm: '立即备份',
})[props.mode])
const blocked = computed(() => {
  if (!props.connected) return '服务器离线，请检查连接'
  if (props.percent != null) return '该任务正在运行'
  if (props.availableGb < props.task.estimateGB) return '目标机械硬盘空间不足'
  return ''
})
const invalidAlerts = computed(() => draft.value.alerts.warning >= draft.value.alerts.critical)
const alertOptions = [
  { key: 'failed', text: '备份失败提醒' },
  { key: 'offline', text: '服务器离线提醒' },
] as const

onMounted(() => dialog.value?.showModal())

function switchTab(id: TaskId) {
  if (dialog.value?.querySelector('form')?.reportValidity()) tab.value = id
}

function reset() {
  if (props.mode === 'alerts') draft.value.alerts = { ...defaultSettings.alerts }
  else if (tab.value === 'database') draft.value.database = { ...defaultSettings.database }
  else draft.value.episodes = { ...defaultSettings.episodes }
}

function submit() {
  if (editing.value && !invalidAlerts.value) emit('save', draft.value)
  else if (props.mode === 'confirm' && !blocked.value) emit('start')
  else return
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="storage-dialog num" :class="{ side: editing }"
          aria-labelledby="storage-dialog-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <form @submit.prevent="submit">
      <div class="heading">
        <h2 id="storage-dialog-title">{{ title }}</h2>
        <StatusBadge plain text="模拟" />
        <button class="btn ghost sm" type="button" aria-label="关闭" @click="emit('close')"><AppIcon name="x" /></button>
      </div>
      <div class="body">
        <template v-if="mode === 'settings'">
          <div class="seg" role="group" aria-label="备份类型">
            <button v-for="item in backupTasks" :key="item.id" type="button"
                    :aria-pressed="tab === item.id" @click="switchTab(item.id)">
              <AppIcon :name="item.id === 'database' ? 'db' : 'layers'" size="sm" />{{ item.name }}
            </button>
          </div>
          <div class="destination">
            <b>{{ active.source }} → {{ active.target }}</b>
            <code>{{ active.path }}</code>
          </div>
          <div class="line">
            <b>自动备份</b>
            <button type="button" role="switch" class="switch" aria-label="自动备份" :aria-checked="plan.enabled"
                    @click="plan.enabled = !plan.enabled" />
          </div>
          <div v-if="plan.enabled" :key="tab" class="fields">
            <label>备份周期
              <select v-model="plan.period" class="input">
                <option value="hourly">每小时</option><option value="daily">每天</option><option value="weekly">每周</option>
              </select>
            </label>
            <label v-if="plan.period === 'weekly'">执行日
              <select v-model="plan.weekday" class="input">
                <option v-for="(day,i) in ['一','二','三','四','五','六','日']" :key="day" :value="(i+1)%7">星期{{ day }}</option>
              </select>
            </label>
            <label v-if="plan.period === 'hourly'">执行时间
              <select class="input" :value="plan.time.slice(-2)" @change="plan.time = plan.time.slice(0,3) + ($event.target as HTMLSelectElement).value">
                <option v-for="n in 60" :key="n" :value="String(n-1).padStart(2,'0')">每小时 {{ String(n-1).padStart(2,'0') }} 分</option>
              </select>
            </label>
            <label v-else>执行时间<input v-model="plan.time" class="input" type="time" required /></label>
          </div>
          <p class="hint">{{ plan.enabled ? '下次计划　' + nextRun(plan) : '关闭自动备份后，仍可手动执行。' }}</p>
          <hr />
          <template v-if="tab === 'database'">
            <div class="line"><b>数据库全量备份</b></div>
            <label>备份保留天数<input v-model.number="draft.database.retention" class="input" type="number" min="1" max="3650" required /></label>
            <label class="check"><input v-model="draft.database.compress" type="checkbox" />自动压缩</label>
            <label class="check"><input v-model="draft.database.verify" type="checkbox" />完成后校验文件完整性</label>
          </template>
          <template v-else>
            <div class="line"><b>采集数据增量备份</b></div>
            <label>备份范围
              <select v-model="draft.episodes.scope" class="input">
                <option>已完成采集的数据</option><option>仅审核通过的数据</option>
              </select>
            </label>
            <div class="fields">
              <label>限速（MB/s）<input v-model.number="draft.episodes.limit" class="input" type="number" min="0" max="10000" required /></label>
              <label>失败重试次数<input v-model.number="draft.episodes.retries" class="input" type="number" min="0" max="10" required /></label>
            </div>
            <p class="hint">限速为 0 时不限速。目标端保留最新镜像。</p>
          </template>
          <p class="footnote">保存会同时更新两类备份的演示计划，不会启动真实任务。</p>
        </template>

        <template v-else-if="mode === 'alerts'">
          <p class="hint">以下设置对两台服务器的页面提醒同时生效。</p>
          <b>磁盘容量</b>
          <div class="fields">
            <label>预警使用率（%）<input v-model.number="draft.alerts.warning" class="input" type="number" min="1" max="99" required /></label>
            <label>严重使用率（%）<input v-model.number="draft.alerts.critical" class="input" type="number" min="2" max="100" required /></label>
          </div>
          <p v-if="invalidAlerts" class="error" role="alert">严重使用率必须高于预警使用率。</p>
          <label>剩余天数预警（天）<input v-model.number="draft.alerts.days" class="input" type="number" min="1" max="365" required /></label>
          <hr />
          <div v-for="option in alertOptions" :key="option.key" class="line">
            <span>{{ option.text }}</span>
            <button type="button" role="switch" class="switch" :aria-label="option.text"
                    :aria-checked="draft.alerts[option.key]" @click="draft.alerts[option.key] = !draft.alerts[option.key]" />
          </div>
          <p class="footnote">告警仅在页面内展示，不会发送外部通知。</p>
        </template>

        <template v-else-if="mode === 'confirm'">
          <h3>{{ task.name }} · {{ task.mode }}</h3>
          <div class="destination">
            <b>{{ task.source }} → {{ task.target }}</b><code>{{ task.path }}</code>
          </div>
          <div class="line"><span>预计传输</span><b>{{ task.estimateGB }} GB</b></div>
          <div class="line"><span>目标盘可用</span><b>{{ availableGb }} GB</b></div>
          <p v-if="blocked" class="error" role="alert">{{ blocked }}</p>
          <p v-else class="hint">本次只模拟备份进度，不会传输文件或修改自动备份计划。</p>
        </template>

        <template v-else>
          <p class="hint">{{ task.source }} → {{ task.target }}　·　最近执行记录</p>
          <div v-if="percent != null" class="destination" aria-live="polite">
            <div class="line">手动备份中 <b>{{ percent }}%</b></div>
            <progress :value="percent" max="100" aria-label="备份进度" />
          </div>
          <div v-for="(item, i) in records" :key="i" class="record">
            <div class="line">
              <b>{{ item.time }} · {{ item.trigger }}</b>
              <StatusBadge :kind="item.result === '成功' ? 'good' : 'crit'" :text="item.result" />
            </div>
            <p :class="item.result === '失败' ? 'error' : 'hint'">
              {{ item.sizeGB }} GB　·　{{ item.duration }}　·　{{ item.detail }}
            </p>
          </div>
        </template>
      </div>
      <div class="actions">
        <button v-if="editing" type="button" class="btn ghost" @click="reset">恢复默认</button>
        <button type="button" class="btn" @click="emit('close')">{{ mode === 'history' ? '关闭' : '取消' }}</button>
        <button v-if="mode !== 'history'" type="submit" class="btn primary"
                :disabled="editing ? invalidAlerts : !!blocked">{{ editing ? '保存设置' : '确认模拟备份' }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.storage-dialog {
  color: var(--text); background: var(--surface); padding: 0; margin: auto;
  border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow-pop);
  width: min(460px, 96%); max-width: 100%; max-height: 94%; overflow: hidden;
}
.storage-dialog.side { margin: 0 0 0 auto; width: min(466px, 100%); height: 100%; max-height: 100%; border-radius: 0; }
.storage-dialog::backdrop { background: var(--overlay); }
form { display: flex; flex-direction: column; height: 100%; max-height: 92dvh; }
.side form { max-height: 100%; }
.heading, .actions, .line, .check { display: flex; align-items: center; gap: 10px; }
.heading { border-bottom: 1px solid var(--line); padding: 16px 20px; }
.heading button { margin-left: auto; }
h2 { font-size: 17px; }
h2, h3, b { font-weight: 600; color: var(--title); }
.body { padding: 20px; overflow: auto; display: flex; flex-direction: column; gap: 16px; flex: 1 1 auto; }
.body > * { flex: none; }
.seg button { flex: 1; padding: 0 4px; }
.destination { background: var(--accent-soft); border-radius: 7px; display: grid; gap: 6px; padding: 14px; }
.destination b { color: var(--accent-text); }
code, .hint, .footnote, .error { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.footnote { margin-top: auto; }
.error { color: var(--crit); }
.line { justify-content: space-between; }
label:not(.check) { display: grid; gap: 7px; font-size: 13px; min-width: 0; }
.input { border-radius: 6px; min-width: 0; background: var(--input-bg,var(--surface)); }
.fields { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 14px; }
hr { border: none; margin: 2px 0; border-top: 1px solid var(--line); }
.actions { padding: 14px 20px; border-top: 1px solid var(--line); justify-content: flex-end; }
.actions .ghost { margin-right: auto; padding: 0; color: var(--accent-text); }
.record + .record { border-top: 1px solid var(--line); padding-top: 16px; }
.record p { margin-top: 6px; }
progress { accent-color: var(--accent); width: 100%; }
@media (max-width: 400px) {
  .body, .heading, .actions { padding: 14px; }
  .actions { gap: 6px; }
  .seg button { gap: 3px; }
  .fields { grid-template-columns: 1fr; }
}
</style>
