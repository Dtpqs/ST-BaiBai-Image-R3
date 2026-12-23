<script setup lang="ts">
import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';
import { imageDownloadFileName, saveImageFile } from '@/floor/download';
import { openLightbox, type LightboxItem } from '@/floor/lightbox';
import { copyText } from '@/st/clipboard';
import { isFavoriteImage, toggleFavoriteImage } from '@/state/settings';
import { modalHost } from '@/state/ui';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

/**
 * 绘台图库「同词折叠组」挑图与双图对比弹窗：
 * 复用楼层同槽挑图弹窗（SlotCompareModal）同款视觉与交互，支持：
 * - 网格挑图 / 双图对比（图 A / 图 B）无缝切换；
 * - 点击任意图 1:1 大图查看（支持灯箱左右滑图、查提示词、一键导入绘台）；
 * - 仅留此张（一键清理同组其余废片）、单张删除、多选批量清理、收藏、下载与复制提示词。
 */

export interface StudioClusterImage {
  file: string;
  key: string;
  src: string;
  download: string;
  createdAt: number | null;
}

const props = defineProps<{
  open: boolean;
  categoryName: string;
  items: readonly StudioClusterImage[];
  promptText?: string;
  busy?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'delete-keys', keys: string[]): void;
}>();

const viewMode = ref<'grid' | 'compare'>('grid');
const selecting = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
const asking = ref(false);
const showPrompt = ref(false);

const leftKey = ref('');
const rightKey = ref('');

function syncComparePair() {
  const list = props.items;
  if (!list.length) {
    leftKey.value = '';
    rightKey.value = '';
    return;
  }
  const keySet = new Set(list.map(i => i.key));
  if (!leftKey.value || !keySet.has(leftKey.value)) {
    leftKey.value = list[0].key;
  }
  if (!rightKey.value || !keySet.has(rightKey.value) || rightKey.value === leftKey.value) {
    rightKey.value = list.find(i => i.key !== leftKey.value)?.key ?? list[0].key;
  }
}

watch(
  () => props.open,
  v => {
    if (v) {
      viewMode.value = 'grid';
      selecting.value = false;
      selectedKeys.value = new Set();
      showPrompt.value = false;
      syncComparePair();
    }
  },
);

watch(
  () => props.items,
  next => {
    const alive = new Set(next.map(i => i.key));
    const pruned = new Set([...selectedKeys.value].filter(k => alive.has(k)));
    if (pruned.size !== selectedKeys.value.size) selectedKeys.value = pruned;
    if (next.length < 2 && viewMode.value === 'compare') {
      viewMode.value = 'grid';
    }
    syncComparePair();
  },
  { immediate: true },
);

const leftItem = computed(() => props.items.find(i => i.key === leftKey.value) ?? props.items[0] ?? null);
const rightItem = computed(() => props.items.find(i => i.key === rightKey.value) ?? props.items[1] ?? props.items[0] ?? null);

