<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  decodeImageForParse,
  parseImageMetadataFromBytes,
  renderThumbnailFromDrawable,
  type DecodedDrawable,
} from '@/backends/imageMetadata';
import type { ArtistDuplicateStrategy } from '@/backends/artistBackup';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { bumpArtistPreview } from '@/pages/backend/panels/artistPreview';
import { ARTIST_PREVIEW_FOLDER, uploadUserImage } from '@/st/images';
import {
  activeNaiPlan,
  captureNaiParams,
  newNaiArtist,
  settings,
  type NaiArtistPreset,
  type NaiBoundParams,
} from '@/state/settings';

const props = defineProps<{
  open: boolean;
  files: File[];
}>();

const emit = defineEmits<{
  (e: 'update:open', val: boolean): void;
}>();

interface CandidateRow {
  uid: string;
  checked: boolean;
  expanded: boolean;
  name: string;
  prompt: string;
  quality: string;
  negative: string;
  sourceSeed: string;
  boundParams?: Partial<NaiBoundParams>;
  thumbDataUrl: string;
  sourceLabel: string;
  warning: string;
}

const DUP_OPTIONS: { value: ArtistDuplicateStrategy; label: string }[] = [
  { value: 'copy', label: '同名另存为副本' },
  { value: 'overwrite', label: '覆盖库内同名串' },
  { value: 'skip', label: '跳过库内同名串' },
];

const rows = ref<CandidateRow[]>([]);
const parsing = ref(false);
const parseDone = ref(0);
const parseTotal = ref(0);
const stopRequested = ref(false);

const importNegative = ref(true);
const importParams = ref(true);
const dupStrategy = ref<ArtistDuplicateStrategy>('copy');
const committing = ref(false);
const commitProgress = ref('');

let uidSeq = 0;
let runTicket = 0;

const existingNameSet = computed(
  () => new Set(settings.nai.artistPresets.map(p => p.name.trim()).filter(Boolean)),
);

const checkedRows = computed(() => rows.value.filter(r => r.checked));
const allChecked = computed(
  () => rows.value.length > 0 && rows.value.every(r => r.checked),
);
const hasDuplicates = computed(() =>
  checkedRows.value.some(r => existingNameSet.value.has(r.name.trim())),
);

function yieldFrame(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

async function parseFilesSequentially(fileList: File[]) {
  const ticket = ++runTicket;
  rows.value = [];
  parsing.value = true;
  stopRequested.value = false;
  parseDone.value = 0;
  parseTotal.value = fileList.length;

  try {
    // 严格单张串行流式解析：每张处理完立即释放 ImageBitmap 与 ArrayBuffer 引用并让出主线程，杜绝手机浏览器内存峰值闪退
    for (let i = 0; i < fileList.length; i++) {
      if (ticket !== runTicket || stopRequested.value) break;
      const file = fileList[i];
      let decoded: DecodedDrawable | null = null;
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        // 先尝试纯二进制解析（PNG tEXt / JPG EXIF / WebP EXIF），仅在需要隐写或生成预览缩略图时解码一次图像
        decoded = await decodeImageForParse(file).catch(() => null);
        const extracted = parseImageMetadataFromBytes(
          bytes,
          file.name,
          file.type,
          () => decoded,
        );
        const thumbDataUrl = decoded ? renderThumbnailFromDrawable(decoded, 512, 0.84) : '';
        rows.value.push({
          uid: `imp_${Date.now()}_${++uidSeq}`,
          checked: extracted.hasPrompt,
          expanded: false,
          name: extracted.defaultName,
          prompt: extracted.prompt,
          quality: extracted.quality,
          negative: extracted.negative,
          sourceSeed: extracted.sourceSeed,
          boundParams: extracted.boundParams,
          thumbDataUrl,
          sourceLabel: extracted.sourceLabel,
          warning: extracted.warning,
        });
      } catch (err) {
        rows.value.push({
          uid: `imp_${Date.now()}_${++uidSeq}`,
          checked: false,
          expanded: false,
          name: file.name.replace(/\.[^.]+$/, '') || `原图_${i + 1}`,
          prompt: '',
          quality: '',
          negative: '',
          sourceSeed: '',
          thumbDataUrl: '',
          sourceLabel: '解析异常',
          warning: err instanceof Error ? err.message : String(err),
        });
      } finally {
        decoded?.close();
        decoded = null;
      }
      parseDone.value = i + 1;
      await yieldFrame();
    }
  } finally {
    if (ticket === runTicket) {
      parsing.value = false;
    }
  }
}

watch(
  () => [props.open, props.files] as const,
  ([isOpen, fileList]) => {
    if (isOpen && fileList.length) {
      void parseFilesSequentially(fileList);
    } else if (!isOpen) {
      runTicket++;
      parsing.value = false;
      rows.value = [];
    }
  },
  { immediate: true },
);

function stopParsing() {
  stopRequested.value = true;
}

function toggleAll() {
  const next = !allChecked.value;
  for (const r of rows.value) r.checked = next;
}

function removeCheckedRows() {
  rows.value = rows.value.filter(r => !r.checked);
}

