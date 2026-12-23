<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import {
  NAI_PRECISE_REF_TYPES,
  type NaiPreciseRefType,
} from '@/backends/refLibraryStore';
import type { StudioImportInspection } from '@/pages/studio/studioHelpers';
import { computed, ref, watch } from 'vue';

/**
 * 全站统一「导入图片到绘台」弹窗：
 * - 上半区：按实际探测到的信息提供分项勾选（画师串 / 正面提示词 / 负面提示词 / 人物 / 参数 / 锁原种）；
 *   - 库内图片：自动区分画师串（进主体·折叠）与画面提示词（进分区·展开）；
 *   - 本地图片：无库侧写数据，所有正面词统一进单一主体区；
 * - 下半区：收缩紧凑排列的用途按钮（图生图底图 / 局部重绘 / 精准参考 / 仅导入提示词与参数），点用途直接导入。
 */

export interface StudioImportDecision {
  action: 'img2img' | 'infill' | 'ref' | 'recipe';
  importArtist: boolean;
  importPositive: boolean;
  importNegative: boolean;
  importCharacters: boolean;
  importParams: boolean;
  lockSeed: boolean;
  refType: NaiPreciseRefType;
  replaceExistingRefs: boolean;
}

const props = defineProps<{
  open: boolean;
  inspection: StudioImportInspection | null;
  supportsPrecise: boolean;
  supportsOutfit: boolean;
  hasExistingRefs: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'confirm', decision: StudioImportDecision): void;
}>();

const importArtist = ref(false);
const importPositive = ref(false);
const importNegative = ref(false);
const importCharacters = ref(false);
const importParams = ref(false);
const lockSeed = ref(false);

const refType = ref<NaiPreciseRefType>('character');
const replaceExistingRefs = ref(false);

const refTypeOptions = computed(() =>
  NAI_PRECISE_REF_TYPES.filter(t => !t.v5Only || props.supportsOutfit),
);

const hasArtist = computed(() => !!props.inspection?.isLibrarySource && !!props.inspection?.artistPrompt.trim());
const hasPositive = computed(
  () =>
    !!props.inspection &&
    (!!props.inspection.prompt.trim() ||
      !!props.inspection.nl.trim() ||
      (props.inspection.studioSections?.length ?? 0) > 0),
);
const hasNegative = computed(() => !!props.inspection?.negative.trim());
const hasCharacters = computed(() => (props.inspection?.characters.length ?? 0) > 0);
const hasParams = computed(() => {
  const ins = props.inspection;
  if (!ins) return false;
  if (ins.boundParams && Object.keys(ins.boundParams).length > 0) return true;
  return ins.hasRecipe && ins.width > 0 && ins.height > 0;
});
const hasSeed = computed(() => typeof props.inspection?.sourceSeed === 'number' && props.inspection.sourceSeed > 0);

const hasAnyCheckable = computed(
  () =>
    hasArtist.value ||
    hasPositive.value ||
    hasNegative.value ||
    hasCharacters.value ||
    hasParams.value ||
    hasSeed.value,
);

const allMainChecked = computed(() => {
  const checks: boolean[] = [];
  if (hasArtist.value) checks.push(importArtist.value);
  if (hasPositive.value) checks.push(importPositive.value);
  if (hasNegative.value) checks.push(importNegative.value);
  if (hasCharacters.value) checks.push(importCharacters.value);
  if (hasParams.value) checks.push(importParams.value);
  return checks.length > 0 && checks.every(Boolean);
});

function toggleAllChecks() {
  const target = !allMainChecked.value;
  if (hasArtist.value) importArtist.value = target;
  if (hasPositive.value) importPositive.value = target;
  if (hasNegative.value) importNegative.value = target;
  if (hasCharacters.value) importCharacters.value = target;
  if (hasParams.value) importParams.value = target;
  if (!target) lockSeed.value = false;
}

watch(
  () => [props.open, props.inspection] as const,
  ([open, ins]) => {
    if (!open || !ins) return;
    importArtist.value = ins.isLibrarySource && !!ins.artistPrompt.trim();
    importPositive.value = !!(ins.prompt.trim() || ins.nl.trim() || ins.studioSections?.length);
    importNegative.value = !!ins.negative.trim();
    importCharacters.value = ins.characters.length > 0;
    importParams.value = !!(
      (ins.boundParams && Object.keys(ins.boundParams).length > 0) ||
      (ins.hasRecipe && ins.width > 0 && ins.height > 0)
    );
    lockSeed.value = false;
    refType.value = 'character';
    replaceExistingRefs.value = ins.recipeOrigin === 'character' && props.hasExistingRefs;
  },
  { immediate: true },
);

const previewPrompt = computed(() => {
  const ins = props.inspection;
  if (!ins) return '';
  if (ins.prompt.trim()) return ins.prompt.trim();
  if (ins.artistPrompt.trim()) return ins.artistPrompt.trim();
  if (ins.characters.length) {
    return ins.characters.map(c => `${c.name}: ${c.tag}`).join(' | ');
  }
  return '';
});

