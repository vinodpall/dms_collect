<script setup lang="ts">
import { computed, useId } from 'vue'

const props = defineProps<{ values: (number | null)[]; label: string; unit: string }>()
const id = useId()

const validValues = computed(() => props.values.filter((v): v is number => v !== null && Number.isFinite(v)))
const hasData = computed(() => validValues.value.length > 0)
const peak = computed(() => (validValues.value.length ? Math.max(...validValues.value) : 0))

const segments = computed(() => {
  const arr = props.values
  if (!arr.length) return []
  const max = Math.max(peak.value, 1)
  const denom = Math.max(arr.length - 1, 1)
  const out: { line: string; area: string }[] = []
  let pts: { x: number; y: number }[] = []

  const flush = () => {
    if (!pts.length) return
    if (pts.length === 1) {
      const p = pts[0]
      const x0 = Math.max(0, p.x - 2)
      const x1 = Math.min(200, p.x + 2)
      out.push({
        line: `M${x0} ${p.y} L${x1} ${p.y}`,
        area: `M${x0} ${p.y} L${x1} ${p.y} L${x1} 50 L${x0} 50 Z`,
      })
    } else {
      const line = pts.map((p, idx) => `${idx ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
      const first = pts[0]
      const last = pts[pts.length - 1]
      out.push({
        line,
        area: `${line} L${last.x.toFixed(1)} 50 L${first.x.toFixed(1)} 50 Z`,
      })
    }
    pts = []
  }

  for (let i = 0; i < arr.length; i++) {
    const v = arr[i]
    if (v === null || !Number.isFinite(v)) {
      flush()
      continue
    }
    const x = (i * 200) / denom
    const y = 48 - (Math.max(0, v) / max) * 42
    pts.push({ x, y })
  }
  flush()
  return out
})
</script>

<template>
  <svg viewBox="0 0 200 50" preserveAspectRatio="none" role="img" :aria-labelledby="id + '-title'">
    <title :id="id + '-title'">{{ hasData ? `${label}，近 30 分钟峰值 ${peak} ${unit}` : `${label}，暂无采样数据` }}</title>
    <defs>
      <linearGradient :id="id" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="currentColor" stop-opacity=".28" />
        <stop offset="1" stop-color="currentColor" stop-opacity=".01" />
      </linearGradient>
    </defs>
    <path d="M0 12H200M0 30H200M0 48H200" stroke="var(--chart-grid)" stroke-dasharray="3 4" />
    <template v-for="(seg, idx) in segments" :key="idx">
      <path :d="seg.area" :fill="'url(#' + id + ')'" />
      <path :d="seg.line" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
    </template>
  </svg>
</template>
