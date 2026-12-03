<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  BUILTIN_DIRECTOR_MODE_LABELS,
  builtinDirectorFullThinking,
  isBuiltinDirectorModeId,
  newDirectorCustomThinking,
  resolveDirectorThinkingById,
  type BuiltinDirectorModeId,
} from '@/autoTag/directorModes';
import BbiTextarea from '@/components/BbiTextarea.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { DEFAULT_NAI_V5_THINKING, ensureDirectorPresets, settings } from '@/state/settings';

/**
 * 独立 NAI 思维链编辑弹窗（内置 5 套思维链编辑 + 自定义思维链新建/编辑/删除/另存）：
 * - 内置思维链与同名内置导演模式一对一锁死绑定（只能改内容，不能解绑/换绑），打开预填完整出厂思维链文本；
 * - 自定义思维链可自由命名、修改内容，并通过设置页列表右侧的「绑定」按钮关联自定义导演模式。
 */
const props = defineProps<{
  open: boolean;
  /** 'new' 表示新建自定义思维链；其余为内置 ID 或 'dt_*'。 */
  thinkingId: string;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'saved', thinkingId: string): void;
}>();

const NL_SECTION_MACROS = [
  { token: '{{#nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在开启自然语言时保留。' },
  { token: '{{^nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在关闭自然语言时保留。' },
  { token: '{{/nl}}', desc: '条件段结尾，与 {{#nl}} 或 {{^nl}} 配对使用。' },
];

const dp = computed(() => ensureDirectorPresets());
const isCreating = computed(() => props.thinkingId === 'new');
const isBuiltin = computed(() => !isCreating.value && isBuiltinDirectorModeId(props.thinkingId));

const nameDraft = ref('');
const textDraft = ref('');
const textareaRef = ref<InstanceType<typeof BbiTextarea> | null>(null);
const confirmDeleteOpen = ref(false);

const builtinDefaultText = computed(() => {
  if (isBuiltin.value) {
    return builtinDirectorFullThinking(
      props.thinkingId as BuiltinDirectorModeId,
      DEFAULT_NAI_V5_THINKING,
    );
  }
  return builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING);
});

const modalTitle = computed(() => {
  if (isCreating.value) return '添加自定义 NAI 思维链';
  if (isBuiltin.value) {
    return `编辑 NAI 思维链 · [${BUILTIN_DIRECTOR_MODE_LABELS[props.thinkingId as BuiltinDirectorModeId]}]`;
  }
  return '编辑自定义 NAI 思维链';
});

const modeHint = computed(() => {
  if (isCreating.value) {
    return '新建一套独立的 NAI 输出前思考清单（以默认思维链为起点）。保存后，点列表右侧的「绑定」按钮即可指定给一个或多个自定义导演模式使用。';
  }
  if (isBuiltin.value) {
    const label = BUILTIN_DIRECTOR_MODE_LABELS[props.thinkingId as BuiltinDirectorModeId];
    return `已与内置导演模式 [${label}] 锁定绑定（内置模式只能修改内容，不可切换绑定）。点「恢复默认」可随时回到内置出厂思维链。`;
  }
  return '自定义 NAI 思维链文本，支持 {{#nl}}…{{/nl}} 与 {{^nl}}…{{/nl}} 条件段；可通过列表右侧「绑定」按钮关联给自定义导演模式。';
});

function syncDraftFromProps() {
  if (!props.open) return;
  const config = dp.value;
  if (isCreating.value) {
    nameDraft.value = `自定义思维链 ${config.customThinkings.length + 1}`;
    textDraft.value = builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING);
    return;
  }
  if (isBuiltinDirectorModeId(props.thinkingId)) {
    nameDraft.value = BUILTIN_DIRECTOR_MODE_LABELS[props.thinkingId];
    textDraft.value = resolveDirectorThinkingById(
      config,
      props.thinkingId,
      DEFAULT_NAI_V5_THINKING,
    );
    return;
  }
  const hit = config.customThinkings.find(t => t.id === props.thinkingId);
  nameDraft.value = hit?.name ?? '自定义思维链';
  textDraft.value = hit
    ? resolveDirectorThinkingById(config, hit.id, DEFAULT_NAI_V5_THINKING)
    : builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING);
}

watch(
  () => [props.open, props.thinkingId] as const,
  () => syncDraftFromProps(),
  { immediate: true },
);

function close() {
  emit('update:open', false);
}

function resetToDefault() {
  textDraft.value = builtinDefaultText.value;
}

function insertMacro(token: string) {
  textareaRef.value?.insertAtCursor(token);
}

