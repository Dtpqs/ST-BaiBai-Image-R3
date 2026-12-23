<script setup lang="ts">
import {
  clampRefStrength,
  clampRefUnit,
  deleteRefAssetFiles,
  NAI_PRECISE_REF_TYPES,
  saveRefAssetFiles,
  type NaiPreciseRefBinding,
  type NaiPreciseRefType,
  type NaiRefAsset,
  type NaiRefAssetKind,
} from '@/backends/refLibraryStore';
import { isNai5, naiSupportsOutfitRef, naiSupportsPreciseRef } from '@/backends/nai';
import BbiSelect from '@/components/BbiSelect.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import CharCoverGalleryPicker from '@/pages/characters/CharCoverGalleryPicker.vue';
import { charPortraitSrc } from '@/pages/characters/charPortrait';
import { randomUuid } from '@/randomUuid';
import { makeJpegThumbnail } from '@/st/imageFile';
import { charTagLib } from '@/state/charTags';
import { globalCharTagLib } from '@/state/globalCharTags';
import {
  activeNaiPlan,
  detachRefAssetFromPlans,
  ensureRefAssets,
  ensureStudioChars,
  settings,
} from '@/state/settings';
import { sendToStudio } from '@/state/studioBridge';
import { computed, ref } from 'vue';

const props = defineProps<{
  /** 当前展示的子库类型：precise=精准参考 | img2img=图生图底图 */
  kind: NaiRefAssetKind;
}>();

const activePlan = computed(() => activeNaiPlan());
const supportsPrecise = computed(() => naiSupportsPreciseRef(activePlan.value.model));
const supportsOutfit = computed(() => naiSupportsOutfitRef(activePlan.value.model));
const isV5 = computed(() => isNai5(activePlan.value.model));

const fileInput = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const search = ref('');
/** 分组筛选：'__all__' = 全部，'__ungrouped__' = 未分组，其余为具体分组名 */
const activeGroup = ref('__all__');
const galleryOpen = ref(false);
const charPickerOpen = ref(false);
const expandedId = ref<string | null>(null);
const pendingDelete = ref<NaiRefAsset | null>(null);
const deleteOpen = computed({
  get: () => !!pendingDelete.value,
  set: v => {
    if (!v) pendingDelete.value = null;
  },
});

const allAssets = computed(() => ensureRefAssets().filter(a => a.kind === props.kind));

