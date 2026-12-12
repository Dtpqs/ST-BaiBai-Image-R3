<script setup lang="ts">
import { cancelFloorTags, listActiveAutoTagTasks } from '@/autoTag/runner';
import BuiltinOrnament from '@/components/BuiltinOrnament.vue';
import CustomThemeStage from '@/components/CustomThemeStage.vue';
import Icon from '@/components/Icon.vue';
import { cancelAllActiveGen, cancelGen, listActiveGenItems } from '@/floor/genState';
import { activeRewriteCount } from '@/floor/promptRewriteStore';
import { activeTagPlanCount } from '@/floor/tagPlanState';
import { getContext } from '@/st/context';
import {
  BUILTIN_APPEARANCE_SUITES,
  isBuiltinAppearanceTheme,
  resolveFloorAppearance,
  type BuiltinAppearanceThemeId,
  type QueueBarPosition,
} from '@/state/appearanceThemes';
import {
  ensureAppearanceSettings,
  ensureBonusSettings,
  findCustomAppearancePack,
} from '@/state/settings';
import { openPanel } from '@/state/ui';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

/**
 * 队列状态浮条 —— 柏宝绘·二创冬雪版 v0.1.0 美化挂件。
 *
 * - 空闲时自动隐身零占位，有在途任务（写词 / 盲盒抽签 / 生图 / 排队 / 限流退避 / AI 重写）时柔和浮现；
 * - 全部完成时短暂闪过「已完成」约 1.8s 后收起；
 * - 支持与楼层折叠条成套换皮（内置 10 套高定 + 原版极简）以及导入自定义 HTML+CSS 主题包；
 * - 支持四向预设停靠 + 自由拖拽定位（本机 localStorage 记忆），点击可展开紧凑队列详情与单条/全部取消。
 */

const POS_KEY = 'bbi.queuebar.pos.v1';
const RESET_EVENT = 'bbi-queuebar-reset-pos';
const CLICK_SLOP = 6;

const appearance = computed(() => ensureAppearanceSettings());
const bonusCfg = computed(() => ensureBonusSettings());
const enabled = computed(() => appearance.value.queueBarEnabled);

const activeGens = computed(() => listActiveGenItems());
const activeAutoTags = computed(() => listActiveAutoTagTasks());
const rewriteCount = computed(() => activeTagPlanCount() + activeRewriteCount());

const runningGenCount = computed(() => activeGens.value.filter(i => i.phase === 'generating').length);
const queuedGenCount = computed(() => activeGens.value.filter(i => i.phase === 'queued').length);
const tagCount = computed(() => activeAutoTags.value.filter(i => i.kind === 'tag').length + rewriteCount.value);
const bonusPlanCount = computed(() => activeAutoTags.value.filter(i => i.kind === 'bonus').length);

const totalCount = computed(
  () => activeGens.value.length + activeAutoTags.value.length + rewriteCount.value,
);

const doneFlash = ref(false);
let doneTimer: ReturnType<typeof setTimeout> | null = null;
let prevTotal = 0;

/** 本轮生图进度追踪：记录从空闲→忙碌→再次空闲期间出现过的全部生图任务票据（key#token）。 */
const roundGenIds = ref<string[]>([]);

function syncRoundGenIds(): void {
  if (!activeGens.value.length) return;
  const known = new Set(roundGenIds.value);
  let changed = false;
  for (const item of activeGens.value) {
    const uid = `${item.key}#${item.token}`;
    if (!known.has(uid)) {
      known.add(uid);
      changed = true;
    }
  }
  if (changed) roundGenIds.value = [...known];
}

watch(activeGens, () => syncRoundGenIds(), { immediate: true });

/** 处于分部位队列随机时，每轮新任务稳定随机选一款挂件（尽量不与上一轮重复）；整套随机时则按当前楼层同步联动。 */
const rolledThemeId = ref<string>('');
const lastActiveFloorKey = ref<string>('');

