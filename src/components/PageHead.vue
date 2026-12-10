<script setup lang="ts">
defineProps<{ title: string; desc?: string }>()
</script>
<template>
  <div class="page-head">
    <div>
      <h1>{{ title }}</h1>
      <slot name="desc" />
    </div>
    <div class="head-actions"><slot /></div>
  </div>
</template>
