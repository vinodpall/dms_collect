<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { toast } from '@/composables/toast'
import type { TeleopMonitorOut } from '@/api'
import type { PreviewSource } from './sources'

const props = defineProps<{
  sources: PreviewSource[]
  source?: PreviewSource
  liveLabel: string
  stationId: 'all' | number
  monitor: TeleopMonitorOut | null
  loading: boolean
  streamError: boolean
}>()
const emit = defineEmits<{ reset: []; refresh: []; select: [key: string] }>()
const modes = [
  { key: 'grid', label: '四宫格' },
  { key: 'pip', label: '画中画' },
  { key: 'single', label: '单路' },
] as const
type Mode = typeof modes[number]['key']

const player = ref<HTMLElement>()
const fullscreen = ref(false)
const paused = ref(false)
const visible = ref(!document.hidden)
const stream = computed(() => props.source?.stream)
const channels = computed(() => props.source?.channels ?? [])
const mode = ref<Mode>('grid')
const layout = computed(() => channels.value.length > 1 ? mode.value : 'single')
const mainId = ref('')
const secondaryId = ref('')
const main = computed(() => channels.value.find(c => c.id === mainId.value) ?? channels.value[0])
const others = computed(() => channels.value.filter(c => c.id !== main.value?.id))
const secondary = computed(() => others.value.find(c => c.id === secondaryId.value) ?? others.value[0])
const page = ref(0)
const pages = computed(() => Math.ceil(channels.value.length / 4))
const tiles = computed(() => {
  if (!main.value) return []
  if (layout.value === 'grid') return channels.value.slice(page.value * 4, page.value * 4 + 4)
  if (layout.value === 'pip' && secondary.value) return [main.value, secondary.value]
  return [main.value]
})
const nonce = ref(0)
const failed = ref(new Set<string>())

watch(() => props.source?.key, () => {
  mainId.value = secondaryId.value = ''
  page.value = 0
  failed.value.clear()
})
watch(pages, n => { page.value = Math.min(page.value, Math.max(n - 1, 0)) })

const caption = computed(() => [stream.value?.scene_name, stream.value?.task_code].filter(Boolean).join(' · '))
const emptyText = computed(() => {
  if (props.loading) return '正在获取画面'
  if (props.streamError) return '采集画面获取失败'
  if (props.stationId !== 'all') return '该工位暂无采集画面'
  if (props.monitor?.gateway_ok === false) return '网关异常，暂时无法获取画面'
  if (props.monitor?.busy) return '机械臂回零中，等待画面接入'
  return '暂无实时画面'
})

function focusChannel(id: string) {
  mainId.value = id
  mode.value = 'single'
}
function swap() {
  const previous = main.value.id
  mainId.value = secondary.value.id
  secondaryId.value = previous
}
function reconnect() {
  failed.value.clear()
  paused.value = false
  nonce.value++
}
function urlWithRetry(url: string) {
  if (!nonce.value) return url
  const [path, hash] = url.split('#', 2)
  return path + (path.includes('?') ? '&' : '?') + '_r=' + nonce.value + (hash ? '#' + hash : '')
}
// 主动断开离开视图的 MJPEG 长连接，包括切换布局和切换相机。
const vStream = { beforeUnmount: (el: HTMLImageElement) => el.removeAttribute('src') }
async function toggleFullscreen() {
  try {
    if (fullscreen.value) await document.exitFullscreen()
    else await player.value?.requestFullscreen()
  } catch {
    toast('当前浏览器无法切换全屏', { type: 'warn' })
  }
}
function syncFullscreen() { fullscreen.value = document.fullscreenElement === player.value }
function syncVisible() { visible.value = !document.hidden }
onMounted(() => {
  document.addEventListener('fullscreenchange', syncFullscreen)
  document.addEventListener('visibilitychange', syncVisible)
})
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)
  document.removeEventListener('visibilitychange', syncVisible)
})
</script>

