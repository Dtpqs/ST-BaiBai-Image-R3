<script setup lang="ts">
import { cancelFloorTags, listActiveAutoTagTasks } from '@/autoTag/runner';
import BuiltinOrnament from '@/components/BuiltinOrnament.vue';
import CustomThemeStage from '@/components/CustomThemeStage.vue';
import Icon from '@/components/Icon.vue';
import {
  isFloorBonusRunning,
  isFloorTagRunning,
  triggerFloorBonusAction,
  triggerFloorTagAction,
} from '@/floor/actionButton';
import { openBonusDropStage } from '@/floor/bonusDropStage';
import {
  lastOpenedBonusDrops,
  unopenedBonusDropCount,
  unopenedBonusDrops,
} from '@/floor/bonusDropStore';
import {
  inspectFloorAt,
  openClearFloorModal,
  type FloorClearSummary,
} from '@/floor/clearFloor';
import {
  clampFloatingPos,
  computeQuickPanelPosition,
  DEFAULT_FLOAT_SAFE_ZONE,
  resolveSnapAfterDrag,
  type ComputedPanelBox,
  type FloatingDock,
} from '@/floor/floatingLayout';
import { detectViewportStoryFloor, listAiStoryFloors } from '@/floor/floorLocator';
import { cancelAllActiveGen, cancelGen, listActiveGenItems } from '@/floor/genState';
import { activeRewriteCount } from '@/floor/promptRewriteStore';
import { triggerSelectionDrawFromQuickMenu } from '@/floor/selectionDraw';
import { activeTagPlanCount } from '@/floor/tagPlanState';
import { openRegisteredStampAlbum, stampAlbumState } from '@/public/stampAlbumBridge';
import { getContext } from '@/st/context';
import { hasStoryImageTagTrace } from '@/st/imageTagRegex';
import {
  BUILTIN_APPEARANCE_SUITES,
  isBuiltinAppearanceTheme,
  resolveFloorAppearance,
  type BuiltinAppearanceThemeId,
  type QueueBarPosition,
} from '@/state/appearanceThemes';
import { selectionPreviewLabel } from '@/state/selectionPreview';
import {
  ensureAppearanceSettings,
  ensureBonusSettings,
  findCustomAppearancePack,
  isCurrentChatExcluded,
  settings,
} from '@/state/settings';
import { openPanel } from '@/state/ui';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

/**
 * 柏宝绘快捷与状态合体挂件（R2 升级版）：
 *
 * 1. 挂件本体与展开面板彻底解耦（双独立 fixed 层）：
 *    - 点开/收起快捷面板时，挂件本体纹丝不动，彻底根治展开撑宽导致挂件跳动移位；
 *    - 展开面板依据挂件实时矩形智能计算上下/左右安全坐标（手机端自动优雅居中），绝不遮挡或裁切；
 * 2. 支持「允许贴边吸附与半隐 / 禁止贴边」开关（appearance.queueBarAutoDock）：
 *    - 允许贴边时：拖近左右边缘自动吸附并空闲柔和半隐（按住可直接拖走不跳闪），
 *      有生图任务、划线草稿或未拆盲盒掉落时自动完整滑出不半隐；
 *    - 禁止贴边时：永不缩边，始终钳制在安全可视区（避开顶栏与底部输入框）；
 * 3. 盲盒掉落模式原地变身：
 *    - 忙碌生图时保持队列高定皮肤与进度；
 *    - 空闲且有未拆掉落时，挂件原地变身为轻轻晃动的小礼盒 + 未拆数量角标，拆完原地恢复原皮肤。
 */

const POS_KEY = 'bbi.queuebar.pos.v1';
const RESET_EVENT = 'bbi-queuebar-reset-pos';
const TOGGLE_EVENT = 'bbi-quickbar-toggle';
const CLICK_SLOP = 6;
const SNAP_ZONE = 52;

const appearance = computed(() => ensureAppearanceSettings());
const bonusCfg = computed(() => ensureBonusSettings());
const enabled = computed(() => appearance.value.queueBarEnabled);
const isQuickIdleMode = computed(() => (appearance.value.queueBarIdleMode || 'auto_hide') === 'quick');
const autoDockEnabled = computed(() => appearance.value.queueBarAutoDock !== false);
const hasSelectionDraft = computed(() => Boolean(selectionPreviewLabel.value));

const lastOpenedDrops = computed(() => lastOpenedBonusDrops.value);
const unopenedDrops = computed(() => unopenedBonusDrops.value);
const unopenedCount = computed(() => unopenedBonusDropCount.value);
const latestUnopenedDrop = computed(() => unopenedDrops.value[0] ?? null);
const bonusPositionLabel = computed(() => (bonusCfg.value.displayMode === 'drop' ? '掉落' : '文后'));

function setBonusDisplayMode(mode: 'floor' | 'drop'): void {
  const cfg = ensureBonusSettings();
  if (cfg.displayMode === mode) return;
  cfg.displayMode = mode;
}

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

/* —— 展开快捷与队列面板 —— */
const expanded = ref(false);
const forceQuickVisible = ref(false);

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
    if (!isQuickIdleMode.value && !hasSelectionDraft.value && unopenedCount.value === 0) {
      expanded.value = false;
    }
    doneFlash.value = true;
    doneTimer = setTimeout(() => {
      doneFlash.value = false;
      roundGenIds.value = [];
      doneTimer = null;
    }, unopenedCount.value > 0 ? 1100 : 1800);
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

const isBusy = computed(() => totalCount.value > 0);
const isDone = computed(() => doneFlash.value && totalCount.value === 0);
/** 优先级状态机：空闲且有未拆盲盒掉落时，挂件原地变身为轻轻晃动的小礼盒！ */
const isDropWaiting = computed(() => !isBusy.value && !isDone.value && unopenedCount.value > 0);
const isIdleQuick = computed(() => !isBusy.value && !isDone.value && !isDropWaiting.value);

const visible = computed(
  () =>
    forceQuickVisible.value ||
    (enabled.value &&
      (isQuickIdleMode.value ||
        isBusy.value ||
        isDone.value ||
        hasSelectionDraft.value ||
        unopenedCount.value > 0)),
);

const queuePhase = computed<'running' | 'queued' | 'planning' | 'done' | 'drop' | 'idle'>(() => {
  if (isBusy.value) {
    if (runningGenCount.value > 0) return 'running';
    if (queuedGenCount.value > 0) return 'queued';
    return 'planning';
  }
  if (isDone.value) return 'done';
  if (isDropWaiting.value) return 'drop';
  return 'idle';
});