const activeFloorKey = computed(() => {
  const gen = activeGens.value[0];
  if (gen?.key) {
    const parts = gen.key.split('|');
    if (parts.length >= 4) {
      const chatId = parts.slice(0, parts.length - 3).join('|');
      const msgId = parts[parts.length - 3];
      const swipeId = parts[parts.length - 2];
      return `${chatId}:${msgId}:${swipeId}`;
    }
  }
  const plan = activeAutoTags.value[0];
  if (plan) {
    const ctx = getContext();
    const chatId = ctx?.getCurrentChatId?.() ?? '';
    const msg = ctx?.chat?.[plan.floor] as { swipe_id?: number } | undefined;
    const swipeId = typeof msg?.swipe_id === 'number' ? msg.swipe_id : 0;
    return `${chatId}:${plan.floor}:${swipeId}`;
  }
  return '';
});

watch(
  activeFloorKey,
  k => {
    if (k) lastActiveFloorKey.value = k;
  },
  { immediate: true },
);

const isQueuePartRandom = computed(
  () =>
    appearance.value.random.enabled &&
    appearance.value.random.mode === 'parts' &&
    appearance.value.random.parts.queue,
);

const isSuiteRandom = computed(
  () => appearance.value.random.enabled && appearance.value.random.mode === 'suite',
);

function pickRandomQueueTheme(): string {
  const pool: string[] = [
    ...BUILTIN_APPEARANCE_SUITES.map(s => s.themeId),
    ...appearance.value.customPacks.filter(p => p.slot === 'queue').map(p => p.id),
  ];
  if (!pool.length) return 'pearl-ribbon';
  const candidates = pool.length > 1 ? pool.filter(id => id !== rolledThemeId.value) : pool;
  return candidates[Math.floor(Math.random() * candidates.length)] ?? pool[0];
}

watch(totalCount, next => {
  if (doneTimer) {
    clearTimeout(doneTimer);
    doneTimer = null;
  }
  if (next > 0) {
    if (prevTotal === 0) {
      roundGenIds.value = activeGens.value.map(g => `${g.key}#${g.token}`);
      if (isQueuePartRandom.value || (isSuiteRandom.value && !activeFloorKey.value)) {
        rolledThemeId.value = pickRandomQueueTheme();
      }
    }
    doneFlash.value = false;
  } else if (prevTotal > 0) {
    expanded.value = false;
    doneFlash.value = true;
    doneTimer = setTimeout(() => {
      doneFlash.value = false;
      roundGenIds.value = [];
      doneTimer = null;
    }, 1800);
  }
  prevTotal = next;
});

watch(
  isQueuePartRandom,
  isRand => {
    if (isRand && !rolledThemeId.value) {
      rolledThemeId.value = pickRandomQueueTheme();
    }
  },
  { immediate: true },
);

const visible = computed(() => enabled.value && (totalCount.value > 0 || doneFlash.value));

const queuePhase = computed<'running' | 'queued' | 'planning' | 'done'>(() => {
  if (totalCount.value === 0) return 'done';
  if (runningGenCount.value > 0) return 'running';
  if (queuedGenCount.value > 0) return 'queued';
  return 'planning';
});

const roundGenTotal = computed(() => roundGenIds.value.length);
const genDoneCount = computed(() => Math.max(0, roundGenTotal.value - activeGens.value.length));
const currentGenStep = computed(() =>
  roundGenTotal.value > 0 ? Math.min(roundGenTotal.value, genDoneCount.value + 1) : 0,
);

/** 右上角进度角标：多图生图显示 "1/3"、"2/3"，单图显示 "1"，纯写词规划期显示 "…"（多楼并写显示楼数）。 */
const progressBadge = computed(() => {
  if (totalCount.value === 0) return doneFlash.value ? '✓' : '';
  if (activeGens.value.length > 0) {
    return roundGenTotal.value > 1 ? `${currentGenStep.value}/${roundGenTotal.value}` : '1';
  }
  return totalCount.value > 1 ? String(totalCount.value) : '…';
});

const stateWord = computed(() => {
  if (totalCount.value === 0) return '已完成';
  if (activeGens.value.some(i => !!i.retry)) return '重试中';
  if (runningGenCount.value > 0) return '绘图中';
  if (queuedGenCount.value > 0) return '排队中';
  if (bonusPlanCount.value > 0) return '盲盒中';
  return '写词中';
});

