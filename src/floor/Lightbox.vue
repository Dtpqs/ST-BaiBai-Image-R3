<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import Icon from '@/components/Icon.vue';
import { saveImageFile } from '@/floor/download';
import type { LightboxItem } from '@/floor/lightbox';
import { isFavoriteImage, toggleFavoriteImage } from '@/state/settings';
import { copyText } from '@/st/clipboard';
import { sendToStudio } from '@/state/studioBridge';
import { findFloorContextByImagePath } from '@/pages/studio/studioHelpers';
import { modalHost } from '@/state/ui';

/**
 * 图片灯箱(楼层卡片点击放大)。
 *
 * 为什么自建而不用 ST 原生:ST 的灯箱入口 `.mes_img` 只是个 class,真正的
 * expandMessageMedia 读的是 `chat[mesid].extra.media[data-index]` 数据模型,且该函数
 * 模块私有、未导出到 context——光加 class 会直接 bail。走官方 extra.media 那条路能白嫖
 * 灯箱,但图片会被挂到 `.mes_media_wrapper`(.mes_text 的兄弟节点),脱离 tag 的行内位置,
 * 与「图出现在 tag 所在段落」的核心设计冲突,还得再维护一份与 extra.bbiImage 平行的存储。
 *
 * 【长按保存】移动端能长按保存图片,靠三条约束共同保证,改动时务必保留:
 * 1. 只监听 click,绝不在图片上 preventDefault touchstart/touchend——长按唤出系统菜单时
 *    浏览器不会补发 click,两者天然不冲突;一旦自己拦 touch,长按保存立刻失效。
 * 2. 图片不加 user-select:none / -webkit-touch-callout:none / draggable=false。
 * 3. 显式 touch-action:auto 抵消 ST 的 `body{touch-action:none}`
 *    (css/mobile-styles.css:251,移动端 ≤1000px 全局)——它会干扰部分引擎的长按判定。
 * 【二段放大与平移】点击图片在「适应屏幕 ↔ 原始尺寸」间切换(放大 = 1:1 检查
 * 脸/手等细节,决定留还是重绘)。放大后的平移分两条路:
 * - 桌面:鼠标拖拽(pointer 事件只认 pointerType==='mouse',5px 阈值区分点击与拖动);
 * - 移动:stage 的原生溢出滚动,**不监听任何 touch 事件**(见上面三条约束)。
 * stage 居中用图片 margin:auto 而非 justify-content:center——后者会把放大后
 * 左/上两侧的溢出挤出滚动可达区(移动端「只能上下滚」的元凶)。
 */

const props = defineProps<{
  src: string;
  /** 收藏索引使用的归一化/原始路径（未传则默认使用 src）。 */
  favoritePath?: string;
  /** 提示词原文(复制用);空则不显示复制按钮。 */
  prompt?: string;
  /** 下载文件名。 */
  filename?: string;
  /** 有值才显示删除按钮。 */
  deletable?: boolean;
  /** 可选多图队列；未传或长度 ≤ 1 时退化为单图模式（零多余 UI）。 */
  items?: readonly LightboxItem[];
  /** 多图队列初始索引。 */
  initialIndex?: number;
  /** 切到未预加载提示词的图片时按需异步补拉。 */
  resolvePrompt?: (item: LightboxItem) => Promise<string>;
  /** 多图模式就地删除：返回 true 则灯箱原地移除该图并切下一张（删光自动关）。 */
  onDeleteItem?: (item: LightboxItem, index: number) => Promise<boolean>;
}>();

const emit = defineEmits<{ close: []; delete: [] }>();

const list = ref<LightboxItem[]>(
  props.items && props.items.length > 0
    ? props.items.map(item => ({ ...item }))
    : [
        {
          src: props.src,
          favoritePath: props.favoritePath,
          prompt: props.prompt ?? '',
          filename: props.filename,
        },
      ],
);
const deletingItem = ref(false);

function clampIndex(idx: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, idx));
}

const currentIndex = ref(clampIndex(props.initialIndex ?? 0, list.value.length));
const totalCount = computed(() => list.value.length);
const canNavigate = computed(() => totalCount.value > 1);
const hasPrev = computed(() => canNavigate.value && currentIndex.value > 0);
const hasNext = computed(() => canNavigate.value && currentIndex.value < totalCount.value - 1);