const roundGenTotal = computed(() => roundGenIds.value.length);
const genDoneCount = computed(() => Math.max(0, roundGenTotal.value - activeGens.value.length));
const currentGenStep = computed(() =>
  roundGenTotal.value > 0 ? Math.min(roundGenTotal.value, genDoneCount.value + 1) : 0,
);

const progressBadge = computed(() => {
  if (isBusy.value) {
    if (activeGens.value.length > 0) {
      return roundGenTotal.value > 1 ? `${currentGenStep.value}/${roundGenTotal.value}` : '1';
    }
    return totalCount.value > 1 ? String(totalCount.value) : '…';
  }
  if (isDone.value) return '✓';
  if (isDropWaiting.value) return String(unopenedCount.value);
  return hasSelectionDraft.value ? '草' : '';
});

const stateWord = computed(() => {
  if (isBusy.value) {
    if (activeGens.value.some(i => !!i.retry)) return '重试中';
    if (runningGenCount.value > 0) return '绘图中';
    if (queuedGenCount.value > 0) return '排队中';
    if (bonusPlanCount.value > 0) return '盲盒中';
    return '写词中';
  }
  if (isDone.value) return '已完成';
  if (isDropWaiting.value) return '新掉落';
  return hasSelectionDraft.value ? '划线草稿' : '';
});

const summaryLabel = computed(() => {
  if (isBusy.value) {
    const parts: string[] = [];
    if (runningGenCount.value > 0) parts.push(`绘制 ${runningGenCount.value}`);
    if (queuedGenCount.value > 0) parts.push(`排队 ${queuedGenCount.value}`);
    if (tagCount.value > 0) parts.push(`写词 ${tagCount.value}`);
    if (bonusPlanCount.value > 0) parts.push(`盲盒 ${bonusPlanCount.value}`);
    return parts.join(' · ') || `进行中 ${totalCount.value}`;
  }
  if (isDone.value) return '本轮绘制已完成';
  if (isDropWaiting.value) return `${unopenedCount.value} 份画集特典待拆`;
  return hasSelectionDraft.value ? selectionPreviewLabel.value : '柏宝绘快捷工具';
});

const triggerTooltip = computed(() => {
  if (isBusy.value) return `${stateWord.value} · ${summaryLabel.value}（点击展开，按住拖动）`;
  if (isDone.value) return '本轮绘制已完成（点击展开快捷菜单，按住拖动）';
  if (isDropWaiting.value) return `掉落了 ${unopenedCount.value} 份未拆画集特典（点击展开拆盒，按住拖动）`;
  if (hasSelectionDraft.value) return `${selectionPreviewLabel.value}（点击展开快捷菜单，按住拖动）`;
  return '柏宝绘快捷工具（点击展开，按住自由拖动）';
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
  if (isDropWaiting.value) return `${unopenedCount.value} 份特典待拆`;
  return isDone.value ? '全部完成' : hasSelectionDraft.value ? selectionPreviewLabel.value : '空闲';
});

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
  state: stateWord.value || '快捷',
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
  'data-busy': isBusy.value ? '1' : '0',
  'data-draft': hasSelectionDraft.value ? '1' : '0',
  'data-drop': unopenedCount.value > 0 ? '1' : '0',
}));

/* —— 队列明细列表 —— */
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
}

/* —— 目标楼层智能定位与实时模块摘要 —— */
const storyFloors = ref<number[]>([]);
const targetFloor = ref<number | null>(null);
const floorSummary = ref<FloorClearSummary | null>(null);
const floorHasStoryTag = ref(false);
const chatExcluded = ref(false);
/** 抽屉展开期间若用户手动点过 ‹ / › 选楼，则锁定手选楼层防误滑跳走（点「最新」或收起抽屉后自动解锁）。 */
const manualFloorLocked = ref(false);

function syncTargetFloorDetails(floor: number | null): void {
  if (floor === null) {
    floorSummary.value = null;
    floorHasStoryTag.value = false;
    return;
  }
  floorSummary.value = inspectFloorAt(floor);
  const msg = getContext()?.chat?.[floor];
  floorHasStoryTag.value = Boolean(msg?.mes && hasStoryImageTagTrace(msg.mes));
}

function refreshFloorState(keepCurrentFloor = false): void {
  chatExcluded.value = isCurrentChatExcluded();
  const floors = listAiStoryFloors();
  storyFloors.value = floors;
  if (!floors.length) {
    targetFloor.value = null;
    syncTargetFloorDetails(null);
    return;
  }
  if (keepCurrentFloor && targetFloor.value !== null && floors.includes(targetFloor.value)) {
    syncTargetFloorDetails(targetFloor.value);
    return;
  }
  const detected = detectViewportStoryFloor(floors);
  targetFloor.value = detected;
  syncTargetFloorDetails(detected);
}

const targetFloorIndex = computed(() =>
  targetFloor.value === null ? -1 : storyFloors.value.indexOf(targetFloor.value),
);
const canStepPrev = computed(() => targetFloorIndex.value > 0);
const canStepNext = computed(
  () => targetFloorIndex.value >= 0 && targetFloorIndex.value < storyFloors.value.length - 1,
);
const latestFloor = computed(() =>
  storyFloors.value.length ? storyFloors.value[storyFloors.value.length - 1] : null,
);
const isAtLatestFloor = computed(
  () => targetFloor.value !== null && latestFloor.value !== null && targetFloor.value === latestFloor.value,
);

function stepFloor(delta: -1 | 1): void {
  const idx = targetFloorIndex.value;
  if (idx < 0) return;
  const next = storyFloors.value[idx + delta];
  if (next === undefined) return;
  manualFloorLocked.value = true;
  targetFloor.value = next;
  syncTargetFloorDetails(next);
}

function jumpToLatestFloor(): void {
  if (latestFloor.value === null) return;
  manualFloorLocked.value = false;
  targetFloor.value = latestFloor.value;
  syncTargetFloorDetails(latestFloor.value);
}

const floorReady = computed(() => !chatExcluded.value && targetFloor.value !== null && settings.enabled);