const summaryLabel = computed(() => {
  if (totalCount.value === 0) return '本轮绘制已完成';
  const parts: string[] = [];
  if (runningGenCount.value > 0) parts.push(`绘制 ${runningGenCount.value}`);
  if (queuedGenCount.value > 0) parts.push(`排队 ${queuedGenCount.value}`);
  if (tagCount.value > 0) parts.push(`写词 ${tagCount.value}`);
  if (bonusPlanCount.value > 0) parts.push(`盲盒 ${bonusPlanCount.value}`);
  return parts.join(' · ') || `进行中 ${totalCount.value}`;
});

const firstDetail = computed(() => {
  const gen = activeGens.value[0];
  if (gen) {
    const floorText = gen.messageId >= 0 ? `#${gen.messageId}楼` : '生图';
    if (gen.retry) return `${floorText} 退避重试 ${gen.retry.attempt}/${gen.retry.max}`;
    if (gen.phase === 'queued') {
      return gen.queueAhead && gen.queueAhead > 0
        ? `${floorText} 前方 ${gen.queueAhead} 项`
        : `${floorText} 排队等待`;
    }
    return `${floorText} 正在出图`;
  }
  const plan = activeAutoTags.value[0];
  if (plan) {
    return plan.kind === 'bonus' ? `#${plan.floor}楼 盲盒抽签写词` : `#${plan.floor}楼 规划插图提示词`;
  }
  if (rewriteCount.value > 0) return `AI 重写提示词 (${rewriteCount.value})`;
  return '全部完成';
});

/* —— 挂件皮肤解析（整套楼层联动随机 / 分部位队列随机 / 固定设置） —— */
const effectiveQueueThemeId = computed(() => {
  if (isSuiteRandom.value) {
    const fKey = activeFloorKey.value || lastActiveFloorKey.value;
    if (fKey) {
      return resolveFloorAppearance(appearance.value, bonusCfg.value.boxTheme, fKey).queueThemeId;
    }
    return rolledThemeId.value || appearance.value.queueThemeId;
  }
  if (isQueuePartRandom.value && rolledThemeId.value) {
    return rolledThemeId.value;
  }
  return appearance.value.queueThemeId;
});
const customPack = computed(() => findCustomAppearancePack('queue', effectiveQueueThemeId.value));
const builtinSkinId = computed<BuiltinAppearanceThemeId>(() =>
  isBuiltinAppearanceTheme(effectiveQueueThemeId.value)
    ? effectiveQueueThemeId.value
    : 'pearl-ribbon',
);

const customTokens = computed(() => ({
  state: stateWord.value,
  label: summaryLabel.value,
  progress: progressBadge.value,
  doneCount: genDoneCount.value,
  roundTotal: roundGenTotal.value,
  running: runningGenCount.value + tagCount.value + bonusPlanCount.value,
  queued: queuedGenCount.value,
  total: totalCount.value,
  detail: firstDetail.value,
}));

const customStateAttrs = computed(() => ({
  'data-phase': queuePhase.value,
  'data-busy': totalCount.value > 0 ? '1' : '0',
}));

/* —— 展开详情面板 —— */
const expanded = ref(false);

interface DetailRow {
  id: string;
  label: string;
  sub: string;
  canCancel: boolean;
  cancel: () => void;
}

const detailRows = computed<DetailRow[]>(() => {
  const rows: DetailRow[] = [];
  for (const t of activeAutoTags.value) {
    rows.push({
      id: `plan:${t.id}`,
      label: t.kind === 'bonus' ? `第 ${t.floor} 楼 · 盲盒写词` : `第 ${t.floor} 楼 · 规划提示词`,
      sub: '副 API 请求中',
      canCancel: t.kind === 'tag',
      cancel: () => cancelFloorTags(t.floor),
    });
  }
  for (const g of activeGens.value) {
    const floorStr = g.messageId >= 0 ? `第 ${g.messageId} 楼 · 图 ${g.seq + 1}` : `槽位 ${g.seq + 1}`;
    let sub = g.phase === 'queued' ? '排队等待' : '绘制中';
    if (g.retry) sub = `限流重试 ${g.retry.attempt}/${g.retry.max}`;
    else if (g.phase === 'queued' && g.queueAhead && g.queueAhead > 0) sub = `前方 ${g.queueAhead} 项`;
    rows.push({
      id: `gen:${g.key}`,
      label: floorStr,
      sub,
      canCancel: true,
      cancel: () => cancelGen(g.key),
    });
  }
  return rows;
});

