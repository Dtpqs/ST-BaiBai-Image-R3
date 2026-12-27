<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { listDirectorModeOptions } from '@/autoTag/directorModes';
import {
  canToggleTagOnArtist,
  collectAllArtistTags,
  deleteArtistTagEverywhere,
  matchArtist,
  planArtistRemoval,
  renameOrMergeArtistTag,
  splitArtistTagInput,
} from '@/backends/naiArtistLib';
import { BUILTIN_NAI_ARTISTS } from '@/backends/nai';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import ArtistImageImportModal from '@/pages/backend/panels/ArtistImageImportModal.vue';
import ArtistTile from '@/pages/backend/panels/ArtistTile.vue';
import { artistPreviewSrc, bumpArtistPreview } from '@/pages/backend/panels/artistPreview';
import { copyText } from '@/st/clipboard';
import { makeJpegThumbnail, readFileAsDataUrl } from '@/st/imageFile';
import { ARTIST_PREVIEW_FOLDER, deleteUserImage, uploadUserImage } from '@/st/images';
import {
  activeNaiPlan,
  allOtherNaiPlans,
  applyQuickVibeGroupToPlan,
  ensureArtistTags,
  ensureDirectorPresets,
  ensureQuickVibeGroups,
  MAX_ARTIST_TAGS,
  newNaiArtist,
  normalizeArtistTags,
  setActiveDirectorMode,
  settings,
  type NaiArtistPreset,
  type NaiPlan,
} from '@/state/settings';

/**
 * 画师串库(NAI 面板「画师串库」折叠区里就地展开)。
 *
 * 支持：新建、搜索(名称/标签/内容)、编辑(含最多 2 个标签、绑定导演模式、绑定快捷 Vibe 组)、
 * 预览图上传、复制、删除、以及底部「标签管理」(编辑/重命名/同名并入/按标签添加画师串/同步删除)。
 */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface LibItem {
  preset: NaiArtistPreset;
  builtin: boolean;
}

/** 条目超过这么多才出搜索框:保留少于等于 6 条不显示的原机制。 */
const SEARCH_THRESHOLD = 6;

const search = ref('');

const items = computed<LibItem[]>(() => [
  ...BUILTIN_NAI_ARTISTS.map(p => ({ preset: p, builtin: true })),
  ...settings.nai.artistPresets.map(p => ({ preset: p, builtin: false })),
]);

const filtered = computed(() => items.value.filter(i => matchArtist(i.preset, search.value)));

const allTags = computed(() =>
  collectAllArtistTags(ensureArtistTags(), settings.nai.artistPresets),
);

function registerGlobalTag(tag: string) {
  const t = tag.trim();
  if (!t) return;
  const list = ensureArtistTags();
  if (!list.includes(t)) list.push(t);
}

/* ============ 多选(只服务于批量删除) ============ */

const multi = ref(false);
const selected = ref<ReadonlySet<string>>(new Set());

const selectableFiltered = computed(() => filtered.value.filter(i => !i.builtin));
const allFilteredSelected = computed(
  () =>
    selectableFiltered.value.length > 0 &&
    selectableFiltered.value.every(i => selected.value.has(i.preset.id)),
);

function toggleMulti() {
  multi.value = !multi.value;
  selected.value = new Set();
}

function toggleSelect(id: string) {
  const next = new Set(selected.value);
  if (!next.delete(id)) next.add(id);
  selected.value = next;
}

function toggleSelectAllFiltered() {
  const next = new Set(selected.value);
  for (const i of selectableFiltered.value) {
    if (allFilteredSelected.value) next.delete(i.preset.id);
    else next.add(i.preset.id);
  }
  selected.value = next;
}

function onRowClick(item: LibItem) {
  if (!multi.value) {
    openEdit(item);
    return;
  }
  if (!item.builtin) toggleSelect(item.preset.id);
}

/* ============ 编辑弹窗(名字/标签/画师串/正负面词走草稿,预览图即时落盘) ============ */

const editItem = ref<LibItem | null>(null);
const editName = ref('');
const editPrompt = ref('');
const editQuality = ref('');
const editNegative = ref('');
const editBoundDirectorMode = ref('');
const editBoundQuickVibeGroup = ref('');
const editTags = ref<string[]>([]);
const editIsNew = ref(false);

// 编辑窗内添加标签小浮层
const tagAddOpen = ref(false);
const tagAddInput = ref('');
const tagAddInputEl = ref<HTMLInputElement | null>(null);

const availableEditTagSuggestions = computed(() =>
  allTags.value.filter(t => !editTags.value.includes(t)),
);

const boundModeOptions = computed(() => [
  { value: '', label: '不绑定（保持当前档位）' },
  ...listDirectorModeOptions(ensureDirectorPresets()).map(o => ({
    value: o.id,
    label: o.builtin ? `[${o.label}]` : o.label,
  })),
]);

const boundQuickVibeOptions = computed(() => [
  { value: '', label: '不绑定' },
  ...ensureQuickVibeGroups().map(g => ({
    value: g.id,
    label: `${g.name || '未命名组'} (${g.items.length}张)`,
  })),
]);