const clearActionSub = computed(() => {
  if (chatExcluded.value) return '当前角色已在排除名单中';
  if (targetFloor.value === null) return '当前聊天暂无可操作剧情楼';
  const s = floorSummary.value;
  if (!s || !s.hasAnything) return '本楼暂无可清除的图片模块';
  const parts: string[] = [];
  if (s.storyTagCount > 0) parts.push(`正文 ${s.storyTagCount}`);
  if (s.bonusTagCount > 0) parts.push(`盲盒 ${s.bonusTagCount}`);
  if (s.propTagCount > 0) parts.push(`道具 ${s.propTagCount}`);
  if (!parts.length) {
    const imgTotal = s.storyImages.length + s.bonusImages.length + s.propImages.length;
    return `发现 ${imgTotal} 张残留图片记录`;
  }
  return parts.join(' · ');
});

const canClearFloor = computed(() => Boolean(targetFloor.value !== null && floorSummary.value?.hasAnything));

const targetFloorTagRunning = computed(() =>
  targetFloor.value !== null ? isFloorTagRunning(targetFloor.value) : false,
);
const targetFloorBonusRunning = computed(() =>
  targetFloor.value !== null ? isFloorBonusRunning(targetFloor.value) : false,
);

/* —— 挂件锚定位置 + 贴边吸附/禁止贴边 + 独立展开面板坐标 —— */
const anchorRef = ref<HTMLElement | null>(null);
const drawerRef = ref<HTMLElement | null>(null);
const dragging = ref(false);
const awake = ref(false);

const customPos = reactive<{ active: boolean; dock: FloatingDock; x: number; y: number }>({
  active: false,
  dock: 'none',
  x: 0,
  y: 64,
});

const panelBox = ref<ComputedPanelBox>({
  left: 10,
  top: 120,
  width: 286,
  maxHeight: 460,
  opensUp: false,
});

const dockPlacement = computed<QueueBarPosition>(() => appearance.value.queueBarPosition || 'top-right');

function measureAnchorSize(): { w: number; h: number } {
  const rect = anchorRef.value?.getBoundingClientRect();
  return {
    w: rect && rect.width > 12 ? Math.round(rect.width) : 72,
    h: rect && rect.height > 12 ? Math.round(rect.height) : 64,
  };
}

function loadCustomPos(): void {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) {
      customPos.active = false;
      customPos.dock = 'none';
      return;
    }
    const p = JSON.parse(raw) as { dock?: unknown; x?: unknown; y?: unknown };
    const dock: FloatingDock =
      p.dock === 'left' || p.dock === 'right' || p.dock === 'none' ? p.dock : 'none';
    if (typeof p.y === 'number' && Number.isFinite(p.y)) {
      customPos.active = true;
      customPos.dock = dock;
      customPos.x = typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : 10;
      customPos.y = p.y;
    }
  } catch {
    customPos.active = false;
    customPos.dock = 'none';
  }
}

function saveCustomPos(): void {
  try {
    if (customPos.active) {
      localStorage.setItem(
        POS_KEY,
        JSON.stringify({ dock: customPos.dock, x: customPos.x, y: customPos.y }),
      );
    } else {
      localStorage.removeItem(POS_KEY);
    }
  } catch {
    /* ignore */
  }
}

function clampPos(): void {
  if (!customPos.active || typeof window === 'undefined') return;
  const { w, h } = measureAnchorSize();
  const next = clampFloatingPos(
    { dock: customPos.dock, x: customPos.x, y: customPos.y },
    w,
    h,
    window.innerWidth || 1280,
    window.innerHeight || 800,
    autoDockEnabled.value,
    DEFAULT_FLOAT_SAFE_ZONE,
  );
  customPos.dock = next.dock;
  customPos.x = next.x;
  customPos.y = next.y;
}

/** 当前是否处于贴边吸附态（空闲无警报时柔和半隐防遮挡，有状态提醒或交互时自动全显滑出）。 */
const effectiveDock = computed<FloatingDock>(() => {
  if (!autoDockEnabled.value) return 'none';
  if (customPos.active) return customPos.dock;
  // 默认预设在右上/右下停靠且允许贴边时，也享受贴右边半隐防遮挡
  if (dockPlacement.value === 'top-right' || dockPlacement.value === 'bottom-right') return 'right';
  return 'none';
});

const shouldAutoHideHalf = computed(
  () =>
    autoDockEnabled.value &&
    effectiveDock.value !== 'none' &&
    isIdleQuick.value &&
    !hasSelectionDraft.value &&
    !expanded.value &&
    !dragging.value &&
    !awake.value,
);

const anchorStyle = computed<Record<string, string>>(() => {
  const halfShift = shouldAutoHideHalf.value
    ? effectiveDock.value === 'left'
      ? 'translateX(-62%)'
      : 'translateX(62%)'
    : 'translateX(0)';
  const edgeGap = shouldAutoHideHalf.value ? '0px' : '6px';

  if (customPos.active) {
    if (autoDockEnabled.value && customPos.dock === 'left') {
      return { left: edgeGap, top: `${customPos.y}px`, right: 'auto', bottom: 'auto', transform: halfShift };
    }
    if (autoDockEnabled.value && customPos.dock === 'right') {
      return { right: edgeGap, top: `${customPos.y}px`, left: 'auto', bottom: 'auto', transform: halfShift };
    }
    return { left: `${customPos.x}px`, top: `${customPos.y}px`, right: 'auto', bottom: 'auto', transform: 'none' };
  }

  switch (dockPlacement.value) {
    case 'top-center':
      return { top: '52px', left: '50%', right: 'auto', bottom: 'auto', transform: 'translateX(-50%)' };
    case 'bottom-right':
      return {
        right: autoDockEnabled.value ? edgeGap : '12px',
        bottom: '76px',
        left: 'auto',
        top: 'auto',
        transform: halfShift,
      };
    case 'bottom-center':
      return { bottom: '76px', left: '50%', right: 'auto', top: 'auto', transform: 'translateX(-50%)' };
    case 'top-right':
    default:
      return {
        top: '56px',
        right: autoDockEnabled.value ? edgeGap : '12px',
        left: 'auto',
        bottom: 'auto',
        transform: halfShift,
      };
  }
});

function recomputePanelBox(): void {
  if (typeof window === 'undefined') return;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const el = anchorRef.value;
  if (!el) return;
  const rawRect = el.getBoundingClientRect();
  // 若正在半隐滑出动画中，基于完全滑出后的目标水平位置算抽屉坐标，不抖动
  const clampedLeft = Math.min(Math.max(8, rawRect.left), Math.max(8, vw - rawRect.width - 8));
  const rect = {
    left: clampedLeft,
    top: rawRect.top,
    right: clampedLeft + rawRect.width,
    bottom: rawRect.bottom,
    width: rawRect.width,
    height: rawRect.height,
  };
  panelBox.value = computeQuickPanelPosition(rect, vw, vh, 286, 490);
}

