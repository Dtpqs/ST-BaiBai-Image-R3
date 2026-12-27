<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { collectAllArtistTags, matchArtist } from '@/backends/naiArtistLib';
import { BUILTIN_NAI_ARTISTS } from '@/backends/nai';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import ArtistTile from '@/pages/backend/panels/ArtistTile.vue';
import {
  activeNaiPlan,
  allOtherNaiPlans,
  ensureArtistTags,
  isRandomNaiArtistId,
  naiArtistFor,
  newNaiArtist,
  RANDOM_NAI_ARTIST_ID,
  selectNaiArtist,
  settings,
  type NaiArtistPreset,
  type NaiPlan,
} from '@/state/settings';

/**
 * 给一套方案挑画师串(方案编辑里点「画风」那一行唤起)。
 *
 * 只做「选」:点一张就写进方案并关窗。
 * 同步支持按名称、标签或画师串内容搜索，并带最多两行自适应折叠的标签胶囊筛选栏。
 */

const props = defineProps<{
  open: boolean;
  /** 绑定写入模式下的目标方案 id；pickOnly=true 时可省略。 */
  planId?: string;
  /** 仅挑选并回传画师串 id（绝不修改任何全局方案或导演模式，供提示词编辑弹窗与角色公式照试画共用）。 */
  pickOnly?: boolean;
  /** pickOnly 模式下当前选中的画师串 id（空串 = 跟随当前方案 / 不使用）。 */
  selectedArtistId?: string;
  /** pickOnly 模式下第一格空选项的自定义标题（缺省为「跟随当前方案」，绘台可传「不使用」）。 */
  emptyLabel?: string;
  /** 自定义弹窗标题。 */
  title?: string;
}>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'select', artistId: string): void;
}>();

function close() {
  emit('update:open', false);
}

const search = ref('');
const activeTag = ref('');
const tagsExpanded = ref(false);
const tagsOverflowing = ref(false);
const tagListEl = ref<HTMLElement | null>(null);

let resizeObs: ResizeObserver | null = null;

function measureTagOverflow() {
  const el = tagListEl.value;
  if (!el) {
    tagsOverflowing.value = false;
    return;
  }
  // 折叠态 max-height 为两行(~54px)，scrollHeight 超出 clientHeight + 2 即存在第三行以上
  if (!tagsExpanded.value) {
    tagsOverflowing.value = el.scrollHeight > el.clientHeight + 2;
  }
}

watch(
  () => props.open,
  async open => {
    if (open) {
      search.value = '';
      activeTag.value = '';
      tagsExpanded.value = false;
      await nextTick();
      measureTagOverflow();
      if (tagListEl.value && typeof ResizeObserver !== 'undefined') {
        resizeObs?.disconnect();
        resizeObs = new ResizeObserver(() => measureTagOverflow());
        resizeObs.observe(tagListEl.value);
      }
    } else {
      resizeObs?.disconnect();
      resizeObs = null;
    }
  },
);

onBeforeUnmount(() => {
  resizeObs?.disconnect();
  resizeObs = null;
});

const allTags = computed(() =>
  collectAllArtistTags(ensureArtistTags(), settings.nai.artistPresets),
);

watch(allTags, async () => {
  if (activeTag.value && !allTags.value.includes(activeTag.value)) {
    activeTag.value = '';
  }
  await nextTick();
  measureTagOverflow();
});

function toggleTagFilter(tag: string) {
  activeTag.value = activeTag.value === tag ? '' : tag;
}

/** 目标方案是否为「其他方案配置区」子方案（快捷重Roll / 画集特典盲盒 / 剧情道具卡；命中时不联动切换顶栏导演模式）。 */
const isOtherPlanTarget = computed(() =>
  allOtherNaiPlans().some(p => p.id === props.planId),
);

