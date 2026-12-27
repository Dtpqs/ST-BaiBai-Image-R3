<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import {
  isStudioGalleryFolder,
  STUDIO_GALLERY_FOLDER,
  studioCategoryFromFolder,
} from '@/pages/studio/studioHelpers';
import { getContext } from '@/st/context';
import {
  ARTIST_PREVIEW_FOLDER,
  CHAR_PORTRAIT_FOLDER,
  listUserImageFolders,
  listUserImages,
} from '@/st/images';
import { settings } from '@/state/settings';
import { computed, ref, watch } from 'vue';

/**
 * 通用「从柏宝绘图库挑选图片」弹窗：
 * 与图库页保持一致的「剧情 / 已收藏 / 绘台」三分类与「按角色卡折叠卡片」展现，
 * 供角色封面、精准参考、绘台底图共用，彻底避免顶部横向标签无法滑动与全量展开问题。
 */

const FOLDER_PREFIX = '柏宝绘_';
const PREVIEW_STEP = 24;

interface PickerImage {
  key: string;
  src: string;
  groupName: string;
}

interface PickerGroup {
  folder: string;
  name: string;
  images: PickerImage[];
}

const props = defineProps<{
  open: boolean;
  /** 优先排在最前并默认自动展开的角色名（通常是当前正在编辑的角色名）。 */
  preferName?: string;
  /** 自定义弹窗标题（默认「从图库挑选图片」）。 */
  title?: string;
  /** 是否开启多选模式（勾选多张后统一点击底部确认导入；默认关闭保持单点即选）。 */
  multiple?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'select', src: string): void;
  (e: 'select-multiple', srcs: string[]): void;
}>();

const loading = ref(false);
const error = ref('');
const groups = ref<PickerGroup[]>([]);
const subTab = ref<'story' | 'favorites' | 'studio'>('story');
const query = ref('');

/** 多选模式下的已选图片列表（按勾选先后顺序保序去重，支持跨角色组与跨标签连续勾选） */
const selectedSrcs = ref<string[]>([]);
const selectedSet = computed(() => new Set(selectedSrcs.value));

/** 按文件夹记录展开状态与懒挂载状态（默认全折叠，收起不卸载 DOM） */
const expanded = ref<Set<string>>(new Set());
const mounted = ref<Set<string>>(new Set());
const visibleCounts = ref<Map<string, number>>(new Map());

function close() {
  emit('update:open', false);
}

