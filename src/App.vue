<script setup lang="ts">
import DirectorModeCapsule from '@/components/DirectorModeCapsule.vue';
import DirectorModeEditorModal from '@/components/DirectorModeEditorModal.vue';
import FloatingOrb from '@/components/FloatingOrb.vue';
import Icon from '@/components/Icon.vue';
import NavBar from '@/components/NavBar.vue';
import QueueFloatBar from '@/components/QueueFloatBar.vue';
import SelectionPreviewOrb from '@/components/SelectionPreviewOrb.vue';
import { getPage } from '@/pages/registry';
import { ensureSelectDrawSettings } from '@/state/settings';
import { closePanel, lastOpenedAt, modalHost, THEMES, ui, type ThemeName } from '@/state/ui';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

const showSelectionOrb = computed(() => ensureSelectDrawSettings().showOrb);

const createDirectorModalOpen = ref(false);
function openCreateDirectorModal() {
  createDirectorModalOpen.value = true;
}

// 题首主题选择菜单：点击展开全部已注册主题自由点选，不再单向轮换
const currentTheme = computed(
  () => THEMES.find(t => t.value === ui.theme) ?? THEMES[0],
);
const themeMenuOpen = ref(false);
const themeBtnRef = ref<HTMLElement | null>(null);
const themeMenuRef = ref<HTMLElement | null>(null);
const themeMenuStyle = ref<Record<string, string>>({});

