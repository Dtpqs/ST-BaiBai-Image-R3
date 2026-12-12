<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';
import { openLightbox } from '@/floor/lightbox';
import { buildOldVersionIndexMap, diffPromptTags } from '@/floor/slotCompare';
import type { SlotVersionEntry } from '@/floor/storage';
import { formatGenerationMeta } from '@/generationMeta';
import { copyText } from '@/st/clipboard';
import { formatPromptText, parseImageTagContent } from '@/st/imageTagRegex';
import { isFavoriteImage, toggleFavoriteImage } from '@/state/settings';
import { modalHost } from '@/state/ui';

const props = defineProps<{
  items: readonly SlotVersionEntry[];
  activeGenId?: string;
  allowRestorePrompt?: boolean;
  busy?: boolean;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (e: 'delete-items', targets: Array<{ hash: string; generationId: string }>): void;
  (e: 'restore-prompt', rawTag: string): void;
  (e: 'close'): void;
}>();

const open = ref(false);
const viewMode = ref<'grid' | 'compare'>('grid');
/** 纯视图筛选：全部 / 仅当前词 / 仅旧词（绝不偷偷切进管理模式）。 */
const scopeFilter = ref<'all' | 'current' | 'old'>('all');
const selecting = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
/** 确认弹窗打开期间挡住 Esc 穿透关闭外层挑图窗。 */
const asking = ref(false);

function itemKey(item: SlotVersionEntry): string {
  return `${item.bucketHash}|${item.entry.generationId}`;
}

const currentCount = computed(() => props.items.filter(i => i.isCurrentVersion).length);
const oldVersionCount = computed(() => props.items.length - currentCount.value);
const hasOldVersions = computed(() => oldVersionCount.value > 0);

const visibleItems = computed(() => {
  if (scopeFilter.value === 'current') {
    return props.items.filter(i => i.isCurrentVersion);
  }
  if (scopeFilter.value === 'old') {
    return props.items.filter(i => !i.isCurrentVersion);
  }
  return [...props.items];
});

/* —— 双图对比 A / B 槽位 —— */
const leftKey = ref('');
const rightKey = ref('');
const showFullPrompts = ref(false);

function pickInitialComparePair(list: readonly SlotVersionEntry[]): [string, string] {
  if (!list.length) return ['', ''];
  if (list.length === 1) return [itemKey(list[0]), itemKey(list[0])];
  const latestCurrent = list.find(i => i.isCurrentVersion);
  const latestOld = list.find(i => !i.isCurrentVersion);
  if (latestCurrent && latestOld) {
    return [itemKey(latestCurrent), itemKey(latestOld)];
  }
  return [itemKey(list[0]), itemKey(list[1])];
}

function syncCompareSelection(): void {
  const list = props.items;
  if (!list.length) {
    leftKey.value = '';
    rightKey.value = '';
    return;
  }
  const keys = new Set(list.map(itemKey));
  const leftInvalid = !leftKey.value || !keys.has(leftKey.value);
  const rightInvalid = !rightKey.value || !keys.has(rightKey.value);
  if (leftInvalid || rightInvalid) {
    const [a, b] = pickInitialComparePair(list);
    if (leftInvalid && rightInvalid) {
      leftKey.value = a;
      rightKey.value = b;
    } else if (leftInvalid) {
      leftKey.value = a !== rightKey.value ? a : (list.find(i => itemKey(i) !== rightKey.value) ? itemKey(list.find(i => itemKey(i) !== rightKey.value)!) : a);
    } else if (rightInvalid) {
      rightKey.value = b !== leftKey.value ? b : (list.find(i => itemKey(i) !== leftKey.value) ? itemKey(list.find(i => itemKey(i) !== leftKey.value)!) : b);
    }
  }
}

watch(
  () => props.items,
  next => {
    const alive = new Set(next.map(itemKey));
    const pruned = new Set([...selectedKeys.value].filter(k => alive.has(k)));
    if (pruned.size !== selectedKeys.value.size) selectedKeys.value = pruned;
    if (scopeFilter.value === 'current' && !next.some(i => i.isCurrentVersion)) {
      scopeFilter.value = 'all';
    }
    if (scopeFilter.value === 'old' && !next.some(i => !i.isCurrentVersion)) {
      scopeFilter.value = 'all';
    }
    if (next.length < 2 && viewMode.value === 'compare') {
      viewMode.value = 'grid';
    }
    syncCompareSelection();
  },
  { immediate: true },
);