const drawerStyle = computed<Record<string, string>>(() => ({
  left: `${panelBox.value.left}px`,
  top: `${panelBox.value.top}px`,
  width: `${panelBox.value.width}px`,
  maxHeight: `${panelBox.value.maxHeight}px`,
}));

function closeDrawer(): void {
  expanded.value = false;
  forceQuickVisible.value = false;
  manualFloorLocked.value = false;
}

function toggleDrawer(): void {
  if (expanded.value) {
    closeDrawer();
  } else {
    manualFloorLocked.value = false;
    refreshFloorState(false);
    expanded.value = true;
    void nextTick(() => recomputePanelBox());
  }
}

function onOpenDropStage(): void {
  closeDrawer();
  openBonusDropStage();
}

function onOpenStampAlbum(): void {
  closeDrawer();
  openRegisteredStampAlbum();
}

function onQuickSelectionDraw(): void {
  closeDrawer();
  triggerSelectionDrawFromQuickMenu();
}

function onQuickClearFloor(): void {
  if (targetFloor.value === null || !canClearFloor.value) return;
  const floor = targetFloor.value;
  closeDrawer();
  openClearFloorModal(floor, {
    onCleared: () => {
      refreshFloorState(true);
    },
  });
}

function onQuickRegenTag(): void {
  if (targetFloor.value === null) return;
  const floor = targetFloor.value;
  closeDrawer();
  void triggerFloorTagAction(floor);
}

function onQuickBonusDraw(): void {
  if (targetFloor.value === null) return;
  const floor = targetFloor.value;
  closeDrawer();
  triggerFloorBonusAction(floor);
}

function openMainPanel(): void {
  closeDrawer();
  openPanel();
}

function openHistoryPage(): void {
  closeDrawer();
  openPanel('history');
}

function handleResetPosEvent(): void {
  customPos.active = false;
  customPos.dock = 'none';
  saveCustomPos();
  void nextTick(() => {
    if (expanded.value) recomputePanelBox();
  });
}

function handleExternalToggle(): void {
  if (expanded.value) {
    closeDrawer();
  } else {
    forceQuickVisible.value = true;
    manualFloorLocked.value = false;
    refreshFloorState(false);
    expanded.value = true;
    void nextTick(() => {
      clampPos();
      recomputePanelBox();
    });
  }
}

let activePointer: number | null = null;
let startX = 0;
let startY = 0;
let grabDX = 0;
let grabDY = 0;
let moved = 0;

function onPillDown(e: PointerEvent): void {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  // 若正文正处于划选状态，阻止按下挂件清掉选区，让随后点击「划线生图」可直接承接
  if (window.getSelection()?.toString().trim()) {
    e.preventDefault();
  }
  const host = anchorRef.value;
  if (!host) return;
  const rect = host.getBoundingClientRect();
  const vw = window.innerWidth || 1280;
  activePointer = e.pointerId;
  dragging.value = true;
  moved = 0;
  startX = e.clientX;
  startY = e.clientY;
  // 从贴边半隐态直接按住拖出时按夹紧后的视觉左上角算偏移，丝滑不跳闪
  const baseLeft = Math.min(Math.max(0, rect.left), Math.max(0, vw - rect.width));
  grabDX = e.clientX - baseLeft;
  grabDY = e.clientY - rect.top;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onPillMove(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
  if (moved < CLICK_SLOP) return;
  if (expanded.value) expanded.value = false;
  const { w, h } = measureAnchorSize();
  customPos.active = true;
  customPos.dock = 'none';
  const clamped = clampFloatingPos(
    { dock: 'none', x: e.clientX - grabDX, y: e.clientY - grabDY },
    w,
    h,
    window.innerWidth || 1280,
    window.innerHeight || 800,
    false,
    DEFAULT_FLOAT_SAFE_ZONE,
  );
  customPos.x = clamped.x;
  customPos.y = clamped.y;
}

function onPillUp(e: PointerEvent): void {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;
  if (moved < CLICK_SLOP) {
    toggleDrawer();
    return;
  }
  const { w, h } = measureAnchorSize();
  const snapped = resolveSnapAfterDrag(
    customPos.x,
    customPos.y,
    w,
    h,
    window.innerWidth || 1280,
    window.innerHeight || 800,
    autoDockEnabled.value,
    SNAP_ZONE,
    DEFAULT_FLOAT_SAFE_ZONE,
  );
  customPos.dock = snapped.dock;
  customPos.x = snapped.x;
  customPos.y = snapped.y;
  saveCustomPos();
}

watch(autoDockEnabled, () => {
  clampPos();
  saveCustomPos();
  if (expanded.value) void nextTick(() => recomputePanelBox());
});

watch(
  () => appearance.value.queueBarPosition,
  () => {
    if (customPos.active) {
      customPos.active = false;
      customPos.dock = 'none';
      saveCustomPos();
    }
    if (expanded.value) void nextTick(() => recomputePanelBox());
  },
);

function onDocPointerDown(e: PointerEvent): void {
  if (!expanded.value) return;
  const path = e.composedPath();
  if (anchorRef.value && path.includes(anchorRef.value)) return;
  if (drawerRef.value && path.includes(drawerRef.value)) return;
  closeDrawer();
}

function onDocKeydown(e: KeyboardEvent): void {
  if (!expanded.value) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeDrawer();
  }
}

const onResize = () => {
  clampPos();
  if (expanded.value) recomputePanelBox();
};

let detachChatFloorListeners: (() => void) | null = null;
let detachScrollFollowListeners: (() => void) | null = null;

function detachScrollFollow(): void {
  detachScrollFollowListeners?.();
  detachScrollFollowListeners = null;
}

/** 仅在快捷抽屉展开期间挂载轻量节流滚动监听：滑动浏览旧楼自动切目标楼层，手点 ‹/› 后自动锁定防误滑。 */
function attachScrollFollow(): void {
  detachScrollFollow();
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onScroll = () => {
    if (!expanded.value || manualFloorLocked.value) return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (!expanded.value || manualFloorLocked.value) return;
      refreshFloorState(false);
    }, 140);
  };
  const chatEl = document.getElementById('chat');
  chatEl?.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
  detachScrollFollowListeners = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    chatEl?.removeEventListener('scroll', onScroll);
    window.removeEventListener('scroll', onScroll);
  };
}

