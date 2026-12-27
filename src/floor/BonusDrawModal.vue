<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  BONUS_MANUAL_DRAW_PICK_OPTIONS,
  extractBonusCastFromEntries,
  listAllBonusCategories,
  listAllBonusPresets,
  type BonusCastMember,
  type BonusCategory,
  type BonusCategoryMeta,
  type BonusManualDrawPick,
  type BonusPreset,
} from '@/autoTag/bonusPresets';
import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import {
  resolveManualBonusDrawInitial,
  saveManualBonusDrawMemory,
} from '@/floor/bonusCastMemory';
import { ensureBonusSettings, settings } from '@/state/settings';
import type { CharTagEntry } from '@/state/charTags';

const props = defineProps<{
  floor: number;
  chatKey?: string;
  charName?: string;
  userName?: string;
  entries: CharTagEntry[];
  floorText: string;
  busy?: boolean;
  closing?: boolean;
  initialPresetId?: string;
}>();

const emit = defineEmits<{
  (
    e: 'submit',
    payload: {
      drawMode: 'random' | 'pick';
      count: number;
      category: BonusCategory | 'all';
      pickedPresets: BonusPreset[];
      castMembers: BonusCastMember[];
      castPickMode: BonusManualDrawPick;
      useStoryMood: boolean;
      channelId: string;
    },
  ): void;
  (e: 'close'): void;
}>();

const open = ref(false);
const bonusCfg = ensureBonusSettings();

const drawMode = ref<'random' | 'pick'>('random');
const count = ref<number>(
  Number.isFinite(Number(bonusCfg.countPerFloor))
    ? Math.max(1, Math.floor(Number(bonusCfg.countPerFloor)))
    : 1,
);

function normalizeCount(): void {
  const n = Number(count.value);
  count.value = Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1;
}
const category = ref<BonusCategory | 'all'>('all');
const pickedIds = ref<string[]>([]);
const pickSearchQuery = ref('');
const expandedPickCats = ref<Set<string>>(new Set());
const useStoryMood = ref(true);
const channelId = ref(bonusCfg.channelId);

// 自动提取角色库当前形象；手动开盒独立记忆名单与出镜方式，绝不反写覆盖全局设置
const libraryCast = computed(() => extractBonusCastFromEntries(props.entries));
const selectedNames = ref<string[]>([]);
const customCast = ref<BonusCastMember[]>([]);
const castPickMode = ref<BonusManualDrawPick>('all');
const castFromMemory = ref(false);
const customName = ref('');
const customAppearance = ref('');
const showAddCustom = ref(false);

const castPickModeSel = computed<string>({
  get: () => castPickMode.value,
  set: v => {
    castPickMode.value = (
      v === 'ai_pick' || v === 'random_1_2' || v === 'random_1' || v === 'random_2' ? v : 'all'
    ) as BonusManualDrawPick;
  },
});

const castPickHint = computed(() => {
  if (!finalCast.value.length) {
    return `当前未勾选任何角色：提交时将默认以「${props.userName || '玩家主控'}」（U）保底出镜，绝不拉取未选 NPC。`;
  }
  if (finalCast.value.length === 1 || castPickMode.value === 'all') {
    return '手动生成时，仅所选人物会出现在本轮盲盒中。';
  }
  if (castPickMode.value === 'ai_pick') {
    return '手动生成时，每张盲盒根据勾选范围由 AI 结合提示词随机挑选出镜人物（仅对手动开盒生效，不覆盖全局设置）。';
  }
  if (castPickMode.value === 'random_1_2') {
    return '手动生成时，每张盲盒将从所选人物中随机抽取 1～2 位出镜（仅对手动开盒生效，不覆盖全局设置）。';
  }
  if (castPickMode.value === 'random_1') {
    return '手动生成时，每张盲盒将从所选人物中随机抽取 1 位出镜（仅对手动开盒生效，不覆盖全局设置）。';
  }
  return '手动生成时，每张盲盒将从所选人物中随机抽取 2 位同框出镜（仅对手动开盒生效，不覆盖全局设置）。';
});

