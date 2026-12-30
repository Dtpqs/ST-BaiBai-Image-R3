<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getBonusCategoryLabel } from '@/autoTag/bonusPresets';
import { rewriteBonusDropTagDraft } from '@/autoTag/runner';
import BuiltinBonusBox from '@/components/BuiltinBonusBox.vue';
import CustomThemeStage from '@/components/CustomThemeStage.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';
import { regenerateBonusDrop } from '@/floor/bonusDropRunner';
import {
  buildDropCompareEntries,
  currentChatBonusDrops,
  deleteBonusDropVersions,
  openAllUnopenedBonusDrops,
  removeBonusDrop,
  resolveDropVersions,
  selectBonusDropVersion,
  unopenedBonusDrops,
  updateBonusDropPrompt,
  type BonusDropItem,
  type BonusDropVersion,
} from '@/floor/bonusDropStore';
import { imageDownloadFileName, saveImageFile } from '@/floor/download';
import { openLightbox } from '@/floor/lightbox';
import PromptEditor, { type PromptEditorApplyOptions } from '@/floor/PromptEditor.vue';
import { openDetachedSlotCompare } from '@/floor/slotCompare';
import { promptHash } from '@/floor/storage';
import { backendStatus } from '@/generate';
import { openRegisteredStampAlbum, stampAlbumState } from '@/public/stampAlbumBridge';
import { copyText } from '@/st/clipboard';
import { formatPromptText, parseImageTagContent, serializeImageTag, type ImageTagContent } from '@/st/imageTagRegex';
import { resolveFloorAppearance } from '@/state/appearanceThemes';
import {
  activeQuickRerollPlan,
  ensureAppearanceSettings,
  ensureBonusSettings,
  findCustomAppearancePack,
  isFavoriteImage,
  settings,
  toggleFavoriteImage,
  type NaiPlan,
} from '@/state/settings';
import { sendToStudio } from '@/state/studioBridge';

const props = defineProps<{
  initialDropId?: string;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

/* ============ 极轻柔 Web Audio 合成开盒风铃音效（遵循 bonusCfg.boxSfx） ============ */
let sharedAudioCtx: AudioContext | null = null;
function playOpenChime(): void {
  if (!ensureBonusSettings().boxSfx) return;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new Ctx();
    if (sharedAudioCtx.state === 'suspended') void sharedAudioCtx.resume().catch(() => {});
    const now = sharedAudioCtx.currentTime;
    const freqs = [1046.5, 1318.5, 1568.0, 1975.5];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.048;
      const osc = sharedAudioCtx!.createOscillator();
      const gain = sharedAudioCtx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.042 / (1 + idx * 0.14), t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.72);
      osc.connect(gain).connect(sharedAudioCtx!.destination);
      osc.start(t);
      osc.stop(t + 0.76);
    });
  } catch {
    /* ignore */
  }
}

const open = ref(false);
const activeId = ref<string>(props.initialDropId ?? '');
const boxPhase = ref<'idle' | 'charging' | 'bursting'>('idle');
const busyDropId = ref<string>('');
const menuOpen = ref(false);
const promptOpen = ref(false);
const compareOpen = ref(false);
const lightboxOpen = ref(false);
const confirmOpen = ref(false);

/* —— 编辑提示词与 AI 重写状态 —— */
const editingDrop = ref<BonusDropItem | null>(null);
const editorBusy = ref(false);
const editorRewriting = ref(false);
const editorRewritten = ref(false);
let rewriteDraftSeq = 0;
const editorRewrittenDraft = ref<{ seq: number; content: ImageTagContent } | null>(null);
let rewriteAbort: AbortController | null = null;

const appearance = computed(() => ensureAppearanceSettings());
const bonusCfg = computed(() => ensureBonusSettings());
const naiActive = computed(() => settings.defaultBackend === 'nai');
const quickRerollPlan = computed(() => (naiActive.value ? activeQuickRerollPlan() : null));
const statusConfigured = computed(() => backendStatus().configured);

const allDrops = computed(() => currentChatBonusDrops.value);
const unopenedList = computed(() => unopenedBonusDrops.value);
const hasUnopened = computed(() => unopenedList.value.length > 0);
const openedBatch = computed(() => allDrops.value.filter(i => i.opened));

watch(
  openedBatch,
  list => {
    if (!list.length) {
      activeId.value = '';
      return;
    }
    if (!activeId.value || !list.some(i => i.id === activeId.value)) {
      activeId.value = list[0].id;
    }
  },
  { immediate: true },
);

const currentIndex = computed(() =>
  openedBatch.value.findIndex(i => i.id === activeId.value),
);
const currentItem = computed<BonusDropItem | null>(() =>
  currentIndex.value >= 0 ? openedBatch.value[currentIndex.value] : (openedBatch.value[0] ?? null),
);

