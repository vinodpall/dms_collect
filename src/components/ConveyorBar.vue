<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError, conveyorApi, getToken, type ConveyorStatusOut } from '@/api'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'

const session = useSession()
const canAccessConveyor = computed(
  () => session.allowed('tasks') || session.allowed('monitor') || session.allowed('devices') || session.can('tasks'),
)

const status = ref<ConveyorStatusOut | null>(null)
const fetchErr = ref('')
const popOpen = ref(false)
const busy = ref<'start' | 'stop' | 'photo' | 'delay' | ''>('')

const delayDraft = ref<number>(0)
const delayDirty = ref(false)

const ROLLER_XS = [6, 17, 28, 39, 50, 61, 72, 83, 94, 105]

type VisualMode = 'running' | 'stopped' | 'estop' | 'offline'

const isOnline = computed(() => !!status.value?.online)
const isEstop = computed(() => !!status.value?.estop)
const isRunning = computed(() => isOnline.value && !isEstop.value && !!status.value?.running)
const isSensorOn = computed(() => !!status.value?.sensor_triggered)
const isPhotoStop = computed(() => !!status.value?.photo_stop_enabled)

const visualMode = computed<VisualMode>(() => {
  if (!status.value || !status.value.online) return 'offline'
  if (status.value.estop) return 'estop'
  if (status.value.running) return 'running'
  return 'stopped'
})

const modeLabel = computed(() => {
  if (visualMode.value === 'running') return '运行中'
  if (visualMode.value === 'estop') return '急停'
  if (visualMode.value === 'stopped') return '已停止'
  return status.value?.link === 'disabled' ? '未启用' : '离线'
})

const startDisabledReason = computed(() => {
  if (!isOnline.value) return status.value?.link_text || '控制器离线，无法启动'
  if (isEstop.value) return '急停已按下，请先现场复位后再启动'
  return ''
})

const stopDisabledReason = computed(() => {
  if (!isOnline.value) return status.value?.link_text || '控制器离线，无法停止'
  return ''
})

function applyStatus(next: ConveyorStatusOut) {
  status.value = next
  fetchErr.value = ''
  if (!delayDirty.value && typeof next.sensor_delay_ms === 'number') {
    delayDraft.value = next.sensor_delay_ms
  }
}

let pollTimer = 0
let inFlight = false
let forbidden = false

async function fetchStatus() {
  if (!getToken() || inFlight || forbidden || !canAccessConveyor.value) return
  inFlight = true
  try {
    const res = await conveyorApi.getStatus()
    if (res) applyStatus(res)
  } catch (err: any) {
    if (err instanceof ApiError && (err.code === 403 || err.code === 40301)) {
      forbidden = true
      if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = 0
      }
      return
    }
    fetchErr.value = err?.message || '无法连接流水线接口'
  } finally {
    inFlight = false
  }
}

async function doStart() {
  if (busy.value || startDisabledReason.value) return
  busy.value = 'start'
  try {
    const res = await conveyorApi.start()
    if (res) applyStatus(res)
    toast('辊道流水线已启动')
  } catch (err: any) {
    toast(err?.message || '启动流水线失败', { type: 'warn' })
    fetchStatus()
  } finally {
    busy.value = ''
  }
}

async function doStop() {
  if (busy.value || stopDisabledReason.value) return
  busy.value = 'stop'
  try {
    const res = await conveyorApi.stop()
    if (res) applyStatus(res)
    toast('辊道流水线已停止')
  } catch (err: any) {
    toast(err?.message || '停止流水线失败', { type: 'warn' })
    fetchStatus()
  } finally {
    busy.value = ''
  }
}

function toggleQuick() {
  if (isRunning.value) doStop()
  else doStart()
}

async function togglePhotoStop(val: boolean) {
  if (busy.value || !isOnline.value) return
  busy.value = 'photo'
  try {
    const res = await conveyorApi.setPhotoStop(val)
    if (res) applyStatus(res)
    toast(val ? '已开启光电停车' : '已关闭光电停车')
  } catch (err: any) {
    toast(err?.message || '设置光电停车失败', { type: 'warn' })
    fetchStatus()
  } finally {
    busy.value = ''
  }
}