function formatTime(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const compareOptions = computed(() =>
  props.items.map((item, idx) => ({
    value: item.key,
    label: [`#${idx + 1}`, formatTime(item.createdAt) || item.file].filter(Boolean).join(' · '),
  })),
);

function close() {
  if (props.busy || asking.value) return;
  emit('update:open', false);
}

function openPreview(item: StudioClusterImage) {
  const lbItems: LightboxItem[] = props.items.map(i => ({
    src: i.src,
    favoritePath: i.key,
    filename: i.download,
    prompt: props.promptText ?? '',
  }));
  const idx = Math.max(0, props.items.findIndex(i => i.key === item.key));
  openLightbox({
    src: item.src,
    favoritePath: item.key,
    filename: item.download,
    prompt: props.promptText ?? '',
    items: lbItems,
    initialIndex: idx,
  });
}

function toggleFav(item: StudioClusterImage) {
  const nowFav = toggleFavoriteImage(item.key);
  toastr.success(nowFav ? '已加入图库收藏' : '已取消收藏', '图库');
}

function toggleSelect(item: StudioClusterImage) {
  const next = new Set(selectedKeys.value);
  if (next.has(item.key)) next.delete(item.key);
  else next.add(item.key);
  selectedKeys.value = next;
}

function toggleSelectMode() {
  selecting.value = !selecting.value;
  selectedKeys.value = new Set();
}

const allSelected = computed(
  () => props.items.length > 0 && props.items.every(i => selectedKeys.value.has(i.key)),
);

function toggleSelectAll() {
  if (allSelected.value) {
    selectedKeys.value = new Set();
  } else {
    selectedKeys.value = new Set(props.items.map(i => i.key));
  }
}

function compareSelectedTwo() {
  const picked = props.items.filter(i => selectedKeys.value.has(i.key));
  if (picked.length !== 2) return;
  leftKey.value = picked[0].key;
  rightKey.value = picked[1].key;
  selecting.value = false;
  selectedKeys.value = new Set();
  viewMode.value = 'compare';
}

function sendToCompare(item: StudioClusterImage) {
  leftKey.value = item.key;
  rightKey.value = props.items.find(i => i.key !== item.key)?.key ?? item.key;
  viewMode.value = 'compare';
}

function downloadOne(item: StudioClusterImage) {
  saveImageFile(item.src, item.download || imageDownloadFileName(item.file, props.categoryName, 'studio'));
}

async function copyPrompt() {
  if (!props.promptText?.trim()) return;
  await copyText(props.promptText, '已复制同组提示词');
}

async function deleteOne(item: StudioClusterImage) {
  if (props.busy || asking.value) return;
  asking.value = true;
  const ok = await confirmDialog({
    title: '删除这张图',
    text: '将从磁盘删除这张绘台图片及其提示词侧写文件，无法恢复。',
    confirmText: '删除',
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  emit('delete-keys', [item.key]);
}

async function keepOnlyThis(item: StudioClusterImage) {
  if (props.busy || asking.value) return;
  const targets = props.items.filter(i => i.key !== item.key);
  if (!targets.length) {
    toastr.info('同词组里只剩这一张图啦', '图库');
    return;
  }
  asking.value = true;
  const ok = await confirmDialog({
    title: '仅保留这一张',
    text: `将保留这张图，并从磁盘清理同词组其余 ${targets.length} 张废片（含侧写文件），无法恢复。`,
    confirmText: `清理其余 ${targets.length} 张`,
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  emit('delete-keys', targets.map(t => t.key));
}

async function deleteSelectedBatch() {
  if (props.busy || asking.value || !selectedKeys.value.size) return;
  const keys = props.items.filter(i => selectedKeys.value.has(i.key)).map(i => i.key);
  if (!keys.length) return;
  asking.value = true;
  const ok = await confirmDialog({
    title: '批量清理废片',
    text: `确定删除已选中的 ${keys.length} 张绘台图片及其侧写文件吗？删除后无法恢复。`,
    confirmText: `删除 ${keys.length} 张`,
    tone: 'danger',
  });
  asking.value = false;
  if (!ok) return;
  selectedKeys.value = new Set();
  selecting.value = false;
  emit('delete-keys', keys);
}

function onKeydown(event: KeyboardEvent) {
  if (!props.open || event.key !== 'Escape' || asking.value) return;
  if (modalHost.value?.querySelector('.bbi-select-menu, .bbi-lb')) return;
  event.stopPropagation();
  close();
}

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onKeydown, true);
  }
});
onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', onKeydown, true);
  }
});
</script>

