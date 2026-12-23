<script setup lang="ts">
import BbiTextarea from '@/components/BbiTextarea.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { generateCharTags } from '@/autoTag/charAnchors';
import { readBookMemory } from '@/autoTag/bookMemory';
import { naiSupportsCharacterPrompts } from '@/backends/nai';
import {
  listAllNaiArtists,
  resolvePlanForGeneration,
  resolveTemporaryNaiPlan,
} from '@/backends/naiOverride';
import { saveImageFile } from '@/floor/download';
import { openLightbox } from '@/floor/lightbox';
import { normalizeImagePath } from '@/floor/missingImages';
import { generationId } from '@/floor/storage';
import { backendStatus, decideSeed, generateImage } from '@/generate';
import NaiArtistPicker from '@/pages/backend/panels/NaiArtistPicker.vue';
import { artistPreviewSrc } from '@/pages/backend/panels/artistPreview';
import CharCoverGalleryPicker from '@/pages/characters/CharCoverGalleryPicker.vue';
import {
  buildPortraitPrompt,
  bumpCharPortrait,
  charPortraitCoverFileName,
  charPortraitKey,
  charPortraitSrc,
  charPortraitTrialFileName,
  PORTRAIT_PRESETS,
  type PortraitPresetId,
} from '@/pages/characters/charPortrait';
import { makeJpegThumbnail, readFileAsDataUrl } from '@/st/imageFile';
import { CHAR_PORTRAIT_FOLDER, deleteUserImage, uploadUserImage } from '@/st/images';
import { sendToStudio } from '@/state/studioBridge';
import {
  CHAR_TAG_FIELDS,
  CHAR_TAG_FIELD_LABELS,
  buildEntryTag,
  charTagBaseNames,
  charTagLib,
  emptyCharFields,
  findCharTag,
  removeCharTag,
  rollbackCharTag,
  upsertCharTag,
  type CharTagChangeRecord,
  type CharTagEntry,
  type CharTagField,
} from '@/state/charTags';
import {
  copyGlobalCharTagToChat,
  globalCharTagLib,
  promoteCharTagToGlobal,
  removeGlobalCharTag,
  upsertGlobalCharTag,
} from '@/state/globalCharTags';
import {
  activeNaiPlan,
  appendCharPortraitHistory,
  clearCharPortraitHistory,
  ensureStudioChars,
  getCharPortrait,
  getCharPortraitHistory,
  isRandomNaiArtistId,
  migrateCharPortraitHistory,
  naiArtistFor,
  removeCharPortrait,
  removeCharPortraitHistoryItem,
  removeStudioChar,
  setCharPortrait,
  settings,
  upsertStudioChar,
  type CharPortraitTrialRecord,
} from '@/state/settings';
import { getContext } from '@/st/context';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

type Scope = 'chat' | 'global' | 'studio';
/** 角色管理页顶部分类：chatGroup = 聊天角色库（全局+本聊天），studioGroup = 独立绘台角色库 */
const charCategoryTab = ref<'chatGroup' | 'studioGroup'>('chatGroup');
const studioCharEntries = computed(() => ensureStudioChars());

interface Draft {
  name: string;
  fields: Record<CharTagField, string>;
  raw: string;
  nl: string;
  uc: string;
}

interface TransientTrialItem extends CharPortraitTrialRecord {
  /** 仅针对未填角色名、尚未落盘的临时试画保留本地 blob URL 清理函数 */
  transient?: boolean;
  format?: string;
  revoke?: () => void;
}

const editingName = ref<string | null>(null);
const editingScope = ref<Scope>('chat');
const draftScope = ref<Scope>('chat');
const draft = ref<Draft | null>(null);
const draftSource = ref<CharTagEntry['source']>('manual');
const draftDesc = ref('');
const regenerating = ref(false);
const historyOpen = ref(false);
const fieldsOpen = ref(false);
const confirmRollbackOpen = ref(false);
const pendingRollback = ref<{ name: string; record: CharTagChangeRecord } | null>(null);

const FIELD_PLACEHOLDERS: Record<CharTagField, string> = {
  fandom: '同人角色填: character name (copyright name), 不带转义括号; 原创留空',
  sex: '如 1girl / 1boy',
  hair: '如 long black hair',
  eyes: '如 red eyes',
  skin: '如 pale skin(可不填)',
  body: '如 petite, small breasts',
  extra: '如 heterochromia(可不填)',
  outfit: '固定着装,可不填',
};

const globalNameSet = computed(() => new Set(globalCharTagLib.entries.map(entry => entry.name)));

const chatEntries = computed(() =>
  charTagLib.entries.filter(
    entry => charTagBaseNames.has(entry.name) || !globalNameSet.value.has(entry.name),
  ),
);

const draftIsRaw = computed(
  () => !!draft.value && !!draft.value.raw.trim() && CHAR_TAG_FIELDS.every(f => !draft.value!.fields[f].trim()),
);

/** 总外貌 tag：可读可写；直接改总框自动进入整段保存，改下方分项字段则自动同步拼接。 */
const combinedTagText = computed<string>({
  get() {
    const d = draft.value;
    if (!d) return '';
    return buildEntryTag({ fields: d.fields, raw: d.raw });
  },
  set(nextValue: string) {
    const d = draft.value;
    if (!d) return;
    d.fields = emptyCharFields();
    d.raw = nextValue;
    markManual();
  },
});

const filledFieldCount = computed(() => {
  const d = draft.value;
  if (!d) return 0;
  return CHAR_TAG_FIELDS.filter(f => !!d.fields[f].trim()).length;
});

const editingHistory = computed<CharTagChangeRecord[]>(() => {
  if (!editingName.value || editingScope.value !== 'chat') return [];
  return findCharTag(editingName.value)?.history ?? [];
});

function chipsOf(entry: CharTagEntry): { label: string; value: string }[] {
  const chips: { label: string; value: string }[] = [];
  for (const f of CHAR_TAG_FIELDS) {
    const value = entry.fields[f]?.trim();
    if (value) chips.push({ label: CHAR_TAG_FIELD_LABELS[f], value });
  }
  return chips;
}

/* —— 试画公式照（按构图类型自动保存历史，与角色封面分离，可左右滑动挑选） —— */
const portraitOpen = ref(false);
const portraitPreset = ref<PortraitPresetId>('upper');
const portraitArtistId = ref('');
const portraitArtistPickerOpen = ref(false);
const portraitExtraTags = ref('');
const portraitBusy = ref(false);
const portraitStatus = ref('');
const portraitError = ref('');
const portraitSaving = ref(false);
const trialIndex = ref(0);
const coverImportMenuOpen = ref(false);
const coverGalleryOpen = ref(false);
const coverFileInput = ref<HTMLInputElement | null>(null);
const confirmClearCoverOpen = ref(false);
const pendingDeleteTrial = ref<TransientTrialItem | null>(null);
const confirmDeleteTrialOpen = computed({
  get: () => !!pendingDeleteTrial.value,
  set: open => {
    if (!open) pendingDeleteTrial.value = null;
  },
});
let portraitAbort: AbortController | null = null;
let touchStartX = 0;

/** 仅当新建角色尚未填名时，临时把试画结果放这里，关窗自动释放 blob。 */
const transientTrials = ref<Record<PortraitPresetId, TransientTrialItem[]>>({
  upper: [],
  full: [],
  closeup: [],
});

const isNaiBackend = computed(() => settings.defaultBackend === 'nai');

const currentPlanArtist = computed(() => (isNaiBackend.value ? naiArtistFor(activeNaiPlan()) : null));
const currentPlanIsRandom = computed(
  () => isNaiBackend.value && isRandomNaiArtistId(activeNaiPlan().artistId),
);
const portraitArtistIsRandom = computed(() => isRandomNaiArtistId(portraitArtistId.value));
const displayPortraitArtistIsRandom = computed(
  () => portraitArtistIsRandom.value || (!portraitArtistId.value && currentPlanIsRandom.value),
);
const selectedPortraitArtist = computed(() => {
  if (!portraitArtistId.value || portraitArtistIsRandom.value) return null;
  return listAllNaiArtists().find(a => a.preset.id === portraitArtistId.value)?.preset ?? null;
});
const portraitArtistPreview = computed(() => {
  if (displayPortraitArtistIsRandom.value) return '';
  const preset = selectedPortraitArtist.value ?? currentPlanArtist.value;
  return preset ? artistPreviewSrc(preset) : '';
});
const portraitArtistLabel = computed(() => {
  if (portraitArtistIsRandom.value) return '随机画师串';
  if (selectedPortraitArtist.value) return selectedPortraitArtist.value.name || selectedPortraitArtist.value.id;
  if (currentPlanIsRandom.value) return '当前 · 随机画师串';
  if (currentPlanArtist.value) return `当前 · ${currentPlanArtist.value.name || currentPlanArtist.value.id}`;
  return '当前方案（无画师串）';
});

function currentChatId(): string {
  return getContext()?.getCurrentChatId?.() ?? '';
}

function entryPortraitPath(entryName: string, scope: Scope): string {
  const key = charPortraitKey(scope, entryName, currentChatId());
  return key ? getCharPortrait(key) : '';
}