const activeItem = computed<LightboxItem>(
  () =>
    list.value[currentIndex.value] ?? {
      src: props.src,
      favoritePath: props.favoritePath,
      prompt: props.prompt ?? '',
      filename: props.filename,
    },
);

/** 当前展示图片的提示词（切图时若未预加载则异步补拉，带请求令牌防快速连滑竞态串词）。 */
const resolvedPrompt = ref((activeItem.value.prompt ?? '').trim());
let promptReqSeq = 0;
const loadedPrompts = new Map<string, string>();
if (activeItem.value.prompt !== undefined) {
  loadedPrompts.set(activeItem.value.favoritePath || activeItem.value.src, activeItem.value.prompt.trim());
}

/** 静默预加载相邻上一张/下一张，滑过去零闪烁。 */
const preloadedSrcs = new Set<string>();
function preloadNeighbors(idx: number): void {
  if (typeof Image === 'undefined') return;
  for (const neighborIdx of [idx - 1, idx + 1]) {
    const item = list.value[neighborIdx];
    if (!item?.src || preloadedSrcs.has(item.src)) continue;
    preloadedSrcs.add(item.src);
    const img = new Image();
    img.src = item.src;
  }
}

async function syncPromptForActive(item: LightboxItem): Promise<void> {
  const key = item.favoritePath || item.src;
  const seq = ++promptReqSeq;
  if (item.prompt !== undefined) {
    const text = item.prompt.trim();
    loadedPrompts.set(key, text);
    resolvedPrompt.value = text;
    return;
  }
  if (loadedPrompts.has(key)) {
    resolvedPrompt.value = loadedPrompts.get(key) ?? '';
    return;
  }
  resolvedPrompt.value = '';
  if (!props.resolvePrompt) return;
  try {
    const fetched = (await props.resolvePrompt(item)).trim();
    loadedPrompts.set(key, fetched);
    if (seq === promptReqSeq) {
      resolvedPrompt.value = fetched;
    }
  } catch {
    if (seq === promptReqSeq) resolvedPrompt.value = '';
  }
}

/** 适应屏幕 ↔ 原始尺寸。 */
const zoomed = ref(false);

/** 滚动容器(放大后平移用)。 */
const stage = ref<HTMLElement | null>(null);

/** 拖动平移或横滑切图后的那次 click 要吞掉,否则会误缩放/误关。 */
let suppressClick = false;
let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
function armSuppressClick(): void {
  suppressClick = true;
  if (suppressClickTimer) clearTimeout(suppressClickTimer);
  suppressClickTimer = setTimeout(() => {
    suppressClick = false;
    suppressClickTimer = null;
  }, 320);
}

/** 未放大态手机横滑跟手偏移（px，仅作视觉反馈，绝不 preventDefault 保护长按保存）。 */
const swipeOffsetX = ref(0);
const swipeDragging = ref(false);

function goToIndex(nextIdx: number): void {
  const clamped = clampIndex(nextIdx, totalCount.value);
  if (clamped === currentIndex.value) return;
  currentIndex.value = clamped;
  zoomed.value = false;
  swipeOffsetX.value = 0;
  swipeDragging.value = false;
  const el = stage.value;
  if (el) {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  }
}

function goPrev(): void {
  if (hasPrev.value) goToIndex(currentIndex.value - 1);
}

function goNext(): void {
  if (hasNext.value) goToIndex(currentIndex.value + 1);
}

watch(
  currentIndex,
  idx => {
    const item = list.value[idx];
    if (!item) return;
    void syncPromptForActive(item);
    preloadNeighbors(idx);
  },
  { immediate: true },
);

/**
 * 移动端被动横滑手势（仅未放大态 + 多图队列 + 单指触摸）。
 * 严格遵守长按保存三约束：全程 passive、绝不调用 preventDefault()。
 */
let touchTrack: {
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  time: number;
  locked: 'none' | 'horizontal' | 'vertical';
} | null = null;

function onTouchStart(event: TouchEvent): void {
  if (!canNavigate.value || zoomed.value || event.touches.length !== 1) {
    touchTrack = null;
    swipeOffsetX.value = 0;
    swipeDragging.value = false;
    return;
  }
  const t = event.touches[0];
  touchTrack = {
    x: t.clientX,
    y: t.clientY,
    lastX: t.clientX,
    lastY: t.clientY,
    time: Date.now(),
    locked: 'none',
  };
  swipeOffsetX.value = 0;
  swipeDragging.value = false;
}