watch(expanded, open => {
  if (open) attachScrollFollow();
  else detachScrollFollow();
});

function bindAutoFollowFloorEvents(): void {
  const ctx = getContext();
  const es = ctx?.eventSource;
  const ev = ctx?.eventTypes;
  if (!es || !ev) return;
  const onFloorChanged = () => {
    if (expanded.value) {
      refreshFloorState(manualFloorLocked.value);
    }
  };
  const evNames = [
    ev.CHARACTER_MESSAGE_RENDERED,
    ev.MESSAGE_DELETED,
    ev.CHAT_CHANGED,
    ev.MESSAGE_SWIPED,
  ].filter(Boolean);
  for (const name of evNames) es.on(name, onFloorChanged);
  detachChatFloorListeners = () => {
    for (const name of evNames) es.off?.(name, onFloorChanged);
  };
}

onMounted(() => {
  loadCustomPos();
  clampPos();
  bindAutoFollowFloorEvents();
  window.addEventListener('resize', onResize);
  window.addEventListener(RESET_EVENT, handleResetPosEvent);
  window.addEventListener(TOGGLE_EVENT, handleExternalToggle);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeydown, true);
});

onBeforeUnmount(() => {
  if (doneTimer) clearTimeout(doneTimer);
  detachScrollFollow();
  detachChatFloorListeners?.();
  detachChatFloorListeners = null;
  window.removeEventListener('resize', onResize);
  window.removeEventListener(RESET_EVENT, handleResetPosEvent);
  window.removeEventListener(TOGGLE_EVENT, handleExternalToggle);
  document.removeEventListener('pointerdown', onDocPointerDown, true);
  document.removeEventListener('keydown', onDocKeydown, true);
});
</script>