/** 目标方案:指定的那套(兼容主出图方案与其他方案配置区全部子方案);已被删 → 当前主方案(弹窗关着时也恒有对象可读)。 */
const targetPlan = computed<NaiPlan>(
  () =>
    settings.nai.plans.find(p => p.id === props.planId) ??
    allOtherNaiPlans().find(p => p.id === props.planId) ??
    activeNaiPlan(),
);
/** 按解析后的引用判定选中:保留随机占位 id;其余悬空 id 视同「不使用」,与出图实际取值同口径。 */
const currentId = computed(() => {
  if (props.pickOnly) return props.selectedArtistId ?? '';
  if (isRandomNaiArtistId(targetPlan.value.artistId)) return RANDOM_NAI_ARTIST_ID;
  return naiArtistFor(targetPlan.value)?.id ?? '';
});

interface PickItem {
  preset: NaiArtistPreset;
  builtin: boolean;
}

const items = computed<PickItem[]>(() => [
  ...BUILTIN_NAI_ARTISTS.map(p => ({ preset: p, builtin: true })),
  ...settings.nai.artistPresets.map(p => ({ preset: p, builtin: false })),
]);
const filtered = computed(() =>
  items.value.filter(i => matchArtist(i.preset, search.value, activeTag.value)),
);

function pick(id: string) {
  if (props.pickOnly) {
    emit('select', id);
    close();
    return;
  }
  selectNaiArtist(targetPlan.value, id, { syncDirectorMode: !isOtherPlanTarget.value });
  close();
}

/** 库里没有合适的:建一条空白的直接用上,回方案编辑里就能在画师串框里填内容。 */
function createAndPick() {
  const preset = newNaiArtist(`画师串 ${settings.nai.artistPresets.length + 1}`);
  settings.nai.artistPresets.push(preset);
  pick(preset.id);
}
</script>

<template>
  <ModalMask :open="open" top-layer @close="close">
    <div class="bbi-modal pk-modal" role="dialog" aria-modal="true" aria-label="挑选画师串">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">{{ title || '挑选画师串' }}</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
          <Icon name="close" />
        </button>
      </header>

      <div class="pk-toolbar">
        <input
          v-model="search"
          class="bbi-input pk-search"
          type="search"
          placeholder="搜索名称,标签或画师串内容…"
          spellcheck="false"
          aria-label="搜索画师串"
        />
        <button
          v-if="!pickOnly"
          class="bbi-btn bbi-btn-sm"
          type="button"
          title="新建一条空白画师串并用在本方案"
          @click="createAndPick"
        >
          <Icon name="plus" :size="12" /> 新建
        </button>
      </div>

      <!-- 标签胶囊筛选栏：1行占1行，最多默认展示2行，超出在末尾提供展开/收起 -->
      <div v-if="allTags.length" class="pk-tags-bar">
        <div
          ref="tagListEl"
          class="pk-tags-list"
          :class="{ 'is-collapsed': !tagsExpanded }"
        >
          <button
            v-for="t in allTags"
            :key="t"
            type="button"
            class="pk-tag-chip"
            :class="{ 'is-on': activeTag === t }"
            @click="toggleTagFilter(t)"
          >
            {{ t }}
          </button>
        </div>
        <button
          v-if="tagsOverflowing || tagsExpanded"
          type="button"
          class="pk-tags-more"
          @click="tagsExpanded = !tagsExpanded"
        >
          {{ tagsExpanded ? '收起' : '展开全部' }}
          <Icon name="chevron" :size="11" :class="{ 'is-open': tagsExpanded }" />
        </button>
      </div>

      <div class="pk-scroll">
        <div class="pk-grid" role="listbox" aria-label="画师串">
          <!-- 「不使用 / 跟随当前」常驻第一格,搜索时也不藏 -->
          <button
            class="pk-card"
            :class="{ 'is-on': !currentId }"
            type="button"
            role="option"
            :aria-selected="!currentId"
            @click="pick('')"
          >
            <span class="pk-art">
              <Icon :name="pickOnly && !emptyLabel ? 'refresh' : 'close'" :size="20" />
            </span>
            <span class="pk-name">{{ pickOnly ? emptyLabel || '跟随当前方案' : '不使用' }}</span>
          </button>

          <!-- 「随机画师串」常驻于默认画师串之前,搜索时也不藏 -->
          <button
            class="pk-card pk-card-random"
            :class="{ 'is-on': isRandomNaiArtistId(currentId) }"
            type="button"
            role="option"
            :aria-selected="isRandomNaiArtistId(currentId)"
            title="每次生图从全库随机抽选画师串（含连续避重），参数优先跟随原串并自动为 4.5 跳过自然语言"
            @click="pick(RANDOM_NAI_ARTIST_ID)"
          >
            <span class="pk-art pk-art-random">
              <Icon name="shuffle" :size="22" />
              <span class="pk-art-sub">全库随机</span>
            </span>
            <span class="pk-name">随机画师串</span>
          </button>

          <ArtistTile
            v-for="item in filtered"
            :key="item.preset.id"
            :preset="item.preset"
            :builtin="item.builtin"
            :active="item.preset.id === currentId"
            role="option"
            :aria-selected="item.preset.id === currentId"
            @click="pick(item.preset.id)"
          />
        </div>
        <p v-if="!filtered.length && (search.trim() || activeTag)" class="pk-empty">
          没有匹配的画师串。
        </p>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.pk-modal {
  max-width: 720px;
  height: 82vh;
  height: 82dvh;
  overflow: hidden;
}

