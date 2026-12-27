<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  directorModeLabel,
  listDirectorModeOptions,
  type DirectorModeOption,
} from '@/autoTag/directorModes';
import Icon from '@/components/Icon.vue';
import {
  effectivePropCardMode,
  ensureDirectorPresets,
  setActiveDirectorMode,
  settings,
  type PropCardMode,
} from '@/state/settings';
import { modalHost, ui } from '@/state/ui';

const emit = defineEmits<{ (e: 'create-mode'): void }>();

const open = ref(false);
const trigger = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const menuStyle = ref<Record<string, string>>({});

const dp = computed(() => ensureDirectorPresets());
const options = computed<DirectorModeOption[]>(() => listDirectorModeOptions(dp.value));
const activeId = computed(() => dp.value.activeModeId || 'default');
const currentLabel = computed(() => directorModeLabel(dp.value, activeId.value));
const isNaiBackend = computed(() => settings.defaultBackend === 'nai');
const propCardMode = computed<PropCardMode>(() => effectivePropCardMode());
const propCardActiveNow = computed(() => propCardMode.value !== 'off');
const propCardStateLabel = computed(() => (propCardMode.value === 'always' ? '开启' : '关闭'));

function cyclePropCardMode() {
  const next: PropCardMode = propCardMode.value === 'off' ? 'always' : 'off';
  settings.autoTag.propCardMode = next;
  settings.autoTag.propCardEnabled = next !== 'off';
}

const MENU_GAP = 6;
const MENU_MAX_HEIGHT = 360;
const VIEWPORT_MARGIN = 10;

function openMenu() {
  const el = trigger.value;
  if (!el || open.value) return;
  const rect = el.getBoundingClientRect();
  const minW = Math.max(196, rect.width);
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN, rect.left),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - minW - VIEWPORT_MARGIN),
  );
  const below = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
  menuStyle.value = {
    left: `${left}px`,
    minWidth: `${minW}px`,
    maxWidth: '280px',
    maxHeight: `${Math.max(140, Math.min(MENU_MAX_HEIGHT, below))}px`,
    top: `${rect.bottom + MENU_GAP}px`,
  };
  open.value = true;
  document.addEventListener('mousedown', onDocMousedown, true);
  document.addEventListener('keydown', onDocKeydown, true);
  document.addEventListener('scroll', closeOnViewport, true);
  window.addEventListener('resize', closeOnViewport);
}

function closeMenu(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('mousedown', onDocMousedown, true);
  document.removeEventListener('keydown', onDocKeydown, true);
  document.removeEventListener('scroll', closeOnViewport, true);
  window.removeEventListener('resize', closeOnViewport);
  if (restoreFocus) trigger.value?.focus();
}

function closeOnViewport(event?: Event) {
  // 允许下拉菜单内部滑动浏览超出的导演模式，只有外部页面滚动或窗口缩放才收起菜单
  if (event && menu.value && (event.target === menu.value || event.composedPath().includes(menu.value))) {
    return;
  }
  closeMenu();
}

function toggle() {
  if (open.value) closeMenu(true);
  else openMenu();
}

function pickMode(id: string) {
  setActiveDirectorMode(id);
  closeMenu(true);
}

function onAddMode() {
  closeMenu();
  emit('create-mode');
}

function onOpenDirectorSettings() {
  closeMenu();
  ui.activePage = 'settings';
}

function onDocMousedown(event: MouseEvent) {
  const path = event.composedPath();
  if (trigger.value && path.includes(trigger.value)) return;
  if (menu.value && path.includes(menu.value)) return;
  closeMenu();
}

function onDocKeydown(event: KeyboardEvent) {
  if (!open.value) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  }
}

onBeforeUnmount(() => closeMenu());
</script>