<template>
  <!-- ① 独立锚定的挂件触发本体（展开面板时纹丝不动，支持贴边半隐与原地变身晃动小礼盒） -->
  <Transition name="bbi-qfloat">
    <div
      v-if="visible"
      ref="anchorRef"
      class="bbi-qbar-anchor"
      :class="{
        'is-dragging': dragging,
        'is-idle': isIdleQuick,
        'is-half-hidden': shouldAutoHideHalf,
        'is-open': expanded,
        'is-drop': isDropWaiting,
      }"
      :style="anchorStyle"
      @pointerenter="awake = true"
      @pointerleave="awake = false"
    >
      <!-- 优先级形态：空闲且有未拆盲盒掉落 -> 原地变身成轻轻晃动的小礼盒 -->
      <div
        v-if="isDropWaiting"
        class="bbi-qbar-trigger bbi-qbar-gift-orb"
        role="button"
        tabindex="0"
        :title="triggerTooltip"
        :aria-expanded="expanded"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="toggleDrawer"
      >
        <span class="bbi-qbar-gift-badge">{{ unopenedCount }}</span>
        <span class="bbi-qbar-gift-spark s1" aria-hidden="true">✦</span>
        <span class="bbi-qbar-gift-spark s2" aria-hidden="true">✧</span>
        <span class="bbi-qbar-gift-body" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 44 44" fill="none">
            <defs>
              <linearGradient id="bbiGiftBoxGrad" x1="8" y1="16" x2="36" y2="39" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#fff8ea" />
                <stop offset="100%" stop-color="#ebd5ad" />
              </linearGradient>
              <linearGradient id="bbiGiftRibbon" x1="18" y1="10" x2="26" y2="38" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#e3646e" />
                <stop offset="100%" stop-color="#be3c48" />
              </linearGradient>
            </defs>
            <rect x="8" y="19" width="28" height="19" rx="3.5" fill="url(#bbiGiftBoxGrad)" stroke="#9e743c" stroke-width="1.4" />
            <rect x="6" y="14" width="32" height="6.5" rx="2.5" fill="#fffaf0" stroke="#9e743c" stroke-width="1.4" />
            <rect x="19.5" y="14" width="5" height="24" fill="url(#bbiGiftRibbon)" />
            <path d="M22 14 C18 7, 10 8.5, 13.5 13.5 C15.2 15.5, 19.5 14.5, 22 14 Z" fill="#df5560" stroke="#8f2933" stroke-width="1.1" />
            <path d="M22 14 C26 7, 34 8.5, 30.5 13.5 C28.8 15.5, 24.5 14.5, 22 14 Z" fill="#e86772" stroke="#8f2933" stroke-width="1.1" />
            <circle cx="22" cy="14" r="2.2" fill="#f6d27a" stroke="#8f2933" stroke-width="1" />
          </svg>
        </span>
      </div>

      <!-- 自定义主题包渲染路径 -->
      <div
        v-else-if="customPack"
        class="bbi-qbar-trigger bbi-qbar-trigger--custom"
        role="button"
        tabindex="0"
        :title="triggerTooltip"
        :aria-expanded="expanded"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="toggleDrawer"
      >
        <CustomThemeStage
          slot="queue"
          :html="customPack.html"
          :css="customPack.css"
          :tokens="customTokens"
          :state-attrs="customStateAttrs"
        />
      </div>

      <!-- 10 款内置实体小摆件路径 -->
      <div
        v-else-if="builtinSkinId !== 'default'"
        class="bbi-qbar-trigger bbi-qbar-trigger--ornament"
        role="button"
        tabindex="0"
        :title="triggerTooltip"
        :aria-expanded="expanded"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="toggleDrawer"
      >
        <BuiltinOrnament
          mode="queue"
          :theme-id="builtinSkinId"
          :count="totalCount"
          :badge-text="progressBadge"
          :status-text="stateWord"
          :busy="isBusy"
          :done="isDone"
        />
      </div>

      <!-- 极简胶囊路径（空闲为无字小圆钮，出图时自动展开进度胶囊） -->
      <div
        v-else
        class="bbi-qbar-trigger bbi-qbar-pill"
        :class="{ 'is-idle-compact': isIdleQuick, 'has-draft': hasSelectionDraft }"
        :data-phase="queuePhase"
        role="button"
        tabindex="0"
        :title="triggerTooltip"
        :aria-expanded="expanded"
        @pointerdown="onPillDown"
        @pointermove="onPillMove"
        @pointerup="onPillUp"
        @pointercancel="onPillUp"
        @keydown.enter.prevent="toggleDrawer"
      >
        <template v-if="isIdleQuick">
          <Icon name="sparkles" :size="15" class="bbi-qbar-idle-ico" />
          <span v-if="hasSelectionDraft" class="bbi-qbar-draft-badge" aria-hidden="true" />
        </template>
        <template v-else>
          <span v-if="isBusy" class="bbi-qbar-spin" aria-hidden="true" />
          <Icon v-else-if="isDone" name="check" :size="13" class="bbi-qbar-done-ico" />
          <span class="bbi-qbar-copy">
            <span class="bbi-qbar-main">
              <span class="bbi-qbar-state">{{ stateWord }}</span>
              <span v-if="progressBadge && isBusy" class="bbi-qbar-badge">{{ progressBadge }}</span>
            </span>
            <span class="bbi-qbar-sub">{{ summaryLabel }}</span>
          </span>
          <Icon
            name="chevron"
            :size="12"
            class="bbi-qbar-chev"
            :class="{ 'is-open': expanded }"
          />
        </template>
      </div>
    </div>
  </Transition>

  <!-- ② 独立 fixed 展开浮层（按挂件实时矩形防溢出定位，手机自动居中，绝不推歪挂件本体） -->
  <Transition name="bbi-qdrawer">
    <div
      v-if="visible && expanded"
      ref="drawerRef"
      class="bbi-qbar-drawer"
      :class="{ 'is-up': panelBox.opensUp }"
      :style="drawerStyle"
      @pointerdown.stop
    >
      <!-- 在途队列（仅忙碌时置顶） -->
      <section v-if="isBusy" class="bbi-qbar-section bbi-qbar-section--queue">
        <div class="bbi-qbar-drawer-head">
          <span class="bbi-qbar-drawer-title">在途队列（{{ totalCount }}）</span>
          <div class="bbi-qbar-drawer-acts">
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
      </section>

      <!-- 特典掉落收件箱 C 位入口（方案 A：有未拆时发光置顶，拆完仅留刚拆那批防误关，无掉落零占位） -->
      <div v-if="unopenedCount > 0 || lastOpenedDrops.length > 0" class="bbi-qbar-drop-zone">
        <button
          v-if="unopenedCount > 0"
          type="button"
          class="bbi-qbar-drop-card is-unopened"
          @click="onOpenDropStage"
        >
          <span class="bbi-qbar-drop-ico"><Icon name="gift" :size="16" /></span>
          <span class="bbi-qbar-drop-copy">
            <span class="bbi-qbar-drop-title">
              待拆画集特典 <span class="bbi-qbar-drop-num">{{ unopenedCount }}</span>
            </span>
            <span class="bbi-qbar-drop-sub">
              {{
                unopenedCount > 1
                  ? `共 ${unopenedCount} 份未拆 · 点击开启盲盒`
                  : latestUnopenedDrop
                    ? `第 ${latestUnopenedDrop.floor} 楼掉落 · 点击开启盲盒`
                    : '点击开启盲盒'
              }}
            </span>
          </span>
          <span class="bbi-qbar-drop-go">开启 ›</span>
        </button>

        <button
          v-else
          type="button"
          class="bbi-qbar-drop-mini"
          @click="onOpenDropStage"
        >
          <Icon name="gift" :size="13" />
          <span class="bbi-qbar-drop-mini-text">
            查看刚拆特典（{{ lastOpenedDrops.length }} 张）
          </span>
          <span class="bbi-qbar-drop-mini-go">查看 ›</span>
        </button>
      </div>

      <!-- 目标楼层定位条 -->
      <div class="bbi-qbar-floor-bar">
        <span class="bbi-qbar-floor-label">目标楼层</span>
        <div v-if="targetFloor !== null" class="bbi-qbar-floor-ctrl">
          <button
            type="button"
            class="bbi-qbar-step"
            title="上一栋剧情楼"
            :disabled="!canStepPrev"
            @click="stepFloor(-1)"
          >
            ‹
          </button>
          <span class="bbi-qbar-floor-num">第 {{ targetFloor }} 楼</span>
          <button
            type="button"
            class="bbi-qbar-step"
            title="下一栋剧情楼"
            :disabled="!canStepNext"
            @click="stepFloor(1)"
          >
            ›
          </button>
          <button
            v-if="!isAtLatestFloor"
            type="button"
            class="bbi-qbar-latest"
            title="跳回最新一栋剧情楼"
            @click="jumpToLatestFloor"
          >
            最新
          </button>
        </div>
        <span v-else class="bbi-qbar-floor-empty">暂无剧情楼</span>
      </div>

      <!-- 四项快捷动作（划线 / 清除 / 重新生成 / 生盲盒） -->
      <div class="bbi-qbar-actions" role="menu" aria-label="柏宝绘楼层快捷操作">
        <button
          type="button"
          role="menuitem"
          class="bbi-qact-btn"
          :class="{ 'is-accent': hasSelectionDraft }"
          @mousedown.prevent
          @click="onQuickSelectionDraw"
        >
          <span class="bbi-qact-ico"><Icon name="highlight" :size="14" /></span>
          <span class="bbi-qact-copy">
            <span class="bbi-qact-title-row">
              <span class="bbi-qact-title">划线生图</span>
              <span v-if="hasSelectionDraft" class="bbi-qact-pill">待查看</span>
            </span>
            <span class="bbi-qact-sub">
              {{ hasSelectionDraft ? selectionPreviewLabel : '划选正文生图或恢复草稿' }}
            </span>
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          class="bbi-qact-btn is-danger"
          :disabled="!canClearFloor"
          @click="onQuickClearFloor"
        >
          <span class="bbi-qact-ico"><Icon name="broom" :size="14" /></span>
          <span class="bbi-qact-copy">
            <span class="bbi-qact-title">清除楼内图片与模块</span>
            <span class="bbi-qact-sub">{{ clearActionSub }}</span>
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          class="bbi-qact-btn"
          :disabled="!floorReady || targetFloorTagRunning"
          @click="onQuickRegenTag"
        >
          <span class="bbi-qact-ico">
            <Icon :name="floorHasStoryTag ? 'refresh' : 'palette'" :size="14" />
          </span>
          <span class="bbi-qact-copy">
            <span class="bbi-qact-title">生成本楼 tag</span>
            <span class="bbi-qact-sub">
              {{
                targetFloorTagRunning
                  ? '正在生成本楼 tag…'
                  : '若已有则会重新生成（旧图在图库内）'
              }}
            </span>
          </span>
        </button>

        <div class="bbi-qact-row" :class="{ 'is-disabled': !floorReady || targetFloorBonusRunning }">
          <button
            type="button"
            role="menuitem"
            class="bbi-qact-main"
            :disabled="!floorReady || targetFloorBonusRunning"
            @click="onQuickBonusDraw"
          >
            <span class="bbi-qact-ico"><Icon name="gift" :size="14" /></span>
            <span class="bbi-qact-copy">
              <span class="bbi-qact-title">生成画集特典盲盒</span>
              <span class="bbi-qact-sub">
                {{
                  targetFloorBonusRunning
                    ? '本楼特典后台生成中…'
                    : `当前位置：${bonusPositionLabel}`
                }}
              </span>
            </span>
          </button>
          <div class="bbi-qact-seg" role="radiogroup" aria-label="盲盒生成位置切换" @click.stop>
            <button
              type="button"
              role="radio"
              class="bbi-qact-seg-btn"
              :aria-checked="bonusCfg.displayMode !== 'drop'"
              :class="{ 'is-on': bonusCfg.displayMode !== 'drop' }"
              title="切换为文后展示（与主面板设置实时同步）"
              @click.stop="setBonusDisplayMode('floor')"
            >
              文后
            </button>
            <button
              type="button"
              role="radio"
              class="bbi-qact-seg-btn"
              :aria-checked="bonusCfg.displayMode === 'drop'"
              :class="{ 'is-on': bonusCfg.displayMode === 'drop' }"
              title="切换为掉落模式（与主面板设置实时同步）"
              @click.stop="setBonusDisplayMode('drop')"
            >
              掉落
            </button>
          </div>
        </div>
      </div>

      <!-- 极简底栏（安装特典集邮册时自动显现直达入口） -->
      <div class="bbi-qbar-foot" :class="{ 'has-album': stampAlbumState.connected }">
        <button type="button" class="bbi-qbar-foot-btn" title="打开柏宝绘主面板" @click="openMainPanel">
          <Icon name="palette" :size="12" />
          <span>主面板</span>
        </button>
        <button
          v-if="stampAlbumState.connected"
          type="button"
          class="bbi-qbar-foot-btn is-album"
          title="打开特典集邮册"
          @click="onOpenStampAlbum"
        >
          <Icon name="stamp" :size="12" />
          <span>集邮册</span>
        </button>
        <button type="button" class="bbi-qbar-foot-btn" title="查看请求历史" @click="openHistoryPage">
          <Icon name="history" :size="12" />
          <span>请求历史</span>
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* ① 挂件锚定本体：独立 fixed，展开面板时自身纹丝不动 */
.bbi-qbar-anchor {
  position: fixed;
  z-index: 9998;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  user-select: none;
  transition:
    transform 220ms var(--bbi-ease),
    opacity 200ms var(--bbi-ease);
}