/* —— 单张特典内的历史版本（与楼层 Card.vue 右下角 ◀ 1/2 ▶ 及 SlotCompareModal 完全同源） —— */
const currentVersions = computed<BonusDropVersion[]>(() =>
  currentItem.value ? resolveDropVersions(currentItem.value) : [],
);
const currentVersionIndex = computed(() => {
  const item = currentItem.value;
  if (!item || !currentVersions.value.length) return -1;
  const idx = currentVersions.value.findIndex(v => v.generationId === item.activeGenId);
  return idx >= 0 ? idx : currentVersions.value.length - 1;
});
const currentVersion = computed<BonusDropVersion | null>(() =>
  currentVersionIndex.value >= 0 ? currentVersions.value[currentVersionIndex.value] : null,
);
const versionPageable = computed(() => currentVersions.value.length > 1);
const oldVersionCount = computed(() => {
  const item = currentItem.value;
  if (!item) return 0;
  const curHash = promptHash(item.tag);
  return currentVersions.value.filter(v => promptHash(v.prompt || item.tag) !== curHash).length;
});
const canCompare = computed(() => currentVersions.value.length >= 2 || oldVersionCount.value > 0);
/** 当前展示图由旧提示词生成（例如刚修改了提示词但尚未重绘，或翻页回看旧提示词版本） */
const isStaleVersion = computed(() => {
  const item = currentItem.value;
  const ver = currentVersion.value;
  if (!item || !ver) return false;
  return promptHash(ver.prompt || item.tag) !== promptHash(item.tag);
});

const currentParsed = computed(() =>
  currentItem.value ? parseImageTagContent(currentItem.value.tag) : null,
);
const currentPromptText = computed(() =>
  currentParsed.value ? formatPromptText(currentParsed.value) : '',
);
const currentImageSrc = computed(() => {
  const ver = currentVersion.value;
  if (ver) return ver.rawPath.startsWith('/') ? ver.rawPath : `/${ver.path}`;
  const item = currentItem.value;
  if (!item) return '';
  return item.rawPath.startsWith('/') ? item.rawPath : `/${item.path}`;
});
const currentCategoryLabel = computed(() => {
  const item = currentItem.value;
  if (!item) return '';
  return getBonusCategoryLabel(bonusCfg.value, item.bonus.category, item.bonus.categoryLabel);
});
const currentFavorited = computed(() => {
  const path = currentVersion.value?.path ?? currentItem.value?.path ?? '';
  return path ? isFavoriteImage(path) : false;
});

/** 未拆礼盒的来源楼层汇总文案（无论攒了 1 张还是 N 张，只呈现 1 个礼盒一次拆完）。 */
const unopenedFloorSummary = computed(() => {
  const floors = [...new Set(unopenedList.value.map(i => i.floor))].sort((a, b) => a - b);
  if (!floors.length) return '';
  if (floors.length === 1) return `来自第 ${floors[0]} 楼`;
  if (floors.length <= 3) return `来自第 ${floors.join('、')} 楼`;
  return `来自第 ${floors[0]}～${floors[floors.length - 1]} 楼`;
});

const unopenedFirstCategoryLabel = computed(() => {
  const first = unopenedList.value[0];
  if (!first) return '';
  return getBonusCategoryLabel(bonusCfg.value, first.bonus.category, first.bonus.categoryLabel);
});

/** 拆盒礼盒皮肤：按本批首份掉落 ID 走美化设置解析（固定或随机均完整兼容）。 */
const resolvedSkin = computed(() => {
  const first = unopenedList.value[0];
  const seed = first ? `${first.chatId}:${first.floor}:${first.id}` : 'bonus-drop-default';
  return resolveFloorAppearance(appearance.value, bonusCfg.value.boxTheme, seed);
});
const customBonusPack = computed(() =>
  resolvedSkin.value.bonusCustomPackId
    ? findCustomAppearancePack('bonus', resolvedSkin.value.bonusCustomPackId)
    : null,
);

const isRegenerating = computed(() =>
  Boolean(currentItem.value && busyDropId.value === currentItem.value.id),
);

function dropThumbSrc(item: BonusDropItem): string {
  return item.rawPath.startsWith('/') ? item.rawPath : `/${item.path}`;
}

function selectIndex(idx: number): void {
  const target = openedBatch.value[idx];
  if (!target) return;
  activeId.value = target.id;
  promptOpen.value = false;
  menuOpen.value = false;
}

function stepBatch(delta: -1 | 1): void {
  if (openedBatch.value.length <= 1) return;
  const next = (currentIndex.value + delta + openedBatch.value.length) % openedBatch.value.length;
  selectIndex(next);
}

function stepVersion(delta: -1 | 1): void {
  const item = currentItem.value;
  if (!item || currentVersions.value.length <= 1) return;
  const nextIdx = currentVersionIndex.value + delta;
  const target = currentVersions.value[nextIdx];
  if (!target) return;
  selectBonusDropVersion(item.id, target.generationId);
}

let openTimer: ReturnType<typeof setTimeout> | null = null;
/** 无论攒了 1 张还是 N 张未拆掉落，只播 1 次开盒动画一次性全部拆开！ */
function triggerOpenAllBoxes(): void {
  if (!hasUnopened.value || boxPhase.value !== 'idle') return;
  boxPhase.value = 'charging';
  playOpenChime();
  openTimer = setTimeout(() => {
    boxPhase.value = 'bursting';
    const opened = openAllUnopenedBonusDrops();
    if (opened.length) activeId.value = opened[0].id;
    openTimer = setTimeout(() => {
      boxPhase.value = 'idle';
      openTimer = null;
    }, 220);
  }, 360);
}

