<script setup lang="ts">
import { computed, useId } from 'vue'

const props = defineProps<{ values: number[]; label: string; unit: string }>()
const id = useId()
const peak = computed(() => Math.max(...props.values))
const line = computed(() => {
  const max = Math.max(peak.value, 1)
  return props.values.map((value, i) =>
    (i ? 'L' : 'M') + (i * 200 / (props.values.length - 1)) + ' ' + (48 - value / max * 42)
  ).join(' ')
})
</script>

<template>
  <svg viewBox="0 0 200 50" preserveAspectRatio="none" role="img" :aria-labelledby="id + '-title'">
    <title :id="id + '-title'">{{ label }}，近 30 分钟峰值 {{ peak }} {{ unit }}</title>
    <defs>
      <linearGradient :id="id" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="currentColor" stop-opacity=".28" />
        <stop offset="1" stop-color="currentColor" stop-opacity=".01" />
      </linearGradient>
    </defs>
    <path d="M0 12H200M0 30H200M0 48H200" stroke="var(--chart-grid)" stroke-dasharray="3 4" />
    <path :d="line + ' L200 50 H0 Z'" :fill="'url(#' + id + ')'" />
    <path :d="line" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
  </svg>
</template>
