<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { Orientation } from '@/backends/size';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { activeOrientationLock } from '@/state/settings';
import { containsTagMarkup, type ImageTagContent } from '@/st/imageTagRegex';

/**
 * 划线生图 · Tag 预览与即时 AI 修改弹窗。
 *
 * 当设置中未勾选「生成 tag 后立即生图」时打开本弹窗：
 * 1. 先向副/主 API 请求针对划选段落的生图 tag 草稿（此时 0 生图额度消耗）；
 * 2. 用户可直接查看并手改生成的每张卡片（tag / nl / negative / size / characters[]）；
 * 3. 若不满意，可在上方输入框写自然语言要求（如「改成第一人称俯视特写」「加一个角落 Q 版小人吐槽」），
 *    点「按要求让 AI 重生」反复调整，也可以现场切换张数（1～4 张）；
 * 4. 满意后可选「确认插入并生图」或「仅插入 Tag（暂不出图）」，不确定时直接点「取消」即可零消耗退出。
 */

const props = defineProps<{
  floor: number;
  selectedText: string;
  drafts: ImageTagContent[];
  imageCount: number;
  generatingTags: boolean;
  committing: boolean;
  configured: boolean;
  errorText?: string;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (e: 'regenerate', payload: { count: number; instruction: string; currentDrafts: ImageTagContent[] }): void;
  (e: 'cancel-generate'): void;
  (e: 'commit', payload: { contents: ImageTagContent[]; triggerGenerate: boolean }): void;
  (e: 'close'): void;
  (e: 'minimize'): void;
}>();

const open = ref(false);
const activeIndex = ref(0);
const countLocal = ref(Math.min(4, Math.max(1, props.imageCount || 1)));
const instruction = ref('');

interface EditableCard {
  tag: string;
  nl: string;
  negative: string;
  size: Orientation;
  characters: ImageCharacterPrompt[];
}

function cloneCards(source: ImageTagContent[]): EditableCard[] {
  return source.map(item => ({
    tag: item.tag,
    nl: item.nl,
    negative: item.negative,
    size: item.size,
    characters: item.characters.map(c => ({ ...c })),
  }));
}

const localCards = ref<EditableCard[]>(cloneCards(props.drafts));

watch(
  () => props.drafts,
  next => {
    localCards.value = cloneCards(next);
    if (activeIndex.value >= localCards.value.length) {
      activeIndex.value = Math.max(0, localCards.value.length - 1);
    }
  },
  { deep: true },
);

watch(
  () => props.imageCount,
  val => {
    countLocal.value = Math.min(4, Math.max(1, val || 1));
  },
);

watch(
  () => props.closing,
  val => {
    open.value = !val;
  },
);

const lockedSize = computed<Orientation | null>(() => {
  const lock = activeOrientationLock();
  return lock === 'auto' ? null : lock;
});

function oneLine(text: string): string {
  return text.trim().replace(/[\r\n]+/g, ' ');
}

const normalizedContents = computed<ImageTagContent[]>(() =>
  localCards.value.map(card => ({
    tag: oneLine(card.tag),
    nl: oneLine(card.nl),
    negative: oneLine(card.negative),
    characters: card.characters
      .map(c => ({
        name: oneLine(c.name),
        tag: oneLine(c.tag),
        nl: oneLine(c.nl),
      }))
      .filter(c => c.name && c.tag),
    size: lockedSize.value ?? card.size,
  })),
);

const currentCard = computed<EditableCard | null>(() => localCards.value[activeIndex.value] ?? null);

const validationError = computed<string>(() => {
  if (!normalizedContents.value.length) return '';
  for (let i = 0; i < normalizedContents.value.length; i += 1) {
    const item = normalizedContents.value[i];
    const prefix = normalizedContents.value.length > 1 ? `第 ${i + 1} 张：` : '';
    if (!item.tag) return `${prefix}画面 tag 不能为空`;
    const checks: Array<[string, string]> = [
      ['画面 tag', item.tag],
      ['自然语言', item.nl],
      ['负面提示词', item.negative],
    ];
    for (const ch of item.characters) {
      checks.push([`角色「${ch.name}」`, `${ch.name} ${ch.tag} ${ch.nl}`]);
    }
    for (const [label, val] of checks) {
      if (val && containsTagMarkup(val)) {
        return `${prefix}${label}不能包含 <bbi_image> 等内部子标签`;
      }
    }
  }
  return '';
});

