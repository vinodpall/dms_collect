<script setup lang="ts">
import { ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { episodesApi, type EpisodeTimelineEvent, type EpisodeTimelineOut } from '@/api'
import type { BadgeKind } from '@/constants'

const props = defineProps<{
  episodeId: number | null | undefined
  /** 紧凑模式（用于内嵌展示） */
  compact?: boolean
}>()

const loading = ref(false)
const errorMsg = ref('')
const data = ref<EpisodeTimelineOut | null>(null)

function fmtTime(iso?: string | null): string {
  if (!iso) return ''
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 19)
}

function fmtDur(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return ''
  if (sec < 60) return `${sec} 秒`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s ? `${m} 分 ${s} 秒` : `${m} 分`
}

function stateBadgeKind(state: string): BadgeKind {
  if (state === 'ok') return 'good'
  if (state === 'running') return 'info'
  if (state === 'failed') return 'crit'
  if (state === 'rejected') return 'warn'
  return ''
}

function dotClass(ev: EpisodeTimelineEvent): string {
  if (ev.state === 'failed') return 'crit'
  if (ev.state === 'rejected') return 'warn'
  if (ev.state === 'running') return 'info'
  if (ev.state === 'canceled') return 'muted'
  return 'good'
}

function phaseClass(phase: string): string {
  if (phase === 'review') return 'info'
  if (phase === 'annotate') return 'warn'
  if (phase === 'export') return 'good'
  return ''
}

let reqSeq = 0

async function load(id?: number | null) {
  const seq = ++reqSeq
  if (!id) {
    data.value = null
    errorMsg.value = ''
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await episodesApi.getTimeline(id)
    if (seq !== reqSeq) return
    data.value = res
  } catch (err: any) {
    if (seq !== reqSeq) return
    data.value = null
    errorMsg.value = err?.message || '获取流转过程失败'
  } finally {
    if (seq === reqSeq) loading.value = false
  }
}

watch(
  () => props.episodeId,
  (id) => {
    load(id)
  },
  { immediate: true },
)

defineExpose({ refresh: () => load(props.episodeId) })
</script>