async function saveDelay() {
  const target = Math.round(Number(delayDraft.value))
  if (!Number.isFinite(target) || target < 0 || target > 600000) {
    toast('光电延时范围需在 0 ～ 600000 ms 之间', { type: 'warn' })
    return
  }
  if (busy.value || !isOnline.value) return
  busy.value = 'delay'
  delayDraft.value = target
  try {
    const res = await conveyorApi.setSensorDelay(target)
    delayDirty.value = false
    if (res) applyStatus(res)
    toast(target === 0 ? '已设为光电遮挡后立即停线' : `光电延时已设为 ${target} ms`)
  } catch (err: any) {
    toast(err?.message || '设置光电延时失败', { type: 'warn' })
    fetchStatus()
  } finally {
    busy.value = ''
  }
}

watch(popOpen, (open) => {
  if (open) {
    delayDirty.value = false
    if (typeof status.value?.sensor_delay_ms === 'number') {
      delayDraft.value = status.value.sensor_delay_ms
    }
    fetchStatus()
  }
})

function onVisibilityChange() {
  if (document.visibilityState === 'visible') fetchStatus()
}

onMounted(() => {
  fetchStatus()
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') fetchStatus()
  }, 3000)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  clearInterval(pollTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="cv-bar" :class="`cv-${visualMode}`">
    <a-popover
      v-model:open="popOpen"
      trigger="click"
      placement="bottomRight"
      :arrow="false"
      overlay-class-name="plain-pop"
    >
      <template #content>
        <div class="cv-pop" :class="`cv-${visualMode}`">
          <div class="cv-pop-top">
            <span class="cv-pop-title">辊道流水线配置</span>
            <span class="cv-pop-badge">{{ modeLabel }}</span>
          </div>

          <div v-if="isEstop" class="cv-pop-warn crit">
            急停已按下，请先在现场物理复位后再启动
          </div>
          <div v-else-if="!isOnline" class="cv-pop-warn warn">
            {{ status?.link_text || fetchErr || '控制器当前离线，无法下发控制指令' }}
          </div>

          <div class="cv-pop-meta">
            <span>光电：<b :class="{ warn: isSensorOn }">{{ status?.sensor_triggered == null ? '—' : isSensorOn ? '物料到位' : '无遮挡' }}</b></span>
            <span>上次停线：<b>{{ status?.stop_reason_text || '无' }}</b></span>
          </div>

          <div class="cv-row">
            <div>
              <div class="cv-row-title">光电停车</div>
              <div class="cv-row-sub">遮挡后延时停线（上电默认关）</div>
            </div>
            <a-switch
              size="small"
              :checked="isPhotoStop"
              :loading="busy === 'photo'"
              :disabled="!isOnline || (!!busy && busy !== 'photo')"
              @change="(v: any) => togglePhotoStop(!!v)"
            />
          </div>

          <div class="cv-row cv-row-col">
            <div class="cv-row-head">
              <span class="cv-row-title">光电延时 (ms)</span>
              <span class="cv-row-sub">0 = 立即停</span>
            </div>
            <div class="cv-delay-row">
              <a-input-number
                v-model:value="delayDraft"
                size="small"
                :min="0"
                :max="600000"
                :step="100"
                :disabled="!isOnline || busy === 'delay'"
                style="flex:1"
                @change="delayDirty = true"
                @press-enter="saveDelay"
              />
              <button
                type="button"
                class="cv-save"
                :disabled="!isOnline || busy === 'delay'"
                @click="saveDelay"
              >
                {{ busy === 'delay' ? '保存中' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </template>

      <!-- 顶部直段辊筒俯视图（点击配置参数） -->
      <button
        type="button"
        class="cv-bed-btn"
        :title="`辊道流水线：${modeLabel}（${status?.link_text || '点击配置参数'}）`"
      >
        <svg viewBox="0 0 116 24" class="cv-bed-svg" aria-hidden="true">
          <!-- 上下两条侧护栏 -->
          <rect
            x="1" y="1" width="114" height="3" rx="1"
            fill="var(--cv-rail-fill)" stroke="var(--cv-rail-edge)" stroke-width="0.9"
            :stroke-dasharray="visualMode === 'offline' ? '3 2.5' : undefined"
          />
          <rect
            x="1" y="20" width="114" height="3" rx="1"
            fill="var(--cv-rail-fill)" stroke="var(--cv-rail-edge)" stroke-width="0.9"
            :stroke-dasharray="visualMode === 'offline' ? '3 2.5' : undefined"
          />
          <!-- 10 根平行俯视滚筒 -->
          <g v-for="(x, idx) in ROLLER_XS" :key="x">
            <rect
              :x="x" y="5" width="6.5" height="14" rx="1.2"
              fill="var(--cv-roller-fill)" stroke="var(--cv-roller-edge)" stroke-width="0.9"
            />
            <clipPath :id="`cv-rc-${idx}`">
              <rect :x="x + 0.5" y="5.5" width="5.5" height="13" rx="0.8" />
            </clipPath>
            <line
              :x1="x + 3" y1="6" :x2="x + 3" y2="18"
              stroke="var(--cv-hi)" stroke-width="1.4" stroke-linecap="round"
              :clip-path="`url(#cv-rc-${idx})`"
              class="cv-roll-hi"
            />
          </g>
          <!-- 光电检测点（仅开启或遮挡时显示） -->
          <template v-if="isSensorOn">
            <rect x="84.5" y="0.5" width="4" height="3" rx="0.6" fill="#FFC15C" />
            <line x1="86.5" y1="3.5" x2="86.5" y2="20.5" stroke="#FFC15C" stroke-width="1.3" />
            <rect x="84.5" y="20.5" width="4" height="3" rx="0.6" fill="#FFC15C" />
          </template>
          <template v-else-if="isPhotoStop">
            <rect x="85" y="0.8" width="3" height="2.4" rx="0.5" fill="#2ED3E6" />
            <rect x="85" y="20.8" width="3" height="2.4" rx="0.5" fill="#2ED3E6" />
          </template>
        </svg>
      </button>
    </a-popover>

    <!-- 快捷启停按钮 -->
    <button
      type="button"
      class="cv-act"
      :class="isRunning ? 'stop' : 'start'"
      :disabled="!!busy || (isRunning ? !!stopDisabledReason : !!startDisabledReason)"
      :title="isRunning ? (stopDisabledReason || '点击停止流水线') : (startDisabledReason || '点击启动流水线')"
      @click="toggleQuick"
    >
      {{ busy === 'start' ? '启动…' : busy === 'stop' ? '停止…' : isRunning ? '停止' : '启动' }}
    </button>
  </div>
</template>

<style scoped>
/* 蓝图配色按状态区分 */
.cv-running {
  --cv-rail-fill: #1A3A5D;
  --cv-rail-edge: #3FE0C0;
  --cv-roller-fill: #1A6E77;
  --cv-roller-edge: #45E3A8;
  --cv-hi: rgba(216, 246, 255, 0.72);
  --cv-dot: #45E3A8;
}
.cv-stopped {
  --cv-rail-fill: #162B45;
  --cv-rail-edge: #5D7B99;
  --cv-roller-fill: #1E3856;
  --cv-roller-edge: #7390AC;
  --cv-hi: rgba(182, 202, 220, 0.25);
  --cv-dot: #8EA6BE;
}
.cv-estop {
  --cv-rail-fill: #3A1922;
  --cv-rail-edge: #FF5C5C;
  --cv-roller-fill: #52202B;
  --cv-roller-edge: #FF7A7A;
  --cv-hi: rgba(255, 180, 180, 0.28);
  --cv-dot: #FF5C5C;
}
.cv-offline {
  --cv-rail-fill: #242A36;
  --cv-rail-edge: #D4A14A;
  --cv-roller-fill: #2B3240;
  --cv-roller-edge: #8C7A58;
  --cv-hi: rgba(255, 210, 130, 0.16);
  --cv-dot: #FFC15C;
}

.cv-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 4px 3px 5px;
  border-radius: 6px;
  background: rgba(12, 26, 44, 0.72);
  border: 1px solid rgba(43, 74, 109, 0.85);
  margin-right: 8px;
  transition: border-color 0.2s;
}
.cv-bar.cv-estop {
  border-color: rgba(255, 92, 92, 0.65);
}

.cv-bed-btn {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  transition: background 0.15s;
}
.cv-bed-btn:hover {
  background: rgba(255, 255, 255, 0.05);
}
.cv-bed-svg {
  width: 116px;
  height: 24px;
  display: block;
}

/* 滚筒表面高光平移 = 俯视角滚筒旋转 */
.cv-roll-hi {
  opacity: 0;
}
.cv-running .cv-roll-hi {
  opacity: 1;
  animation: cv-roll-pass 0.72s linear infinite;
}
@keyframes cv-roll-pass {
  0% { transform: translateX(-2.5px); opacity: 0.15; }
  50% { opacity: 0.9; }
  100% { transform: translateX(3.5px); opacity: 0.15; }
}

.cv-act {
  height: 26px;
  padding: 0 11px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  border: 1px solid transparent;
  transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}
.cv-act.start {
  background: linear-gradient(90deg, #17BFD4, #2B8DF8);
  color: #FFFFFF;
  font-weight: 600;
}
.cv-act.start:hover:not(:disabled) {
  filter: brightness(1.1);
}
.cv-act.stop {
  background: rgba(255, 92, 92, 0.18);
  border-color: rgba(255, 92, 92, 0.58);
  color: #FFE0E0;
}
.cv-act.stop:hover:not(:disabled) {
  background: rgba(255, 92, 92, 0.3);
}
.cv-act:disabled {
  background: rgba(142, 166, 190, 0.14);
  border-color: rgba(142, 166, 190, 0.28);
  color: #9DB5CB;
  opacity: 1;
  cursor: not-allowed;
}

/* 极简配置弹窗 */
.cv-pop {
  width: 272px;
  max-width: 90vw;
  padding: 12px 14px;
  color: #F3F8FC;
  font-size: 12px;
}
.cv-pop-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 9px;
  border-bottom: 1px solid rgba(43, 74, 109, 0.7);
}
.cv-pop-title {
  font-weight: 600;
  font-size: 13px;
}
.cv-pop-badge {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 4px;
  border: 1px solid var(--cv-roller-edge);
  color: var(--cv-dot);
}
.cv-pop-warn {
  margin-top: 8px;
  padding: 5px 8px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
}
.cv-pop-warn.crit {
  background: rgba(255, 92, 92, 0.14);
  color: #FFB4B4;
  border: 1px solid rgba(255, 92, 92, 0.4);
}
.cv-pop-warn.warn {
  background: rgba(255, 193, 92, 0.12);
  color: #FFD996;
  border: 1px solid rgba(255, 193, 92, 0.35);
}
.cv-pop-meta {
  margin-top: 8px;
  font-size: 11.5px;
  color: #8EA6BE;
  display: flex;
  justify-content: space-between;
}
.cv-pop-meta b {
  color: #DCE9F5;
  font-weight: 500;
}
.cv-pop-meta b.warn {
  color: #FFC15C;
}
.cv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  margin-top: 10px;
  border-top: 1px solid rgba(43, 74, 109, 0.55);
}
.cv-row-col {
  flex-direction: column;
  align-items: stretch;
  gap: 7px;
}
.cv-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.cv-row-title {
  font-weight: 500;
  color: #F3F8FC;
}
.cv-row-sub {
  font-size: 11px;
  color: #8EA6BE;
  margin-top: 1px;
}
.cv-delay-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cv-save {
  height: 24px;
  padding: 0 10px;
  border-radius: 4px;
  cursor: pointer;
  background: rgba(46, 211, 230, 0.14);
  border: 1px solid rgba(46, 211, 230, 0.45);
  color: #8BEFFF;
  font-size: 12px;
  white-space: nowrap;
}
.cv-save:hover:not(:disabled) {
  background: rgba(46, 211, 230, 0.24);
}
.cv-save:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
