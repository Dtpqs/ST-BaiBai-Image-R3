<script setup lang="ts">
import { adjustNaiWeight, tidyNaiPrompt } from '@/backends/naiPromptTools';
import { nextTick } from 'vue';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    /** 关联的 textarea 元素（或其外层容器），用于读取/还原光标选区 */
    targetEl?: HTMLElement | null;
    /** 额外紧凑样式（适合角色卡内） */
    mini?: boolean;
  }>(),
  { targetEl: null, mini: false },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

function findTextarea(): HTMLTextAreaElement | null {
  if (!props.targetEl) return null;
  if (props.targetEl instanceof HTMLTextAreaElement) return props.targetEl;
  return props.targetEl.querySelector('textarea');
}

function applyWeight(delta: number) {
  const ta = findTextarea();
  const start = ta ? ta.selectionStart : props.modelValue.length;
  const end = ta ? ta.selectionEnd : props.modelValue.length;
  const res = adjustNaiWeight(props.modelValue, start, end, delta);
  if (res.text === props.modelValue) return;
  emit('update:modelValue', res.text);
  if (ta) {
    void nextTick(() => {
      ta.focus();
      ta.setSelectionRange(res.selectionStart, res.selectionEnd);
    });
  }
}

function applyTidy() {
  const cleaned = tidyNaiPrompt(props.modelValue);
  if (cleaned !== props.modelValue) {
    emit('update:modelValue', cleaned);
  }
}
</script>

<template>
  <div class="bbi-wbar" :class="{ 'is-mini': mini }">
    <button
      class="bbi-wbar-btn"
      type="button"
      title="选中词条或光标所在词 +0.1 权重（w::tag::）"
      @mousedown.prevent
      @click="applyWeight(0.1)"
    >
      +0.1
    </button>
    <button
      class="bbi-wbar-btn"
      type="button"
      title="选中词条或光标所在词 -0.1 权重（回 1 自动还原）"
      @mousedown.prevent
      @click="applyWeight(-0.1)"
    >
      -0.1
    </button>
    <button
      class="bbi-wbar-btn"
      type="button"
      title="统一逗号、清理空格并去重"
      @mousedown.prevent
      @click="applyTidy"
    >
      整理
    </button>
    <slot />
  </div>
</template>

<style scoped>
.bbi-wbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}

.bbi-wbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  line-height: 1.45;
  cursor: pointer;
  user-select: none;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}

.bbi-wbar-btn:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
  background: var(--bbi-surface);
}

.bbi-wbar.is-mini .bbi-wbar-btn {
  padding: 1px 6px;
  font-size: 10.5px;
}
</style>
