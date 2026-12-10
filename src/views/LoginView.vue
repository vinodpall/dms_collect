<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import BrandMark from '@/components/BrandMark.vue'
import { NAV_GROUPS } from '@/constants'
import { authApi } from '@/api'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'
import type { Anchor } from '@/components/login/hubLine'
import '@/styles/login.css'

const session = useSession()
const router = useRouter()
const route = useRoute()
const f = reactive({ u: '', p: '', remember: true })
const touched = reactive({ u: false, p: false })
const err = ref('')
const shake = ref(false)
const loading = ref(false)
const showPwd = ref(false)
const uErr = computed(() => (touched.u && !f.u.trim() ? '请输入账号' : ''))
const pErr = computed(() => (touched.p && !f.p ? '请输入密码' : ''))

/* 首次登录强制修改初始密码 */
const inResetMode = computed(() => session.authed && session.mustReset)
const rf = reactive({ oldPwd: '', newPwd: '', confirmPwd: '' })
const rErr = ref('')
const rLoading = ref(false)
const showNewPwd = ref(false)

async function submit() {
  touched.u = touched.p = true
  err.value = ''
  if (!f.u.trim() || !f.p) return
  loading.value = true
  const e = await session.login(f.u, f.p, f.remember)
  loading.value = false
  if (e) {
    err.value = e
    shake.value = false
    requestAnimationFrame(() => {
      shake.value = true
    })
    return
  }
  if (session.mustReset) {
    rf.oldPwd = f.p
    rf.newPwd = ''
    rf.confirmPwd = ''
    rErr.value = ''
    return
  }
  const r = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  if (r && r.startsWith('/')) {
    router.replace(r)
  } else {
    const first = session.allowed('dashboard')
      ? 'dashboard'
      : (NAV_GROUPS.flatMap((g) => g.items).find((k) => session.allowed(k)) ?? 'dashboard')
    router.replace({ name: first })
  }
}

async function submitReset() {
  rErr.value = ''
  if (!rf.oldPwd) {
    rErr.value = '请输入当前临时密码'
    return
  }
  if (rf.newPwd.length < 6) {
    rErr.value = '新密码长度不能少于 6 位'
    return
  }
  if (rf.newPwd === rf.oldPwd) {
    rErr.value = '新密码不能与初始密码相同'
    return
  }
  if (rf.newPwd !== rf.confirmPwd) {
    rErr.value = '两次输入的新密码不一致'
    return
  }
  rLoading.value = true
  try {
    const account = session.user?.u || f.u
    await authApi.changePassword({ old_password: rf.oldPwd, new_password: rf.newPwd })
    await session.logout()
    f.u = account
    f.p = ''
    touched.p = false
    rf.oldPwd = ''
    rf.newPwd = ''
    rf.confirmPwd = ''
    toast('初始密码已修改，请使用新密码重新登录')
  } catch (e: any) {
    rErr.value = e?.message || '修改密码失败，请重试'
    shake.value = false
    requestAnimationFrame(() => {
      shake.value = true
    })
  } finally {
    rLoading.value = false
  }
}

async function cancelReset() {
  await session.logout()
  rf.oldPwd = ''
  rf.newPwd = ''
  rf.confirmPwd = ''
  rErr.value = ''
  f.p = ''
}

document.title = '登录 · 数采管理平台'

/* ---------- Three.js 产线主视觉与空间锚点（零 VDOM 重排，直接 GPU translate3d 合成） ---------- */
const canvas = ref<HTMLCanvasElement>()
const root = ref<HTMLElement>()
const anchorsReady = ref(false)
const pinEls: Partial<Record<Anchor, HTMLElement>> = {}
const lastPts: Record<Anchor, { x: number; y: number }> = {
  test: { x: 0, y: 0 },
  teleop: { x: 0, y: 0 },
  umi: { x: 0, y: 0 },
}
const PINS: { key: Anchor; code: string; label: string }[] = [
  { key: 'test', code: 'ST-01', label: '双臂灵巧手检测' },
  { key: 'teleop', code: 'ST-02', label: 'VR 遥操作示教' },
  { key: 'umi', code: 'ST-03', label: 'UMI 手持采集' },
]

function applyPinTransforms(pts: Record<Anchor, { x: number; y: number }>) {
  for (const p of PINS) {
    const pt = pts[p.key]
    lastPts[p.key].x = pt.x
    lastPts[p.key].y = pt.y
    const el = pinEls[p.key]
    if (el) {
      el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) translate(-50%, -100%)`
    }
  }
}

function setPinRef(key: Anchor, el: unknown) {
  if (el instanceof HTMLElement) {
    pinEls[key] = el
    const pt = lastPts[key]
    el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) translate(-50%, -100%)`
  }
}

let api: { dispose(): void } | null = null