const activeDraftPortraitKey = computed(() => {
  // 编辑已有角色时固定锚定原名，避免输入框改名途中原封面与试画历史闪烁消失或产生孤儿 key；点击「完成」保存时再原子迁移
  const name = editingName.value ?? (draft.value?.name.trim() || '');
  const scope: Scope = editingName.value ? editingScope.value : draftScope.value;
  return charPortraitKey(scope, name, currentChatId());
});

const savedPortraitPath = computed(() => {
  const key = activeDraftPortraitKey.value;
  return key ? getCharPortrait(key) : '';
});

function trialsForPreset(preset: PortraitPresetId): TransientTrialItem[] {
  const key = activeDraftPortraitKey.value;
  const persisted = key ? getCharPortraitHistory(key, preset) : [];
  const temp = transientTrials.value[preset] ?? [];
  return [...persisted, ...temp];
}

const activeTrials = computed<TransientTrialItem[]>(() => trialsForPreset(portraitPreset.value));

const shownTrial = computed<TransientTrialItem | null>(() => {
  const list = activeTrials.value;
  if (!list.length) return null;
  const idx = Math.max(0, Math.min(list.length - 1, trialIndex.value));
  return list[idx] ?? null;
});

watch(
  [portraitPreset, () => activeTrials.value.length],
  ([, len]) => {
    trialIndex.value = len > 0 ? len - 1 : 0;
  },
  { immediate: true },
);

function trialDisplaySrc(item: TransientTrialItem): string {
  return item.transient ? item.path : charPortraitSrc(item.path);
}

function clearTransientTrials(): void {
  for (const preset of ['upper', 'full', 'closeup'] as const) {
    for (const item of transientTrials.value[preset]) {
      item.revoke?.();
    }
    transientTrials.value[preset] = [];
  }
}

function cancelPortraitTrial(): void {
  portraitAbort?.abort();
  portraitAbort = null;
  portraitBusy.value = false;
  portraitStatus.value = '';
}

async function blobUrlToBase64(url: string): Promise<string> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`读取图片失败 (${resp.status})`);
  const blob = await resp.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      resolve(text.includes(',') ? text.split(',')[1] : text);
    };
    reader.onerror = () => reject(new Error('编码图片失败'));
    reader.readAsDataURL(blob);
  });
}

async function runPortraitTrial(): Promise<void> {
  if (portraitBusy.value) return;
  const d = draft.value;
  if (!d) return;
  const activeTag = combinedTagText.value.trim();
  if (!activeTag) {
    toastr.warning('先填写外貌总 tag 或分项字段，再试画公式照', '柏宝绘');
    return;
  }
  const status = backendStatus();
  if (!status.configured) {
    toastr.warning(status.reason || '请先在「渠道」页完成出图配置', '柏宝绘');
    return;
  }

  const preset = portraitPreset.value;
  portraitOpen.value = true;
  portraitError.value = '';
  portraitStatus.value = isNaiBackend.value ? '排队中…' : '正在试画公式照…';
  portraitBusy.value = true;
  portraitAbort?.abort();
  const controller = new AbortController();
  portraitAbort = controller;

  try {
    const resolvedPlan = isNaiBackend.value
      ? portraitArtistId.value
        ? resolveTemporaryNaiPlan(`artist:${portraitArtistId.value}`).plan
        : isRandomNaiArtistId(activeNaiPlan().artistId)
          ? resolvePlanForGeneration(activeNaiPlan())
          : undefined
      : undefined;
    const effectivePlan = isNaiBackend.value ? (resolvedPlan ?? activeNaiPlan()) : null;
    const supportsChars = effectivePlan
      ? naiSupportsCharacterPrompts(effectivePlan.model)
      : status.supportsCharacters;

    const built = buildPortraitPrompt({
      name: d.name.trim() || 'Character',
      sexField: d.fields.sex,
      tag: activeTag,
      nl: d.nl,
      uc: d.uc,
      preset,
      extraTags: portraitExtraTags.value,
      supportsCharacters: supportsChars,
    });

    const seed = decideSeed(settings.defaultBackend, undefined, effectivePlan ?? undefined);
    const out = await generateImage(
      {
        prompt: built.prompt,
        nl: built.nl,
        characters: built.characters,
        size: 'portrait',
        seed,
        ignoreComicDirector: true,
        ...(built.extraNegative ? { extraNegative: built.extraNegative } : {}),
        ...(resolvedPlan ? { naiPlanOverride: resolvedPlan } : {}),
      },
      controller.signal,
      {
        onStart: () => {
          portraitStatus.value = '正在试画公式照…';
        },
        onRetry: retry => {
          portraitStatus.value = retry ? `请求受限，稍后第 ${retry.attempt}/${retry.max} 次重试…` : '正在试画公式照…';
        },
      },
    );

    if (controller.signal.aborted) {
      out.result.revoke();
      return;
    }

    const artistLabel =
      out.meta.artist?.name ||
      selectedPortraitArtist.value?.name ||
      (isNaiBackend.value ? activeNaiPlan().name : out.meta.model) ||
      '当前方案';
    const promptSummary = built.characters.length
      ? `${built.prompt}\n\n角色(${built.characters[0].name}): ${built.characters[0].tag}`
      : built.prompt;
    const trialId = generationId();
    const key = activeDraftPortraitKey.value;

    // 已有角色名：自动持久化保存进该构图类型的试画历史（独立目录，不污染正文图库）
    if (key) {
      try {
        const format = out.result.format === 'jpg' || out.result.format === 'jpeg' ? 'jpg' : 'png';
        const base64 = await blobUrlToBase64(out.result.url);
        const uploadedPath = await uploadUserImage(
          CHAR_PORTRAIT_FOLDER,
          charPortraitTrialFileName(key, preset, trialId),
          base64,
          format,
        );
        out.result.revoke();
        const evicted = appendCharPortraitHistory(key, preset, {
          id: trialId,
          path: uploadedPath,
          seed: out.seed,
          artistLabel,
          createdAt: Date.now(),
          promptSummary,
        });
        for (const oldPath of evicted) {
          void deleteUserImage(oldPath).catch(() => {});
        }
        trialIndex.value = Math.max(0, trialsForPreset(preset).length - 1);
      } catch (saveErr) {
        // 落盘失败降级为本次会话内临时预览，绝不白丢刚画好的图
        console.warn('[柏宝绘] 公式照试画历史落盘失败，暂存本次会话', saveErr);
        transientTrials.value[preset].push({
          id: trialId,
          path: out.result.url,
          seed: out.seed,
          artistLabel,
          createdAt: Date.now(),
          promptSummary,
          transient: true,
          format: out.result.format,
          revoke: out.result.revoke,
        });
        trialIndex.value = Math.max(0, trialsForPreset(preset).length - 1);
      }
    } else {
      transientTrials.value[preset].push({
        id: trialId,
        path: out.result.url,
        seed: out.seed,
        artistLabel,
        createdAt: Date.now(),
        promptSummary,
        transient: true,
        format: out.result.format,
        revoke: out.result.revoke,
      });
      trialIndex.value = Math.max(0, trialsForPreset(preset).length - 1);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    portraitError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (portraitAbort === controller) portraitAbort = null;
    portraitBusy.value = false;
    portraitStatus.value = '';
  }
}

async function saveSrcAsCover(src: string, successMessage = '已设为角色封面公式照'): Promise<void> {
  if (portraitSaving.value) return;
  const key = activeDraftPortraitKey.value;
  if (!key) {
    toastr.warning('请先填写角色名，再设为角色封面', '柏宝绘');
    return;
  }
  portraitSaving.value = true;
  try {
    const prevPath = getCharPortrait(key);
    const thumbDataUrl = await makeJpegThumbnail(src, 512, 0.85);
    const base64 = thumbDataUrl.split(',')[1] ?? '';
    if (!base64) throw new Error('生成封面缩略图失败');
    // 使用带时间戳的唯一文件名彻底绕开浏览器同名强缓存，并异步清理旧封面文件
    const uploadedPath = await uploadUserImage(
      CHAR_PORTRAIT_FOLDER,
      charPortraitCoverFileName(key),
      base64,
      'jpg',
    );
    setCharPortrait(key, uploadedPath);
    bumpCharPortrait(uploadedPath);
    const nextNorm = normalizeImagePath(uploadedPath);
    if (prevPath && normalizeImagePath(prevPath) !== nextNorm) {
      void deleteUserImage(prevPath).catch(() => {});
    }
    toastr.success(successMessage, '柏宝绘');
  } catch (error) {
    toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
  } finally {
    portraitSaving.value = false;
  }
}

async function applyTrialAsCover(item: TransientTrialItem): Promise<void> {
  await saveSrcAsCover(trialDisplaySrc(item), '已设为角色封面公式照');
}

function toggleCoverImportMenu(): void {
  if (!activeDraftPortraitKey.value) {
    toastr.warning('请先填写角色名，再导入角色封面', '柏宝绘');
    return;
  }
  coverImportMenuOpen.value = !coverImportMenuOpen.value;
}

function triggerCoverFileUpload(): void {
  coverImportMenuOpen.value = false;
  if (!activeDraftPortraitKey.value) {
    toastr.warning('请先填写角色名，再导入角色封面', '柏宝绘');
    return;
  }
  coverFileInput.value?.click();
}

function openCoverGalleryPicker(): void {
  coverImportMenuOpen.value = false;
  if (!activeDraftPortraitKey.value) {
    toastr.warning('请先填写角色名，再导入角色封面', '柏宝绘');
    return;
  }
  coverGalleryOpen.value = true;
}

async function onCoverFilePicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (input) input.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    toastr.warning('请选择图片文件（PNG / JPG / WebP 等）', '柏宝绘');
    return;
  }
  try {
    const dataUrl = await readFileAsDataUrl(file);
    await saveSrcAsCover(dataUrl, '已从本地图片设为角色封面');
  } catch (error) {
    toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
  }
}

