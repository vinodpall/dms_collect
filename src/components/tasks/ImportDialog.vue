<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import {
  ApiError,
  DirectUploadError,
  importsApi,
  subscribeTeleopRecorded,
  uploadFileDirect,
  type DatasetOption,
  type ImportJobDetail,
  type ImportStatus,
  type LocalRecordingItem,
  type LocalRecordingsResult,
} from '@/api'
import { useDict } from '@/stores/dict'
import { useSession } from '@/stores/session'
import { confirmDlg } from '@/composables/confirm'
import { toast } from '@/composables/toast'

export type ImportMode = 'umi_upload' | 'umi_server'

const props = defineProps<{
  open: boolean
  mode?: ImportMode
  jobId?: number | null
  defaultKind?: 'umi' | 'teleop'
}>()

const emit = defineEmits<{
  close: []
  changed: []
  openEpisode: [episodeId: number]
  openServerImport: []
}>()

const dict = useDict()
const session = useSession()
const mayOperate = computed(() => session.can('tasks'))

const mode = computed<ImportMode>(() => props.mode ?? 'umi_server')
const localKind = ref<'umi' | 'teleop'>(props.defaultKind ?? 'umi')
const isTeleopLocal = computed(() => mode.value === 'umi_server' && localKind.value === 'teleop')
const drawerTitle = computed(() => {
  if (job.value) return `导入任务 #${job.value.id}`
  if (props.jobId) return `导入任务 #${props.jobId}`
  return mode.value === 'umi_upload' ? '本地目录上传' : '服务器目录导入'
})
const sceneId = ref<number | undefined>(undefined)
const datasetMode = ref<'existing' | 'new'>('existing')
const datasetId = ref<number | undefined>(undefined)
const datasetName = ref('')
const datasetOpts = ref<DatasetOption[]>([])
const datasetLoading = ref(false)

/* 本地待上传文件 */
interface LocalFileItem {
  name: string
  size: number
  file: File
  status: 'pending' | 'uploading' | 'done' | 'error'
  loaded: number
  error?: string
  uploadUrl?: string
}
const pickedFiles = ref<LocalFileItem[]>([])
const dirInputRef = ref<HTMLInputElement | null>(null)
const skippedFiles = ref<string[]>([])

/* 服务器目录录制 */
const localRecLoading = ref(false)
const localRec = ref<LocalRecordingsResult | null>(null)
const localRecFilter = ref<'all' | 'ready'>('all')
const selectedDirs = ref<string[]>([])

/* 当前导入任务详情 */
const job = ref<ImportJobDetail | null>(null)
const jobLoading = ref(false)
const submitting = ref(false)
const uploading = ref(false)
const uploadDone = ref(false)
const confirming = ref(false)
const abandoning = ref(false)
const keepWarn = ref(true)
const errorBanner = ref('')

let pollTimer: ReturnType<typeof setInterval> | null = null
let vioPollTimer: ReturnType<typeof setInterval> | null = null
let uploadAbort: AbortController | null = null
let wsUnsub: (() => void) | null = null

const MAX_FILES = 2000
const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024 // 5 GB
const MAX_RECORDINGS = 20

const sceneOpts = computed(() =>
  (dict.scenes || []).map((s) => ({
    value: s.id,
    label: s.name || s.short_name || s.scene_key,
  })),
)

const serverImportEnabled = computed(() => localRec.value?.enabled !== false)
const vioEnabled = computed(() => !isTeleopLocal.value && Boolean(localRec.value?.vio_enabled))
const vioBusyDirs = reactive<Record<string, boolean>>({})

const canPickRecording = (record: LocalRecordingItem) =>
  record.state === 'ready' && record.can_import !== false

const visibleLocalRecordings = computed<LocalRecordingItem[]>(() => {
  const items = localRec.value?.items ?? []
  if (localRecFilter.value === 'ready') return items.filter(canPickRecording)
  return items
})

function recCustomRow(record: LocalRecordingItem) {
  if (record.state !== 'solving') return {}
  const pct = Math.max(2, Math.min(100, record.vio?.progress ?? 0))
  return {
    class: 'imp-row-solving',
    style: { '--vio-pct': `${pct}%` } as Record<string, string>,
  }
}

const totalUploadBytes = computed(() => pickedFiles.value.reduce((s, f) => s + f.size, 0))
const uploadedBytes = computed(() => pickedFiles.value.reduce((s, f) => s + f.loaded, 0))
const uploadPercent = computed(() => {
  if (!totalUploadBytes.value) return 0
  return Math.min(100, Math.round((uploadedBytes.value / totalUploadBytes.value) * 100))
})

const STATUS_BADGE: Record<ImportStatus, ['good' | 'warn' | 'crit' | 'accent' | 'muted', string]> = {
  uploading: ['accent', '上传中'],
  validating: ['accent', '校验中'],
  validated: ['warn', '待确认'],
  confirmed: ['good', '已入库'],
  failed: ['crit', '失败'],
  canceled: ['muted', '已放弃'],
}

const REC_STATE_BADGE: Record<LocalRecordingItem['state'], ['good' | 'warn' | 'crit' | 'accent' | 'muted', string]> = {
  ready: ['good', '可导入'],
  copying: ['warn', '拷贝中'],
  incomplete: ['crit', '不完整'],
  importing: ['accent', '导入中'],
  solving: ['accent', '解算中'],
  imported: ['muted', '已入库'],
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtDurMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  return `${(ms / 1000).toFixed(1)} s`
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 19)
}