function openEdit(item: LibItem, isNew = false) {
  editItem.value = item;
  editName.value = item.preset.name;
  editPrompt.value = item.preset.prompt;
  editQuality.value = item.preset.quality;
  editNegative.value = item.preset.negative;
  editBoundDirectorMode.value = item.preset.boundDirectorMode ?? '';
  editBoundQuickVibeGroup.value = item.preset.boundQuickVibeGroupId ?? '';
  editTags.value = [...(item.preset.tags ?? [])].slice(0, MAX_ARTIST_TAGS);
  tagAddOpen.value = false;
  tagAddInput.value = '';
  editIsNew.value = isNew;
}

function openEditTagPopover() {
  if (editTags.value.length >= MAX_ARTIST_TAGS) return;
  tagAddInput.value = '';
  tagAddOpen.value = !tagAddOpen.value;
  if (tagAddOpen.value) {
    void nextTick(() => tagAddInputEl.value?.focus());
  }
}

function addTagToDraft(raw: string) {
  const tokens = splitArtistTagInput(raw);
  if (!tokens.length) return;
  const next = [...editTags.value];
  let skippedOverflow = false;
  for (const t of tokens) {
    if (next.includes(t)) continue;
    if (next.length >= MAX_ARTIST_TAGS) {
      skippedOverflow = true;
      break;
    }
    next.push(t);
  }
  editTags.value = next;
  if (skippedOverflow) {
    toastr.info(`每个画师串最多添加 ${MAX_ARTIST_TAGS} 个标签，超出部分已忽略`, '标签');
  }
  tagAddInput.value = '';
  if (next.length >= MAX_ARTIST_TAGS) {
    tagAddOpen.value = false;
  } else {
    tagAddOpen.value = false;
  }
}

function removeTagFromDraft(tag: string) {
  editTags.value = editTags.value.filter(t => t !== tag);
}

function addArtist() {
  const preset = newNaiArtist(`画师串 ${settings.nai.artistPresets.length + 1}`);
  settings.nai.artistPresets.push(preset);
  openEdit({ preset, builtin: false }, true);
}

function cancelEdit() {
  const item = editItem.value;
  editItem.value = null;
  tagAddOpen.value = false;
  if (item && editIsNew.value) void removeArtists([item.preset]);
}

function saveEdit() {
  const item = editItem.value;
  if (!item || item.builtin) return;
  item.preset.name = editName.value.trim();
  item.preset.prompt = editPrompt.value;
  item.preset.quality = editQuality.value;
  item.preset.negative = editNegative.value;
  item.preset.boundDirectorMode = editBoundDirectorMode.value.trim() || undefined;
  item.preset.boundQuickVibeGroupId = editBoundQuickVibeGroup.value.trim() || undefined;
  const cleanedTags = normalizeArtistTags(editTags.value);
  item.preset.tags = cleanedTags.length ? cleanedTags : undefined;
  for (const t of cleanedTags) registerGlobalTag(t);

  const curPlan = activeNaiPlan();
  if (curPlan.artistId === item.preset.id) {
    if (item.preset.boundDirectorMode) {
      setActiveDirectorMode(item.preset.boundDirectorMode);
    }
    if (item.preset.boundQuickVibeGroupId) {
      const qg = ensureQuickVibeGroups().find(g => g.id === item.preset.boundQuickVibeGroupId);
      if (qg) applyQuickVibeGroupToPlan(curPlan, qg);
    }
  }
  tagAddOpen.value = false;
  editItem.value = null;
}

function duplicateFromEdit() {
  const item = editItem.value;
  if (!item) return;
  const name = editName.value.trim() || '未命名画师串';
  const cleanedTags = normalizeArtistTags(editTags.value);
  for (const t of cleanedTags) registerGlobalTag(t);
  const copy: NaiArtistPreset = {
    id: newNaiArtist().id,
    name: `${name} 副本`,
    prompt: editPrompt.value,
    quality: editQuality.value,
    negative: editNegative.value,
    boundParams: item.preset.boundParams ? { ...item.preset.boundParams } : undefined,
    boundDirectorMode: editBoundDirectorMode.value.trim() || undefined,
    boundQuickVibeGroupId: editBoundQuickVibeGroup.value.trim() || undefined,
    tags: cleanedTags.length ? cleanedTags : undefined,
    sourceSeed: item.preset.sourceSeed,
  };
  const list = settings.nai.artistPresets;
  const index = list.findIndex(p => p.id === item.preset.id);
  list.splice(index + 1, 0, copy);
  openEdit({ preset: copy, builtin: false });
  toastr.success(`已复制为「${copy.name}」`, '画师串');
}

/* ============ 标签管理弹窗 ============ */

const tagMgrOpen = ref(false);
const newMgrTagInput = ref('');
/** 当前展开「按标签添加画师串」面板的标签名 */
const assigningTag = ref('');
const assignArtistSearch = ref('');
/** 正在行内重命名的标签名 */
const renamingTag = ref('');
const renamingDraft = ref('');

/** 同名标签自动并入确认框 */
const mergePrompt = ref<{ from: string; to: string } | null>(null);
const mergeConfirmOpen = computed({
  get: () => !!mergePrompt.value,
  set: open => {
    if (!open) mergePrompt.value = null;
  },
});

/** 删除标签确认框（统一同步移除全局与串内标签） */
const pendingTagDelete = ref<string>('');
const tagDeleteConfirmOpen = computed({
  get: () => !!pendingTagDelete.value,
  set: open => {
    if (!open) pendingTagDelete.value = '';
  },
});

const pendingTagDeleteCount = computed(() => {
  const t = pendingTagDelete.value;
  if (!t) return 0;
  return settings.nai.artistPresets.filter(p => p.tags?.includes(t)).length;
});

