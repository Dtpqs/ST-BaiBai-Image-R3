<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';

export type BackupModalImportMode = 'merge' | 'replace';
export type BackupModalDupStrategy = 'overwrite' | 'skip' | 'copy';

export interface BackupSelectableItem {
  key: string;
  name: string;
  /** 1~2 个简短标签，如「自定义」「思维链」「画报媒介」 */
  badge?: string;
  /** 次级标签（可选） */
  subBadge?: string;
  /** 供快捷筛选分组用（可选） */
  group?: string;
  /** 供多维度快捷筛选（例如同时命中「自定义」与所属分类） */
  groups?: string[];
  /** 导入模式下：是否与本地存在同名/内置覆盖冲突 */
  conflict?: boolean;
  /** 默认是否勾选（缺省 true） */
  defaultChecked?: boolean;
}

export interface BackupFilterTab {
  value: string;
  label: string;
}

const props = withDefaults(
  defineProps<{
    open: boolean;
    kind: 'export' | 'import';
    title: string;
    /** 极简一行说明（可选，不写长段文字） */
    hint?: string;
    /** 切到「全量覆盖」时的单行警示文案 */
    replaceWarning?: string;
    items: BackupSelectableItem[];
    /** 可选快捷筛选标签，如 全部 / 自定义 / 已改内置 */
    filterTabs?: BackupFilterTab[];
    busy?: boolean;
    busyText?: string;
  }>(),
  {
    hint: '',
    replaceWarning: '将清空原有自定义条目后再导入，个人设置不受影响。',
    filterTabs: () => [],
    busy: false,
    busyText: '处理中…',
  },
);

const emit = defineEmits<{
  (e: 'close'): void;
  (
    e: 'confirm',
    payload: {
      selectedKeys: Set<string>;
      mode: BackupModalImportMode;
      duplicateStrategy: BackupModalDupStrategy;
    },
  ): void;
}>();

const selectedKeys = ref<Set<string>>(new Set());
const importMode = ref<BackupModalImportMode>('merge');
const duplicateStrategy = ref<BackupModalDupStrategy>('overwrite');
const activeFilter = ref<string>('all');
const searchQuery = ref('');

watch(
  () => [props.open, props.items] as const,
  ([isOpen, list]) => {
    if (!isOpen) return;
    const next = new Set<string>();
    for (const item of list) {
      if (item.defaultChecked !== false) next.add(item.key);
    }
    selectedKeys.value = next;
    importMode.value = 'merge';
    duplicateStrategy.value = 'overwrite';
    activeFilter.value = props.filterTabs[0]?.value ?? 'all';
    searchQuery.value = '';
  },
  { immediate: true },
);

const visibleItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return props.items.filter(item => {
    if (props.filterTabs.length && activeFilter.value !== 'all') {
      const hitGroup =
        item.group === activeFilter.value || Boolean(item.groups?.includes(activeFilter.value));
      if (!hitGroup) return false;
    }
    if (q) {
      const text = `${item.name} ${item.badge ?? ''} ${item.subBadge ?? ''}`.toLowerCase();
      if (!text.includes(q)) return false;
    }
    return true;
  });
});

const selectedCount = computed(() => selectedKeys.value.size);

const selectedConflictCount = computed(() => {
  if (props.kind !== 'import') return 0;
  let n = 0;
  for (const item of props.items) {
    if (item.conflict && selectedKeys.value.has(item.key)) n++;
  }
  return n;
});