const groupNames = computed(() => {
  const set = new Set<string>();
  for (const a of allAssets.value) {
    const g = a.group.trim();
    if (g) set.add(g);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
});

const ungroupedCount = computed(() => allAssets.value.filter(a => !a.group.trim()).length);

const REF_UNGROUPED = '__ungrouped__';
const REF_NEW_GROUP = '__new_group__';
const REF_GROUP_PREFIX = 'grp:';

const groupSelectOptions = computed(() => [
  { value: REF_UNGROUPED, label: '未分组' },
  ...groupNames.value.map(g => ({ value: `${REF_GROUP_PREFIX}${g}`, label: g })),
  { value: REF_NEW_GROUP, label: '＋ 新建分组…' },
]);

/** 正在输入新分组名的条目 id 与草稿（替代手机端易被拦截的 window.prompt 与不可打开的 datalist） */
const newGroupAssetId = ref<string | null>(null);
const newGroupDraft = ref('');

function groupSelectValue(asset: NaiRefAsset): string {
  const g = asset.group.trim();
  return g ? `${REF_GROUP_PREFIX}${g}` : REF_UNGROUPED;
}

function onSelectAssetGroup(asset: NaiRefAsset, val: string) {
  if (val === REF_UNGROUPED) {
    asset.group = '';
    if (newGroupAssetId.value === asset.id) newGroupAssetId.value = null;
    return;
  }
  if (val.startsWith(REF_GROUP_PREFIX)) {
    asset.group = val.slice(REF_GROUP_PREFIX.length);
    if (newGroupAssetId.value === asset.id) newGroupAssetId.value = null;
    return;
  }
  if (val === REF_NEW_GROUP) {
    newGroupAssetId.value = asset.id;
    newGroupDraft.value = '';
  }
}

function confirmNewGroup(asset: NaiRefAsset) {
  const name = newGroupDraft.value.trim();
  if (!name) {
    toastr.warning('请先输入新分组名', '柏宝绘');
    return;
  }
  asset.group = name;
  newGroupAssetId.value = null;
  newGroupDraft.value = '';
}

function cancelNewGroup() {
  newGroupAssetId.value = null;
  newGroupDraft.value = '';
}

const filteredAssets = computed(() => {
  const q = search.value.trim().toLowerCase();
  return allAssets.value.filter(a => {
    const g = a.group.trim();
    if (activeGroup.value === '__ungrouped__' && g) return false;
    if (activeGroup.value !== '__all__' && activeGroup.value !== '__ungrouped__' && g !== activeGroup.value) {
      return false;
    }
    if (!q) return true;
    return (
      a.name.toLowerCase().includes(q) ||
      g.toLowerCase().includes(q) ||
      (a.linkedCharName ?? '').toLowerCase().includes(q)
    );
  });
});

const refTypeOptions = computed(() =>
  NAI_PRECISE_REF_TYPES.filter(t => !t.v5Only || supportsOutfit.value),
);

function typeShortLabel(t: NaiPreciseRefType): string {
  return NAI_PRECISE_REF_TYPES.find(item => item.value === t)?.shortLabel ?? t;
}

function bindingOf(assetId: string): NaiPreciseRefBinding | undefined {
  return (activePlan.value.preciseRefs ?? []).find(b => b.refId === assetId);
}

function isMountedOnActivePlan(assetId: string): boolean {
  return !!bindingOf(assetId);
}

function toggleMountOnPlan(asset: NaiRefAsset) {
  if (props.kind !== 'precise') return;
  if (!Array.isArray(activePlan.value.preciseRefs)) {
    activePlan.value.preciseRefs = [];
  }
  const idx = activePlan.value.preciseRefs.findIndex(b => b.refId === asset.id);
  if (idx >= 0) {
    activePlan.value.preciseRefs.splice(idx, 1);
  } else {
    activePlan.value.preciseRefs.push({
      refId: asset.id,
      refType: asset.refType,
      strength: asset.strength,
      fidelity: asset.fidelity,
      preferSameOutfit: asset.preferSameOutfit,
    });
  }
}

function syncMountedBinding(asset: NaiRefAsset) {
  const b = bindingOf(asset.id);
  if (!b) return;
  b.refType = asset.refType;
  b.strength = asset.strength;
  b.fidelity = asset.fidelity;
  b.preferSameOutfit = asset.preferSameOutfit;
}

/** 已有公式照封面的角色列表（绘台 + 全局 + 本聊天去重），供一键引入精准参考。 */
const charCoverCandidates = computed(() => {
  const portraits = settings.charPortraits ?? {};
  const out: { key: string; name: string; path: string }[] = [];
  const seen = new Set<string>();
  const allNames = new Set<string>([
    ...ensureStudioChars().map(e => e.name),
    ...globalCharTagLib.entries.map(e => e.name),
    ...charTagLib.entries.map(e => e.name),
  ]);
  for (const [key, path] of Object.entries(portraits)) {
    if (!path) continue;
    const parts = key.split(':');
    const name = parts.length >= 2 ? parts.slice(parts[0] === 'chat' ? 2 : 1).join(':') : key;
    const clean = name.trim();
    if (!clean || seen.has(clean)) continue;
    if (allNames.size && !allNames.has(clean)) continue;
    seen.add(clean);
    out.push({ key, name: clean, path: charPortraitSrc(path) });
  }
  return out;
});

async function readBlobMeta(blob: Blob): Promise<{ base64: string; mime: string; width: number; height: number; thumbnail: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const mime = dataUrl.match(/^data:([^;,]+)/i)?.[1] || blob.type || 'image/png';
  const dim = await new Promise<{ width: number; height: number }>(resolve => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = dataUrl;
  });
  const thumbnail = await makeJpegThumbnail(dataUrl, 320, 0.82).catch(() => '');
  return { base64, mime, width: dim.width, height: dim.height, thumbnail };
}