function onToggleFavorite(): void {
  const path = currentVersion.value?.path ?? currentItem.value?.path;
  if (!path) return;
  const next = toggleFavoriteImage(path);
  toastr.info(next ? '已收藏到图库' : '已取消收藏', '画集特典');
}

function onOpenLightbox(): void {
  const item = currentItem.value;
  if (!item || !item.opened) return;
  const ver = currentVersion.value;
  lightboxOpen.value = true;
  openLightbox({
    src: currentImageSrc.value,
    favoritePath: ver?.path ?? item.path,
    prompt: currentPromptText.value,
    filename: imageDownloadFileName(currentImageSrc.value, item.character, ver?.generationId ?? item.id),
    onClosed: () => {
      lightboxOpen.value = false;
    },
  });
}

function onDownload(): void {
  const item = currentItem.value;
  if (!item) return;
  const ver = currentVersion.value;
  saveImageFile(
    currentImageSrc.value,
    imageDownloadFileName(currentImageSrc.value, item.character, ver?.generationId ?? item.id),
  );
}

async function onCopyPrompt(): Promise<void> {
  if (!currentPromptText.value) return;
  const ok = await copyText(currentPromptText.value);
  if (ok) toastr.success('提示词已复制', '画集特典');
}

function onSendToStudio(): void {
  const item = currentItem.value;
  const ver = currentVersion.value;
  const parsed = currentParsed.value;
  if (!item || !parsed) return;
  emit('close');
  sendToStudio({
    mode: 'img2img',
    sourceHint: 'gallery',
    baseImageUrl: currentImageSrc.value,
    imageKey: ver?.path ?? item.path,
    prompt: parsed.tag,
    nl: parsed.nl,
    negative: parsed.negative,
    characters: parsed.characters,
    seed: ver?.seed ?? item.seed ?? undefined,
    meta: ver?.meta ?? item.meta,
    linkedCharName: item.character,
  });
}

function onOpenAlbum(): void {
  emit('close');
  openRegisteredStampAlbum();
}

function onOpenCompare(): void {
  const item = currentItem.value;
  if (!item || !canCompare.value) return;
  const targetDropId = item.id;
  compareOpen.value = true;
  openDetachedSlotCompare({
    readItems: () => {
      const live = currentChatBonusDrops.value.find(d => d.id === targetDropId);
      return live ? buildDropCompareEntries(live) : [];
    },
    activeGenId: currentVersion.value?.generationId ?? item.activeGenId ?? '',
    allowRestorePrompt: true,
    onDeleteItems: async targets => {
      const ids = targets.map(t => t.generationId);
      return deleteBonusDropVersions(targetDropId, ids, { deleteFiles: true });
    },
    onRestorePrompt: async targetRawTag => {
      return Boolean(updateBonusDropPrompt(targetDropId, targetRawTag));
    },
    onClosed: () => {
      compareOpen.value = false;
    },
  });
}

async function onRegenerate(planOverride?: NaiPlan): Promise<void> {
  const item = currentItem.value;
  if (!item || busyDropId.value) return;
  busyDropId.value = item.id;
  try {
    const updated = await regenerateBonusDrop(item.id, {
      ...(planOverride ? { naiPlanOverride: planOverride } : {}),
    });
    if (updated) {
      toastr.success(
        planOverride
          ? `画集特典「${updated.bonus.title}」已按快捷重Roll绘制新版本`
          : `画集特典「${updated.bonus.title}」已重绘新版本（旧图保留可对比）`,
        '画集特典',
      );
    }
  } finally {
    busyDropId.value = '';
  }
}

function onOpenPromptEditor(): void {
  const item = currentItem.value;
  if (!item || busyDropId.value) return;
  editorRewriting.value = false;
  editorRewritten.value = false;
  editorRewrittenDraft.value = null;
  editingDrop.value = item;
}

function closePromptEditor(): void {
  if (editorBusy.value) return;
  rewriteAbort?.abort();
  rewriteAbort = null;
  editorRewriting.value = false;
  editingDrop.value = null;
}

async function onPromptEditorApply(
  nextContent: ImageTagContent,
  regenerate: boolean,
  applyOpts?: PromptEditorApplyOptions,
): Promise<void> {
  const target = editingDrop.value;
  if (!target) return;
  const preserved: ImageTagContent = {
    ...nextContent,
    bonus: target.bonus,
  };
  const nextTag = serializeImageTag(preserved);

  if (!regenerate) {
    updateBonusDropPrompt(target.id, nextTag);
    editingDrop.value = null;
    toastr.success('特典提示词已更新，点右上角重绘即可按新词出图并对比', '画集特典');
    return;
  }

  editorBusy.value = true;
  busyDropId.value = target.id;
  try {
    const activeSeed = currentVersion.value?.seed ?? target.seed;
    const updated = await regenerateBonusDrop(target.id, {
      contentOverride: preserved,
      seedOverride: applyOpts?.lockSeed && activeSeed !== null ? activeSeed : undefined,
      naiPlanOverride: applyOpts?.naiPlanOverride,
    });
    if (updated) {
      editingDrop.value = null;
      toastr.success(`画集特典「${updated.bonus.title}」已按新提示词出图（右下角可翻页对比）`, '画集特典');
    }
  } finally {
    editorBusy.value = false;
    busyDropId.value = '';
  }
}

