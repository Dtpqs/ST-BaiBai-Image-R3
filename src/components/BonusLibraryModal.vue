<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  BONUS_BUILTIN_CATEGORIES,
  BONUS_CATEGORY_LABELS,
  MAX_BONUS_CATEGORIES,
  batchDeleteCustomBonusPresets,
  batchSetBonusPresetsEnabled,
  canAddCustomBonusCategory,
  createCustomBonusCategory,
  deleteCustomBonusCategory,
  isBuiltinBonusEdited,
  listAllBonusCategories,
  listAllBonusPresets,
  mergeCustomBonusCategory,
  moveBonusPresetsToCategory,
  resetBonusLibraryToDefaults,
  setAllPresetsEnabledInCategory,
  setBonusPresetEnabled,
  toggleBonusCategoryEnabled,
  updateCustomBonusCategory,
  type BonusBuiltinCategory,
  type BonusCategory,
  type BonusCategoryMeta,
  type BonusPreset,
  type BonusSettings,
} from '@/autoTag/bonusPresets';
import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';

const props = defineProps<{
  open: boolean;
  bonusSettings: BonusSettings;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'edit-preset', preset: BonusPreset): void;
  (e: 'add-preset', defaultCategory?: BonusCategory): void;
  (e: 'trigger-import'): void;
  (e: 'trigger-export', preselectedIds?: Set<string>): void;
}>();

type StatusFilter = 'all' | 'enabled' | 'disabled' | 'custom';

const searchQuery = ref('');
const statusFilter = ref<StatusFilter>('all');
const expandedCats = ref<Set<string>>(new Set());
/** 词库大窗唯一滚动容器引用（用于吸顶收起防跳页） */
const bodyRef = ref<HTMLElement | null>(null);
/** 当前展开快捷操作条（全开/全关/编辑/合并/删除）的分类 ID，避免挤压横栏名称 */
const openMenuCatId = ref<string | null>(null);

// 批量管理状态
const batchMode = ref(false);
const batchSelectedIds = ref<Set<string>>(new Set());
const batchMoveTarget = ref<BonusCategory>('daily');

// 分类内联操作抽屉状态（一次只展开一个，避免套娃弹窗）
type CatPanelMode = null | 'create' | 'edit' | 'merge' | 'delete';
const catPanelMode = ref<CatPanelMode>(null);
const catFormId = ref<string>('');
const catFormName = ref('');
const catFormBase = ref<BonusBuiltinCategory>('daily');
const catFormNsfw = ref(false);
const mergeTargetId = ref<BonusCategory>('daily');

const categories = computed<BonusCategoryMeta[]>(() => listAllBonusCategories(props.bonusSettings));
const allPresets = computed<BonusPreset[]>(() => listAllBonusPresets(props.bonusSettings));
const canAddCategory = computed(() => canAddCustomBonusCategory(props.bonusSettings));

const BASE_CAT_OPTIONS = BONUS_BUILTIN_CATEGORIES.map(id => ({
  value: id,
  label: BONUS_CATEGORY_LABELS[id],
}));

const allCatSelectOptions = computed(() =>
  categories.value.map(c => ({
    value: c.id,
    label: !c.builtin && c.isNsfw ? `${c.name}（私密）` : c.name,
  })),
);

const mergeTargetOptions = computed(() =>
  categories.value
    .filter(c => c.id !== catFormId.value)
    .map(c => ({
      value: c.id,
      label: !c.builtin && c.isNsfw ? `${c.name}（私密）` : c.name,
    })),
);

const hasActiveFilter = computed(
  () => searchQuery.value.trim().length > 0 || statusFilter.value !== 'all',
);