async function addAssetFromBlob(
  blob: Blob,
  name: string,
  extra: Partial<Pick<NaiRefAsset, 'refType' | 'linkedCharName'>> = {},
) {
  const id = `ref_${randomUuid().slice(0, 12)}`;
  const meta = await readBlobMeta(blob);
  const { dataPath, thumbnailPath } = await saveRefAssetFiles(
    { image: meta.base64, thumbnail: meta.thumbnail, mime: meta.mime },
    id,
  );
  const defaultGroup =
    activeGroup.value !== '__all__' && activeGroup.value !== '__ungrouped__' ? activeGroup.value : '';
  const asset: NaiRefAsset = {
    id,
    name: name.trim() || (props.kind === 'precise' ? '精准参考' : '底图'),
    kind: props.kind,
    group: defaultGroup,
    dataPath,
    thumbnailPath,
    width: meta.width,
    height: meta.height,
    refType: extra.refType ?? 'character',
    strength: 0.6,
    fidelity: 1,
    preferSameOutfit: false,
    ...(extra.linkedCharName ? { linkedCharName: extra.linkedCharName } : {}),
    createdAt: Date.now(),
  };
  ensureRefAssets().unshift(asset);
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (!files.length) return;
  busy.value = true;
  try {
    let added = 0;
    for (const file of files) {
      const baseName = file.name.replace(/\.[^.]+$/, '') || '参考图';
      await addAssetFromBlob(file, baseName);
      added += 1;
    }
    toastr.success(`已加入 ${added} 张到${props.kind === 'precise' ? '精准参考' : '底图'}`, '柏宝绘');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '柏宝绘');
  } finally {
    busy.value = false;
  }
}

async function onPickFromGallery(imagePath: string) {
  galleryOpen.value = false;
  if (!imagePath) return;
  busy.value = true;
  try {
    const resp = await fetch(imagePath, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`读取图库图片失败 (${resp.status})`);
    const blob = await resp.blob();
    const rawName = decodeURIComponent(imagePath.split('/').pop() ?? '').replace(/\.[^.]+$/, '') || '图库参考';
    await addAssetFromBlob(blob, rawName);
    toastr.success('已从图库导入', '柏宝绘');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '柏宝绘');
  } finally {
    busy.value = false;
  }
}

async function importCharCover(item: { name: string; path: string }) {
  charPickerOpen.value = false;
  busy.value = true;
  try {
    const resp = await fetch(item.path, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`读取角色公式照失败 (${resp.status})`);
    const blob = await resp.blob();
    await addAssetFromBlob(blob, `${item.name} · 公式照`, {
      refType: 'character',
      linkedCharName: item.name,
    });
    toastr.success(`已将「${item.name}」公式照加入精准参考`, '柏宝绘');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '柏宝绘');
  } finally {
    busy.value = false;
  }
}

async function confirmDeleteAsset() {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (!target) return;
  const list = ensureRefAssets();
  const idx = list.findIndex(a => a.id === target.id);
  if (idx >= 0) list.splice(idx, 1);
  detachRefAssetFromPlans(target.id);
  await deleteRefAssetFiles(target);
  toastr.info(`已删除「${target.name}」`, '柏宝绘');
}

function sendAssetToStudio(asset: NaiRefAsset) {
  sendToStudio({
    mode: props.kind === 'img2img' ? 'img2img' : 'txt2img',
    sourceHint: 'reflib',
    refAssetId: props.kind === 'precise' ? asset.id : undefined,
    baseImageRefAssetId: props.kind === 'img2img' ? asset.id : undefined,
  });
}

function assetThumbSrc(asset: NaiRefAsset): string {
  return asset.thumbnailPath || '';
}
</script>