async function onPromptEditorRewrite(
  instruction: string,
  _directorModeId?: string,
  currentDraft?: ImageTagContent,
): Promise<void> {
  const target = editingDrop.value;
  if (!target || editorRewriting.value || editorBusy.value) return;
  rewriteAbort?.abort();
  const controller = new AbortController();
  rewriteAbort = controller;
  editorRewriting.value = true;
  editorRewritten.value = false;
  try {
    const nextDraft = await rewriteBonusDropTagDraft({
      floor: target.floor,
      origTag: target.tag,
      instruction,
      signal: controller.signal,
      currentDraft,
    });
    if (controller.signal.aborted || editingDrop.value?.id !== target.id) return;
    editorRewrittenDraft.value = { seq: ++rewriteDraftSeq, content: nextDraft };
    editorRewritten.value = true;
  } catch (error) {
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
    toastr.error(error instanceof Error ? error.message : String(error), 'AI 重写失败');
  } finally {
    if (rewriteAbort === controller) rewriteAbort = null;
    editorRewriting.value = false;
  }
}

function onCancelRewrite(): void {
  rewriteAbort?.abort();
  rewriteAbort = null;
  editorRewriting.value = false;
}

function onDiscardRewriteDraft(): void {
  editorRewritten.value = false;
  editorRewrittenDraft.value = null;
}

async function onDeleteCurrent(): Promise<void> {
  const item = currentItem.value;
  const ver = currentVersion.value;
  if (!item || busyDropId.value) return;

  if (currentVersions.value.length > 1 && ver) {
    let ok = false;
    confirmOpen.value = true;
    try {
      ok = await confirmDialog({
        title: '删除当前这张图',
        text: `确定删除「${item.bonus.title}」的当前版本（第 ${currentVersionIndex.value + 1}/${currentVersions.value.length} 张）吗？其余版本不受影响。`,
        confirmText: '删除',
      });
    } finally {
      confirmOpen.value = false;
    }
    if (!ok) return;
    await deleteBonusDropVersions(item.id, [ver.generationId], { deleteFiles: true });
    toastr.info('已删除当前版本图片', '画集特典');
    return;
  }

  let ok = false;
  confirmOpen.value = true;
  try {
    ok = await confirmDialog({
      title: '移出本次展示',
      text: `确定将「${item.bonus.title}」从当前展示中移除吗？（原图仍会安全保留在图库与集邮册中。）`,
      confirmText: '移出',
    });
  } finally {
    confirmOpen.value = false;
  }
  if (!ok) return;
  await removeBonusDrop(item.id, { deleteFile: false });
  toastr.info('已移出当前展示（图库原图已保留）', '画集特典');
}

function onKeydown(e: KeyboardEvent): void {
  if (editingDrop.value || compareOpen.value || lightboxOpen.value || confirmOpen.value) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  } else if (!hasUnopened.value && e.key === 'ArrowLeft') {
    stepBatch(-1);
  } else if (!hasUnopened.value && e.key === 'ArrowRight') {
    stepBatch(1);
  }
}

onMounted(() => {
  requestAnimationFrame(() => {
    open.value = true;
  });
  document.addEventListener('keydown', onKeydown, true);
});