const categories = computed<BonusCategoryMeta[]>(() => listAllBonusCategories(bonusCfg));
const allPresets = computed(() => listAllBonusPresets(bonusCfg));

const channelOptions = computed(() => [
  { value: '', label: '复用生图副 API（默认）' },
  ...settings.channels.map(c => ({ value: c.id, label: c.name || '未命名渠道' })),
]);

const categoryTabs = computed<Array<{ value: BonusCategory | 'all'; label: string; count: number; isNsfw?: boolean }>>(() => {
  const countByCat = new Map<string, number>();
  for (const p of allPresets.value) {
    countByCat.set(p.category, (countByCat.get(p.category) ?? 0) + 1);
  }
  return [
    { value: 'all', label: '全部', count: allPresets.value.length },
    ...categories.value.map(c => ({
      value: c.id,
      label: c.name,
      count: countByCat.get(c.id) ?? 0,
      isNsfw: c.isNsfw,
    })),
  ];
});

interface PickCategoryGroup {
  cat: BonusCategoryMeta;
  items: BonusPreset[];
  pickedCount: number;
}

const pickCategoryGroups = computed<PickCategoryGroup[]>(() => {
  const q = pickSearchQuery.value.trim().toLowerCase();
  const byCat = new Map<string, BonusPreset[]>();
  for (const p of allPresets.value) {
    if (q && !`${p.name} ${p.prompt}`.toLowerCase().includes(q)) continue;
    const arr = byCat.get(p.category) ?? [];
    arr.push(p);
    byCat.set(p.category, arr);
  }
  const pickedSet = new Set(pickedIds.value);
  return categories.value
    .map(cat => {
      const items = byCat.get(cat.id) ?? [];
      return {
        cat,
        items,
        pickedCount: items.filter(p => pickedSet.has(p.id)).length,
      };
    })
    .filter(g => g.items.length > 0);
});

const pickedPresetObjs = computed(() =>
  pickedIds.value
    .map(id => allPresets.value.find(p => p.id === id))
    .filter((p): p is BonusPreset => !!p),
);

const finalCast = computed<BonusCastMember[]>(() => {
  const chosenLib = libraryCast.value.filter(c => selectedNames.value.includes(c.name));
  return [...chosenLib, ...customCast.value];
});

const canSubmit = computed(() => {
  if (props.busy) return false;
  if (drawMode.value === 'pick') return pickedIds.value.length > 0;
  return true;
});

function isPickCatExpanded(catId: string): boolean {
  if (pickSearchQuery.value.trim()) return true;
  return expandedPickCats.value.has(catId);
}

function togglePickCatExpand(catId: string): void {
  if (pickSearchQuery.value.trim()) return;
  const next = new Set(expandedPickCats.value);
  if (next.has(catId)) next.delete(catId);
  else next.add(catId);
  expandedPickCats.value = next;
}

function toggleChar(name: string): void {
  castFromMemory.value = false;
  const idx = selectedNames.value.indexOf(name);
  if (idx >= 0) selectedNames.value.splice(idx, 1);
  else selectedNames.value.push(name);
}

function selectAllChars(): void {
  castFromMemory.value = false;
  selectedNames.value = libraryCast.value.map(c => c.name);
}

function clearAllChars(): void {
  castFromMemory.value = false;
  selectedNames.value = [];
  customCast.value = [];
}

function resetToLeadsChars(): void {
  castFromMemory.value = false;
  const charLower = (props.charName ?? '').trim().toLowerCase();
  const userLower = (props.userName ?? '').trim().toLowerCase();
  selectedNames.value = libraryCast.value
    .filter(c => {
      const n = c.name.trim().toLowerCase();
      return (charLower && n === charLower) || (userLower && n === userLower);
    })
    .map(c => c.name);
  customCast.value = [];
}

