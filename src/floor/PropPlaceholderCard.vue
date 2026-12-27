<script setup lang="ts">
import { computed, ref } from 'vue';

import { propCardSummaryTitle, type PropCardMeta } from '@/autoTag/immersiveDirector';
import { requestFloorPropMedia } from '@/autoTag/runner';
import Icon from '@/components/Icon.vue';
import { isCollapsed, setCollapsed } from '@/floor/collapseState';
import { hydrateMessage } from '@/floor/hydrate';
import PropCardShell from '@/floor/PropCardShell.vue';
import { isPropPlanning } from '@/floor/propPlanState';
import { getContext } from '@/st/context';
import { replacePropPlaceholderAt } from '@/st/imageTagRegex';
import { applyMessageText } from '@/st/messageEdit';
import { settings } from '@/state/settings';

const props = defineProps<{
  prop: PropCardMeta;
  scene: string;
  messageId: number;
  swipeId: number;
  propIndex: number;
  chatId: string;
}>();

const removing = ref(false);
const collapseKey = computed(
  () => `prop|${props.chatId}|${props.messageId}|${props.swipeId}|${props.propIndex}`,
);
const collapsed = computed<boolean>({
  get: () => isCollapsed(collapseKey.value, settings.ui.autoCollapseImages),
  set: value => setCollapsed(collapseKey.value, value),
});

const planning = computed(() => isPropPlanning(props.chatId, props.messageId, props.swipeId));
const summaryTitle = computed(() => propCardSummaryTitle(props.prop));

async function triggerPairMedia(): Promise<void> {
  if (planning.value || removing.value) return;
  await requestFloorPropMedia(props.messageId, {
    propIndex: props.propIndex,
    manual: true,
  });
}

async function removePlaceholder(): Promise<void> {
  if (planning.value || removing.value) return;
  const ctx = getContext();
  const message = ctx?.chat?.[props.messageId];
  const chatId = ctx?.getCurrentChatId?.() ?? '';
  if (!ctx || !message || !chatId) return;
  removing.value = true;
  try {
    const swipeId = Array.isArray(message.swipes) ? (message.swipe_id ?? 0) : null;
    const res = await applyMessageText(
      props.messageId,
      currentText => replacePropPlaceholderAt(currentText, props.propIndex, ''),
      chatId,
      swipeId,
      message,
    );
    if (res === 'saved') {
      hydrateMessage(props.messageId, ctx);
    }
  } finally {
    removing.value = false;
  }
}
</script>

<template>
  <div class="bbi-figure bbi-figure--prop-placeholder">
    <button
      v-if="collapsed"
      class="bbi-figure__bar"
      type="button"
      title="展开剧情道具卡"
      @click="collapsed = false"
    >
      <span v-if="planning" class="bbi-figure__bar-spin" aria-hidden="true" />
      <Icon v-else name="card-shell" :size="14" class="bbi-figure__bar-icon" />
      <span class="bbi-figure__bar-text">
        {{ planning ? `道具卡配图中 · ${summaryTitle}` : `${summaryTitle}（待配图）` }}
      </span>
      <Icon name="chevron" :size="13" class="bbi-figure__bar-chevron" />
    </button>

    <div class="bbi-figure__collapse" :data-collapsed="collapsed ? '1' : ''">
      <div class="bbi-figure__collapse-inner">
        <PropCardShell :prop="props.prop">
          <div class="bbi-prop-placeholder-stage" :class="{ 'is-busy': planning }">
            <div v-if="planning" class="bbi-figure__skeleton" />
            <div v-if="planning" class="bbi-prop-placeholder-busy">
              <span class="bbi-figure__bar-spin" aria-hidden="true" />
              <span>正在为剧情道具卡构思配图…</span>
            </div>
            <div v-else class="bbi-prop-placeholder-idle">
              <div class="bbi-prop-placeholder-badge">
                <Icon name="card-shell" :size="14" />
                <span>道具卡已就位 · 待配图</span>
              </div>
              <p v-if="props.scene" class="bbi-prop-placeholder-scene">{{ props.scene }}</p>
              <div class="bbi-prop-placeholder-actions">
                <button
                  type="button"
                  class="bbi-prop-placeholder-btn is-primary"
                  :disabled="removing"
                  @click="triggerPairMedia"
                >
                  <Icon name="sparkles" :size="13" />
                  <span>为道具卡配图</span>
                </button>
                <button
                  type="button"
                  class="bbi-prop-placeholder-btn"
                  :disabled="removing"
                  title="移除此占位卡（不影响正文）"
                  @click="removePlaceholder"
                >
                  <span>移除</span>
                </button>
              </div>
            </div>
          </div>
        </PropCardShell>
      </div>
    </div>
  </div>
</template>
