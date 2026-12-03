<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  BUILTIN_DIRECTOR_MODE_HINTS,
  BUILTIN_DIRECTOR_MODE_LABELS,
  builtinDirectorFullSpec,
  isBuiltinDirectorModeId,
  newDirectorCustomMode,
  resolveDirectorModeSpec,
  type BuiltinDirectorModeId,
} from '@/autoTag/directorModes';
import BbiTextarea from '@/components/BbiTextarea.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { ensureDirectorPresets, setActiveDirectorMode, settings } from '@/state/settings';

/**
 * 导演模式编辑弹窗（内置模式编辑 / 自定义模式编辑 / 顶栏与设置页新建自定义模式共用）：
 * - 打开时文本框自动内置预填**完整拼装文本**（骨架 + 模式注入器），用户可直接微调任何一处并保存；
 * - 点「恢复默认」即把草稿重置回该模式的出厂完整文本（保存后若与内置一字不差，自动存空串回落内置）；
 * - 自定义模式支持改名、编辑完整文本、复制与删除。
 */
const props = defineProps<{
  open: boolean;
  /** 'new' 表示新建自定义模式；其余为已有导演模式 ID（'default' | 'comic' | 'momo' | 'dm_*'）。 */
  modeId: string;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'saved', modeId: string): void;
}>();

const NL_SECTION_MACROS = [
  { token: '{{#nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在开启自然语言时保留。' },
  { token: '{{^nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在关闭自然语言时保留。' },
  { token: '{{/nl}}', desc: '条件段结尾，与 {{#nl}} 或 {{^nl}} 配对使用。' },
];

const dp = computed(() => ensureDirectorPresets());
const isCreating = computed(() => props.modeId === 'new');
const isBuiltin = computed(() => !isCreating.value && isBuiltinDirectorModeId(props.modeId));

const nameDraft = ref('');
const specDraft = ref('');
const textareaRef = ref<InstanceType<typeof BbiTextarea> | null>(null);
const confirmDeleteOpen = ref(false);

const builtinDefaultText = computed(() => {
  if (isBuiltin.value) {
    return builtinDirectorFullSpec(props.modeId as BuiltinDirectorModeId, dp.value.baseSkeleton);
  }
  return builtinDirectorFullSpec('default', dp.value.baseSkeleton);
});

const modalTitle = computed(() => {
  if (isCreating.value) return '添加自定义导演模式';
  if (isBuiltin.value) {
    return `编辑导演模式 · ${BUILTIN_DIRECTOR_MODE_LABELS[props.modeId as BuiltinDirectorModeId]}`;
  }
  return '编辑自定义导演模式';
});

const modeHint = computed(() => {
  if (isCreating.value) {
    return '新建一套独立导演模式（已为你预填默认完整规范作为起点，可自由改写；保存后自动出现在顶栏切换菜单与画师串绑定列表中，不占用原有的三个内置模式）。';
  }
  if (isBuiltin.value) {
    return BUILTIN_DIRECTOR_MODE_HINTS[props.modeId as BuiltinDirectorModeId];
  }
  return '自定义导演模式的完整规范文本。支持 {{#nl}}…{{/nl}} 与 {{^nl}}…{{/nl}} 条件段；点「恢复默认模板」可重置回默认完整规范。';
});

function syncDraftFromProps() {
  if (!props.open) return;
  const config = dp.value;
  if (isCreating.value) {
    nameDraft.value = `自定义模式 ${config.customModes.length + 1}`;
    specDraft.value = builtinDirectorFullSpec('default', config.baseSkeleton);
    return;
  }
  if (isBuiltinDirectorModeId(props.modeId)) {
    nameDraft.value = BUILTIN_DIRECTOR_MODE_LABELS[props.modeId];
    specDraft.value = resolveDirectorModeSpec(config, props.modeId);
    return;
  }
  const hit = config.customModes.find(m => m.id === props.modeId);
  nameDraft.value = hit?.name ?? '自定义模式';
  specDraft.value = hit ? resolveDirectorModeSpec(config, hit.id) : builtinDirectorFullSpec('default', config.baseSkeleton);
}

watch(
  () => [props.open, props.modeId] as const,
  () => syncDraftFromProps(),
  { immediate: true },
);

function close() {
  emit('update:open', false);
}

function resetToDefault() {
  specDraft.value = builtinDefaultText.value;
}

function insertMacro(token: string) {
  textareaRef.value?.insertAtCursor(token);
}

function save() {
  const config = dp.value;
  const trimmedSpec = specDraft.value.trim();

  if (isCreating.value) {
    const name = nameDraft.value.trim() || `自定义模式 ${config.customModes.length + 1}`;
    const defText = builtinDirectorFullSpec('default', config.baseSkeleton).trim();
    const created = newDirectorCustomMode(name, trimmedSpec === defText ? '' : specDraft.value);
    config.customModes.push(created);
    setActiveDirectorMode(created.id);
    emit('saved', created.id);
    close();
    return;
  }

  if (isBuiltinDirectorModeId(props.modeId)) {
    const defText = builtinDirectorFullSpec(props.modeId, config.baseSkeleton).trim();
    // 与出厂内置完整文本一致则存空串（回落动态模组拼装，状态显示「默认」）
    config.builtinOverrides[props.modeId] =
      !trimmedSpec || trimmedSpec === defText ? '' : specDraft.value;
    emit('saved', props.modeId);
    close();
    return;
  }

  const target = config.customModes.find(m => m.id === props.modeId);
  if (target) {
    target.name = nameDraft.value.trim() || '未命名模式';
    const defText = builtinDirectorFullSpec('default', config.baseSkeleton).trim();
    target.spec = !trimmedSpec || trimmedSpec === defText ? '' : specDraft.value;
  }
  emit('saved', props.modeId);
  close();
}