<template>
  <div class="reflib">
    <p v-if="kind === 'precise'" class="bbi-field-hint reflib-hint">
      <template v-if="supportsPrecise">
        支持角色、画风、角色+画风{{ supportsOutfit ? '、服装(V5)' : '' }}全类型精准参考；勾选即挂载到当前方案「{{ activePlan.name }}」（点数消耗以官方为准）。
      </template>
      <template v-else>
        当前方案模型暂不支持精准参考，切至 NAI 4.5 或 V5 后生效。
      </template>
    </p>
    <p v-else class="bbi-field-hint reflib-hint">
      常用构图与底图沉淀在这里，随时一键带入「绘台」进行图生图或局部重绘。
    </p>

    <div class="reflib-actions">
      <button class="bbi-btn bbi-btn-sm" type="button" :disabled="busy" @click="fileInput?.click()">
        <Icon name="plus" :size="12" />
        {{ busy ? '处理中…' : '上传图片' }}
      </button>
      <button class="bbi-btn bbi-btn-sm" type="button" :disabled="busy" @click="galleryOpen = true">
        <Icon name="gallery" :size="12" />
        从图库选
      </button>
      <button
        v-if="kind === 'precise'"
        class="bbi-btn bbi-btn-sm"
        type="button"
        :disabled="busy || !charCoverCandidates.length"
        :title="charCoverCandidates.length ? '将角色管理页已设的公式照封面一键引入精准参考' : '请先在角色管理页为角色设置公式照封面'"
        @click="charPickerOpen = true"
      >
        <Icon name="characters" :size="12" />
        角色公式照
      </button>
      <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onFileChange" />
    </div>

    <!-- 明确的分组筛选栏（有任意分组时显现；新增图片默认归入当前选中的分组） -->
    <div v-if="groupNames.length" class="reflib-groups" role="tablist" aria-label="分组筛选">
      <button
        type="button"
        class="reflib-group-chip"
        :class="{ 'is-on': activeGroup === '__all__' }"
        @click="activeGroup = '__all__'"
      >
        全部 ({{ allAssets.length }})
      </button>
      <button
        v-for="g in groupNames"
        :key="g"
        type="button"
        class="reflib-group-chip"
        :class="{ 'is-on': activeGroup === g }"
        @click="activeGroup = g"
      >
        {{ g }} ({{ allAssets.filter(a => a.group.trim() === g).length }})
      </button>
      <button
        v-if="ungroupedCount"
        type="button"
        class="reflib-group-chip"
        :class="{ 'is-on': activeGroup === '__ungrouped__' }"
        @click="activeGroup = '__ungrouped__'"
      >
        未分组 ({{ ungroupedCount }})
      </button>
    </div>

    <div v-if="allAssets.length > 3" class="reflib-search-row">
      <input
        v-model="search"
        class="bbi-input reflib-search"
        type="search"
        placeholder="搜索名称、分组或角色…"
      />
      <span class="reflib-count">显示 {{ filteredAssets.length }} / {{ allAssets.length }}</span>
    </div>

    <p v-if="!allAssets.length" class="bbi-field-hint">
      {{ kind === 'precise' ? '还没有精准参考图，可上传、从图库选或直接引入角色公式照。' : '还没有底图，上传一张常用构图或从图库挑选即可。' }}
    </p>
    <p v-else-if="!filteredAssets.length" class="bbi-field-hint">当前分组或搜索条件下没有条目。</p>

    <div v-else class="reflib-grid">
      <div
        v-for="asset in filteredAssets"
        :key="asset.id"
        class="reflib-card"
        :class="{ 'is-active': kind === 'precise' && isMountedOnActivePlan(asset.id) }"
      >
        <div class="reflib-card-main">
          <div class="reflib-thumb" @click="expandedId = expandedId === asset.id ? null : asset.id">
            <img v-if="assetThumbSrc(asset)" :src="assetThumbSrc(asset)" :alt="asset.name" loading="lazy" />
            <Icon v-else name="generate" :size="20" class="reflib-thumb-empty" />
          </div>

          <div class="reflib-info">
            <div class="reflib-row1">
              <span class="reflib-name" :title="asset.name">{{ asset.name }}</span>
              <span v-if="kind === 'precise'" class="reflib-pill">{{ typeShortLabel(asset.refType) }}</span>
              <span v-else-if="asset.width && asset.height" class="reflib-pill">{{ asset.width }}×{{ asset.height }}</span>
              <span v-if="asset.group.trim()" class="reflib-pill is-group">{{ asset.group.trim() }}</span>
            </div>
            <div class="reflib-row2">
              <template v-if="kind === 'precise'">
                <span class="reflib-meta">强度 {{ asset.strength.toFixed(2) }}</span>
                <span v-if="isV5 && asset.preferSameOutfit && (asset.refType === 'character' || asset.refType === 'character&style')" class="reflib-meta">· 同服装</span>
                <span v-else-if="!isV5" class="reflib-meta">· 忠实 {{ asset.fidelity.toFixed(2) }}</span>
              </template>
            </div>
          </div>

          <div class="reflib-btns">
            <label
              v-if="kind === 'precise'"
              class="reflib-check-wrap"
              :title="isMountedOnActivePlan(asset.id) ? '已挂载到当前方案，点击取消' : '挂载到当前方案'"
            >
              <input
                type="checkbox"
                class="bbi-checkbox"
                :checked="isMountedOnActivePlan(asset.id)"
                @change="toggleMountOnPlan(asset)"
              />
            </label>
            <button
              class="bbi-icon-mini"
              type="button"
              title="一键导入绘台"
              @click="sendAssetToStudio(asset)"
            >
              <Icon name="send-studio" :size="14" />
            </button>
            <button
              class="bbi-icon-mini"
              type="button"
              :title="expandedId === asset.id ? '收起设置' : '编辑名称、分组与参数'"
              @click="expandedId = expandedId === asset.id ? null : asset.id"
            >
              <Icon name="edit" :size="13" />
            </button>
            <button
              class="bbi-icon-mini reflib-danger-btn"
              type="button"
              title="删除"
              @click="pendingDelete = asset"
            >
              <Icon name="trash" :size="13" />
            </button>
          </div>
        </div>

        <!-- 折叠细节编辑（自绘 BbiSelect 分组下拉 + 内联新建分组 + 高对比度滑块） -->
        <div v-if="expandedId === asset.id" class="reflib-detail">
          <div class="reflib-detail-row">
            <label class="reflib-field">
              <span class="reflib-field-label">名称</span>
              <input v-model="asset.name" class="bbi-input reflib-sm-input" placeholder="条目名称" />
            </label>
            <div class="reflib-field">
              <span class="reflib-field-label">所属分组</span>
              <BbiSelect
                class="reflib-group-select"
                :model-value="groupSelectValue(asset)"
                :options="groupSelectOptions"
                compact
                aria-label="所属分组"
                @update:model-value="onSelectAssetGroup(asset, $event)"
              />
            </div>
          </div>

          <div v-if="newGroupAssetId === asset.id" class="reflib-new-group-row">
            <input
              v-model="newGroupDraft"
              class="bbi-input reflib-sm-input reflib-new-group-input"
              placeholder="输入新分组名（如：角色A / 画风）"
              @keydown.enter.prevent="confirmNewGroup(asset)"
              @keydown.esc.prevent="cancelNewGroup"
            />
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="confirmNewGroup(asset)">
              确定
            </button>
            <button class="bbi-btn bbi-btn-sm" type="button" @click="cancelNewGroup">取消</button>
          </div>

          <template v-if="kind === 'precise'">
            <div class="bbi-segmented reflib-type-seg">
              <button
                v-for="opt in refTypeOptions"
                :key="opt.value"
                type="button"
                class="bbi-seg reflib-type-seg-btn"
                :class="{ 'is-on': asset.refType === opt.value }"
                @click="asset.refType = opt.value; syncMountedBinding(asset)"
              >
                {{ opt.shortLabel }}
              </button>
            </div>

            <div class="reflib-slider-row">
              <span class="reflib-slider-label">强度</span>
              <input
                type="range"
                class="bbi-range reflib-range"
                min="0"
                :max="isV5 ? 5 : 1"
                step="0.05"
                :value="isV5 ? asset.strength : Math.min(1, asset.strength)"
                @input="asset.strength = isV5 ? clampRefStrength(($event.target as HTMLInputElement).value, 0.6) : clampRefUnit(($event.target as HTMLInputElement).value, 0.6); syncMountedBinding(asset)"
              />
              <span class="reflib-slider-val">{{ (isV5 ? asset.strength : Math.min(1, asset.strength)).toFixed(2) }}</span>
            </div>

            <div v-if="!isV5" class="reflib-slider-row">
              <span class="reflib-slider-label">忠实度</span>
              <input
                type="range"
                class="bbi-range reflib-range"
                min="0"
                max="1"
                step="0.05"
                :value="asset.fidelity"
                @input="asset.fidelity = clampRefUnit(($event.target as HTMLInputElement).value, 1); syncMountedBinding(asset)"
              />
              <span class="reflib-slider-val">{{ asset.fidelity.toFixed(2) }}</span>
            </div>

            <label
              v-if="isV5 && (asset.refType === 'character' || asset.refType === 'character&style')"
              class="reflib-toggle-row"
            >
              <span>偏好同服装（Prefer same outfit）</span>
              <input
                v-model="asset.preferSameOutfit"
                type="checkbox"
                class="bbi-checkbox"
                @change="syncMountedBinding(asset)"
              />
            </label>
          </template>
        </div>
      </div>
    </div>

    <CharCoverGalleryPicker
      v-model:open="galleryOpen"
      title="从图库挑选图片"
      @select="onPickFromGallery"
    />

    <ModalMask :open="charPickerOpen" @close="charPickerOpen = false">
      <div class="bbi-modal reflib-char-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">从角色公式照引入</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="charPickerOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <div class="reflib-char-list">
          <button
            v-for="item in charCoverCandidates"
            :key="item.key"
            type="button"
            class="reflib-char-item"
            @click="importCharCover(item)"
          >
            <img :src="item.path" :alt="item.name" class="reflib-char-img" />
            <span class="reflib-char-name">{{ item.name }}</span>
          </button>
        </div>
      </div>
    </ModalMask>

    <ConfirmDialog
      v-model:open="deleteOpen"
      title="删除参考图"
      :message="pendingDelete ? `确定删除「${pendingDelete.name}」吗？同时会解除它在方案里的挂载。` : ''"
      danger
      confirm-text="删除"
      @confirm="confirmDeleteAsset"
    />
  </div>