function onTouchMove(event: TouchEvent): void {
  if (!touchTrack) return;
  if (zoomed.value || event.touches.length !== 1) {
    touchTrack = null;
    swipeOffsetX.value = 0;
    swipeDragging.value = false;
    return;
  }
  const t = event.touches[0];
  touchTrack.lastX = t.clientX;
  touchTrack.lastY = t.clientY;
  const dx = t.clientX - touchTrack.x;
  const dy = t.clientY - touchTrack.y;

  if (touchTrack.locked === 'none') {
    if (Math.hypot(dx, dy) < 10) return;
    if (Math.abs(dx) > Math.abs(dy) * 1.2) {
      touchTrack.locked = 'horizontal';
      swipeDragging.value = true;
    } else {
      touchTrack.locked = 'vertical';
      return;
    }
  }
  if (touchTrack.locked !== 'horizontal') return;

  // 到第一张再右划、或到最后一张再左划时施加轻橡皮筋阻尼
  const atEdge = (dx > 0 && !hasPrev.value) || (dx < 0 && !hasNext.value);
  const clampedDx = Math.max(-140, Math.min(140, dx));
  swipeOffsetX.value = atEdge ? clampedDx * 0.24 : clampedDx * 0.55;
}

function onTouchEnd(event: TouchEvent): void {
  const track = touchTrack;
  touchTrack = null;
  swipeDragging.value = false;
  swipeOffsetX.value = 0;
  if (!track || track.locked !== 'horizontal' || zoomed.value) return;

  const t = event.changedTouches[0];
  const endX = t ? t.clientX : track.lastX;
  const endY = t ? t.clientY : track.lastY;
  const dx = endX - track.x;
  const dy = endY - track.y;
  const elapsed = Date.now() - track.time;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX > 12) armSuppressClick();
  const passed = (absX >= 48 || (absX >= 28 && elapsed <= 260)) && absX > absY * 1.2;
  if (!passed) return;
  if (dx < 0) goNext();
  else goPrev();
}

function onTouchCancel(): void {
  touchTrack = null;
  swipeDragging.value = false;
  swipeOffsetX.value = 0;
}

const imgSlideStyle = computed(() => {
  if (zoomed.value || (!swipeDragging.value && swipeOffsetX.value === 0)) return undefined;
  return {
    transform: `translateX(${swipeOffsetX.value.toFixed(1)}px)`,
    transition: swipeDragging.value ? 'none' : 'transform 0.18s ease-out',
  };
});

/** 点击切换缩放;放大时把点击点滚到视口中央(点哪看哪)。 */
async function onImageClick(event: MouseEvent): Promise<void> {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  if (zoomed.value) {
    zoomed.value = false;
    return;
  }
  const img = event.currentTarget as HTMLImageElement;
  const rect = img.getBoundingClientRect();
  const ratioX = (event.clientX - rect.left) / rect.width;
  const ratioY = (event.clientY - rect.top) / rect.height;
  zoomed.value = true;
  await nextTick();
  const el = stage.value;
  if (el) {
    el.scrollLeft = img.offsetWidth * ratioX - el.clientWidth / 2;
    el.scrollTop = img.offsetHeight * ratioY - el.clientHeight / 2;
  }
}

/**
 * 鼠标拖拽平移(仅放大态、仅鼠标)。
 * 触屏不碰:触摸平移交给 stage 的原生溢出滚动(img 上的 touch-action:auto 就是
 * 为它和长按保存留的),自己拦触摸会违反顶部的长按保存三约束。
 */
let pan: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;

function onPointerDown(event: PointerEvent): void {
  if (!zoomed.value || event.pointerType !== 'mouse' || event.button !== 0) return;
  const el = stage.value;
  if (!el) return;
  pan = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
  const el = stage.value;
  if (!pan || !el) return;
  const dx = event.clientX - pan.x;
  const dy = event.clientY - pan.y;
  if (!pan.moved && Math.hypot(dx, dy) < 5) return; // 阈值内算点击,保留点击缩放
  pan.moved = true;
  el.scrollLeft = pan.left - dx;
  el.scrollTop = pan.top - dy;
}

function onPointerUp(): void {
  if (pan?.moved) armSuppressClick();
  pan = null;
}

