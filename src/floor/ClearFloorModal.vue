<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import type { ClearFloorSelection, FloorClearSummary } from '@/floor/clearFloor';

const props = defineProps<{
  floor: number;
  summary: FloorClearSummary;
  initialDeleteFiles: boolean;
  initialSkipFavorites: boolean;
  busy?: boolean;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (
    e: 'confirm',
    payload: {
      selection: ClearFloorSelection;
      deleteFiles: boolean;
      skipFavorites: boolean;
      hasSelectableFiles: boolean;
    },
  ): void;
  (e: 'close'): void;
}>();

const open = ref(false);
onMounted(() => {
  requestAnimationFrame(() => {
    open.value = true;
  });
  document.addEventListener('keydown', onKeydown, true);
});
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown, true);
});

const clearStory = ref(props.summary.hasStory);
const clearBonus = ref(props.summary.hasBonus);
const clearProp = ref(props.summary.hasProp);

const deleteFiles = ref(props.initialDeleteFiles);
const skipFavorites = ref(props.initialSkipFavorites);

const selectedCount = computed(
  () =>
    (props.summary.hasStory && clearStory.value ? 1 : 0) +
    (props.summary.hasBonus && clearBonus.value ? 1 : 0) +
    (props.summary.hasProp && clearProp.value ? 1 : 0),
);

const selectedTagTotal = computed(
  () =>
    (clearStory.value ? props.summary.storyTagCount : 0) +
    (clearBonus.value ? props.summary.bonusTagCount : 0) +
    (clearProp.value ? props.summary.propTagCount : 0),
);

const selectedImages = computed(() => {
  const map = new Map<string, boolean>();
  if (clearStory.value) {
    for (const item of props.summary.storyImages) map.set(item.path, item.favorited);
  }
  if (clearBonus.value) {
    for (const item of props.summary.bonusImages) map.set(item.path, item.favorited);
  }
  if (clearProp.value) {
    for (const item of props.summary.propImages) map.set(item.path, item.favorited);
  }
  return map;
});

const selectedImageCount = computed(() => selectedImages.value.size);
const selectedFavoriteCount = computed(() => {
  let n = 0;
  for (const fav of selectedImages.value.values()) {
    if (fav) n += 1;
  }
  return n;
});
const willDeleteFileCount = computed(() => {
  if (!deleteFiles.value) return 0;
  return skipFavorites.value
    ? Math.max(0, selectedImageCount.value - selectedFavoriteCount.value)
    : selectedImageCount.value;
});
const willSkipFavoriteCount = computed(() =>
  deleteFiles.value && skipFavorites.value ? selectedFavoriteCount.value : 0,
);

const canConfirm = computed(() => !props.busy && selectedCount.value > 0);

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !props.busy) {
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  }
}

function submit(): void {
  if (!canConfirm.value) return;
  emit('confirm', {
    selection: {
      story: props.summary.hasStory && clearStory.value,
      bonus: props.summary.hasBonus && clearBonus.value,
      prop: props.summary.hasProp && clearProp.value,
    },
    deleteFiles: selectedImageCount.value > 0 ? deleteFiles.value : false,
    skipFavorites: skipFavorites.value,
    hasSelectableFiles: selectedImageCount.value > 0,
  });
}
</script>