<template>
  <section ref="player" class="card preview" aria-label="实时画面">
    <header>
      <h2>实时画面</h2>
      <span v-if="liveLabel" class="rec"><i class="dot-s crit" />{{ liveLabel }}</span>
      <span v-else-if="stream" class="streaming"><i class="dot-s good" />推流中</span>
      <div v-if="channels.length > 1" class="seg" role="group" aria-label="画面布局">
        <button v-for="m in modes" :key="m.key" type="button" :aria-pressed="layout === m.key"
          :title="m.label" :aria-label="m.label" @click="mode = m.key">
          <AppIcon v-if="m.key === 'grid'" name="grid" size="sm" />
          <svg v-else class="ic sm" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
            <rect v-if="m.key === 'pip'" x="11" y="11" width="7" height="5.5" rx="1" />
          </svg>
          <span>{{ m.label }}</span>
        </button>
      </div>
      <span v-else-if="channels.length" class="muted one">单路预览</span>
    </header>

    <div class="stage" :class="[layout, { pair: tiles.length === 2, solo: tiles.length === 1, idle: !channels.length }]">
      <div v-if="!channels.length || paused || !visible" class="blank">
        <span class="viewfinder"><AppIcon :name="paused ? 'pause' : 'camera'" size="lg" /></span>
        <span>{{ paused ? '预览已暂停' : emptyText }}</span>
        <button v-if="paused" type="button" @click="reconnect">恢复预览</button>
        <button v-else-if="streamError" type="button" @click="emit('refresh')">重新获取</button>
        <button v-else-if="stationId !== 'all' && !loading" type="button" @click="emit('reset')">查看全部工位</button>
      </div>
      <template v-else>
        <div v-for="(ch, index) in tiles" :key="ch.id" class="tile">
          <img v-if="ch.preview_url && !failed.has(ch.preview_url)" v-stream :key="urlWithRetry(ch.preview_url)"
            :src="urlWithRetry(ch.preview_url)" :alt="ch.name" @error="failed.add(ch.preview_url)" />
          <div v-else class="blank">
            <AppIcon name="eyeoff" />
            <span>{{ ch.preview_url ? '画面连接失败' : '暂无预览' }}</span>
            <button v-if="ch.preview_url && !(layout === 'pip' && index)" type="button" @click="reconnect">重新连接</button>
          </div>
          <div class="overlay">
            <label v-if="layout !== 'grid' && !index && channels.length > 1" class="picker">
              <span>{{ ch.name }}</span><AppIcon name="down" size="sm" />
              <select :value="main.id" aria-label="选择主画面" @change="mainId = ($event.target as HTMLSelectElement).value">
                <option v-for="item in channels" :key="item.id" :value="item.id">{{ item.name }}</option>
              </select>
            </label>
            <span v-else>{{ ch.name }}</span>
            <span class="rate num">{{ ch.fps_or_hz }}</span>
          </div>
          <button v-if="layout === 'grid'" type="button" class="focus-tile" :title="'放大' + ch.name"
            :aria-label="'放大' + ch.name" @click="focusChannel(ch.id)">
            <svg class="ic sm" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 13v7h7M20 11V4h-7M4 20l6-6M20 4l-6 6" />
            </svg>
          </button>
          <button v-else-if="layout === 'pip' && index" class="swap" type="button" title="交换主辅画面"
            aria-label="交换主辅画面" @click="swap"><AppIcon name="undo" size="sm" /></button>
        </div>
      </template>
    </div>

    <footer v-if="source || fullscreen || paused">
      <div class="context">
        <label v-if="sources.length > 1 && source" class="picker">
          <span>{{ source.label }}</span><AppIcon name="down" size="sm" />
          <select :value="source.key" aria-label="选择画面来源" @change="emit('select', ($event.target as HTMLSelectElement).value)">
            <option v-for="s in sources" :key="s.key" :value="s.key">{{ s.label }} {{ s.stream?.task_code }}</option>
          </select>
        </label>
        <span v-else-if="source" class="source">{{ source.key === 'head' ? '全局遥操作' : source.label }}</span>
        <span v-if="caption" class="caption" :title="caption">{{ caption }}</span>
        <span v-if="stream?.sync_offset_ms != null" class="offset num">同步偏差 {{ Math.round(stream.sync_offset_ms) }} ms</span>
      </div>
      <div class="tools">
        <div v-if="layout === 'grid' && pages > 1" class="paging">
          <button type="button" aria-label="上一组" :disabled="!page" @click="page--"><AppIcon name="left" size="sm" /></button>
          {{ page + 1 }}/{{ pages }}
          <button type="button" aria-label="下一组" :disabled="page + 1 >= pages" @click="page++"><AppIcon name="right" size="sm" /></button>
        </div>
        <label v-if="layout === 'pip' && others.length > 1" class="picker">
          辅画面<AppIcon name="down" size="sm" />
          <select :value="secondary.id" aria-label="选择辅画面" @change="secondaryId = ($event.target as HTMLSelectElement).value">
            <option v-for="item in others" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <button type="button" :disabled="!channels.length && !paused" :aria-label="paused ? '恢复预览' : '暂停预览'"
          :title="paused ? '恢复预览' : '暂停预览'" @click="paused ? reconnect() : paused = true">
          <AppIcon :name="paused ? 'play' : 'pause'" size="sm" /><span>{{ paused ? '恢复预览' : '暂停预览' }}</span>
        </button>
        <button type="button" aria-label="重连画面" title="重连画面" :disabled="!channels.length" @click="reconnect">
          <AppIcon name="refresh" size="sm" />
        </button>
        <button type="button" :title="fullscreen ? '退出全屏' : '全屏预览'" :aria-label="fullscreen ? '退出全屏' : '全屏预览'" @click="toggleFullscreen">
          <svg class="ic" viewBox="0 0 24 24" aria-hidden="true">
            <path :d="fullscreen ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'" />
          </svg>
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.preview { container-type: inline-size; align-self: start; min-width: 0; }
header, footer, .tools, .context, .picker, .rec, .streaming, .paging, button {
  display: flex; align-items: center; gap: 6px;
}
header, footer { justify-content: space-between; padding: 0 16px; gap: 12px; }
header { min-height: 58px; }
h2 { font-size: 15px; font-weight: 600; color: var(--title); }
header .seg, .one { margin-left: auto; }
.seg button { height: 26px; padding: 0 10px; }
.rec, .streaming, .one { font-size: 12.5px; }
.rec { color: var(--crit); }
.streaming { color: var(--good); }
button { border: 0; background: none; justify-content: center; color: inherit; padding: 0; }
button:disabled { opacity: .4; cursor: not-allowed; }
.stage {
  position: relative; display: grid; width: 100%; aspect-ratio: 16 / 9; gap: 4px; padding: 4px;
  background: #080f19; overflow: hidden; color: #eff6ff; grid-template: minmax(0, 1fr) / minmax(0, 1fr);
}
.preview:not(:fullscreen) .stage.idle { max-height: 325px; border-radius: 0 0 7px 7px; }
.stage.grid:not(.solo) { grid-template: repeat(2, minmax(0, 1fr)) / repeat(2, minmax(0, 1fr)); }
.stage.grid.pair { grid-template-rows: minmax(0, 1fr); }
.tile { position: relative; overflow: hidden; border-radius: 4px; background: #060c13; }
.tile img { display: block; width: 100%; height: 100%; object-fit: contain; }
.overlay {
  position: absolute; inset: 0 0 auto; padding: 9px 12px 26px;
  background: linear-gradient(#030c19b3, transparent); pointer-events: none;
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  font-size: 13px; font-weight: 500; text-shadow: 0 1px 3px #000;
}
.overlay > span, .picker > span, .source, .caption { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overlay .rate { font-size: 12px; font-weight: 400; flex: none; }
.overlay .picker { pointer-events: auto; padding: 2px 6px; background: #07152888; border-radius: 4px; }
.focus-tile, .swap { position: absolute; inset: auto 7px 7px auto; width: 28px; height: 28px; border-radius: 5px; background: #07152888; }
.focus-tile:hover, .swap:hover { background: #071528df; }
.pip .tile + .tile {
  position: absolute; bottom: 4%; right: 2.5%; width: 30%; aspect-ratio: 16 / 9;
  border: 2px solid #ffffffb0; border-radius: 6px; box-shadow: 0 3px 15px #0007;
}
.pip .tile + .tile .rate { display: none; }
.swap { inset: 0; width: 100%; height: 100%; justify-content: end; align-items: end; padding: 8px; background: transparent; }
.swap:hover { background: #07152844; }
.blank {
  position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; align-items: center;
  color: #acc0d6; gap: 10px; font-size: 13px; background: radial-gradient(ellipse at center, #14253a, #0a1421);
}
.blank button { color: #72e1ee; font-size: 13px; padding: 3px 10px; }
.blank button:hover { text-decoration: underline; }
.viewfinder { position: relative; display: grid; place-items: center; width: 64px; height: 48px; color: #7692af; margin-bottom: 4px; }
.viewfinder::before, .viewfinder::after { content: ''; position: absolute; inset: 0; border: 2px solid #526b88; border-radius: 8px; }
.viewfinder::before { mask: linear-gradient(to right, black 20%, transparent 20% 80%, black 80%); }
.viewfinder::after { background: #132438; inset: 32% -1px; border: none; border-radius: 0; }
.viewfinder .ic { width: 30px; height: 30px; z-index: 1; }
footer { min-height: 52px; font-size: 12.5px; padding-right: 10px; }
.context { gap: 14px; min-width: 0; color: var(--muted); }
.context .picker, .source { color: var(--text); max-width: 145px; }
.picker { position: relative; cursor: pointer; flex: none; }
.picker select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.picker:focus-within { outline: 2px solid var(--accent); outline-offset: 3px; }
.offset { flex: none; padding-left: 14px; border-left: 1px solid var(--line-strong); }
.tools, .paging { gap: 2px; flex: none; }
.tools button, .tools .picker { min-width: 32px; height: 32px; padding: 0 7px; border-radius: 5px; }
.tools button:hover:enabled, .tools .picker:hover { background: var(--btn-hover-bg); color: var(--accent-text); }
.preview:fullscreen { display: flex; flex-direction: column; background: var(--surface); border: 0; border-radius: 0; }
.preview:fullscreen .stage { flex: 1; min-height: 0; aspect-ratio: auto; }

@container (max-width: 600px) {
  header, footer { padding: 0 10px; gap: 8px; }
  .context { gap: 8px; }
  .tools button span { display: none; }
  .context .picker, .source { max-width: 110px; }
  .seg button { padding: 0 7px; }
  .overlay { padding: 6px 8px 16px; font-size: 12px; }
  .offset { padding-left: 8px; }
}
@container (max-width: 480px) {
  .seg button span, .rate { display: none; }
  header { min-height: 50px; }
  footer { flex-wrap: wrap; padding-block: 8px; gap: 4px; }
  .context { flex: 1 0 100%; font-size: 12px; }
  .tools { margin-left: auto; }
  .tools button span { display: inline; }
  .caption { max-width: 100%; }
  .stage { min-height: 185px; }
  .pip .tile + .tile { width: 38%; }
  .tile .blank { font-size: 12px; gap: 2px; }
  .tile .blank .ic { display: none; }
  .focus-tile { width: 25px; height: 25px; bottom: 4px; right: 4px; }
  .blank { gap: 6px; }
}
@container (max-width: 330px) {
  .tools button span { display: none; }
  .context { flex-wrap: wrap; row-gap: 3px; }
  .caption { flex: 1; min-width: 78px; }
  .offset { padding: 0; border: 0; }
  .overlay { font-size: 11px; }
  .seg { gap: 0; }
}
</style>