onBeforeUnmount(() => {
  if (openTimer) clearTimeout(openTimer);
  rewriteAbort?.abort();
  document.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <ModalMask :open="open && !closing" top-layer @close="emit('close')">
    <div
      class="bbi-modal bbi-bds-modal"
      role="dialog"
      aria-modal="true"
      aria-label="画集特典盲盒"
      @click.stop
    >
      <!-- 极简顶栏 -->
      <header class="bbi-modal-head bbi-bds-head">
        <div class="bbi-bds-head-left">
          <Icon name="gift" :size="15" class="bbi-bds-head-ico" />
          <span class="bbi-modal-title">
            <template v-if="hasUnopened">
              画集特典掉落
            </template>
            <template v-else-if="openedBatch.length > 1">
              画集特典（{{ openedBatch.length }}）
            </template>
            <template v-else>
              画集特典
            </template>
          </span>
        </div>
        <div class="bbi-bds-head-right">
          <button
            v-if="stampAlbumState.connected"
            type="button"
            class="bbi-btn bbi-btn-sm bbi-bds-album-btn"
            title="打开特典集邮册查看全部收藏"
            @click="onOpenAlbum"
          >
            <Icon name="stamp" :size="12" /> 集邮册
          </button>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="emit('close')">
            <Icon name="close" />
          </button>
        </div>
      </header>

      <!-- 舞台主体 -->
      <div class="bbi-bds-body">
        <!-- 状态 A：无论攒了 1 张还是多张未拆掉落，统一只展示 1 个礼盒、只播 1 次开盒动画 -->
        <div v-if="hasUnopened" class="bbi-bds-unopened-stage">
          <div class="bbi-bds-meta-row">
            <span v-if="unopenedList.length > 1" class="bbi-bds-count-chip">
              内含 {{ unopenedList.length }} 份画集特典
            </span>
            <span v-if="unopenedFloorSummary" class="bbi-bds-floor-chip">{{ unopenedFloorSummary }}</span>
            <span v-if="unopenedList.length === 1 && unopenedFirstCategoryLabel" class="bbi-bds-cat-chip">
              {{ unopenedFirstCategoryLabel }}
            </span>
          </div>

          <button
            type="button"
            class="bbi-bds-box-stage"
            :class="`is-${boxPhase}`"
            aria-label="点击开启盲盒"
            @click="triggerOpenAllBoxes"
          >
            <CustomThemeStage
              v-if="customBonusPack"
              slot="bonus"
              :html="customBonusPack.html"
              :css="customBonusPack.css"
              :tokens="{
                title: '画集特典掉落',
                count: unopenedList.length,
                label: unopenedFloorSummary || '点击开启盲盒',
              }"
              :state-attrs="{ 'data-phase': boxPhase }"
            />
            <BuiltinBonusBox
              v-else
              :skin="resolvedSkin.bonusSkin"
              :phase="boxPhase"
              self-render-orrery
            />
          </button>

          <button
            type="button"
            class="bbi-btn bbi-btn-primary bbi-bds-open-btn"
            :disabled="boxPhase !== 'idle'"
            @click="triggerOpenAllBoxes"
          >
            <Icon name="sparkles" :size="14" />
            {{
              boxPhase === 'idle'
                ? unopenedList.length > 1
                  ? `点击开启全部 ${unopenedList.length} 份盲盒`
                  : '点击开启盲盒'
                : '正在开启…'
            }}
          </button>
          <p class="bbi-bds-open-hint">图片已提前绘制并收录进图库，点击一次全部揭晓</p>
        </div>

        <!-- 空态 -->
        <div v-else-if="!currentItem" class="bbi-bds-empty">
          <Icon name="gift" :size="30" class="bbi-bds-empty-ico" />
          <p class="bbi-bds-empty-title">当前没有待拆的特典掉落</p>
          <p class="bbi-bds-empty-sub">
            所有已拆特典均已永久保存至图库「特典」分页{{ stampAlbumState.connected ? '与特典集邮册' : '' }}。
          </p>
        </div>

        <!-- 状态 B：一次拆完后的高清展示，直接复用楼层 Card 同源的「右上角 ⋯ 悬浮组 + 右下角 ◀ 1/2 ▶ 对比槽」 -->
        <div v-else class="bbi-bds-opened-stage">
          <div class="bbi-bds-opened-head">
            <div class="bbi-bds-opened-title-row">
              <span class="bbi-bds-opened-title">{{ currentItem.bonus.title }}</span>
              <span class="bbi-bds-cat-chip">{{ currentCategoryLabel }}</span>
              <span class="bbi-bds-floor-chip">第 {{ currentItem.floor }} 楼</span>
            </div>
            <p v-if="currentItem.bonus.note" class="bbi-bds-note">「{{ currentItem.bonus.note }}」</p>
          </div>

          <div
            class="bbi-bds-frame bbi-figure__stage"
            :class="{ 'is-busy': isRegenerating }"
            @click="menuOpen = false"
          >
            <img
              :src="currentImageSrc"
              :alt="currentItem.bonus.title"
              class="bbi-bds-img"
              @click.stop="menuOpen ? (menuOpen = false) : onOpenLightbox()"
            />

            <!-- 提示词已改角标（与楼层卡片完全一致） -->
            <span v-if="isStaleVersion && !isRegenerating" class="bbi-figure__badge">旧提示词</span>

            <!-- 右上角 ⋯ 悬浮收纳操作组（100% 复用楼层 Card 同一套图标与交互） -->
            <span
              v-if="!isRegenerating"
              class="bbi-figure__actions"
              :data-open="menuOpen ? '1' : ''"
              @click.stop
            >
              <button
                class="bbi-fab bbi-figure__more"
                type="button"
                title="更多操作"
                :aria-expanded="menuOpen"
                @click="menuOpen = !menuOpen"
              >
                <Icon name="more" :size="15" />
              </button>
              <span class="bbi-figure__menu">
                <button
                  v-if="quickRerollPlan"
                  class="bbi-fab bbi-fab--quick-reroll"
                  type="button"
                  :disabled="!statusConfigured"
                  :title="
                    statusConfigured
                      ? `快捷重Roll · ${quickRerollPlan.name || '未命名方案'}`
                      : '请先在柏宝绘「渠道」页完成配置'
                  "
                  @click="menuOpen = false; onRegenerate(quickRerollPlan)"
                >
                  <Icon name="refresh-k" :size="15" />
                </button>
                <button
                  class="bbi-fab"
                  type="button"
                  :disabled="!statusConfigured"
                  :title="statusConfigured ? '重绘（保留旧图可对比）' : '请先在柏宝绘「渠道」页完成配置'"
                  @click="menuOpen = false; onRegenerate()"
                >
                  <Icon name="refresh" :size="15" />
                </button>
                <button
                  class="bbi-fab"
                  :class="{ 'bbi-fab--fav': currentFavorited }"
                  type="button"
                  :title="currentFavorited ? '取消收藏' : '收藏到图库'"
                  :aria-pressed="currentFavorited"
                  @click="menuOpen = false; onToggleFavorite()"
                >
                  <Icon :name="currentFavorited ? 'star-fill' : 'star'" :size="15" />
                </button>
                <button
                  class="bbi-fab"
                  type="button"
                  title="导入绘台（图生图 / 重绘 / 修图）"
                  @click="menuOpen = false; onSendToStudio()"
                >
                  <Icon name="send-studio" :size="15" />
                </button>
                <button
                  class="bbi-fab"
                  type="button"
                  title="下载这张图"
                  @click="menuOpen = false; onDownload()"
                >
                  <Icon name="download" :size="15" />
                </button>
                <button
                  v-if="canCompare"
                  class="bbi-fab"
                  type="button"
                  :title="
                    oldVersionCount > 0
                      ? `挑图与版本对比（含 ${oldVersionCount} 张旧提示词版本）`
                      : '并排挑图与清理废片'
                  "
                  @click="menuOpen = false; onOpenCompare()"
                >
                  <Icon name="columns" :size="15" />
                </button>
                <button
                  class="bbi-fab bbi-fab--danger"
                  type="button"
                  :title="currentVersions.length > 1 ? '删除当前这张版本图' : '从本次展示移出（图库原图保留）'"
                  @click="menuOpen = false; onDeleteCurrent()"
                >
                  <Icon name="trash" :size="15" />
                </button>
                <button
                  class="bbi-fab"
                  type="button"
                  title="编辑提示词 / AI 重写"
                  @click="menuOpen = false; onOpenPromptEditor()"
                >
                  <Icon name="edit" :size="15" />
                </button>
                <button
                  v-if="currentPromptText"
                  class="bbi-fab"
                  :class="{ 'bbi-fab--on': promptOpen }"
                  type="button"
                  title="查看提示词"
                  :aria-expanded="promptOpen"
                  @click="menuOpen = false; promptOpen = !promptOpen"
                >
                  <Icon name="text" :size="15" />
                </button>
              </span>
            </span>

            <!-- 右下角同槽历史版本翻页胶囊（点计数直达全站同源 SlotCompareModal 并排对比） -->
            <span v-if="versionPageable && !isRegenerating" class="bbi-figure__pager" @click.stop>
              <button
                class="bbi-figure__pager-btn"
                type="button"
                title="上一版本"
                :disabled="currentVersionIndex <= 0"
                @click="stepVersion(-1)"
              >
                ◀
              </button>
              <button
                class="bbi-figure__pager-count"
                type="button"
                title="点击打开并排挑图与版本对比"
                @click="onOpenCompare"
              >
                {{ currentVersionIndex + 1 }}/{{ currentVersions.length }}
              </button>
              <button
                class="bbi-figure__pager-btn"
                type="button"
                title="下一版本"
                :disabled="currentVersionIndex >= currentVersions.length - 1"
                @click="stepVersion(1)"
              >
                ▶
              </button>
            </span>

            <div v-if="isRegenerating" class="bbi-bds-busy-mask">
              <span class="bbi-bds-spin" />
              <span>正在重新绘制…</span>
            </div>
          </div>

          <p v-if="isStaleVersion && !isRegenerating" class="bbi-bds-stale-warn">
            提示词已修改，上图由旧提示词生成；点右上角 ⋯ 重绘按新提示词出图，旧图自动留存对比
          </p>

          <!-- 展开提示词面板（复用 Card 样式 + 一键复制） -->
          <div v-if="promptOpen && currentPromptText" class="bbi-bds-prompt-wrap">
            <pre class="bbi-bds-prompt-box">{{ currentPromptText }}</pre>
            <button
              type="button"
              class="bbi-bds-prompt-copy"
              title="复制提示词"
              @click="onCopyPrompt"
            >
              <Icon name="copy" :size="13" />
            </button>
          </div>

          <!-- 本批多张时显示迷你缩略图切换带（点哪张看哪张，不必重复拆盒） -->
          <div v-if="openedBatch.length > 1" class="bbi-bds-thumbs" role="listbox" aria-label="本次拆获特典列表">
            <button
              v-for="(item, idx) in openedBatch"
              :key="item.id"
              type="button"
              class="bbi-bds-thumb"
              :class="{ 'is-active': item.id === currentItem.id }"
              :title="`${item.bonus.title}（第 ${item.floor} 楼）`"
              @click="selectIndex(idx)"
            >
              <img :src="dropThumbSrc(item)" :alt="item.bonus.title" loading="lazy" />
              <span class="bbi-bds-thumb-idx">{{ idx + 1 }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- 多张已拆时的底部批次切换导览 -->
      <footer v-if="!hasUnopened && openedBatch.length > 1" class="bbi-modal-foot bbi-bds-foot">
        <div class="bbi-bds-pager">
          <button type="button" class="bbi-btn bbi-btn-sm" @click="stepBatch(-1)">
            ‹ 上一张
          </button>
          <span class="bbi-bds-page-num">{{ currentIndex + 1 }} / {{ openedBatch.length }}</span>
          <button type="button" class="bbi-btn bbi-btn-sm" @click="stepBatch(1)">
            下一张 ›
          </button>
        </div>
        <span class="bbi-bds-foot-note">已自动存进图库「特典」</span>
      </footer>
    </div>
  </ModalMask>

  <!-- 复用全站编辑提示词弹窗（完整接通掉落特典 AI 重写，自动锁定隐藏导演模式切换） -->
  <PromptEditor
    v-if="editingDrop"
    :content="parseImageTagContent(editingDrop.tag)"
    :rewritten-draft="editorRewrittenDraft"
    :history-count="currentVersions.length"
    :configured="statusConfigured"
    :current-seed="currentVersion?.seed ?? editingDrop.seed"
    :busy="editorBusy"
    :rewriting="editorRewriting"
    :rewritten="editorRewritten"
    @apply="onPromptEditorApply"
    @rewrite="onPromptEditorRewrite"
    @cancel-rewrite="onCancelRewrite"
    @discard-draft="onDiscardRewriteDraft"
    @close="closePromptEditor"
  />
</template>

<style scoped>
.bbi-bds-modal {
  width: min(468px, calc(100vw - 24px));
  max-height: min(92dvh, 780px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bbi-bds-head {
  gap: 8px;
}

.bbi-bds-head-left {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.bbi-bds-head-ico {
  color: var(--bbi-accent);
  flex-shrink: 0;
}

.bbi-bds-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.bbi-bds-album-btn {
  font-size: 11.5px;
}

.bbi-bds-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px 2px 10px;
  display: flex;
  flex-direction: column;
}

.bbi-bds-empty {
  margin: auto;
  padding: 36px 18px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.bbi-bds-empty-ico {
  color: var(--bbi-ink-muted);
  opacity: 0.55;
}

.bbi-bds-empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-bds-empty-sub {
  margin: 0;
  max-width: 340px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--bbi-ink-muted);
}

/* —— 未拆单礼盒舞台（无论攒多少张只展示 1 个礼盒、只播 1 次动画） —— */
.bbi-bds-unopened-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 18px 12px 14px;
  border-radius: 14px;
  background: radial-gradient(
    circle at 50% 42%,
    color-mix(in srgb, var(--bbi-accent) 13%, var(--bbi-surface-2)) 0%,
    var(--bbi-surface-2) 72%
  );
  border: 1px solid var(--bbi-line);
}

.bbi-bds-meta-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bbi-bds-count-chip {
  padding: 2px 9px;
  border-radius: 999px;
  background: #d94652;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
}

.bbi-bds-floor-chip,
.bbi-bds-cat-chip {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.bbi-bds-floor-chip {
  background: color-mix(in srgb, var(--bbi-accent) 13%, var(--bbi-surface));
  color: var(--bbi-accent);
}

.bbi-bds-cat-chip {
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-muted);
}

.bbi-bds-box-stage {
  width: 210px;
  height: 196px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  cursor: pointer;
  padding: 0;
  transition: transform 200ms ease;
}

.bbi-bds-box-stage:hover {
  transform: translateY(-3px) scale(1.03);
}

.bbi-bds-box-stage.is-charging {
  animation: bbi-bds-shake 0.36s ease-in-out infinite;
}

.bbi-bds-box-stage.is-bursting {
  transform: scale(1.16);
  opacity: 0.2;
  transition: transform 220ms ease, opacity 220ms ease;
}

@keyframes bbi-bds-shake {
  0%, 100% { transform: rotate(0deg) scale(1.03); }
  25% { transform: rotate(-6deg) scale(1.06); }
  50% { transform: rotate(6deg) scale(1.08); }
  75% { transform: rotate(-4deg) scale(1.05); }
}

.bbi-bds-open-btn {
  padding: 8px 22px;
  border-radius: 999px;
  font-weight: 600;
}

.bbi-bds-open-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

/* —— 已拆大图展示区 —— */
.bbi-bds-opened-stage {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.bbi-bds-opened-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bbi-bds-opened-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bbi-bds-opened-title {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--bbi-ink);
}

.bbi-bds-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.48;
  color: var(--bbi-ink-muted);
  font-style: italic;
}

/* 贴身相框：按图片真实宽高比自适应包裹，彻底消除左右/上下多余灰条，右上角 ⋯ 与右下角对比胶囊严丝合缝贴在画面上 */
.bbi-bds-frame {
  position: relative;
  width: fit-content;
  max-width: 100%;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  overflow: hidden;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.08);
}

.bbi-bds-img {
  display: block;
  max-width: 100%;
  max-height: min(58dvh, 520px);
  width: auto;
  height: auto;
  object-fit: contain;
  cursor: zoom-in;
}

/* —— 与楼层 Card.vue 100% 同源的右上角 ⋯ 悬浮操作组 & 左上角旧提示词角标 & 右下角 ◀ 1/2 ▶ 对比翻页胶囊 —— */
.bbi-figure__badge {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(4px);
  color: #ffd275;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 17px;
  pointer-events: none;
}

.bbi-figure__actions {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  display: flex;
  flex-direction: row-reverse;
  align-items: flex-start;
  gap: 6px;
  max-width: calc(100% - 16px);
}

.bbi-figure__more {
  opacity: 0.72;
  transition: opacity 160ms ease;
}

.bbi-figure__stage:hover .bbi-figure__more,
.bbi-figure__actions:focus-within .bbi-figure__more,
.bbi-figure__actions[data-open='1'] .bbi-figure__more {
  opacity: 1;
}

.bbi-figure__menu {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  opacity: 0;
  transform: translateX(4px);
  pointer-events: none;
  transition: opacity 160ms ease, transform 160ms ease;
}

@media (hover: hover) {
  .bbi-figure__actions:hover .bbi-figure__menu,
  .bbi-figure__actions:focus-within .bbi-figure__menu,
  .bbi-figure__actions[data-open='1'] .bbi-figure__menu {
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }
}

@media (hover: none) {
  .bbi-figure__menu {
    display: none;
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }
  .bbi-figure__actions[data-open='1'] .bbi-figure__menu {
    display: flex;
  }
}

.bbi-fab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.56);
  backdrop-filter: blur(4px);
  color: rgba(255, 255, 255, 0.92);
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.bbi-fab:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.74);
  color: #ffffff;
}