function imageSrc(folder: string, file: string): string {
  return `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

function openFolders(folders: string[]) {
  if (!folders.length) return;
  const nextExp = new Set(expanded.value);
  const nextMnt = new Set(mounted.value);
  for (const f of folders) {
    nextExp.add(f);
    nextMnt.add(f);
  }
  expanded.value = nextExp;
  mounted.value = nextMnt;
}

function isGroupExpanded(folder: string): boolean {
  if (query.value.trim()) return true;
  if (subTab.value === 'studio' && tabGroups.value.length <= 1) return true;
  return expanded.value.has(folder);
}

function isGroupMounted(folder: string): boolean {
  return isGroupExpanded(folder) || mounted.value.has(folder);
}

function toggleFold(folder: string) {
  const nextExp = new Set(expanded.value);
  if (nextExp.has(folder)) {
    nextExp.delete(folder);
  } else {
    nextExp.add(folder);
    if (!mounted.value.has(folder)) {
      mounted.value = new Set(mounted.value).add(folder);
    }
  }
  expanded.value = nextExp;
}

function visibleImagesOf(group: PickerGroup): PickerImage[] {
  const limit = visibleCounts.value.get(group.folder) ?? PREVIEW_STEP;
  return group.images.slice(0, limit);
}

function showMoreOf(group: PickerGroup) {
  const cur = visibleCounts.value.get(group.folder) ?? PREVIEW_STEP;
  const next = new Map(visibleCounts.value);
  next.set(group.folder, Math.min(cur + PREVIEW_STEP, group.images.length));
  visibleCounts.value = next;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const folders = (await listUserImageFolders()).filter(
      folder =>
        folder.startsWith(FOLDER_PREFIX) &&
        folder !== ARTIST_PREVIEW_FOLDER &&
        folder !== CHAR_PORTRAIT_FOLDER,
    );
    const settled = await Promise.allSettled(
      folders.map(async folder => ({ folder, files: await listUserImages(folder) })),
    );
    const next: PickerGroup[] = [];
    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      const { folder, files } = result.value;
      if (!files.length) continue;
      const name = isStudioGalleryFolder(folder)
        ? studioCategoryFromFolder(folder)
        : folder.slice(FOLDER_PREFIX.length) || '未命名角色';
      next.push({
        folder,
        name,
        images: files.map(file => ({
          key: `user/images/${folder}/${file}`,
          src: imageSrc(folder, file),
          groupName: name,
        })),
      });
    }

    const prefer = (props.preferName ?? '').trim().toLowerCase();
    const currentChatChar = (getContext()?.name2 ?? '').trim().toLowerCase();
    const collator = new Intl.Collator('zh-Hans-CN');
    next.sort((a, b) => {
      const aScore = a.name.toLowerCase() === prefer ? 2 : a.name.toLowerCase() === currentChatChar ? 1 : 0;
      const bScore = b.name.toLowerCase() === prefer ? 2 : b.name.toLowerCase() === currentChatChar ? 1 : 0;
      return bScore - aScore || collator.compare(a.name, b.name);
    });
    groups.value = next;

    // 默认按角色卡全折叠；仅在有精确 preferName 匹配，或当前标签只有 1 组时自动展开该组
    const storyGroups = next.filter(g => !isStudioGalleryFolder(g.folder));
    const matched = prefer
      ? storyGroups.find(g => g.name.toLowerCase() === prefer)
      : storyGroups.length === 1
        ? storyGroups[0]
        : undefined;
    expanded.value = new Set(matched ? [matched.folder] : []);
    mounted.value = new Set(matched ? [matched.folder] : []);
    visibleCounts.value = new Map();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  open => {
    if (open) {
      query.value = '';
      subTab.value = 'story';
      selectedSrcs.value = [];
      void load();
    }
  },
);

const favSet = computed(() => new Set(settings.favoriteImages));

const tabGroups = computed<PickerGroup[]>(() => {
  if (subTab.value === 'studio') {
    const collator = new Intl.Collator('zh-Hans-CN');
    return groups.value
      .filter(g => isStudioGalleryFolder(g.folder))
      .sort((a, b) => {
        if (a.folder === STUDIO_GALLERY_FOLDER) return -1;
        if (b.folder === STUDIO_GALLERY_FOLDER) return 1;
        return collator.compare(a.name, b.name);
      });
  }
  if (subTab.value === 'favorites') {
    return groups.value
      .map(g => ({
        ...g,
        name: isStudioGalleryFolder(g.folder) ? `绘台 · ${g.name}` : g.name,
        images: g.images.filter(img => favSet.value.has(img.key)),
      }))
      .filter(g => g.images.length > 0);
  }
  return groups.value.filter(g => !isStudioGalleryFolder(g.folder));
});

const filteredGroups = computed<PickerGroup[]>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return tabGroups.value;
  return tabGroups.value.filter(g => g.name.toLowerCase().includes(q));
});

const totalCount = computed(() => filteredGroups.value.reduce((acc, g) => acc + g.images.length, 0));

const allExpanded = computed(
  () =>
    filteredGroups.value.length > 0 &&
    filteredGroups.value.every(g => isGroupExpanded(g.folder)),
);

function toggleAllGroups() {
  if (allExpanded.value) {
    expanded.value = new Set();
  } else {
    openFolders(filteredGroups.value.map(g => g.folder));
  }
}

function switchTab(next: 'story' | 'favorites' | 'studio') {
  subTab.value = next;
  if (next === 'studio') {
    const studioList = groups.value.filter(g => isStudioGalleryFolder(g.folder));
    if (studioList.length === 1) openFolders([studioList[0].folder]);
  }
}

function selectionOrderOf(src: string): number {
  const idx = selectedSrcs.value.indexOf(src);
  return idx >= 0 ? idx + 1 : 0;
}

function isGroupAllSelected(group: PickerGroup): boolean {
  return group.images.length > 0 && group.images.every(img => selectedSet.value.has(img.src));
}

function toggleSelectGroup(group: PickerGroup): void {
  if (!props.multiple || !group.images.length) return;
  if (isGroupAllSelected(group)) {
    const rm = new Set(group.images.map(img => img.src));
    selectedSrcs.value = selectedSrcs.value.filter(s => !rm.has(s));
  } else {
    const next = [...selectedSrcs.value];
    const seen = new Set(next);
    for (const img of group.images) {
      if (!seen.has(img.src)) {
        seen.add(img.src);
        next.push(img.src);
      }
    }
    selectedSrcs.value = next;
  }
}

function pick(img: PickerImage): void {
  if (props.multiple) {
    const idx = selectedSrcs.value.indexOf(img.src);
    if (idx >= 0) {
      selectedSrcs.value = selectedSrcs.value.filter(s => s !== img.src);
    } else {
      selectedSrcs.value = [...selectedSrcs.value, img.src];
    }
    return;
  }
  emit('select', img.src);
  close();
}

function confirmMultiple(): void {
  if (!selectedSrcs.value.length) return;
  emit('select-multiple', [...selectedSrcs.value]);
  close();
}
</script>

<template>
  <ModalMask :open="open" top-layer @close="close">
    <div class="bbi-modal cg-modal" role="dialog" aria-modal="true" :aria-label="title || '从图库挑选图片'">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">{{ title || '从图库挑选图片' }}</span>
        <div class="cg-head-acts">
          <button
            class="bbi-icon-mini"
            type="button"
            title="刷新图库"
            aria-label="刷新图库"
            :disabled="loading"
            @click="load"
          >
            <Icon name="refresh" :size="13" />
          </button>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
            <Icon name="close" :size="13" />
          </button>
        </div>
      </header>

      <div class="cg-subbar">
        <div class="bbi-segmented cg-seg" role="tablist" aria-label="图库分类">
          <button
            type="button"
            role="tab"
            class="bbi-seg cg-seg-btn"
            :class="{ 'is-on': subTab === 'story' }"
            @click="switchTab('story')"
          >
            剧情
          </button>
          <button
            type="button"
            role="tab"
            class="bbi-seg cg-seg-btn"
            :class="{ 'is-on': subTab === 'favorites' }"
            @click="switchTab('favorites')"
          >
            已收藏
          </button>
          <button
            type="button"
            role="tab"
            class="bbi-seg cg-seg-btn"
            :class="{ 'is-on': subTab === 'studio' }"
            @click="switchTab('studio')"
          >
            绘台
          </button>
        </div>

        <input
          v-model="query"
          class="bbi-input cg-search"
          type="search"
          :placeholder="subTab === 'studio' ? '搜索绘台分类名…' : '搜索角色卡名…'"
          spellcheck="false"
          aria-label="按图库分组名筛选"
        />

        <button
          v-if="filteredGroups.length > 1 && !query.trim()"
          class="bbi-btn bbi-btn-sm cg-fold-all"
          type="button"
          @click="toggleAllGroups"
        >
          {{ allExpanded ? '全部收起' : '全部展开' }}
        </button>
      </div>

      <div v-if="!loading && !error && filteredGroups.length" class="cg-meta-bar">
        <span>
          共 {{ filteredGroups.length }} 个分组 · {{ totalCount }} 张图片（{{
            multiple ? '点击图片多选，可跨分组连续勾选' : '点击角色卡展开挑选'
          }}）
        </span>
      </div>

      <div class="cg-scroll">
        <p v-if="loading" class="cg-state">正在读取图库…</p>
        <p v-else-if="error" class="cg-state is-error">{{ error }}</p>
        <p v-else-if="!filteredGroups.length" class="cg-state">
          {{
            subTab === 'studio'
              ? '绘台图库里还没有图片。'
              : subTab === 'favorites'
                ? '还没有收藏的图片。'
                : '当前筛选下没有图片。'
          }}
        </p>

        <div v-else class="cg-group-list">
          <section
            v-for="group in filteredGroups"
            :key="group.folder"
            class="cg-group"
            :class="{ 'is-collapsed': !isGroupExpanded(group.folder) }"
          >
            <div class="cg-fold-head">
              <button
                class="cg-fold-trigger"
                type="button"
                :aria-expanded="isGroupExpanded(group.folder)"
                @click="toggleFold(group.folder)"
              >
                <Icon
                  name="chevron"
                  :size="13"
                  class="cg-caret"
                  :class="{ 'is-collapsed': !isGroupExpanded(group.folder) }"
                />
                <span class="cg-group-name">{{ group.name }}</span>
                <span class="cg-group-badge">{{ group.images.length }} 张</span>
              </button>
              <button
                v-if="multiple"
                type="button"
                class="bbi-btn bbi-btn-sm cg-group-sel-btn"
                :class="{ 'is-on': isGroupAllSelected(group) }"
                @click.stop="toggleSelectGroup(group)"
              >
                {{ isGroupAllSelected(group) ? '取消本组' : '全选本组' }}
              </button>
            </div>

            <div class="cg-fold-wrap" :class="{ 'is-collapsed': !isGroupExpanded(group.folder) }">
              <div class="cg-fold-inner">
                <div v-if="isGroupMounted(group.folder)" class="cg-fold-body">
                  <div class="cg-grid">
                    <button
                      v-for="img in visibleImagesOf(group)"
                      :key="img.key"
                      class="cg-tile"
                      :class="{ 'is-selected': multiple && selectedSet.has(img.src) }"
                      type="button"
                      :aria-pressed="multiple ? selectedSet.has(img.src) : undefined"
                      :title="multiple ? `勾选或取消（${img.groupName}）` : `选择图片（${img.groupName}）`"
                      @click="pick(img)"
                    >
                      <img class="cg-img" :src="img.src" :alt="img.groupName" loading="lazy" />
                      <span v-if="multiple" class="cg-sel-badge" :class="{ 'is-on': selectedSet.has(img.src) }">
                        {{ selectionOrderOf(img.src) || '' }}
                      </span>
                    </button>
                  </div>
                  <div v-if="group.images.length > visibleImagesOf(group).length" class="cg-more-wrap">
                    <button class="bbi-btn bbi-btn-sm" type="button" @click="showMoreOf(group)">
                      再显示 {{ Math.min(PREVIEW_STEP, group.images.length - visibleImagesOf(group).length) }} 张
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer v-if="multiple" class="cg-multi-foot">
        <span class="cg-multi-count">
          {{ selectedSrcs.length ? `已选 ${selectedSrcs.length} 张` : '点击图片勾选（可跨分组）' }}
        </span>
        <div class="cg-multi-acts">
          <button
            v-if="selectedSrcs.length"
            type="button"
            class="bbi-btn bbi-btn-sm"
            @click="selectedSrcs = []"
          >
            清空
          </button>
          <button
            type="button"
            class="bbi-btn bbi-btn-sm bbi-btn-primary"
            :disabled="!selectedSrcs.length"
            @click="confirmMultiple"
          >
            导入 ({{ selectedSrcs.length }})
          </button>
        </div>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.cg-modal {
  max-width: 680px;
  height: 80vh;
  height: 80dvh;
  overflow: hidden;
}

.cg-head-acts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cg-subbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.cg-seg {
  flex: 0 0 auto;
  padding: 3px;
}

.cg-seg-btn {
  padding: 4px 11px;
  font-size: 12px;
}

.cg-search {
  flex: 1 1 130px;
  min-width: 0;
  padding: 6px 10px;
}

.cg-fold-all {
  flex: 0 0 auto;
  padding: 4px 9px;
  font-size: 11.5px;
}

.cg-meta-bar {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.cg-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}

.cg-state {
  margin: 0;
  padding: 28px 14px;
  text-align: center;
  font-size: 13px;
  color: var(--bbi-ink-muted);
}

.cg-state.is-error {
  color: var(--bbi-danger);
}

/* 与图库页同款的按角色卡折叠卡片 */
.cg-group-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 6px;
}

.cg-group {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  overflow: hidden;
}

.cg-fold-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 10px;
}

.cg-fold-trigger {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  text-align: left;
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}

.cg-group-sel-btn {
  flex: 0 0 auto;
  padding: 3px 8px;
  font-size: 11px;
}

.cg-group-sel-btn.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.cg-fold-trigger:hover {
  background: var(--bbi-surface-2);
}

.cg-caret {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}

.cg-caret.is-collapsed {
  transform: rotate(-90deg);
}

.cg-group-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cg-group-badge {
  flex: 0 0 auto;
  padding: 1px 8px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.cg-fold-wrap {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows var(--bbi-dur) var(--bbi-ease);
}

.cg-fold-wrap.is-collapsed {
  grid-template-rows: 0fr;
}

.cg-fold-inner {
  min-height: 0;
  overflow: hidden;
}

.cg-fold-body {
  padding: 10px;
  border-top: 1px solid var(--bbi-line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 8px;
}

.cg-tile {
  position: relative;
  aspect-ratio: 3 / 4;
  padding: 0;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  overflow: hidden;
  background: var(--bbi-surface-2);
  cursor: pointer;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    transform var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease);
}

.cg-tile:hover {
  border-color: var(--bbi-accent);
  transform: translateY(-1px);
  box-shadow: 0 6px 16px -10px var(--bbi-overlay);
}

.cg-tile.is-selected {
  border-color: var(--bbi-accent);
  box-shadow: 0 0 0 2px var(--bbi-accent);
}

.cg-sel-badge {
  position: absolute;
  top: 5px;
  right: 5px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--bbi-radius-pill);
  border: 1.5px solid rgba(255, 255, 255, 0.9);
  background: rgba(15, 23, 42, 0.42);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.cg-sel-badge.is-on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  border-color: var(--bbi-surface);
}

.cg-multi-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--bbi-line);
}

.cg-multi-count {
  font-size: 12px;
  color: var(--bbi-ink-soft);
  font-weight: 500;
}

.cg-multi-acts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cg-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cg-more-wrap {
  display: flex;
  justify-content: center;
  padding-top: 2px;
}

@media (max-width: 640px) {
  .cg-modal {
    max-width: 100%;
  }
  .cg-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }
}
</style>