<template>
  <ModalMask :open="open && !closing" top-layer @close="!busy && emit('close')">
    <div
      class="bbi-modal bbi-cf-modal"
      role="dialog"
      aria-modal="true"
      :aria-label="`清除第 ${floor} 楼图片与模块`"
      @click.stop
    >
      <header class="bbi-modal-head">
        <div class="bbi-cf-head-title">
          <Icon name="broom" :size="15" class="bbi-cf-head-ico" />
          <span class="bbi-modal-title">清除第 {{ floor }} 楼图片与模块</span>
        </div>
        <button
          class="bbi-icon-mini"
          type="button"
          title="关闭"
          aria-label="关闭"
          :disabled="busy"
          @click="emit('close')"
        >
          <Icon name="close" />
        </button>
      </header>

      <div class="bbi-cf-body">
        <p class="bbi-cf-lead">
          仅移除所选模块的标签与楼层绑定记录，正文文字和其他插件卡片不会受影响。
        </p>

        <!-- 模块勾选区（仅显示本楼实际存在的类别） -->
        <div class="bbi-cf-group" role="group" aria-label="选择要清除的模块">
          <label v-if="summary.hasStory" class="bbi-cf-item" :class="{ 'is-on': clearStory }">
            <input v-model="clearStory" type="checkbox" class="bbi-checkbox" :disabled="busy" />
            <span class="bbi-cf-item-ico"><Icon name="generate" :size="14" /></span>
            <span class="bbi-cf-item-copy">
              <span class="bbi-cf-item-name">正文插图</span>
              <span class="bbi-cf-item-sub">
                {{ summary.storyTagCount }} 个模块 · {{ summary.storyImages.length }} 张库内图
              </span>
            </span>
          </label>

          <label v-if="summary.hasBonus" class="bbi-cf-item" :class="{ 'is-on': clearBonus }">
            <input v-model="clearBonus" type="checkbox" class="bbi-checkbox" :disabled="busy" />
            <span class="bbi-cf-item-ico"><Icon name="gift" :size="14" /></span>
            <span class="bbi-cf-item-copy">
              <span class="bbi-cf-item-name">画集特典盲盒</span>
              <span class="bbi-cf-item-sub">
                {{ summary.bonusTagCount }} 个模块 · {{ summary.bonusImages.length }} 张库内图
              </span>
            </span>
          </label>

          <label v-if="summary.hasProp" class="bbi-cf-item" :class="{ 'is-on': clearProp }">
            <input v-model="clearProp" type="checkbox" class="bbi-checkbox" :disabled="busy" />
            <span class="bbi-cf-item-ico"><Icon name="card-shell" :size="14" /></span>
            <span class="bbi-cf-item-copy">
              <span class="bbi-cf-item-name">剧情道具卡</span>
              <span class="bbi-cf-item-sub">
                {{ summary.propTagCount }} 个模块 · {{ summary.propImages.length }} 张库内图
              </span>
            </span>
          </label>
        </div>

        <!-- 库内图片同步删除选项（默认不勾选，确认后记住设置，默认跳过已收藏） -->
        <div class="bbi-cf-files-box" :class="{ 'is-danger': deleteFiles && selectedImageCount > 0 }">
          <label class="bbi-cf-check-row" :class="{ 'is-disabled': selectedImageCount === 0 }">
            <input
              v-model="deleteFiles"
              type="checkbox"
              class="bbi-checkbox"
              :disabled="busy || selectedImageCount === 0"
            />
            <span class="bbi-cf-check-copy">
              <span class="bbi-cf-check-title">同时删除库内对应的图片文件</span>
              <span class="bbi-cf-check-sub">
                {{
                  selectedImageCount > 0
                    ? `所选模块共关联 ${selectedImageCount} 张库内图（操作后将记住此勾选习惯）`
                    : '所选模块暂无已生成的库内图片文件'
                }}
              </span>
            </span>
          </label>

          <div v-if="deleteFiles && selectedImageCount > 0" class="bbi-cf-sub-opts">
            <label class="bbi-cf-sub-row">
              <input v-model="skipFavorites" type="checkbox" class="bbi-checkbox" :disabled="busy" />
              <span>跳过已收藏的图片{{ selectedFavoriteCount > 0 ? `（当前 ${selectedFavoriteCount} 张）` : '' }}</span>
            </label>
            <p class="bbi-cf-summary-hint" :class="{ 'is-warn': !skipFavorites && selectedFavoriteCount > 0 }">
              <template v-if="willDeleteFileCount > 0">
                将删除 {{ willDeleteFileCount }} 张库内图片<template v-if="willSkipFavoriteCount > 0">，自动保留 {{ willSkipFavoriteCount }} 张已收藏</template><template v-else-if="!skipFavorites && selectedFavoriteCount > 0">（含 {{ selectedFavoriteCount }} 张已收藏，删除后不可恢复）</template>。
              </template>
              <template v-else>
                关联的 {{ selectedFavoriteCount }} 张图片均为已收藏，本次仅清除楼层模块、不会删图。
              </template>
            </p>
          </div>
        </div>
      </div>

      <footer class="bbi-modal-foot bbi-cf-foot">
        <span class="bbi-cf-foot-stat">
          {{ selectedTagTotal > 0 ? `清除 ${selectedTagTotal} 个模块` : '清理残留记录' }}
        </span>
        <span class="bbi-modal-foot-spacer" />
        <button class="bbi-btn bbi-btn-sm" type="button" :disabled="busy" @click="emit('close')">
          取消
        </button>
        <button
          class="bbi-btn bbi-btn-sm bbi-cf-confirm-btn"
          type="button"
          :disabled="!canConfirm"
          @click="submit"
        >
          {{ busy ? '清除中…' : '确认清除' }}
        </button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-cf-modal {
  width: min(420px, calc(100vw - 24px));
  max-height: min(86dvh, 620px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bbi-cf-head-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.bbi-cf-head-ico {
  color: var(--bbi-danger, #d9534f);
  flex-shrink: 0;
}

.bbi-cf-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 2px 2px 4px;
  overflow-y: auto;
}

.bbi-cf-lead {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--bbi-ink-muted);
}

.bbi-cf-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bbi-cf-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2, var(--bbi-surface));
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.bbi-cf-item.is-on {
  border-color: var(--bbi-accent-soft, rgba(110, 145, 220, 0.45));
  background: color-mix(in srgb, var(--bbi-accent) 7%, var(--bbi-surface));
}