async function onPickGalleryCover(src: string): Promise<void> {
  await saveSrcAsCover(src, '已从图库挑选并设为角色封面');
}

function askDeleteTrialItem(item: TransientTrialItem): void {
  pendingDeleteTrial.value = item;
}

async function confirmDeleteTrialItem(): Promise<void> {
  const item = pendingDeleteTrial.value;
  pendingDeleteTrial.value = null;
  if (!item) return;
  const preset = portraitPreset.value;
  if (item.transient) {
    item.revoke?.();
    transientTrials.value[preset] = transientTrials.value[preset].filter(t => t.id !== item.id);
    toastr.success('已删除这条试画记录', '柏宝绘');
    return;
  }
  const key = activeDraftPortraitKey.value;
  if (!key) return;
  const removedPath = removeCharPortraitHistoryItem(key, preset, item.id);
  if (removedPath) {
    try {
      await deleteUserImage(removedPath);
    } catch {
      /* 忽略已缺失文件 */
    }
  }
  toastr.success('已删除这条试画记录', '柏宝绘');
}

function askClearSavedPortrait(): void {
  if (!savedPortraitPath.value) return;
  coverImportMenuOpen.value = false;
  confirmClearCoverOpen.value = true;
}

async function confirmClearSavedPortrait(): Promise<void> {
  confirmClearCoverOpen.value = false;
  const key = activeDraftPortraitKey.value;
  if (!key) return;
  const oldPath = removeCharPortrait(key);
  if (oldPath) {
    try {
      await deleteUserImage(oldPath);
    } catch {
      /* 忽略已不存在的封面文件 */
    }
  }
  toastr.success('已移除角色封面', '柏宝绘');
}