<template>
  <div class="dm-capsule-wrap">
    <button
      ref="trigger"
      class="dm-capsule"
      :class="{ 'is-open': open, 'is-muted': !isNaiBackend }"
      type="button"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :title="
        isNaiBackend
          ? `当前导演模式：${currentLabel}（点击展开切换或新增模式）`
          : `当前导演模式：${currentLabel}（切到 NovelAI 出图时生效）`
      "
      @click="toggle"
    >
      <Icon name="sparkles" class="dm-capsule-icon" :size="13" />
      <span class="dm-capsule-prefix">导演</span>
      <span class="dm-capsule-label">{{ currentLabel }}</span>
      <Icon
        v-if="propCardActiveNow"
        name="card-shell"
        class="dm-capsule-prop-badge"
        :size="12"
        :title="`叠加剧情道具卡：${propCardStateLabel}`"
      />
      <Icon name="chevron" class="dm-capsule-caret" :class="{ 'is-open': open }" :size="12" />
    </button>

    <Teleport :to="modalHost" :disabled="!modalHost">
      <div v-if="open" ref="menu" class="dm-menu" :style="menuStyle" role="listbox" aria-label="切换导演模式">
        <div class="dm-menu-sec-label">选择导演模式</div>
        <div class="dm-menu-pills">
          <button
            v-for="opt in options"
            :key="opt.id"
            class="dm-pill-item"
            :class="{ 'is-active': opt.id === activeId }"
            type="button"
            role="option"
            :aria-selected="opt.id === activeId"
            @click="pickMode(opt.id)"
          >
            <span class="dm-pill-dot" aria-hidden="true"></span>
            <span class="dm-pill-name">{{ opt.label }}</span>
            <span v-if="opt.isCustomEdited && opt.builtin" class="dm-pill-tag">已改</span>
            <span v-else-if="!opt.builtin" class="dm-pill-tag">自定义</span>
            <Icon v-if="opt.id === activeId" name="check" class="dm-pill-check" :size="13" />
          </button>
        </div>

        <div class="dm-menu-divider"></div>

        <button
          class="dm-prop-toggle"
          :class="{ 'is-on': propCardActiveNow }"
          type="button"
          :title="`点击切换开启或关闭剧情道具卡（当前：${propCardStateLabel}）`"
          @click="cyclePropCardMode"
        >
          <Icon name="card-shell" :size="13" class="dm-prop-icon" />
          <span class="dm-prop-text">叠加剧情道具卡</span>
          <span class="dm-prop-state">{{ propCardStateLabel }}</span>
        </button>

        <div class="dm-menu-divider"></div>

        <div class="dm-menu-actions">
          <button class="dm-action-btn is-primary" type="button" @click="onAddMode">
            <Icon name="plus" :size="13" />
            <span>添加自定义模式…</span>
          </button>
          <button
            v-if="ui.activePage !== 'settings'"
            class="dm-action-btn"
            type="button"
            @click="onOpenDirectorSettings"
          >
            <Icon name="edit" :size="13" />
            <span>去设置页编辑导演模式</span>
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.dm-capsule-wrap {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
}

.dm-capsule {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px 0 10px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  min-width: 0;
  max-width: min(210px, 100%);
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}

.dm-capsule:hover,
.dm-capsule.is-open {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.dm-capsule.is-muted {
  opacity: 0.78;
}

.dm-capsule:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 2px;
}

.dm-capsule-icon {
  color: var(--bbi-accent);
  flex: none;
}

.dm-capsule-prop-badge {
  color: var(--bbi-accent);
  flex: none;
  opacity: 0.9;
}

.dm-prop-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease), color var(--bbi-dur) var(--bbi-ease);
}

.dm-prop-toggle:hover {
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
}

.dm-prop-toggle.is-on {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.dm-prop-icon {
  flex: none;
}

.dm-prop-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-prop-state {
  flex: none;
  font-size: 11px;
  padding: 1px 7px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-muted);
}

.dm-prop-toggle.is-on .dm-prop-state {
  background: var(--bbi-surface);
  color: var(--bbi-accent);
}

.dm-capsule-prefix {
  font-weight: 500;
  color: var(--bbi-ink-muted);
  font-size: 11.5px;
  flex: none;
}

.dm-capsule:hover .dm-capsule-prefix,
.dm-capsule.is-open .dm-capsule-prefix {
  color: var(--bbi-accent);
}

.dm-capsule-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-capsule-caret {
  flex: none;
  color: var(--bbi-ink-soft);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}

.dm-capsule-caret.is-open {
  transform: rotate(180deg);
  color: var(--bbi-accent);
}

/* 弹出下拉面板（Teleport 到 modalHost，共享 shadow root 主题令牌） */
.dm-menu {
  position: fixed;
  z-index: 10003;
  display: flex;
  flex-direction: column;
  padding: 8px;
  overflow-y: auto;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius);
  box-shadow: var(--bbi-shadow);
}

.dm-menu-sec-label {
  padding: 2px 8px 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--bbi-ink-muted);
}

.dm-menu-pills {
  display: flex;
  flex-direction: column;
  gap: 3px;
  /* 最多展示 5 个模式行（约 5 × 34px + 4 × 3px = 182px），超出后内部顺滑滑动，绝不挤压底部按钮 */
  max-height: 184px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
}

.dm-pill-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}

.dm-pill-item:hover {
  background: var(--bbi-surface-2);
}

.dm-pill-item.is-active {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.dm-pill-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--bbi-line-strong);
}

.dm-pill-item.is-active .dm-pill-dot {
  background: var(--bbi-accent);
}

.dm-pill-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-pill-tag {
  flex: none;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-muted);
}

.dm-pill-item.is-active .dm-pill-tag {
  background: var(--bbi-surface);
  color: var(--bbi-accent);
}

.dm-pill-check {
  flex: none;
  color: var(--bbi-accent);
}

.dm-menu-divider {
  height: 1px;
  margin: 6px 2px;
  background: var(--bbi-line);
}

.dm-menu-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dm-action-btn {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}

.dm-action-btn:hover {
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
}

.dm-action-btn.is-primary {
  color: var(--bbi-accent);
  font-weight: 600;
}

.dm-action-btn.is-primary:hover {
  background: var(--bbi-accent-soft);
}

@media (max-width: 640px) {
  .dm-capsule-prefix {
    display: none;
  }
  .dm-capsule {
    max-width: min(148px, 100%);
    height: 30px;
    padding: 0 9px;
    font-size: 12px;
  }
}
</style>