onMounted(async () => {
  if (!canvas.value) return
  try {
    const { createHubLine } = await import('@/components/login/hubLine')
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    api = createHubLine(canvas.value, {
      reserve: () => (root.value && root.value.clientWidth > 960 ? Math.min(460, root.value.clientWidth * 0.32) : 0),
      onLayout: (pts) => {
        applyPinTransforms(pts)
        if (!anchorsReady.value) anchorsReady.value = true
      },
      still: reducedMotion,
    })
  } catch (e) {
    console.warn('[login] 3D 场景初始化失败', e)
  }
})
onBeforeUnmount(() => {
  api?.dispose()
})
</script>

<template>
  <div ref="root" class="lg-page">
    <canvas ref="canvas" class="lg-canvas" aria-hidden="true" />
    <div class="lg-fx" aria-hidden="true" />

    <!-- 3D 工位空间投影悬浮锚点（直接 GPU translate3d 合成，不触发 Vue 响应式重渲染与布局回流） -->
    <div v-show="anchorsReady" class="lg-pins" aria-hidden="true">
      <div
        v-for="p in PINS"
        :key="p.key"
        :ref="(el) => setPinRef(p.key, el)"
        class="lg-pin"
      >
        <span class="lg-pin-pill">
          <i class="lg-pin-dot" />
          <em class="lg-pin-code">{{ p.code }}</em>
          <span>{{ p.label }}</span>
        </span>
        <i class="lg-pin-stem" />
      </div>
    </div>

    <header class="lg-brand">
      <BrandMark />
      <h1>数采管理平台</h1>
    </header>

    <section class="lg-side">
      <!-- 首次登录强制修改初始密码 -->
      <form v-if="inResetMode" class="lg-card" novalidate @submit.prevent="submitReset">
        <div class="lg-card-head">
          <h2>修改初始密码</h2>
        </div>
        <div v-if="rErr" class="lg-err" :class="{ shake }" role="alert"><AppIcon name="alert" size="sm" />{{ rErr }}</div>
        <label class="lg-field">
          <span class="lg-lb">当前临时密码</span>
          <span class="lg-box">
            <input v-model="rf.oldPwd" type="password" placeholder="请输入初始临时密码" autocomplete="current-password" />
          </span>
        </label>
        <label class="lg-field">
          <span class="lg-lb">新密码</span>
          <span class="lg-box">
            <input v-model="rf.newPwd" :type="showNewPwd ? 'text' : 'password'" placeholder="至少 6 位，区分大小写" autocomplete="new-password" />
            <button type="button" class="lg-eye" :aria-label="showNewPwd ? '隐藏密码' : '显示密码'" @click="showNewPwd = !showNewPwd"><AppIcon :name="showNewPwd ? 'eyeoff' : 'eye'" size="sm" /></button>
          </span>
        </label>
        <label class="lg-field">
          <span class="lg-lb">确认新密码</span>
          <span class="lg-box">
            <input v-model="rf.confirmPwd" :type="showNewPwd ? 'text' : 'password'" placeholder="再次输入新密码" autocomplete="new-password" />
          </span>
        </label>
        <button type="submit" class="lg-go" :disabled="rLoading">{{ rLoading ? '提交中…' : '确认修改并返回登录' }}</button>
        <div class="lg-row" style="justify-content:center;margin-top:10px;margin-bottom:0">
          <button type="button" style="background:none;border:0;color:inherit;cursor:pointer;font-size:12.5px;text-decoration:underline" @click="cancelReset">返回切换账号</button>
        </div>
      </form>

      <!-- 常规账号登录 -->
      <form v-else class="lg-card" novalidate @submit.prevent="submit">
        <div class="lg-card-head">
          <h2>账号登录</h2>
        </div>
        <div v-if="err" class="lg-err" :class="{ shake }" role="alert"><AppIcon name="alert" size="sm" />{{ err }}</div>
        <label class="lg-field">
          <span class="lg-lb">账号</span>
          <span class="lg-box" :class="{ bad: uErr }"><input v-model="f.u" placeholder="请输入账号" aria-label="账号" autocomplete="username" :aria-invalid="!!uErr" @blur="touched.u = true" /></span>
          <small v-if="uErr" class="lg-help">{{ uErr }}</small>
        </label>
        <label class="lg-field">
          <span class="lg-lb">密码</span>
          <span class="lg-box" :class="{ bad: pErr }">
            <input v-model="f.p" :type="showPwd ? 'text' : 'password'" placeholder="请输入密码" aria-label="密码" autocomplete="current-password" :aria-invalid="!!pErr" @blur="touched.p = true" />
            <button type="button" class="lg-eye" :aria-label="showPwd ? '隐藏密码' : '显示密码'" @click="showPwd = !showPwd"><AppIcon :name="showPwd ? 'eyeoff' : 'eye'" size="sm" /></button>
          </span>
          <small v-if="pErr" class="lg-help">{{ pErr }}</small>
        </label>
        <div class="lg-row"><label class="lg-check"><input v-model="f.remember" type="checkbox" />记住登录</label><span>忘记密码请联系管理员</span></div>
        <button type="submit" class="lg-go" :disabled="loading">{{ loading ? '验证中…' : '登 录' }}</button>
      </form>
    </section>
  </div>
</template>