const canCommit = computed(
  () =>
    !props.generatingTags &&
    !props.committing &&
    normalizedContents.value.length > 0 &&
    !validationError.value,
);

const excerptPreview = computed(() => {
  const clean = props.selectedText.trim().replace(/\s+/g, ' ');
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
});

function addCharacter(): void {
  const card = currentCard.value;
  if (!card) return;
  card.characters.push({ name: '', tag: '', nl: '' });
}

function removeCharacter(idx: number): void {
  const card = currentCard.value;
  if (!card) return;
  card.characters.splice(idx, 1);
}

function setCount(n: number): void {
  countLocal.value = Math.min(4, Math.max(1, n));
}

function triggerRegenerate(): void {
  if (props.generatingTags || props.committing) return;
  emit('regenerate', {
    count: countLocal.value,
    instruction: instruction.value.trim(),
    currentDrafts: normalizedContents.value,
  });
}

function commit(triggerGenerate: boolean): void {
  if (!canCommit.value) return;
  if (triggerGenerate && !props.configured) return;
  emit('commit', {
    contents: normalizedContents.value,
    triggerGenerate,
  });
}

function requestMinimize(): void {
  if (props.committing) return;
  emit('minimize');
}

function requestClose(): void {
  if (props.committing) return;
  emit('close');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || props.closing) return;
  event.stopPropagation();
  requestMinimize();
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown, true);
  requestAnimationFrame(() => {
    open.value = true;
  });
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <ModalMask :open="open" top-layer @close="requestMinimize">
    <div
      class="bbi-modal sdm-modal"
      role="dialog"
      aria-modal="true"
      aria-label="划线精准生图与提示词修改"
    >
      <header class="bbi-modal-head">
        <div class="sdm-title-wrap">
          <span class="bbi-modal-title">划线生图 · 预览与修改</span>
          <span class="sdm-floor-pill">第 {{ floor }} 楼 · 当前 0 生图消耗</span>
        </div>
        <button class="bbi-icon-mini" type="button" title="收起预览，后台继续请求" aria-label="收起预览" :disabled="committing" @click="requestMinimize">
          <Icon name="close" />
        </button>
      </header>

      <!-- 划选原文摘录 -->
      <div class="sdm-excerpt-box">
        <span class="sdm-excerpt-label">划选片段</span>
        <p class="sdm-excerpt-text">“{{ excerptPreview }}”</p>
      </div>

      <!-- AI 交互修改与张数控制栏 -->
      <div class="sdm-ai-panel">
        <div class="sdm-count-row">
          <span class="sdm-sec-label">生成张数</span>
          <div class="sdm-count-pills" role="group" aria-label="划线生图张数">
            <button
              v-for="n in [1, 2, 3, 4]"
              :key="n"
              class="sdm-count-btn"
              :class="{ 'is-on': countLocal === n }"
              type="button"
              :disabled="generatingTags || committing"
              @click="setCount(n)"
            >
              {{ n }} 张
            </button>
          </div>
          <span class="sdm-zero-tip">仅生成/修改 Tag，不扣生图额度</span>
        </div>

        <div class="sdm-instruct-row">
          <input
            v-model="instruction"
            class="bbi-input sdm-instruct-input"
            type="text"
            :disabled="generatingTags || committing"
            placeholder="输入要求让 AI 调整或重生成（如：换成第一人称 POV 俯视 / 特写锁骨与手腕 / 加 Q 版内心吐槽）"
            @keydown.enter.prevent="triggerRegenerate"
          />
          <button
            v-if="!generatingTags"
            class="bbi-btn bbi-btn-primary bbi-btn-sm"
            type="button"
            :disabled="committing"
            @click="triggerRegenerate"
          >
            <Icon name="sparkles" />
            {{ localCards.length ? (instruction.trim() ? '按要求修改' : '重新生成 Tag') : '生成 Tag' }}
          </button>
          <button
            v-else
            class="bbi-btn bbi-btn-sm"
            type="button"
            @click="emit('cancel-generate')"
          >
            取消请求
          </button>
        </div>
      </div>

      <!-- 加载中 / 错误状态 -->
      <div v-if="generatingTags" class="sdm-loading-box">
        <span class="sdm-spin" />
        <span>AI 正在围绕划选文字构思提示词（{{ countLocal }} 张）…</span>
      </div>

      <p v-if="errorText" class="sdm-error-banner">
        {{ errorText }}
      </p>

      <!-- 多张分镜切换标签 + 结构化提示词编辑器 -->
      <template v-if="currentCard">
        <div v-if="localCards.length > 1" class="sdm-tabs" role="tablist">
          <button
            v-for="(_, idx) in localCards"
            :key="idx"
            class="sdm-tab"
            :class="{ 'is-active': activeIndex === idx }"
            type="button"
            role="tab"
            :aria-selected="activeIndex === idx"
            @click="activeIndex = idx"
          >
            画面 {{ idx + 1 }}
          </button>
        </div>

        <div class="sdm-editor-body">
          <div class="bbi-modal-field">
            <span class="bbi-modal-label">画面 tag（Base Prompt，英文逗号分隔）</span>
            <BbiTextarea
              v-model="currentCard.tag"
              class="sdm-prompt-area"
              :rows="3"
              :max-rows="10"
              mono
              placeholder="1girl, close-up, moonlight..."
            />
          </div>

          <div class="bbi-modal-field">
            <span class="bbi-modal-label">自然语言（Base NL，可留空）</span>
            <BbiTextarea
              v-model="currentCard.nl"
              class="sdm-prompt-area"
              :rows="2"
              :max-rows="8"
              placeholder="An intimate close-up in a moonlit room..."
            />
          </div>

          <div class="sdm-inline-row">
            <div class="bbi-modal-field sdm-size-field">
              <span class="bbi-modal-label">画幅方向</span>
              <div class="bbi-segmented" role="tablist">
                <button
                  class="bbi-seg"
                  :class="{ 'is-on': (lockedSize ?? currentCard.size) === 'portrait' }"
                  type="button"
                  :disabled="!!lockedSize"
                  @click="currentCard.size = 'portrait'"
                >
                  竖屏
                </button>
                <button
                  class="bbi-seg"
                  :class="{ 'is-on': (lockedSize ?? currentCard.size) === 'landscape' }"
                  type="button"
                  :disabled="!!lockedSize"
                  @click="currentCard.size = 'landscape'"
                >
                  横屏
                </button>
              </div>
            </div>

            <div class="bbi-modal-field sdm-neg-field">
              <span class="bbi-modal-label">附加负面词（可选，ComfyUI 动态负面用）</span>
              <input
                v-model="currentCard.negative"
                class="bbi-input"
                type="text"
                placeholder="可留空"
              />
            </div>
          </div>

          <div class="bbi-modal-field">
            <span class="bbi-modal-label">角色提示词（Character Prompts，NAI 4.5/V5 多角色隔离）</span>
            <div v-for="(ch, cIdx) in currentCard.characters" :key="cIdx" class="sdm-char-row">
              <input
                v-model="ch.name"
                class="bbi-input sdm-char-name"
                type="text"
                placeholder="角色名"
              />
              <input
                v-model="ch.tag"
                class="bbi-input sdm-char-tag"
                type="text"
                placeholder="角色 tag（如 boy, silver hair...）"
              />
              <input
                v-model="ch.nl"
                class="bbi-input sdm-char-nl"
                type="text"
                placeholder="角色英文描述（可空）"
              />
              <button
                class="bbi-icon-mini"
                type="button"
                title="移除角色"
                @click="removeCharacter(cIdx)"
              >
                <Icon name="trash" />
              </button>
            </div>
            <button class="bbi-btn bbi-btn-sm sdm-char-add" type="button" @click="addCharacter">
              <Icon name="plus" /> 添加角色块
            </button>
          </div>
        </div>
      </template>

      <p v-if="validationError" class="sdm-error-text">{{ validationError }}</p>

      <footer class="bbi-modal-foot sdm-foot">
        <button class="bbi-btn" type="button" :disabled="committing" @click="requestClose">
          取消（不生图）
        </button>
        <span class="bbi-modal-foot-spacer"></span>
        <button
          class="bbi-btn"
          type="button"
          :disabled="!canCommit"
          title="只把提示词卡片插入对应段落下方，暂不调用生图接口（0 生图消耗）"
          @click="commit(false)"
        >
          仅插入 Tag
        </button>
        <button
          class="bbi-btn bbi-btn-primary"
          type="button"
          :disabled="!canCommit || !configured"
          :title="configured ? '把提示词插入对应段落下方并立即调用生图渠道出图' : '请先在「渠道」页完成生图配置'"
          @click="commit(true)"
        >
          <Icon name="palette" /> 确认并立即生图
        </button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.sdm-modal {
  max-width: 720px;
}