function cancelAllRunning(): void {
  cancelAllActiveGen();
  for (const t of activeAutoTags.value) {
    if (t.kind === 'tag') cancelFloorTags(t.floor);
  }
  expanded.value = false;
}

function openHistoryPage(): void {
  expanded.value = false;
  openPanel('history');
}

/* —— 自由拖拽 + 四向预设停靠 —— */
const rootRef = ref<HTMLElement | null>(null);
const dragging = ref(false);
const customPos = reactive<{ active: boolean; x: number; y: number }>({
  active: false,
  x: 0,
  y: 0,
});

function loadCustomPos(): void {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) {
      customPos.active = false;
      return;
    }
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      customPos.active = true;
      customPos.x = p.x;
      customPos.y = p.y;
    }
  } catch {
    customPos.active = false;
  }
}

function saveCustomPos(): void {
  try {
    if (customPos.active) {
      localStorage.setItem(POS_KEY, JSON.stringify({ x: customPos.x, y: customPos.y }));
    } else {
      localStorage.removeItem(POS_KEY);
    }
  } catch {
    /* ignore */
  }
}

function clampPos(): void {
  if (!customPos.active) return;
  const el = rootRef.value;
  const w = el ? el.offsetWidth : 220;
  const h = el ? el.offsetHeight : 44;
  customPos.x = Math.min(Math.max(8, customPos.x), Math.max(8, window.innerWidth - w - 8));
  customPos.y = Math.min(Math.max(8, customPos.y), Math.max(8, window.innerHeight - h - 8));
}

function handleResetPosEvent(): void {
  customPos.active = false;
  saveCustomPos();
}

let activePointer: number | null = null;
let startX = 0;
let startY = 0;
let grabDX = 0;
let grabDY = 0;
let moved = 0;