const leftItem = computed(() => props.items.find(i => itemKey(i) === leftKey.value) ?? props.items[0] ?? null);
const rightItem = computed(() => props.items.find(i => itemKey(i) === rightKey.value) ?? props.items[1] ?? props.items[0] ?? null);

const isCrossVersionCompare = computed(
  () => !!leftItem.value && !!rightItem.value && leftItem.value.bucketHash !== rightItem.value.bucketHash,
);

const tagDiff = computed(() => {
  if (!leftItem.value || !rightItem.value || !isCrossVersionCompare.value) return null;
  return diffPromptTags(leftItem.value.entry.prompt, rightItem.value.entry.prompt);
});

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function artistLabel(item: SlotVersionEntry): string {
  const artist = item.entry.meta?.artist;
  if (!artist) return '';
  return artist.name || '';
}

const oldVersionIndexMap = computed(() => buildOldVersionIndexMap(props.items));

function versionLabelOf(item: SlotVersionEntry): string {
  if (item.isCurrentVersion) return '当前词';
  const idx = oldVersionIndexMap.value.get(item.bucketHash) ?? 1;
  return `旧词 ${idx}`;
}

function optionLabel(item: SlotVersionEntry, index: number): string {
  const tag = versionLabelOf(item);
  const artist = artistLabel(item);
  const seed = typeof item.entry.seed === 'number' ? `#${item.entry.seed}` : '';
  const time = formatTime(item.entry.createdAt);
  return [`#${index + 1} [${tag}]`, artist, seed, time].filter(Boolean).join(' · ');
}

const compareSelectOptions = computed(() =>
  props.items.map((it, idx) => ({
    value: itemKey(it),
    label: optionLabel(it, idx),
  })),
);

function fullPromptOf(item: SlotVersionEntry): string {
  const text = formatPromptText(parseImageTagContent(item.entry.prompt));
  const lines = [text];
  if (typeof item.entry.seed === 'number') lines.push(`Seed: ${item.entry.seed}`);
  if (item.entry.meta) lines.push(formatGenerationMeta(item.entry.meta));
  return lines.filter(Boolean).join('\n\n');
}

function openPreview(item: SlotVersionEntry): void {
  // 双图对比视图可能包含当前网格筛选之外的版本，灯箱滑图队列改用完整列表防止错图
  const list = viewMode.value === 'compare' ? [...props.items] : visibleItems.value;
  const idx = Math.max(0, list.findIndex(i => itemKey(i) === itemKey(item)));
  openLightbox({
    src: item.entry.path,
    favoritePath: item.entry.path,
    prompt: fullPromptOf(item),
    items: list.map(i => ({
      src: i.entry.path,
      favoritePath: i.entry.path,
      prompt: fullPromptOf(i),
    })),
    initialIndex: idx,
  });
}

function toggleFav(item: SlotVersionEntry): void {
  const nowFav = toggleFavoriteImage(item.entry.path);
  toastr.success(nowFav ? '已加入图库收藏' : '已取消收藏', '图库');
}