function addCustomChar(): void {
  const name = customName.value.trim();
  if (!name) return;
  castFromMemory.value = false;
  const app = customAppearance.value.trim();
  customCast.value.push({
    name,
    appearanceTag: app || name,
    outfitTag: '',
    fandomTag: '',
    nl: '',
  });
  customName.value = '';
  customAppearance.value = '';
  showAddCustom.value = false;
}

function removeCustomChar(idx: number): void {
  castFromMemory.value = false;
  customCast.value.splice(idx, 1);
}

function togglePickPreset(id: string): void {
  const idx = pickedIds.value.indexOf(id);
  if (idx >= 0) {
    pickedIds.value.splice(idx, 1);
    return;
  }
  pickedIds.value.push(id);
}

function submit(): void {
  if (!canSubmit.value) return;
  normalizeCount();
  // 仅写入「楼层手动开盒」独立记忆，严禁反写覆盖设置页全局名单与自动逻辑
  saveManualBonusDrawMemory(props.chatKey || 'default', selectedNames.value, customCast.value, castPickMode.value);
  emit('submit', {
    drawMode: drawMode.value,
    count: count.value,
    category: category.value,
    pickedPresets: pickedPresetObjs.value,
    castMembers: finalCast.value,
    castPickMode: castPickMode.value,
    useStoryMood: useStoryMood.value,
    channelId: channelId.value,
  });
}

onMounted(() => {
  const initial = resolveManualBonusDrawInitial({
    chatKey: props.chatKey || 'default',
    libraryCast: libraryCast.value,
    charName: props.charName,
    userName: props.userName,
    floorText: props.floorText,
    globalCastMode: bonusCfg.castMode,
    globalPickMode: bonusCfg.manualCastPick,
  });
  selectedNames.value = initial.selectedNames;
  customCast.value = initial.customCast;
  castPickMode.value = initial.castPickMode;
  castFromMemory.value = initial.fromMemory;
  if (props.initialPresetId) {
    const matched = allPresets.value.find(p => p.id === props.initialPresetId);
    if (matched) {
      drawMode.value = 'pick';
      pickedIds.value = [matched.id];
      expandedPickCats.value = new Set([matched.category]);
    }
  }
  requestAnimationFrame(() => {
    open.value = true;
  });
});
</script>