</template>

<style scoped>
.reflib {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.reflib-hint {
  margin: 0;
}

.reflib-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.reflib-groups {
  display: flex;
  align-items: center;
  gap: 5px;
  overflow-x: auto;
  touch-action: pan-x;
  padding-bottom: 2px;
}

.reflib-group-chip {
  flex: 0 0 auto;
  padding: 3px 10px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.reflib-group-chip.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 600;
}

.reflib-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.reflib-search {
  flex: 1;
  min-width: 0;
}

.reflib-count {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}

.reflib-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.reflib-card {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  overflow: hidden;
  transition: border-color var(--bbi-dur) var(--bbi-ease);
}

.reflib-card.is-active {
  border-color: var(--bbi-accent);
}

.reflib-card-main {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
}

.reflib-thumb {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.reflib-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.reflib-thumb-empty {
  color: var(--bbi-ink-muted);
}

.reflib-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.reflib-row1 {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex-wrap: wrap;
}

.reflib-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.reflib-pill {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  flex: 0 0 auto;
}

.reflib-pill.is-group {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.reflib-row2 {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  flex-wrap: wrap;
}

.reflib-btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

.reflib-check-wrap {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  padding: 2px;
}

.reflib-danger-btn:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
}

.reflib-detail {
  padding: 9px 10px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.reflib-detail-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.reflib-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.reflib-field-label {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.reflib-sm-input {
  font-size: 12px;
  padding: 5px 8px;
}

.reflib-group-select {
  width: 100%;
}

.reflib-new-group-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.reflib-new-group-input {
  flex: 1 1 auto;
  min-width: 0;
}

.reflib-type-seg {
  padding: 3px;
  align-self: flex-start;
  flex-wrap: wrap;
}

.reflib-type-seg-btn {
  padding: 4px 10px;
  font-size: 11.5px;
}

.reflib-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.reflib-slider-label {
  width: 44px;
  color: var(--bbi-ink-soft);
  flex: 0 0 auto;
}

.reflib-range {
  margin: 0;
  background: var(--bbi-line-strong);
}

.reflib-slider-val {
  width: 36px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--bbi-ink-soft);
}

.reflib-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--bbi-ink-soft);
  cursor: pointer;
}

.reflib-char-modal {
  max-width: 420px;
  width: min(420px, 92vw);
}

.reflib-char-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
  max-height: 55vh;
  overflow-y: auto;
  padding: 4px 0;
}

.reflib-char-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 6px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  cursor: pointer;
}

.reflib-char-item:hover {
  border-color: var(--bbi-accent);
}

.reflib-char-img {
  width: 76px;
  height: 92px;
  object-fit: cover;
  border-radius: 5px;
}

.reflib-char-name {
  font-size: 12px;
  color: var(--bbi-ink);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