function removeSingleRow(uid: string) {
  rows.value = rows.value.filter(r => r.uid !== uid);
}

function closeModal() {
  if (committing.value) return;
  stopRequested.value = true;
  emit('update:open', false);
}

function uniqueCopyName(base: string, list: readonly NaiArtistPreset[]): string {
  const used = new Set(list.map(p => p.name.trim()));
  if (!used.has(base)) return base;
  let n = 1;
  while (used.has(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}

async function confirmImport() {
  if (committing.value || !checkedRows.value.length) return;
  committing.value = true;
  const targets = [...checkedRows.value];
  const basePlan = activeNaiPlan();
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let previewOk = 0;

  try {
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i];
      commitProgress.value = `正在入库 ${i + 1}/${targets.length}…`;
      const rawName = row.name.trim() || '导入画师串';
      const existing = settings.nai.artistPresets.find(p => p.name.trim() === rawName);

      if (existing && dupStrategy.value === 'skip') {
        skipped++;
        continue;
      }

      const mergedBound: NaiBoundParams | undefined =
        importParams.value && row.boundParams
          ? captureNaiParams({ ...basePlan, ...row.boundParams, seed: 0 })
          : undefined;

      let preset: NaiArtistPreset;
      if (existing && dupStrategy.value === 'overwrite') {
        preset = existing;
        preset.prompt = row.prompt;
        preset.quality = row.quality;
        if (importNegative.value) preset.negative = row.negative;
        if (mergedBound) preset.boundParams = mergedBound;
        preset.sourceSeed = row.sourceSeed.trim() || undefined;
        overwritten++;
      } else {
        const finalName = existing ? uniqueCopyName(`${rawName} 副本`, settings.nai.artistPresets) : rawName;
        preset = {
          ...newNaiArtist(finalName),
          prompt: row.prompt,
          quality: row.quality,
          negative: importNegative.value ? row.negative : '',
          boundParams: mergedBound,
          sourceSeed: row.sourceSeed.trim() || undefined,
        };
        settings.nai.artistPresets.push(preset);
        added++;
      }

      if (row.thumbDataUrl) {
        const base64 = row.thumbDataUrl.split(',')[1] ?? '';
        if (base64) {
          try {
            preset.previewPath = await uploadUserImage(ARTIST_PREVIEW_FOLDER, preset.id, base64, 'jpg');
            bumpArtistPreview(preset.id);
            previewOk++;
          } catch {
            /* 预览上传失败不阻断词条本身入库 */
          }
        }
      }
      await yieldFrame();
    }

    const parts: string[] = [];
    if (added) parts.push(`新增 ${added} 条`);
    if (overwritten) parts.push(`覆盖 ${overwritten} 条`);
    if (skipped) parts.push(`跳过同名 ${skipped} 条`);
    if (previewOk) parts.push(`生成预览图 ${previewOk} 张`);
    const toastr = (globalThis as Record<string, any>).toastr;
    toastr?.success?.(parts.join('，') || '导入完成', '原图导入');
    emit('update:open', false);
  } finally {
    committing.value = false;
    commitProgress.value = '';
  }
}
</script>