function onPillDown(e: PointerEvent): void {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const host = rootRef.value;
  if (!host) return;
  const rect = host.getBoundingClientRect();
  activePointer = e.pointerId;
  dragging.value = true;
  moved = 0;
  startX = e.clientX;
  startY = e.clientY;
  grabDX = e.clientX - rect.left;
  grabDY = e.clientY - rect.top;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onPillMove(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
  if (moved < CLICK_SLOP) return;
  customPos.active = true;
  customPos.x = e.clientX - grabDX;
  customPos.y = e.clientY - grabDY;
  clampPos();
}

function onPillUp(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;
  if (moved < CLICK_SLOP) {
    if (totalCount.value > 0) expanded.value = !expanded.value;
    return;
  }
  clampPos();
  saveCustomPos();
}

const dockPlacement = computed<QueueBarPosition>(() => appearance.value.queueBarPosition || 'top-right');

/** 判断抽屉向上还是向下展开，防止靠底边时撑出屏幕外。 */
const drawerOpensUp = computed(() => {
  if (customPos.active) {
    return customPos.y > window.innerHeight * 0.56;
  }
  return dockPlacement.value === 'bottom-right' || dockPlacement.value === 'bottom-center';
});

const hostStyle = computed<Record<string, string>>(() => {
  if (customPos.active) {
    return {
      left: `${customPos.x}px`,
      top: `${customPos.y}px`,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  }
  switch (dockPlacement.value) {
    case 'top-center':
      return { top: '12px', left: '50%', right: 'auto', bottom: 'auto', transform: 'translateX(-50%)' };
    case 'bottom-right':
      return { right: '14px', bottom: '76px', left: 'auto', top: 'auto', transform: 'none' };
    case 'bottom-center':
      return { bottom: '76px', left: '50%', right: 'auto', top: 'auto', transform: 'translateX(-50%)' };
    case 'top-right':
    default:
      return { top: '52px', right: '14px', left: 'auto', bottom: 'auto', transform: 'none' };
  }
});

// 预设停靠位置主动切换时清除旧的手动拖拽点，让用户立即看到切换效果
watch(
  () => appearance.value.queueBarPosition,
  () => {
    if (customPos.active) {
      customPos.active = false;
      saveCustomPos();
    }
  },
);

const onResize = () => clampPos();

onMounted(() => {
  loadCustomPos();
  clampPos();
  window.addEventListener('resize', onResize);
  window.addEventListener(RESET_EVENT, handleResetPosEvent);
});

onBeforeUnmount(() => {
  if (doneTimer) clearTimeout(doneTimer);
  window.removeEventListener('resize', onResize);
  window.removeEventListener(RESET_EVENT, handleResetPosEvent);
});
</script>

<template>
  <Transition name="bbi-qfloat">
    <div
      v-if="visible"
      ref="rootRef"
      class="bbi-qbar-wrap"
      :class="{ 'is-dragging': dragging, 'is-up': drawerOpensUp }"
      :style="hostStyle"
    >
      <!-- 自定义主题包渲染路径 -->
      <div
        v-if="customPack"
        class="bbi-qbar-trigger bbi-qbar-trigger--custom"
        role="button"
        tabindex="0"
        :title="`${stateWord} · ${summaryLabel}（点击展开详情，按住拖动）`"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="totalCount > 0 && (expanded = !expanded)"
      >
        <CustomThemeStage
          slot="queue"
          :html="customPack.html"
          :css="customPack.css"
          :tokens="customTokens"
          :state-attrs="customStateAttrs"
        />
      </div>

      <!-- 10 款内置实体小摆件路径（无矩形底板，点击展开任务气泡，按住自由拖动） -->
      <div
        v-else-if="builtinSkinId !== 'default'"
        class="bbi-qbar-trigger bbi-qbar-trigger--ornament"
        role="button"
        tabindex="0"
        :title="`${stateWord} · ${summaryLabel}（点击展开详情，按住拖动）`"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="totalCount > 0 && (expanded = !expanded)"
      >
        <BuiltinOrnament
          mode="queue"
          :theme-id="builtinSkinId"
          :count="totalCount"
          :badge-text="progressBadge"
          :status-text="stateWord"
          :busy="totalCount > 0"
          :done="doneFlash && totalCount === 0"
        />
      </div>

      <!-- 原版极简胶囊路径 -->
      <div
        v-else
        class="bbi-qbar-trigger bbi-qbar-pill"
        :data-phase="queuePhase"
        role="button"
        tabindex="0"
        :title="`${stateWord} · ${summaryLabel}（点击展开详情，按住拖动）`"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="totalCount > 0 && (expanded = !expanded)"
      >
        <span v-if="totalCount > 0" class="bbi-qbar-spin" aria-hidden="true" />
        <Icon v-else name="check" :size="13" class="bbi-qbar-done-ico" />
        <span class="bbi-qbar-copy">
          <span class="bbi-qbar-main">
            <span class="bbi-qbar-state">{{ stateWord }}</span>
            <span v-if="progressBadge && totalCount > 0" class="bbi-qbar-badge">{{ progressBadge }}</span>
          </span>
          <span class="bbi-qbar-sub">{{ summaryLabel }}</span>
        </span>
        <Icon
          v-if="totalCount > 0"
          name="chevron"
          :size="12"
          class="bbi-qbar-chev"
          :class="{ 'is-open': expanded }"
        />
      </div>

      <!-- 展开的紧凑任务清单抽屉 -->
      <Transition name="bbi-qdrawer">
        <div v-if="expanded && totalCount > 0" class="bbi-qbar-drawer" @pointerdown.stop>
          <div class="bbi-qbar-drawer-head">
            <span class="bbi-qbar-drawer-title">在途队列（{{ totalCount }}）</span>
            <div class="bbi-qbar-drawer-acts">
              <button type="button" class="bbi-qbar-link" @click="openHistoryPage">历史</button>
              <button
                v-if="detailRows.some(r => r.canCancel)"
                type="button"
                class="bbi-qbar-link is-danger"
                @click="cancelAllRunning"
              >
                全部取消
              </button>
            </div>
          </div>
          <ul class="bbi-qbar-list">
            <li v-for="row in detailRows" :key="row.id" class="bbi-qbar-item">
              <div class="bbi-qbar-item-meta">
                <span class="bbi-qbar-item-name">{{ row.label }}</span>
                <span class="bbi-qbar-item-sub">{{ row.sub }}</span>
              </div>
              <button
                v-if="row.canCancel"
                type="button"
                class="bbi-qbar-x"
                title="取消该任务"
                @click="row.cancel()"
              >
                <Icon name="close" :size="11" />
              </button>
            </li>
            <li v-if="rewriteCount > 0" class="bbi-qbar-item">
              <div class="bbi-qbar-item-meta">
                <span class="bbi-qbar-item-name">提示词 AI 重写</span>
                <span class="bbi-qbar-item-sub">{{ rewriteCount }} 项后台进行中</span>
              </div>
            </li>
          </ul>
        </div>
      </Transition>
    </div>
  </Transition>
</template>

<style scoped>
.bbi-qbar-wrap {
  position: fixed;
  z-index: 9998;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: auto;
  user-select: none;
}

.bbi-qbar-wrap.is-up {
  flex-direction: column-reverse;
}

.bbi-qbar-trigger {
  cursor: grab;
  touch-action: none;
  max-width: min(92vw, 320px);
}

.bbi-qbar-wrap.is-dragging .bbi-qbar-trigger {
  cursor: grabbing;
}

.bbi-qbar-trigger--custom,
.bbi-qbar-trigger--ornament {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.bbi-qbar-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 176px;
  max-width: min(88vw, 272px);
  padding: 7px 12px;
  border-radius: 999px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  color: var(--bbi-ink);
  box-shadow: 0 8px 22px oklch(0 0 0 / 0.16);
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease),
    transform var(--bbi-dur) var(--bbi-ease);
}

.bbi-qbar-spin {
  flex: 0 0 auto;
  width: 13px;
  height: 13px;
  border: 2px solid color-mix(in srgb, currentColor 24%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: bbi-qspin 0.85s linear infinite;
}

@keyframes bbi-qspin {
  to {
    transform: rotate(360deg);
  }
}

.bbi-qbar-done-ico {
  flex: 0 0 auto;
  color: var(--bbi-success, #22c55e);
}

.bbi-qbar-glyph {
  flex: 0 0 auto;
  font-size: 12px;
  line-height: 1;
  opacity: 0.88;
}

.bbi-qbar-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
  line-height: 1.25;
}

.bbi-qbar-main {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bbi-qbar-state {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.bbi-qbar-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.bbi-qbar-sub {
  margin-top: 1px;
  font-size: 10.5px;
  opacity: 0.78;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-qbar-chev {
  flex: 0 0 auto;
  opacity: 0.65;
  transition: transform var(--bbi-dur) var(--bbi-ease);
}

.bbi-qbar-chev.is-open {
  transform: rotate(180deg);
}

/* —— 展开详情小抽屉 —— */
.bbi-qbar-drawer {
  width: min(86vw, 276px);
  max-height: 240px;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  box-shadow: 0 12px 30px oklch(0 0 0 / 0.22);
  color: var(--bbi-ink);
  overflow: hidden;
}

.bbi-qbar-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-qbar-drawer-title {
  font-size: 12px;
  font-weight: 600;
}

.bbi-qbar-drawer-acts {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bbi-qbar-link {
  border: 0;
  background: transparent;
  padding: 2px 4px;
  color: var(--bbi-accent);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.bbi-qbar-link:hover {
  text-decoration: underline;
}

.bbi-qbar-link.is-danger {
  color: var(--bbi-danger);
}

.bbi-qbar-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bbi-qbar-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bbi-surface-2);
}

.bbi-qbar-item-meta {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
}

.bbi-qbar-item-name {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-qbar-item-sub {
  font-size: 10.5px;
  color: var(--bbi-ink-muted);
}

.bbi-qbar-x {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--bbi-ink-muted);
  cursor: pointer;
}

.bbi-qbar-x:hover {
  background: color-mix(in srgb, var(--bbi-danger) 14%, transparent);
  color: var(--bbi-danger);
}

/* —— 进出场过渡 —— */
.bbi-qfloat-enter-active,
.bbi-qfloat-leave-active {
  transition:
    opacity 0.2s var(--bbi-ease),
    transform 0.2s var(--bbi-ease);
}
.bbi-qfloat-enter-from,
.bbi-qfloat-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.96);
}

.bbi-qdrawer-enter-active,
.bbi-qdrawer-leave-active {
  transition:
    opacity 0.16s var(--bbi-ease),
    transform 0.16s var(--bbi-ease);
}
.bbi-qdrawer-enter-from,
.bbi-qdrawer-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