.pk-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pk-search {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
}

/* 标签胶囊栏：默认最多显示 2 行（单行高 22px + gap 5px = 2行 49px），只有 1 行时高度自适应仅 1 行 */
.pk-tags-bar {
  display: flex;
  align-items: flex-end;
  gap: 6px;
}
.pk-tags-list {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.pk-tags-list.is-collapsed {
  max-height: 49px;
  overflow: hidden;
}
.pk-tag-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 11.5px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}
.pk-tag-chip:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}
.pk-tag-chip.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 600;
}
.pk-tags-more {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-accent);
  font-family: var(--bbi-font-sans);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.pk-tags-more:hover {
  background: var(--bbi-accent-soft);
}
.pk-tags-more :deep(.bbi-icon.is-open) {
  transform: rotate(180deg);
}

.pk-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.pk-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  gap: 12px 10px;
  padding: 3px 3px 8px;
}
.pk-empty {
  margin: 0;
  padding: 24px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--bbi-ink-soft);
}

/* —— 「不使用」格:自绘,几何与 ArtistTile 对齐(3:4 + 名字行) —— */
.pk-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  text-align: left;
  cursor: pointer;
}
.pk-card:focus-visible {
  outline: none;
}
.pk-card:focus-visible .pk-art {
  box-shadow: 0 0 0 2px var(--bbi-accent);
}
.pk-art {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  aspect-ratio: 3 / 4;
  border: 1px dashed var(--bbi-line-strong);
  border-radius: var(--bbi-radius);
  color: var(--bbi-ink-muted);
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.pk-art-random {
  border-style: solid;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--bbi-accent) 11%, var(--bbi-surface-2)),
    var(--bbi-surface-2)
  );
  color: var(--bbi-accent);
}
.pk-art-sub {
  font-size: 11px;
  font-weight: 500;
  color: var(--bbi-ink-soft);
}
.pk-card-random.is-on .pk-art-sub {
  color: var(--bbi-accent);
}
.pk-card:hover .pk-art {
  border-color: var(--bbi-accent);
}
.pk-card.is-on .pk-art {
  border-style: solid;
  border-color: var(--bbi-accent);
  box-shadow: 0 0 0 2px var(--bbi-accent);
  color: var(--bbi-accent);
}
.pk-name {
  padding: 0 2px;
  font-size: 12.5px;
  font-weight: 600;
}
.pk-card.is-on .pk-name {
  color: var(--bbi-accent);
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

@media (max-width: 640px) {
  .pk-modal {
    max-width: 100%;
  }
  .pk-grid {
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  }
}
</style>
