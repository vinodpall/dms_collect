<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import { NAV_GROUPS, PAGE_META } from '@/constants'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'

interface Item {
  t: string
  sub?: string
  k: string
  icon: string
  kw: string
  run: () => void
}
const router = useRouter()
const session = useSession()
const ui = useUi()
const q = ref('')
const act = ref(0)
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()

const items = computed<Item[]>(() => {
  const out: Item[] = []
  NAV_GROUPS.forEach((g) =>
    g.items
      .filter((i) => session.allowed(i))
      .forEach((id) =>
        out.push({
          t: PAGE_META[id].title,
          sub: g.g,
          k: '页面跳转',
          icon: PAGE_META[id].icon,
          kw: `${g.g} ${PAGE_META[id].title} ${id}`,
          run: () => router.push({ name: id }),
        })
      )
  )
  out.push({
    t: session.dark ? '切换为浅色主题' : '切换为深色赛博主题',
    sub: '外观偏好',
    k: '快捷操作',
    icon: session.dark ? 'sun' : 'moon',
    kw: '主题 深色 浅色 外观 theme dark light',
    run: () => session.toggleTheme(),
  })
  return out
})

const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  return s ? items.value.filter((it) => (it.t + ' ' + it.kw).toLowerCase().includes(s)) : items.value
})

watch(
  () => ui.paletteOpen,
  async (v) => {
    if (v) {
      q.value = ''
      act.value = 0
      await nextTick()
      input.value?.focus()
    }
  }
)
watch(q, () => {
  act.value = 0
})
watch(act, async () => {
  await nextTick()
  list.value?.querySelector('.act')?.scrollIntoView({ block: 'nearest' })
})

function run(i: number) {
  const it = shown.value[i]
  if (!it) return
  ui.paletteOpen = false
  it.run()
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    act.value = Math.min(shown.value.length - 1, act.value + 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    act.value = Math.max(0, act.value - 1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    run(act.value)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    ui.paletteOpen = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="ui.paletteOpen" class="layer modal palette" style="align-items:flex-start" @mousedown.self="ui.paletteOpen = false">
      <div class="cmd" role="dialog" aria-modal="true" aria-label="快速跳转" style="border:1px solid var(--line)">
        <div class="cmd-in">
          <AppIcon name="search" />
          <input ref="input" v-model="q" type="text" placeholder="搜索页面名称或快捷操作…" autocomplete="off" aria-label="快速跳转" @keydown="onKey" />
          <kbd>Esc</kbd>
        </div>
        <div ref="list" class="cmd-list" role="listbox">
          <div v-if="!shown.length" class="empty" style="padding:32px 12px">没有找到“{{ q }}”相关页面</div>
          <template v-for="(it, i) in shown" :key="it.k + it.t">
            <div v-if="i === 0 || shown[i - 1].k !== it.k" class="cmd-sec">{{ it.k }}</div>
            <button type="button" class="cmd-item" :class="{ act: i === act }" role="option" :aria-selected="i === act" @click="run(i)" @mousemove="act = i">
              <AppIcon :name="it.icon" />
              <span>{{ it.t }}</span>
              <small>{{ it.sub || it.k }}</small>
            </button>
          </template>
        </div>
        <div class="cmd-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 前往</span>
          <span><kbd>Esc</kbd> 关闭</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