<template>
  <ModalMask :open="open" top-layer @close="close">
    <div
      class="bbi-modal bbi-sc-modal"
      role="dialog"
      aria-modal="true"
      aria-label="同词绘台挑图与对比"
    >
      <header class="bbi-sc-head">
        <div class="bbi-sc-head-title">
          <span class="bbi-modal-title">同词挑图与对比</span>
          <span class="bbi-sc-stat">{{ categoryName }} · 同词共 {{ items.length }} 张</span>
        </div>
        <button class="bbi-icon-mini bbi-sc-close" type="button" title="关闭" aria-label="关闭" @click="close">
          <Icon name="close" :size="13" />
        </button>
      </header>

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

        <div class="bbi-sc-chip-row">
          <button
            v-if="promptText"
            class="bbi-sc-pill"
            :class="{ 'is-on': showPrompt }"
            type="button"
            @click="showPrompt = !showPrompt"
          >
            <Icon name="text" :size="11" /> {{ showPrompt ? '收起提示词' : '看提示词' }}
          </button>
          <button
            v-if="promptText"
            class="bbi-sc-pill"
            type="button"
            @click="copyPrompt"
          >
            <Icon name="copy" :size="11" /> 复制词
          </button>
          <button
            v-if="viewMode === 'grid'"
            class="bbi-sc-pill"
            :class="{ 'is-on': selecting }"
            type="button"
            @click="toggleSelectMode"
          >
            <Icon name="checklist" :size="11" /> {{ selecting ? '退出' : '管理' }}
          </button>
        </div>
      </div>

      <div v-if="showPrompt && promptText" class="bbi-sc-prompt-box">
        <pre class="bbi-sc-prompt-pre">{{ promptText }}</pre>
      </div>

      <div v-if="viewMode === 'grid' && selecting" class="bbi-sc-batchbar">
        <span class="bbi-sc-batch-info">已选 {{ selectedKeys.size }} 张</span>
        <button class="bbi-sc-pill" type="button" :disabled="!items.length" @click="toggleSelectAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
        <button v-if="selectedKeys.size > 0" class="bbi-sc-pill" type="button" @click="selectedKeys = new Set()">
          清空
        </button>
        <span class="bbi-sc-spacer" />
        <button
          v-if="selectedKeys.size === 2"
          class="bbi-btn bbi-btn-sm bbi-btn-primary"
          type="button"
          @click="compareSelectedTwo"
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

      <div class="bbi-sc-body">
        <div v-if="viewMode === 'grid'" class="bbi-sc-grid">
          <article
            v-for="(item, idx) in items"
            :key="item.key"
            class="bbi-sc-card"
            :class="{ 'is-selected': selectedKeys.has(item.key) }"
          >
            <div class="bbi-sc-thumb-wrap" @click="selecting ? toggleSelect(item) : openPreview(item)">
              <img class="bbi-sc-thumb" :src="item.src" :alt="`同词成品 #${idx + 1}`" loading="lazy" />
              <span class="bbi-sc-ver-badge">#{{ idx + 1 }}</span>

              <button
                v-if="selecting"
                class="bbi-sc-check"
                :class="{ 'is-on': selectedKeys.has(item.key) }"
                type="button"
                aria-label="选择图片"
                @click.stop="toggleSelect(item)"
              >
                <Icon v-if="selectedKeys.has(item.key)" name="check" :size="12" />
              </button>

              <button
                v-else
                class="bbi-sc-fav-btn"
                :class="{ 'is-on': isFavoriteImage(item.key) }"
                type="button"
                :title="isFavoriteImage(item.key) ? '取消收藏' : '收藏到图库'"
                @click.stop="toggleFav(item)"
              >
                <Icon :name="isFavoriteImage(item.key) ? 'star-fill' : 'star'" :size="13" />
              </button>
            </div>

            <div class="bbi-sc-meta">
              <span class="bbi-sc-meta-time">{{ formatTime(item.createdAt) || item.file }}</span>
            </div>

            <div class="bbi-sc-card-actions">
              <button
                v-if="items.length >= 2"
                class="bbi-sc-act"
                type="button"
                title="拿这张图与同组其他图双图对比"
                @click="sendToCompare(item)"
              >
                <Icon name="columns" :size="12" /> 对比
              </button>
              <button
                v-if="items.length > 1"
                class="bbi-sc-act is-accent"
                type="button"
                :disabled="busy"
                title="仅保留这一张，清理同词组其余所有图"
                @click="keepOnlyThis(item)"
              >
                <Icon name="check" :size="12" /> 仅留此张
              </button>
              <button
                class="bbi-sc-act"
                type="button"
                title="保存原图"
                @click="downloadOne(item)"
              >
                <Icon name="download" :size="12" />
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

        <div v-else class="bbi-sc-compare">
          <div class="bbi-sc-compare-cols">
            <div v-if="leftItem" class="bbi-sc-pane">
              <div class="bbi-sc-pane-head">
                <span class="bbi-sc-side-tag is-a">图 A</span>
                <BbiSelect
                  v-model="leftKey"
                  class="bbi-sc-select"
                  :options="compareOptions"
                  aria-label="选择图 A"
                  compact
                />
              </div>
              <div class="bbi-sc-pane-stage" @click="openPreview(leftItem)">
                <img class="bbi-sc-pane-img" :src="leftItem.src" alt="图 A" />
              </div>
              <div class="bbi-sc-pane-foot">
                <button class="bbi-sc-act" type="button" @click="toggleFav(leftItem)">
                  <Icon :name="isFavoriteImage(leftItem.key) ? 'star-fill' : 'star'" :size="12" />
                  {{ isFavoriteImage(leftItem.key) ? '已收藏' : '收藏' }}
                </button>
                <button v-if="items.length > 1" class="bbi-sc-act is-accent" type="button" :disabled="busy" @click="keepOnlyThis(leftItem)">
                  <Icon name="check" :size="12" /> 仅留此张
                </button>
                <button class="bbi-sc-act" type="button" title="保存原图" @click="downloadOne(leftItem)">
                  <Icon name="download" :size="12" />
                </button>
                <button class="bbi-sc-act is-danger" type="button" :disabled="busy" title="删除图 A" @click="deleteOne(leftItem)">
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>

            <div v-if="rightItem" class="bbi-sc-pane">
              <div class="bbi-sc-pane-head">
                <span class="bbi-sc-side-tag is-b">图 B</span>
                <BbiSelect
                  v-model="rightKey"
                  class="bbi-sc-select"
                  :options="compareOptions"
                  aria-label="选择图 B"
                  compact
                />
              </div>
              <div class="bbi-sc-pane-stage" @click="openPreview(rightItem)">
                <img class="bbi-sc-pane-img" :src="rightItem.src" alt="图 B" />
              </div>
              <div class="bbi-sc-pane-foot">
                <button class="bbi-sc-act" type="button" @click="toggleFav(rightItem)">
                  <Icon :name="isFavoriteImage(rightItem.key) ? 'star-fill' : 'star'" :size="12" />
                  {{ isFavoriteImage(rightItem.key) ? '已收藏' : '收藏' }}
                </button>
                <button v-if="items.length > 1" class="bbi-sc-act is-accent" type="button" :disabled="busy" @click="keepOnlyThis(rightItem)">
                  <Icon name="check" :size="12" /> 仅留此张
                </button>
                <button class="bbi-sc-act" type="button" title="保存原图" @click="downloadOne(rightItem)">
                  <Icon name="download" :size="12" />
                </button>
                <button class="bbi-sc-act is-danger" type="button" :disabled="busy" title="删除图 B" @click="deleteOne(rightItem)">
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>
          </div>
          <p class="bbi-sc-same-note">本组图片均来自完全相同的提示词，点击任意图片可 1:1 放大并支持导入绘台。</p>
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
}