.bbi-qbar-anchor.is-dragging {
  transition: none;
}

.bbi-qbar-anchor.is-idle {
  opacity: 0.9;
}

.bbi-qbar-anchor.is-half-hidden {
  opacity: 0.62;
}

.bbi-qbar-anchor:hover,
.bbi-qbar-anchor.is-open,
.bbi-qbar-anchor.is-dragging,
.bbi-qbar-anchor.is-drop {
  opacity: 1;
}

.bbi-qbar-trigger {
  cursor: grab;
  touch-action: none;
  max-width: min(90vw, 310px);
}

.bbi-qbar-anchor.is-dragging .bbi-qbar-trigger {
  cursor: grabbing;
}

.bbi-qbar-trigger--custom,
.bbi-qbar-trigger--ornament {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* —— 原地变身：精巧晃动小礼盒 —— */
.bbi-qbar-gift-orb {
  position: relative;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: radial-gradient(circle at 38% 32%, rgba(255, 248, 228, 0.96), rgba(244, 218, 174, 0.9));
  border: 1.5px solid rgba(212, 162, 76, 0.72);
  box-shadow:
    0 5px 14px rgba(176, 120, 38, 0.28),
    0 0 0 2px rgba(244, 206, 128, 0.22);
}

.bbi-qbar-gift-body {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transform-origin: 50% 80%;
  animation: bbi-gift-wiggle 2.1s ease-in-out infinite;
  pointer-events: none;
}

@keyframes bbi-gift-wiggle {
  0%, 58%, 100% { transform: rotate(0deg) translateY(0); }
  66% { transform: rotate(-11deg) translateY(-1.5px); }
  74% { transform: rotate(10deg) translateY(-2px); }
  82% { transform: rotate(-7deg) translateY(-1px); }
  90% { transform: rotate(4deg) translateY(0); }
}

.bbi-qbar-gift-badge {
  position: absolute;
  top: -4px;
  left: -4px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 999px;
  background: #d94652;
  color: #ffffff;
  border: 1.5px solid #fffaf0;
  font-size: 10px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 5px rgba(180, 40, 56, 0.36);
  pointer-events: none;
}

.bbi-qbar-gift-spark {
  position: absolute;
  color: #e6a93c;
  font-size: 9.5px;
  pointer-events: none;
  animation: bbi-gift-twinkle 2.2s ease-in-out infinite;
}

.bbi-qbar-gift-spark.s1 {
  top: -4px;
  right: -2px;
}

.bbi-qbar-gift-spark.s2 {
  bottom: -1px;
  right: -4px;
  animation-delay: 0.9s;
}

@keyframes bbi-gift-twinkle {
  0%, 100% { opacity: 0.35; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.15); }
}

/* —— 极简胶囊（空闲为无字小圆钮，忙碌展开进度条） —— */
.bbi-qbar-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 172px;
  max-width: min(86vw, 272px);
  padding: 7px 12px;
  border-radius: 999px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  color: var(--bbi-ink);
  box-shadow: 0 6px 18px oklch(0 0 0 / 0.16);
}

.bbi-qbar-pill.is-idle-compact {
  min-width: 0;
  width: 34px;
  height: 34px;
  padding: 0;
  gap: 0;
  justify-content: center;
}

.bbi-qbar-pill.has-draft {
  border-color: var(--bbi-accent);
}

.bbi-qbar-draft-badge {
  position: absolute;
  top: -1px;
  left: -1px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bbi-accent);
  border: 1.5px solid var(--bbi-surface);
  box-shadow: 0 0 0 2px var(--bbi-accent-soft);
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
  to { transform: rotate(360deg); }
}