<template>
  <ModalMask :open="open" @close="closeModal">
    <div
      v-if="open"
      class="bbi-modal aim-modal"
      role="dialog"
      aria-modal="true"
      aria-label="从原图批量提取画师串"
    >
      <header class="bbi-modal-head">
        <span class="bbi-modal-title">从原图导入画师串</span>
        <button class="bbi-icon-mini" type="button" title="关闭" :disabled="committing" @click="closeModal">
          <Icon name="close" />
        </button>
      </header>

      <!-- 流式解析进度条（可随时叫停防卡顿） -->
      <div v-if="parsing" class="aim-progress">
        <span class="aim-progress-text">正在解析原图 {{ parseDone }} / {{ parseTotal }}…</span>
        <button class="bbi-btn bbi-btn-sm" type="button" @click="stopParsing">停止后续</button>
      </div>

      <!-- 顶部批量开关与移除操作 -->
      <div v-if="rows.length" class="aim-toolbar">
        <label class="aim-check-opt">
          <input type="checkbox" class="bbi-checkbox" :checked="allChecked" @change="toggleAll" />
          <span>全选 ({{ checkedRows.length }}/{{ rows.length }})</span>
        </label>
        <button
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          :disabled="!checkedRows.length || committing"
          title="从本次导入列表移除已勾选条目"
          @click="removeCheckedRows"
        >
          <Icon name="trash" :size="12" /> 批量移除
        </button>
        <span class="aim-spacer"></span>
        <label class="aim-check-opt">
          <input v-model="importNegative" type="checkbox" class="bbi-checkbox" />
          <span>含负面词</span>
        </label>
        <label class="aim-check-opt">
          <input v-model="importParams" type="checkbox" class="bbi-checkbox" />
          <span>绑采样参数</span>
        </label>
      </div>

      <div v-if="hasDuplicates" class="aim-dup-bar">
        <span class="aim-dup-label">检测到库内同名画师串：</span>
        <BbiSelect v-model="dupStrategy" :options="DUP_OPTIONS" aria-label="同名处理方式" />
      </div>

      <div class="aim-list">
        <p v-if="!rows.length && !parsing" class="aim-empty">列表已清空，请关闭窗口重新选择原图。</p>

        <div v-for="row in rows" :key="row.uid" class="aim-card" :class="{ 'is-off': !row.checked }">
          <div class="aim-card-main">
            <input v-model="row.checked" type="checkbox" class="bbi-checkbox aim-row-cb" />
            <img v-if="row.thumbDataUrl" :src="row.thumbDataUrl" class="aim-thumb" alt="" />
            <div v-else class="aim-thumb aim-thumb--empty"><Icon name="generate" :size="16" /></div>

            <div class="aim-info">
              <div class="aim-name-row">
                <input
                  v-model="row.name"
                  class="bbi-input aim-name-input"
                  type="text"
                  placeholder="画师串名称"
                  spellcheck="false"
                />
                <span v-if="existingNameSet.has(row.name.trim())" class="aim-badge aim-badge--dup">库内同名</span>
                <span class="aim-badge">{{ row.sourceLabel }}</span>
              </div>

              <p v-if="row.warning" class="aim-warn">{{ row.warning }}</p>
              <p v-else class="aim-snippet">{{ row.prompt || '（正向词为空）' }}</p>

              <div class="aim-meta-foot">
                <span v-if="row.boundParams?.model" class="aim-meta-chip">{{ row.boundParams.model }}</span>
                <span v-if="row.boundParams?.steps" class="aim-meta-chip">{{ row.boundParams.steps }}步 · CFG {{ row.boundParams.scale ?? '—' }}</span>
                <span v-if="row.sourceSeed" class="aim-seed-note">种子: {{ row.sourceSeed }}</span>
                <span class="aim-spacer"></span>
                <button class="aim-link-btn" type="button" @click="row.expanded = !row.expanded">
                  {{ row.expanded ? '收起提示词' : '展开修改' }}
                </button>
                <button class="aim-link-btn is-del" type="button" @click="removeSingleRow(row.uid)">移除</button>
              </div>
            </div>
          </div>

          <div v-if="row.expanded" class="aim-expand">
            <label class="bbi-modal-field">
              <span class="bbi-modal-label">正向提示词（官方原样提取，可在此裁剪）</span>
              <BbiTextarea v-model="row.prompt" :rows="3" :max-rows="8" mono />
            </label>
            <label v-if="importNegative" class="bbi-modal-field">
              <span class="bbi-modal-label">负面提示词</span>
              <BbiTextarea v-model="row.negative" :rows="2" :max-rows="6" mono />
            </label>
          </div>
        </div>
      </div>

      <footer class="bbi-modal-foot aim-foot">
        <span v-if="commitProgress" class="aim-commit-tip">{{ commitProgress }}</span>
        <span class="aim-spacer"></span>
        <button class="bbi-btn" type="button" :disabled="committing" @click="closeModal">取消</button>
        <button
          class="bbi-btn bbi-btn-primary"
          type="button"
          :disabled="committing || parsing || !checkedRows.length"
          @click="confirmImport"
        >
          {{ committing ? '导入中…' : `确认导入 (${checkedRows.length} 条)` }}
        </button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.aim-modal {
  max-width: 600px;
  max-height: 86vh;
  max-height: 86dvh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aim-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 11px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 12.5px;
  font-weight: 600;
}
.aim-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  font-size: 12.5px;
}
.aim-check-opt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  color: var(--bbi-ink-soft);
  user-select: none;
}
.aim-spacer {
  flex: 1 1 auto;
}
.aim-dup-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  font-size: 12px;
}
.aim-dup-bar :deep(.bbi-select-box) {
  width: 156px;
}
.aim-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
}
.aim-empty {
  margin: 18px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--bbi-ink-muted);
}
.aim-card {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aim-card.is-off {
  opacity: 0.62;
}
.aim-card-main {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}
.aim-row-cb {
  margin-top: 6px;
  flex: none;
}
.aim-thumb {
  flex: none;
  width: 54px;
  height: 72px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}
.aim-thumb--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--bbi-ink-muted);
}
.aim-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aim-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aim-name-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  padding: 3px 8px;
  font-size: 12.5px;
  font-weight: 600;
}
.aim-badge {
  flex: none;
  padding: 2px 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
  font-size: 11px;
}
.aim-badge--dup {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-weight: 600;
}
.aim-snippet {
  margin: 0;
  font-family: var(--bbi-font-mono);
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}
.aim-warn {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-danger);
}
.aim-meta-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
.aim-meta-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bbi-surface);
}
.aim-seed-note {
  font-family: var(--bbi-font-mono);
}
.aim-link-btn {
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: var(--bbi-accent);
  font-size: 11.5px;
  cursor: pointer;
}
.aim-link-btn.is-del {
  color: var(--bbi-danger);
}
.aim-expand {
  padding-top: 8px;
  border-top: 1px dashed var(--bbi-line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aim-commit-tip {
  font-size: 12px;
  color: var(--bbi-accent);
}
.aim-foot {
  flex: 0 0 auto;
}
</style>
