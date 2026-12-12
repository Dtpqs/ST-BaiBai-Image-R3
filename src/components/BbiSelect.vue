<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import { modalHost } from '@/state/ui';
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';

/**
 * 自绘下拉选择(替代原生 <select>):触发器与弹出菜单都跟随 --bbi-* 主题,
 * 选项可带图标;与设置页的 bbi-select-row 行布局配套。
 *
 * 菜单 Teleport 到 modalHost(.bbi-root 直接子级),用视口级 fixed 定位。
 *
 * 【关键定位约束】
 * 1. 朝向定位一律用 `top` 像素坐标(不再用 `bottom: window.innerHeight - rect.top`),
 *    因为移动端地址栏/输入法收放或 CSS transform 包含块会让 `window.innerHeight` 与
 *    实际 fixed 包含块高度不一致,导致列表最底部的向上翻转菜单直接飞到屏幕外看不见!
 *    用 `top = Math.max(VIEWPORT_MARGIN, rect.top - actualMenuH - MENU_GAP)` 只依赖真实测得的 `rect.top`,
 *    无论在 PC 还是手机任何位置都 100% 紧贴按钮正上方!
 * 2. 外部滚动时实时重算坐标跟随(而非一滚就关掉菜单),彻底消除底部边缘轻微滚动/焦点重排误关菜单。
 */
const props = defineProps<{
  modelValue: string;
  options: { value: string; label: string; icon?: string }[];
  /** 无障碍名称(行标题是纯文本 span,与控件无 label 关联,靠它补上) */
  ariaLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>();

const open = ref(false);
const trigger = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const menuStyle = ref<Record<string, string>>({});
/** 键盘/悬停高亮项索引 */
const activeIndex = ref(0);

const current = computed(() => props.options.find(o => o.value === props.modelValue) ?? null);

const MENU_GAP = 4;
const MENU_MAX_HEIGHT = 240;
const VIEWPORT_MARGIN = 8;

function updateMenuPosition() {
  const el = trigger.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  // 若触发器已被折叠隐藏(宽高为 0),直接收起菜单
  if (rect.width === 0 && rect.height === 0) {
    closeMenu();
    return;
  }
  const vHeight = document.documentElement.clientHeight || window.innerHeight;
  const vWidth = document.documentElement.clientWidth || window.innerWidth;

  const estimated = Math.min(MENU_MAX_HEIGHT, props.options.length * 34 + 10);
  const below = vHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
  const above = rect.top - MENU_GAP - VIEWPORT_MARGIN;
  const upward = below < estimated && above > below;

  const maxH = Math.max(96, Math.min(MENU_MAX_HEIGHT, upward ? above : below));
  const measuredH = menu.value?.offsetHeight ?? 0;
  const menuH = measuredH > 0 ? Math.min(measuredH, maxH) : Math.min(estimated, maxH);
  const topPx = upward
    ? Math.max(VIEWPORT_MARGIN, rect.top - menuH - MENU_GAP)
    : Math.min(vHeight - VIEWPORT_MARGIN - 44, rect.bottom + MENU_GAP);

  const widthPx = Math.max(110, rect.width);
  const safeLeft = Math.max(
    VIEWPORT_MARGIN,
    Math.min(rect.left, vWidth - widthPx - VIEWPORT_MARGIN),
  );

  menuStyle.value = {
    left: `${Math.round(safeLeft)}px`,
    top: `${Math.round(topPx)}px`,
    bottom: 'auto',
    width: `${Math.round(widthPx)}px`,
    maxHeight: `${Math.round(maxH)}px`,
  };
}

function openMenu() {
  if (props.disabled) return;
  const el = trigger.value;
  if (!el || open.value) return;
  updateMenuPosition();
  activeIndex.value = Math.max(
    0,
    props.options.findIndex(o => o.value === props.modelValue),
  );
  open.value = true;
  void nextTick(() => {
    if (open.value) updateMenuPosition();
  });
  document.addEventListener('pointerdown', onDocPointerdown, true);
  document.addEventListener('keydown', onDocKeydown, true);
  document.addEventListener('scroll', onDocScroll, true);
  window.addEventListener('resize', updateMenuPosition);
}

function closeMenu(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', onDocPointerdown, true);
  document.removeEventListener('keydown', onDocKeydown, true);
  document.removeEventListener('scroll', onDocScroll, true);
  window.removeEventListener('resize', updateMenuPosition);
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
}

function onDocScroll(event: Event) {
  if (menu.value && (event.target === menu.value || event.composedPath().includes(menu.value))) {
    return;
  }
  // 外部容器滚动时实时更新位置跟随，不再粗暴秒关导致底部条目点不开
  updateMenuPosition();
}

function toggle() {
  if (open.value) closeMenu(true);
  else openMenu();
}

function pick(option: { value: string }) {
  emit('update:modelValue', option.value);
  closeMenu(true);
}

function onDocPointerdown(event: PointerEvent) {
  const path = event.composedPath();
  if (trigger.value && path.includes(trigger.value)) return;
  if (menu.value && path.includes(menu.value)) return;
  closeMenu();
}

function scrollActiveIntoView() {
  menu.value
    ?.querySelectorAll('.bbi-select-option')
    [activeIndex.value]?.scrollIntoView({ block: 'nearest' });
}

function onDocKeydown(event: KeyboardEvent) {
  if (!open.value) return;
  const count = props.options.length;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    activeIndex.value = (activeIndex.value + delta + count) % count;
    scrollActiveIntoView();
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    activeIndex.value = event.key === 'Home' ? 0 : count - 1;
    scrollActiveIntoView();
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const option = props.options[activeIndex.value];
    if (option) pick(option);
  }
}

