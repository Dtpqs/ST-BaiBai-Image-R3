<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  BONUS_CATEGORY_LABELS,
  extractBonusCastFromEntries,
  listAllBonusPresets,
  type BonusCastMember,
  type BonusCategory,
  type BonusPreset,
} from '@/autoTag/bonusPresets';
import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { ensureBonusSettings, settings } from '@/state/settings';
import type { CharTagEntry } from '@/state/charTags';

const props = defineProps<{
  floor: number;
  entries: CharTagEntry[];
  floorText: string;
  busy?: boolean;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (
    e: 'submit',
    payload: {
      drawMode: 'random' | 'pick';
      count: 1 | 2 | 3;
      category: BonusCategory | 'all';
      pickedPresets: BonusPreset[];
      castMembers: BonusCastMember[];
      useStoryMood: boolean;
      channelId: string;
    },
  ): void;
  (e: 'close'): void;
}>();

const open = ref(false);
const bonusCfg = ensureBonusSettings();

const drawMode = ref<'random' | 'pick'>('random');
const count = ref<1 | 2 | 3>(bonusCfg.countPerFloor);
const category = ref<BonusCategory | 'all'>('all');
const pickedIds = ref<string[]>([]);
const useStoryMood = ref(true);
const channelId = ref(bonusCfg.channelId);

// 自动提取本楼/角色库当前形象，并预勾选本楼出现过的角色（若都没匹配到则预选前 2 位）
const libraryCast = computed(() => extractBonusCastFromEntries(props.entries));
const selectedNames = ref<string[]>([]);
const customCast = ref<BonusCastMember[]>([]);
const customName = ref('');
const customAppearance = ref('');
const showAddCustom = ref(false);

const allPresets = computed(() => listAllBonusPresets(bonusCfg));
const filteredPresets = computed(() => {
  if (category.value === 'all') return allPresets.value;
  return allPresets.value.filter(p => p.category === category.value);
});

const channelOptions = computed(() => [
  { value: '', label: '复用生图副 API（默认）' },
  ...settings.channels.map(c => ({ value: c.id, label: c.name || '未命名渠道' })),
]);

const categoryTabs: Array<{ value: BonusCategory | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'editorial', label: BONUS_CATEGORY_LABELS.editorial },
  { value: 'daily', label: BONUS_CATEGORY_LABELS.daily },
  { value: 'au', label: BONUS_CATEGORY_LABELS.au },
  { value: 'nsfw', label: BONUS_CATEGORY_LABELS.nsfw },
];

const finalCast = computed<BonusCastMember[]>(() => {
  const chosenLib = libraryCast.value.filter(c => selectedNames.value.includes(c.name));
  return [...chosenLib, ...customCast.value];
});

const canSubmit = computed(() => {
  if (props.busy) return false;
  if (drawMode.value === 'pick') return pickedIds.value.length > 0;
  return true;
});

function toggleChar(name: string): void {
  const idx = selectedNames.value.indexOf(name);
  if (idx >= 0) selectedNames.value.splice(idx, 1);
  else selectedNames.value.push(name);
}

function selectAllChars(): void {
  selectedNames.value = libraryCast.value.map(c => c.name);
}

function clearAllChars(): void {
  selectedNames.value = [];
  customCast.value = [];
}

function addCustomChar(): void {
  const name = customName.value.trim();
  if (!name) return;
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
  customCast.value.splice(idx, 1);
}

function togglePickPreset(id: string): void {
  const idx = pickedIds.value.indexOf(id);
  if (idx >= 0) {
    pickedIds.value.splice(idx, 1);
    return;
  }
  if (pickedIds.value.length >= 3) {
    pickedIds.value.shift();
  }
  pickedIds.value.push(id);
}