function toggleSelect(item: SlotVersionEntry): void {
  const k = itemKey(item);
  const next = new Set(selectedKeys.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  selectedKeys.value = next;
}

function toggleSelectMode(): void {
  selecting.value = !selecting.value;
  selectedKeys.value = new Set();
}

const allVisibleSelected = computed(
  () => visibleItems.value.length > 0 && visibleItems.value.every(i => selectedKeys.value.has(itemKey(i))),
);

/** 管理模式下：一键全选 / 取消全选当前筛选列表（如在「旧词」下点一下即全选全部旧词）。 */
function toggleSelectAllVisible(): void {
  const next = new Set(selectedKeys.value);
  if (allVisibleSelected.value) {
    for (const item of visibleItems.value) next.delete(itemKey(item));
  } else {
    for (const item of visibleItems.value) next.add(itemKey(item));
  }
  selectedKeys.value = next;
}

function compareWithSelectedTwo(): void {
  const picked = props.items.filter(i => selectedKeys.value.has(itemKey(i)));
  if (picked.length !== 2) return;
  leftKey.value = itemKey(picked[0]);
  rightKey.value = itemKey(picked[1]);
  selecting.value = false;
  selectedKeys.value = new Set();
  viewMode.value = 'compare';
}

function sendToCompare(item: SlotVersionEntry): void {
  const k = itemKey(item);
  const other =
    props.items.find(i => itemKey(i) !== k && i.isCurrentVersion !== item.isCurrentVersion) ??
    props.items.find(i => itemKey(i) !== k) ??
    item;
  leftKey.value = k;
  rightKey.value = itemKey(other);
  viewMode.value = 'compare';
}

async function deleteOne(item: SlotVersionEntry): Promise<void> {
  if (props.busy || asking.value) return;
  asking.value = true;
  const ok = await confirmDialog({
    title: '删除这张图',
    text: '将删除这张图在聊天里的记录与本地图片文件，无法恢复。',
    confirmText: '删除',
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  emit('delete-items', [{ hash: item.bucketHash, generationId: item.entry.generationId }]);
}

async function keepOnlyThis(item: SlotVersionEntry): Promise<void> {
  if (props.busy || asking.value) return;
  const keepKey = itemKey(item);
  const targets = props.items.filter(i => itemKey(i) !== keepKey);
  if (!targets.length) {
    toastr.info('当前槽位只剩这一张图啦', '柏宝绘');
    return;
  }
  const extraHint = item.isCurrentVersion
    ? ''
    : '\n\n注：这张图属于旧提示词版本，清理后如需让正文提示词与它保持一致，可再点一次「恢复此词」。';
  asking.value = true;
  const ok = await confirmDialog({
    title: '仅保留这一张',
    text: `将保留这张图，并清理本槽位其余 ${targets.length} 张废片（含对应本地文件），清理后无法恢复。${extraHint}`,
    confirmText: `清理其余 ${targets.length} 张`,
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  emit(
    'delete-items',
    targets.map(i => ({ hash: i.bucketHash, generationId: i.entry.generationId })),
  );
}

async function deleteSelectedBatch(): Promise<void> {
  if (props.busy || asking.value || !selectedKeys.value.size) return;
  const targets = props.items.filter(i => selectedKeys.value.has(itemKey(i)));
  if (!targets.length) return;
  asking.value = true;
  const ok = await confirmDialog({
    title: '批量清理废片',
    text: `确定删除已选中的 ${targets.length} 张图片及其本地文件吗？删除后无法恢复。`,
    confirmText: `删除 ${targets.length} 张`,
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  selectedKeys.value = new Set();
  selecting.value = false;
  emit(
    'delete-items',
    targets.map(i => ({ hash: i.bucketHash, generationId: i.entry.generationId })),
  );
}

async function restorePrompt(item: SlotVersionEntry): Promise<void> {
  if (props.busy || asking.value || item.isCurrentVersion || !props.allowRestorePrompt) return;
  asking.value = true;
  const ok = await confirmDialog({
    title: '恢复此版本提示词',
    text: '会把本槽位的正文提示词切回这张旧图当初使用的版本，卡片会直接展示该版本图片（不重新消耗出图额度）；当前词的图片也会保留在历史里。',
    confirmText: '恢复此版本',
  });
  asking.value = false;
  if (!ok) return;
  emit('restore-prompt', item.entry.prompt);
}

async function copyItemPrompt(item: SlotVersionEntry): Promise<void> {
  await copyText(fullPromptOf(item), '已复制该版本提示词');
}

function requestClose(): void {
  if (props.busy || asking.value) return;
  emit('close');
}

watch(
  () => props.closing,
  v => {
    if (v) open.value = false;
  },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (asking.value) return;
  // 若下拉菜单、灯箱或删除确认框正在最顶层打开，放行 Esc 交给它们先关闭
  if (modalHost.value?.querySelector('.bbi-select-menu, .bbi-lb')) return;
  event.stopPropagation();
  requestClose();
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown, true);
  requestAnimationFrame(() => {
    open.value = true;
  });
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <ModalMask :open="open" top-layer @close="requestClose">
    <div
      class="bbi-modal bbi-sc-modal"
      role="dialog"
      aria-modal="true"
      aria-label="挑图与版本对比"
    >
      <!-- 固定顶栏：关闭键永远稳钉在最右上角，绝不折行跑偏 -->
      <header class="bbi-sc-head">
        <div class="bbi-sc-head-title">
          <span class="bbi-modal-title">挑图与版本对比</span>
          <span class="bbi-sc-stat">
            共 {{ items.length }} 张<template v-if="hasOldVersions"> · 含旧词 {{ oldVersionCount }} 张</template>
          </span>
        </div>
        <button class="bbi-icon-mini bbi-sc-close" type="button" title="关闭" aria-label="关闭" @click="requestClose">
          <Icon name="close" />
        </button>
      </header>

      <!-- 次级导航与工具栏：桌面一行收齐，手机端视图一行 + 4 枚胶囊严格单排不折两行 -->
      <div class="bbi-sc-subbar">
        <div class="bbi-segmented bbi-sc-seg" role="tablist" aria-label="视图模式">
          <button
            class="bbi-seg"
            :class="{ 'is-on': viewMode === 'grid' }"
            type="button"
            @click="viewMode = 'grid'"
          >
            <Icon name="grid" :size="12" /> 网格挑图
          </button>
          <button
            class="bbi-seg"
            :class="{ 'is-on': viewMode === 'compare' }"
            type="button"
            :disabled="items.length < 2"
            @click="viewMode = 'compare'"
          >
            <Icon name="columns" :size="12" /> 双图对比
          </button>
        </div>

        <div v-if="viewMode === 'grid'" class="bbi-sc-chip-row">
          <button
            v-if="hasOldVersions"
            class="bbi-sc-pill"
            :class="{ 'is-on': scopeFilter === 'all' }"
            type="button"
            @click="scopeFilter = 'all'"
          >
            全部 {{ items.length }}
          </button>
          <button
            v-if="hasOldVersions"
            class="bbi-sc-pill"
            :class="{ 'is-on': scopeFilter === 'current' }"
            type="button"
            @click="scopeFilter = 'current'"
          >
            当前词 {{ currentCount }}
          </button>
          <button
            v-if="hasOldVersions"
            class="bbi-sc-pill"
            :class="{ 'is-on': scopeFilter === 'old' }"
            type="button"
            @click="scopeFilter = 'old'"
          >
            旧词 {{ oldVersionCount }}
          </button>
          <button
            class="bbi-sc-pill"
            :class="{ 'is-on': selecting }"
            type="button"
            @click="toggleSelectMode"
          >
            <Icon name="checklist" :size="11" /> {{ selecting ? '退出' : '管理' }}
          </button>
        </div>
      </div>

      <!-- 批量管理激活条：仅进入多选后显示，支持一键全选当前筛选（含旧词）、对比 2 张或批量清理 -->
      <div v-if="viewMode === 'grid' && selecting" class="bbi-sc-batchbar">
        <span class="bbi-sc-batch-info">已选 {{ selectedKeys.size }} 张</span>
        <button
          class="bbi-sc-pill"
          type="button"
          :disabled="!visibleItems.length"
          @click="toggleSelectAllVisible"
        >
          {{ allVisibleSelected ? '取消全选' : '全选本类' }}
        </button>
        <button
          v-if="selectedKeys.size > 0"
          class="bbi-sc-pill"
          type="button"
          @click="selectedKeys = new Set()"
        >
          清空
        </button>
        <span class="bbi-sc-spacer" />
        <button
          v-if="selectedKeys.size === 2"
          class="bbi-btn bbi-btn-sm bbi-btn-primary"
          type="button"
          @click="compareWithSelectedTwo"
        >
          <Icon name="columns" :size="12" /> 对比 2 张
        </button>
        <button
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          :disabled="!selectedKeys.size || busy"
          @click="deleteSelectedBatch"
        >
          <Icon name="trash" :size="12" /> 删除 ({{ selectedKeys.size }})
        </button>
      </div>

      <!-- 中部滚动内容 -->
      <div class="bbi-sc-body">
        <!-- 网格挑图视图 -->
        <div v-if="viewMode === 'grid'" class="bbi-sc-grid">
          <article
            v-for="item in visibleItems"
            :key="itemKey(item)"
            class="bbi-sc-card"
            :class="{
              'is-selected': selectedKeys.has(itemKey(item)),
              'is-active': activeGenId && item.entry.generationId === activeGenId,
              'is-old': !item.isCurrentVersion,
            }"
          >
            <div class="bbi-sc-thumb-wrap" @click="selecting ? toggleSelect(item) : openPreview(item)">
              <img class="bbi-sc-thumb" :src="item.entry.path" alt="历史版本" loading="lazy" />

              <span class="bbi-sc-ver-badge" :class="item.isCurrentVersion ? 'is-cur' : 'is-old'">
                {{ versionLabelOf(item) }}
              </span>

              <button
                v-if="selecting"
                class="bbi-sc-check"
                :class="{ 'is-on': selectedKeys.has(itemKey(item)) }"
                type="button"
                aria-label="选择图片"
                @click.stop="toggleSelect(item)"
              >
                <Icon v-if="selectedKeys.has(itemKey(item))" name="check" :size="12" />
              </button>

              <button
                v-else
                class="bbi-sc-fav-btn"
                :class="{ 'is-on': isFavoriteImage(item.entry.path) }"
                type="button"
                :title="isFavoriteImage(item.entry.path) ? '取消收藏' : '收藏到图库'"
                @click.stop="toggleFav(item)"
              >
                <Icon :name="isFavoriteImage(item.entry.path) ? 'star-fill' : 'star'" :size="13" />
              </button>
            </div>

            <div class="bbi-sc-meta">
              <span class="bbi-sc-meta-line">
                <span v-if="artistLabel(item)" class="bbi-sc-meta-artist" :title="artistLabel(item)">
                  {{ artistLabel(item) }}
                </span>
                <span v-if="typeof item.entry.seed === 'number'" class="bbi-sc-meta-seed">
                  #{{ item.entry.seed }}
                </span>
                <span class="bbi-sc-meta-time">{{ formatTime(item.entry.createdAt) }}</span>
              </span>
            </div>

            <div class="bbi-sc-card-actions">
              <button
                v-if="items.length >= 2"
                class="bbi-sc-act"
                type="button"
                title="拿这张图和其他版本进行双图对比"
                @click="sendToCompare(item)"
              >
                <Icon name="columns" :size="12" /> 对比
              </button>
              <button
                v-if="!item.isCurrentVersion && allowRestorePrompt"
                class="bbi-sc-act is-accent"
                type="button"
                :disabled="busy"
                title="将正文提示词切回这张旧图的原提示词，不重新消耗生图额度"
                @click="restorePrompt(item)"
              >
                <Icon name="refresh" :size="12" /> 恢复此词
              </button>
              <button
                v-if="items.length > 1"
                class="bbi-sc-act"
                type="button"
                :disabled="busy"
                title="仅保留这一张，清理本槽位其余所有废片"
                @click="keepOnlyThis(item)"
              >
                <Icon name="check" :size="12" /> 仅留此张
              </button>
              <button
                class="bbi-sc-act is-danger"
                type="button"
                :disabled="busy"
                title="删除这张图"
                @click="deleteOne(item)"
              >
                <Icon name="trash" :size="12" />
              </button>
            </div>
          </article>
        </div>

        <!-- 双图对比视图（宽屏左右、手机上下，统一标注 图 A / 图 B） -->
        <div v-else class="bbi-sc-compare">
          <div class="bbi-sc-compare-cols">
            <!-- 图 A -->
            <div v-if="leftItem" class="bbi-sc-pane">
              <div class="bbi-sc-pane-head">
                <span class="bbi-sc-side-tag is-a">图 A</span>
                <BbiSelect
                  v-model="leftKey"
                  class="bbi-sc-select"
                  :options="compareSelectOptions"
                  aria-label="选择图 A 版本"
                  compact
                />
              </div>
              <div class="bbi-sc-pane-stage" @click="openPreview(leftItem)">
                <img class="bbi-sc-pane-img" :src="leftItem.entry.path" alt="图 A" />
                <span class="bbi-sc-ver-badge" :class="leftItem.isCurrentVersion ? 'is-cur' : 'is-old'">
                  {{ versionLabelOf(leftItem) }}
                </span>
              </div>
              <div class="bbi-sc-pane-foot">
                <button class="bbi-sc-act" type="button" @click="toggleFav(leftItem)">
                  <Icon :name="isFavoriteImage(leftItem.entry.path) ? 'star-fill' : 'star'" :size="12" />
                  {{ isFavoriteImage(leftItem.entry.path) ? '已收藏' : '收藏' }}
                </button>
                <button class="bbi-sc-act" type="button" @click="copyItemPrompt(leftItem)">
                  <Icon name="copy" :size="12" /> 复制词
                </button>
                <button
                  v-if="!leftItem.isCurrentVersion && allowRestorePrompt"
                  class="bbi-sc-act is-accent"
                  type="button"
                  :disabled="busy"
                  @click="restorePrompt(leftItem)"
                >
                  <Icon name="refresh" :size="12" /> 恢复此词
                </button>
                <button
                  v-if="items.length > 1"
                  class="bbi-sc-act"
                  type="button"
                  :disabled="busy"
                  @click="keepOnlyThis(leftItem)"
                >
                  <Icon name="check" :size="12" /> 仅留此张
                </button>
                <button
                  class="bbi-sc-act is-danger"
                  type="button"
                  :disabled="busy"
                  title="删除图 A"
                  @click="deleteOne(leftItem)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>

            <!-- 图 B -->
            <div v-if="rightItem" class="bbi-sc-pane">
              <div class="bbi-sc-pane-head">
                <span class="bbi-sc-side-tag is-b">图 B</span>
                <BbiSelect
                  v-model="rightKey"
                  class="bbi-sc-select"
                  :options="compareSelectOptions"
                  aria-label="选择图 B 版本"
                  compact
                />
              </div>
              <div class="bbi-sc-pane-stage" @click="openPreview(rightItem)">
                <img class="bbi-sc-pane-img" :src="rightItem.entry.path" alt="图 B" />
                <span class="bbi-sc-ver-badge" :class="rightItem.isCurrentVersion ? 'is-cur' : 'is-old'">
                  {{ versionLabelOf(rightItem) }}
                </span>
              </div>
              <div class="bbi-sc-pane-foot">
                <button class="bbi-sc-act" type="button" @click="toggleFav(rightItem)">
                  <Icon :name="isFavoriteImage(rightItem.entry.path) ? 'star-fill' : 'star'" :size="12" />
                  {{ isFavoriteImage(rightItem.entry.path) ? '已收藏' : '收藏' }}
                </button>
                <button class="bbi-sc-act" type="button" @click="copyItemPrompt(rightItem)">
                  <Icon name="copy" :size="12" /> 复制词
                </button>
                <button
                  v-if="!rightItem.isCurrentVersion && allowRestorePrompt"
                  class="bbi-sc-act is-accent"
                  type="button"
                  :disabled="busy"
                  @click="restorePrompt(rightItem)"
                >
                  <Icon name="refresh" :size="12" /> 恢复此词
                </button>
                <button
                  v-if="items.length > 1"
                  class="bbi-sc-act"
                  type="button"
                  :disabled="busy"
                  @click="keepOnlyThis(rightItem)"
                >
                  <Icon name="check" :size="12" /> 仅留此张
                </button>
                <button
                  class="bbi-sc-act is-danger"
                  type="button"
                  :disabled="busy"
                  title="删除图 B"
                  @click="deleteOne(rightItem)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>
          </div>

          <!-- 跨版本提示词差异面板 -->
          <section v-if="isCrossVersionCompare && tagDiff" class="bbi-sc-diff">
            <div class="bbi-sc-diff-head">
              <span class="bbi-sc-diff-title">
                跨版本提示词差异
                <span class="bbi-sc-diff-sub">相同画面词 {{ tagDiff.commonCount }} 项</span>
              </span>
              <button class="bbi-sc-pill" type="button" @click="showFullPrompts = !showFullPrompts">
                {{ showFullPrompts ? '收起完整提示词' : '查看完整提示词对照' }}
              </button>
            </div>

            <div class="bbi-sc-diff-grid">
              <div class="bbi-sc-diff-col">
                <span class="bbi-sc-diff-label is-a">仅图 A 独有 ({{ tagDiff.onlyA.length }})</span>
                <div v-if="tagDiff.onlyA.length" class="bbi-sc-diff-tags">
                  <span v-for="t in tagDiff.onlyA" :key="t" class="bbi-sc-diff-tag is-a">{{ t }}</span>
                </div>
                <span v-else class="bbi-sc-diff-empty">无独有画面词</span>
                <span v-if="tagDiff.charNamesA.length" class="bbi-sc-diff-chars">
                  角色：{{ tagDiff.charNamesA.join('、') }}
                </span>
              </div>

              <div class="bbi-sc-diff-col">
                <span class="bbi-sc-diff-label is-b">仅图 B 独有 ({{ tagDiff.onlyB.length }})</span>
                <div v-if="tagDiff.onlyB.length" class="bbi-sc-diff-tags">
                  <span v-for="t in tagDiff.onlyB" :key="t" class="bbi-sc-diff-tag is-b">{{ t }}</span>
                </div>
                <span v-else class="bbi-sc-diff-empty">无独有画面词</span>
                <span v-if="tagDiff.charNamesB.length" class="bbi-sc-diff-chars">
                  角色：{{ tagDiff.charNamesB.join('、') }}
                </span>
              </div>
            </div>

            <div v-if="showFullPrompts && leftItem && rightItem" class="bbi-sc-full-prompts">
              <pre class="bbi-sc-prompt-pre">{{ fullPromptOf(leftItem) }}</pre>
              <pre class="bbi-sc-prompt-pre">{{ fullPromptOf(rightItem) }}</pre>
            </div>
          </section>
          <p v-else class="bbi-sc-same-note">
            两张图来自同一提示词版本，点击图片可 1:1 放大。
          </p>
        </div>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-sc-modal {
  max-width: min(calc(100vw - 16px), 960px);
  width: min(calc(100vw - 16px), 960px);
  max-height: min(90dvh, 880px);
  padding: 0;
  gap: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

/* 顶栏永不折行，关闭钮稳稳钉死在最右上角 */
.bbi-sc-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 10px;
  padding: 12px 14px 12px 16px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  box-sizing: border-box;
}

.bbi-sc-head-title {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-sc-close {
  flex: 0 0 auto;
  margin-left: auto;
}

.bbi-sc-stat {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  white-space: nowrap;
}

.bbi-sc-seg {
  height: 30px;
  flex: 0 0 auto;
}

.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

.bbi-sc-subbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 14px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  box-sizing: border-box;
}

.bbi-sc-chip-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
  max-width: 100%;
}
.bbi-sc-chip-row::-webkit-scrollbar {
  display: none;
}

.bbi-sc-batchbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 7px 14px;
  border-bottom: 1px solid var(--bbi-line);
  background: color-mix(in srgb, var(--bbi-accent) 7%, var(--bbi-surface));
  box-sizing: border-box;
}

.bbi-sc-batch-info {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-accent);
}

.bbi-sc-spacer {
  flex: 1 1 auto;
}

.bbi-sc-pill {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.bbi-sc-pill:hover,
.bbi-sc-pill.is-on {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 9%, var(--bbi-surface));
}

.bbi-sc-body {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 14px 16px;
  box-sizing: border-box;
}

/* —— 网格挑图 —— */
.bbi-sc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 10px;
  min-width: 0;
}

.bbi-sc-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  overflow: hidden;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.bbi-sc-card.is-active {
  border-color: color-mix(in srgb, var(--bbi-accent) 55%, var(--bbi-line));
}
.bbi-sc-card.is-selected {
  border-color: var(--bbi-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--bbi-accent) 22%, transparent);
}

.bbi-sc-thumb-wrap {
  position: relative;
  aspect-ratio: 3 / 4;
  background: var(--bbi-surface-2);
  overflow: hidden;
  cursor: pointer;
}

.bbi-sc-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-sc-ver-badge {
  position: absolute;
  top: 7px;
  left: 7px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  backdrop-filter: blur(6px);
}
.bbi-sc-ver-badge.is-cur {
  background: rgba(24, 28, 36, 0.72);
  color: #fff;
}
.bbi-sc-ver-badge.is-old {
  background: rgba(180, 118, 38, 0.88);
  color: #fff;
}

.bbi-sc-fav-btn,
.bbi-sc-check {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.45);
  background: rgba(24, 28, 36, 0.6);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  backdrop-filter: blur(6px);
}
.bbi-sc-fav-btn.is-on {
  color: #f6c453;
}
.bbi-sc-check.is-on {
  background: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

.bbi-sc-meta {
  padding: 7px 9px 4px;
}

.bbi-sc-meta-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
}