.bbi-qbar-done-ico {
  flex: 0 0 auto;
  color: var(--bbi-success, #22c55e);
}

.bbi-qbar-idle-ico {
  flex: 0 0 auto;
  color: var(--bbi-accent);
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

/* ② 独立 fixed 展开抽屉 */
.bbi-qbar-drawer {
  position: fixed;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  border-radius: 13px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  box-shadow: 0 16px 38px oklch(0 0 0 / 0.26);
  color: var(--bbi-ink);
  overflow-y: auto;
  overscroll-behavior: contain;
  user-select: none;
}

.bbi-qbar-section--queue {
  border-bottom: 1px solid var(--bbi-line);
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

.bbi-qbar-link.is-danger {
  color: var(--bbi-danger);
}

.bbi-qbar-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  max-height: 120px;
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

/* —— 特典掉落袋区 —— */
.bbi-qbar-drop-zone {
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--bbi-line);
}

.bbi-qbar-drop-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(218, 165, 76, 0.55);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, #e6a83c 16%, var(--bbi-surface)) 0%,
    color-mix(in srgb, #df6470 10%, var(--bbi-surface)) 100%
  );
  color: var(--bbi-ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: transform 120ms ease, filter 140ms ease;
}

.bbi-qbar-drop-card:hover {
  filter: brightness(1.03);
}

.bbi-qbar-drop-ico {
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(232, 168, 60, 0.2);
  color: #c97b18;
}

.bbi-qbar-drop-copy {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.bbi-qbar-drop-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 700;
}

.bbi-qbar-drop-num {
  padding: 0 6px;
  border-radius: 999px;
  background: #d94652;
  color: #ffffff;
  font-size: 10.5px;
  line-height: 1.5;
}

.bbi-qbar-drop-sub {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-qbar-drop-go {
  flex-shrink: 0;
  font-size: 11.5px;
  font-weight: 700;
  color: #c46e16;
}

.bbi-qbar-drop-mini {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px dashed var(--bbi-line-strong);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.bbi-qbar-drop-mini:hover {
  border-color: var(--bbi-accent);
}

.bbi-qbar-drop-mini-text {
  flex: 1 1 auto;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-qbar-drop-mini-go {
  color: var(--bbi-accent);
  font-weight: 600;
  flex-shrink: 0;
}

/* —— 目标楼层定位条 —— */
.bbi-qbar-floor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  background: var(--bbi-surface-2);
  border-bottom: 1px solid var(--bbi-line);
}

.bbi-qbar-floor-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}

.bbi-qbar-floor-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.bbi-qbar-step {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  font-family: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.bbi-qbar-step:hover:not(:disabled) {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.bbi-qbar-step:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.bbi-qbar-floor-num {
  min-width: 52px;
  text-align: center;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--bbi-ink);
}

.bbi-qbar-latest {
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--bbi-accent-soft, rgba(110, 145, 220, 0.45));
  background: color-mix(in srgb, var(--bbi-accent) 10%, var(--bbi-surface));
  color: var(--bbi-accent);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.bbi-qbar-floor-empty {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

/* —— 四项快捷操作按钮 —— */
.bbi-qbar-actions {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px;
}

.bbi-qact-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border: 1px solid var(--bbi-line);
  border-radius: 10px;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 140ms ease,
    background 140ms ease,
    transform 120ms ease;
}

.bbi-qact-btn:hover:not(:disabled) {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 8%, var(--bbi-surface));
}

.bbi-qact-btn:active:not(:disabled) {
  transform: scale(0.99);
}

.bbi-qact-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.bbi-qact-btn.is-accent {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 10%, var(--bbi-surface));
}

.bbi-qact-btn.is-danger:not(:disabled):hover {
  border-color: var(--bbi-danger, #d9534f);
  background: color-mix(in srgb, var(--bbi-danger, #d9534f) 8%, var(--bbi-surface));
}

.bbi-qact-ico {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  color: var(--bbi-accent);
}

.bbi-qact-btn.is-danger:not(:disabled) .bbi-qact-ico {
  color: var(--bbi-danger, #d9534f);
}

.bbi-qact-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}

.bbi-qact-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bbi-qact-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-qact-btn.is-danger:not(:disabled) .bbi-qact-title {
  color: var(--bbi-danger, #d9534f);
}

.bbi-qact-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bbi-accent);
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  flex-shrink: 0;
}

.bbi-qact-sub {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* —— 盲盒快捷行：左触发生成 + 右内嵌「文后 | 掉落」双向同步快切胶囊 —— */
.bbi-qact-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px 5px 9px;
  border: 1px solid var(--bbi-line);
  border-radius: 10px;
  background: var(--bbi-surface-2);
  transition: background 140ms ease, border-color 140ms ease;
}

.bbi-qact-row:hover:not(.is-disabled) {
  background: color-mix(in srgb, var(--bbi-accent) 9%, var(--bbi-surface));
  border-color: color-mix(in srgb, var(--bbi-accent) 42%, var(--bbi-line));
}

.bbi-qact-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.bbi-qact-main:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.bbi-qact-seg {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
}

.bbi-qact-seg-btn {
  padding: 3px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--bbi-ink-muted);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition: background 130ms ease, color 130ms ease;
}

.bbi-qact-seg-btn:hover:not(.is-on) {
  color: var(--bbi-ink);
}

.bbi-qact-seg-btn.is-on {
  background: var(--bbi-accent);
  color: #ffffff;
}

/* —— 极简底栏 —— */
.bbi-qbar-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 6px 8px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-qbar-foot-btn {
  flex: 1 1 0;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 5px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--bbi-ink-muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.bbi-qbar-foot-btn:hover {
  background: color-mix(in srgb, var(--bbi-accent) 10%, transparent);
  color: var(--bbi-ink);
}

/* —— 进出场过渡 —— */
.bbi-qfloat-enter-active,
.bbi-qfloat-leave-active {
  transition: opacity 0.2s var(--bbi-ease), transform 0.2s var(--bbi-ease);
}
.bbi-qfloat-enter-from,
.bbi-qfloat-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.96);
}

.bbi-qdrawer-enter-active,
.bbi-qdrawer-leave-active {
  transition: opacity 0.16s var(--bbi-ease), transform 0.16s var(--bbi-ease);
}
.bbi-qdrawer-enter-from,
.bbi-qdrawer-leave-to {
  opacity: 0;
  transform: translateY(-5px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .bbi-qbar-gift-body,
  .bbi-qbar-gift-spark {
    animation: none;
  }
}
</style>
