<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ kind: 'HDD' | 'SSD' }>()
const id = useId()
</script>

<template>
  <svg viewBox="0 0 140 108" fill="none" aria-hidden="true" class="disk-art">
    <defs>
      <linearGradient :id="id + '-lid'" x2=".9" y2="1">
        <stop stop-color="currentColor" stop-opacity=".82" />
        <stop offset=".42" stop-color="#274d73" />
        <stop offset="1" stop-color="#102846" />
      </linearGradient>
      <linearGradient :id="id + '-disc'" x2="1" y2=".36">
        <stop stop-color="#479dbd" /><stop offset=".34" stop-color="#d3ffff" />
        <stop offset=".57" stop-color="#4599b6" /><stop offset=".84" stop-color="#92eff7" />
        <stop offset="1" stop-color="#4587a8" />
      </linearGradient>
    </defs>
    <g stroke="currentColor" stroke-linejoin="round">
      <path d="m6 74 78-43 50 29-78 43z" opacity=".2" fill="currentColor" fill-opacity=".2" />
      <path d="m6 54 77-43 50 28v15L55 97 6 69z" fill="#10263f" stroke-opacity=".7" />
      <path d="m6 54 49 28v15L6 69Z" fill="#203f66" stroke-opacity=".5" />
      <path d="m61 86 65-36" stroke-opacity=".45" />
      <path d="m12 62 17 10m5 3 6 3" stroke="#09182d" stroke-width="5" />
      <path d="m12 62 17 10m5 3 6 3" stroke-width="2" stroke-dasharray="1.4 1.6" />
      <path d="m44 80 6 3.5" stroke="#56f7d0" stroke-width="2" />
      <g transform="matrix(.72 -.395 .65 .37 6 54)">
        <rect width="108" height="76" rx="5" :fill="'url(#' + id + '-lid)'" stroke-width="2" />
        <g v-if="kind === 'HDD'">
          <circle cx="70" cy="38" r="33" fill="#152c49" />
          <circle cx="70" cy="38" r="29" :fill="'url(#' + id + '-disc)'" stroke="#aeffff" />
          <circle v-for="r in [14,18,22,25]" :key="r" cx="70" cy="38" :r="r" stroke="#103e61" opacity=".25" />
          <circle cx="70" cy="38" r="10" fill="#245578" stroke="#deffff" stroke-width="2" />
          <circle cx="70" cy="38" r="4" fill="#09243c" />
          <path d="M11 14h22v13l-9 19H11Z" fill="#15334d" />
          <path d="m15 26 6-8 35 25-5 2-33-13z" fill="#91d1e2" stroke="#e1ffff" />
          <circle cx="20" cy="26" r="7" fill="#142f50" stroke-width="2" />
          <path d="M12 53h16m-16 5h12m-12 5h9" stroke-width="2" />
        </g>
        <g v-else>
          <rect x="12" y="10" width="84" height="56" rx="4" fill="#122e56" stroke-opacity=".8" />
          <path v-for="n in 6" :key="n" :d="'M' + (13+n*4) + ' 17v42'" stroke-width="2" opacity=".7" />
          <text x="45" y="45" fill="#ddecff" stroke="none" font-family="sans-serif" font-size="20" font-weight="bold">SSD</text>
          <path d="M45 53h17m3 0h9" stroke-width="2" />
        </g>
        <circle v-for="(point,i) in [[6,6],[102,6],[6,70],[102,70]]" :key="i" :cx="point[0]" :cy="point[1]" r="2.5" fill="#102942" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.disk-art { width: 100%; filter: drop-shadow(0 7px 6px rgb(0 15 39 / 18%)); }
</style>