function openTagManager() {
  newMgrTagInput.value = '';
  assigningTag.value = '';
  assignArtistSearch.value = '';
  renamingTag.value = '';
  renamingDraft.value = '';
  tagMgrOpen.value = true;
}

function closeTagManager() {
  tagMgrOpen.value = false;
  renamingTag.value = '';
  assigningTag.value = '';
}

function createTagInMgr() {
  const tokens = splitArtistTagInput(newMgrTagInput.value);
  if (!tokens.length) return;
  let createdCount = 0;
  let lastTag = '';
  for (const name of tokens) {
    lastTag = name;
    if (!allTags.value.includes(name)) {
      registerGlobalTag(name);
      createdCount += 1;
    }
  }
  newMgrTagInput.value = '';
  if (tokens.length === 1) {
    if (!createdCount) toastr.info(`标签「${lastTag}」已存在`, '标签管理');
    assigningTag.value = lastTag;
  } else if (createdCount > 0) {
    toastr.success(`已新建 ${createdCount} 个标签`, '标签管理');
  } else {
    toastr.info('输入的标签均已存在', '标签管理');
  }
}

function tagPresetCount(tag: string): number {
  return settings.nai.artistPresets.filter(p => p.tags?.includes(tag)).length;
}

function startRenameTag(tag: string) {
  renamingTag.value = tag;
  renamingDraft.value = tag;
}

function cancelRenameTag() {
  renamingTag.value = '';
  renamingDraft.value = '';
}

function submitRenameTag(oldTag: string) {
  const next = renamingDraft.value.trim();
  if (!next || next === oldTag) {
    cancelRenameTag();
    return;
  }
  if (allTags.value.includes(next)) {
    mergePrompt.value = { from: oldTag, to: next };
    return;
  }
  settings.nai.artistTags = renameOrMergeArtistTag(
    allTags.value,
    settings.nai.artistPresets,
    oldTag,
    next,
  );
  if (assigningTag.value === oldTag) assigningTag.value = next;
  cancelRenameTag();
  toastr.success(`已将标签重命名为「${next}」`, '标签管理');
}

function confirmMergeTag() {
  const info = mergePrompt.value;
  mergePrompt.value = null;
  if (!info) return;
  settings.nai.artistTags = renameOrMergeArtistTag(
    allTags.value,
    settings.nai.artistPresets,
    info.from,
    info.to,
  );
  if (assigningTag.value === info.from) assigningTag.value = info.to;
  cancelRenameTag();
  toastr.success(`已将「${info.from}」自动并入「${info.to}」`, '标签管理');
}

function askDeleteTag(tag: string) {
  pendingTagDelete.value = tag;
}

function confirmDeleteTag() {
  const target = pendingTagDelete.value;
  pendingTagDelete.value = '';
  if (!target) return;
  const { nextGlobal, affectedCount } = deleteArtistTagEverywhere(
    allTags.value,
    settings.nai.artistPresets,
    target,
  );
  settings.nai.artistTags = nextGlobal;
  if (assigningTag.value === target) assigningTag.value = '';
  if (renamingTag.value === target) cancelRenameTag();
  toastr.success(
    affectedCount
      ? `已删除标签「${target}」，并从 ${affectedCount} 条画师串中同步移除`
      : `已删除标签「${target}」`,
    '标签管理',
  );
}

function toggleAssignPanel(tag: string) {
  assignArtistSearch.value = '';
  assigningTag.value = assigningTag.value === tag ? '' : tag;
}

const assignCandidateArtists = computed(() => {
  const q = assignArtistSearch.value.trim().toLowerCase();
  if (!q) return settings.nai.artistPresets;
  return settings.nai.artistPresets.filter(
    p => p.name.toLowerCase().includes(q) || p.prompt.toLowerCase().includes(q),
  );
});

function hasTagOnArtist(preset: NaiArtistPreset, tag: string): boolean {
  return !!preset.tags?.includes(tag);
}

function toggleArtistTagAssignment(preset: NaiArtistPreset, tag: string, on: boolean) {
  const current = [...(preset.tags ?? [])];
  if (on) {
    if (current.includes(tag)) return;
    if (current.length >= MAX_ARTIST_TAGS) {
      toastr.warning(`「${preset.name}」已有 ${MAX_ARTIST_TAGS} 个标签，无法继续添加`, '标签管理');
      return;
    }
    registerGlobalTag(tag);
    preset.tags = [...current, tag];
  } else {
    const next = current.filter(t => t !== tag);
    preset.tags = next.length ? next : undefined;
  }
}

/* ============ 预览图 ============ */

const PREVIEW_MAX_EDGE = 512;

const previewFileInput = ref<HTMLInputElement | null>(null);
let previewTarget: NaiArtistPreset | null = null;
const uploadingId = ref<string | null>(null);

function pickPreview(preset: NaiArtistPreset) {
  if (uploadingId.value) return;
  previewTarget = preset;
  previewFileInput.value?.click();
}

async function onPreviewFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  const target = previewTarget;
  previewTarget = null;
  if (!file || !target) return;
  uploadingId.value = target.id;
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const jpeg = await makeJpegThumbnail(dataUrl, PREVIEW_MAX_EDGE, 0.85);
    const base64 = jpeg.split(',')[1] ?? '';
    target.previewPath = await uploadUserImage(ARTIST_PREVIEW_FOLDER, target.id, base64, 'jpg');
    bumpArtistPreview(target.id);
  } catch (error) {
    toastr.error(errorMessage(error), '预览图上传失败');
  } finally {
    uploadingId.value = null;
  }
}