const filteredPresets = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return allPresets.value.filter(p => {
    if (statusFilter.value === 'enabled' && !p.enabled) return false;
    if (statusFilter.value === 'disabled' && p.enabled) return false;
    if (statusFilter.value === 'custom' && p.builtin) return false;
    if (q) {
      const hay = `${p.name} ${p.prompt}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

interface CategoryGroup {
  cat: BonusCategoryMeta;
  allItems: BonusPreset[];
  visibleItems: BonusPreset[];
  enabledCount: number;
  activeInPoolCount: number;
}

const categoryGroups = computed<CategoryGroup[]>(() => {
  const allByCat = new Map<string, BonusPreset[]>();
  const visByCat = new Map<string, BonusPreset[]>();
  for (const p of allPresets.value) {
    const list = allByCat.get(p.category) ?? [];
    list.push(p);
    allByCat.set(p.category, list);
  }
  for (const p of filteredPresets.value) {
    const list = visByCat.get(p.category) ?? [];
    list.push(p);
    visByCat.set(p.category, list);
  }
  return categories.value
    .map(cat => {
      const allItems = allByCat.get(cat.id) ?? [];
      const visibleItems = visByCat.get(cat.id) ?? [];
      const enabledCount = allItems.filter(p => p.enabled).length;
      return {
        cat,
        allItems,
        visibleItems,
        enabledCount,
        activeInPoolCount: cat.enabled ? enabledCount : 0,
      };
    })
    .filter(g => !hasActiveFilter.value || g.visibleItems.length > 0);
});

const totalActiveCount = computed(() =>
  categoryGroups.value.reduce((acc, g) => acc + g.activeInPoolCount, 0),
);

const allVisibleIds = computed(() =>
  categoryGroups.value.flatMap(g => g.visibleItems.map(p => p.id)),
);

const allExpanded = computed(() => {
  if (!categoryGroups.value.length) return false;
  return categoryGroups.value.every(g => isCatExpanded(g.cat.id));
});

const batchCustomSelectedCount = computed(() => {
  const customIds = new Set(props.bonusSettings.customPresets.map(p => p.id));
  let n = 0;
  for (const id of batchSelectedIds.value) {
    if (customIds.has(id)) n++;
  }
  return n;
});

watch(
  () => props.open,
  isOpen => {
    if (!isOpen) return;
    searchQuery.value = '';
    statusFilter.value = 'all';
    expandedCats.value = new Set();
    openMenuCatId.value = null;
    batchMode.value = false;
    batchSelectedIds.value = new Set();
    catPanelMode.value = null;
  },
);

function toggleCatMenu(catId: string): void {
  openMenuCatId.value = openMenuCatId.value === catId ? null : catId;
}

async function handleResetLibrary(): Promise<void> {
  const ok = await confirmDialog({
    title: '还原初始盲盒词库',
    text: '此操作将清空所有自定义特典、自定义分类及对内置词条的修改，还原为出厂初始 32 套内置词库（不影响触发模式、概率、外观皮肤、音效等个人设置）。确定要还原吗？',
    confirmText: '确认还原',
    tone: 'danger',
  });
  if (!ok) return;
  resetBonusLibraryToDefaults(props.bonusSettings);
  expandedCats.value = new Set();
  openMenuCatId.value = null;
  batchSelectedIds.value = new Set();
  catPanelMode.value = null;
  toastr.success('已清空自定义内容并还原初始 32 套内置词库', '画集特典');
}

function isCatExpanded(catId: string): boolean {
  if (hasActiveFilter.value) return true;
  return expandedCats.value.has(catId);
}

function findCatSection(bodyEl: HTMLElement, catId: string): HTMLElement | null {
  for (const el of bodyEl.querySelectorAll<HTMLElement>('section.blm-cat')) {
    if (el.dataset.catId === catId) return el;
  }
  return null;
}

function toggleCatExpand(catId: string): void {
  if (hasActiveFilter.value) return;
  const next = new Set(expandedCats.value);
  const collapsing = next.has(catId);

  // 若当前在长分类（如上百条）中途点击吸顶标题收起，记录是否已滚动越过该分类顶边，
  // 收起后把滚动位置拉回该分类顶部，避免视图突然跳飞到下方其它分类深处。
  let shouldScrollBack = false;
  const bodyEl = bodyRef.value;
  if (collapsing && bodyEl) {
    const secEl = findCatSection(bodyEl, catId);
    if (secEl) {
      const bodyTop = bodyEl.getBoundingClientRect().top;
      const secTop = secEl.getBoundingClientRect().top;
      shouldScrollBack = secTop < bodyTop - 1;
    }
  }

  if (collapsing) next.delete(catId);
  else next.add(catId);
  expandedCats.value = next;

  if (shouldScrollBack && bodyEl) {
    nextTick(() => {
      const secEl = findCatSection(bodyEl, catId);
      if (!secEl) return;
      const delta = secEl.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top;
      bodyEl.scrollTop = Math.max(0, bodyEl.scrollTop + delta - 4);
    });
  }
}

function toggleExpandAll(): void {
  if (hasActiveFilter.value) return;
  if (allExpanded.value) {
    expandedCats.value = new Set();
  } else {
    expandedCats.value = new Set(categories.value.map(c => c.id));
  }
}

function isCatIndeterminate(group: CategoryGroup): boolean {
  if (batchMode.value) {
    const vis = group.visibleItems;
    if (!vis.length) return false;
    const hit = vis.filter(p => batchSelectedIds.value.has(p.id)).length;
    return hit > 0 && hit < vis.length;
  }
  return group.cat.enabled && group.enabledCount > 0 && group.enabledCount < group.allItems.length;
}

function isCatChecked(group: CategoryGroup): boolean {
  if (batchMode.value) {
    const vis = group.visibleItems;
    return vis.length > 0 && vis.every(p => batchSelectedIds.value.has(p.id));
  }
  return group.cat.enabled && (group.allItems.length === 0 || group.enabledCount > 0);
}

function onCatCheckboxChange(group: CategoryGroup): void {
  if (batchMode.value) {
    const next = new Set(batchSelectedIds.value);
    const allHit = group.visibleItems.length > 0 && group.visibleItems.every(p => next.has(p.id));
    for (const p of group.visibleItems) {
      if (allHit) next.delete(p.id);
      else next.add(p.id);
    }
    batchSelectedIds.value = next;
    return;
  }
  toggleBonusCategoryEnabled(props.bonusSettings, group.cat.id);
}

function togglePresetEnabled(preset: BonusPreset): void {
  setBonusPresetEnabled(props.bonusSettings, preset, !preset.enabled);
}

function toggleBatchItem(id: string): void {
  const next = new Set(batchSelectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  batchSelectedIds.value = next;
}

function toggleBatchMode(): void {
  batchMode.value = !batchMode.value;
  batchSelectedIds.value = new Set();
  if (batchMode.value) {
    batchMoveTarget.value = categories.value[0]?.id ?? 'daily';
  }
}

function selectAllBatchVisible(): void {
  const next = new Set(batchSelectedIds.value);
  for (const id of allVisibleIds.value) next.add(id);
  batchSelectedIds.value = next;
}

function clearBatchSelection(): void {
  batchSelectedIds.value = new Set();
}

function runBatchMove(): void {
  if (!batchSelectedIds.value.size) return;
  try {
    const n = moveBonusPresetsToCategory(props.bonusSettings, batchSelectedIds.value, batchMoveTarget.value);
    const targetName = categories.value.find(c => c.id === batchMoveTarget.value)?.name ?? '目标分类';
    toastr.success(`已将 ${n} 套特典移入「${targetName}」`, '画集特典');
    batchSelectedIds.value = new Set();
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : '移动失败', '画集特典');
  }
}

function runBatchEnable(enabled: boolean): void {
  if (!batchSelectedIds.value.size) return;
  const n = batchSetBonusPresetsEnabled(props.bonusSettings, batchSelectedIds.value, enabled);
  toastr.success(`已${enabled ? '启用' : '停用'} ${n} 套特典`, '画集特典');
}

async function runBatchDelete(): Promise<void> {
  if (!batchCustomSelectedCount.value) {
    toastr.info('所选条目里没有可删除的自定义特典（内置特典不可删除）', '画集特典');
    return;
  }
  const ok = await confirmDialog({
    title: '批量删除特典',
    text: `确定删除选中的 ${batchCustomSelectedCount.value} 套自定义特典吗？（内置特典会自动保留）`,
    confirmText: '删除',
    tone: 'danger',
  });
  if (!ok) return;
  const n = batchDeleteCustomBonusPresets(props.bonusSettings, batchSelectedIds.value);
  batchSelectedIds.value = new Set();
  toastr.success(`已删除 ${n} 套自定义特典`, '画集特典');
}

function runBatchExport(): void {
  if (!batchSelectedIds.value.size) return;
  emit('trigger-export', new Set(batchSelectedIds.value));
}

function setCategoryAllPresets(catId: BonusCategory, enabled: boolean): void {
  setAllPresetsEnabledInCategory(props.bonusSettings, catId, enabled);
  openMenuCatId.value = null;
}

/* —— 分类增删改合并内联面板 —— */
function openCreateCat(): void {
  if (!canAddCategory.value) {
    toastr.warning(`分类已达上限（${MAX_BONUS_CATEGORIES}/${MAX_BONUS_CATEGORIES}），可先合并或删除旧分类`, '画集特典');
    return;
  }
  openMenuCatId.value = null;
  catPanelMode.value = 'create';
  catFormId.value = '';
  catFormName.value = '';
  catFormBase.value = 'daily';
  catFormNsfw.value = false;
}

function openEditCat(cat: BonusCategoryMeta): void {
  if (cat.builtin) return;
  openMenuCatId.value = null;
  catPanelMode.value = 'edit';
  catFormId.value = cat.id;
  catFormName.value = cat.name;
  catFormBase.value = cat.baseCategory;
  catFormNsfw.value = cat.isNsfw;
}

function openMergeCat(cat: BonusCategoryMeta): void {
  if (cat.builtin) return;
  openMenuCatId.value = null;
  catPanelMode.value = 'merge';
  catFormId.value = cat.id;
  catFormName.value = cat.name;
  mergeTargetId.value = cat.baseCategory;
}

function openDeleteCat(cat: BonusCategoryMeta): void {
  if (cat.builtin) return;
  openMenuCatId.value = null;
  catPanelMode.value = 'delete';
  catFormId.value = cat.id;
  catFormName.value = cat.name;
  catFormBase.value = cat.baseCategory;
}

function closeCatPanel(): void {
  catPanelMode.value = null;
}

function submitCatForm(): void {
  try {
    if (catPanelMode.value === 'create') {
      const created = createCustomBonusCategory(props.bonusSettings, {
        name: catFormName.value,
        baseCategory: catFormBase.value,
        isNsfw: catFormNsfw.value,
      });
      toastr.success(`已新建分类「${created.name}」`, '画集特典');
    } else if (catPanelMode.value === 'edit' && catFormId.value) {
      updateCustomBonusCategory(props.bonusSettings, catFormId.value, {
        name: catFormName.value,
        baseCategory: catFormBase.value,
        isNsfw: catFormNsfw.value,
      });
      toastr.success(`已更新分类「${catFormName.value.trim()}」`, '画集特典');
    }
    catPanelMode.value = null;
  } catch (err) {
    toastr.warning(err instanceof Error ? err.message : '保存分类失败', '画集特典');
  }
}

function submitMergeCat(): void {
  if (!catFormId.value) return;
  try {
    const targetName = categories.value.find(c => c.id === mergeTargetId.value)?.name ?? '目标分类';
    const moved = mergeCustomBonusCategory(props.bonusSettings, catFormId.value, mergeTargetId.value);
    toastr.success(`已将「${catFormName.value}」合并入「${targetName}」（迁移 ${moved} 套词条）`, '画集特典');
    catPanelMode.value = null;
  } catch (err) {
    toastr.warning(err instanceof Error ? err.message : '合并分类失败', '画集特典');
  }
}

function submitDeleteCat(mode: 'move_to_base' | 'delete_custom_presets'): void {
  if (!catFormId.value) return;
  try {
    const res = deleteCustomBonusCategory(props.bonusSettings, catFormId.value, mode);
    if (mode === 'delete_custom_presets') {
      toastr.success(`已删除分类「${catFormName.value}」及 ${res.deleted} 套自定义词条`, '画集特典');
    } else {
      const baseName = BONUS_CATEGORY_LABELS[catFormBase.value];
      toastr.success(`已删除分类「${catFormName.value}」，${res.moved} 套词条已安全迁回「${baseName}」`, '画集特典');
    }
    catPanelMode.value = null;
  } catch (err) {
    toastr.warning(err instanceof Error ? err.message : '删除分类失败', '画集特典');
  }
}

const deletingCatCustomCount = computed(() =>
  props.bonusSettings.customPresets.filter(p => p.category === catFormId.value).length,
);

const mergingCatTotalCount = computed(() =>
  allPresets.value.filter(p => p.category === catFormId.value).length,
);
</script>

<template>
  <ModalMask :open="open" @close="emit('close')">
    <div v-if="open" class="bbi-modal blm-modal" role="dialog" aria-modal="true" aria-label="盲盒词库管理" @click.stop>
      <header class="bbi-modal-head">
        <div class="blm-title-wrap">
          <Icon name="gift" :size="15" />
          <span class="bbi-modal-title">盲盒词库管理</span>
          <span class="blm-stat-pill">生效 {{ totalActiveCount }}/{{ allPresets.length }}</span>
          <span class="blm-stat-pill">分类 {{ categories.length }}/{{ MAX_BONUS_CATEGORIES }}</span>
        </div>
        <button class="bbi-icon-mini" type="button" title="关闭" @click="emit('close')">
          <Icon name="close" />
        </button>
      </header>

      <!-- 搜索与筛选行 -->
      <div class="blm-toolbar">
        <div class="blm-search-wrap">
          <Icon name="search" :size="13" class="blm-search-icon" />
          <input
            v-model="searchQuery"
            class="bbi-input blm-search-input"
            type="search"
            placeholder="搜索特典名称或提示词关键词…"
          />
        </div>
        <div class="blm-filter-seg" role="tablist" aria-label="状态筛选">
          <button type="button" :class="{ 'is-on': statusFilter === 'all' }" @click="statusFilter = 'all'">全部</button>
          <button type="button" :class="{ 'is-on': statusFilter === 'enabled' }" @click="statusFilter = 'enabled'">已启用</button>
          <button type="button" :class="{ 'is-on': statusFilter === 'disabled' }" @click="statusFilter = 'disabled'">已停用</button>
          <button type="button" :class="{ 'is-on': statusFilter === 'custom' }" @click="statusFilter = 'custom'">自定义</button>
        </div>
      </div>

      <!-- 主操作行（按宽度精简短词） -->
      <div class="blm-actions">
        <button
          class="bbi-btn bbi-btn-sm"
          type="button"
          :disabled="!canAddCategory"
          :title="canAddCategory ? '新建自定义分类' : `已达 ${MAX_BONUS_CATEGORIES} 个分类上限`"
          @click="openCreateCat"
        >
          <Icon name="plus" :size="12" /> 新建分类
        </button>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="emit('add-preset')">
          <Icon name="plus" :size="12" /> 新增特典
        </button>
        <button
          class="bbi-btn bbi-btn-sm"
          :class="{ 'bbi-btn-primary': batchMode }"
          type="button"
          @click="toggleBatchMode"
        >
          <Icon name="checklist" :size="12" /> {{ batchMode ? '退出批量' : '批量管理' }}
        </button>
        <button
          v-if="!hasActiveFilter"
          class="bbi-btn bbi-btn-sm"
          type="button"
          @click="toggleExpandAll"
        >
          {{ allExpanded ? '全部收起' : '全部展开' }}
        </button>
        <span class="blm-actions-spacer"></span>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="emit('trigger-import')">
          <Icon name="upload" :size="12" /> 导入
        </button>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="emit('trigger-export')">
          <Icon name="download" :size="12" /> 导出
        </button>
      </div>

      <!-- 内联分类管理抽屉（新建 / 编辑 / 合并 / 删除） -->
      <div v-if="catPanelMode === 'create' || catPanelMode === 'edit'" class="blm-cat-drawer">
        <div class="blm-cat-drawer__head">
          <span>{{ catPanelMode === 'create' ? `新建自定义分类（${categories.length}/${MAX_BONUS_CATEGORIES}）` : '编辑自定义分类' }}</span>
          <button class="bbi-icon-mini" type="button" @click="closeCatPanel"><Icon name="close" :size="12" /></button>
        </div>
        <div class="blm-cat-drawer__grid">
          <input
            v-model="catFormName"
            class="bbi-input"
            type="text"
            maxlength="24"
            placeholder="分类名（如：古风汉服 / 节日限定）"
            @keydown.enter.prevent="submitCatForm"
          />
          <BbiSelect v-model="catFormBase" :options="BASE_CAT_OPTIONS" aria-label="归属基础大类" />
        </div>
        <div class="blm-cat-drawer__foot">
          <label class="blm-inline-check">
            <input v-model="catFormNsfw" type="checkbox" class="bbi-checkbox" />
            <span>受私密(NSFW)总开关保护</span>
          </label>
          <div class="blm-drawer-btns">
            <button class="bbi-btn bbi-btn-sm" type="button" @click="closeCatPanel">取消</button>
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="submitCatForm">保存</button>
          </div>
        </div>
      </div>

      <div v-else-if="catPanelMode === 'merge'" class="blm-cat-drawer">
        <div class="blm-cat-drawer__head">
          <span>合并分类「{{ catFormName }}」（共 {{ mergingCatTotalCount }} 套）</span>
          <button class="bbi-icon-mini" type="button" @click="closeCatPanel"><Icon name="close" :size="12" /></button>
        </div>
        <div class="blm-cat-drawer__foot">
          <span class="blm-drawer-tip">并入目标：</span>
          <div class="blm-drawer-select">
            <BbiSelect v-model="mergeTargetId" :options="mergeTargetOptions" aria-label="合并目标分类" />
          </div>
          <div class="blm-drawer-btns">
            <button class="bbi-btn bbi-btn-sm" type="button" @click="closeCatPanel">取消</button>
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="submitMergeCat">确认合并</button>
          </div>
        </div>
      </div>

      <div v-else-if="catPanelMode === 'delete'" class="blm-cat-drawer is-danger">
        <div class="blm-cat-drawer__head">
          <span>删除分类「{{ catFormName }}」（含 {{ deletingCatCustomCount }} 套自定义词条）</span>
          <button class="bbi-icon-mini" type="button" @click="closeCatPanel"><Icon name="close" :size="12" /></button>
        </div>
        <div class="blm-cat-drawer__foot">
          <div class="blm-drawer-btns">
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="submitDeleteCat('move_to_base')">
              仅删分类（词条迁回{{ BONUS_CATEGORY_LABELS[catFormBase] }}）
            </button>
            <button
              v-if="deletingCatCustomCount > 0"
              class="bbi-btn bbi-btn-sm bbi-btn-danger"
              type="button"
              @click="submitDeleteCat('delete_custom_presets')"
            >
              连同自定义词删除
            </button>
            <button class="bbi-btn bbi-btn-sm" type="button" @click="closeCatPanel">取消</button>
          </div>
        </div>
      </div>

      <!-- 批量管理条 -->
      <div v-if="batchMode" class="blm-batch-bar">
        <div class="blm-batch-left">
          <span class="blm-batch-count">已选 {{ batchSelectedIds.size }} 套</span>
          <button type="button" class="blm-text-btn" @click="selectAllBatchVisible">全选当前</button>
          <button v-if="batchSelectedIds.size" type="button" class="blm-text-btn" @click="clearBatchSelection">清空</button>
        </div>
        <div class="blm-batch-ops">
          <div class="blm-batch-select">
            <BbiSelect v-model="batchMoveTarget" :options="allCatSelectOptions" aria-label="目标分类" />
          </div>
          <button class="bbi-btn bbi-btn-sm" type="button" :disabled="!batchSelectedIds.size" @click="runBatchMove">移动</button>
          <button class="bbi-btn bbi-btn-sm" type="button" :disabled="!batchSelectedIds.size" @click="runBatchEnable(true)">启用</button>
          <button class="bbi-btn bbi-btn-sm" type="button" :disabled="!batchSelectedIds.size" @click="runBatchEnable(false)">停用</button>
          <button class="bbi-btn bbi-btn-sm" type="button" :disabled="!batchSelectedIds.size" @click="runBatchExport">导出</button>
          <button
            class="bbi-btn bbi-btn-sm bbi-btn-danger"
            type="button"
            :disabled="!batchCustomSelectedCount"
            @click="runBatchDelete"
          >
            删除
          </button>
        </div>
      </div>

      <!-- 核心多层可折叠词库列表（单层滚动 + 分类标题吸顶） -->
      <div ref="bodyRef" class="blm-body">
        <div v-if="!categoryGroups.length" class="blm-empty">
          没有匹配当前搜索或筛选条件的特典词条
        </div>

        <section
          v-for="group in categoryGroups"
          :key="group.cat.id"
          :data-cat-id="group.cat.id"
          class="blm-cat"
          :class="{
            'is-paused': !group.cat.enabled && !batchMode,
            'is-open': isCatExpanded(group.cat.id),
          }"
        >
          <div class="blm-cat-head">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="isCatChecked(group)"
              :indeterminate="isCatIndeterminate(group)"
              :title="batchMode ? '批量选中本分类下全部词条' : '开关整个分类参与盲盒随机池（保留单条记忆）'"
              @click.stop
              @change="onCatCheckboxChange(group)"
            />

            <button
              type="button"
              class="blm-cat-toggle"
              :aria-expanded="isCatExpanded(group.cat.id)"
              @click="toggleCatExpand(group.cat.id)"
            >
              <Icon
                name="chevron"
                :size="13"
                class="blm-cat-arrow"
                :class="{ 'is-open': isCatExpanded(group.cat.id) }"
              />
              <span class="blm-cat-name">{{ group.cat.name }}</span>
              <Icon v-if="group.cat.builtin" name="lock" :size="11" class="blm-cat-lock" title="内置基础大类" />
              <span v-if="group.cat.isNsfw" class="blm-tag is-nsfw">NSFW</span>
              <span v-if="!group.cat.enabled && !batchMode" class="blm-tag is-paused">已暂停</span>
              <span class="blm-cat-count">
                {{ hasActiveFilter ? `命中 ${group.visibleItems.length} / ` : '' }}{{ group.enabledCount }}/{{ group.allItems.length }}
              </span>
            </button>

            <div class="blm-cat-ops">
              <button
                type="button"
                class="blm-mini-btn"
                title="在此分类下新增特典"
                @click.stop="emit('add-preset', group.cat.id)"
              >
                <Icon name="plus" :size="12" />
              </button>
              <button
                v-if="!batchMode"
                type="button"
                class="blm-mini-btn"
                :class="{ 'is-active': openMenuCatId === group.cat.id }"
                title="展开本类更多操作（全开/全关/编辑/合并/删除）"
                @click.stop="toggleCatMenu(group.cat.id)"
              >
                <Icon name="more" :size="13" />
              </button>
            </div>
          </div>

          <!-- 独立操作副栏：避免与分类名、NSFW 标签挤在同一行 -->
          <div v-if="!batchMode && openMenuCatId === group.cat.id" class="blm-cat-toolbar">
            <button
              v-if="group.allItems.length > 0"
              type="button"
              class="blm-tool-pill"
              @click.stop="setCategoryAllPresets(group.cat.id, true)"
            >
              本类全开
            </button>
            <button
              v-if="group.allItems.length > 0"
              type="button"
              class="blm-tool-pill"
              @click.stop="setCategoryAllPresets(group.cat.id, false)"
            >
              本类全关
            </button>
            <template v-if="!group.cat.builtin">
              <button type="button" class="blm-tool-pill" @click.stop="openEditCat(group.cat)">
                <Icon name="edit" :size="11" /> 编辑 / NSFW
              </button>
              <button type="button" class="blm-tool-pill" @click.stop="openMergeCat(group.cat)">
                合并到…
              </button>
              <button type="button" class="blm-tool-pill is-danger" @click.stop="openDeleteCat(group.cat)">
                <Icon name="trash" :size="11" /> 删除分类
              </button>
            </template>
          </div>

          <ul
            v-if="isCatExpanded(group.cat.id)"
            class="blm-items"
          >
            <li v-if="!group.visibleItems.length" class="blm-item-empty">
              此分类暂无特典词条，点右上角「+」即可添加
            </li>
            <li
              v-for="preset in group.visibleItems"
              :key="preset.id"
              class="blm-item"
              :class="{
                'is-off': !batchMode && (!preset.enabled || !group.cat.enabled),
                'is-batch-on': batchMode && batchSelectedIds.has(preset.id),
              }"
            >
              <input
                type="checkbox"
                class="bbi-checkbox"
                :checked="batchMode ? batchSelectedIds.has(preset.id) : preset.enabled"
                :title="batchMode ? '选中此词条' : '是否参与随机池'"
                @change="batchMode ? toggleBatchItem(preset.id) : togglePresetEnabled(preset)"
              />
              <button
                type="button"
                class="blm-item-main"
                @click="batchMode ? toggleBatchItem(preset.id) : emit('edit-preset', preset)"
              >
                <div class="blm-item-top">
                  <span class="blm-item-name">{{ preset.name }}</span>
                  <span class="blm-item-badges">
                    <span class="blm-badge">{{ preset.restyleOutfit ? '换装' : '保服' }}</span>
                    <span
                      class="blm-badge"
                      :class="{ 'is-custom': !preset.builtin || isBuiltinBonusEdited(bonusSettings, preset.id) }"
                    >
                      {{
                        !preset.builtin
                          ? '自定义'
                          : isBuiltinBonusEdited(bonusSettings, preset.id)
                            ? '已改'
                            : '内置'
                      }}
                    </span>
                  </span>
                </div>
                <p class="blm-item-preview">{{ preset.prompt }}</p>
              </button>
              <button
                v-if="!batchMode"
                type="button"
                class="blm-mini-btn"
                title="编辑特典"
                @click="emit('edit-preset', preset)"
              >
                <Icon name="edit" :size="12" />
              </button>
            </li>
          </ul>
        </section>
      </div>

      <footer class="bbi-modal-foot">
        <button class="bbi-btn bbi-btn-sm blm-reset-btn" type="button" @click="handleResetLibrary">
          <Icon name="refresh" :size="12" /> 还原初始
        </button>
        <span class="blm-foot-tip">内置 4 类置顶 · 上限 {{ MAX_BONUS_CATEGORIES }} 类</span>
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn bbi-btn-primary" type="button" @click="emit('close')">完成</button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.blm-modal {
  width: min(740px, calc(100vw - 24px));
  height: min(86vh, 720px);
  height: min(86dvh, 720px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.blm-modal > .bbi-modal-head,
.blm-modal > .bbi-modal-foot,
.blm-toolbar,
.blm-actions,
.blm-cat-drawer,
.blm-batch-bar {
  flex-shrink: 0;
}

.blm-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex-wrap: wrap;
}

.blm-stat-pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-muted);
  background: var(--bbi-surface-sunk, rgba(255, 255, 255, 0.03));
}

.blm-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.blm-search-wrap {
  position: relative;
  flex: 1 1 200px;
  min-width: 0;
}

.blm-search-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--bbi-ink-muted);
  pointer-events: none;
}

.blm-search-input {
  width: 100%;
  padding: 5px 9px 5px 28px;
  font-size: 12px;
}

.blm-filter-seg {
  display: inline-flex;
  border: 1px solid var(--bbi-line);
  border-radius: 7px;
  overflow: hidden;
  flex-shrink: 0;
}

.blm-filter-seg > button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-muted);
  font-size: 11.5px;
  padding: 4px 9px;
  cursor: pointer;
}

.blm-filter-seg > button.is-on {
  background: color-mix(in srgb, var(--bbi-accent) 18%, transparent);
  color: var(--bbi-ink);
  font-weight: 600;
}

.blm-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.blm-actions-spacer {
  flex: 1 1 auto;
}

.blm-cat-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--bbi-accent) 45%, var(--bbi-line));
  background: color-mix(in srgb, var(--bbi-accent) 6%, var(--bbi-surface-sunk, transparent));
}

.blm-cat-drawer.is-danger {
  border-color: color-mix(in srgb, #e05252 55%, var(--bbi-line));
  background: color-mix(in srgb, #e05252 7%, transparent);
}

.blm-cat-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
}

.blm-cat-drawer__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 8px;
}

.blm-cat-drawer__grid :deep(.bbi-select-box),
.blm-cat-drawer__grid :deep(.bbi-select-trigger) {
  width: 100%;
  min-width: 0;
}

.blm-cat-drawer__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.blm-inline-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  cursor: pointer;
}

.blm-drawer-tip {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

.blm-drawer-select {
  flex: 1 1 160px;
  min-width: 120px;
}

.blm-drawer-select :deep(.bbi-select-box),
.blm-drawer-select :deep(.bbi-select-trigger) {
  width: 100%;
}

.blm-drawer-btns {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.blm-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--bbi-accent) 45%, var(--bbi-line));
  background: color-mix(in srgb, var(--bbi-accent) 8%, transparent);
}

.blm-batch-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.blm-batch-count {
  font-size: 12px;
  font-weight: 600;
}

.blm-text-btn {
  border: 0;
  background: transparent;
  color: var(--bbi-accent);
  font-size: 11.5px;
  padding: 0;
  cursor: pointer;
}

.blm-batch-ops {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.blm-batch-select {
  width: 136px;
}

.blm-batch-select :deep(.bbi-select-box),
.blm-batch-select :deep(.bbi-select-trigger) {
  width: 100%;
}

.blm-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 0 2px 12px 0;
}

.blm-empty {
  padding: 36px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--bbi-ink-muted);
}

.blm-cat {
  flex: 0 0 auto;
  border: 1px solid var(--bbi-line);
  border-radius: 9px;
  background: var(--bbi-surface-sunk, rgba(255, 255, 255, 0.02));
  overflow: clip;
}

.blm-cat.is-paused > .blm-cat-head .blm-cat-toggle {
  opacity: 0.65;
}

.blm-cat-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border-radius: 8px 8px 0 0;
  background: var(--bbi-surface, var(--bbi-bg));
  backdrop-filter: blur(8px);
}

.blm-cat-head:last-child {
  border-radius: 8px;
}

.blm-cat.is-open > .blm-cat-head {
  border-bottom: 1px solid var(--bbi-line);
}

.blm-cat-toggle {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 0;
  text-align: left;
  cursor: pointer;
}

.blm-cat-arrow {
  flex-shrink: 0;
  color: var(--bbi-ink-muted);
  transform: rotate(-90deg);
  transition: transform 0.16s ease;
}

.blm-cat-arrow.is-open {
  transform: rotate(0deg);
}

.blm-cat-name {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.blm-cat-lock {
  flex-shrink: 0;
  color: var(--bbi-ink-muted);
  opacity: 0.7;
}

.blm-tag {
  flex-shrink: 0;
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line);
}

.blm-tag.is-nsfw {
  border-color: color-mix(in srgb, #e05252 55%, var(--bbi-line));
  color: #e06d6d;
}

.blm-tag.is-paused {
  color: var(--bbi-ink-muted);
}

.blm-cat-count {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}

.blm-cat-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.blm-mini-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--bbi-ink-muted);
  border-radius: 5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 5px;
  line-height: 1;
}

.blm-mini-btn:hover,
.blm-mini-btn.is-active {
  border-color: var(--bbi-line);
  color: var(--bbi-ink);
  background: color-mix(in srgb, var(--bbi-accent) 12%, transparent);
}

.blm-cat-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 10px 6px 30px;
  border-top: 1px dashed var(--bbi-line);
  background: color-mix(in srgb, var(--bbi-surface-2, var(--bbi-surface)) 92%, transparent);
}

.blm-tool-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft, var(--bbi-ink));
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 11.5px;
  line-height: 1.2;
  cursor: pointer;
}

.blm-tool-pill:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.blm-tool-pill.is-danger {
  border-color: color-mix(in srgb, #e05252 45%, var(--bbi-line));
  color: #e06565;
}

.blm-tool-pill.is-danger:hover {
  background: color-mix(in srgb, #e05252 12%, transparent);
}

.blm-cat.is-open > .blm-cat-toolbar {
  border-top: 0;
}

.blm-cat-toolbar + .blm-items {
  border-top: 1px solid var(--bbi-line);
}

.blm-items {
  list-style: none;
  margin: 0;
  padding: 5px 8px 6px 24px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.blm-item-empty {
  padding: 10px 4px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

.blm-item {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 6px;
  border-radius: 7px;
  transition: background 0.12s ease;
}

.blm-item:hover {
  background: color-mix(in srgb, var(--bbi-ink) 4%, transparent);
}

.blm-item.is-off {
  opacity: 0.58;
}

.blm-item.is-batch-on {
  background: color-mix(in srgb, var(--bbi-accent) 12%, transparent);
}

.blm-item-main {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  padding: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.blm-item-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.blm-item-name {
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.blm-item-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-left: auto;
}

.blm-badge {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-muted);
}

.blm-badge.is-custom {
  border-color: color-mix(in srgb, var(--bbi-accent) 45%, var(--bbi-line));
  color: var(--bbi-accent);
}

.blm-item-preview {
  margin: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.blm-foot-tip {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.blm-reset-btn {
  border-color: color-mix(in srgb, #d97706 62%, var(--bbi-line));
  background: color-mix(in srgb, #d97706 14%, transparent);
  color: #e59326;
  font-weight: 600;
}

.blm-reset-btn:hover {
  border-color: #d97706;
  background: color-mix(in srgb, #d97706 24%, transparent);
}

@media (max-width: 560px) {
  .blm-cat-drawer__grid {
    grid-template-columns: 1fr;
  }
  .blm-items {
    padding-left: 14px;
  }
  .blm-foot-tip {
    display: none;
  }
}
</style>