.bbi-sc-head-title {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-sc-stat {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  padding: 2px 8px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  white-space: nowrap;
}

.bbi-sc-subbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bbi-sc-seg {
  height: 30px;
  flex: 0 0 auto;
}

.bbi-sc-chip-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.bbi-sc-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--bbi-radius-pill);
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.bbi-sc-pill.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.bbi-sc-prompt-box {
  flex: 0 0 auto;
  max-height: 120px;
  overflow-y: auto;
  padding: 8px 14px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-sc-prompt-pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--bbi-font-mono);
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
  line-height: 1.5;
}

.bbi-sc-batchbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-sc-batch-info {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-sc-spacer {
  flex: 1 1 auto;
}

.bbi-sc-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}

.bbi-sc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 10px;
}

.bbi-sc-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  overflow: hidden;
  transition: border-color var(--bbi-dur) var(--bbi-ease);
}

.bbi-sc-card.is-selected {
  border-color: var(--bbi-accent);
  box-shadow: 0 0 0 1px var(--bbi-accent);
}

.bbi-sc-thumb-wrap {
  position: relative;
  aspect-ratio: 3 / 4;
  background: var(--bbi-surface-2);
  cursor: zoom-in;
  overflow: hidden;
}

.bbi-sc-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-sc-ver-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 1px 7px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.72);
  color: #fff;
  font-size: 10.5px;
  font-weight: 600;
}

.bbi-sc-fav-btn,
.bbi-sc-check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.65);
  background: rgba(18, 20, 26, 0.56);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}

.bbi-sc-fav-btn.is-on {
  color: #f6c453;
}

.bbi-sc-check.is-on {
  background: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

.bbi-sc-meta {
  padding: 6px 8px 2px;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-sc-card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 8px 8px;
}

.bbi-sc-act {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 7px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  cursor: pointer;
}

.bbi-sc-act:hover:not(:disabled) {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.bbi-sc-act.is-accent {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.bbi-sc-act.is-danger:hover:not(:disabled) {
  border-color: var(--bbi-danger);
  color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

.bbi-sc-compare {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bbi-sc-compare-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.bbi-sc-pane {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
}

.bbi-sc-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bbi-sc-side-tag {
  flex: 0 0 auto;
  padding: 2px 8px;
  border-radius: var(--bbi-radius-pill);
  font-size: 11px;
  font-weight: 700;
}

.bbi-sc-side-tag.is-a {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.bbi-sc-side-tag.is-b {
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  border: 1px solid var(--bbi-line-strong);
}

.bbi-sc-select {
  flex: 1 1 auto;
  min-width: 0;
}

.bbi-sc-pane-stage {
  aspect-ratio: 3 / 4;
  max-height: 52dvh;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: zoom-in;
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
  flex-wrap: wrap;
  gap: 5px;
}

.bbi-sc-same-note {
  margin: 0;
  text-align: center;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover:not(:disabled) {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

@media (max-width: 640px) {
  .bbi-sc-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .bbi-sc-compare-cols {
    grid-template-columns: 1fr;
  }
}
</style>