.bbi-sc-meta-artist {
  color: var(--bbi-ink-soft);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 0 1 auto;
}

.bbi-sc-meta-seed {
  font-family: var(--bbi-font-mono);
  flex: 0 0 auto;
}

.bbi-sc-meta-time {
  margin-left: auto;
  flex: 0 0 auto;
}

.bbi-sc-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px 8px;
  flex-wrap: wrap;
}

.bbi-sc-act {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 25px;
  padding: 0 7px;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.bbi-sc-act:hover:not(:disabled) {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-sc-act.is-accent {
  color: var(--bbi-accent);
  border-color: color-mix(in srgb, var(--bbi-accent) 42%, var(--bbi-line));
  background: color-mix(in srgb, var(--bbi-accent) 8%, var(--bbi-surface));
}
.bbi-sc-act.is-danger {
  margin-left: auto;
}
.bbi-sc-act.is-danger:hover:not(:disabled) {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
}
.bbi-sc-act:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

/* —— 双图对比（全容器强约束 min-width:0 + max-width:100% 杜绝移动端横向溢出） —— */
.bbi-sc-compare {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.bbi-sc-compare-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.bbi-sc-pane {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.bbi-sc-pane-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.bbi-sc-side-tag {
  flex: 0 0 auto;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.bbi-sc-side-tag.is-a {
  background: color-mix(in srgb, var(--bbi-accent) 16%, var(--bbi-surface));
  color: var(--bbi-accent);
}
.bbi-sc-side-tag.is-b {
  background: rgba(180, 118, 38, 0.16);
  color: #b47626;
}

.bbi-sc-select {
  flex: 1 1 0;
  min-width: 0;
  width: 100%;
}

.bbi-sc-pane-stage {
  position: relative;
  width: 100%;
  height: min(44dvh, 400px);
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  overflow: hidden;
  cursor: zoom-in;
  box-sizing: border-box;
}

.bbi-sc-pane-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  display: block;
}

.bbi-sc-pane-foot {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}

/* —— 跨版本提示词差异面板 —— */
.bbi-sc-diff {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 11px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-sc-diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-sc-diff-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-sc-diff-sub {
  margin-left: 8px;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
}

.bbi-sc-diff-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.bbi-sc-diff-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 9px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: 6px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bbi-sc-diff-label {
  font-size: 11.5px;
  font-weight: 600;
}
.bbi-sc-diff-label.is-a {
  color: var(--bbi-accent);
}
.bbi-sc-diff-label.is-b {
  color: #b47626;
}

.bbi-sc-diff-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.bbi-sc-diff-tag {
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-family: var(--bbi-font-mono);
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.bbi-sc-diff-tag.is-a {
  background: color-mix(in srgb, var(--bbi-accent) 12%, var(--bbi-surface-2));
  color: var(--bbi-ink);
}
.bbi-sc-diff-tag.is-b {
  background: rgba(180, 118, 38, 0.14);
  color: var(--bbi-ink);
}

.bbi-sc-diff-empty,
.bbi-sc-diff-chars {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  overflow-wrap: anywhere;
}

.bbi-sc-full-prompts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.bbi-sc-prompt-pre {
  margin: 0;
  padding: 8px 9px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: 6px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
  color: var(--bbi-ink-soft);
}

.bbi-sc-same-note {
  margin: 0;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  text-align: center;
}

@media (max-width: 680px) {
  .bbi-sc-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .bbi-sc-compare-cols,
  .bbi-sc-diff-grid,
  .bbi-sc-full-prompts {
    grid-template-columns: minmax(0, 1fr);
  }
  .bbi-sc-pane-stage {
    height: 36dvh;
  }
}
</style>
