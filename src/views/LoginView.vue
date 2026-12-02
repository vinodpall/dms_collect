<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import BrandMark from '@/components/BrandMark.vue'
import { NAV_GROUPS } from '@/constants'
import { authApi } from '@/api'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'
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
  if (e) { err.value = e; shake.value = false; requestAnimationFrame(() => { shake.value = true }); return }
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
  if (!rf.oldPwd) { rErr.value = '请输入当前临时密码'; return }
  if (rf.newPwd.length < 6) { rErr.value = '新密码长度不能少于 6 位'; return }
  if (rf.newPwd === rf.oldPwd) { rErr.value = '新密码不能与初始密码相同'; return }
  if (rf.newPwd !== rf.confirmPwd) { rErr.value = '两次输入的新密码不一致'; return }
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
    requestAnimationFrame(() => { shake.value = true })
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

/* ---------- 主视觉 ---------- */
const canvas = ref<HTMLCanvasElement>()
const root = ref<HTMLElement>()
const failed = ref(false)
let api: { dispose(): void } | null = null

onMounted(async () => {
  if (!canvas.value) return
  try {
    const { createHubLine } = await import('@/components/login/hubLine')
    const still = false // 与训练场一致：动效始终播放
    api = createHubLine(canvas.value, {
      reserve: () => (root.value && root.value.clientWidth > 960 ? Math.min(330, root.value.clientWidth * 0.21) : 0),
      onLayout: () => {},
      still,
    })
  } catch (e) { console.warn('[login] 3D 场景初始化失败', e); failed.value = true }
})
onBeforeUnmount(() => { api?.dispose() })
</script>

<template>
  <div ref="root" class="lg-page">
    <canvas ref="canvas" class="lg-canvas" aria-hidden="true" />
    <div class="lg-fx" aria-hidden="true" />

    <header class="lg-brand">
      <BrandMark />
      <div><h1>数采管理平台</h1><p>EMBODIED DATA COLLECTION</p></div>
    </header>

    <div class="lg-caption">
      <h2>轮毂产线 · 具身数据采集示范站</h2>
      <p>VR 遥操作与 UMI 手持采集并行，人手动作、机器人状态与多路视频同步录制，从采集到入库全流程可追溯。</p>
    </div>

    <section class="lg-side">
      <!-- 首次登录强制修改初始密码 -->
      <form v-if="inResetMode" class="lg-card" novalidate @submit.prevent="submitReset">
        <span class="cn tl" /><span class="cn tr" /><span class="cn bl" /><span class="cn br" />
        <div class="lg-card-head">
          <h2>修改初始密码</h2>
          <p class="sub">账号 {{ session.user?.u }} 为首次登录，请先设置新密码后再登录系统</p>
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
        <div class="lg-row" style="justify-content:center;margin-top:4px">
          <button type="button" style="background:none;border:0;color:inherit;cursor:pointer;font-size:12.5px;text-decoration:underline" @click="cancelReset">返回切换账号</button>
        </div>
      </form>

      <!-- 常规账号登录 -->
      <form v-else class="lg-card" novalidate @submit.prevent="submit">
        <span class="cn tl" /><span class="cn tr" /><span class="cn bl" /><span class="cn br" />
        <div class="lg-card-head">
          <h2>账号登录</h2>
          <p class="sub">欢迎登录数采管理平台</p>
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