/** 放大态平移时拦掉图片原生拖拽残影;非放大态保持原生行为,一概不动。 */
function onDragStart(event: DragEvent): void {
  if (zoomed.value) event.preventDefault();
}

function onKeydown(event: KeyboardEvent): void {
  if (deletingItem.value) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    emit('close');
    return;
  }
  if (!canNavigate.value) return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    event.stopPropagation();
    goPrev();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    event.stopPropagation();
    goNext();
  }
}

onMounted(() => {
  // 捕获阶段:抢在 ST 的全局快捷键之前拿到 Esc 与左右翻页键
  document.addEventListener('keydown', onKeydown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true);
  if (suppressClickTimer) {
    clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  }
});

async function copyPrompt(): Promise<void> {
  await copyText(promptText.value, '提示词已复制');
}

function onSendToStudio(): void {
  const item = activeItem.value;
  const src = item?.src;
  if (!src) return;
  const imageKey = item.favoritePath || src;
  const matched = findFloorContextByImagePath(imageKey);
  emit('close');
  if (matched) {
    sendToStudio({
      mode: 'img2img',
      sourceHint: 'floor',
      baseImageUrl: src,
      imageKey,
      prompt: matched.parsed.tag,
      nl: matched.parsed.nl,
      negative: matched.parsed.negative,
      characters: matched.parsed.characters,
      ...(matched.seed !== null ? { seed: matched.seed } : {}),
      ...(matched.meta ? { meta: matched.meta } : {}),
      floorAnchor: matched.anchor,
    });
    return;
  }
  sendToStudio({
    mode: 'img2img',
    sourceHint: 'gallery',
    baseImageUrl: src,
    imageKey,
  });
}

function save(): void {
  saveImageFile(activeItem.value.src, activeItem.value.filename);
}

const favTarget = computed(() => activeItem.value.favoritePath || activeItem.value.src);
const favorited = computed(() => isFavoriteImage(favTarget.value));

function onToggleFavorite(): void {
  const nowFav = toggleFavoriteImage(favTarget.value);
  toastr?.success?.(nowFav ? '已加入图库收藏' : '已取消收藏', '图库');
}

const promptText = computed(() => resolvedPrompt.value);

function onStageClick(): void {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  emit('close');
}

async function onDeleteClick(): Promise<void> {
  if (deletingItem.value) return;
  if (!props.onDeleteItem) {
    emit('delete');
    return;
  }
  const idx = currentIndex.value;
  const target = activeItem.value;
  deletingItem.value = true;
  try {
    const removed = await props.onDeleteItem(target, idx);
    if (!removed) return;
    const nextList = list.value.filter((_, i) => i !== idx);
    if (!nextList.length) {
      emit('close');
      return;
    }
    list.value = nextList;
    const nextIdx = clampIndex(idx, nextList.length);
    currentIndex.value = nextIdx;
    zoomed.value = false;
    swipeOffsetX.value = 0;
    swipeDragging.value = false;
    const el = stage.value;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
    // 若下标未变（如删第 0 张后第 1 张顶上来仍占 idx=0），currentIndex watch 不会触发，手动同步新图提示词与相邻预加载
    const nextItem = nextList[nextIdx];
    if (nextItem) {
      void syncPromptForActive(nextItem);
      preloadNeighbors(nextIdx);
    }
  } finally {
    deletingItem.value = false;
  }
}
</script>