function save() {
  const config = dp.value;
  const trimmed = textDraft.value.trim();

  if (isCreating.value) {
    const name = nameDraft.value.trim() || `自定义思维链 ${config.customThinkings.length + 1}`;
    const defText = builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING).trim();
    const created = newDirectorCustomThinking(name, trimmed === defText ? '' : textDraft.value);
    config.customThinkings.push(created);
    emit('saved', created.id);
    close();
    return;
  }

  if (isBuiltinDirectorModeId(props.thinkingId)) {
    const defText = builtinDirectorFullThinking(props.thinkingId, DEFAULT_NAI_V5_THINKING).trim();
    config.builtinThinkingOverrides[props.thinkingId] =
      !trimmed || trimmed === defText ? '' : textDraft.value;
    // 用户在独立思维链库保存后，清理历史旧键 prompts.naiV5Thinking 避免遮盖生效
    if (settings.autoTag.prompts.naiV5Thinking.trim()) {
      settings.autoTag.prompts.naiV5Thinking = '';
    }
    emit('saved', props.thinkingId);
    close();
    return;
  }

  const target = config.customThinkings.find(t => t.id === props.thinkingId);
  if (target) {
    target.name = nameDraft.value.trim() || '未命名思维链';
    const defText = builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING).trim();
    target.text = !trimmed || trimmed === defText ? '' : textDraft.value;
  }
  emit('saved', props.thinkingId);
  close();
}

function duplicateAsCustom() {
  const config = dp.value;
  const baseName = (nameDraft.value.trim() || '思维链') + ' 副本';
  const defText = builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING).trim();
  const trimmed = textDraft.value.trim();
  const copy = newDirectorCustomThinking(baseName, trimmed === defText ? '' : textDraft.value);
  config.customThinkings.push(copy);
  const toastr = (globalThis as Record<string, any>).toastr;
  toastr?.success?.(`已另存为自定义思维链「${copy.name}」`, 'NAI 思维链');
  emit('saved', copy.id);
  close();
}

function confirmRemoveCustom() {
  confirmDeleteOpen.value = false;
  if (isBuiltin.value || isCreating.value) return;
  const config = dp.value;
  const idx = config.customThinkings.findIndex(t => t.id === props.thinkingId);
  if (idx >= 0) config.customThinkings.splice(idx, 1);
  // 清理所有指向该已删思维链的自定义导演模式绑定（自动回落 [默认] 思维链）
  for (const [modeId, tid] of Object.entries(config.customModeThinkingBindings)) {
    if (tid === props.thinkingId) {
      delete config.customModeThinkingBindings[modeId];
    }
  }
  close();
}
</script>

<template>
  <ModalMask :open="open" @close="close">
    <div class="bbi-modal dt-edit-modal" role="dialog" aria-modal="true" :aria-label="modalTitle">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">{{ modalTitle }}</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
          <Icon name="close" />
        </button>
      </header>

      <p class="bbi-modal-label dt-hint">{{ modeHint }}</p>

      <label v-if="!isBuiltin" class="bbi-modal-field">
        <span class="bbi-modal-label">思维链名称</span>
        <input
          v-model="nameDraft"
          class="bbi-input"
          type="text"
          placeholder="如：水彩漫画思考 / 双人互动专用"
          spellcheck="false"
        />
      </label>

      <div class="dt-macro-bar">
        <span class="dt-macro-tip">点击插入宏:</span>
        <button
          v-for="mac in NL_SECTION_MACROS"
          :key="mac.token"
          class="dt-macro"
          type="button"
          :title="mac.desc"
          @click="insertMacro(mac.token)"
        >
          {{ mac.token }}
        </button>
      </div>

      <BbiTextarea
        ref="textareaRef"
        v-model="textDraft"
        class="dt-prompt-area"
        :rows="14"
        :max-rows="28"
        mono
      />

      <footer class="bbi-modal-foot dt-foot">
        <button
          v-if="!isBuiltin && !isCreating"
          class="bbi-btn dt-btn-danger"
          type="button"
          @click="confirmDeleteOpen = true"
        >
          <Icon name="trash" /> 删除
        </button>
        <button class="bbi-btn" type="button" @click="resetToDefault">
          <Icon name="refresh" /> {{ isBuiltin ? '恢复默认' : '恢复默认模板' }}
        </button>
        <button
          v-if="!isCreating"
          class="bbi-btn"
          type="button"
          title="将当前文本框内容另存为一条新的自定义思维链"
          @click="duplicateAsCustom"
        >
          <Icon name="copy" /> 另存为新思维链
        </button>
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn" type="button" @click="close">取消</button>
        <button class="bbi-btn bbi-btn-primary" type="button" @click="save">
          {{ isCreating ? '添加' : '保存' }}
        </button>
      </footer>

      <ConfirmDialog
        v-model:open="confirmDeleteOpen"
        top-layer
        title="删除自定义思维链"
        confirm-text="删除"
        confirm-icon="trash"
        tone="danger"
        @confirm="confirmRemoveCustom"
      >
        确定删除自定义思维链「{{ nameDraft || '未命名思维链' }}」吗？已绑定它的自定义导演模式会自动切回内置 [默认] 思维链。
      </ConfirmDialog>
    </div>
  </ModalMask>
</template>

<style scoped>
.dt-edit-modal {
  width: min(680px, 94vw);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dt-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}

.dt-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dt-macro-tip {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.dt-macro {
  padding: 2px 8px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: 4px;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  cursor: pointer;
}

.dt-macro:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.dt-prompt-area {
  width: 100%;
  font-size: 12px;
  line-height: 1.55;
}

.dt-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.dt-btn-danger {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.35);
}

.dt-btn-danger:hover {
  background: rgba(220, 38, 38, 0.08);
  border-color: #dc2626;
}
</style>