function fmtElapsed(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  const totalSec = Math.floor(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return m > 0 ? `${m}分${s}秒` : `${s}秒`
}

function stopVioPolling() {
  if (vioPollTimer) {
    clearInterval(vioPollTimer)
    vioPollTimer = null
  }
}

function stopWs() {
  if (wsUnsub) {
    wsUnsub()
    wsUnsub = null
  }
}

function syncWsSubscription() {
  if (props.open && !job.value && isTeleopLocal.value) {
    if (!wsUnsub) {
      wsUnsub = subscribeTeleopRecorded((ev) => {
        toast(`收到新遥操作录制：${ev.dir}`)
        fetchLocalRecordings(true)
      })
    }
  } else {
    stopWs()
  }
}

function syncVioPolling() {
  const hasSolving = !isTeleopLocal.value && (localRec.value?.items ?? []).some((i) => i.state === 'solving')
  if (props.open && !job.value && mode.value === 'umi_server' && hasSolving) {
    if (!vioPollTimer) {
      vioPollTimer = setInterval(() => {
        fetchLocalRecordings(true)
      }, 4000)
    }
  } else {
    stopVioPolling()
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  stopVioPolling()
  stopWs()
}

function startPolling(id: number) {
  stopPolling()
  pollTimer = setInterval(async () => {
    try {
      const latest = await importsApi.get(id)
      job.value = latest
      if (latest.status !== 'validating') {
        stopPolling()
        emit('changed')
      }
    } catch {
      /* 下轮重试 */
    }
  }, 2000)
}

async function fetchDatasetOptions() {
  datasetLoading.value = true
  try {
    const opts = await importsApi.getDatasetOptions(sceneId.value ? { scene_id: sceneId.value } : undefined)
    datasetOpts.value = Array.isArray(opts) ? opts : []
    if (datasetOpts.value.length === 0) {
      datasetId.value = undefined
      if (datasetMode.value === 'existing') {
        datasetMode.value = 'new'
      }
    } else if (datasetMode.value === 'existing') {
      if (!datasetOpts.value.some((d) => d.id === datasetId.value)) {
        datasetId.value = datasetOpts.value[0]?.id
      }
    }
  } catch {
    datasetOpts.value = []
    datasetId.value = undefined
  } finally {
    datasetLoading.value = false
  }
}

async function fetchLocalRecordings(silent = false) {
  if (!silent) localRecLoading.value = true
  try {
    const res = await importsApi.getLocalRecordings({ kind: localKind.value })
    localRec.value = res
    const readySet = new Set(res.items.filter(canPickRecording).map((i) => i.dir))
    selectedDirs.value = selectedDirs.value.filter((d) => readySet.has(d))
    syncVioPolling()
    syncWsSubscription()
  } catch (err: any) {
    if (!silent) toast(err?.message || '获取服务器目录录制失败', { type: 'warn' })
  } finally {
    if (!silent) localRecLoading.value = false
  }
}

function switchLocalKind(nextKind: 'umi' | 'teleop') {
  if (localKind.value === nextKind) return
  localKind.value = nextKind
  selectedDirs.value = []
  errorBanner.value = ''
  stopVioPolling()
  syncWsSubscription()
  fetchLocalRecordings()
}

async function runVio(dirs: string[], force = false) {
  if (!dirs.length || !mayOperate.value) return
  if (force) {
    const ok = await confirmDlg({
      title: '重新解算位姿？',
      msg: `「${dirs[0]}」已有轨迹数据，重新解算会覆盖原轨迹且每只手需耗时数分钟，是否继续？`,
      ok: '确认重算',
    })
    if (!ok) return
  }
  dirs.forEach((d) => { vioBusyDirs[d] = true })
  try {
    const res = await importsApi.runLocalVio(dirs, force)
    const q = res.queued?.length ?? 0
    const s = res.skipped?.length ?? 0
    if (q > 0) {
      toast(`已提交 ${q} 条录制进入位姿解算队列${s ? `（跳过 ${s} 条已有轨迹）` : ''}`)
    } else if (s > 0) {
      toast('所选录制均已有轨迹，无需重复解算', { type: 'warn' })
    }
    await fetchLocalRecordings(true)
  } catch (err: any) {
    toast(err?.message || '提交位姿解算失败', { type: 'crit' })
  } finally {
    dirs.forEach((d) => { delete vioBusyDirs[d] })
  }
}

async function cancelVio(dirs: string[]) {
  if (!dirs.length || !mayOperate.value) return
  const ok = await confirmDlg({
    title: '取消位姿解算？',
    msg: '取消后正在运行的算法进程会在数秒内停止，已解算完成的单手轨迹会保留。',
    ok: '确认取消',
    danger: true,
  })
  if (!ok) return
  dirs.forEach((d) => { vioBusyDirs[d] = true })
  try {
    await importsApi.cancelLocalVio(dirs)
    toast('已发送取消位姿解算指令')
    await fetchLocalRecordings(true)
  } catch (err: any) {
    toast(err?.message || '取消位姿解算失败', { type: 'crit' })
  } finally {
    dirs.forEach((d) => { delete vioBusyDirs[d] })
  }
}

async function loadJob(id: number) {
  stopPolling()
  jobLoading.value = true
  errorBanner.value = ''
  try {
    const data = await importsApi.get(id)
    job.value = data
    keepWarn.value = true
    if (data.status === 'validating') {
      startPolling(data.id)
    }
  } catch (err: any) {
    errorBanner.value = err?.message || '获取导入任务详情失败'
  } finally {
    jobLoading.value = false
  }
}

function resetCreateState() {
  stopPolling()
  uploadAbort?.abort()
  uploadAbort = null
  job.value = null
  pickedFiles.value = []
  skippedFiles.value = []
  selectedDirs.value = []
  datasetName.value = ''
  datasetMode.value = 'existing'
  errorBanner.value = ''
  keepWarn.value = true
  uploading.value = false
  uploadDone.value = false
  submitting.value = false
}

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      stopPolling()
      uploadAbort?.abort()
      return
    }
    if (!dict.scenes.length) {
      await dict.fetchAll()
    }
    if (props.jobId) {
      resetCreateState()
      await loadJob(props.jobId)
      return
    }
    resetCreateState()
    localKind.value = props.defaultKind ?? 'umi'
    if (!sceneId.value || !dict.scenes.some((s) => s.id === sceneId.value)) {
      sceneId.value = dict.scenes[0]?.id
    }
    if (mode.value === 'umi_server') {
      await Promise.all([fetchDatasetOptions(), fetchLocalRecordings()])
    } else {
      await fetchDatasetOptions()
    }
  },
  { immediate: true },
)

watch(sceneId, () => {
  if (props.open && !job.value) {
    fetchDatasetOptions()
  }
})

onBeforeUnmount(() => {
  stopPolling()
  uploadAbort?.abort()
})

function onPickUmiDir(e: Event) {
  const input = e.target as HTMLInputElement
  const list = Array.from(input.files || [])
  input.value = ''
  errorBanner.value = ''
  const next: LocalFileItem[] = []
  const seen = new Set<string>()
  for (const file of list) {
    const rel = (file as any).webkitRelativePath || file.name
    if (seen.has(rel)) continue
    if (file.size > MAX_FILE_SIZE) {
      toast(`${rel} 超过 5 GB 限制`, { type: 'warn' })
      return
    }
    if (next.length >= MAX_FILES) {
      toast(`单次最多导入 ${MAX_FILES} 个文件`, { type: 'warn' })
      break
    }
    seen.add(rel)
    next.push({ name: rel, size: file.size, file, status: 'pending', loaded: 0 })
  }
  pickedFiles.value = next
  const hasMeta = next.some((f) => /(^|\/)meta_info\.json$/i.test(f.name))
  if (next.length && !hasMeta) {
    errorBanner.value = '所选目录中未检测到 meta_info.json，请选择包含 meta_info.json 的本地录制目录'
  }
}