<template>
  <!-- Teleport 到 modalHost(.bbi-root 直接子级):灯箱需要 --bbi-* 主题变量,
       而 lightbox.ts 的容器挂在 shadow root 顶层、在 .bbi-root 之外拿不到变量。
       与 ConfirmDialog 同款手法。 -->
  <Teleport :to="modalHost" :disabled="!modalHost">
    <!-- 遮罩自身承接关闭点击;图片与操作栏 stop 掉,避免误关 -->
    <div class="bbi-lightbox" @click="emit('close')">
      <div class="bbi-lightbox__bar" @click.stop>
        <div v-if="canNavigate" class="bbi-lb-nav" role="group" aria-label="切换图片">
          <button
            class="bbi-lb-nav-btn"
            type="button"
            :disabled="!hasPrev"
            title="上一张 (←)"
            aria-label="上一张"
            @click="goPrev"
          >
            <Icon name="chevron" class="bbi-lb-nav-icon is-prev" />
          </button>
          <span class="bbi-lb-counter">{{ currentIndex + 1 }}/{{ totalCount }}</span>
          <button
            class="bbi-lb-nav-btn"
            type="button"
            :disabled="!hasNext"
            title="下一张 (→)"
            aria-label="下一张"
            @click="goNext"
          >
            <Icon name="chevron" class="bbi-lb-nav-icon is-next" />
          </button>
        </div>

        <div class="bbi-lightbox__actions">
          <button
            class="bbi-lb-btn"
            :class="{ 'bbi-lb-btn--fav': favorited }"
            type="button"
            :title="favorited ? '取消收藏' : '收藏到图库'"
            :aria-pressed="favorited"
            @click="onToggleFavorite"
          >
            <Icon :name="favorited ? 'star-fill' : 'star'" />
          </button>
          <button class="bbi-lb-btn" type="button" title="导入绘台" @click="onSendToStudio">
            <Icon name="send-studio" />
          </button>
          <button class="bbi-lb-btn" type="button" title="保存图片" @click="save">
            <Icon name="download" />
          </button>
          <button
            v-if="promptText"
            class="bbi-lb-btn"
            type="button"
            title="复制提示词"
            @click="copyPrompt"
          >
            <Icon name="copy" />
          </button>
          <button
            v-if="deletable"
            class="bbi-lb-btn bbi-lb-btn--danger"
            type="button"
            :disabled="deletingItem"
            title="删除这张图"
            @click="onDeleteClick"
          >
            <Icon name="trash" />
          </button>
          <button class="bbi-lb-btn" type="button" title="关闭 (Esc)" @click="emit('close')">
            <Icon name="close" />
          </button>
        </div>
      </div>

      <!-- 图片容器:未放大态支持触屏被动左右滑切图(零干扰长按保存),zoomed 时滚动(触屏)/ 鼠标拖拽查看原图 -->
      <div
        ref="stage"
        class="bbi-lightbox__stage"
        :data-zoomed="zoomed ? '1' : ''"
        @click.stop="onStageClick"
        @touchstart.passive="onTouchStart"
        @touchmove.passive="onTouchMove"
        @touchend.passive="onTouchEnd"
        @touchcancel.passive="onTouchCancel"
      >
        <img
          :key="activeItem.favoritePath || activeItem.src"
          class="bbi-lightbox__img"
          :src="activeItem.src"
          alt="生图结果"
          :data-zoomed="zoomed ? '1' : ''"
          :style="imgSlideStyle"
          @click.stop="onImageClick"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @dragstart="onDragStart"
        />
      </div>

      <p v-if="promptText" class="bbi-lightbox__prompt" @click.stop>{{ promptText }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
.bbi-lightbox {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  /* 与 base.css 的遮罩同款:部分移动端 WebView 不认 inset/百分比链,显式给视口高 */
  height: 100vh;
  height: 100dvh;
  box-sizing: border-box;
  z-index: 10050;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: calc(16px + env(safe-area-inset-top, 0px)) 16px calc(16px + env(safe-area-inset-bottom, 0px));
  background: oklch(0 0 0 / 0.82);
  backdrop-filter: blur(6px);
}

.bbi-lightbox__bar {
  flex: 0 0 auto;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
}

.bbi-lightbox__actions {
  margin-left: auto;
  max-width: 100%;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.bbi-lb-nav {
  display: inline-flex;
  align-items: center;
  height: 38px;
  padding: 0 4px;
  gap: 2px;
  border: 1px solid oklch(1 0 0 / 0.18);
  border-radius: var(--bbi-radius-pill);
  background: oklch(1 0 0 / 0.1);
  color: oklch(1 0 0 / 0.92);
  flex-shrink: 0;
}

.bbi-lb-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: inherit;
  font-size: 15px;
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}

.bbi-lb-nav-btn:hover:not(:disabled) {
  background: oklch(1 0 0 / 0.16);
}

.bbi-lb-nav-btn:disabled {
  opacity: 0.32;
  cursor: default;
}

.bbi-lb-nav-icon.is-prev {
  transform: rotate(90deg);
}

.bbi-lb-nav-icon.is-next {
  transform: rotate(-90deg);
}

.bbi-lb-counter {
  padding: 0 4px;
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: oklch(1 0 0 / 0.88);
  user-select: none;
  white-space: nowrap;
}

.bbi-lb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid oklch(1 0 0 / 0.18);
  border-radius: var(--bbi-radius-pill);
  background: oklch(1 0 0 / 0.1);
  color: oklch(1 0 0 / 0.92);
  font-size: 18px;
  cursor: pointer;
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease);
}

