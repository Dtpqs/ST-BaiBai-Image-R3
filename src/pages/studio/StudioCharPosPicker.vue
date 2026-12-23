<script setup lang="ts">
import {
  CHAR_POS_COLS,
  CHAR_POS_ROWS,
  centerToGridCell,
  gridIndexToCenter,
  type CharPositionCenter,
} from '@/backends/naiPromptTools';
import { computed } from 'vue';

export interface PeerCharMarker {
  label: string;
  center: CharPositionCenter;
}

const props = withDefaults(
  defineProps<{
    modelValue: CharPositionCenter | null | undefined;
    /** 同画布其他角色的已选位置（显示轻量数字角标，方便一眼防重叠） */
    peers?: PeerCharMarker[];
    /** 紧凑尺寸（适合在角色库弹层与角色卡内使用） */
    compact?: boolean;
  }>(),
  { peers: () => [], compact: false },
);

const emit = defineEmits<{
  'update:modelValue': [value: CharPositionCenter | null];
}>();

const activeCell = computed(() => centerToGridCell(props.modelValue));

const peerMap = computed(() => {
  const map = new Map<string, string[]>();
  for (const peer of props.peers) {
    const cell = centerToGridCell(peer.center);
    if (!cell) continue;
    const key = `${cell.colIdx}:${cell.rowIdx}`;
    const arr = map.get(key) ?? [];
    arr.push(peer.label);
    map.set(key, arr);
  }
  return map;
});

function selectCell(colIdx: number, rowIdx: number) {
  emit('update:modelValue', gridIndexToCenter(colIdx, rowIdx));
}

function clearToAuto() {
  emit('update:modelValue', null);
}
</script>

<template>
  <div class="pos-picker" :class="{ 'is-compact': compact }">
    <div class="pos-head">
      <span class="pos-title">
        站位：<strong>{{ activeCell ? activeCell.label : 'AI 自动' }}</strong>
      </span>
      <button
        type="button"
        class="pos-auto-btn"
        :class="{ 'is-on': !activeCell }"
        @click="clearToAuto"
      >
        AI 自动
      </button>
    </div>

    <div class="pos-grid" role="grid" aria-label="角色 5×5 位置网格">
      <template v-for="(rowLabel, rIdx) in CHAR_POS_ROWS" :key="rowLabel">
        <button
          v-for="(colLabel, cIdx) in CHAR_POS_COLS"
          :key="`${colLabel}${rowLabel}`"
          type="button"
          class="pos-cell"
          :class="{
            'is-selected': activeCell?.colIdx === cIdx && activeCell?.rowIdx === rIdx,
            'has-peer': peerMap.has(`${cIdx}:${rIdx}`),
          }"
          :title="`${colLabel}${rowLabel}`"
          @click="selectCell(cIdx, rIdx)"
        >
          <span v-if="activeCell?.colIdx === cIdx && activeCell?.rowIdx === rIdx" class="pos-dot"></span>
          <span v-else-if="peerMap.has(`${cIdx}:${rIdx}`)" class="pos-peer">
            {{ peerMap.get(`${cIdx}:${rIdx}`)?.[0] }}
          </span>
          <span v-else class="pos-coord">{{ colLabel }}{{ rowLabel }}</span>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 固定容器与格子尺寸，彻底避免点击任意格子后因内容宽度变化导致整个站位框缩放 */
.pos-picker {
  flex: 0 0 auto;
  width: 176px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  touch-action: manipulation;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.pos-picker.is-compact {
  width: 152px;
}

.pos-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 22px;
}

.pos-title {
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
  white-space: nowrap;
}

.pos-title strong {
  color: var(--bbi-ink);
  font-weight: 600;
}

.pos-auto-btn {
  flex: 0 0 auto;
  padding: 2px 8px;
  font-size: 11px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  touch-action: manipulation;
}

.pos-auto-btn.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.pos-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
  width: 100%;
  touch-action: manipulation;
}

.pos-picker.is-compact .pos-grid {
  gap: 3px;
}

.pos-cell {
  width: 100%;
  height: 31px;
  min-width: 0;
  border: 1px solid var(--bbi-line-strong);
  border-radius: 5px;
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
  font-size: 10px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  touch-action: manipulation;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}

.pos-picker.is-compact .pos-cell {
  height: 27px;
}

.pos-cell:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.pos-cell.is-selected {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}

.pos-cell.has-peer:not(.is-selected) {
  background: var(--bbi-surface-2);
  border-style: dashed;
}

.pos-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.pos-peer {
  font-size: 10px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
}

.pos-coord {
  opacity: 0.78;
}
</style>
