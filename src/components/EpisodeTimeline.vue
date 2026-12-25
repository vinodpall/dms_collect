<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import EmptyState from '@/components/EmptyState.vue'
import { episodesApi, type EpisodeTimelineEvent, type EpisodeTimelineOut } from '@/api'

const props = defineProps<{
  episodeId: number | null | undefined
  /** 紧凑模式（用于内嵌展示） */
  compact?: boolean
}>()

const loading = ref(false)
const errorMsg = ref('')
const data = ref<EpisodeTimelineOut | null>(null)

const KEY_ACTIONS = new Set([
  'approve',
  'approve_modified',
  'reject',
  'redo',
  'exempt',
  'submit',
  'releasable',
  'export',
  'export_hdf5',
  'export_mcap',
  'import_teleop',
  'export_teleop',
])

function fmtFullTime(iso?: string | null): string {
  if (!iso) return ''
  return iso.replace('T', ' ').replace(/\+08:00$/, '').slice(0, 19)
}

function fmtShortTime(iso?: string | null): string {
  const full = fmtFullTime(iso)
  return full ? full.slice(5, 16) : ''
}

function fmtDur(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec) || sec <= 0) return ''
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s ? `${m}m${s}s` : `${m}m`
}

function dotClass(ev: EpisodeTimelineEvent): string {
  if (ev.state === 'failed') return 'crit'
  if (ev.state === 'rejected') return 'warn'
  if (ev.state === 'running') return 'info'
  if (ev.state === 'canceled') return 'muted'
  if (ev.action === 'approve' || ev.action === 'approve_modified' || ev.action === 'exempt' || ev.action === 'releasable') {
    return 'good'
  }
  return 'plain'
}

function isKeyEvent(ev: EpisodeTimelineEvent): boolean {
  return ev.state === 'failed' || ev.state === 'rejected' || ev.state === 'running' || KEY_ACTIONS.has(ev.action)
}

interface TimelineRow {
  ev: EpisodeTimelineEvent
  roundDivider: number | null
  metaParts: string[]
  extraReasons: string[]
}