function updateThemeMenuPosition() {
  const el = themeBtnRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const vWidth = document.documentElement.clientWidth || window.innerWidth;
  const menuW = 136;
  const left = Math.max(8, Math.min(rect.right - menuW, vWidth - menuW - 8));
  themeMenuStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(rect.bottom + 6)}px`,
    width: `${menuW}px`,
  };
}

function onThemeDocPointerdown(e: PointerEvent) {
  const path = e.composedPath();
  if (themeBtnRef.value && path.includes(themeBtnRef.value)) return;
  if (themeMenuRef.value && path.includes(themeMenuRef.value)) return;
  closeThemeMenu();
}

function onThemeDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeThemeMenu();
  }
}

function openThemeMenu() {
  updateThemeMenuPosition();
  themeMenuOpen.value = true;
  document.addEventListener('pointerdown', onThemeDocPointerdown, true);
  document.addEventListener('keydown', onThemeDocKeydown, true);
  window.addEventListener('resize', updateThemeMenuPosition);
}

function closeThemeMenu() {
  if (!themeMenuOpen.value) return;
  themeMenuOpen.value = false;
  document.removeEventListener('pointerdown', onThemeDocPointerdown, true);
  document.removeEventListener('keydown', onThemeDocKeydown, true);
  window.removeEventListener('resize', updateThemeMenuPosition);
}

function toggleThemeMenu() {
  if (themeMenuOpen.value) closeThemeMenu();
  else openThemeMenu();
}

function pickTheme(value: ThemeName) {
  ui.theme = value;
  closeThemeMenu();
}

watch(
  () => ui.open,
  open => {
    if (!open) closeThemeMenu();
  },
);

// 是否窄屏(移动端):用于 nav 'auto' 的方向判定 + 抽屉手势开关。
// matchMedia 变化 Vue 不会自动追踪,用 ref 桥接成响应式。
const isNarrow = window.matchMedia('(max-width: 640px)');
const narrowFlag = ref(isNarrow.matches);
const onMq = (e: MediaQueryListEvent) => (narrowFlag.value = e.matches);

// 真实底色明暗探测（用于「跟随酒馆」模式下自动区分深色/浅色酒馆皮肤，驱动无底框挂件状态字配色）
const rootRef = ref<HTMLElement | null>(null);
const detectedStTone = ref<'dark' | 'light'>('dark');

function parseCssLuminance(raw: string): { lum: number; alpha: number } | null {
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  let alpha = 1;
  if (m[4]) {
    alpha = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return { lum: 0.299 * r + 0.587 * g + 0.114 * b, alpha: Number.isFinite(alpha) ? alpha : 1 };
}

function refreshStTone(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    // 1. 优先读插件根节点或酒馆 body 的实算文字色（浅色酒馆主文字为暗色，深色酒馆主文字为亮色）
    const rootEl = rootRef.value;
    const inkSample = rootEl ? getComputedStyle(rootEl).color : getComputedStyle(document.body).color;
    const inkParsed = parseCssLuminance(inkSample);
    if (inkParsed && inkParsed.alpha > 0.2) {
      detectedStTone.value = inkParsed.lum < 135 ? 'light' : 'dark';
      return;
    }
    // 2. 兜底读酒馆聊天区或 body 的不透明背景色
    const bgEl = document.getElementById('chat') || document.body;
    const bgParsed = parseCssLuminance(getComputedStyle(bgEl).backgroundColor);
    if (bgParsed && bgParsed.alpha > 0.2) {
      detectedStTone.value = bgParsed.lum >= 145 ? 'light' : 'dark';
    }
  } catch {
    detectedStTone.value = 'dark';
  }
}

const surfaceTone = computed<'dark' | 'light'>(() => {
  if (ui.theme === 'day' || ui.theme === 'pastel' || ui.theme === 'green') return 'light';
  if (ui.theme === 'night') return 'dark';
  return detectedStTone.value;
});

let stToneObserver: MutationObserver | null = null;

watch(
  () => ui.theme,
  () => {
    void nextTick(() => refreshStTone());
  },
);

onMounted(() => {
  isNarrow.addEventListener('change', onMq);
  void nextTick(() => refreshStTone());
  if (typeof MutationObserver !== 'undefined') {
    stToneObserver = new MutationObserver(() => refreshStTone());
    stToneObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    if (document.body) {
      stToneObserver.observe(document.body, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    }
  }
});
onUnmounted(() => {
  closeThemeMenu();
  isNarrow.removeEventListener('change', onMq);
  stToneObserver?.disconnect();
  stToneObserver = null;
});

const navPlacement = computed<'top' | 'bottom'>(() => {
  if (ui.navPosition === 'top') return 'top';
  if (ui.navPosition === 'bottom') return 'bottom';
  return narrowFlag.value ? 'bottom' : 'top';
});

const current = computed(() => getPage(ui.activePage));

// —— 遮罩点击关闭:仅当按下与松开都在遮罩本身。
// 避免:1) 移动端打开手势的合成 click 穿透秒关;2) 窗内按下拖到窗外误关。
let pressedOnOverlay = false;

function onOverlayPointerDown(e: PointerEvent) {
  pressedOnOverlay = e.target === e.currentTarget;
}

function onOverlayClick(e: MouseEvent) {
  const justOpened = performance.now() - lastOpenedAt < 350;
  if (!justOpened && pressedOnOverlay && e.target === e.currentTarget) closePanel();
  pressedOnOverlay = false;
}

// —— 移动端:下滑关闭抽屉 ——
const dragY = ref(0); // 当前下拉位移(px)
const dragging = ref(false);
let startY = 0;
let activePointer: number | null = null;
const CLOSE_THRESHOLD = 110; // 超过此位移松手即关闭

function onHandleDown(e: PointerEvent) {
  if (!narrowFlag.value) return;
  activePointer = e.pointerId;
  startY = e.clientY;
  dragging.value = true;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onHandleMove(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  // 只跟随向下的位移
  dragY.value = Math.max(0, e.clientY - startY);
}

function onHandleUp(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;
  if (dragY.value > CLOSE_THRESHOLD) {
    closePanel();
  }
  dragY.value = 0;
}

// 抽屉跟手样式:拖动时禁用过渡,松手时回弹有过渡
const windowStyle = computed(() => {
  if (!narrowFlag.value || dragY.value === 0) return undefined;
  return {
    transform: `translateY(${dragY.value}px)`,
    transition: dragging.value ? 'none' : undefined,
  };
});
</script>

<template>
  <div ref="rootRef" class="bbi-root" :data-theme="ui.theme" :data-tone="surfaceTone">
    <!-- 弹窗 Teleport 宿主:.bbi-root 直接子级,在 .bbi-body 滚动容器之外。
         各页弹窗 Teleport 到此,避开 iOS「可滚动祖先内 fixed 后代定位错乱」(详见 state/ui.ts)。 -->
    <div ref="modalHost"></div>
    <SelectionPreviewOrb v-if="showSelectionOrb" />
    <!-- 队列状态浮条:空闲零占位,有任务时柔和浮现,支持成套换皮与自定义皮肤 -->
    <QueueFloatBar />
    <!-- 悬浮球:留在 shadow 内才能用 --bbi-* 主题变量;自身 position:fixed 贴边,不受 host 影响 -->
    <FloatingOrb v-if="ui.showOrb" />
    <Transition name="bbi-fade">
      <div
        v-if="ui.open"
        class="bbi-overlay"
        @pointerdown="onOverlayPointerDown"
        @click="onOverlayClick"
        @keydown.esc="closePanel"
        tabindex="-1"
      >
        <!-- 窗口常驻于遮罩内(不独立 v-if、不嵌套 Transition):
             嵌套 Transition 在父子 v-if 同时翻转时,子的 leave 不会触发(实测窗口直接随父被移除,
             无任何动画)。改由遮罩 Transition 的 class 作后代选择器驱动窗口的进出场动画
             (见 <style> 里 .bbi-fade-enter-from/.bbi-fade-leave-to 下的 .bbi-window)。 -->
        <div
          class="bbi-window"
          :class="{ 'is-studio': current.id === 'studio' }"
          :style="windowStyle"
          role="dialog"
          aria-modal="true"
          aria-label="柏宝绘·二创冬雪版"
        >
            <!-- 移动端抓手:可下滑关闭 -->
            <div
              v-if="navPlacement !== 'top' || narrowFlag"
              class="bbi-grabber"
              @pointerdown="onHandleDown"
              @pointermove="onHandleMove"
              @pointerup="onHandleUp"
              @pointercancel="onHandleUp"
            >
              <span class="bbi-grabber-bar"></span>
            </div>

            <!-- 题首 -->
            <header class="bbi-head">
              <div class="bbi-head-brand">
                <span class="bbi-brand-name">柏宝绘·二创冬雪版</span>
                <DirectorModeCapsule @create-mode="openCreateDirectorModal" />
              </div>
              <div class="bbi-head-actions">
                <button
                  ref="themeBtnRef"
                  class="bbi-icon-btn"
                  :class="{ 'is-open': themeMenuOpen }"
                  type="button"
                  :title="`切换主题（当前：${currentTheme.label}）`"
                  aria-haspopup="menu"
                  :aria-expanded="themeMenuOpen"
                  @click.stop="toggleThemeMenu"
                >
                  <Icon :name="currentTheme.icon" />
                </button>
                <button class="bbi-icon-btn" type="button" title="关闭" @click="closePanel">
                  <Icon name="close" />
                </button>
              </div>
            </header>

            <NavBar v-if="navPlacement === 'top'" placement="top" :narrow="narrowFlag" />

            <main class="bbi-body" :class="{ 'is-studio-body': current.id === 'studio' }">
              <Transition name="bbi-page" mode="out-in">
                <component :is="current.component" :key="current.id" />
              </Transition>
            </main>

            <NavBar v-if="navPlacement === 'bottom'" placement="bottom" :narrow="narrowFlag" />
        </div>
      </div>
    </Transition>
    <DirectorModeEditorModal v-model:open="createDirectorModalOpen" mode-id="new" />

    <!-- 题首主题选择下拉菜单（Teleport 到 modalHost，确保高于主窗与移动端抽屉） -->
    <Teleport :to="modalHost" :disabled="!modalHost">
      <div
        v-if="themeMenuOpen"
        ref="themeMenuRef"
        class="bbi-theme-menu"
        role="menu"
        aria-label="选择界面主题"
        :style="themeMenuStyle"
        @click.stop
      >
        <button
          v-for="t in THEMES"
          :key="t.value"
          type="button"
          role="menuitemradio"
          class="bbi-theme-item"
          :class="{ 'is-on': ui.theme === t.value }"
          :aria-checked="ui.theme === t.value"
          @click="pickTheme(t.value)"
        >
          <Icon :name="t.icon" :size="14" class="bbi-theme-icon" />
          <span class="bbi-theme-label">{{ t.label }}</span>
          <Icon v-if="ui.theme === t.value" name="check" :size="13" class="bbi-theme-check" />
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* —— 移动端抓手:桌面隐藏 —— */
.bbi-grabber {
  display: none;
}

.bbi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px;
  flex: 0 0 auto;
}

.bbi-head-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.bbi-brand-name {
  font-weight: 600;
  font-size: 16px;
  letter-spacing: -0.01em;
  color: var(--bbi-ink);
  white-space: nowrap;
  flex: none;
}

.bbi-head-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}
.bbi-icon-btn {
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 15px;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.bbi-icon-btn:hover,
.bbi-icon-btn.is-open {
  color: var(--bbi-ink);
  background: var(--bbi-line-strong);
}
.bbi-icon-btn:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 2px;
}

.bbi-theme-menu {
  position: fixed;
  z-index: 10060;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  box-shadow: var(--bbi-shadow);
}

.bbi-theme-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}

.bbi-theme-item:hover {
  background: var(--bbi-surface-2);
}

.bbi-theme-item.is-on {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  font-weight: 600;
}

.bbi-theme-icon {
  flex: 0 0 auto;
}

.bbi-theme-label {
  flex: 1 1 auto;
  min-width: 0;
}

.bbi-theme-check {
  flex: 0 0 auto;
  color: var(--bbi-accent);
}

/* —— 过渡:遮罩淡入淡出,窗口靠遮罩的过渡 class 联动(见下) —— */
.bbi-fade-enter-active,
.bbi-fade-leave-active {
  transition: opacity var(--bbi-dur) var(--bbi-ease);
}
.bbi-fade-enter-from,
.bbi-fade-leave-to {
  opacity: 0;
}

/* 窗口进出场:由遮罩 Transition 的 class 作后代选择器驱动(窗口自身不再套 Transition——
   父子 v-if 同时翻转时子 Transition 的 leave 不触发,实测窗口会无动画直接被移除)。
   进出场两端同款 transform → 对称。PC 微升+略放大;移动端在 media query 里改成滑回底部。 */
.bbi-fade-enter-from .bbi-window,
.bbi-fade-leave-to .bbi-window {
  opacity: 0;
  transform: translateY(16px) scale(0.985);
}

.bbi-page-enter-active,
.bbi-page-leave-active {
  transition:
    opacity 0.13s var(--bbi-ease),
    transform 0.13s var(--bbi-ease);
}
.bbi-page-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.bbi-page-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

/* 窗口过渡:进出场(transform+opacity)与拖动回弹(transform)共用;
   拖动跟手时由内联 style 的 transition:none 覆盖,松手回弹再走这条。 */
.bbi-window {
  transition:
    transform var(--bbi-dur) var(--bbi-ease),
    opacity var(--bbi-dur) var(--bbi-ease),
    max-width var(--bbi-dur) var(--bbi-ease);
}

@media (min-width: 781px) {
  .bbi-window.is-studio {
    max-width: min(1140px, 94vw);
  }
}

.bbi-body.is-studio-body {
  overflow: hidden;
  padding: 0;
  display: flex;
  flex-direction: column;
}

/* ============ 移动端:抓手 + 抽屉上滑入场 ============ */
@media (max-width: 640px) {
  .bbi-grabber {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 26px;
    cursor: grab;
    touch-action: none;
  }
  .bbi-grabber-bar {
    width: 40px;
    height: 4px;
    border-radius: var(--bbi-radius-pill);
    background: var(--bbi-line-strong);
  }
  .bbi-head {
    padding: 4px 16px 12px;
  }
  /* 抽屉从底部滑入 / 滑回底部(纯位移,不淡透明) */
  .bbi-fade-enter-from .bbi-window,
  .bbi-fade-leave-to .bbi-window {
    opacity: 1;
    transform: translateY(100%) scale(1);
  }
  /* 遮罩离场延后淡出:让抽屉先滑回底部,背景殿后再撤,否则窗口随遮罩一起被拉透明,
     滑动过程看不见(窗口是遮罩子元素,父 opacity 会合成到子)。 */
  .bbi-fade-leave-active {
    transition: opacity 0.16s var(--bbi-ease) 0.18s;
  }
  /* 窗口滑回底部要走完整 --bbi-dur,不被上面遮罩的短时长牵连(各自 transition 独立,这里仅强调) */
}

@media (max-width: 420px) {
  .bbi-head {
    padding: 4px 12px 10px;
    gap: 6px;
  }
  .bbi-head-brand {
    gap: 6px;
  }
  .bbi-brand-name {
    font-size: 14.5px;
  }
  .bbi-head-actions {
    gap: 6px;
  }
  .bbi-icon-btn {
    width: 32px;
    height: 32px;
  }
}
</style>
