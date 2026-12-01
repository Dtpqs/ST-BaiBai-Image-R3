<script setup lang="ts">
import { resumeSelectionPreview, selectionPreviewLabel } from '@/state/selectionPreview';
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';

/**
 * 划线生图常驻悬浮胶囊（可全屏自由拖动 + 左右边缘贴边半隐 + 本机位置记忆）。
 *
 * 修复旧版固定定位且 z-index 过高遮挡右上角控件的问题：
 * - 支持与主悬浮球相同的 Pointer 自由拖拽，拖到中间常显圆角胶囊，拖近左/右边缘自动吸附半隐；
 * - z-index 设为 9998（低于弹窗遮罩与顶栏下拉菜单），绝不挡关闭按钮与菜单；
 * - 位置保存在本机 localStorage，跨刷新保持在顺手位置。
 */

const SNAP_ZONE = 48;
const CLICK_SLOP = 6;
const POS_KEY = 'bbi.select_orb.pos.v1';

type Dock = 'left' | 'right' | 'none';
interface BubblePos {
  dock: Dock;
  x: number;
  y: number;
}

function loadPos(): BubblePos {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<BubblePos>;
      if (p && (p.dock === 'left' || p.dock === 'right' || p.dock === 'none')) {
        return {
          dock: p.dock,
          x: Number.isFinite(Number(p.x)) ? Number(p.x) : 12,
          y: Number.isFinite(Number(p.y)) ? Number(p.y) : Math.round(window.innerHeight * 0.42),
        };
      }
    }
  } catch {
    /* ignore */
  }
  return { dock: 'right', x: 12, y: Math.round(window.innerHeight * 0.42) };
}

const rootEl = ref<HTMLButtonElement | null>(null);
const pos = reactive<BubblePos>(loadPos());
const dragging = ref(false);
const awake = ref(false);
let activePointer: number | null = null;
let startX = 0;
let startY = 0;
let grabDX = 0;
let grabDY = 0;
let moved = 0;

function measureSize(): { w: number; h: number } {
  const rect = rootEl.value?.getBoundingClientRect();
  return {
    w: rect && rect.width > 16 ? rect.width : 108,
    h: rect && rect.height > 16 ? rect.height : 36,
  };
}

function clampToViewport(): void {
  const { w, h } = measureSize();
  const maxY = Math.max(8, window.innerHeight - h - 8);
  pos.y = Math.min(Math.max(8, pos.y), maxY);
  if (pos.dock === 'none') {
    const maxX = Math.max(8, window.innerWidth - w - 8);
    pos.x = Math.min(Math.max(8, pos.x), maxX);
  }
}

function savePos(): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

function currentLeft(): number {
  const { w } = measureSize();
  if (pos.dock === 'right') return Math.max(0, window.innerWidth - w);
  if (pos.dock === 'left') return 0;
  return pos.x;
}

const bubbleStyle = computed(() => {
  const style: Record<string, string> = {
    top: `${pos.y}px`,
  };
  if (pos.dock === 'left') {
    style.left = '0px';
    style.transform = dragging.value || awake.value ? 'translateX(0)' : 'translateX(calc(-100% + 26px))';
  } else if (pos.dock === 'right') {
    style.right = '0px';
    style.transform = dragging.value || awake.value ? 'translateX(0)' : 'translateX(calc(100% - 26px))';
  } else {
    style.left = `${pos.x}px`;
    style.transform = 'translateX(0)';
  }
  return style;
});

function triggerActivate(): void {
  if (!resumeSelectionPreview()) {
    const toastr = (globalThis as Record<string, any>).toastr;
    toastr?.info?.('当前没有待恢复的划线 Tag 预览。', '划线生图');
  }
}

function onDown(e: PointerEvent): void {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  activePointer = e.pointerId;
  dragging.value = true;
  moved = 0;
  startX = e.clientX;
  startY = e.clientY;
  grabDX = e.clientX - currentLeft();
  grabDY = e.clientY - pos.y;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onMove(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
  if (moved >= CLICK_SLOP) {
    pos.dock = 'none';
    pos.x = e.clientX - grabDX;
    pos.y = e.clientY - grabDY;
    clampToViewport();
  }
}

function onUp(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;

  if (moved < CLICK_SLOP) {
    triggerActivate();
    return;
  }

  const { w } = measureSize();
  const left = pos.x;
  const right = window.innerWidth - (pos.x + w);
  if (left <= SNAP_ZONE) pos.dock = 'left';
  else if (right <= SNAP_ZONE) pos.dock = 'right';
  else pos.dock = 'none';
  clampToViewport();
  savePos();
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    triggerActivate();
  }
}

const onResize = () => {
  clampToViewport();
  savePos();
};

onMounted(() => {
  clampToViewport();
  window.addEventListener('resize', onResize);
});

onUnmounted(() => {
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <button
    ref="rootEl"
    class="bbi-preview-bubble"
    :class="[
      `dock-${pos.dock}`,
      {
        'is-dragging': dragging,
        'has-pending': !!selectionPreviewLabel,
      },
    ]"
    :style="bubbleStyle"
    type="button"
    :title="selectionPreviewLabel ? `${selectionPreviewLabel}（可拖动移位）` : '划线生图 · 暂无待查看草稿（可拖动移位）'"
    aria-label="返回划线 Tag 预览"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @pointerenter="awake = true"
    @pointerleave="awake = false"
    @focus="awake = true"
    @blur="awake = false"
    @keydown="onKey"
  >
    <span class="bbi-preview-bubble-dot" aria-hidden="true"></span>
    <span class="bbi-preview-bubble-text">{{ selectionPreviewLabel || '划线生图' }}</span>
  </button>
</template>

<style scoped>
.bbi-preview-bubble {
  position: fixed;
  z-index: 9998;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(196px, calc(100vw - 16px));
  padding: 8px 12px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: 999px;
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  box-shadow: 0 3px 14px oklch(0 0 0 / 0.18);
  font: inherit;
  font-size: 12px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  opacity: 0.86;
  transition:
    transform 180ms ease,
    opacity 180ms ease,
    border-radius 180ms ease;
}

.bbi-preview-bubble.dock-right {
  border-right: 0;
  border-radius: 999px 0 0 999px;
}

.bbi-preview-bubble.dock-left {
  border-left: 0;
  border-radius: 0 999px 999px 0;
  flex-direction: row-reverse;
}

.bbi-preview-bubble.is-dragging {
  cursor: grabbing;
  opacity: 1;
  transition: none;
}

.bbi-preview-bubble:hover,
.bbi-preview-bubble:focus-visible {
  opacity: 1;
}

.bbi-preview-bubble-dot {
  flex: 0 0 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bbi-line-strong);
  transition: background 180ms ease, box-shadow 180ms ease;
}

.bbi-preview-bubble.has-pending .bbi-preview-bubble-dot {
  background: var(--bbi-accent);
  box-shadow: 0 0 0 3px var(--bbi-accent-soft);
}

.bbi-preview-bubble-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