const rows = computed<TimelineRow[]>(() => {
  const list = data.value?.events ?? []
  let lastRound: number | null = null
  return list.map((ev) => {
    let roundDivider: number | null = null
    if (ev.round != null && ev.round !== lastRound) {
      roundDivider = ev.round
      lastRound = ev.round
    }
    const metaParts: string[] = []
    if (ev.task_success !== null && ev.task_success !== undefined) {
      metaParts.push(
        ev.task_success
          ? '任务成功'
          : `任务失败${ev.task_failure_reason ? `（${ev.task_failure_reason}）` : ''}`,
      )
    }
    if (ev.total_score != null) metaParts.push(`评分 ${ev.total_score}`)
    if (ev.issue_count != null && ev.issue_count > 0) metaParts.push(`${ev.issue_count} 个问题`)
    const dur = fmtDur(ev.duration_seconds ?? ev.review_seconds)
    if (dur) metaParts.push(`用时 ${dur}`)

    const detailStr = ev.detail || ''
    const extraReasons = (ev.reason_labels || []).filter((r) => r && !detailStr.includes(r))

    return { ev, roundDivider, metaParts, extraReasons }
  })
})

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
        <!-- 顶部精简状态栏 -->
        <div class="ep-tl-summary">
          <div class="ep-tl-summary-row">
            <div class="ep-tl-cur">
              <span class="ep-tl-status-dot" :class="data.current.error_msg ? 'crit' : 'good'" />
              <b class="ep-tl-cur-label">{{ data.current.label }}</b>
              <span class="muted ep-tl-phase">{{ data.current.phase_label }}</span>
            </div>
            <div class="ep-tl-meta muted">
              <span v-if="data.rounds > 0">共 {{ data.rounds }} 轮</span>
              <span v-if="data.current.actor_name">{{ data.current.actor_name }}</span>
              <span v-if="data.current.since" class="mono" :title="fmtFullTime(data.current.since)">{{ fmtShortTime(data.current.since) }}</span>
            </div>
          </div>
          <div v-if="data.current.error_msg" class="ep-tl-err">
            <AppIcon name="alert" size="sm" />
            <span>{{ data.current.error_msg }}</span>
          </div>
        </div>

        <!-- 简洁时间线 -->
        <div v-if="rows.length" class="ep-tl-list">
          <template v-for="{ ev, roundDivider, metaParts, extraReasons } in rows" :key="ev.key">
            <div v-if="roundDivider !== null && data.rounds > 1" class="ep-tl-round-sep">
              <span>第 {{ roundDivider }} 轮</span>
            </div>

            <div class="ep-tl-item" :class="{ key: isKeyEvent(ev) }">
              <div class="ep-tl-rail">
                <span class="ep-tl-dot" :class="dotClass(ev)" />
                <span class="ep-tl-line" />
              </div>

              <div class="ep-tl-body">
                <div class="ep-tl-head">
                  <div class="ep-tl-title-row">
                    <span class="ep-tl-label">{{ ev.label }}</span>
                    <span v-if="ev.state === 'failed'" class="ep-tl-state crit">{{ ev.state_label }}</span>
                    <span v-else-if="ev.state === 'running'" class="ep-tl-state info">{{ ev.state_label }}</span>
                    <span v-else-if="ev.state === 'canceled'" class="ep-tl-state muted">{{ ev.state_label }}</span>
                  </div>
                  <div class="ep-tl-right muted">
                    <span v-if="ev.actor_name" class="ep-tl-actor">{{ ev.actor_name }}</span>
                    <span v-if="ev.at" class="mono" :title="fmtFullTime(ev.at)">{{ fmtShortTime(ev.at) }}</span>
                  </div>
                </div>

                <div v-if="ev.detail" class="ep-tl-detail">{{ ev.detail }}</div>

                <div v-if="extraReasons.length" class="ep-tl-reasons">
                  <span v-for="r in extraReasons" :key="r" class="ep-tl-reason">{{ r }}</span>
                </div>

                <div v-if="metaParts.length" class="ep-tl-submeta">
                  {{ metaParts.join(' · ') }}
                </div>

                <div v-if="ev.modifications?.length" class="ep-tl-note">
                  修改：{{ ev.modifications.join('；') }}
                </div>

                <div v-if="ev.comment" class="ep-tl-note">
                  {{ ev.comment }}
                </div>
              </div>
            </div>
          </template>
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
}
.ep-tl-summary {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ep-tl-summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ep-tl-cur {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ep-tl-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--good-solid);
}
.ep-tl-status-dot.crit {
  background: var(--crit);
}
.ep-tl-cur-label {
  font-size: 13.5px;
  color: var(--text);
}
.ep-tl-phase {
  font-size: 12px;
}
.ep-tl-meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  flex-wrap: wrap;
}
.ep-tl-err {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--crit);
}
.ep-tl-list {
  display: flex;
  flex-direction: column;
  padding: 2px 2px 0;
}
.ep-tl-round-sep {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0 10px;
  font-size: 11px;
  color: var(--muted);
}
.ep-tl-round-sep::before,
.ep-tl-round-sep::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--line);
}
.ep-tl-round-sep::before {
  flex: 0 0 18px;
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
  width: 12px;
  flex: none;
  padding-top: 6px;
}
.ep-tl-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--line-strong);
}
.ep-tl-dot.good {
  background: var(--good-solid);
}
.ep-tl-dot.info {
  background: var(--accent-solid);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-solid) 20%, transparent);
}
.ep-tl-dot.warn {
  background: var(--warn);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 20%, transparent);
}
.ep-tl-dot.crit {
  background: var(--crit);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--crit) 20%, transparent);
}
.ep-tl-dot.muted {
  background: var(--muted);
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
  padding-bottom: 12px;
}
.ep-tl-item:last-child .ep-tl-body {
  padding-bottom: 2px;
}
.ep-tl-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.ep-tl-title-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ep-tl-label {
  font-size: 13px;
  color: var(--muted);
  font-weight: 400;
}
.ep-tl-item.key .ep-tl-label {
  color: var(--text);
  font-weight: 600;
}
.ep-tl-state {
  font-size: 11px;
  font-weight: 500;
}
.ep-tl-state.crit { color: var(--crit); }
.ep-tl-state.info { color: var(--accent-text); }
.ep-tl-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  white-space: nowrap;
  flex: none;
}
.ep-tl-actor {
  color: var(--muted);
}
.ep-tl-detail {
  margin-top: 3px;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}
.ep-tl-reasons {
  margin-top: 4px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ep-tl-reason {
  font-size: 11px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
  padding: 1px 6px;
  border-radius: 4px;
}
.ep-tl-submeta {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--muted);
}
.ep-tl-note {
  margin-top: 4px;
  padding-left: 8px;
  border-left: 2px solid var(--line-strong);
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}
</style>