.sdm-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sdm-floor-pill {
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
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

.sdm-excerpt-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 11px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  border-left: 3px solid var(--bbi-accent);
}

.sdm-excerpt-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--bbi-ink-muted);
}

.sdm-excerpt-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--bbi-ink-soft);
  word-break: break-word;
}

.sdm-ai-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.sdm-count-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sdm-sec-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
}

.sdm-count-pills {
  display: inline-flex;
  gap: 4px;
}

.sdm-count-btn {
  padding: 3px 10px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
  transition: all var(--bbi-dur) var(--bbi-ease);
}

.sdm-count-btn.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.sdm-zero-tip {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.sdm-instruct-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.sdm-instruct-input {
  flex: 1 1 240px;
  min-width: 0;
  font-size: 12.5px;
}

.sdm-loading-box {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 14px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 13px;
}

.sdm-spin {
  width: 14px;
  height: 14px;
  border: 2px solid var(--bbi-line-strong);
  border-top-color: var(--bbi-accent);
  border-radius: 50%;
  animation: sdm-spin 0.7s linear infinite;
}

@keyframes sdm-spin {
  to {
    transform: rotate(360deg);
  }
}

.sdm-error-banner {
  margin: 0;
  padding: 8px 11px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-danger-soft);
  color: var(--bbi-danger);
  font-size: 12.5px;
  line-height: 1.55;
}