function toggleRecordingDir(dir: string, checked: boolean) {
  if (checked) {
    if (selectedDirs.value.length >= MAX_RECORDINGS) {
      toast(`单次最多选择 ${MAX_RECORDINGS} 条录制`, { type: 'warn' })
      return
    }
    if (!selectedDirs.value.includes(dir)) selectedDirs.value = [...selectedDirs.value, dir]
  } else {
    selectedDirs.value = selectedDirs.value.filter((d) => d !== dir)
  }
}

const datasetReady = computed(() =>
  datasetMode.value === 'existing' ? Boolean(datasetId.value) : Boolean(datasetName.value.trim()),
)

const step1Done = computed(() => Boolean(sceneId.value) && datasetReady.value)

const step2Done = computed(() => {
  if (mode.value === 'umi_server') return selectedDirs.value.length > 0
  return pickedFiles.value.length > 0 && pickedFiles.value.some((f) => /(^|\/)meta_info\.json$/i.test(f.name))
})

const canCreate = computed(() => {
  if (!mayOperate.value || submitting.value) return false
  return step1Done.value && step2Done.value
})

async function runUploadPool(jobIdVal: number, targets: LocalFileItem[]) {
  uploading.value = true
  uploadAbort = new AbortController()
  const signal = uploadAbort.signal
  const queue = targets.filter((t) => t.status !== 'done' && t.uploadUrl)
  let cursor = 0
  const CONCURRENCY = 3

  async function worker() {
    while (cursor < queue.length) {
      if (signal.aborted) return
      const item = queue[cursor++]
      item.status = 'uploading'
      item.error = undefined
      try {
        await uploadFileDirect(
          item.uploadUrl!,
          item.file,
          (loaded) => {
            item.loaded = loaded
          },
          signal,
        )
        item.status = 'done'
        item.loaded = item.size
      } catch (err: any) {
        if (err instanceof DirectUploadError && err.status === 403 && !signal.aborted) {
          // 签名过期自动刷新一次
          try {
            const refreshed = await importsApi.refreshUploadUrls(jobIdVal, [item.name])
            const newTarget = refreshed.uploads?.find((u) => u.name === item.name)
            if (newTarget?.upload_url) {
              item.uploadUrl = newTarget.upload_url
              await uploadFileDirect(
                item.uploadUrl,
                item.file,
                (loaded) => {
                  item.loaded = loaded
                },
                signal,
              )
              item.status = 'done'
              item.loaded = item.size
              continue
            }
          } catch (retryErr: any) {
            item.status = 'error'
            item.error = retryErr?.message || '刷新上传地址后重试失败'
            continue
          }
        }
        item.status = 'error'
        item.error = err?.message || '上传失败'
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()))
  uploading.value = false
}

async function triggerValidate(jobIdVal: number) {
  submitting.value = true
  errorBanner.value = ''
  try {
    const res = await importsApi.validate(jobIdVal)
    job.value = res
    emit('changed')
    if (res.status === 'validating') {
      startPolling(res.id)
    }
  } catch (err: any) {
    if (err instanceof ApiError && err.code === 40901 && Array.isArray(err.data?.missing)) {
      const missing: string[] = err.data.missing
      const missingSet = new Set(missing)
      pickedFiles.value.forEach((f) => {
        if (missingSet.has(f.name)) {
          f.status = 'error'
          f.loaded = 0
          f.error = '存储中缺少此文件，请补传'
        }
      })
      errorBanner.value = `${err.message}（缺失 ${missing.length} 个文件：${missing.slice(0, 5).join('、')}${missing.length > 5 ? '…' : ''}）`
    } else {
      errorBanner.value = err?.message || '提交校验失败'
    }
  } finally {
    submitting.value = false
  }
}

function finishUploadOnly() {
  uploadDone.value = true
  emit('changed')
  toast('本地目录上传完成，请前往「服务器目录导入」进行后续的解算与导入')
}

function goToServerImport() {
  emit('close')
  emit('openServerImport')
}

async function retryFailedUploads() {
  if (!job.value) return
  const failed = pickedFiles.value.filter((f) => f.status !== 'done')
  if (!failed.length) {
    finishUploadOnly()
    return
  }
  errorBanner.value = ''
  try {
    const refreshed = await importsApi.refreshUploadUrls(
      job.value.id,
      failed.map((f) => f.name),
    )
    const urlMap = new Map((refreshed.uploads || []).map((u) => [u.name, u.upload_url]))
    failed.forEach((f) => {
      const u = urlMap.get(f.name)
      if (u) f.uploadUrl = u
      f.status = 'pending'
      f.loaded = 0
      f.error = undefined
    })
    await runUploadPool(job.value.id, failed)
    const stillFailed = pickedFiles.value.filter((f) => f.status === 'error')
    if (!stillFailed.length) {
      finishUploadOnly()
    } else {
      errorBanner.value = `仍有 ${stillFailed.length} 个文件上传失败，请重试`
    }
  } catch (err: any) {
    errorBanner.value = err?.message || '刷新上传地址失败'
  }
}

async function submitCreate() {
  if (!canCreate.value || !sceneId.value) return
  errorBanner.value = ''
  submitting.value = true
  try {
    const basePayload: any = {
      kind: mode.value === 'umi_server' ? localKind.value : 'umi',
      scene_id: sceneId.value,
    }
    if (datasetMode.value === 'existing') {
      basePayload.dataset_id = datasetId.value
    } else {
      basePayload.dataset_name = datasetName.value.trim()
    }

    if (mode.value === 'umi_server') {
      basePayload.recordings = selectedDirs.value
      const created = await importsApi.create(basePayload)
      job.value = created
      emit('changed')
      toast('已提交服务器目录导入，正在后台校验与转码')
      if (created.status === 'validating') {
        startPolling(created.id)
      }
      return
    }

    // 浏览器本地目录上传（仅上传，完成后前往服务器目录继续导入）
    basePayload.files = pickedFiles.value.map((f) => ({ name: f.name, size: f.size }))
    const created = await importsApi.create(basePayload)
    job.value = created
    skippedFiles.value = created.skipped || []
    emit('changed')

    const urlMap = new Map((created.uploads || []).map((u) => [u.name, u.upload_url]))
    const toUpload: LocalFileItem[] = []
    pickedFiles.value.forEach((f) => {
      const url = urlMap.get(f.name)
      if (url) {
        f.uploadUrl = url
        f.status = 'pending'
        f.loaded = 0
        toUpload.push(f)
      } else {
        // 已被后端 skipped 过滤掉的隐藏/系统文件
        f.status = 'done'
        f.loaded = f.size
      }
    })

    submitting.value = false
    await runUploadPool(created.id, toUpload)
    const failed = toUpload.filter((f) => f.status !== 'done')
    if (failed.length) {
      errorBanner.value = `${failed.length} 个文件上传失败，可点击“重试失败文件”补传`
      return
    }
    finishUploadOnly()
  } catch (err: any) {
    if (err instanceof ApiError && err.code === 40901 && Array.isArray(err.data?.blocked)) {
      const lines = err.data.blocked.map((b: any) => `${b.dir}（${b.state}）：${(b.messages || []).join('；') || '当前不可导入'}`)
      errorBanner.value = `${err.message}：${lines.join(' | ')}`
      fetchLocalRecordings()
    } else if (err instanceof ApiError && err.code === 40001 && Array.isArray(err.data?.missing)) {
      errorBanner.value = `${err.message}：目录不存在（${err.data.missing.join('、')}）`
      fetchLocalRecordings()
    } else {
      errorBanner.value = err?.message || '新建导入任务失败'
    }
  } finally {
    submitting.value = false
  }
}

async function doConfirm() {
  if (!job.value) return
  confirming.value = true
  errorBanner.value = ''
  try {
    const res = await importsApi.confirm(job.value.id, keepWarn.value)
    job.value = res
    emit('changed')
    toast(`已确认入库，共入库 ${res.episode_count} 条数据`)
  } catch (err: any) {
    errorBanner.value = err?.message || '确认入库失败'
  } finally {
    confirming.value = false
  }
}

async function doAbandon() {
  if (!job.value) return
  const ok = await confirmDlg({
    title: '放弃此次导入？',
    msg:
      job.value.origin === 'server'
        ? '放弃后本次导入记录将置为已放弃，已生成的临时预览会被清理，服务器原始目录文件不受影响。'
        : '放弃后已上传的文件和临时预览将一并删除且无法恢复，确认继续吗？',
    ok: '确认放弃',
    danger: true,
  })
  if (!ok) return
  abandoning.value = true
  uploadAbort?.abort()
  stopPolling()
  errorBanner.value = ''
  try {
    const res = await importsApi.abandon(job.value.id)
    job.value = res
    emit('changed')
    toast('已放弃此次导入')
  } catch (err: any) {
    errorBanner.value = err?.message || '放弃导入失败'
  } finally {
    abandoning.value = false
  }
}

function jumpEpisode(epId: number) {
  emit('close')
  emit('openEpisode', epId)
}

function openExistingJob(id: number) {
  resetCreateState()
  loadJob(id)
}

const recCols = computed(() => [
  { title: '选择', key: 'pick', width: 48, align: 'center' as const },
  { title: '录制目录', key: 'dir', width: 158, ellipsis: true },
  { title: '状态', key: 'state', width: 88, align: 'center' as const },
  {
    title: isTeleopLocal.value ? '采集质检' : '设备 / 位姿',
    key: 'devices',
    width: 112,
    ellipsis: true,
  },
  { title: '时长', key: 'duration', width: 72, align: 'right' as const },
  { title: '体量 / 文件', key: 'size', width: 108 },
  { title: '说明 / 操作', key: 'info', ellipsis: true },
])

const itemCols = [
  { title: '封面', key: 'thumb', width: 72, align: 'center' as const },
  { title: '名称', key: 'name', width: 180, ellipsis: true },
  { title: '结论', key: 'verdict', width: 84, align: 'center' as const },
  { title: '时长 / 规格', key: 'spec', width: 165, ellipsis: true },
  { title: '说明', key: 'messages', ellipsis: true },
  { title: '操作', key: 'act', width: 96, align: 'center' as const },
]
</script>

<template>
  <a-drawer
    :open="open"
    placement="right"
    :width="'min(860px, 94vw)'"
    :destroy-on-close="true"
    @close="emit('close')"
  >
    <template #title>
      <div class="row" style="gap:8px;align-items:center">
        <span>{{ drawerTitle }}</span>
        <StatusBadge v-if="job" :kind="STATUS_BADGE[job.status][0]" :text="STATUS_BADGE[job.status][1]" />
      </div>
    </template>

    <a-spin :spinning="jobLoading">
      <a-alert
        v-if="errorBanner"
        type="error"
        show-icon
        closable
        :message="errorBanner"
        style="margin-bottom:12px"
        @close="errorBanner = ''"
      />

      <!-- 阶段一：新建导入 -->
      <template v-if="!job">
        <a-alert
          v-if="mode === 'umi_server' && !serverImportEnabled"
          type="warning"
          show-icon
          style="margin-bottom:12px"
          message="当前环境未启用服务器目录导入"
        />

        <a-form layout="vertical" class="imp-form">
          <!-- 步骤 1：场景与目标数据集 -->
          <div class="imp-step" :class="{ active: !step1Done, done: step1Done }">
            <div class="imp-step-head">
              <div class="row" style="gap:8px;align-items:center">
                <span class="imp-step-num">{{ step1Done ? '✓' : '1' }}</span>
                <b>选择场景与目标数据集</b>
              </div>
            </div>

            <div class="imp-row">
              <a-form-item label="所属场景" required style="flex:1;margin-bottom:0" :class="{ 'imp-need': !sceneId }">
                <a-select
                  v-model:value="sceneId"
                  :options="sceneOpts"
                  placeholder="请选择场景"
                  show-search
                  option-filter-prop="label"
                />
              </a-form-item>

              <a-form-item required style="flex:1.6;margin-bottom:0" :class="{ 'imp-need': Boolean(sceneId) && !datasetReady }">
                <template #label>
                  <div class="imp-ds-label">
                    <span>目标数据集</span>
                    <a-radio-group v-model:value="datasetMode" size="small" button-style="solid" class="imp-ds-switch">
                      <a-radio-button value="existing" :disabled="!datasetOpts.length">
                        已有数据集{{ datasetOpts.length ? ` (${datasetOpts.length})` : '' }}
                      </a-radio-button>
                      <a-radio-button value="new">新建数据集</a-radio-button>
                    </a-radio-group>
                  </div>
                </template>
                <a-select
                  v-if="datasetMode === 'existing'"
                  v-model:value="datasetId"
                  :loading="datasetLoading"
                  placeholder="选择该场景下的已有数据集"
                  show-search
                  option-filter-prop="label"
                  :options="datasetOpts.map((d) => ({ value: d.id, label: `${d.code} · ${d.name}` }))"
                />
                <a-input
                  v-else
                  v-model:value="datasetName"
                  placeholder="输入新数据集名称（如：12 月实采批次）"
                  :maxlength="80"
                  allow-clear
                />
              </a-form-item>
            </div>
          </div>

          <!-- 步骤 2：选择要导入的数据（完成步骤 1 后解锁并高亮） -->
          <div class="imp-step" :class="{ locked: !step1Done, active: step1Done && !step2Done, done: step1Done && step2Done }">
            <div class="imp-step-head">
              <div class="row" style="gap:8px;align-items:center">
                <span class="imp-step-num">{{ step1Done && step2Done ? '✓' : '2' }}</span>
                <b>
                  {{ mode === 'umi_server' ? '勾选服务器录制目录' : '选择本地录制目录' }}
                </b>
              </div>
              <div v-if="mode === 'umi_server'" class="row" style="gap:8px;flex-wrap:nowrap">
                <a-radio-group
                  :value="localKind"
                  size="small"
                  button-style="solid"
                  @change="(e: any) => switchLocalKind(e.target.value)"
                >
                  <a-radio-button value="umi">UMI 手持</a-radio-button>
                  <a-radio-button value="teleop">遥操作</a-radio-button>
                </a-radio-group>
                <a-button
                  size="small"
                  style="min-width:92px"
                  :loading="localRecLoading"
                  @click="() => fetchLocalRecordings()"
                >
                  <AppIcon v-if="!localRecLoading" name="refresh" size="sm" />刷新目录
                </a-button>
              </div>
            </div>

            <div class="imp-step-body">
              <!-- 模式 A：本地目录上传 -->
              <template v-if="mode === 'umi_upload'">
                <a-form-item label="请勿打包成 zip，所选目录中需包含 meta_info.json" style="margin-bottom:0">
                  <input
                    ref="dirInputRef"
                    type="file"
                    webkitdirectory
                    directory
                    multiple
                    style="display:none"
                    @change="onPickUmiDir"
                  />
                  <div
                    class="imp-drop"
                    role="button"
                    tabindex="0"
                    title="选择本地录制目录"
                    aria-label="选择本地录制目录"
                    @click="dirInputRef?.click()"
                    @keydown.enter.prevent="dirInputRef?.click()"
                  >
                    <AppIcon name="plus" class="imp-drop-plus" />
                  </div>
                  <div v-if="pickedFiles.length" class="imp-file-list">
                    <div v-for="f in pickedFiles.slice(0, 40)" :key="f.name" class="imp-file-row">
                      <span class="mono cell-ellipsis" :title="f.name">{{ f.name }}</span>
                      <span class="mono muted">{{ fmtBytes(f.size) }}</span>
                    </div>
                    <div v-if="pickedFiles.length > 40" class="muted" style="font-size:12px;padding:4px 8px">
                      … 其余 {{ pickedFiles.length - 40 }} 个文件已略去预览
                    </div>
                  </div>
                </a-form-item>
              </template>

              <!-- 模式 B：服务器目录导入 -->
              <template v-else>
                <a-table
                  class="imp-rec-table"
                  size="small"
                  row-key="dir"
                  :loading="localRecLoading"
                  :columns="recCols"
                  :data-source="visibleLocalRecordings"
                  :custom-row="recCustomRow"
                  :pagination="{ pageSize: 5, showSizeChanger: false, hideOnSinglePage: false, showTotal: (n: number) => `共 ${n} 条` }"
                >
                  <template #bodyCell="{ column, record }">
                    <template v-if="column.key === 'pick'">
                      <a-checkbox
                        :disabled="!canPickRecording(record)"
                        :checked="selectedDirs.includes(record.dir)"
                        @change="(e: any) => toggleRecordingDir(record.dir, e.target.checked)"
                      />
                    </template>
                    <template v-else-if="column.key === 'dir'">
                      <div class="cell-main">
                        <span class="mono" :title="record.dir">{{ record.dir }}</span>
                        <small class="muted">{{ fmtTime(record.recorded_at) }}</small>
                      </div>
                    </template>
                    <template v-else-if="column.key === 'state'">
                      <StatusBadge
                        :kind="(REC_STATE_BADGE[record.state as LocalRecordingItem['state']] || ['muted', record.state])[0]"
                        :text="record.state_label || (isTeleopLocal && record.state === 'copying' ? '录制中' : REC_STATE_BADGE[record.state as LocalRecordingItem['state']]?.[1] || record.state)"
                      />
                    </template>
                    <template v-else-if="column.key === 'devices'">
                      <template v-if="isTeleopLocal">
                        <a-tooltip v-if="record.quality" :title="record.quality.text || undefined">
                          <StatusBadge
                            :kind="record.quality.passed ? 'good' : 'crit'"
                            :text="record.quality.passed ? '质检通过' : '质检未通过'"
                          />
                        </a-tooltip>
                        <span v-else class="muted" style="font-size:12px">导入时质检</span>
                      </template>
                      <span
                        v-else
                        class="cell-ellipsis"
                        :title="record.devices?.map((d: any) => `${d.side === 'left' ? '左' : d.side === 'right' ? '右' : d.side}:${d.sn || d.dir}`).join(' / ')"
                      >
                        {{ record.devices?.length || 0 }} 台 ·
                        <span :style="{ color: record.has_trajectory ? '#3dbb80' : '#ffc15c' }">
                          {{ record.has_trajectory ? '含位姿' : '无位姿' }}
                        </span>
                      </span>
                    </template>
                    <template v-else-if="column.key === 'duration'">
                      <span class="mono">{{ record.duration_s !== null && record.duration_s !== undefined ? `${record.duration_s.toFixed(1)} s` : '—' }}</span>
                    </template>
                    <template v-else-if="column.key === 'size'">
                      <span class="mono muted">{{ fmtBytes(record.size_bytes) }} / {{ record.file_count }}</span>
                    </template>
                    <template v-else-if="column.key === 'info'">
                      <template v-if="record.state === 'solving' && !isTeleopLocal">
                        <div class="imp-vio-row">
                          <a-tooltip :title="record.vio?.progress_text || (record.vio?.state === 'queued' ? '排队中，等待算法节点接单' : '正在解算位姿')">
                            <span class="imp-vio-running">
                              <span class="imp-vio-pulse" />
                              <b class="mono">{{ record.vio?.progress ?? 0 }}%</b>
                              <span v-if="record.vio?.started_at" class="mono muted" style="font-size:11px">{{ fmtElapsed(record.vio.started_at) }}</span>
                            </span>
                          </a-tooltip>
                          <a-button
                            size="small"
                            type="link"
                            danger
                            style="padding:0 2px;height:auto;font-size:12px"
                            :loading="Boolean(vioBusyDirs[record.dir])"
                            :disabled="!mayOperate"
                            @click="cancelVio([record.dir])"
                          >
                            取消
                          </a-button>
                        </div>
                      </template>
                      <template v-else-if="record.state === 'importing' && record.import_job_id">
                        <a @click="openExistingJob(record.import_job_id)">查看导入 #{{ record.import_job_id }}</a>
                      </template>
                      <template v-else-if="record.state === 'imported' && record.episode_ids?.length">
                        <a @click="jumpEpisode(record.episode_ids[0])">查看数据 #{{ record.episode_ids[0] }}</a>
                      </template>
                      <template v-else-if="record.state === 'copying'">
                        <span class="muted">{{ isTeleopLocal ? '录制中，结束后自动更新' : '文件拷贝中，请稍后刷新' }}</span>
                      </template>
                      <template v-else-if="isTeleopLocal && record.can_import === false">
                        <span
                          class="cell-ellipsis"
                          style="color:var(--crit)"
                          :title="record.quality?.text || record.messages?.join('；') || '质检未通过，不可导入'"
                        >
                          {{ record.quality?.text || record.messages?.join('；') || '质检未通过，不可导入' }}
                        </span>
                      </template>
                      <template v-else-if="isTeleopLocal && record.state === 'ready'">
                        <span class="muted" style="font-size:12px">
                          {{ record.quality === null ? '可勾选导入（导入时自动质检）' : '可勾选导入' }}
                        </span>
                      </template>
                      <template v-else-if="record.state === 'ready' && !record.has_trajectory">
                        <div class="imp-vio-row">
                          <a-tooltip
                            v-if="record.vio && (record.vio.state === 'failed' || record.vio.state === 'timeout')"
                            :title="record.vio.error_msg || '位姿解算失败'"
                          >
                            <span class="imp-vio-fail">
                              {{ record.vio.state === 'timeout' ? '解算超时' : '解算失败' }}
                            </span>
                          </a-tooltip>
                          <span v-else-if="!vioEnabled && record.messages?.length" class="cell-ellipsis" style="color:#ffc15c" :title="record.messages.join('；')">
                            {{ record.messages.join('；') }}
                          </span>
                          <a-button
                            v-if="vioEnabled"
                            size="small"
                            type="link"
                            class="imp-vio-btn"
                            :loading="Boolean(vioBusyDirs[record.dir])"
                            :disabled="!mayOperate"
                            @click="runVio([record.dir])"
                          >
                            {{ record.vio && (record.vio.state === 'failed' || record.vio.state === 'timeout') ? '重试解算' : '解算位姿' }}
                          </a-button>
                        </div>
                      </template>
                      <template v-else-if="record.state === 'ready' && record.has_trajectory">
                        <div class="imp-vio-row">
                          <span class="muted" style="font-size:12px">可勾选导入</span>
                          <a-button
                            v-if="vioEnabled"
                            size="small"
                            type="link"
                            style="padding:0 4px;height:auto;font-size:12px"
                            :loading="Boolean(vioBusyDirs[record.dir])"
                            :disabled="!mayOperate"
                            @click="runVio([record.dir], true)"
                          >
                            重算
                          </a-button>
                        </div>
                      </template>
                      <template v-else-if="record.messages?.length">
                        <span class="cell-ellipsis" style="color:var(--crit)" :title="record.messages.join('；')">
                          {{ record.messages.join('；') }}
                        </span>
                      </template>
                      <span v-else class="muted">—</span>
                    </template>
                  </template>
                  <template #emptyText>
                    <EmptyState icon="drive" :title="isTeleopLocal ? '暂无遥操作本地录制' : '服务器目录暂无录制'" />
                  </template>
                </a-table>
              </template>
            </div>
          </div>
        </a-form>

        <div class="imp-footer">
          <span v-if="canCreate && mode === 'umi_server'" class="muted" style="font-size:12px">
            已就绪 · 勾选 {{ selectedDirs.length }} 条{{ isTeleopLocal ? '遥操作' : '' }}录制{{ isTeleopLocal ? '（导入时自动执行采集质检）' : '（校验含六路视频转码，无需浏览器上传）' }}
          </span>
          <span v-else-if="canCreate" class="muted" style="font-size:12px">
            已就绪 · 上传完成后请前往「服务器目录导入」继续后续导入
          </span>
          <span v-else />
          <div class="row" style="gap:8px">
            <a-button @click="emit('close')">取消</a-button>
            <a-button type="primary" :loading="submitting" :disabled="!canCreate" @click="submitCreate">
              {{ mode === 'umi_server' ? '提交校验' : '开始上传' }}
            </a-button>
          </div>
        </div>
      </template>

      <!-- 阶段二：任务进度 / 校验结果 / 确认入库 / 已完成 -->
      <template v-else>
        <!-- 顶部基础信息 -->
        <div class="imp-job-meta">
          <div><span class="muted">文件数</span><b class="mono">{{ job.file_count }}</b></div>
          <div><span class="muted">总大小</span><b class="mono">{{ fmtBytes(job.size_bytes) }}</b></div>
          <div><span class="muted">来源</span><b>{{ job.kind === 'teleop' ? '遥操作目录' : (job.origin === 'server' ? '服务器目录' : '浏览器上传') }}</b></div>
          <div><span class="muted">已入库条目</span><b class="mono">{{ job.episode_count }}</b></div>
        </div>

        <a-alert
          v-if="skippedFiles.length"
          type="info"
          show-icon
          style="margin-bottom:12px"
          :message="`已自动忽略 ${skippedFiles.length} 个系统/隐藏文件（如 .DS_Store / Thumbs.db）`"
        />

        <!-- uploading：直传进度 / 上传完成提示 -->
        <div v-if="job.status === 'uploading'" class="imp-stage-card">
          <a-alert
            v-if="uploadDone"
            type="success"
            show-icon
            style="margin-bottom:12px"
            message="本地目录上传完成"
            description="文件已上传至服务器，请前往「服务器目录导入」刷新目录并进行后续的位姿解算与导入。"
          />
          <div class="row" style="justify-content:space-between;margin-bottom:8px">
            <b>{{ uploadDone ? '上传已完成' : '文件直传进度' }}</b>
            <span class="mono muted">{{ fmtBytes(uploadedBytes) }} / {{ fmtBytes(totalUploadBytes) }}</span>
          </div>
          <a-progress :percent="uploadDone ? 100 : uploadPercent" :status="uploadDone ? 'success' : 'active'" />
          <div v-if="pickedFiles.length" class="imp-file-list" style="margin-top:10px">
            <div v-for="f in pickedFiles" :key="f.name" class="imp-file-row">
              <span class="mono cell-ellipsis" :title="f.name">{{ f.name }}</span>
              <span class="mono muted">{{ fmtBytes(f.loaded) }} / {{ fmtBytes(f.size) }}</span>
              <StatusBadge
                :kind="f.status === 'done' ? 'good' : f.status === 'error' ? 'crit' : f.status === 'uploading' ? 'accent' : 'muted'"
                :text="f.status === 'done' ? '已上传' : f.status === 'error' ? (f.error || '失败') : f.status === 'uploading' ? '上传中' : '等待中'"
              />
            </div>
          </div>
          <a-alert
            v-else
            type="warning"
            show-icon
            style="margin-top:10px"
            message="页面刷新后浏览器无法保留原文件对象，如需继续请重新发起上传，或点击下方放弃此记录。"
          />
          <div class="imp-footer" style="margin-top:14px">
            <template v-if="uploadDone">
              <a-button @click="emit('close')">关闭</a-button>
              <a-button type="primary" @click="goToServerImport">前往服务器目录导入</a-button>
            </template>
            <template v-else>
              <a-button danger :loading="abandoning" :disabled="uploading || !mayOperate" @click="doAbandon">放弃导入</a-button>
              <div class="row" style="gap:8px">
                <a-button
                  v-if="pickedFiles.length && pickedFiles.some((f) => f.status !== 'done')"
                  type="primary"
                  :loading="uploading || submitting"
                  :disabled="!mayOperate"
                  @click="retryFailedUploads"
                >
                  重试失败文件
                </a-button>
              </div>
            </template>
          </div>
        </div>

        <!-- validating：后台轮询校验中 -->
        <div v-else-if="job.status === 'validating'" class="imp-stage-card">
          <div class="row" style="justify-content:space-between;margin-bottom:8px">
            <b>正在后台校验与转码（每 2 秒自动更新）</b>
            <span class="mono" style="color:var(--accent-text)">{{ job.progress }}%</span>
          </div>
          <a-progress :percent="job.progress" status="active" />
          <div class="muted" style="font-size:12.5px;margin-top:6px">
            当前阶段：{{ job.progress_text || '排队处理中…' }}
          </div>
          <div class="imp-footer" style="margin-top:14px">
            <a-button danger :loading="abandoning" :disabled="!mayOperate" @click="doAbandon">放弃导入</a-button>
            <a-button @click="emit('close')">后台运行，稍后在“导入记录”查看</a-button>
          </div>
        </div>

        <!-- validated / confirmed / failed / canceled -->
        <template v-else>
          <a-alert
            v-if="job.status === 'failed'"
            type="error"
            show-icon
            style="margin-bottom:12px"
            :message="job.error_msg || '校验失败或没有可入库的数据条目'"
          />
          <a-alert
            v-else-if="job.status === 'confirmed'"
            type="success"
            show-icon
            style="margin-bottom:12px"
            :message="`已确认入库，共写入 ${job.episode_count} 条数据条目，可在下方直接点击“查看回放”或在“采集历史”中查看。`"
          />
          <a-alert
            v-else-if="job.status === 'canceled'"
            type="warning"
            show-icon
            style="margin-bottom:12px"
            message="该导入任务已放弃。"
          />

          <!-- Summary 汇总 -->
          <div v-if="job.summary" class="imp-summary">
            <span>总计 <b>{{ job.summary.total }}</b> 条</span>
            <span style="color:var(--good)">通过 <b>{{ job.summary.ok }}</b></span>
            <span style="color:var(--warn)">警告 <b>{{ job.summary.warn }}</b></span>
            <span style="color:var(--crit)">不通过 <b>{{ job.summary.fail }}</b></span>
          </div>

          <!-- 四项固定校验结论 -->
          <div v-if="job.checks?.length" class="imp-checks">
            <div v-for="c in job.checks" :key="c.key" class="imp-check-row">
              <StatusBadge
                :kind="c.status === 'ok' ? 'good' : c.status === 'warn' ? 'warn' : 'crit'"
                :text="c.status === 'ok' ? '通过' : c.status === 'warn' ? '警告' : '不通过'"
              />
              <b>{{ c.label }}</b>
              <span class="muted">{{ c.detail }}</span>
            </div>
          </div>

          <a-alert
            v-if="job.ignored?.length"
            type="info"
            show-icon
            style="margin-bottom:12px"
            :message="`有 ${job.ignored.length} 个未归属任何条目的文件将被忽略（${job.ignored.slice(0, 5).join('、')}${job.ignored.length > 5 ? '…' : ''}）`"
          />

          <!-- 逐条校验明细表 -->
          <a-table
            v-if="job.items?.length"
            size="small"
            row-key="index"
            :columns="itemCols"
            :data-source="job.items"
            :pagination="{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: false, showTotal: (n: number) => `共 ${n} 条` }"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'thumb'">
                <img v-if="record.thumb_url" :src="record.thumb_url" alt="" class="imp-thumb" />
                <span v-else class="muted">—</span>
              </template>
              <template v-else-if="column.key === 'name'">
                <span class="mono cell-ellipsis" :title="record.name">{{ record.name }}</span>
              </template>
              <template v-else-if="column.key === 'verdict'">
                <StatusBadge
                  :kind="record.verdict === 'ok' ? 'good' : record.verdict === 'warn' ? 'warn' : 'crit'"
                  :text="record.verdict === 'ok' ? '通过' : record.verdict === 'warn' ? '警告' : '不通过'"
                />
              </template>
              <template v-else-if="column.key === 'spec'">
                <span class="mono muted cell-ellipsis">
                  {{ fmtDurMs(record.duration_ms) }}
                  <template v-if="record.video"> · {{ record.video.width }}×{{ record.video.height }} {{ record.video.fps }}fps</template>
                  <template v-if="record.camera_count"> · {{ record.camera_count }}路</template>
                </span>
              </template>
              <template v-else-if="column.key === 'messages'">
                <span
                  v-if="record.messages?.length"
                  class="cell-ellipsis"
                  :style="{ color: record.verdict === 'fail' ? 'var(--crit)' : 'var(--warn)' }"
                  :title="record.messages.join('；')"
                >
                  {{ record.messages.join('；') }}
                </span>
                <span v-else-if="record.duplicate_of" style="color:var(--crit)">与条目 #{{ record.duplicate_of }} 重复</span>
                <span v-else class="muted">{{ record.has_trajectory ? '含轨迹位姿' : '—' }}</span>
              </template>
              <template v-else-if="column.key === 'act'">
                <a v-if="record.episode_id" @click="jumpEpisode(record.episode_id)">查看回放</a>
                <span v-else class="muted">—</span>
              </template>
            </template>
          </a-table>

          <!-- 底部操作栏 -->
          <div class="imp-footer" style="margin-top:14px">
            <div>
              <a-checkbox v-if="job.status === 'validated' && (job.summary?.warn || 0) > 0" v-model:checked="keepWarn">
                同时入库带警告（warn）的数据
              </a-checkbox>
            </div>
            <div class="row" style="gap:8px">
              <a-button
                v-if="job.status === 'validated' || job.status === 'failed'"
                danger
                :loading="abandoning"
                :disabled="!mayOperate"
                @click="doAbandon"
              >
                放弃导入
              </a-button>
              <a-button
                v-if="job.status === 'failed'"
                type="primary"
                :loading="submitting"
                :disabled="!mayOperate"
                @click="triggerValidate(job.id)"
              >
                重新校验
              </a-button>
              <a-button
                v-if="job.status === 'validated'"
                type="primary"
                :loading="confirming"
                :disabled="!mayOperate"
                @click="doConfirm"
              >
                确认入库
              </a-button>
              <a-button v-if="job.status === 'confirmed' || job.status === 'canceled'" type="primary" @click="emit('close')">
                完成
              </a-button>
            </div>
          </div>
        </template>
      </template>
    </a-spin>
  </a-drawer>
</template>

<style scoped>
.imp-step {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  padding: 12px 14px;
  margin-bottom: 12px;
  transition: border-color 0.2s, box-shadow 0.2s, opacity 0.2s;
}
.imp-step.active {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--line));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent);
  background: var(--surface);
}
.imp-step.done {
  border-color: color-mix(in srgb, var(--good-solid) 38%, var(--line));
}
.imp-step.locked .imp-step-body {
  opacity: 0.42;
  pointer-events: none;
  user-select: none;
}
.imp-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  font-size: 13px;
}
.imp-step-num {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: 700 11.5px var(--font-mono);
  background: var(--surface-3);
  color: var(--muted);
  flex: none;
}
.imp-step.active .imp-step-num {
  background: var(--accent-solid);
  color: #fff;
}
.imp-step.done .imp-step-num {
  background: var(--good-solid);
  color: #fff;
}
.imp-step-tag {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 500;
}
.imp-step-tag.active {
  background: var(--accent-soft);
  color: var(--accent-text);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
}
.imp-step-tag.done {
  background: var(--good-soft);
  color: var(--good);
  border: 1px solid color-mix(in srgb, var(--good-solid) 30%, transparent);
}
.imp-step-tag.locked {
  background: var(--surface-3);
  color: var(--muted);
}
.imp-row {
  display: grid;
  grid-template-columns: minmax(200px, 1fr) minmax(260px, 1.5fr);
  gap: 16px;
  align-items: end;
  width: 100%;
}
.imp-row :deep(.ant-form-item) {
  min-width: 0;
  width: 100%;
}
.imp-row :deep(.ant-select),
.imp-row :deep(.ant-input-affix-wrapper),
.imp-row :deep(.ant-input) {
  width: 100%;
}
.imp-row :deep(.ant-form-item-label) {
  padding-bottom: 6px;
}
.imp-row :deep(.ant-form-item-label > label) {
  width: 100%;
}
.imp-ds-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
.imp-ds-switch :deep(.ant-radio-button-wrapper) {
  height: 22px;
  line-height: 20px;
  font-size: 11.5px;
  padding: 0 8px;
}
.imp-need :deep(.ant-input-affix-wrapper),
.imp-need :deep(.ant-select-selector),
.imp-need :deep(.ant-form-item-control-input-content > .ant-input) {
  border-color: var(--accent) !important;
  box-shadow: 0 0 0 2px var(--accent-soft) !important;
}
.imp-need :deep(.ant-input-affix-wrapper .ant-input) {
  border: none !important;
  box-shadow: none !important;
  background: transparent !important;
}
.imp-drop {
  border: 1px dashed color-mix(in srgb, var(--accent) 45%, var(--line-strong));
  border-radius: 8px;
  background: var(--surface-2);
  min-height: 96px;
  padding: 20px 16px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s, background 0.15s;
}
.imp-drop-plus {
  width: 28px;
  height: 28px;
  color: var(--muted);
  transition: color 0.15s, transform 0.15s;
}
.imp-drop:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.imp-drop:hover .imp-drop-plus {
  color: var(--accent);
  transform: scale(1.06);
}
.imp-file-list {
  margin-top: 8px;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-2);
}
.imp-file-row {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 12px;
  align-items: center;
  padding: 6px 10px;
  font-size: 12.5px;
  border-bottom: 1px solid var(--row-line);
}
.imp-file-row:last-child {
  border-bottom: none;
}
.imp-rec-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.imp-job-meta {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}
.imp-job-meta > div {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
}
.imp-job-meta b {
  font-size: 14px;
  color: var(--text);
}
.imp-stage-card {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 14px;
}
.imp-summary {
  display: flex;
  gap: 18px;
  align-items: center;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  margin-bottom: 12px;
  font-size: 13px;
}
.imp-checks {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  margin-bottom: 12px;
  font-size: 13px;
}
.imp-check-row {
  display: flex;
  gap: 10px;
  align-items: center;
}
.imp-thumb {
  width: 56px;
  height: 36px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--line);
  display: block;
  margin: 0 auto;
}
.imp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
}
.imp-vio-running {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--cyan);
  font-size: 12px;
  font-weight: 500;
}
.imp-vio-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.imp-vio-fail {
  color: var(--crit);
  font-size: 12px;
  cursor: help;
}
.imp-vio-btn {
  padding: 0 2px !important;
  height: auto !important;
  font-size: 12.5px;
}
.imp-rec-table :deep(tr.imp-row-solving) {
  background:
    linear-gradient(90deg, rgba(46, 211, 230, 0.22) 0%, rgba(46, 211, 230, 0.12) var(--vio-pct, 0%), transparent var(--vio-pct, 0%)),
    linear-gradient(90deg, #2ed3e6 0%, #67e8f9 var(--vio-pct, 0%), transparent var(--vio-pct, 0%)) left bottom / 100% 2px no-repeat !important;
  transition: background 0.4s ease;
}
.imp-rec-table :deep(tr.imp-row-solving > td),
.imp-rec-table :deep(tr.imp-row-solving:hover > td) {
  background: transparent !important;
}
.imp-vio-pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cyan);
  flex: none;
  box-shadow: 0 0 0 0 rgba(46, 211, 230, 0.65);
  animation: imp-vio-pulse-kf 1.6s infinite;
}
@keyframes imp-vio-pulse-kf {
  0% { box-shadow: 0 0 0 0 rgba(46, 211, 230, 0.65); }
  70% { box-shadow: 0 0 0 7px rgba(46, 211, 230, 0); }
  100% { box-shadow: 0 0 0 0 rgba(46, 211, 230, 0); }
}
</style>