const paramsDetailHint = computed(() => {
  const ins = props.inspection;
  if (!ins) return '';
  const tags: string[] = [];
  const bp = ins.boundParams;
  if (bp?.model) {
    if (bp.model.includes('5-full-medium')) tags.push('V5 Medium');
    else if (bp.model.includes('5-curated')) tags.push('V5 Curated');
    else if (bp.model.includes('5-full')) tags.push('V5 Full');
    else if (bp.model.includes('4-5-curated')) tags.push('4.5 Curated');
    else if (bp.model.includes('4-5-full')) tags.push('4.5 Full');
  }
  if (ins.width && ins.height) tags.push(`${ins.width}×${ins.height}`);
  if (bp?.steps) tags.push(`${bp.steps}步`);
  if (typeof bp?.scale === 'number') tags.push(`CFG ${bp.scale}`);
  return tags.join(' · ') || '尺寸与采样参数';
});

function close() {
  emit('update:open', false);
}

function choose(action: StudioImportDecision['action']) {
  let nextArtist = hasArtist.value && importArtist.value;
  let nextPos = hasPositive.value && importPositive.value;
  let nextNeg = hasNegative.value && importNegative.value;
  let nextChars = hasCharacters.value && importCharacters.value;
  let nextParams = hasParams.value && importParams.value;
  const nextSeed = hasSeed.value && lockSeed.value;

  // 若点的是「仅导入提示词与参数」但上方被全部取消勾选，自动保底导入全部可用项防空点
  if (
    action === 'recipe' &&
    !nextArtist &&
    !nextPos &&
    !nextNeg &&
    !nextChars &&
    !nextParams &&
    !nextSeed
  ) {
    nextArtist = hasArtist.value;
    nextPos = hasPositive.value;
    nextNeg = hasNegative.value;
    nextChars = hasCharacters.value;
    nextParams = hasParams.value;
  }

  emit('confirm', {
    action,
    importArtist: nextArtist,
    importPositive: nextPos,
    importNegative: nextNeg,
    importCharacters: nextChars,
    importParams: nextParams,
    lockSeed: nextSeed,
    refType: refType.value,
    replaceExistingRefs: replaceExistingRefs.value,
  });
  emit('update:open', false);
}
</script>