function duplicateAsCustom() {
  const config = dp.value;
  const baseName = (nameDraft.value.trim() || '导演模式') + ' 副本';
  const defText = builtinDirectorFullSpec('default', config.baseSkeleton).trim();
  const trimmedSpec = specDraft.value.trim();
  const copy = newDirectorCustomMode(baseName, trimmedSpec === defText ? '' : specDraft.value);
  config.customModes.push(copy);
  // 另存为新模式时自动继承原模式当前所绑定的思维链（若原为内置漫画/嬷系模式，则副本自动绑到对应内置思维链）
  const sourceThinkingId = isBuiltinDirectorModeId(props.modeId)
    ? props.modeId
    : config.customModeThinkingBindings[props.modeId] || 'default';
  if (sourceThinkingId && sourceThinkingId !== 'default') {
    config.customModeThinkingBindings[copy.id] = sourceThinkingId;
  }
  setActiveDirectorMode(copy.id);
  const toastr = (globalThis as Record<string, any>).toastr;
  toastr?.success?.(`已另存为新模式「${copy.name}」并切换`, '导演模式');
  emit('saved', copy.id);
  close();
}

function confirmRemoveCustom() {
  confirmDeleteOpen.value = false;
  if (isBuiltin.value || isCreating.value) return;
  const config = dp.value;
  const idx = config.customModes.findIndex(m => m.id === props.modeId);
  if (idx >= 0) config.customModes.splice(idx, 1);
  if (config.activeModeId === props.modeId) {
    config.activeModeId = 'default';
  }
  // 清理该自定义模式的思维链绑定
  delete config.customModeThinkingBindings[props.modeId];
  // 清理画师串中指向该已删自定义模式的绑定
  for (const artist of settings.nai.artistPresets) {
    if (artist.boundDirectorMode === props.modeId) {
      artist.boundDirectorMode = undefined;
    }
  }
  close();
}
</script>

<template>
  <ModalMask :open="open" @close="close">
    <div class="bbi-modal dm-edit-modal" role="dialog" aria-modal="true" :aria-label="modalTitle">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">{{ modalTitle }}</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
          <Icon name="close" />
        </button>
      </header>

      <p class="bbi-modal-label dm-hint">{{ modeHint }}</p>

      <label v-if="!isBuiltin" class="bbi-modal-field">
        <span class="bbi-modal-label">模式名称</span>
        <input
          v-model="nameDraft"
          class="bbi-input"
          type="text"
          placeholder="如：去暖调对照 / 电影冷调 / 暗黑哥特"
          spellcheck="false"
        />
      </label>

      <div class="dm-macro-bar">
        <span class="dm-macro-tip">点击插入宏:</span>
        <button
          v-for="mac in NL_SECTION_MACROS"
          :key="mac.token"
          class="dm-macro"
          type="button"
          :title="mac.desc"
          @click="insertMacro(mac.token)"
        >
          {{ mac.token }}
        </button>
      </div>

      <BbiTextarea
        ref="textareaRef"
        v-model="specDraft"
        class="dm-prompt-area"
        :rows="14"
        :max-rows="28"
        mono
      />

      <footer class="bbi-modal-foot dm-foot">
        <button
          v-if="!isBuiltin && !isCreating"
          class="bbi-btn dm-btn-danger"
          type="button"
          @click="confirmDeleteOpen = true"
        >
          <Icon name="trash" /> 删除模式
        </button>
        <button class="bbi-btn" type="button" @click="resetToDefault">
          <Icon name="refresh" /> {{ isBuiltin ? '恢复默认' : '恢复默认模板' }}
        </button>
        <button
          v-if="!isCreating"
          class="bbi-btn"
          type="button"
          title="将当前文本框内容另存为一个新的自定义导演模式"
          @click="duplicateAsCustom"
        >
          <Icon name="copy" /> 另存为新模式
        </button>
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn" type="button" @click="close">取消</button>
        <button class="bbi-btn bbi-btn-primary" type="button" @click="save">
          {{ isCreating ? '添加并启用' : '保存' }}
        </button>
      </footer>

      <ConfirmDialog
        v-model:open="confirmDeleteOpen"
        top-layer
        title="删除自定义导演模式"
        confirm-text="删除"
        confirm-icon="trash"
        tone="danger"
        @confirm="confirmRemoveCustom"
      >
        确定删除导演模式「{{ nameDraft || '未命名模式' }}」吗？绑定了该模式的画师串会自动恢复为不绑定。
      </ConfirmDialog>
    </div>
  </ModalMask>
</template>

<style scoped>
.dm-edit-modal {
  max-width: 720px;
}

.dm-hint {
  line-height: 1.6;
  margin: 0;
}

.dm-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dm-macro-tip {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  margin-right: 2px;
}

.dm-macro {
  padding: 3px 9px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}

.dm-macro:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.dm-prompt-area {
  line-height: 1.6;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

.dm-foot {
  flex-wrap: wrap;
  align-items: center;
}

.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}

.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 14px;
}

.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

.dm-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}

.dm-btn-danger:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}
</style>