async function removePreview(preset: NaiArtistPreset) {
  const path = preset.previewPath;
  if (!path) return;
  preset.previewPath = undefined;
  try {
    await deleteUserImage(path);
  } catch (error) {
    toastr.warning(`预览图引用已移除,但文件清理失败：${errorMessage(error)}`, '画师串');
  }
}

/* ============ 删除(编辑弹窗里的单条与多选批量共用确认框) ============ */

const deleteOpen = ref(false);
const deleteList = ref<NaiArtistPreset[]>([]);
const deleting = ref(false);

const deleteAffects = computed<NaiPlan[]>(() => {
  const ids = new Set(deleteList.value.map(p => p.id));
  return [...settings.nai.plans, ...allOtherNaiPlans()].filter(p => ids.has(p.artistId));
});

function askDelete(presets: NaiArtistPreset[]) {
  if (!presets.length) return;
  deleteList.value = presets;
  deleteOpen.value = true;
}

function askDeleteSelected() {
  const byId = new Map(settings.nai.artistPresets.map(p => [p.id, p]));
  askDelete([...selected.value].map(id => byId.get(id)).filter((p): p is NaiArtistPreset => !!p));
}

async function removeArtists(presets: NaiArtistPreset[]): Promise<{ removed: number; fileFailures: number }> {
  const ids = new Set(presets.map(p => p.id));
  const plan = planArtistRemoval(settings.nai.artistPresets, ids);
  let fileFailures = 0;
  for (const p of plan.removed) {
    if (!p.previewPath) continue;
    try {
      await deleteUserImage(p.previewPath);
    } catch {
      fileFailures += 1;
    }
  }
  settings.nai.artistPresets = settings.nai.artistPresets.filter(a => !ids.has(a.id));
  for (const p of [...settings.nai.plans, ...allOtherNaiPlans()]) {
    if (ids.has(p.artistId)) p.artistId = '';
  }
  const nextSelected = new Set(selected.value);
  for (const id of ids) nextSelected.delete(id);
  selected.value = nextSelected;
  return { removed: plan.removed.length, fileFailures };
}

async function confirmDelete() {
  if (deleting.value) return;
  deleting.value = true;
  const { removed, fileFailures } = await removeArtists(deleteList.value);
  deleteOpen.value = false;
  deleting.value = false;
  if (editItem.value && !settings.nai.artistPresets.includes(editItem.value.preset) && !editItem.value.builtin) {
    editItem.value = null;
  }
  if (multi.value && !settings.nai.artistPresets.length) multi.value = false;
  if (fileFailures) {
    toastr.warning(`已删除 ${removed} 条,但 ${fileFailures} 张预览图文件清理失败`, '画师串');
  } else {
    toastr.success(`已删除 ${removed} 条画师串`, '画师串');
  }
}

function planNames(plans: NaiPlan[]): string {
  return plans.map(p => `「${p.name || '未命名方案'}」`).join('');
}

/* ============ 从原图批量提取画师串 ============ */

const imageImportInput = ref<HTMLInputElement | null>(null);
const imageImportOpen = ref(false);
const imageImportFiles = ref<File[]>([]);

function triggerImageImport() {
  imageImportInput.value?.click();
}

function onImageImportPick(event: Event) {
  const input = event.target as HTMLInputElement;
  const picked = input.files ? Array.from(input.files) : [];
  input.value = '';
  if (!picked.length) return;
  imageImportFiles.value = picked;
  imageImportOpen.value = true;
}

function copySourceSeed(seed: string) {
  void copyText(seed, '原图种子已复制');
}
</script>

