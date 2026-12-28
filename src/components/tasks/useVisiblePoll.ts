import { onMounted, onBeforeUnmount, ref, watch } from 'vue'

/** delay 返回 0 即停止。仅在可见且当前视图需要时刷新，慢请求不排队。 */
export function useVisiblePoll(delay: () => number, run: () => Promise<unknown>, immediate = true) {
  const visible = ref(false)
  const sync = () => { visible.value = document.visibilityState === 'visible' }
  onMounted(() => {
    document.addEventListener('visibilitychange', sync)
    sync()
  })
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', sync))

  watch(() => visible.value ? delay() : 0, (ms, _, cleanup) => {
    if (!ms) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function tick() {
      try {
        await run()
      } catch {
        // 读数失效由调用方标记，后台轮询失败不连续弹出提示。
      } finally {
        if (!stopped) timer = setTimeout(tick, ms)
      }
    }
    cleanup(() => {
      stopped = true
      clearTimeout(timer)
    })
    if (immediate) void tick()
    else timer = setTimeout(tick, ms)
  })
}
