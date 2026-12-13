<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { getContext } from '@/st/context';
import {
  ARTIST_PREVIEW_FOLDER,
  CHAR_PORTRAIT_FOLDER,
  listUserImageFolders,
  listUserImages,
} from '@/st/images';
import { computed, ref, watch } from 'vue';

/**
 * 从柏宝绘图库挑选一张图片作为角色封面公式照。
 * 与图库页保持同一目录过滤口径（排除画师串预览与角色定妆照），按需加载不拖慢角色页。
 */

const FOLDER_PREFIX = '柏宝绘_';
const PAGE_STEP = 36;

interface PickerImage {
  key: string;
  src: string;
  groupName: string;
}

interface PickerGroup {
  folder: string;
  name: string;
  images: PickerImage[];
}

const props = defineProps<{
  open: boolean;
  /** 优先排在最前并默认高亮的角色名（通常是当前正在编辑的角色名）。 */
  preferName?: string;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'select', src: string): void;
}>();

const loading = ref(false);
const error = ref('');
const groups = ref<PickerGroup[]>([]);
const activeFolder = ref('');
const query = ref('');
const visibleCount = ref(PAGE_STEP);

function close() {
  emit('update:open', false);
}

function imageSrc(folder: string, file: string): string {
  return `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const folders = (await listUserImageFolders()).filter(
      folder =>
        folder.startsWith(FOLDER_PREFIX) &&
        folder !== ARTIST_PREVIEW_FOLDER &&
        folder !== CHAR_PORTRAIT_FOLDER,
    );
    const settled = await Promise.allSettled(
      folders.map(async folder => ({ folder, files: await listUserImages(folder) })),
    );
    const next: PickerGroup[] = [];
    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      const { folder, files } = result.value;
      if (!files.length) continue;
      const name = folder.slice(FOLDER_PREFIX.length) || '未命名角色';
      next.push({
        folder,
        name,
        images: files.map(file => ({
          key: `user/images/${folder}/${file}`,
          src: imageSrc(folder, file),
          groupName: name,
        })),
      });
    }

    const prefer = (props.preferName ?? '').trim().toLowerCase();
    const currentChatChar = (getContext()?.name2 ?? '').trim().toLowerCase();
    const collator = new Intl.Collator('zh-Hans-CN');
    next.sort((a, b) => {
      const aScore = a.name.toLowerCase() === prefer ? 2 : a.name.toLowerCase() === currentChatChar ? 1 : 0;
      const bScore = b.name.toLowerCase() === prefer ? 2 : b.name.toLowerCase() === currentChatChar ? 1 : 0;
      return bScore - aScore || collator.compare(a.name, b.name);
    });
    groups.value = next;

    // 默认优先选中名字匹配的分组，没有则展示全部分组
    const matched = prefer ? next.find(g => g.name.toLowerCase() === prefer) : undefined;
    activeFolder.value = matched ? matched.folder : '';
    visibleCount.value = PAGE_STEP;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  open => {
    if (open) {
      query.value = '';
      visibleCount.value = PAGE_STEP;
      void load();
    }
  },
);

watch([activeFolder, query], () => {
  visibleCount.value = PAGE_STEP;
});

const filteredImages = computed<PickerImage[]>(() => {
  const q = query.value.trim().toLowerCase();
  const sourceGroups = activeFolder.value
    ? groups.value.filter(g => g.folder === activeFolder.value)
    : groups.value;
  const out: PickerImage[] = [];
  for (const g of sourceGroups) {
    if (q && !g.name.toLowerCase().includes(q)) continue;
    out.push(...g.images);
  }
  return out;
});

const shownImages = computed(() => filteredImages.value.slice(0, visibleCount.value));
const hasMore = computed(() => filteredImages.value.length > visibleCount.value);

function pick(img: PickerImage): void {
  emit('select', img.src);
  close();
}
</script>

<template>
  <ModalMask :open="open" top-layer @close="close">
    <div class="bbi-modal cg-modal" role="dialog" aria-modal="true" aria-label="从图库挑选角色封面">
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">从图库挑选封面</span>
        <div class="cg-head-acts">
          <button
            class="bbi-icon-mini"
            type="button"
            title="刷新图库"
            aria-label="刷新图库"
            :disabled="loading"
            @click="load"
          >
            <Icon name="refresh" :size="13" />
          </button>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="close">
            <Icon name="close" :size="13" />
          </button>
        </div>
      </header>

      <div class="cg-toolbar">
        <input
          v-model="query"
          class="bbi-input cg-search"
          type="search"
          placeholder="按图库角色分组筛选…"
          spellcheck="false"
          aria-label="按图库角色分组筛选"
        />
      </div>

      <div v-if="groups.length" class="cg-groups" role="tablist" aria-label="图库角色分组">
        <button
          class="cg-group-chip"
          :class="{ 'is-on': !activeFolder }"
          type="button"
          @click="activeFolder = ''"
        >
          全部 ({{ groups.reduce((acc, g) => acc + g.images.length, 0) }})
        </button>
        <button
          v-for="g in groups"
          :key="g.folder"
          class="cg-group-chip"
          :class="{ 'is-on': activeFolder === g.folder }"
          type="button"
          @click="activeFolder = g.folder"
        >
          {{ g.name }} ({{ g.images.length }})
        </button>
      </div>

      <div class="cg-scroll">
        <p v-if="loading" class="cg-state">正在读取图库…</p>
        <p v-else-if="error" class="cg-state is-error">{{ error }}</p>
        <p v-else-if="!shownImages.length" class="cg-state">
          {{ groups.length ? '当前筛选下没有图片。' : '图库里还没有已生成的图片。' }}
        </p>
        <template v-else>
          <div class="cg-grid">
            <button
              v-for="img in shownImages"
              :key="img.key"
              class="cg-tile"
              type="button"
              :title="`设为角色封面（${img.groupName}）`"
              @click="pick(img)"
            >
              <img class="cg-img" :src="img.src" :alt="img.groupName" loading="lazy" />
              <span v-if="!activeFolder" class="cg-label">{{ img.groupName }}</span>
            </button>
          </div>
          <div v-if="hasMore" class="cg-more-wrap">
            <button class="bbi-btn bbi-btn-sm" type="button" @click="visibleCount += PAGE_STEP">
              加载更多（还有 {{ filteredImages.length - shownImages.length }} 张）
            </button>
          </div>
        </template>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.cg-modal {
  max-width: 680px;
  height: 80vh;
  height: 80dvh;
  overflow: hidden;
}

.cg-head-acts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cg-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cg-search {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
}

.cg-groups {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
  flex-shrink: 0;
}

.cg-group-chip {
  flex: 0 0 auto;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--bbi-radius-pill);
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.cg-group-chip:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.cg-group-chip.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 600;
}

.cg-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.cg-state {
  margin: 0;
  padding: 28px 14px;
  text-align: center;
  font-size: 13px;
  color: var(--bbi-ink-muted);
}

.cg-state.is-error {
  color: var(--bbi-danger);
}

.cg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(108px, 1fr));
  gap: 9px;
  padding: 2px 2px 8px;
}

.cg-tile {
  position: relative;
  aspect-ratio: 3 / 4;
  padding: 0;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  overflow: hidden;
  background: var(--bbi-surface-2);
  cursor: pointer;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    transform var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease);
}

.cg-tile:hover {
  border-color: var(--bbi-accent);
  transform: translateY(-1px);
  box-shadow: 0 6px 16px -10px var(--bbi-overlay);
}

.cg-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cg-label {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 3px 6px;
  font-size: 10.5px;
  color: #fff;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.72));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.cg-more-wrap {
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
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
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

@media (max-width: 640px) {
  .cg-modal {
    max-width: 100%;
  }
  .cg-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }
}
</style>