<template>
  <div class="al">
    <input
      v-if="items.length > SEARCH_THRESHOLD"
      v-model="search"
      class="bbi-input al-search"
      type="search"
      placeholder="搜索名称,标签或画师串内容…"
      spellcheck="false"
      aria-label="搜索画师串"
    />

    <div class="al-scroll">
      <p v-if="!filtered.length" class="al-empty">没有匹配「{{ search }}」的画师串。</p>
      <div v-else class="al-grid">
        <ArtistTile
          v-for="item in filtered"
          :key="item.preset.id"
          :preset="item.preset"
          :builtin="item.builtin"
          :checked="multi && !item.builtin ? selected.has(item.preset.id) : undefined"
          :disabled="multi && item.builtin"
          @click="onRowClick(item)"
        />
      </div>
    </div>

    <div class="list-foot">
      <template v-if="!multi">
        <button class="bbi-btn bbi-btn-sm" type="button" @click="addArtist">
          <Icon name="plus" :size="12" />
          新建
        </button>
        <button
          class="bbi-btn bbi-btn-sm"
          type="button"
          title="从本地 PNG / WebP / JPG 原图批量读取提示词与预览图"
          @click="triggerImageImport"
        >
          <Icon name="generate" :size="12" />
          原图导入
        </button>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="openTagManager">
          <Icon name="tag" :size="12" />
          标签
        </button>
        <span class="list-foot-spacer"></span>
        <button
          v-if="settings.nai.artistPresets.length"
          class="quiet-btn"
          type="button"
          title="勾选多条批量删除"
          @click="toggleMulti"
        >
          <Icon name="checklist" :size="13" />
          多选
        </button>
      </template>
      <template v-else>
        <span class="al-count">已选 {{ selected.size }} 条</span>
        <button class="quiet-btn" type="button" :disabled="!selectableFiltered.length" @click="toggleSelectAllFiltered">
          {{ allFilteredSelected ? '取消全选' : '全选' }}
        </button>
        <span class="list-foot-spacer"></span>
        <button
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          :disabled="!selected.size"
          @click="askDeleteSelected"
        >
          <Icon name="trash" :size="12" />
          删除所选
        </button>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="toggleMulti">完成</button>
      </template>
    </div>
  </div>

  <!-- 编辑/查看:名称 + 标签 + 画师串 + 正/负面词 + 预览图 -->
  <ModalMask :open="!!editItem" @close="cancelEdit">
    <div
      v-if="editItem"
      class="bbi-modal al-edit"
      role="dialog"
      aria-modal="true"
      :aria-label="editItem.builtin ? '查看画师串' : '编辑画师串'"
    >
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">
          {{ editItem.builtin ? '查看画师串(内置)' : editIsNew ? '新建画师串' : '编辑画师串' }}
        </span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="cancelEdit">
          <Icon name="close" />
        </button>
      </header>

      <div class="al-edit-scroll">
        <label class="bbi-modal-field al-edit-name">
          <span class="bbi-modal-label">名称</span>
          <input
            v-model="editName"
            class="bbi-input"
            type="text"
            :readonly="editItem.builtin"
            placeholder="画师串名称"
            spellcheck="false"
          />
        </label>

        <div v-if="!editItem.builtin || editItem.preset.previewPath" class="al-preview">
          <img
            v-if="editItem.preset.previewPath"
            class="al-thumb"
            :src="artistPreviewSrc(editItem.preset)"
            :alt="editItem.preset.name"
          />
          <button
            v-else
            class="al-thumb al-thumb--empty"
            type="button"
            :disabled="uploadingId === editItem.preset.id"
            title="上传预览图"
            @click="pickPreview(editItem.preset)"
          >
            <Icon name="upload" :size="18" />
          </button>
          <div v-if="!editItem.builtin" class="al-preview-ops">
            <span class="bbi-modal-label">预览图</span>
            <span class="al-preview-btns">
              <button
                class="bbi-btn bbi-btn-sm"
                type="button"
                :disabled="uploadingId === editItem.preset.id"
                @click="pickPreview(editItem.preset)"
              >
                {{ uploadingId === editItem.preset.id ? '上传中…' : editItem.preset.previewPath ? '更换' : '上传' }}
              </button>
              <button
                v-if="editItem.preset.previewPath"
                class="bbi-btn bbi-btn-sm bbi-btn-danger"
                type="button"
                @click="removePreview(editItem.preset)"
              >
                移除
              </button>
            </span>

            <!-- [更换][移除]下方紧凑标签区：利用 112px 缩略图右侧的天然空白，零高度挤压，最多2个标签 -->
            <div class="al-tag-row">
              <span v-for="t in editTags" :key="t" class="al-tag-pill">
                <span class="al-tag-pill-text">{{ t }}</span>
                <button
                  type="button"
                  class="al-tag-pill-del"
                  :title="`移除标签「${t}」`"
                  :aria-label="`移除标签${t}`"
                  @click="removeTagFromDraft(t)"
                >
                  <Icon name="close" :size="10" />
                </button>
              </span>

              <div v-if="editTags.length < MAX_ARTIST_TAGS" class="al-tag-add-wrap">
                <button
                  type="button"
                  class="al-tag-add-btn"
                  title="添加标签（最多 2 个）"
                  aria-label="添加标签"
                  @click="openEditTagPopover"
                >
                  <Icon name="plus" :size="11" />
                  <span v-if="!editTags.length" class="al-tag-add-label">标签</span>
                </button>

                <div v-if="tagAddOpen" class="al-tag-pop">
                  <form class="al-tag-pop-form" @submit.prevent="addTagToDraft(tagAddInput)">
                    <input
                      ref="tagAddInputEl"
                      v-model="tagAddInput"
                      class="bbi-input al-tag-pop-input"
                      type="text"
                      maxlength="36"
                      placeholder="标签(可逗号分隔)"
                      spellcheck="false"
                    />
                    <button
                      class="bbi-btn bbi-btn-sm bbi-btn-primary al-tag-pop-submit"
                      type="submit"
                      :disabled="!tagAddInput.trim()"
                    >
                      添加
                    </button>
                  </form>
                  <div v-if="availableEditTagSuggestions.length" class="al-tag-pop-chips">
                    <button
                      v-for="sug in availableEditTagSuggestions"
                      :key="sug"
                      type="button"
                      class="al-tag-sug"
                      @click="addTagToDraft(sug)"
                    >
                      {{ sug }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="al-edit-body">
          <div v-if="!editItem.builtin" class="bbi-select-row al-bind-mode-row">
            <span class="bbi-modal-label">绑定导演模式</span>
            <BbiSelect
              v-model="editBoundDirectorMode"
              :options="boundModeOptions"
              aria-label="绑定导演模式"
            />
          </div>

          <div v-if="!editItem.builtin && ensureQuickVibeGroups().length" class="bbi-select-row al-bind-mode-row">
            <span class="bbi-modal-label">绑定快捷 Vibe 组</span>
            <BbiSelect
              v-model="editBoundQuickVibeGroup"
              :options="boundQuickVibeOptions"
              aria-label="绑定快捷 Vibe 组"
            />
          </div>

          <div class="bbi-modal-field">
            <span class="bbi-modal-label">画师串</span>
            <BbiTextarea
              v-model="editPrompt"
              :rows="4"
              :max-rows="12"
              mono
              :readonly="editItem.builtin"
              placeholder="artist:xxx, artist:yyy"
            />
          </div>

          <div class="bbi-modal-field">
            <span class="bbi-modal-label">正面质量词</span>
            <BbiTextarea
              v-model="editQuality"
              :rows="3"
              :max-rows="10"
              mono
              :readonly="editItem.builtin"
              placeholder="留空 = 使用当前模型的官方质量词"
            />
          </div>

          <div class="bbi-modal-field">
            <span class="bbi-modal-label">负面提示词</span>
            <BbiTextarea
              v-model="editNegative"
              :rows="3"
              :max-rows="10"
              mono
              :readonly="editItem.builtin"
              placeholder="留空 = 使用当前模型的官方负面词"
            />
          </div>

          <p class="bbi-field-hint">正/负面词随画师串一起切换，各自留空时使用当前模型的官方词。</p>

          <p
            v-if="editItem.preset.sourceSeed"
            class="bbi-field-hint al-seed-record"
            title="点击复制原图参考种子（仅作数据记录，不会锁死生图随机种子）"
            @click="copySourceSeed(editItem.preset.sourceSeed)"
          >
            原图参考种子：<span>{{ editItem.preset.sourceSeed }}</span>（仅作留存记录，点击可复制）
          </p>
        </div>
      </div>

      <footer class="bbi-modal-foot al-edit-foot">
        <button
          v-if="!editItem.builtin && !editIsNew"
          class="bbi-btn bbi-btn-danger"
          type="button"
          @click="askDelete([editItem.preset])"
        >
          <Icon name="trash" /> 删除
        </button>
        <button
          v-if="!editIsNew"
          class="bbi-btn"
          type="button"
          title="按眼下的名称与内容另存一条,原条目不变"
          @click="duplicateFromEdit"
        >
          <Icon name="copy" /> {{ editItem.builtin ? '复制为我的画师串' : '复制' }}
        </button>
        <span class="bbi-modal-foot-spacer"></span>
        <template v-if="editItem.builtin">
          <button class="bbi-btn bbi-btn-primary" type="button" @click="cancelEdit">关闭</button>
        </template>
        <template v-else>
          <button class="bbi-btn" type="button" @click="cancelEdit">取消</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="saveEdit">完成</button>
        </template>
      </footer>
    </div>
  </ModalMask>

  <!-- 标签管理弹窗 -->
  <ModalMask :open="tagMgrOpen" @close="closeTagManager">
    <div
      v-if="tagMgrOpen"
      class="bbi-modal al-tag-mgr"
      role="dialog"
      aria-modal="true"
      aria-label="标签管理"
    >
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">标签管理</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="closeTagManager">
          <Icon name="close" />
        </button>
      </header>

      <p class="bbi-field-hint tm-hint">
        每条画师串最多挂 {{ MAX_ARTIST_TAGS }} 个标签。支持用逗号一次新建多个标签；改名自动同步，删除同步移除串内标签。
      </p>

      <form class="tm-create" @submit.prevent="createTagInMgr">
        <input
          v-model="newMgrTagInput"
          class="bbi-input tm-create-input"
          type="text"
          maxlength="64"
          placeholder="新建标签（可用逗号分隔多个）…"
          spellcheck="false"
        />
        <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="submit" :disabled="!newMgrTagInput.trim()">
          <Icon name="plus" :size="12" /> 新建
        </button>
      </form>

      <div class="tm-body">
        <p v-if="!allTags.length" class="al-empty">还没有标签，在上方输入名称新建一个吧。</p>
        <div v-else class="tm-grid">
          <div
            v-for="tag in allTags"
            :key="tag"
            class="tm-card"
            :class="{ 'is-expanded': assigningTag === tag || renamingTag === tag }"
          >
            <div class="tm-head">
              <template v-if="renamingTag === tag">
                <form class="tm-rename-form" @submit.prevent="submitRenameTag(tag)">
                  <input
                    v-model="renamingDraft"
                    class="bbi-input tm-rename-input"
                    type="text"
                    maxlength="24"
                    spellcheck="false"
                  />
                  <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="submit">保存</button>
                  <button class="bbi-btn bbi-btn-sm" type="button" @click="cancelRenameTag">取消</button>
                </form>
              </template>
              <template v-else>
                <span class="tm-tag-badge" :title="tag">{{ tag }}</span>
                <span class="tm-tag-meta">{{ tagPresetCount(tag) }}条</span>
                <span class="list-foot-spacer"></span>
                <button
                  class="bbi-icon-mini tm-add-btn"
                  type="button"
                  :class="{ 'is-on': assigningTag === tag }"
                  :title="assigningTag === tag ? '收起勾选列表' : `为「${tag}」勾选添加画师串`"
                  :aria-label="`为${tag}添加画师串`"
                  @click="toggleAssignPanel(tag)"
                >
                  <Icon name="plus" :size="12" />
                </button>
                <button
                  class="bbi-icon-mini"
                  type="button"
                  title="重命名标签"
                  aria-label="重命名标签"
                  @click="startRenameTag(tag)"
                >
                  <Icon name="edit" :size="12" />
                </button>
                <button
                  class="bbi-icon-mini tm-del-btn"
                  type="button"
                  title="删除标签"
                  aria-label="删除标签"
                  @click="askDeleteTag(tag)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </template>
            </div>

            <!-- 按标签勾选/移除画师串 -->
            <div v-if="assigningTag === tag" class="tm-assign">
              <p v-if="!settings.nai.artistPresets.length" class="bbi-field-hint">
                还没有自建画师串，请先新建或导入画师串。
              </p>
              <template v-else>
                <input
                  v-if="settings.nai.artistPresets.length > SEARCH_THRESHOLD"
                  v-model="assignArtistSearch"
                  class="bbi-input tm-assign-search"
                  type="search"
                  placeholder="筛选画师串…"
                  spellcheck="false"
                />
                <div class="tm-assign-list">
                  <label
                    v-for="p in assignCandidateArtists"
                    :key="p.id"
                    class="tm-assign-row"
                    :class="{ 'is-disabled': !canToggleTagOnArtist(p, tag) }"
                  >
                    <input
                      type="checkbox"
                      class="bbi-checkbox"
                      :checked="hasTagOnArtist(p, tag)"
                      :disabled="!canToggleTagOnArtist(p, tag)"
                      @change="toggleArtistTagAssignment(p, tag, ($event.target as HTMLInputElement).checked)"
                    />
                    <span class="tm-assign-name">{{ p.name || '未命名画师串' }}</span>
                    <span class="tm-assign-tags">
                      <span v-for="pt in p.tags ?? []" :key="pt" class="tm-mini-tag">{{ pt }}</span>
                      <span v-if="!canToggleTagOnArtist(p, tag)" class="tm-full-hint">已满2个</span>
                    </span>
                  </label>
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>

      <footer class="bbi-modal-foot">
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn bbi-btn-primary" type="button" @click="closeTagManager">完成</button>
      </footer>
    </div>
  </ModalMask>

  <!-- 同名标签自动并入确认框 -->
  <ConfirmDialog
    v-model:open="mergeConfirmOpen"
    top-layer
    title="同名标签并入"
    confirm-text="自动并入"
    @confirm="confirmMergeTag"
  >
    标签「{{ mergePrompt?.to }}」已存在，是否将「{{ mergePrompt?.from }}」自动并入？并入后关联画师串的标签会自动更新并去重。
  </ConfirmDialog>

  <!-- 删除标签确认框（统一同步删除串内标签） -->
  <ConfirmDialog
    v-model:open="tagDeleteConfirmOpen"
    top-layer
    title="删除标签"
    confirm-text="确认删除"
    confirm-icon="trash"
    tone="danger"
    @confirm="confirmDeleteTag"
  >
    确定删除标签「{{ pendingTagDelete }}」吗？
    <template v-if="pendingTagDeleteCount">
      将同步从 {{ pendingTagDeleteCount }} 条画师串中移除该标签（画师串本身不会被删除）。
    </template>
  </ConfirmDialog>

  <!-- 删除画师串确认 -->
  <ConfirmDialog
    v-model:open="deleteOpen"
    top-layer
    title="删除画师串"
    :confirm-text="deleting ? '删除中…' : '删除'"
    confirm-icon="trash"
    tone="danger"
    :busy="deleting"
    @confirm="confirmDelete"
  >
    <template v-if="deleteList.length === 1">
      确定删除画师串「{{ deleteList[0]?.name || '未命名画师串' }}」?
    </template>
    <template v-else>确定删除选中的 {{ deleteList.length }} 条画师串?</template>
    <template v-if="deleteAffects.length">
      {{ planNames(deleteAffects) }}在用,删除后改为不使用画师串。
    </template>
    删除后无法恢复。
  </ConfirmDialog>

  <input ref="previewFileInput" type="file" accept="image/*" hidden @change="onPreviewFileChange" />
  <input
    ref="imageImportInput"
    type="file"
    accept=".png, .webp, .jpg, .jpeg, image/png, image/webp, image/jpeg, application/octet-stream"
    multiple
    hidden
    @change="onImageImportPick"
  />
  <ArtistImageImportModal v-model:open="imageImportOpen" :files="imageImportFiles" />
</template>

<style scoped>
.al-search {
  margin-bottom: 8px;
  padding: 6px 10px;
}

.al-scroll {
  max-height: 400px;
  overflow-y: auto;
}
.al-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 12px 10px;
  padding: 3px;
}
.al-empty {
  margin: 0;
  padding: 18px 14px;
  font-size: 12.5px;
  color: var(--bbi-ink-muted);
}
.al-count {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-accent);
  white-space: nowrap;
}