/** 原生 select 习惯:收起态按 ↑/↓ 直接展开 */
function onTriggerKeydown(event: KeyboardEvent) {
  if (open.value) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    openMenu();
  }
}

onBeforeUnmount(() => closeMenu());
</script>

<template>
  <!-- 根类名不能叫 bbi-select:base.css 里那个类是给美化原生 <select> 用的 -->
  <div class="bbi-select-box" :class="{ 'is-compact': compact }">
    <button
      ref="trigger"
      class="bbi-select-trigger"
      :class="{ 'is-compact': compact, 'is-active': active }"
      type="button"
      :disabled="disabled"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="ariaLabel"
      @click.stop="toggle"
      @keydown="onTriggerKeydown"
    >
      <span class="bbi-select-current">
        <Icon v-if="current?.icon" :name="current.icon" :size="14" />
        <span class="bbi-select-label">{{ current?.label ?? modelValue }}</span>
      </span>
      <Icon name="chevron" class="bbi-select-caret" :class="{ 'is-open': open }" :size="12" />
    </button>

    <Teleport :to="modalHost" :disabled="!modalHost">
      <ul
        v-if="open"
        ref="menu"
        class="bbi-select-menu"
        role="listbox"
        :style="menuStyle"
        @click.stop
      >
        <li
          v-for="(option, i) in options"
          :key="option.value"
          class="bbi-select-option"
          :class="{ 'is-active': i === activeIndex, 'is-selected': option.value === modelValue }"
          role="option"
          :aria-selected="option.value === modelValue"
          @mouseenter="activeIndex = i"
          @pointerdown.prevent
          @click.stop="pick(option)"
        >
          <Icon v-if="option.icon" :name="option.icon" :size="14" />
          <span class="bbi-select-option-label">{{ option.label }}</span>
          <Icon
            v-if="option.value === modelValue"
            name="check"
            class="bbi-select-check"
            :size="13"
          />
        </li>
      </ul>
    </Teleport>
  </div>
</template>

<style scoped>
.bbi-select-box {
  width: 180px;
  flex: none;
  min-width: 0;
}
.bbi-select-box.is-compact {
  width: auto;
}
.bbi-select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  line-height: 1.5;
  cursor: pointer;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.bbi-select-trigger.is-compact {
  height: 30px;
  padding: 0 9px;
  font-size: 12px;
  line-height: 1.3;
}
.bbi-select-trigger.is-active {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 7%, var(--bbi-surface));
}
.bbi-select-trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.bbi-select-trigger:hover {
  background: var(--bbi-surface-2);
}
.bbi-select-trigger:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 1px;
}
.bbi-select-current {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bbi-select-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bbi-select-caret {
  flex: none;
  color: var(--bbi-ink-soft);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}
.bbi-select-caret.is-open {
  transform: rotate(180deg);
}

/* 菜单 Teleport 到 modalHost(scoped 样式在同 shadow root 内照常生效) */
.bbi-select-menu {
  position: fixed;
  z-index: 10060;
  margin: 0;
  padding: 4px;
  list-style: none;
  overflow-y: auto;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  box-shadow: var(--bbi-shadow);
}
.bbi-select-option {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: var(--bbi-radius-sm);
  font-size: 13px;
  color: var(--bbi-ink);
  cursor: pointer;
}
.bbi-select-option.is-active {
  background: var(--bbi-surface-2);
}
.bbi-select-option.is-selected {
  color: var(--bbi-accent);
  font-weight: 600;
}
.bbi-select-option-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bbi-select-check {
  flex: none;
  color: var(--bbi-accent);
}
</style>