function downloadTrialItem(item: TransientTrialItem): void {
  const safeName = (draft.value?.name.trim() || 'character').replace(/[\\/:*?"<>|]/g, '_');
  const ext = item.format || (item.path.toLowerCase().endsWith('.jpg') ? 'jpg' : 'png');
  saveImageFile(trialDisplaySrc(item), `${safeName}_公式照_${portraitPreset.value}_${item.seed}.${ext}`);
}

function previewPortraitLightbox(src: string, prompt = ''): void {
  if (!src) return;
  openLightbox({ src, prompt });
}

function stepTrial(delta: number): void {
  const len = activeTrials.value.length;
  if (len <= 1) return;
  trialIndex.value = (trialIndex.value + delta + len) % len;
}

function onTrialTouchStart(e: TouchEvent): void {
  if (e.touches.length === 1) touchStartX = e.touches[0].clientX;
}
function onTrialTouchEnd(e: TouchEvent): void {
  if (!e.changedTouches.length) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  if (Math.abs(dx) >= 40) {
    stepTrial(dx < 0 ? 1 : -1);
  }
}

onBeforeUnmount(() => {
  cancelPortraitTrial();
  clearTransientTrials();
});

/* —— 弹窗打开 / 关闭 / 保存 —— */
function openEntry(entry: CharTagEntry, scope: Scope) {
  cancelPortraitTrial();
  clearTransientTrials();
  editingName.value = entry.name;
  editingScope.value = scope;
  draftScope.value = scope;
  draft.value = {
    name: entry.name,
    fields: { ...emptyCharFields(), ...entry.fields },
    raw: entry.raw,
    nl: entry.nl,
    uc: entry.uc ?? '',
  };
  draftSource.value = entry.source;
  draftDesc.value = entry.desc;
  historyOpen.value = false;
  fieldsOpen.value = false;
  portraitOpen.value = false;
  portraitError.value = '';
  coverImportMenuOpen.value = false;
  coverGalleryOpen.value = false;
  confirmClearCoverOpen.value = false;
  pendingDeleteTrial.value = null;
}

function addEntry(scope: Scope = 'chat') {
  cancelPortraitTrial();
  clearTransientTrials();
  editingName.value = null;
  editingScope.value = scope;
  draftScope.value = scope;
  draft.value = { name: '', fields: emptyCharFields(), raw: '', nl: '', uc: '' };
  draftSource.value = 'manual';
  draftDesc.value = '';
  historyOpen.value = false;
  fieldsOpen.value = true;
  portraitOpen.value = false;
  portraitError.value = '';
  coverImportMenuOpen.value = false;
  coverGalleryOpen.value = false;
  confirmClearCoverOpen.value = false;
  pendingDeleteTrial.value = null;
}

/* —— 分区折叠 —— */
const COLLAPSE_KEYS: Record<'global' | 'chat', string> = {
  global: 'bbi.ui.charGlobalCollapsed.v1',
  chat: 'bbi.ui.charChatCollapsed.v1',
};
function loadCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function persistCollapsed(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* localStorage 不可用时仅本次会话生效 */
  }
}
const globalCollapsed = ref(loadCollapsed(COLLAPSE_KEYS.global));
const chatCollapsed = ref(loadCollapsed(COLLAPSE_KEYS.chat));
function toggleFold(scope: 'global' | 'chat') {
  const target = scope === 'global' ? globalCollapsed : chatCollapsed;
  target.value = !target.value;
  persistCollapsed(COLLAPSE_KEYS[scope], target.value);
}
const globalFoldable = computed(() => globalCharTagLib.entries.length > 0);
const globalShown = computed(() => !globalCollapsed.value || !globalFoldable.value);
const chatFoldable = computed(() => chatEntries.value.length > 0);
const chatShown = computed(() => !chatCollapsed.value || !chatFoldable.value);

function closeEntry() {
  cancelPortraitTrial();
  clearTransientTrials();
  editingName.value = null;
  draft.value = null;
  regenerating.value = false;
  historyOpen.value = false;
  fieldsOpen.value = false;
  portraitOpen.value = false;
  coverImportMenuOpen.value = false;
  coverGalleryOpen.value = false;
  confirmClearCoverOpen.value = false;
  pendingDeleteTrial.value = null;
}

function markManual() {
  draftSource.value = 'manual';
  draftDesc.value = '';
}

function onFieldInput() {
  if (draft.value && CHAR_TAG_FIELDS.some(f => draft.value!.fields[f].trim())) {
    draft.value.raw = '';
  }
  markManual();
}

function sendCurrentCharToStudio() {
  const d = draft.value;
  if (!d) return;
  const charName = d.name.trim() || editingName.value || '';
  const tagText = combinedTagText.value.trim();
  const cover = savedPortraitPath.value;
  closeEntry();
  sendToStudio({
    mode: 'txt2img',
    sourceHint: 'character',
    linkedCharName: charName,
    ...(cover
      ? {
          preciseRefImageUrl: charPortraitSrc(cover),
          imageKey: cover,
          preciseRefName: `${charName || '角色'} · 公式照`,
          preciseRefType: 'character' as const,
        }
      : {}),
    ...(tagText
      ? {
          characters: [
            {
              name: charName || '角色',
              tag: tagText,
              nl: d.nl.trim(),
              ...(d.uc.trim() ? { uc: d.uc.trim() } : {}),
            },
          ],
        }
      : {}),
  });
}

function confirmEntry() {
  const d = draft.value;
  if (!d) return;
  const name = d.name.trim();
  if (!name) {
    toastr.warning('角色名不能为空', '柏宝绘');
    return;
  }
  if (!combinedTagText.value.trim()) {
    toastr.warning('至少填一个外貌字段或整段外貌 tag', '柏宝绘');
    return;
  }
  const cleanUc = d.uc.trim();
  const entryData: CharTagEntry = {
    name,
    fields: d.fields,
    raw: d.raw,
    nl: d.nl,
    ...(cleanUc ? { uc: cleanUc } : {}),
    source: draftSource.value,
    desc: draftDesc.value,
    history: [],
  };
  const ok =
    draftScope.value === 'studio'
      ? upsertStudioChar(entryData, editingName.value ?? undefined)
      : draftScope.value === 'global'
        ? upsertGlobalCharTag(entryData, editingName.value ?? undefined)
        : upsertCharTag(entryData, editingName.value ?? undefined, { recordChanges: true });
  if (ok) {
    if (editingName.value && editingName.value !== name) {
      const oldKey = charPortraitKey(draftScope.value, editingName.value, currentChatId());
      const newKey = charPortraitKey(draftScope.value, name, currentChatId());
      const prevPath = oldKey ? removeCharPortrait(oldKey) : '';
      if (prevPath && newKey) setCharPortrait(newKey, prevPath);
      if (oldKey && newKey) migrateCharPortraitHistory(oldKey, newKey);
    }
    closeEntry();
  }
}

/* —— 删除:二次确认 —— */
const confirmDeleteOpen = ref(false);
function askRemove() {
  confirmDeleteOpen.value = true;
}
function confirmRemove() {
  confirmDeleteOpen.value = false;
  if (!editingName.value) return;
  const oldKey = charPortraitKey(editingScope.value, editingName.value, currentChatId());
  if (editingScope.value === 'studio') removeStudioChar(editingName.value);
  else if (editingScope.value === 'global') removeGlobalCharTag(editingName.value);
  else removeCharTag(editingName.value);
  if (oldKey) {
    const oldPath = removeCharPortrait(oldKey);
    if (oldPath) void deleteUserImage(oldPath).catch(() => {});
    for (const histPath of clearCharPortraitHistory(oldKey)) {
      void deleteUserImage(histPath).catch(() => {});
    }
  }
  closeEntry();
}

/* —— 提升为全局 / 复制到本聊天 —— */
const confirmPromoteOpen = ref(false);
function askPromote() {
  confirmPromoteOpen.value = true;
}
function confirmPromote() {
  confirmPromoteOpen.value = false;
  if (!editingName.value) return;
  if (promoteCharTagToGlobal(editingName.value)) {
    const chatKey = charPortraitKey('chat', editingName.value, currentChatId());
    const globalKey = charPortraitKey('global', editingName.value, currentChatId());
    const chatPath = chatKey ? removeCharPortrait(chatKey) : '';
    if (chatPath && globalKey && !getCharPortrait(globalKey)) {
      setCharPortrait(globalKey, chatPath);
    }
    if (chatKey && globalKey) migrateCharPortraitHistory(chatKey, globalKey);
    toastr.success(`「${editingName.value}」已提升为全局角色,所有聊天生效`, '柏宝绘');
  }
  closeEntry();
}

function copyToChat() {
  if (!editingName.value) return;
  const name = editingName.value;
  if (copyGlobalCharTagToChat(name)) {
    toastr.success(`已把「${name}」复制到本聊天,之后本聊天以副本为准`, '柏宝绘');
  }
  closeEntry();
}

async function regenerateFromBook() {
  const d = draft.value;
  if (!d) return;
  const name = d.name.trim();
  if (!name) {
    toastr.warning('先填写角色名', '柏宝绘');
    return;
  }
  const ctx = getContext();
  const floor = (ctx?.chat.length ?? 0) - 1;
  if (!ctx || floor < 0) {
    toastr.info('当前没有打开的聊天', '柏宝绘');
    return;
  }
  regenerating.value = true;
  try {
    const memory = readBookMemory(floor, ctx.chat[floor]?.mes ?? '', ctx.name1);
    const role = memory?.roles.find(r => r.name === name);
    if (!role?.desc) {
      toastr.info('柏宝书最新状态里没有该角色的外貌记录,可手动填写', '柏宝绘');
      return;
    }
    const [result] = await generateCharTags([{ name, desc: role.desc }]);
    if (!result) {
      toastr.warning('模型没有返回该角色的 tag,请重试或手动填写', '柏宝绘');
      return;
    }
    const fields = { ...emptyCharFields(), ...result.fields };
    d.fields = fields;
    d.raw = '';
    draftSource.value = 'book';
    draftDesc.value = role.desc;
    toastr.success('已按柏宝书最新外貌生成,点「完成」保存', '柏宝绘');
  } catch (error) {
    toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
  } finally {
    regenerating.value = false;
  }
}

function fieldLabel(field: CharTagChangeRecord['field']): string {
  if (field === 'new') return '建档';
  if (field === 'raw') return '整串';
  if (field === 'nl') return '自然语言';
  if (field === 'uc') return '角色负面词';
  return CHAR_TAG_FIELD_LABELS[field];
}

function askRollback(record: CharTagChangeRecord) {
  if (!editingName.value) return;
  pendingRollback.value = { name: editingName.value, record };
  confirmRollbackOpen.value = true;
}

function confirmRollback() {
  confirmRollbackOpen.value = false;
  const p = pendingRollback.value;
  pendingRollback.value = null;
  if (!p) return;
  if (rollbackCharTag(p.name, p.record)) {
    const latest = findCharTag(p.name);
    if (latest && draft.value && editingName.value === p.name) {
      draft.value = {
        name: draft.value.name,
        fields: { ...emptyCharFields(), ...latest.fields },
        raw: latest.raw,
        nl: latest.nl,
        uc: latest.uc ?? '',
      };
      draftSource.value = latest.source;
      draftDesc.value = latest.desc;
    }
    toastr.success(`已回滚「${p.name}」的${fieldLabel(p.record.field)}变更`, '柏宝绘');
  } else {
    toastr.warning('回滚失败:条目可能已删除', '柏宝绘');
  }
}

function sourceLabel(entry: CharTagEntry): string {
  return entry.source === 'book' ? '柏宝书' : entry.source === 'ai' ? 'AI 维护' : '手动';
}
</script>

<template>
  <section class="bbi-page">
    <div class="bbi-page-head">
      <div class="bbi-char-cat-tabs" role="tablist" aria-label="角色库分类">
        <button
          type="button"
          role="tab"
          class="bbi-char-cat-tab"
          :class="{ 'is-on': charCategoryTab === 'chatGroup' }"
          :aria-selected="charCategoryTab === 'chatGroup'"
          @click="charCategoryTab = 'chatGroup'"
        >
          聊天角色库
          <span class="bbi-char-cat-badge">{{ globalCharTagLib.entries.length + chatEntries.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="bbi-char-cat-tab"
          :class="{ 'is-on': charCategoryTab === 'studioGroup' }"
          :aria-selected="charCategoryTab === 'studioGroup'"
          @click="charCategoryTab = 'studioGroup'"
        >
          <Icon name="studio" :size="13" />
          绘台角色库
          <span v-if="studioCharEntries.length" class="bbi-char-cat-badge">{{ studioCharEntries.length }}</span>
        </button>
      </div>
    </div>
    <hr class="bbi-rule" />

    <template v-if="charCategoryTab === 'chatGroup'">
    <p class="bbi-field-hint">
      角色固定外貌库:生成 tag 时 AI 照抄库中字段,@角色名 占位符也会被替换为库中最新外貌,稳定不漂移。
    </p>

    <!-- ===== 全局角色库 ===== -->
    <div class="bbi-char-section">
      <div class="bbi-char-section-head">
        <button
          class="bbi-fold-head"
          type="button"
          :class="{ 'is-static': !globalFoldable }"
          :disabled="!globalFoldable"
          :aria-expanded="globalShown"
          :title="globalFoldable ? (globalShown ? '收起全局角色库' : '展开全局角色库') : ''"
          @click="toggleFold('global')"
        >
          <Icon v-if="globalFoldable" name="chevron" class="bbi-fold-caret" :class="{ 'is-collapsed': !globalShown }" />
          <span class="bbi-field-label">全局角色库</span>
          <span v-if="globalFoldable" class="bbi-count">{{ globalCharTagLib.entries.length }}</span>
        </button>
        <button class="bbi-add-mini" type="button" title="添加全局角色" @click="addEntry('global')">
          <Icon name="plus" />
        </button>
      </div>
      <div class="bbi-fold-wrap" :class="{ 'is-collapsed': !globalShown }">
        <div class="bbi-fold-inner">
          <p class="bbi-field-hint">
            所有聊天生效,仅手动维护——AI 不会修改全局角色,适合玩家角色等固定形象。本聊天有同名角色时以本聊天为准。
          </p>
          <ul v-if="globalCharTagLib.entries.length" class="bbi-char-grid">
            <li v-for="entry in globalCharTagLib.entries" :key="entry.name" class="bbi-char-card">
              <button class="bbi-char-card-btn" type="button" @click="openEntry(entry, 'global')">
                <span class="bbi-char-card-body">
                  <img
                    v-if="entryPortraitPath(entry.name, 'global')"
                    class="bbi-char-avatar"
                    :src="charPortraitSrc(entryPortraitPath(entry.name, 'global'))"
                    :alt="entry.name"
                    loading="lazy"
                  />
                  <span class="bbi-char-card-info">
                    <span class="bbi-char-card-head">
                      <span class="bbi-char-name">{{ entry.name }}</span>
                      <span class="bbi-char-pills">
                        <span class="bbi-char-pill is-global">全局</span>
                        <span v-if="charTagBaseNames.has(entry.name)" class="bbi-char-pill is-override" title="本聊天有同名角色,当前聊天以本聊天的为准">
                          本聊天已覆盖
                        </span>
                      </span>
                    </span>
                    <span v-if="chipsOf(entry).length" class="bbi-char-chips">
                      <span v-for="chip in chipsOf(entry)" :key="chip.label" class="bbi-chip" :title="chip.label">
                        {{ chip.value }}
                      </span>
                    </span>
                    <span v-else class="bbi-char-raw">{{ entry.raw }}</span>
                  </span>
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="bbi-char-empty">
            还没有全局角色。在本聊天角色的编辑弹窗里点「提升为全局」,或点右上角「+」添加。
          </p>
        </div>
      </div>
    </div>

    <!-- ===== 本聊天角色 ===== -->
    <div class="bbi-char-section">
      <div class="bbi-char-section-head">
        <button
          class="bbi-fold-head"
          type="button"
          :class="{ 'is-static': !chatFoldable }"
          :disabled="!chatFoldable"
          :aria-expanded="chatShown"
          :title="chatFoldable ? (chatShown ? '收起本聊天角色' : '展开本聊天角色') : ''"
          @click="toggleFold('chat')"
        >
          <Icon v-if="chatFoldable" name="chevron" class="bbi-fold-caret" :class="{ 'is-collapsed': !chatShown }" />
          <span class="bbi-field-label">本聊天角色</span>
          <span v-if="chatFoldable" class="bbi-count">{{ chatEntries.length }}</span>
        </button>
        <button class="bbi-add-mini" type="button" title="添加本聊天角色" @click="addEntry('chat')">
          <Icon name="plus" />
        </button>
      </div>
      <div class="bbi-fold-wrap" :class="{ 'is-collapsed': !chatShown }">
        <div class="bbi-fold-inner">
          <p class="bbi-field-hint">
            仅当前聊天生效:柏宝书角色自动建档,AI 随剧情报告永久变化;可查看历史并回滚。
          </p>
          <ul v-if="chatEntries.length" class="bbi-char-grid">
            <li v-for="entry in chatEntries" :key="entry.name" class="bbi-char-card">
              <button class="bbi-char-card-btn" type="button" @click="openEntry(entry, 'chat')">
                <span class="bbi-char-card-body">
                  <img
                    v-if="entryPortraitPath(entry.name, 'chat')"
                    class="bbi-char-avatar"
                    :src="charPortraitSrc(entryPortraitPath(entry.name, 'chat'))"
                    :alt="entry.name"
                    loading="lazy"
                  />
                  <span class="bbi-char-card-info">
                    <span class="bbi-char-card-head">
                      <span class="bbi-char-name">{{ entry.name }}</span>
                      <span class="bbi-char-pills">
                        <span
                          class="bbi-char-pill"
                          :class="{ 'is-book': entry.source === 'book', 'is-ai': entry.source === 'ai' }"
                        >
                          {{ sourceLabel(entry) }}
                        </span>
                        <span v-if="globalNameSet.has(entry.name)" class="bbi-char-pill is-override" title="与全局库同名,当前聊天以本条为准">
                          覆盖全局
                        </span>
                        <span
                          v-if="entry.history.length"
                          class="bbi-char-history-badge"
                          :title="`${entry.history.length} 条变更记录,点卡片查看`"
                        >
                          <Icon name="history" />{{ entry.history.length }}
                        </span>
                      </span>
                    </span>
                    <span v-if="chipsOf(entry).length" class="bbi-char-chips">
                      <span v-for="chip in chipsOf(entry)" :key="chip.label" class="bbi-chip" :title="chip.label">
                        {{ chip.value }}
                      </span>
                    </span>
                    <span v-else class="bbi-char-raw">{{ entry.raw }}</span>
                  </span>
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="bbi-char-empty">
            本聊天还没有角色。生成 tag 时柏宝书角色会自动建档,也可点右上角「+」手动补。
          </p>
        </div>
      </div>
    </div>
    </template>

    <!-- ===== 独立绘台角色库（与聊天角色库完全隔离） ===== -->
    <template v-else>
      <div class="bbi-char-section">
        <div class="bbi-char-section-head">
          <div class="bbi-fold-head is-static">
            <span class="bbi-field-label">绘台专属角色库</span>
            <span v-if="studioCharEntries.length" class="bbi-count">{{ studioCharEntries.length }}</span>
          </div>
          <button class="bbi-add-mini" type="button" title="添加绘台角色" @click="addEntry('studio')">
            <Icon name="plus" />
          </button>
        </div>
        <p class="bbi-field-hint">
          完全独立于聊天角色库，不会影响任何聊天正文生图；专供在「绘台」里自由创作 OC、管理外貌、角色 UC 与公式照参考。
        </p>
        <ul v-if="studioCharEntries.length" class="bbi-char-grid">
          <li v-for="entry in studioCharEntries" :key="entry.name" class="bbi-char-card">
            <button class="bbi-char-card-btn" type="button" @click="openEntry(entry, 'studio')">
              <span class="bbi-char-card-body">
                <img
                  v-if="entryPortraitPath(entry.name, 'studio')"
                  class="bbi-char-avatar"
                  :src="charPortraitSrc(entryPortraitPath(entry.name, 'studio'))"
                  :alt="entry.name"
                  loading="lazy"
                />
                <span class="bbi-char-card-info">
                  <span class="bbi-char-card-head">
                    <span class="bbi-char-name">{{ entry.name }}</span>
                    <span class="bbi-char-pills">
                      <span class="bbi-char-pill is-global">绘台</span>
                      <span v-if="entry.uc" class="bbi-char-pill">UC</span>
                    </span>
                  </span>
                  <span v-if="chipsOf(entry).length" class="bbi-char-chips">
                    <span v-for="chip in chipsOf(entry)" :key="chip.label" class="bbi-chip" :title="chip.label">
                      {{ chip.value }}
                    </span>
                  </span>
                  <span v-else class="bbi-char-raw">{{ entry.raw }}</span>
                </span>
              </span>
            </button>
          </li>
        </ul>
        <p v-else class="bbi-char-empty">
          还没有绘台专属角色。点右上角「+」新建，即可在绘台的「角色库」中随时一键调用。
        </p>
      </div>
    </template>

    <!-- ===== 角色编辑弹窗（顺序：角色名 → 角色公式照封面与可展开试画 → 整段总 tag → 可折叠分项字段） ===== -->
    <ModalMask :open="!!draft" @close="closeEntry">
      <div v-if="draft" class="bbi-modal bbi-char-modal" role="dialog" aria-modal="true" aria-label="编辑角色">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">
            {{ editingName ? '编辑角色' : '添加角色' }}
            <span v-if="editingName" class="bbi-char-pill" :class="editingScope === 'global' || editingScope === 'studio' ? 'is-global' : 'is-chat'">
              {{ editingScope === 'studio' ? '绘台' : editingScope === 'global' ? '全局' : '本聊天' }}
            </span>
          </span>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="closeEntry">
            <Icon name="close" />
          </button>
        </header>

        <!-- 作用域:仅新建时可选 -->
        <div v-if="!editingName" class="bbi-modal-field">
          <span class="bbi-modal-label">保存到</span>
          <div class="bbi-segmented">
            <button class="bbi-seg" :class="{ 'is-on': draftScope === 'chat' }" type="button" @click="draftScope = 'chat'">
              本聊天
            </button>
            <button class="bbi-seg" :class="{ 'is-on': draftScope === 'global' }" type="button" @click="draftScope = 'global'">
              全局
            </button>
            <button class="bbi-seg" :class="{ 'is-on': draftScope === 'studio' }" type="button" @click="draftScope = 'studio'">
              绘台
            </button>
          </div>
          <span class="bbi-field-hint">
            {{
              draftScope === 'studio'
                ? '绘台：独立于聊天角色库，专供绘台自由创作与参考，不参与聊天自动生图。'
                : draftScope === 'global'
                  ? '全局:所有聊天生效,AI 不会修改,tag 有问题需手动改。'
                  : '本聊天:仅当前聊天,AI 可随剧情自动变更。'
            }}
          </span>
        </div>

        <!-- 1. 角色名 -->
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">角色名</span>
          <input v-model="draft.name" class="bbi-input" placeholder="与正文/柏宝书中的名字一致" @input="markManual" />
        </label>

        <!-- 2. 角色公式照封面 + 可展开试画修改区（紧跟角色名下方） -->
        <section class="bbi-char-portrait">
          <!-- 顶部封面名片条 -->
          <div class="bbi-char-cover-bar">
            <div
              class="bbi-char-cover-thumb"
              :class="{ 'is-empty': !savedPortraitPath }"
              :title="savedPortraitPath ? '点击 1:1 放大查看角色封面' : '尚未设置角色封面'"
              @click="savedPortraitPath && previewPortraitLightbox(charPortraitSrc(savedPortraitPath), combinedTagText)"
            >
              <img
                v-if="savedPortraitPath"
                class="bbi-char-cover-img"
                :src="charPortraitSrc(savedPortraitPath)"
                alt="角色封面公式照"
              />
              <Icon v-else name="characters" :size="20" />
            </div>

            <div class="bbi-char-cover-info">
              <div class="bbi-char-cover-title">
                <span>角色公式照</span>
                <span v-if="savedPortraitPath" class="bbi-char-cover-pill">已设封面</span>
              </div>
              <p class="bbi-char-cover-desc">
                {{ savedPortraitPath ? '点击左侧照片可 1:1 放大；试画历史与封面分开保存。' : '展开试画公式照，直观验收外貌词与画师串配合并挑选封面。' }}
              </p>
              <div class="bbi-char-cover-acts">
                <button
                  class="bbi-btn bbi-btn-sm"
                  :class="{ 'bbi-btn-primary': !portraitOpen }"
                  type="button"
                  @click="portraitOpen = !portraitOpen"
                >
                  <Icon name="sparkles" :size="12" />
                  {{ portraitOpen ? '收起试画' : '试画公式照' }}
                </button>
                <div class="bbi-char-import-wrap">
                  <button
                    class="bbi-btn bbi-btn-sm"
                    type="button"
                    :disabled="portraitSaving"
                    :aria-expanded="coverImportMenuOpen"
                    @click.stop="toggleCoverImportMenu"
                  >
                    <Icon name="download" :size="12" />
                    {{ portraitSaving ? '保存中…' : '导入封面' }}
                    <Icon name="chevron" :size="11" class="bbi-char-import-caret" :class="{ 'is-open': coverImportMenuOpen }" />
                  </button>
                  <div v-if="coverImportMenuOpen" class="bbi-char-import-backdrop" @click="coverImportMenuOpen = false" />
                  <div v-if="coverImportMenuOpen" class="bbi-char-import-menu" role="menu">
                    <button class="bbi-char-import-item" type="button" role="menuitem" @click="triggerCoverFileUpload">
                      <Icon name="upload" :size="13" /> 本地上传图片
                    </button>
                    <button class="bbi-char-import-item" type="button" role="menuitem" @click="openCoverGalleryPicker">
                      <Icon name="gallery" :size="13" /> 从图库挑选
                    </button>
                  </div>
                </div>
                <button
                  v-if="savedPortraitPath || combinedTagText.trim()"
                  class="bbi-btn bbi-btn-sm"
                  type="button"
                  title="带入角色外貌、UC 与公式照一键导入绘台"
                  @click="sendCurrentCharToStudio"
                >
                  <Icon name="send-studio" :size="12" />
                  绘台
                </button>
                <input
                  ref="coverFileInput"
                  class="bbi-sr-only"
                  type="file"
                  accept="image/*"
                  @change="onCoverFilePicked"
                />
                <button
                  v-if="savedPortraitPath"
                  class="bbi-btn bbi-btn-sm bbi-btn-danger"
                  type="button"
                  @click="askClearSavedPortrait"
                >
                  移除封面
                </button>
              </div>
            </div>
          </div>

          <!-- 展开态：试画参数 + 按构图类型保存的可滑动历史画廊 -->
          <div v-if="portraitOpen" class="bbi-char-portrait-body">
            <div class="bbi-char-portrait-controls">
              <div class="bbi-segmented bbi-char-portrait-seg" role="tablist" aria-label="公式照构图">
                <button
                  v-for="p in PORTRAIT_PRESETS"
                  :key="p.id"
                  class="bbi-seg"
                  :class="{ 'is-on': portraitPreset === p.id }"
                  type="button"
                  role="tab"
                  :aria-selected="portraitPreset === p.id"
                  @click="portraitPreset = p.id"
                >
                  {{ p.label }}
                  <span v-if="trialsForPreset(p.id).length" class="bbi-char-seg-count">
                    {{ trialsForPreset(p.id).length }}
                  </span>
                </button>
              </div>

              <!-- 联动「挑选画师串」画廊弹窗（零原生 WebView 下拉） -->
              <div v-if="isNaiBackend" class="bbi-char-artist-box">
                <button
                  class="bbi-char-artist-trigger"
                  :class="{ 'is-active': !!portraitArtistId }"
                  type="button"
                  title="打开挑选画师串画廊，临时换串试画公式照（不动全局方案）"
                  @click="portraitArtistPickerOpen = true"
                >
                  <Icon v-if="displayPortraitArtistIsRandom" name="shuffle" :size="13" />
                  <img v-else-if="portraitArtistPreview" class="bbi-char-artist-thumb" :src="portraitArtistPreview" alt="" />
                  <Icon v-else name="palette" :size="13" />
                  <span class="bbi-char-artist-name">{{ portraitArtistLabel }}</span>
                  <span class="bbi-char-artist-action">换串</span>
                </button>
                <button
                  v-if="portraitArtistId"
                  class="bbi-icon-mini bbi-char-xs-icon"
                  type="button"
                  title="恢复跟随当前方案画师串"
                  @click="portraitArtistId = ''"
                >
                  <Icon name="close" :size="12" />
                </button>
              </div>
            </div>

            <div class="bbi-char-portrait-row">
              <input
                v-model="portraitExtraTags"
                class="bbi-input bbi-char-portrait-extra"
                type="text"
                placeholder="可选临时附词（如：smile, white shirt；不影响角色档案）"
                @keydown.enter.prevent="runPortraitTrial"
              />
              <button
                v-if="!portraitBusy"
                class="bbi-btn bbi-btn-sm bbi-btn-primary"
                type="button"
                :disabled="!combinedTagText.trim()"
                @click="runPortraitTrial"
              >
                <Icon name="sparkles" :size="12" /> {{ activeTrials.length ? '再试一张' : '开始试画' }}
              </button>
              <button v-else class="bbi-btn bbi-btn-sm" type="button" @click="cancelPortraitTrial">
                取消
              </button>
            </div>

            <p v-if="portraitBusy" class="bbi-char-portrait-status">
              <span class="bbi-char-portrait-spin" />
              {{ portraitStatus || '正在试画公式照…' }}
            </p>
            <p v-if="portraitError" class="bbi-char-portrait-error">{{ portraitError }}</p>

            <!-- 按构图类型保存的试画结果画廊（支持左右滑动挑选，与封面完全分开） -->
            <div v-if="shownTrial" class="bbi-char-trial-gallery">
              <div class="bbi-char-trial-stage">
                <div
                  class="bbi-char-trial-frame"
                  title="点击 1:1 放大"
                  @click="previewPortraitLightbox(trialDisplaySrc(shownTrial), shownTrial.promptSummary || combinedTagText)"
                  @touchstart.passive="onTrialTouchStart"
                  @touchend.passive="onTrialTouchEnd"
                >
                  <img class="bbi-char-trial-img" :src="trialDisplaySrc(shownTrial)" alt="公式照试画结果" />
                </div>

                <div class="bbi-char-trial-meta">
                  <div class="bbi-char-trial-info">
                    <span class="bbi-char-trial-artist">{{ shownTrial.artistLabel || '当前方案' }}</span>
                    <span class="bbi-char-trial-seed">Seed #{{ shownTrial.seed }}</span>
                    <span v-if="activeTrials.length > 1" class="bbi-char-trial-seed">
                      {{ trialIndex + 1 }} / {{ activeTrials.length }}
                    </span>
                  </div>
                  <p class="bbi-char-trial-tip">
                    点击图片可 1:1 放大；各构图类型的试画自动分开留存，可左右滑动或点下方缩略条挑选。
                  </p>
                  <div class="bbi-char-trial-acts">
                    <button
                      class="bbi-btn bbi-btn-sm bbi-btn-primary"
                      type="button"
                      :disabled="portraitSaving"
                      @click="applyTrialAsCover(shownTrial)"
                    >
                      <Icon name="check" :size="12" /> {{ portraitSaving ? '保存中…' : '设为角色封面' }}
                    </button>
                    <button class="bbi-btn bbi-btn-sm" type="button" @click="downloadTrialItem(shownTrial)">
                      <Icon name="download" :size="12" /> 下载
                    </button>
                    <button
                      class="bbi-btn bbi-btn-sm bbi-btn-danger"
                      type="button"
                      title="删除这条试画记录（不影响已设的角色封面）"
                      @click="askDeleteTrialItem(shownTrial)"
                    >
                      <Icon name="trash" :size="12" />
                    </button>
                  </div>
                </div>
              </div>

              <!-- 底部缩略图胶片条（多于 1 张时可直接点选） -->
              <div v-if="activeTrials.length > 1" class="bbi-char-trial-strip">
                <button
                  v-for="(item, idx) in activeTrials"
                  :key="item.id"
                  class="bbi-char-strip-item"
                  :class="{ 'is-on': idx === trialIndex }"
                  type="button"
                  @click="trialIndex = idx"
                >
                  <img :src="trialDisplaySrc(item)" alt="" loading="lazy" />
                </button>
              </div>
            </div>
            <p v-else-if="!portraitBusy" class="bbi-char-trial-empty">
              当前构图类型还没有试画记录，点上方「开始试画」生成第一张公式照。
            </p>
            <p class="bbi-char-portrait-disclaimer">
              绘图模型的单人公式照效果不完全等同于文生图效果，同时人物形象依然会有随机浮动，请以实际效果为准。
            </p>
          </div>
        </section>

        <!-- 3. 整段外貌总 tag（直接可编辑保存，无需展开分项字段） -->
        <div class="bbi-modal-field">
          <div class="bbi-char-total-head">
            <span class="bbi-modal-label">外貌总 tag（可直接编辑保存）</span>
            <span v-if="draftIsRaw" class="bbi-char-preview-mode">整段编辑</span>
            <span v-else-if="filledFieldCount" class="bbi-char-preview-mode">来自 {{ filledFieldCount }} 项字段</span>
          </div>
          <BbiTextarea
            v-model="combinedTagText"
            :rows="2"
            :max-rows="6"
            mono
            placeholder="1girl, long black hair, red eyes, pale skin, petite"
          />
          <span class="bbi-field-hint">直接改总串即可点「完成」保存；也可展开下方分项字段按类别填写。</span>
        </div>

        <!-- 3.5 角色专属负面词（UC，可选，NAI 4.5 / V5 自动随角色生效） -->
        <div class="bbi-modal-field">
          <div class="bbi-char-total-head">
            <span class="bbi-modal-label">角色负面词（UC，可选）</span>
            <span class="bbi-char-preview-mode">NAI 4.5 / V5 生效</span>
          </div>
          <BbiTextarea
            v-model="draft.uc"
            :rows="1"
            :max-rows="4"
            mono
            placeholder="仅排除该角色不需要的特征，如 glasses, hat, blonde hair（V5 Medium 由官方锁定忽略）"
            @input="markManual"
          />
        </div>

        <!-- 4. 可折叠单项外貌字段与自然语言（默认收起，面板简洁且功能零丢失） -->
        <section class="bbi-char-fields-fold">
          <button
            class="bbi-char-fields-toggle"
            type="button"
            :aria-expanded="fieldsOpen"
            @click="fieldsOpen = !fieldsOpen"
          >
            <Icon name="chevron" :size="13" class="bbi-char-fields-caret" :class="{ 'is-open': fieldsOpen }" />
            <span>分项外貌字段 & 自然语言</span>
            <span class="bbi-char-fields-sub">
              {{ fieldsOpen ? '收起' : filledFieldCount ? `已填 ${filledFieldCount} 项` : '按性别/头发/眼睛等分项填写' }}
            </span>
          </button>

          <div v-if="fieldsOpen" class="bbi-char-fields-body">
            <span v-if="draftIsRaw" class="bbi-field-hint">
              当前处于整段编辑模式；若在下方填写分项字段，总 tag 将改按分项字段重新拼接。
            </span>
            <div class="bbi-char-form">
              <label
                v-for="f in CHAR_TAG_FIELDS"
                :key="f"
                class="bbi-char-form-row"
                :class="{ 'is-wide': f === 'outfit' }"
              >
                <span class="bbi-char-form-label">{{ CHAR_TAG_FIELD_LABELS[f] }}</span>
                <input
                  v-model="draft.fields[f]"
                  class="bbi-input"
                  :placeholder="FIELD_PLACEHOLDERS[f]"
                  @input="onFieldInput"
                />
              </label>
            </div>
            <span class="bbi-field-hint">只写固定基础特征;服装、表情、动作不入库,每次按剧情生成。</span>

            <label class="bbi-modal-field">
              <span class="bbi-modal-label">自然语言外貌(可选)</span>
              <BbiTextarea
                v-model="draft.nl"
                :rows="2"
                :max-rows="4"
                mono
                placeholder="一句连贯英文外貌描述,自然语言模式下替换 nl 里的 @角色名 用;留空则用 tag 串替换"
                @input="markManual"
              />
            </label>
          </div>
        </section>

        <!-- 变更历史:仅本聊天条目 -->
        <div v-if="editingHistory.length" class="bbi-char-history">
          <button class="bbi-char-history-toggle" type="button" @click="historyOpen = !historyOpen">
            <span class="bbi-char-history-caret" :class="{ 'is-open': historyOpen }"><Icon name="chevron" /></span>
            变更历史({{ editingHistory.length }})
          </button>
          <ul v-if="historyOpen" class="bbi-char-history-list">
            <li v-for="(record, i) in [...editingHistory].reverse()" :key="i" class="bbi-char-history-item">
              <div class="bbi-char-history-main">
                <span class="bbi-char-history-field">{{ fieldLabel(record.field) }}</span>
                <span class="bbi-char-history-change">
                  <template v-if="record.from">{{ record.from }} → {{ record.to }}</template>
                  <template v-else>{{ record.to }}</template>
                </span>
                <span v-if="record.reason" class="bbi-char-history-reason">{{ record.reason }}</span>
                <span class="bbi-char-history-meta">{{ record.floor >= 0 ? `第${record.floor}楼` : '手动' }}·{{ new Date(record.at).toLocaleString() }}</span>
              </div>
              <button class="bbi-btn bbi-btn-sm" type="button" title="把该字段回滚到变更前的值" @click="askRollback(record)">
                回滚
              </button>
            </li>
          </ul>
        </div>

        <footer class="bbi-modal-foot">
          <button v-if="editingName" class="bbi-btn bbi-btn-danger" type="button" @click="askRemove">
            <Icon name="trash" /> 删除
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button
            v-if="editingName && editingScope === 'chat'"
            class="bbi-btn"
            type="button"
            title="把当前外貌快照进全局库,所有聊天生效;本聊天副本与变更记录将清除"
            @click="askPromote"
          >
            <Icon name="star" /> 提升为全局
          </button>
          <button
            v-if="editingName && editingScope === 'global'"
            class="bbi-btn"
            type="button"
            title="复制为本聊天副本:之后本聊天以副本为准,AI 可对其变更"
            @click="copyToChat"
          >
            <Icon name="copy" /> 复制到本聊天
          </button>
          <button
            class="bbi-btn"
            type="button"
            title="读取柏宝书最新状态里该角色的外貌,重新转换成字段"
            :disabled="regenerating"
            @click="regenerateFromBook"
          >
            <Icon name="refresh" /> {{ regenerating ? '生成中…' : '从柏宝书生成' }}
          </button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="confirmEntry">完成</button>
        </footer>

        <ConfirmDialog
          v-model:open="confirmDeleteOpen"
          title="删除角色"
          confirm-text="删除"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmRemove"
        >
          确定删除「{{ editingName }}」的固定外貌 tag 吗?之后生成时该角色的外貌将不再锚定。
        </ConfirmDialog>

        <ConfirmDialog
          v-model:open="confirmPromoteOpen"
          title="提升为全局"
          confirm-text="提升"
          confirm-icon="star"
          top-layer
          @confirm="confirmPromote"
        >
          把「{{ editingName }}」的当前外貌快照进全局库?之后所有聊天(包括本聊天)都以全局值为准,
          AI 不能再修改它;本聊天的副本与变更记录将被清除。
        </ConfirmDialog>

        <ConfirmDialog
          v-model:open="confirmClearCoverOpen"
          title="移除角色封面"
          confirm-text="移除"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmClearSavedPortrait"
        >
          确定移除当前角色封面吗？该操作不会删除已保存的试画历史。
        </ConfirmDialog>

        <ConfirmDialog
          v-model:open="confirmDeleteTrialOpen"
          title="删除试画记录"
          confirm-text="删除"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmDeleteTrialItem"
        >
          确定删除这张公式照试画记录吗？该操作不会影响已设为角色封面的图片。
        </ConfirmDialog>

        <CharCoverGalleryPicker
          v-model:open="coverGalleryOpen"
          :prefer-name="draft.name"
          @select="onPickGalleryCover"
        />

        <!-- 联动挑选画师串画廊弹窗（试画公式照临时选串，绝不改全局方案） -->
        <NaiArtistPicker
          v-if="isNaiBackend"
          v-model:open="portraitArtistPickerOpen"
          pick-only
          :selected-artist-id="portraitArtistId"
          title="挑选公式照试画画师串（不改全局方案）"
          @select="id => { portraitArtistId = id; }"
        />
      </div>
    </ModalMask>

    <!-- ===== 回滚确认 ===== -->
    <ConfirmDialog
      v-model:open="confirmRollbackOpen"
      title="回滚变更"
      confirm-text="回滚"
      tone="danger"
      top-layer
      @confirm="confirmRollback"
    >
      <template v-if="pendingRollback">
        把「{{ pendingRollback.name }}」的「{{ fieldLabel(pendingRollback.record.field) }}」从
        <code>{{ pendingRollback.record.to }}</code> 回滚到
        <code>{{ pendingRollback.record.from || '(空)' }}</code> ?
        建档记录的回滚会删除整个条目。
      </template>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.bbi-count {
  border: 0;
  padding: 7px 12px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}

.bbi-char-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 20px;
}
.bbi-char-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.bbi-fold-head {
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.bbi-fold-head.is-static {
  cursor: default;
}
.bbi-fold-caret {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition: transform 0.2s var(--bbi-ease), color 0.15s;
}
.bbi-fold-caret.is-collapsed {
  transform: rotate(-90deg);
}
.bbi-fold-head:hover:not(.is-static) .bbi-fold-caret,
.bbi-fold-head:focus-visible .bbi-fold-caret {
  color: var(--bbi-accent);
}

.bbi-fold-wrap {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 0.24s var(--bbi-ease);
}
.bbi-fold-wrap.is-collapsed {
  grid-template-rows: 0fr;
}
.bbi-fold-inner {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bbi-add-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-muted);
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}
.bbi-add-mini:hover {
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
}
.bbi-char-empty {
  margin: 0;
  padding: 14px 16px;
  border: 1px dashed var(--bbi-line);
  border-radius: var(--bbi-radius);
  color: var(--bbi-ink-muted);
  font-size: 12.5px;
}

/* —— 角色卡片网格 —— */
.bbi-char-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
}
.bbi-char-card {
  min-width: 0;
}
.bbi-char-card-btn {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  text-align: left;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease),
    transform var(--bbi-dur) var(--bbi-ease);
}
.bbi-char-card-btn:hover {
  border-color: var(--bbi-accent);
  box-shadow: 0 8px 20px -12px var(--bbi-overlay);
  transform: translateY(-1px);
}
.bbi-char-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.bbi-char-card-body {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  width: 100%;
  min-width: 0;
}
.bbi-char-avatar {
  flex: 0 0 auto;
  width: 50px;
  height: 66px;
  border-radius: 7px;
  object-fit: cover;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.bbi-char-card-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.bbi-char-name {
  font-size: 15px;
  font-weight: 600;
  word-break: break-word;
  min-width: 0;
}
.bbi-char-pills {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.bbi-char-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: var(--bbi-radius-pill);
  color: var(--bbi-ink-muted);
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  white-space: nowrap;
}
.bbi-char-pill.is-global {
  color: var(--bbi-accent-ink);
  background: var(--bbi-accent);
  border-color: transparent;
}
.bbi-char-pill.is-chat {
  color: var(--bbi-ink-soft);
}
.bbi-char-pill.is-book,
.bbi-char-pill.is-ai {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  border-color: transparent;
}
.bbi-char-pill.is-override {
  color: var(--bbi-warning);
  background: var(--bbi-warning-soft);
  border-color: transparent;
}

.bbi-char-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 52px;
  overflow: hidden;
}
.bbi-chip {
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  padding: 3px 9px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  border: 1px solid var(--bbi-line);
  white-space: nowrap;
}
.bbi-char-raw {
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  color: var(--bbi-ink-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.bbi-char-history-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.bbi-char-modal {
  max-width: min(calc(100vw - 16px), 620px);
}

/* —— 角色公式照名片条 + 展开试画 —— */
.bbi-char-portrait {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.bbi-char-cover-bar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.bbi-char-cover-thumb {
  flex: 0 0 auto;
  width: 60px;
  height: 80px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--bbi-ink-muted);
  cursor: zoom-in;
}
.bbi-char-cover-thumb.is-empty {
  border-style: dashed;
  cursor: default;
}
.bbi-char-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-char-cover-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.bbi-char-cover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-char-cover-pill {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.bbi-char-cover-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}

.bbi-char-cover-acts {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.bbi-char-import-wrap {
  position: relative;
  display: inline-flex;
}

.bbi-char-import-caret {
  transition: transform 0.16s var(--bbi-ease);
}
.bbi-char-import-caret.is-open {
  transform: rotate(180deg);
}

.bbi-char-import-backdrop {
  position: fixed;
  inset: 0;
  z-index: 20;
}

.bbi-char-import-menu {
  position: absolute;
  top: calc(100% + 5px);
  left: 0;
  z-index: 25;
  min-width: 138px;
  padding: 4px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  box-shadow: 0 10px 26px -10px var(--bbi-overlay);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bbi-char-import-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: calc(var(--bbi-radius-sm) - 2px);
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 12px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.bbi-char-import-item:hover {
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.bbi-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.bbi-char-portrait-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 9px;
  border-top: 1px dashed var(--bbi-line);
}

.bbi-char-portrait-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-char-portrait-seg {
  height: 30px;
}

.bbi-char-seg-count {
  margin-left: 3px;
  font-size: 10px;
  opacity: 0.78;
}

.bbi-char-artist-box {
  flex: 1 1 170px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
}

.bbi-char-artist-trigger {
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px 0 6px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  font-size: 12px;
  cursor: pointer;
}
.bbi-char-artist-trigger:hover,
.bbi-char-artist-trigger.is-active {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 7%, var(--bbi-surface));
}

.bbi-char-artist-thumb {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  object-fit: cover;
  border: 1px solid var(--bbi-line);
}

.bbi-char-artist-name {
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-char-artist-action {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--bbi-accent);
}

.bbi-char-xs-icon {
  width: 26px;
  height: 26px;
  font-size: 12px;
}

.bbi-char-portrait-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.bbi-char-portrait-extra {
  flex: 1 1 200px;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  font-size: 12px;
}

.bbi-char-portrait-status {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
}

.bbi-char-portrait-spin {
  width: 12px;
  height: 12px;
  border: 2px solid var(--bbi-line-strong);
  border-top-color: var(--bbi-accent);
  border-radius: 50%;
  animation: bbi-portrait-spin 0.7s linear infinite;
}
@keyframes bbi-portrait-spin {
  to {
    transform: rotate(360deg);
  }
}

.bbi-char-portrait-error {
  margin: 0;
  font-size: 12px;
  color: var(--bbi-danger);
}

/* 试画历史可滑动画廊 */
.bbi-char-trial-gallery {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bbi-char-trial-stage {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.bbi-char-trial-frame {
  position: relative;
  flex: 0 0 auto;
  width: 122px;
  aspect-ratio: 3 / 4;
  border-radius: 7px;
  overflow: hidden;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  cursor: zoom-in;
}

.bbi-char-trial-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-char-trial-meta {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bbi-char-trial-info {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.bbi-char-trial-artist {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-char-trial-seed {
  font-size: 11px;
  font-family: var(--bbi-font-mono);
  color: var(--bbi-ink-muted);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
}

.bbi-char-trial-tip {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}

.bbi-char-trial-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bbi-char-trial-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-top: 4px;
  border-top: 1px solid var(--bbi-line);
}

.bbi-char-strip-item {
  flex: 0 0 auto;
  width: 38px;
  height: 50px;
  padding: 0;
  border-radius: 5px;
  overflow: hidden;
  border: 2px solid transparent;
  background: var(--bbi-surface-2);
  cursor: pointer;
}
.bbi-char-strip-item.is-on {
  border-color: var(--bbi-accent);
}
.bbi-char-strip-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bbi-char-trial-empty {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}

.bbi-char-portrait-disclaimer {
  margin: 2px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
  opacity: 0.85;
}

/* —— 总 tag 头与可折叠分项字段 —— */
.bbi-char-total-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bbi-char-preview-mode {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--bbi-radius-pill);
  color: var(--bbi-ink-muted);
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
}

.bbi-char-fields-fold {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 9px 11px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.bbi-char-fields-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.bbi-char-fields-toggle:hover {
  color: var(--bbi-accent);
}

.bbi-char-fields-caret {
  color: var(--bbi-ink-muted);
  transform: rotate(-90deg);
  transition: transform 0.16s;
}
.bbi-char-fields-caret.is-open {
  transform: rotate(0deg);
}

.bbi-char-fields-sub {
  margin-left: auto;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
}

.bbi-char-fields-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--bbi-line);
}

.bbi-char-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 12px;
}
.bbi-char-form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.bbi-char-form-row.is-wide {
  grid-column: 1 / -1;
}
.bbi-char-form-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
}

/* —— 变更历史 —— */
.bbi-char-history {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bbi-char-history-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  border: 0;
  background: none;
  padding: 2px 6px;
  color: var(--bbi-ink-muted);
  font-size: 12px;
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  border-radius: var(--bbi-radius-sm);
}
.bbi-char-history-toggle:hover {
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
}
.bbi-char-history-caret {
  display: inline-flex;
  transition: transform var(--bbi-dur) var(--bbi-ease);
}
.bbi-char-history-caret.is-open {
  transform: rotate(180deg);
}
.bbi-char-history-list {
  list-style: none;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 240px;
  overflow-y: auto;
}
.bbi-char-history-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.bbi-char-history-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bbi-char-history-field {
  font-size: 11px;
  font-weight: 600;
  color: var(--bbi-accent);
}
.bbi-char-history-change {
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  color: var(--bbi-ink);
  word-break: break-word;
}
.bbi-char-history-reason {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}
.bbi-char-history-meta {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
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

.bbi-modal-foot {
  flex-wrap: wrap;
}
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

.bbi-char-cat-tabs {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bbi-char-cat-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border: 1px solid transparent;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease);
}
.bbi-char-cat-tab:hover {
  color: var(--bbi-ink);
  background: var(--bbi-surface-2);
}
.bbi-char-cat-tab.is-on {
  color: var(--bbi-ink);
  background: var(--bbi-surface);
  border-color: var(--bbi-line-strong);
}
.bbi-char-cat-badge {
  padding: 0 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 11px;
  font-weight: 600;
}

@media (max-width: 640px) {
  .bbi-char-grid {
    grid-template-columns: 1fr;
  }
  .bbi-char-form {
    grid-template-columns: 1fr;
  }
  .bbi-char-name {
    font-size: 14px;
  }
  .bbi-char-trial-stage {
    flex-direction: column;
  }
  .bbi-char-trial-frame {
    width: 100%;
    max-width: 220px;
    align-self: center;
  }
}
</style>
