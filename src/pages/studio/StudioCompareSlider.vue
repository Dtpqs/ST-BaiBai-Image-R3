<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{
  beforeSrc: string;
  afterSrc: string;
  beforeLabel?: string;
  afterLabel?: string;
  /** 父画布正在抓手平移（如按住空格或双指缩放）时暂停拉动对比线 */
  panActive?: boolean;
}>();

const ratio = ref(50);
const frameRef = ref<HTMLElement | null>(null);
const aspectStyle = ref<Record<string, string>>({});
let dragging = false;
let activePointerId: number | null = null;

function onAfterLoad(e: Event) {
  const img = e.target as HTMLImageElement | null;
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    aspectStyle.value = { aspectRatio: `${img.naturalWidth} / ${img.naturalHeight}` };
  }
}

watch(
  () => props.afterSrc,
  () => {
    aspectStyle.value = {};
  },
);

function updateRatio(clientX: number) {
  const el = frameRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return;
  const pct = ((clientX - rect.left) / rect.width) * 100;
  ratio.value = Math.min(99, Math.max(1, pct));
}

function onWindowPointerMove(e: PointerEvent) {
  if (!dragging) return;
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  e.preventDefault();
  updateRatio(e.clientX);
}

function onWindowPointerUp(e: PointerEvent) {
  if (!dragging) return;
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  dragging = false;
  activePointerId = null;
  detachWindowListeners();
}

function attachWindowListeners() {
  window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}

function detachWindowListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
}

function onPointerDown(e: PointerEvent) {
  if (props.panActive) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  dragging = true;
  activePointerId = e.pointerId;
  updateRatio(e.clientX);
  attachWindowListeners();
}

function onTouchStart(e: TouchEvent) {
  if (e.touches.length >= 2 && dragging) {
    dragging = false;
    activePointerId = null;
    detachWindowListeners();
  }
}

onBeforeUnmount(() => {
  detachWindowListeners();
});
</script>

<template>
  <div
    class="cmp-stage"
    @pointerdown="onPointerDown"
    @touchstart.passive="onTouchStart"
  >
    <div ref="frameRef" class="cmp-frame" :style="aspectStyle">
      <img :src="afterSrc" class="cmp-img cmp-after" alt="成品" draggable="false" @load="onAfterLoad" />
      <div class="cmp-before-clip" :style="{ clipPath: `inset(0 ${100 - ratio}% 0 0)` }">
        <img :src="beforeSrc" class="cmp-img cmp-before" alt="原图" draggable="false" />
      </div>
      <div class="cmp-divider" :style="{ left: `${ratio}%` }">
        <span class="cmp-knob" aria-hidden="true">⇆</span>
      </div>
      <span class="cmp-tag is-left">{{ beforeLabel || '原图' }}</span>
      <span class="cmp-tag is-right">{{ afterLabel || '成品' }}</span>
    </div>
  </div>
</template>

<style scoped>
.cmp-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  box-sizing: border-box;
  overflow: hidden;
  user-select: none;
  touch-action: none;
  cursor: ew-resize;
}

.cmp-frame {
  position: relative;
  max-width: 100%;
  max-height: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 6px;
}

.cmp-img {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  display: block;
  pointer-events: none;
}

.cmp-before-clip {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.cmp-before-clip .cmp-before {
  width: 100%;
  height: 100%;
  object-fit: fill;
}

.cmp-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 6px rgba(0, 0, 0, 0.45);
  transform: translateX(-50%);
  pointer-events: none;
}

.cmp-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(20, 22, 28, 0.82);
  color: #fff;
  border: 1.5px solid rgba(255, 255, 255, 0.9);
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cmp-tag {
  position: absolute;
  bottom: 10px;
  padding: 2px 8px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.72);
  color: #fff;
  font-size: 11px;
  pointer-events: none;
}

.cmp-tag.is-left {
  left: 10px;
}

.cmp-tag.is-right {
  right: 10px;
}
</style>