.bbi-lb-btn:hover {
  background: oklch(1 0 0 / 0.2);
  border-color: oklch(1 0 0 / 0.4);
}

.bbi-lb-btn--danger:hover {
  background: var(--bbi-danger);
  border-color: var(--bbi-danger);
  color: #fff;
}

.bbi-lb-btn--fav {
  color: #f6c453;
  border-color: oklch(0.84 0.14 85 / 0.55);
  background: oklch(0.84 0.14 85 / 0.16);
}

/* 响应式规则必须放在默认样式之后，避免被后置的 .bbi-lb-btn 声明覆盖；
   精算手机窄屏尺寸让 6 钮 + 页码稳定单行收齐，同时配合 flex-wrap 在超极端字号/分屏下绝不挤出屏外。 */
@media (max-width: 540px) {
  .bbi-lightbox {
    padding: calc(10px + env(safe-area-inset-top, 0px)) 10px calc(10px + env(safe-area-inset-bottom, 0px));
    gap: 10px;
  }
  .bbi-lightbox__bar {
    gap: 6px;
  }
  .bbi-lightbox__actions {
    gap: 5px;
  }
  .bbi-lb-btn {
    width: 32px;
    height: 32px;
    font-size: 16px;
  }
  .bbi-lb-nav {
    height: 32px;
    padding: 0 2px;
    gap: 0;
  }
  .bbi-lb-nav-btn {
    width: 24px;
    height: 24px;
    font-size: 13px;
  }
  .bbi-lb-counter {
    font-size: 11.5px;
    padding: 0 2px;
  }
}

@media (max-width: 365px) {
  .bbi-lightbox__actions {
    gap: 4px;
  }
  .bbi-lb-btn {
    width: 30px;
    height: 30px;
    font-size: 15px;
  }
  .bbi-lb-nav {
    height: 30px;
  }
  .bbi-lb-nav-btn {
    width: 22px;
    height: 22px;
  }
  .bbi-lb-counter {
    font-size: 11px;
    padding: 0 1px;
  }
}

/* 居中不用 justify-content/align-items:center:放大后图片比容器宽时,flex 居中
   会把左/上两侧的溢出挤出滚动可达区(移动端「只能上下滚」的元凶)。
   改用图片自身 margin:auto——小时居中,大时自动边距归零、起点对齐,四向皆可滚。 */
.bbi-lightbox__stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: auto;
}

.bbi-lightbox__img {
  display: block;
  margin: auto;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--bbi-radius-sm);
  cursor: zoom-in;
  /* 抵消 ST 的 body{touch-action:none}(css/mobile-styles.css:251):
     它会干扰部分引擎的长按保存判定,也会挡住放大后的触屏原生滚动。见 <script> 顶部注释。 */
  touch-action: auto;
}

/* 原始尺寸:超出部分由 __stage 滚动(触屏)/ 鼠标拖拽查看 */
.bbi-lightbox__img[data-zoomed='1'] {
  max-width: none;
  max-height: none;
  cursor: grab;
}

.bbi-lightbox__img[data-zoomed='1']:active {
  cursor: grabbing;
}

/* 放大态找回细滚动条(base.css 在 .bbi-root 内全局隐藏了滚动条),
   给个「现在看到哪了」的位置感 */
.bbi-lightbox__stage[data-zoomed='1'] {
  scrollbar-width: thin;
  scrollbar-color: oklch(1 0 0 / 0.3) transparent;
}

.bbi-lightbox__stage[data-zoomed='1']::-webkit-scrollbar {
  width: 6px;
  height: 6px;
  display: block;
}

.bbi-lightbox__stage[data-zoomed='1']::-webkit-scrollbar-thumb {
  background: oklch(1 0 0 / 0.25);
  border-radius: 3px;
}

.bbi-lightbox__prompt {
  flex: 0 0 auto;
  max-height: 22%;
  overflow-y: auto;
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--bbi-radius-sm);
  background: oklch(1 0 0 / 0.08);
  color: oklch(1 0 0 / 0.85);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  /* 提示词要可选中复制,故此处不禁用选择 */
  user-select: text;
}
</style>