/* —— 编辑弹窗：头尾保留，名称、预览与正文在受限区域内统一滚动 —— */
.al-edit {
  max-width: 520px;
  max-height: 86vh;
  max-height: 86dvh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.al-edit .bbi-modal-head {
  position: static;
  flex: 0 0 auto;
}
.al-edit-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-right: 2px;
}
.al-edit-name {
  flex: 0 0 auto;
  /* 原先名称在正文的12px间距；移动后抵消外层14px间距的差值。 */
  margin-bottom: -2px;
}
.al-edit .al-preview {
  flex: 0 0 auto;
}
.al-edit-body {
  flex: 0 0 auto;
  min-height: auto;
  overflow: visible;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 2px;
}
.al-edit-foot {
  flex: 0 0 auto;
  align-items: center;
  margin: 0 -18px -18px;
  padding: 12px 18px 18px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-bg);
}
.al-edit .bbi-input[readonly] {
  color: var(--bbi-ink-soft);
}
.al-preview {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14px;
}
.al-thumb {
  flex: none;
  width: 84px;
  height: 112px;
  object-fit: cover;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.al-thumb--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  border-style: dashed;
  border-color: var(--bbi-line-strong);
  color: var(--bbi-ink-muted);
  cursor: pointer;
}
.al-thumb--empty:hover:not(:disabled) {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.al-preview-ops {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.al-preview-btns {
  display: flex;
  gap: 6px;
}

/* 编辑窗 [更换][移除] 下方的紧凑标签栏：不撑高 112px 预览区 */
.al-tag-row {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  margin-top: 2px;
}
.al-tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 4px 0 8px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
}
.al-tag-pill-text {
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.al-tag-pill-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: currentColor;
  cursor: pointer;
  opacity: 0.75;
}
.al-tag-pill-del:hover {
  opacity: 1;
  background: var(--bbi-surface);
  color: var(--bbi-danger);
}
/* 静态定位让浮层锚定在整行 .al-tag-row 左缘，已有第1个标签时 [+] 在右也不会把浮层挤出弹窗右边界 */
.al-tag-add-wrap {
  position: static;
  display: inline-flex;
}
.al-tag-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border: 1px dashed var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 11.5px;
  cursor: pointer;
}
.al-tag-add-btn:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}
.al-tag-add-label {
  line-height: 1;
}
/* 固定短宽度 192px 且不超出右侧可用区，输入框定宽 122px + 添加按钮，绝不横向撑开弹窗 */
.al-tag-pop {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 30;
  width: 192px;
  max-width: 100%;
  padding: 7px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  box-shadow: var(--bbi-shadow);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.al-tag-pop-form {
  display: flex;
  align-items: center;
  gap: 5px;
}
.al-tag-pop-input {
  width: 122px;
  flex: 1 1 0;
  min-width: 0;
  height: 26px;
  padding: 2px 7px;
  font-size: 12px;
}
.al-tag-pop-submit {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 9px;
}
.al-tag-pop-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 84px;
  overflow-y: auto;
}
.al-tag-sug {
  padding: 2px 7px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 11px;
  cursor: pointer;
}
.al-tag-sug:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.al-bind-mode-row {
  padding: 2px 0;
}
.al-bind-mode-row :deep(.bbi-select-box) {
  width: 210px;
  max-width: 65%;
}
.al-seed-record {
  margin-top: -4px;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  cursor: pointer;
  user-select: none;
}
.al-seed-record span {
  font-family: var(--bbi-font-mono);
}
.al-seed-record:hover {
  color: var(--bbi-accent);
}

