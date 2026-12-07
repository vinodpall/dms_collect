<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PageHead from '@/components/PageHead.vue'
import AppIcon from '@/components/AppIcon.vue'
import StageSummary from '@/components/pipeline/StageSummary.vue'
import BatchBoard from '@/components/pipeline/BatchBoard.vue'
import BatchTable from '@/components/pipeline/BatchTable.vue'
import BatchModal from '@/components/pipeline/BatchModal.vue'
import { usePipeline } from '@/stores/pipeline'
import { useSession } from '@/stores/session'
import { toast } from '@/composables/toast'

const pl = usePipeline()
const session = useSession()
const mayEdit = computed(() => session.can('pipeline'))
const stage = ref<number | null>(null)
const q = ref('')
const openId = ref<number | null>(null)
const retryingId = ref<number | null>(null)
const modalRef = ref<InstanceType<typeof BatchModal> | null>(null)

const rows = computed(() => {
  const k = q.value.trim().toLowerCase()
  return pl.batches.filter((b) => !k || (b.id + ' ' + b.task + ' ' + b.sceneName + ' ' + b.datasetName).toLowerCase().includes(k))
})
const tblRows = computed(() => rows.value.filter((b) => stage.value === null || b.stage === stage.value))

async function retry(id: number) {
  const target = pl.batches.find((b) => b.numericId === id)
  retryingId.value = id
  try {
    await pl.retryBatch(id)
    toast(`已重新提交 ${target?.id || '#' + id}`)
    if (openId.value === id) {
      modalRef.value?.reload()
    }
  } catch (err: any) {
    toast(err?.message || '重试批次失败', { type: 'warn' })
  } finally {
    retryingId.value = null
  }
}

let timer: ReturnType<typeof setInterval> | undefined

function onVisibilityChange() {
  if (document.visibilityState === 'visible' && openId.value === null) {
    pl.refreshAll(undefined, true)
  }
}

onMounted(() => {
  pl.refreshAll()
  timer = setInterval(() => {
    if (document.visibilityState === 'visible' && openId.value === null) {
      pl.refreshAll(undefined, true)
    }
  }, 8000)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>
<template>
  <PageHead title="数据处理流水线" desc="原始数据 → 数据标准化 → 手动标注 → 标注校验 → 格式转换 → 入库发布；当前采用自动化 + 手动处理" />
  <StageSummary v-model:stage="stage" />
  <BatchBoard :rows="rows" @open="openId = $event" />
  <div class="card">
    <div class="card-head">
      <div><a-tooltip title="点击一行查看批次详情与处理日志" placement="right"><h2 style="display:inline-block;cursor:help">批次列表</h2></a-tooltip></div>
      <div class="input-wrap" style="width: 240px">
        <AppIcon name="search" />
        <input v-model="q" class="input" type="search" placeholder="搜索批次、任务、场景" aria-label="搜索批次" />
      </div>
    </div>
    <BatchTable :rows="tblRows" :may-edit="mayEdit" :loading="pl.loadingBatches" :retrying-id="retryingId" @open="openId = $event" @retry="retry" />
  </div>
  <BatchModal ref="modalRef" :id="openId" :may-edit="mayEdit" :retrying="openId !== null && retryingId === openId" @close="openId = null" @retry="retry" />
</template>
