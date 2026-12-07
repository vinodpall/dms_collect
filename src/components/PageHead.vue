<script setup lang="ts">
defineProps<{ title: string; desc?: string }>()
</script>
<template>
  <div class="page-head">
    <div>
      <a-tooltip v-if="desc" :title="desc" placement="right">
        <h1 class="ph-has-tip">{{ title }}</h1>
      </a-tooltip>
      <h1 v-else>{{ title }}</h1>
      <slot name="desc" />
    </div>
    <div class="head-actions"><slot /></div>
  </div>
</template>
<style scoped>
.ph-has-tip {
  display: inline-block;
  cursor: help;
}
</style>
