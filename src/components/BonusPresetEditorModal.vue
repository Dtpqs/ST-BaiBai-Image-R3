<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  BONUS_CATEGORY_LABELS,
  BUILTIN_BONUS_PRESETS,
  type BonusCategory,
  type BonusCategoryMeta,
  type BonusPreset,
} from '@/autoTag/bonusPresets';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';

const props = defineProps<{
  open: boolean;
  /** null = 新建自定义特典；非空 = 编辑已有内置或自定义特典 */
  preset: BonusPreset | null;
  isBuiltinEdited?: boolean;
  /** 动态分类列表（内置 4 大类置顶 + 自定义分类，总计 <= 12） */
  categories?: BonusCategoryMeta[];
  /** 新建时预选的分类 ID */
  defaultCategory?: BonusCategory;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save', value: Omit<BonusPreset, 'id' | 'builtin'>, id?: string): void;
  (e: 'reset-builtin', id: string): void;
  (e: 'delete-custom', id: string): void;
}>();

const name = ref('');
const category = ref<BonusCategory>('daily');
const restyleOutfit = ref(true);
const orientation = ref<'portrait' | 'landscape' | 'auto'>('auto');
const enabled = ref(true);
const prompt = ref('');

const CATEGORY_OPTIONS = computed(() => {
  if (props.categories?.length) {
    return props.categories.map(c => ({
      value: c.id,
      label: !c.builtin && c.isNsfw ? `${c.name}（私密）` : c.name,
    }));
  }
  return [
    { value: 'editorial', label: BONUS_CATEGORY_LABELS.editorial },
    { value: 'daily', label: BONUS_CATEGORY_LABELS.daily },
    { value: 'au', label: BONUS_CATEGORY_LABELS.au },
    { value: 'nsfw', label: BONUS_CATEGORY_LABELS.nsfw },
  ];
});

const ORIENTATION_OPTIONS = [
  { value: 'portrait', label: '建议竖屏' },
  { value: 'landscape', label: '建议横屏' },
  { value: 'auto', label: '按构图自动' },
];

const isNew = computed(() => !props.preset);
const isBuiltin = computed(() => !!props.preset?.builtin);

watch(
  () => [props.open, props.preset, props.defaultCategory] as const,
  ([isOpen, p, defCat]) => {
    if (!isOpen) return;
    if (p) {
      name.value = p.name;
      category.value = p.category;
      restyleOutfit.value = p.restyleOutfit;
      orientation.value = p.orientation;
      enabled.value = p.enabled;
      prompt.value = p.prompt;
    } else {
      name.value = '';
      category.value = defCat || 'daily';
      restyleOutfit.value = true;
      orientation.value = 'auto';
      enabled.value = true;
      prompt.value = '';
    }
  },
  { immediate: true },
);

function handleSave(): void {
  const cleanName = name.value.trim();
  const cleanPrompt = prompt.value.trim();
  if (!cleanName) {
    toastr.warning('请填写特典名称', '画集特典');
    return;
  }
  if (!cleanPrompt) {
    toastr.warning('请填写特典生成提示词指令', '画集特典');
    return;
  }
  emit(
    'save',
    {
      name: cleanName,
      category: category.value,
      restyleOutfit: restyleOutfit.value,
      orientation: orientation.value,
      enabled: enabled.value,
      prompt: cleanPrompt,
    },
    props.preset?.id,
  );
}

function handleReset(): void {
  if (!props.preset?.id) return;
  const orig = BUILTIN_BONUS_PRESETS.find(b => b.id === props.preset?.id);
  if (orig) {
    name.value = orig.name;
    category.value = orig.category;
    restyleOutfit.value = orig.restyleOutfit;
    orientation.value = orig.orientation;
    enabled.value = orig.enabled;
    prompt.value = orig.prompt;
  }
  emit('reset-builtin', props.preset.id);
}
</script>

<template>
  <ModalMask :open="open" @close="emit('close')">
    <div class="bbi-modal bbi-bonus-editor" role="dialog" aria-modal="true" @click.stop>
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">
          {{ isNew ? '添加自定义画集特典' : isBuiltin ? `编辑内置特典 · ${preset?.name}` : `编辑自定义特典 · ${preset?.name}` }}
        </span>
        <button class="bbi-icon-mini" type="button" title="关闭" @click="emit('close')">
          <Icon name="close" />
        </button>
      </header>

      <div class="bbi-bonus-editor__body">
        <div class="bbi-field">
          <label class="bbi-field-label">特典名称</label>
          <input
            v-model="name"
            class="bbi-input"
            type="text"
            placeholder="如：雪夜温泉小剧场 / 游乐场摩天轮"
          />
        </div>

        <div class="bbi-bonus-editor__grid">
          <div class="bbi-field">
            <label class="bbi-field-label">分类</label>
            <BbiSelect v-model="category" :options="CATEGORY_OPTIONS" aria-label="特典分类" />
          </div>
          <div class="bbi-field">
            <label class="bbi-field-label">推荐画幅</label>
            <BbiSelect v-model="orientation" :options="ORIENTATION_OPTIONS" aria-label="推荐画幅" />
          </div>
        </div>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">替换角色原常服 / 形态变身（AU 或换装题材开启）</span>
          <input v-model="restyleOutfit" type="checkbox" class="bbi-checkbox" />
        </label>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">参与盲盒随机抽签池</span>
          <input v-model="enabled" type="checkbox" class="bbi-checkbox" />
        </label>

        <div class="bbi-field">
          <label class="bbi-field-label">精细生成词指令（供副 API 润色融合角色外貌）</label>
          <BbiTextarea
            v-model="prompt"
            :rows="7"
            placeholder="描述构图、氛围、服饰/变身形态、精细英文参考词感与权重语法（建议避免宽泛 warm colors 与 split screen）…"
          />
        </div>
      </div>

      <footer class="bbi-modal-foot">
        <button
          v-if="isBuiltin && isBuiltinEdited"
          class="bbi-btn bbi-btn-sm"
          type="button"
          @click="handleReset"
        >
          恢复出厂默认
        </button>
        <button
          v-if="!isNew && !isBuiltin && preset"
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          @click="emit('delete-custom', preset.id)"
        >
          删除
        </button>
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn" type="button" @click="emit('close')">取消</button>
        <button class="bbi-btn bbi-btn-primary" type="button" @click="handleSave">保存</button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-bonus-editor {
  width: min(540px, calc(100vw - 24px));
  max-height: min(86vh, 720px);
  display: flex;
  flex-direction: column;
}
.bbi-bonus-editor__body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 0 8px;
}
.bbi-bonus-editor__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.bbi-bonus-editor__grid > .bbi-field {
  min-width: 0;
  overflow: visible;
}
.bbi-bonus-editor__grid :deep(.bbi-select-box) {
  width: 100%;
  min-width: 0;
  max-width: 100%;
}
.bbi-bonus-editor__grid :deep(.bbi-select-trigger) {
  width: 100%;
  min-width: 0;
}
@media (max-width: 440px) {
  .bbi-bonus-editor__grid {
    grid-template-columns: 1fr;
  }
}
</style>