<template>
  <div class="ep-tl" :class="{ compact }">
    <a-spin :spinning="loading">
      <EmptyState v-if="errorMsg" icon="alert" title="流转过程加载失败" :desc="errorMsg">
        <a-button size="small" style="margin-top:8px" @click="load(episodeId)">重试</a-button>
      </EmptyState>

      <template v-else-if="data">
        <!-- 顶部当前状态摘要 -->
        <div class="ep-tl-summary">
          <div class="ep-tl-cur">
            <span class="tag" :class="phaseClass(data.current.phase)">{{ data.current.phase_label }}</span>
            <b class="ep-tl-cur-label">{{ data.current.label }}</b>
            <span v-if="data.rounds > 0" class="tag mono" style="font-size:11px">共 {{ data.rounds }} 轮</span>
          </div>
          <div class="ep-tl-meta muted">
            <span v-if="data.item_code" class="mono">任务 {{ data.item_code }}</span>
            <span v-if="data.current.actor_name">当前处理人：{{ data.current.actor_name }}</span>
            <span v-if="data.current.since" class="mono">{{ fmtTime(data.current.since) }} 起</span>
            <a-button size="small" type="text" style="margin-left:auto" :loading="loading" @click="load(episodeId)">
              <AppIcon name="refresh" size="sm" />刷新
            </a-button>
          </div>
          <div v-if="data.current.error_msg" class="ep-tl-err">
            <AppIcon name="alert" size="sm" />
            <span>{{ data.current.error_msg }}</span>
          </div>
        </div>

        <!-- 生命周期时间线（从早到晚） -->
        <div v-if="data.events.length" class="ep-tl-list">
          <div v-for="ev in data.events" :key="ev.key" class="ep-tl-item">
            <div class="ep-tl-rail">
              <span class="ep-tl-dot" :class="dotClass(ev)" />
              <span class="ep-tl-line" />
            </div>

            <div class="ep-tl-body">
              <div class="ep-tl-head">
                <div class="ep-tl-title-row">
                  <span class="tag" :class="phaseClass(ev.phase)" style="font-size:11px">{{ ev.phase_label }}</span>
                  <b class="ep-tl-label">{{ ev.label }}</b>
                  <span v-if="ev.round != null" class="tag mono" style="font-size:11px">第 {{ ev.round }} 轮</span>
                  <StatusBadge
                    v-if="ev.state !== 'ok'"
                    :kind="stateBadgeKind(ev.state)"
                    :text="ev.state_label"
                  />
                </div>
                <div class="ep-tl-time mono muted">
                  <span v-if="ev.actor_name" class="ep-tl-actor">{{ ev.actor_name }}</span>
                  <span v-if="ev.at">{{ fmtTime(ev.at) }}</span>
                  <span v-if="ev.duration_seconds != null">· 用时 {{ fmtDur(ev.duration_seconds) }}</span>
                  <span v-else-if="ev.review_seconds != null">· 审核 {{ fmtDur(ev.review_seconds) }}</span>
                </div>
              </div>

              <div v-if="ev.detail" class="ep-tl-detail">{{ ev.detail }}</div>

              <!-- 审核/提交附加信息 -->
              <div
                v-if="
                  ev.reason_labels?.length ||
                  ev.total_score != null ||
                  (ev.issue_count != null && ev.issue_count > 0) ||
                  ev.task_success != null ||
                  ev.proc_log_code
                "
                class="ep-tl-chips"
              >
                <span v-for="r in ev.reason_labels || []" :key="r" class="tag warn" style="font-size:11px">{{ r }}</span>
                <span v-if="ev.total_score != null" class="tag mono" style="font-size:11px">评分 {{ ev.total_score }}</span>
                <span v-if="ev.issue_count != null && ev.issue_count > 0" class="tag warn" style="font-size:11px">标记 {{ ev.issue_count }} 个问题</span>
                <span
                  v-if="ev.task_success !== null && ev.task_success !== undefined"
                  class="tag"
                  :class="ev.task_success ? 'good' : 'crit'"
                  style="font-size:11px"
                >
                  任务{{ ev.task_success ? '成功' : '失败' }}<template v-if="!ev.task_success && ev.task_failure_reason">：{{ ev.task_failure_reason }}</template>
                </span>
                <span v-if="ev.proc_log_code" class="tag mono" style="font-size:11px">日志 {{ ev.proc_log_code }}</span>
              </div>

              <div v-if="ev.modifications?.length" class="ep-tl-mods">
                <span class="muted">修改项：</span>
                <span>{{ ev.modifications.join('；') }}</span>
              </div>

              <div v-if="ev.comment" class="ep-tl-comment">
                <span class="muted">备注：</span>{{ ev.comment }}
              </div>
            </div>
          </div>
        </div>
        <EmptyState v-else icon="clock" title="暂无流转记录" />
      </template>

      <EmptyState v-else-if="!loading" icon="clock" title="暂无流转记录" />
    </a-spin>
  </div>
</template>

<style scoped>
.ep-tl {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ep-tl-summary {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}
.ep-tl-cur {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ep-tl-cur-label {
  font-size: 14px;
  color: var(--text);
}
.ep-tl-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  flex-wrap: wrap;
}
.ep-tl-err {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--crit);
  padding-top: 2px;
}
.ep-tl-list {
  display: flex;
  flex-direction: column;
}
.ep-tl-item {
  display: flex;
  gap: 12px;
  min-width: 0;
}
.ep-tl-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 14px;
  flex: none;
  padding-top: 5px;
}
.ep-tl-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
  background: var(--good-solid);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--good-solid) 20%, transparent);
}
.ep-tl-dot.info {
  background: var(--accent-solid);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-solid) 22%, transparent);
}
.ep-tl-dot.warn {
  background: var(--warn);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 22%, transparent);
}
.ep-tl-dot.crit {
  background: var(--crit);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--crit) 22%, transparent);
}
.ep-tl-dot.muted {
  background: var(--muted);
  box-shadow: none;
}
.ep-tl-line {
  width: 1px;
  flex: 1;
  background: var(--line);
  margin: 4px 0;
}
.ep-tl-item:last-child .ep-tl-line {
  display: none;
}
.ep-tl-body {
  flex: 1;
  min-width: 0;
  padding-bottom: 14px;
}
.ep-tl-item:last-child .ep-tl-body {
  padding-bottom: 2px;
}
.ep-tl-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ep-tl-title-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ep-tl-label {
  font-size: 13px;
  color: var(--text);
}
.ep-tl-time {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  flex-wrap: wrap;
}
.ep-tl-actor {
  font-family: var(--font-sans, inherit);
  color: var(--text);
}
.ep-tl-detail {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--text);
  line-height: 1.5;
}
.ep-tl-chips {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ep-tl-mods,
.ep-tl-comment {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 5px 8px;
}
</style>