<template>
  <ModalMask :open="open && !!inspection" top-layer @close="close">
    <div v-if="inspection" class="bbi-modal imp-modal" role="dialog" aria-modal="true" aria-label="导入图片到绘台">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">导入图片到绘台</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
          <Icon name="close" :size="13" />
        </button>
      </header>

      <!-- 紧凑图片摘要 -->
      <div class="imp-card">
        <img v-if="inspection.imageSrc" :src="inspection.imageSrc" :alt="inspection.name" class="imp-thumb" />
        <div v-else class="imp-thumb is-empty"><Icon name="generate" :size="20" /></div>
        <div class="imp-info">
          <div class="imp-title-row">
            <span class="imp-name" :title="inspection.name">{{ inspection.name }}</span>
            <span v-if="inspection.width && inspection.height" class="imp-dim">
              {{ inspection.width }}×{{ inspection.height }}
            </span>
          </div>
          <p class="imp-summary" :class="{ 'is-found': inspection.hasRecipe }">
            {{ inspection.summary }}
          </p>
          <p v-if="previewPrompt" class="imp-prompt-preview">{{ previewPrompt }}</p>
        </div>
      </div>

      <!-- 上半区：分项可选导入（正面 / 负面 / 人物 / 参数） -->
      <div v-if="hasAnyCheckable" class="imp-checks-panel">
        <div class="imp-sec-head">
          <span class="imp-sec-label">选择导入内容</span>
          <button type="button" class="imp-toggle-all" @click="toggleAllChecks">
            {{ allMainChecked ? '清空勾选' : '全选' }}
          </button>
        </div>

        <div class="imp-checks-grid">
          <label v-if="hasArtist" class="imp-check-chip" :class="{ 'is-on': importArtist }">
            <input v-model="importArtist" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">画师串</span>
              <span class="imp-chip-sub">{{ inspection.artistName || '主体区 · 自动折叠' }}</span>
            </span>
          </label>

          <label v-if="hasPositive" class="imp-check-chip" :class="{ 'is-on': importPositive }">
            <input v-model="importPositive" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">{{ hasArtist ? '画面提示词' : '正面提示词' }}</span>
              <span class="imp-chip-sub">{{ hasArtist ? '分区 · 自动展开' : '归入主体区' }}</span>
            </span>
          </label>

          <label v-if="hasNegative" class="imp-check-chip" :class="{ 'is-on': importNegative }">
            <input v-model="importNegative" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">负面提示词</span>
              <span class="imp-chip-sub">覆盖当前负面</span>
            </span>
          </label>

          <label v-if="hasCharacters" class="imp-check-chip" :class="{ 'is-on': importCharacters }">
            <input v-model="importCharacters" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">人物设定</span>
              <span class="imp-chip-sub">{{ inspection.characters.length }} 位角色外貌/站位</span>
            </span>
          </label>

          <label v-if="hasParams" class="imp-check-chip" :class="{ 'is-on': importParams }">
            <input v-model="importParams" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">生成参数</span>
              <span class="imp-chip-sub">{{ paramsDetailHint }}</span>
            </span>
          </label>

          <label v-if="hasSeed" class="imp-check-chip" :class="{ 'is-on': lockSeed }">
            <input v-model="lockSeed" type="checkbox" class="bbi-checkbox" />
            <span class="imp-chip-body">
              <span class="imp-chip-title">锁定种子</span>
              <span class="imp-chip-sub">{{ inspection.sourceSeed }}</span>
            </span>
          </label>
        </div>
      </div>

      <!-- 下半区：收缩紧凑排列的可选用途类型（点击即导入） -->
      <div class="imp-actions-panel">
        <div v-if="inspection.imageSrc && supportsPrecise" class="imp-ref-bar">
          <span class="imp-ref-bar-label">参考类型</span>
          <div class="bbi-segmented imp-ref-seg" role="tablist" aria-label="精准参考类型">
            <button
              v-for="opt in refTypeOptions"
              :key="opt.value"
              type="button"
              role="tab"
              class="bbi-seg imp-ref-seg-btn"
              :class="{ 'is-on': refType === opt.value }"
              @click="refType = opt.value"
            >
              {{ opt.shortLabel }}
            </button>
          </div>
          <label
            v-if="hasExistingRefs"
            class="imp-replace-toggle"
            title="勾选后先清空现有精准参考再加入这张"
          >
            <input v-model="replaceExistingRefs" type="checkbox" class="bbi-checkbox" />
            <span>替换旧图</span>
          </label>
        </div>

        <div class="imp-compact-types">
          <button
            v-if="inspection.imageSrc"
            type="button"
            class="bbi-btn bbi-btn-sm imp-type-btn"
            :class="{ 'bbi-btn-primary': inspection.recommendedAction === 'base' }"
            @click="choose('img2img')"
          >
            <Icon name="generate" :size="12" />
            <span>底图 · 图生图</span>
          </button>

          <button
            v-if="inspection.imageSrc"
            type="button"
            class="bbi-btn bbi-btn-sm imp-type-btn"
            @click="choose('infill')"
          >
            <Icon name="brush" :size="12" />
            <span>局部重绘</span>
          </button>

          <button
            v-if="inspection.imageSrc && supportsPrecise"
            type="button"
            class="bbi-btn bbi-btn-sm imp-type-btn"
            :class="{ 'bbi-btn-primary': inspection.recommendedAction === 'ref' }"
            @click="choose('ref')"
          >
            <Icon name="layers" :size="12" />
            <span>精准参考</span>
          </button>

          <button
            v-if="inspection.hasRecipe && inspection.recipeOrigin !== 'character'"
            type="button"
            class="bbi-btn bbi-btn-sm imp-type-btn"
            :class="{ 'bbi-btn-primary': inspection.recommendedAction === 'recipe' }"
            @click="choose('recipe')"
          >
            <Icon name="text" :size="12" />
            <span>仅提示词与参数</span>
          </button>
        </div>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.imp-modal {
  width: min(440px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.imp-card {
  display: flex;
  gap: 9px;
  padding: 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.imp-thumb {
  width: 58px;
  height: 58px;
  border-radius: 6px;
  object-fit: cover;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--bbi-ink-muted);
}

.imp-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.imp-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.imp-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.imp-dim {
  flex: 0 0 auto;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-soft);
  font-variant-numeric: tabular-nums;
}

.imp-summary {
  margin: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  line-height: 1.35;
}

.imp-summary.is-found {
  color: var(--bbi-accent);
  font-weight: 500;
}

.imp-prompt-preview {
  margin: 1px 0 0;
  font-size: 10.5px;
  font-family: var(--bbi-font-mono);
  color: var(--bbi-ink-soft);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.imp-checks-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
}

.imp-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.imp-sec-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
}

.imp-toggle-all {
  border: 0;
  padding: 0 4px;
  background: transparent;
  color: var(--bbi-accent);
  font-size: 11px;
  cursor: pointer;
}

.imp-checks-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}

.imp-check-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  cursor: pointer;
  user-select: none;
  min-width: 0;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}

.imp-check-chip.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.imp-chip-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.imp-chip-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  line-height: 1.25;
}

.imp-chip-sub {
  font-size: 10px;
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.25;
}

.imp-actions-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.imp-ref-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding: 5px 7px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.imp-ref-bar-label {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  margin-right: 2px;
}

.imp-ref-seg {
  padding: 2px;
  gap: 2px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
}

.imp-ref-seg-btn {
  padding: 2px 7px;
  font-size: 10.5px;
}

.imp-replace-toggle {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: var(--bbi-ink-soft);
  cursor: pointer;
}

.imp-compact-types {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.imp-type-btn {
  width: 100%;
  justify-content: center;
  padding: 6px 8px;
  font-size: 11.5px;
  white-space: nowrap;
}

@media (max-width: 400px) {
  .imp-checks-grid {
    grid-template-columns: 1fr;
  }
}
</style>