.bbi-cf-item-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--bbi-surface-dim, rgba(128, 128, 128, 0.1));
  color: var(--bbi-ink);
  flex-shrink: 0;
}

.bbi-cf-item-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.bbi-cf-item-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-cf-item-sub {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.bbi-cf-files-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px dashed var(--bbi-line-strong);
  background: var(--bbi-surface-2, var(--bbi-surface));
  transition: border-color 140ms ease, background 140ms ease;
}

.bbi-cf-files-box.is-danger {
  border-style: solid;
  border-color: color-mix(in srgb, var(--bbi-danger, #d9534f) 46%, transparent);
  background: color-mix(in srgb, var(--bbi-danger, #d9534f) 6%, var(--bbi-surface));
}

.bbi-cf-check-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  cursor: pointer;
}

.bbi-cf-check-row.is-disabled {
  opacity: 0.58;
  cursor: not-allowed;
}

.bbi-cf-check-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.bbi-cf-check-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-cf-check-sub {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--bbi-ink-muted);
}

.bbi-cf-sub-opts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 7px;
  margin-left: 24px;
  border-top: 1px solid var(--bbi-line);
}

.bbi-cf-sub-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--bbi-ink);
  cursor: pointer;
}

.bbi-cf-summary-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--bbi-ink-muted);
}

.bbi-cf-summary-hint.is-warn {
  color: var(--bbi-danger, #d9534f);
  font-weight: 500;
}

.bbi-cf-foot {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bbi-cf-foot-stat {
  margin-right: auto;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}

.bbi-cf-confirm-btn {
  border-color: var(--bbi-danger, #c94742);
  background: var(--bbi-danger, #c94742);
  color: #ffffff;
  font-weight: 600;
}

.bbi-cf-confirm-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}

.bbi-cf-confirm-btn:disabled {
  opacity: 0.45;
}
</style>
