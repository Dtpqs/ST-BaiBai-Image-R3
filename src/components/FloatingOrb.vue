<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import { openPanel, ui } from '@/state/ui';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';

/**
 * 柏宝绘主悬浮球 —— 单击 1 次直接打开柏宝绘主界面。
 *
 * - 支持「允许贴边吸附与半隐」开关（ui.orbAutoDock）：
 *   - 开启：拖近左右边缘自动吸附贴边并半隐防遮挡，按住可直接拖出不跳闪；
 *   - 关闭（禁止贴边）：自由停靠在屏幕安全区内，不自动缩进边缘；
 * - 垂直安全区自动避开酒馆顶栏与底部输入框；
 * - 默认位于右侧偏下，与快捷与状态挂件（右上）上下错开不遮挡。
 */

const orbW = computed(() => (ui.orbShape === 'bookmark' ? Math.round(ui.orbSize * 0.78) : ui.orbSize));
const orbH = computed(() => ui.orbSize);
const SNAP_ZONE = 52;
const CLICK_SLOP = 6;
const SAFE_TOP = 48;
const SAFE_BOTTOM = 68;
const SAFE_SIDE = 10;
const POS_KEY = 'bbi.orb.pos.v1';
const RESET_EVENT = 'bbi-orb-reset-pos';

type Dock = 'left' | 'right' | 'none';
interface OrbPos {
  dock: Dock;
  x: number;
  y: number;
}

function defaultPos(): OrbPos {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const y = Math.round(Math.min(Math.max(SAFE_TOP, vh * 0.62), Math.max(SAFE_TOP, vh - orbH.value - SAFE_BOTTOM)));
  if (!ui.orbAutoDock) {
    return { dock: 'none', x: Math.max(SAFE_SIDE, vw - orbW.value - SAFE_SIDE), y };
  }
  return { dock: 'right', x: 0, y };
}

function loadPos(): OrbPos {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<OrbPos>;
      if (p && (p.dock === 'left' || p.dock === 'right' || p.dock === 'none')) {
        return { dock: p.dock, x: Number(p.x) || 0, y: Number(p.y) || 0 };
      }
    }
  } catch {
    /* ignore */
  }
  return defaultPos();
}

const pos = reactive<OrbPos>(loadPos());
const dragging = ref(false);
const awake = ref(false);
let activePointer: number | null = null;
let startX = 0;
let startY = 0;
let moved = 0;
let grabDX = 0;
let grabDY = 0;

function currentLeft(): number {
  const vw = window.innerWidth || 1280;
  if (pos.dock === 'right') return vw - orbW.value;
  if (pos.dock === 'left') return 0;
  return pos.x;
}

function clampToViewport(): void {
  const vh = window.innerHeight || 800;
  const vw = window.innerWidth || 1280;
  const minY = SAFE_TOP;
  const maxY = Math.max(minY, vh - orbH.value - SAFE_BOTTOM);
  pos.y = Math.min(Math.max(minY, pos.y), maxY);

  if (!ui.orbAutoDock && pos.dock !== 'none') {
    // 禁止贴边时，平滑迁出到安全可视区全显位置
    pos.x = pos.dock === 'left' ? SAFE_SIDE : Math.max(SAFE_SIDE, vw - orbW.value - SAFE_SIDE);
    pos.dock = 'none';
  }

  if (pos.dock === 'none') {
    const maxX = Math.max(SAFE_SIDE, vw - orbW.value - SAFE_SIDE);
    pos.x = Math.min(Math.max(SAFE_SIDE, pos.x), maxX);
  }
}

function savePos(): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

function handleResetPos(): void {
  const next = defaultPos();
  pos.dock = next.dock;
  pos.x = next.x;
  pos.y = next.y;
  clampToViewport();
  savePos();
}

watch(
  () => ui.orbAutoDock,
  () => {
    clampToViewport();
    savePos();
  },
);

const orbStyle = computed(() => {
  const base: Record<string, string> = {
    top: `${pos.y}px`,
    width: `${orbW.value}px`,
    height: `${orbH.value}px`,
    '--orb-rest-opacity': String(Math.min(100, Math.max(20, ui.orbOpacity)) / 100),
    '--orb-icon-size': `${Math.round(ui.orbSize * 0.46)}px`,
  };
  if (ui.orbAutoDock && pos.dock === 'left') {
    base.left = '0px';
    base.transform = dragging.value || awake.value ? 'translateX(0)' : 'translateX(-62%)';
  } else if (ui.orbAutoDock && pos.dock === 'right') {
    base.right = '0px';
    base.transform = dragging.value || awake.value ? 'translateX(0)' : 'translateX(62%)';
  } else {
    base.left = `${pos.x}px`;
    base.transform = 'translateX(0)';
  }
  return base;
});