.bbi-fab:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bbi-fab--danger:hover:not(:disabled) {
  background: var(--bbi-danger, #d9534f);
  color: #ffffff;
}

.bbi-fab--on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink, #ffffff);
}

.bbi-fab--fav {
  color: #f6c453;
}

.bbi-fab--quick-reroll {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bbi-accent) 70%, #ffffff 30%);
  color: color-mix(in srgb, var(--bbi-accent) 45%, #ffffff 55%);
}

.bbi-fab--quick-reroll:hover:not(:disabled) {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink, #ffffff);
  box-shadow: none;
}

.bbi-figure__pager {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.56);
  backdrop-filter: blur(4px);
}

.bbi-figure__pager-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.9);
  font-size: 11px;
  cursor: pointer;
}

.bbi-figure__pager-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.18);
}

.bbi-figure__pager-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.bbi-figure__pager-count {
  padding: 2px 5px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.92);
  cursor: pointer;
  transition: background 140ms ease;
}

.bbi-figure__pager-count:hover {
  background: rgba(255, 255, 255, 0.18);
}

.bbi-bds-busy-mask {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(15, 18, 24, 0.56);
  backdrop-filter: blur(4px);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
}

.bbi-bds-spin {
  width: 20px;
  height: 20px;
  border: 2.5px solid rgba(255, 255, 255, 0.28);
  border-top-color: #ffffff;
  border-radius: 50%;
  animation: bbi-bds-rot 0.8s linear infinite;
}