<template>
  <ModalMask :open="open && !closing" @close="emit('close')">
    <div class="bbi-modal bbi-bonus-modal" @click.stop>
      <div class="bbi-modal-head">
        <div class="bbi-bonus-modal__title">
          <Icon name="gift" :size="16" class="bbi-bonus-modal__icon" />
          <span>画集特典盲盒 · 第 {{ floor }} 楼</span>
        </div>
        <button class="bbi-icon-btn" type="button" title="关闭" @click="emit('close')">
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div class="bbi-modal-body bbi-bonus-modal__body">
        <!-- 1. 参演人物（楼层手动开盒独立记忆与出镜方式，绝不反写覆盖全局设置，全空时以 U 保底） -->
        <section class="bbi-bm-section">
          <div class="bbi-bm-head">
            <span class="bbi-bm-label">
              参演人物（{{ finalCast.length ? `${finalCast.length} 位` : '默认 U 保底' }}<span v-if="castFromMemory" class="bbi-bm-mem-tag"> · 已记住手动设置</span>）
            </span>
            <div class="bbi-bm-mini-ops">
              <button
                v-if="libraryCast.length"
                class="bbi-bm-link"
                type="button"
                title="仅勾选当前聊天的角色卡主角与用户主控"
                @click="resetToLeadsChars"
              >
                仅主角
              </button>
              <button v-if="libraryCast.length" class="bbi-bm-link" type="button" @click="selectAllChars">全选</button>
              <button v-if="finalCast.length" class="bbi-bm-link" type="button" @click="clearAllChars">清空</button>
              <button class="bbi-bm-link" type="button" @click="showAddCustom = !showAddCustom">
                {{ showAddCustom ? '收起' : '+ 加人' }}
              </button>
            </div>
          </div>

          <div v-if="libraryCast.length || customCast.length" class="bbi-bm-chips">
            <button
              v-for="member in libraryCast"
              :key="member.name"
              type="button"
              class="bbi-bm-chip"
              :class="{ 'is-active': selectedNames.includes(member.name) }"
              :title="member.appearanceTag || member.name"
              @click="toggleChar(member.name)"
            >
              <span>{{ member.name }}</span>
            </button>
            <span v-for="(cm, idx) in customCast" :key="`custom-${idx}`" class="bbi-bm-chip is-active is-custom">
              <span>{{ cm.name }}</span>
              <button type="button" class="bbi-bm-chip-x" title="移除" @click="removeCustomChar(idx)">×</button>
            </span>
          </div>

          <div v-if="finalCast.length >= 2" class="bbi-bm-chan-row bbi-bm-pick-row">
            <span class="bbi-bm-sub">出镜方式</span>
            <BbiSelect
              v-model="castPickModeSel"
              :options="BONUS_MANUAL_DRAW_PICK_OPTIONS"
              aria-label="手动开盒出镜方式"
            />
          </div>

          <p class="bbi-bm-hint">
            {{ castPickHint }}
          </p>

          <div v-if="showAddCustom" class="bbi-bm-add-box">
            <input
              v-model="customName"
              class="bbi-input"
              type="text"
              placeholder="角色名（如：小雪）"
            />
            <input
              v-model="customAppearance"
              class="bbi-input"
              type="text"
              placeholder="简要外貌 tag（可选，如：1girl, silver hair, red eyes）"
              @keydown.enter.prevent="addCustomChar"
            />
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="addCustomChar">加入</button>
          </div>
        </section>

        <!-- 2. 抽签模式（随机盲盒 / 指定样式）与多层折叠库 -->
        <section class="bbi-bm-section">
          <div class="bbi-bm-head">
            <span class="bbi-bm-label">特典样式</span>
            <div class="bbi-bm-seg">
              <button
                type="button"
                :class="{ 'is-active': drawMode === 'random' }"
                @click="drawMode = 'random'"
              >
                随机盲盒
              </button>
              <button
                type="button"
                :class="{ 'is-active': drawMode === 'pick' }"
                @click="drawMode = 'pick'"
              >
                指定样式
              </button>
            </div>
          </div>

          <template v-if="drawMode === 'random'">
            <div class="bbi-bm-cat-row">
              <button
                v-for="tab in categoryTabs"
                :key="tab.value"
                type="button"
                class="bbi-bm-tab"
                :class="{ 'is-active': category === tab.value }"
                :disabled="tab.value !== 'all' && tab.count === 0"
                :title="tab.value !== 'all' && tab.count === 0 ? '该分类暂无特典词条' : `仅从「${tab.label}」分类中随机抽取`"
                @click="category = tab.value"
              >
                {{ tab.label }}<span v-if="tab.value !== 'all'" class="bbi-bm-tab-cnt">({{ tab.count }})</span>
              </button>
            </div>

            <div class="bbi-bm-random-row">
              <span class="bbi-bm-sub">抽取张数：</span>
              <input
                v-model.number="count"
                class="bbi-input bbi-bm-count-input"
                type="number"
                min="1"
                step="1"
                aria-label="抽取张数"
                @change="normalizeCount"
                @blur="normalizeCount"
              />
            </div>
            <p class="bbi-bm-hint">
              张数过多时，尤其混抽换装与保留常服或使用快速/弱模型时，可能导致提示词细节缩水、串装或 JSON 截断。建议适量填写，兼容质量与体验。
            </p>
          </template>

          <template v-else>
            <div class="bbi-bm-search-wrap">
              <Icon name="search" :size="13" class="bbi-bm-search-icon" />
              <input
                v-model="pickSearchQuery"
                class="bbi-input bbi-bm-search-input"
                type="search"
                placeholder="搜索特典名称或提示词…"
              />
            </div>

            <div v-if="pickedPresetObjs.length" class="bbi-bm-picked-bar">
              <span v-for="p in pickedPresetObjs" :key="p.id" class="bbi-bm-picked-chip">
                <span>{{ p.name }}</span>
                <button type="button" class="bbi-bm-chip-x" title="取消选择" @click="togglePickPreset(p.id)">×</button>
              </span>
            </div>

            <div class="bbi-bm-tree">
              <p v-if="!pickCategoryGroups.length" class="bbi-bm-hint">没有匹配的特典样式</p>
              <div v-for="group in pickCategoryGroups" :key="group.cat.id" class="bbi-bm-cat">
                <button
                  type="button"
                  class="bbi-bm-cat-head"
                  :aria-expanded="isPickCatExpanded(group.cat.id)"
                  @click="togglePickCatExpand(group.cat.id)"
                >
                  <Icon
                    name="chevron"
                    :size="12"
                    class="bbi-bm-cat-arrow"
                    :class="{ 'is-open': isPickCatExpanded(group.cat.id) }"
                  />
                  <span class="bbi-bm-cat-name">{{ group.cat.name }}</span>
                  <span v-if="group.cat.isNsfw" class="bbi-bm-cat-badge is-nsfw">NSFW</span>
                  <span v-if="group.pickedCount > 0" class="bbi-bm-cat-badge is-picked">已选 {{ group.pickedCount }}</span>
                  <span class="bbi-bm-cat-count">{{ group.items.length }} 套</span>
                </button>

                <div v-if="isPickCatExpanded(group.cat.id)" class="bbi-bm-preset-grid">
                  <button
                    v-for="p in group.items"
                    :key="p.id"
                    type="button"
                    class="bbi-bm-preset"
                    :class="{ 'is-active': pickedIds.includes(p.id) }"
                    @click="togglePickPreset(p.id)"
                  >
                    <span class="bbi-bm-preset-name">{{ p.name }}</span>
                    <span class="bbi-bm-preset-meta">
                      {{ p.restyleOutfit ? '换装 / 变身' : '保留常服' }}
                    </span>
                  </button>
                </div>
              </div>
            </div>
            <p class="bbi-bm-hint">
              已选 {{ pickedIds.length }} 套。张数过多时，尤其混抽换装与保留常服或使用快速/弱模型时，可能导致提示词细节缩水、串装或 JSON 截断。建议适量填写，兼容质量与体验。
            </p>
          </template>
        </section>

        <!-- 3. 氛围联动与副 API 渠道 -->
        <section class="bbi-bm-section bbi-bm-opts">
          <label class="bbi-bm-check">
            <input v-model="useStoryMood" type="checkbox" />
            <span>融入本楼剧情情绪与人物关系（部分题材仍会自动换装）</span>
          </label>
          <div class="bbi-bm-chan-row">
            <span class="bbi-bm-sub">副 API 渠道</span>
            <BbiSelect v-model="channelId" :options="channelOptions" aria-label="特典副 API 渠道" />
          </div>
        </section>
      </div>

      <div class="bbi-modal-foot">
        <button class="bbi-btn" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="bbi-btn bbi-btn-primary" type="button" :disabled="!canSubmit" @click="submit">
          <Icon :name="busy ? 'refresh' : 'sparkles'" :size="14" :class="{ 'bbi-spin': busy }" />
          <span>{{ busy ? '正在开盒写词…' : '开盒生成特典' }}</span>
        </button>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-bonus-modal {
  width: min(520px, calc(100vw - 24px));
  max-height: min(84vh, 720px);
  display: flex;
  flex-direction: column;
}
.bbi-bonus-modal__title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}
.bbi-bonus-modal__icon {
  color: #c49a5c;
}
.bbi-bonus-modal__body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.bbi-bm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.bbi-bm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.bbi-bm-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}
.bbi-bm-mem-tag {
  font-size: 11px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
}
.bbi-bm-sub {
  font-size: 12px;
  color: var(--bbi-ink-soft);
}
.bbi-bm-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}
.bbi-bm-mini-ops {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.bbi-bm-link {
  border: 0;
  background: transparent;
  color: var(--bbi-accent);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
}
.bbi-bm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bbi-bm-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
}
.bbi-bm-chip.is-active {
  border-color: #c49a5c;
  background: color-mix(in srgb, #c49a5c 18%, var(--bbi-surface));
  color: var(--bbi-ink);
  font-weight: 500;
}
.bbi-bm-chip-x {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
}
.bbi-bm-add-box {
  display: grid;
  grid-template-columns: 110px 1fr auto;
  gap: 6px;
}
.bbi-bm-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}
.bbi-bm-seg button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.bbi-bm-seg button.is-active {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}
.bbi-bm-cat-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 112px;
  overflow-y: auto;
  padding-right: 2px;
}
.bbi-bm-tab {
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
}
.bbi-bm-tab.is-active {
  border-color: #c49a5c;
  color: #c49a5c;
  font-weight: 600;
}
.bbi-bm-tab:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.bbi-bm-tab-cnt {
  margin-left: 2px;
  font-size: 10px;
  opacity: 0.72;
}
.bbi-bm-random-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bbi-bm-count-input {
  width: 84px;
  text-align: center;
}
.bbi-bm-search-wrap {
  position: relative;
}
.bbi-bm-search-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--bbi-ink-muted);
  pointer-events: none;
}
.bbi-bm-search-input {
  width: 100%;
  padding: 5px 9px 5px 27px;
  font-size: 12px;
}
.bbi-bm-picked-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 84px;
  overflow-y: auto;
}
.bbi-bm-picked-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #c49a5c;
  background: color-mix(in srgb, #c49a5c 15%, var(--bbi-surface));
  color: var(--bbi-ink);
  font-size: 11.5px;
}
.bbi-bm-tree {
  max-height: 290px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 2px;
}
.bbi-bm-cat {
  flex: 0 0 auto;
  border: 1px solid var(--bbi-line);
  border-radius: 8px;
  background: var(--bbi-surface);
  overflow: hidden;
}
.bbi-bm-cat-head {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  text-align: left;
  cursor: pointer;
}
.bbi-bm-cat-arrow {
  flex-shrink: 0;
  color: var(--bbi-ink-muted);
  transform: rotate(-90deg);
  transition: transform 0.15s ease;
}
.bbi-bm-cat-arrow.is-open {
  transform: rotate(0deg);
}
.bbi-bm-cat-name {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bbi-bm-cat-badge {
  flex-shrink: 0;
  font-size: 10px;
  padding: 0 5px;
  line-height: 15px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line);
}
.bbi-bm-cat-badge.is-nsfw {
  border-color: color-mix(in srgb, #e05252 55%, var(--bbi-line));
  color: #e06d6d;
}
.bbi-bm-cat-badge.is-picked {
  border-color: #c49a5c;
  color: #c49a5c;
  font-weight: 600;
}
.bbi-bm-cat-count {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
.bbi-bm-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  padding: 6px 8px 8px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  max-height: 196px;
  overflow-y: auto;
}
.bbi-bm-preset {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  text-align: left;
  cursor: pointer;
}
.bbi-bm-preset.is-active {
  border-color: #c49a5c;
  background: color-mix(in srgb, #c49a5c 14%, var(--bbi-surface));
}
.bbi-bm-preset-name {
  font-size: 12px;
  font-weight: 500;
}
.bbi-bm-preset-meta {
  font-size: 10.5px;
  color: var(--bbi-ink-muted);
}
.bbi-bm-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--bbi-ink);
  cursor: pointer;
}
.bbi-bm-chan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.bbi-bm-pick-row {
  padding-top: 6px;
  border-top: 1px dashed var(--bbi-line);
}
.bbi-bm-chan-row :deep(.bbi-select-box) {
  width: 180px;
  max-width: 62%;
  min-width: 0;
}
@media (max-width: 520px) {
  .bbi-bm-preset-grid {
    grid-template-columns: 1fr;
  }
  .bbi-bm-add-box {
    grid-template-columns: 1fr;
  }
}
</style>