function toggleKey(key: string): void {
  const next = new Set(selectedKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selectedKeys.value = next;
}

function selectAllVisible(): void {
  const next = new Set(selectedKeys.value);
  for (const item of visibleItems.value) next.add(item.key);
  selectedKeys.value = next;
}

function invertVisible(): void {
  const next = new Set(selectedKeys.value);
  for (const item of visibleItems.value) {
    if (next.has(item.key)) next.delete(item.key);
    else next.add(item.key);
  }
  selectedKeys.value = next;
}

function clearAll(): void {
  selectedKeys.value = new Set();
}

function submit(): void {
  if (props.busy || selectedKeys.value.size === 0) return;
  emit('confirm', {
    selectedKeys: new Set(selectedKeys.value),
    mode: importMode.value,
    duplicateStrategy: duplicateStrategy.value,
  });
}
</script>

<template>
  <ModalMask :open="open" @close="!busy && emit('close')">
    <div
      v-if="open"
      class="bbi-modal bsm-modal"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @click.stop
    >
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">{{ title }}</span>
        <button class="bbi-icon-mini" type="button" title="关闭" :disabled="busy" @click="emit('close')">
          <Icon name="close" />
        </button>
      </header>

      <p v-if="hint" class="bsm-hint">{{ hint }}</p>

      <!-- 导入控制区：紧凑两行（无同名冲突时自动隐藏同名策略行，保持界面零冗杂） -->
      <div v-if="kind === 'import'" class="bsm-controls">
        <div class="bsm-row">
          <span class="bsm-label">导入方式</span>
          <div class="bsm-seg" role="radiogroup" aria-label="导入方式">
            <button
              type="button"
              :class="{ 'is-on': importMode === 'merge' }"
              :disabled="busy"
              @click="importMode = 'merge'"
            >
              增量合并
            </button>
            <button
              type="button"
              :class="{ 'is-on': importMode === 'replace', 'is-warn': importMode === 'replace' }"
              :disabled="busy"
              @click="importMode = 'replace'"
            >
              全量覆盖
            </button>
          </div>
        </div>

        <p v-if="importMode === 'replace'" class="bsm-warn">{{ replaceWarning }}</p>

        <div v-else-if="selectedConflictCount > 0" class="bsm-row">
          <span class="bsm-label">同名处理（{{ selectedConflictCount }} 项）</span>
          <div class="bsm-seg" role="radiogroup" aria-label="同名处理">
            <button
              type="button"
              :class="{ 'is-on': duplicateStrategy === 'overwrite' }"
              :disabled="busy"
              @click="duplicateStrategy = 'overwrite'"
            >
              覆盖
            </button>
            <button
              type="button"
              :class="{ 'is-on': duplicateStrategy === 'skip' }"
              :disabled="busy"
              @click="duplicateStrategy = 'skip'"
            >
              跳过
            </button>
            <button
              type="button"
              :class="{ 'is-on': duplicateStrategy === 'copy' }"
              :disabled="busy"
              @click="duplicateStrategy = 'copy'"
            >
              存副本
            </button>
          </div>
        </div>
      </div>

      <slot name="extra-options" />

      <!-- 可选分组快捷筛选 -->
      <div v-if="filterTabs.length > 1" class="bsm-tabs">
        <button
          v-for="tab in filterTabs"
          :key="tab.value"
          type="button"
          class="bsm-tab"
          :class="{ 'is-on': activeFilter === tab.value }"
          @click="activeFilter = tab.value"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- 条目较多时自动提供搜索框 -->
      <div v-if="items.length > 8" class="bsm-search">
        <input
          v-model="searchQuery"
          class="bbi-input bsm-search-input"
          type="search"
          placeholder="搜索条目名称或分类…"
          :disabled="busy"
        />
      </div>

      <!-- 清单工具栏 -->
      <div class="bsm-bar">
        <span class="bsm-count">已选 {{ selectedCount }} / {{ items.length }} 项</span>
        <div class="bsm-bar-ops">
          <button type="button" class="bsm-link" :disabled="busy" @click="selectAllVisible">全选</button>
          <button type="button" class="bsm-link" :disabled="busy" @click="invertVisible">反选</button>
          <button v-if="selectedCount > 0" type="button" class="bsm-link" :disabled="busy" @click="clearAll">
            清空
          </button>
        </div>
      </div>

      <!-- 勾选清单 -->
      <ul v-if="visibleItems.length" class="bsm-list">
        <li
          v-for="item in visibleItems"
          :key="item.key"
          class="bsm-item"
          :class="{ 'is-checked': selectedKeys.has(item.key) }"
        >
          <label class="bsm-item-label">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="selectedKeys.has(item.key)"
              :disabled="busy"
              @change="toggleKey(item.key)"
            />
            <span class="bsm-item-name" :title="item.name">{{ item.name }}</span>
            <span v-if="item.badge" class="bsm-badge">{{ item.badge }}</span>
            <span v-if="item.subBadge" class="bsm-badge is-sub">{{ item.subBadge }}</span>
            <span v-if="kind === 'import' && item.conflict" class="bsm-badge is-dup">同名</span>
          </label>
        </li>
      </ul>
      <p v-else class="bsm-empty">当前分组下没有可选条目</p>

      <footer class="bbi-modal-foot">
        <span class="bbi-modal-foot-spacer"></span>
        <button class="bbi-btn" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button
          class="bbi-btn"
          :class="kind === 'import' && importMode === 'replace' ? 'bbi-btn-danger' : 'bbi-btn-primary'"
          type="button"
          :disabled="busy || selectedCount === 0"
          @click="submit"
        >
          {{
            busy
              ? busyText
              : kind === 'export'
                ? `导出所选 (${selectedCount})`
                : importMode === 'replace'
                  ? `覆盖导入 (${selectedCount})`
                  : `确认导入 (${selectedCount})`
          }}
        </button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.bsm-modal {
  width: min(468px, calc(100vw - 24px));
  max-height: min(84vh, 660px);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bsm-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}

.bsm-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bsm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.bsm-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bsm-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bsm-seg button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: inherit;
  font-size: 11.5px;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}

.bsm-seg button.is-on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 600;
}

.bsm-seg button.is-warn {
  background: var(--bbi-danger);
  color: #fff;
}

.bsm-warn {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--bbi-danger);
}

.bsm-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 98px;
  overflow-y: auto;
  padding-right: 2px;
}

.bsm-tab {
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-family: inherit;
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
}

.bsm-tab.is-on {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  font-weight: 600;
}

.bsm-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
}

.bsm-count {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}

.bsm-bar-ops {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.bsm-link {
  border: 0;
  background: transparent;
  color: var(--bbi-accent);
  font-family: inherit;
  font-size: 12px;
  padding: 0;
  cursor: pointer;
}

.bsm-link:disabled {
  opacity: 0.45;
  cursor: default;
}

.bsm-list {
  list-style: none;
  margin: 0;
  padding: 4px;
  max-height: 260px;
  overflow-y: auto;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bsm-item {
  border-radius: 6px;
  transition: background 0.12s ease;
}

.bsm-item:hover {
  background: var(--bbi-surface);
}

.bsm-item-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  cursor: pointer;
  min-width: 0;
}

.bsm-item-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12.5px;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bsm-badge {
  flex: 0 0 auto;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--bbi-ink) 7%, transparent);
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}

.bsm-badge.is-sub {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.bsm-badge.is-dup {
  background: color-mix(in srgb, var(--bbi-warning) 18%, transparent);
  color: var(--bbi-warning);
  font-weight: 600;
}

.bsm-search {
  display: flex;
}

.bsm-search-input {
  width: 100%;
  font-size: 12px;
  padding: 5px 9px;
}

.bsm-empty {
  margin: 0;
  padding: 20px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  border-radius: var(--bbi-radius-sm);
  border: 1px dashed var(--bbi-line);
}
</style>