function submit(): void {
  if (!canSubmit.value) return;
  const pickedPresets = pickedIds.value
    .map(id => allPresets.value.find(p => p.id === id))
    .filter((p): p is BonusPreset => !!p);
  emit('submit', {
    drawMode: drawMode.value,
    count: count.value,
    category: category.value,
    pickedPresets,
    castMembers: finalCast.value,
    useStoryMood: useStoryMood.value,
    channelId: channelId.value,
  });
}

onMounted(() => {
  const mentioned = libraryCast.value
    .filter(c => props.floorText && props.floorText.includes(c.name))
    .map(c => c.name);
  selectedNames.value = mentioned.length
    ? mentioned
    : libraryCast.value.slice(0, 2).map(c => c.name);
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
        <!-- 1. 参演人物（自动提取柏宝绘角色库当前形象，可手动增删） -->
        <section class="bbi-bm-section">
          <div class="bbi-bm-head">
            <span class="bbi-bm-label">参演人物（已选 {{ finalCast.length }} 位）</span>
            <div class="bbi-bm-mini-ops">
              <button v-if="libraryCast.length" class="bbi-bm-link" type="button" @click="selectAllChars">全选</button>
              <button v-if="finalCast.length" class="bbi-bm-link" type="button" @click="clearAllChars">清空</button>
              <button class="bbi-bm-link" type="button" @click="showAddCustom = !showAddCustom">
                {{ showAddCustom ? '收起' : '+ 临时加人' }}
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
          <p v-else class="bbi-bm-hint">
            当前角色库为空；可点上方「+ 临时加人」，或直接留空让副 API 结合本楼剧情自由发挥。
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

        <!-- 2. 抽签模式（随机盲盒 / 指定样式）与张数 -->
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

          <div class="bbi-bm-cat-row">
            <button
              v-for="tab in categoryTabs"
              :key="tab.value"
              type="button"
              class="bbi-bm-tab"
              :class="{ 'is-active': category === tab.value }"
              @click="category = tab.value"
            >
              {{ tab.label }}
            </button>
          </div>

          <div v-if="drawMode === 'random'" class="bbi-bm-random-row">
            <span class="bbi-bm-sub">本次抽取张数（先抽签再发副 API，省额度不卡顿）：</span>
            <div class="bbi-bm-seg">
              <button
                v-for="n in ([1, 2, 3] as const)"
                :key="n"
                type="button"
                :class="{ 'is-active': count === n }"
                @click="count = n"
              >
                {{ n }} 张
              </button>
            </div>
          </div>

          <div v-else class="bbi-bm-preset-grid">
            <button
              v-for="p in filteredPresets"
              :key="p.id"
              type="button"
              class="bbi-bm-preset"
              :class="{ 'is-active': pickedIds.includes(p.id) }"
              @click="togglePickPreset(p.id)"
            >
              <span class="bbi-bm-preset-name">{{ p.name }}</span>
              <span class="bbi-bm-preset-meta">
                {{ BONUS_CATEGORY_LABELS[p.category] }}{{ p.restyleOutfit ? ' · 换装' : '' }}
              </span>
            </button>
          </div>
          <p v-if="drawMode === 'pick'" class="bbi-bm-hint">
            已选 {{ pickedIds.length }} / 3 套（最多同时选 3 套一轮出完）
          </p>
        </section>

        <!-- 3. 氛围联动与副 API 渠道 -->
        <section class="bbi-bm-section bbi-bm-opts">
          <label class="bbi-bm-check">
            <input v-model="useStoryMood" type="checkbox" />
            <span>融入本楼剧情情绪与人物关系（AU 题材仍会自动换装）</span>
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
}
.bbi-bm-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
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
  gap: 6px;
}
.bbi-bm-tab {
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  padding: 3px 10px;
  border-radius: 999px;
  cursor: pointer;
}
.bbi-bm-tab.is-active {
  border-color: #c49a5c;
  color: #c49a5c;
  font-weight: 600;
}
.bbi-bm-random-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bbi-bm-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
  padding-right: 2px;
}
.bbi-bm-preset {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 8px;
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
