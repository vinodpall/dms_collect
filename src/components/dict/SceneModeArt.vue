<script setup lang="ts">
defineProps<{ mode: string }>()
</script>

<template>
  <svg viewBox="0 0 200 112" fill="none" stroke="currentColor" stroke-width="1.5"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <!-- 采集设备示意图，沿用卡片的模式色 -->
    <g stroke-width="1" opacity=".55">
      <path d="M19 22h8m-4-4v8m152 62h8m-4-4v8M28 87h6m-3-3v6m134-70h6m-3-3v6"/>
      <ellipse cx="100" cy="91" rx="64" ry="10" stroke-dasharray="4 5" opacity=".5"/>
    </g>
    <g v-if="mode === 'vr'" transform="rotate(-9 100 56)">
      <!-- 头带、面罩和定位相机 -->
      <path class="body" d="M51 55V43C51 8 149 6 155 40v22l-12 5V45c0-18-80-16-80 2v8Z"/>
      <path class="tint" d="M51 55V43C51 8 149 6 155 40v22l-12 5V45c0-18-80-16-80 2v8Z"/>
      <path d="M52 42c9-22 87-27 101-6" opacity=".6"/>
      <path class="body" d="M80 49c1-23 9-31 20-32l20 1c-12 4-17 15-18 31Z"/>
      <path d="M86 45c1-12 6-23 14-25m-8 17 9 1" opacity=".6"/>
      <path class="body" d="M54 42h69q12 0 12 13v15q0 17-15 17H98l-10-9H76l-10 9H53q-12 0-12-15V56q0-14 13-14Z"/>
      <path class="tint" d="M52 42h65q12 0 12 14v16q0 15-13 15H98l-10-9H76l-10 9H53q-12 0-12-15V56q0-14 11-14Z"/>
      <path d="M53 48h60q9 0 9 10v12q0 10-9 10h-12l-9-8H73l-10 8h-9q-7 0-7-10V58q0-10 6-10Z" opacity=".7"/>
      <path class="body" d="M135 52l18-6q6-2 6 4v10q0 5-6 7l-18 6Z"/>
      <path d="M141 58l12-4m-12 9 8-3M70 64l9-9m-3 10 6-6" opacity=".6"/>
      <circle cx="56" cy="57" r="3"/><circle cx="112" cy="57" r="3"/>
      <path d="M53 71h5m51 0h5" stroke-width="3"/>
    </g>
    <g v-else-if="mode === 'umi'" transform="rotate(-18 100 56)">
      <!-- UMI 双指夹爪、相机与手柄 -->
      <path class="body" d="M134 51h23l6 6-5 10h-17l-11 29h-17l5-34Z"/>
      <path class="tint" d="M134 51h23l6 6-5 10h-17l-11 29h-17l5-34Z"/>
      <path d="m122 71 10 1m-12 5 10 1m-11 5 9 1m-10 5 9 1"/>
      <path class="body" d="M90 41V27l6-6h31l5 5v15Z"/>
      <rect x="84" y="24" width="23" height="21" rx="4" class="body"/>
      <circle cx="95.5" cy="34.5" r="7" class="tint"/><circle cx="95.5" cy="34.5" r="3"/>
      <path d="M113 27h11m-11 5h5m14-3q17 0 17 19"/>
      <path class="body" d="M93 41h43l7 7v13l-8 7H93Z"/>
      <path class="tint" d="M93 41h43l7 7v13l-8 7H93Z"/>
      <path d="M101 47h30l5 4v8l-5 3h-30Zm9 4v7m5-7v7m5-7v7"/>
      <path class="body" d="M95 43 74 29H36v9h34l17 15v4L70 72H36v9h38l21-14Z"/>
      <path d="M48 38v4H34V28h14m0 44v-4H34v14h14m28-45 13 11M76 73l13-11"/>
      <circle cx="94" cy="55" r="7" class="body"/><circle cx="94" cy="55" r="3"/>
      <path d="M40 46v18m-5-13 5-5 5 5m-10 8 5 5 5-5" stroke-width="1" opacity=".7"/>
    </g>
    <g v-else-if="mode === 'teleop'">
      <path class="tint" d="M48 94v-8l8-5h36l8 5v8Zm12-13 4-15 32-43 12 10-27 38 5 10Z"/>
      <path class="tint" d="m107 21 40 20-6 12-40-14Z"/>
      <path d="M48 87h52M74 65l25-35m16 2 23 11m1 11v8h13V49m-15 32-6-6 7-13m15 19 6-6-7-13"/>
      <g class="body"><circle cx="73" cy="67" r="12"/><circle cx="103" cy="29" r="11"/><circle cx="145" cy="47" r="8"/></g>
      <circle cx="73" cy="67" r="6"/><circle cx="103" cy="29" r="5"/><circle cx="145" cy="47" r="3"/>
    </g>
    <g v-else-if="mode === 'mocap'">
      <g v-for="side in [1, -1]" :key="side" :transform="side === 1 ? '' : 'translate(200 0) scale(-1 1)'">
        <rect x="38" y="25" width="28" height="23" rx="4" class="tint"/>
        <path d="M66 31l10-4v19l-10-4M52 48v41m-15 1 15-31 15 31M44 32h7"/>
        <path d="m80 33 19-8M80 43l19 43" stroke-dasharray="3 4" opacity=".6"/>
      </g>
      <circle cx="100" cy="50" r="7" class="tint"/><path d="M100 57v15m-8 14 8-14 8 14M89 58l11 6 11-6"/>
    </g>
    <path v-else class="tint" d="m100 19 34 18v38l-34 18-34-18V37Zm0 74V56L66 37m34 19 34-19"/>
  </svg>
</template>

<style scoped>
.body { fill: var(--surface-elevated); }
.tint { fill: currentColor; fill-opacity: .14; }
</style>