@keyframes bbi-bds-rot {
  to { transform: rotate(360deg); }
}

.bbi-bds-stale-warn {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--bbi-warning, #c4821a);
}

/* —— 提示词展开面板（带复制按钮） —— */
.bbi-bds-prompt-wrap {
  position: relative;
}

.bbi-bds-prompt-box {
  margin: 0;
  padding: 9px 34px 9px 11px;
  border-radius: 9px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 160px;
  overflow-y: auto;
}

.bbi-bds-prompt-copy {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
  cursor: pointer;
}

.bbi-bds-prompt-copy:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

/* —— 本批多张缩略图切换带 —— */
.bbi-bds-thumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding: 2px 1px 4px;
}

.bbi-bds-thumb {
  position: relative;
  flex: 0 0 48px;
  width: 48px;
  height: 48px;
  padding: 0;
  border-radius: 8px;
  overflow: hidden;
  border: 2px solid transparent;
  background: var(--bbi-surface-2);
  cursor: pointer;
  opacity: 0.72;
  transition: border-color 140ms ease, opacity 140ms ease;
}

.bbi-bds-thumb:hover {
  opacity: 0.95;
}

.bbi-bds-thumb.is-active {
  border-color: var(--bbi-accent);
  opacity: 1;
}

.bbi-bds-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-bds-thumb-idx {
  position: absolute;
  right: 2px;
  bottom: 2px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 4px;
  background: rgba(15, 18, 24, 0.72);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
}

.bbi-bds-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-bds-pager {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: auto;
}

.bbi-bds-page-num {
  min-width: 44px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}

.bbi-bds-foot-note {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

@media (max-width: 520px) {
  .bbi-bds-modal {
    width: min(392px, calc(100vw - 20px));
    max-height: min(92dvh, 780px);
  }
  .bbi-bds-opened-stage {
    gap: 8px;
  }
  .bbi-bds-img {
    max-height: min(56dvh, 480px);
  }
  .bbi-bds-thumb {
    flex: 0 0 44px;
    width: 44px;
    height: 44px;
  }
  .bbi-bds-foot {
    gap: 6px;
  }
  .bbi-bds-foot-note {
    font-size: 11px;
  }
}
</style>