/* —— 标签管理弹窗：收紧双列等高网格，长名称框内横向可滑，超出列表纵向可滑 —— */
.al-tag-mgr {
  max-width: 560px;
  max-height: 82vh;
  max-height: 82dvh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.al-tag-mgr .bbi-modal-head {
  position: static;
  flex: 0 0 auto;
}
.tm-hint {
  margin: 0;
  flex: 0 0 auto;
}
.tm-create {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}
.tm-create-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
}
.tm-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 48vh;
  overflow-y: auto;
}
.tm-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  align-items: start;
}
.tm-card {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  overflow: hidden;
  min-width: 0;
}
/* 展开勾选面板或重命名时自动跨满两列，平时全部严格 36px 整齐双列 */
.tm-card.is-expanded {
  grid-column: 1 / -1;
}
.tm-head {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 36px;
  padding: 0 7px;
  background: var(--bbi-surface);
  min-width: 0;
}
.tm-tag-badge {
  flex: 0 1 auto;
  max-width: 96px;
  height: 22px;
  line-height: 22px;
  padding: 0 7px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
}
.tm-tag-meta {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.tm-head :deep(.bbi-icon-mini) {
  width: 22px;
  height: 22px;
}
.tm-add-btn.is-on {
  background: var(--bbi-accent);
  border-color: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}
.tm-rename-form {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}
.tm-rename-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 26px;
  padding: 2px 8px;
  font-size: 12px;
}
.tm-del-btn:hover {
  color: var(--bbi-danger) !important;
  border-color: var(--bbi-danger) !important;
}
.tm-assign {
  padding: 8px 10px;
  border-top: 1px solid var(--bbi-line);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tm-assign-search {
  padding: 5px 8px;
  font-size: 12px;
}
.tm-assign-list {
  max-height: 170px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tm-assign-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  cursor: pointer;
  font-size: 12.5px;
}
.tm-assign-row.is-disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.tm-assign-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tm-assign-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.tm-mini-tag {
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
}
.tm-full-hint {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
.al-tag-mgr .bbi-modal-foot {
  flex: 0 0 auto;
}

@media (max-width: 420px) {
  .tm-tag-badge {
    max-width: 68px;
  }
}

.list-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.list-foot-spacer {
  flex: 1 1 auto;
}
.quiet-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.quiet-btn:hover:not(:disabled) {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.quiet-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.quiet-btn:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
}
.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 12px;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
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
.bbi-btn-danger:disabled {
  color: var(--bbi-ink-muted);
  cursor: not-allowed;
  opacity: 0.6;
}
</style>