.sdm-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--bbi-line);
  padding-bottom: 6px;
}

.sdm-tab {
  padding: 4px 12px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
}

.sdm-tab.is-active {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}

.sdm-editor-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sdm-prompt-area {
  line-height: 1.55;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.sdm-inline-row {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  flex-wrap: wrap;
}

.sdm-size-field {
  flex: 0 0 auto;
}

.sdm-neg-field {
  flex: 1 1 220px;
  min-width: 0;
}

.sdm-char-row {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 6px;
}

.sdm-char-name {
  flex: 0 0 92px;
  min-width: 0;
}

.sdm-char-tag,
.sdm-char-nl {
  flex: 1 1 0;
  min-width: 0;
}

.sdm-char-add {
  align-self: flex-start;
  margin-top: 8px;
}

.sdm-error-text {
  margin: 0;
  font-size: 12px;
  color: var(--bbi-danger);
}

.sdm-foot {
  flex-wrap: wrap;
  gap: 8px;
}

.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}

@media (max-width: 560px) {
  .sdm-char-row {
    flex-wrap: wrap;
  }
  .sdm-char-name,
  .sdm-char-tag,
  .sdm-char-nl {
    flex: 1 1 100%;
  }
  .sdm-zero-tip {
    margin-left: 0;
    width: 100%;
  }
}
</style>