const orbImage = computed(() => ui.orbImage.trim());

function onDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const el = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  activePointer = e.pointerId;
  dragging.value = true;
  moved = 0;
  startX = e.clientX;
  startY = e.clientY;
  // 按视觉真实矩形计算抓取偏移：即使从贴边半隐态直接按住拖出也丝滑跟手不跳闪
  grabDX = e.clientX - Math.min(Math.max(0, rect.left), Math.max(0, window.innerWidth - orbW.value));
  grabDY = e.clientY - rect.top;
  el.setPointerCapture(e.pointerId);
}

function onMove(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
  if (moved < CLICK_SLOP) return;
  pos.dock = 'none';
  pos.x = e.clientX - grabDX;
  pos.y = e.clientY - grabDY;
  clampToViewport();
}

function onUp(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;

  if (moved < CLICK_SLOP) {
    openPanel();
    return;
  }

  if (ui.orbAutoDock) {
    const left = pos.x;
    const right = window.innerWidth - (pos.x + orbW.value);
    if (left <= SNAP_ZONE) pos.dock = 'left';
    else if (right <= SNAP_ZONE) pos.dock = 'right';
    else pos.dock = 'none';
  } else {
    pos.dock = 'none';
  }
  clampToViewport();
  savePos();
}

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
  window.dispatchEvent(new CustomEvent('bbi-quickbar-toggle'));
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openPanel();
  }
}

const onResize = () => {
  clampToViewport();
  savePos();
};

onMounted(() => {
  clampToViewport();
  window.addEventListener('resize', onResize);
  window.addEventListener(RESET_EVENT, handleResetPos);
});
onUnmounted(() => {
  window.removeEventListener('resize', onResize);
  window.removeEventListener(RESET_EVENT, handleResetPos);
});
</script>

<template>
  <div
    class="bbi-orb"
    :class="[
      `shape-${ui.orbShape}`,
      {
        'is-dragging': dragging,
        'has-image': !!orbImage,
        'is-docked': ui.orbAutoDock && pos.dock !== 'none',
      },
    ]"
    :style="orbStyle"
    role="button"
    tabindex="0"
    aria-label="打开柏宝绘（右键可展开快捷菜单）"
    title="点击打开柏宝绘（按住可拖动，右键展开快捷菜单）"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @contextmenu="onContextMenu"
    @pointerenter="awake = true"
    @pointerleave="awake = false"
    @focus="awake = true"
    @blur="awake = false"
    @keydown="onKey"
  >
    <img v-if="orbImage" :src="orbImage" class="bbi-orb-img" alt="" draggable="false" />
    <Icon v-else name="palette" class="bbi-orb-icon" />
  </div>
</template>

<style scoped>
.bbi-orb {
  position: fixed;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bbi-surface);
  color: var(--bbi-accent);
  cursor: grab;
  touch-action: none;
  user-select: none;
  filter: drop-shadow(0 6px 14px oklch(0 0 0 / 0.28));
  opacity: var(--orb-rest-opacity, 0.62);
  transition:
    transform var(--bbi-dur) var(--bbi-ease),
    opacity var(--bbi-dur) var(--bbi-ease);
}

.bbi-orb.shape-bookmark {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 78%, 0 100%);
}
.bbi-orb.shape-circle {
  border-radius: 999px;
  overflow: hidden;
}
.bbi-orb.shape-square {
  border-radius: 12px;
  overflow: hidden;
}

.bbi-orb:hover,
.bbi-orb:focus-visible,
.bbi-orb.is-dragging {
  opacity: 1;
}
.bbi-orb.is-dragging {
  transition: none;
}
.bbi-orb:focus-visible {
  outline: none;
  color: var(--bbi-accent);
}
.bbi-orb:active {
  cursor: grabbing;
}

.bbi-orb-icon {
  font-size: var(--orb-icon-size, 22px);
  pointer-events: none;
}
.bbi-orb.shape-bookmark .bbi-orb-icon {
  margin-bottom: 6px;
}

.bbi-orb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .bbi-orb {
    transition: none;
  }
}
</style>
