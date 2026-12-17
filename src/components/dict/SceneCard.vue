<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SceneItem } from '@/api'
import { MODES } from '@/constants'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps<{ scene: SceneItem; wordCount: number; editable: boolean }>()
defineEmits<{ toggle: []; edit: []; words: [] }>()
const expanded = ref(false)
const specs = computed(() => (props.scene.specs || []).map(String))
const specLabel = computed(() => {
  if (!specs.value.length) return '—'
  const numeric = specs.value.every((s) => /^\d+(\.\d+)?$/.test(s))
  return specs.value.join(' / ') + (numeric ? ' 寸' : '')
})
const summarizeSpecs = computed(() => specs.value.length > 3 || specLabel.value.length > 16)
</script>

<template>
  <article class="card scene-card">
    <header class="scene-head">
      <div class="scene-title">
        <h3>{{ scene.name }}</h3>
        <span class="mono muted" :title="scene.code">{{ scene.code }}</span>
      </div>
      <span class="tag" :class="scene.is_active && (scene.default_mode === 'umi' ? 'good' : 'info')">
        {{ MODES[scene.default_mode]?.name || scene.default_mode.toUpperCase() }}
      </span>
    </header>

    <dl class="scene-stats">
      <div>
        <dt><AppIcon name="clock" size="sm" />标准时长</dt>
        <dd>{{ scene.dur_min_s }}–{{ scene.dur_max_s }} <small>秒</small></dd>
      </div>
      <div>
        <dt><AppIcon name="tag" size="sm" />专属词条</dt>
        <dd>
          <button v-if="wordCount" type="button" class="scene-words" :aria-label="`查看${scene.name}的 ${wordCount} 个专属词条`" @click="$emit('words')">
            {{ wordCount }} <small>个</small><AppIcon name="right" size="sm" />
          </button>
          <template v-else>0 <small>个</small></template>
        </dd>
      </div>
      <div>
        <dt><AppIcon name="cube" size="sm" />工件规格</dt>
        <dd :title="specLabel">
          <template v-if="summarizeSpecs">{{ specs.length }} <small>种</small></template>
          <template v-else>{{ specLabel }}</template>
        </dd>
      </div>
    </dl>

    <footer class="scene-actions">
      <a-switch
        size="small"
        :checked="scene.is_active"
        :disabled="!editable"
        :aria-label="`启用场景${scene.name}`"
        @change="$emit('toggle')"
      />
      <span class="muted">{{ scene.is_active ? '已启用' : '已停用' }}</span>
      <a-button type="text" size="small" :aria-expanded="expanded" :aria-controls="`scene-guide-${scene.id}`" @click="expanded = !expanded">
        采集规范<AppIcon :name="expanded ? 'up' : 'down'" size="sm" />
      </a-button>
      <a-button type="link" size="small" :disabled="!editable" @click="$emit('edit')">
        <AppIcon name="pencil" size="sm" />编辑
      </a-button>
    </footer>

    <dl v-show="expanded" :id="`scene-guide-${scene.id}`" class="scene-guide">
      <dt><AppIcon name="wrench" size="sm" />工装与工件复位</dt>
      <dd>{{ scene.reset_desc || '未设置复位规范' }}</dd>
      <dt><AppIcon name="file" size="sm" />语言提示模板</dt>
      <dd>{{ scene.lang_template || '未设置语言提示' }}</dd>
      <template v-if="summarizeSpecs">
        <dt><AppIcon name="cube" size="sm" />适配工件规格</dt>
        <dd>{{ specLabel }}</dd>
      </template>
    </dl>
  </article>
</template>

<style scoped>
.scene-card { container-type: inline-size; }
.scene-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 0;
}
.scene-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 3px 10px;
  overflow-wrap: anywhere;
}
.scene-title h3 {
  font-size: 16px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--title);
}
.scene-actions, dt, .scene-words { display: flex; align-items: center; }
dl, dd { margin: 0; }
.scene-stats { display: grid; grid-template-columns: 1fr .92fr 1.22fr; padding: 20px; }
.scene-stats > div { min-width: 0; }
.scene-stats > div + div { border-left: 1px solid var(--line); padding-left: 4cqi; }
dt { gap: 6px; font-size: 13px; font-weight: 400; color: var(--muted); }
.scene-stats dd { font-size: 15px; font-weight: 600; margin-top: 6px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
small { font-size: 13px; font-weight: 400; }
.scene-words { gap: 4px; color: var(--accent-text); background: none; border: 0; padding: 0; }
.scene-words:hover { text-decoration: underline; }
.scene-actions {
  border-top: 1px solid var(--line);
  padding: 12px 14px 12px 20px;
  gap: 8px;
  font-size: 13px;
  flex-wrap: wrap;
}
.scene-actions .muted { margin-right: auto; }
.scene-actions .ant-btn { display: inline-flex; gap: 5px; align-items: center; }
.scene-guide { border-top: 1px solid var(--line); padding: 16px 20px; }
.scene-guide dd { margin: 5px 0 0 21px; white-space: pre-wrap; overflow-wrap: anywhere; }
.scene-guide dd + dt { margin-top: 14px; }
@container (max-width: 430px) {
  .scene-head { padding: 16px 16px 0; }
  .scene-stats { padding: 16px; }
  .scene-stats > div + div { padding-left: 10px; }
  .scene-stats dd { font-size: 14px; }
  .scene-actions { padding-inline: 16px 8px; gap: 4px; }
}
</style>
