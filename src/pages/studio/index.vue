<script setup lang="ts">
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import {
  augmentNaiImages,
  fitAugmentDimensions,
  isEnhanceMaxSupported,
  isNai5,
  NAI_AUGMENT_TOOLS,
  NAI_EMOTION_PRESETS,
  NAI_ENHANCE_MAGNITUDES,
  NAI_NOISE_SCHEDULES,
  NAI_SAMPLERS,
  naiFixedSettings,
  naiSamplers,
  naiSupportsInpaintStrength,
  naiSupportsOutfitRef,
  naiSupportsPreciseRef,
  naiV5UpscalePrice,
  naiV5UpscaleTargetSize,
  resolveEnhanceDimensions,
  upscaleNaiV5Image,
  type NaiAugmentReqType,
  type NaiEnhanceScale,
  type NaiResolvedPreciseRef,
} from '@/backends/nai';
import {
  centerToGridLabel,
  joinPromptSections,
  type CharPositionCenter,
} from '@/backends/naiPromptTools';
import {
  cloneNaiPlan,
  listAllNaiArtists,
  resolvePlanForGeneration,
} from '@/backends/naiOverride';
import {
  clampRefStrength,
  clampRefUnit,
  loadRefAssetData,
  NAI_PRECISE_REF_TYPES,
  preparePreciseRefBase64,
  type NaiPreciseRefType,
  type NaiRefAsset,
} from '@/backends/refLibraryStore';
import { parseSize, pickSize } from '@/backends/size';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import NaiQuotaBadge from '@/components/NaiQuotaBadge.vue';
import NaiWeightBar from '@/components/NaiWeightBar.vue';
import { acquireNaiSlot } from '@/floor/genQueue';
import { decideSeed, generateImage } from '@/generate';
import type { GenerationMeta } from '@/generationMeta';
import NaiArtistPicker from '@/pages/backend/panels/NaiArtistPicker.vue';
import CharCoverGalleryPicker from '@/pages/characters/CharCoverGalleryPicker.vue';
import StudioCharPosPicker from '@/pages/studio/StudioCharPosPicker.vue';
import StudioCompareSlider from '@/pages/studio/StudioCompareSlider.vue';
import StudioImportModal, { type StudioImportDecision } from '@/pages/studio/StudioImportModal.vue';
import StudioInpaintCanvas from '@/pages/studio/StudioInpaintCanvas.vue';
import {
  compositeFocusedInpaintToBase,
  compositeInpaintToBase,
  computeCoverCropRect,
  deduplicateCleanFilename,
  ensurePngImageBase64,
  inspectImageForMetadataClean,
  inspectImageForStudioImport,
  isFloorAnchorValidForCurrentChat,
  isStudioGalleryFolder,
  loadImageAsBase64,
  mapCharCenterToFocusedCrop,
  packCleanedImagesToZip,
  polishStudioPromptWithAi,
  prepareFocusedInpaintCrop,
  resizeImageToTarget,
  resolveFocusedInpaintPlan,
  saveStudioImageToGallery,
  setStudioImageAsCharCover,
  stripImageMetadataToBlob,
  STUDIO_UNCLASSIFIED_LABEL,
  studioCategoryFromFolder,
  suggestInpaintCropBoxFromMaskRgba,
  writeStudioImageBackToFloor,
  type InpaintCropBox,
  type StudioCleanExportFormat,
  type StudioCleanInspection,
  type StudioImportInspection,
} from '@/pages/studio/studioHelpers';
import {
  clearStudioWorkspaceSnapshot,
  getStudioMemorySnapshot,
  loadStudioWorkspaceSnapshot,
  saveStudioWorkspaceSnapshot,
  type StudioSessionSnapshot,
} from '@/pages/studio/studioSessionStore';
import { randomUuid } from '@/randomUuid';
import { getContext } from '@/st/context';
import { serializeImageTag } from '@/st/imageTagRegex';
import { listUserImageFolders } from '@/st/images';
import { buildEntryTag, charTagLib } from '@/state/charTags';
import { globalCharTagLib } from '@/state/globalCharTags';
import { refreshNaiQuota, getNaiQuotaSnapshot } from '@/state/naiQuota';
import { charPortraitSrc } from '@/pages/characters/charPortrait';
import {
  activeNaiPlan,
  addStudioGalleryCategory,
  ensureRefAssets,
  ensureStudioChars,
  ensureStudioGalleryCategories,
  isRandomNaiArtistId,
  NAI_MODELS,
  naiEndpointFor,
  RANDOM_NAI_ARTIST_ID,
  removeStudioGalleryCategory,
  setFavoriteImage,
  setStudioActiveCategory,
  settings,
  type NaiArtistPreset,
  type NaiBoundParams,
  type NaiEndpoint,
  type NaiModel,
  type NaiPlan,
} from '@/state/settings';
import {
  consumeStudioHandoff,
  studioBridge,
  type StudioFloorAnchor,
  type StudioHandoffPayload,
  type StudioWorkMode,
} from '@/state/studioBridge';
import { modalHost, ui } from '@/state/ui';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

/* ==================== 工作模式与响应式断点 ==================== */

const MODE_TABS: { value: StudioWorkMode; label: string }[] = [
  { value: 'txt2img', label: '文生图' },
  { value: 'img2img', label: '图生图' },
  { value: 'infill', label: '重绘' },
  { value: 'augment', label: '修图' },
  { value: 'clean', label: '清除数据' },
];

const mode = ref<StudioWorkMode>('txt2img');
const mobilePane = ref<'edit' | 'canvas'>('edit');
const mq = window.matchMedia('(max-width: 780px)');
const isMobile = ref(mq.matches);
const onMqChange = (e: MediaQueryListEvent) => (isMobile.value = e.matches);

const keyboardOpen = ref(false);
let blurTimer: ReturnType<typeof setTimeout> | null = null;
function onEditorFocusIn(e: FocusEvent) {
  if (!isMobile.value) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'TEXTAREA' || tag === 'INPUT') {
    if (blurTimer) clearTimeout(blurTimer);
    keyboardOpen.value = true;
  }
}
function onEditorFocusOut() {
  if (blurTimer) clearTimeout(blurTimer);
  blurTimer = setTimeout(() => {
    keyboardOpen.value = false;
  }, 160);
}

/* ==================== 自由参数与画师串挑选/确认状态 ==================== */

const baseActivePlan = computed<NaiPlan>(() => activeNaiPlan());

const selectedArtistId = ref('');
const selectedArtistName = ref('');
const randomArtistMode = ref(false);
const artistPickerOpen = ref(false);

const pendingArtistPreset = ref<NaiArtistPreset | null>(null);
const artistConfirmOpen = ref(false);
const artistImportPos = ref(true);
const artistImportNeg = ref(false);
const artistImportParams = ref(false);

/* ==================== 绘台图库分类选择与管理（未选自动归未分类） ==================== */

const diskStudioCategories = ref<string[]>([]);
const studioCategories = computed<string[]>(() => {
  const merged = new Set<string>([
    ...ensureStudioGalleryCategories(),
    ...diskStudioCategories.value,
  ]);
  return [...merged].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
});

const activeStudioCategory = computed(() => (settings.studioActiveCategory ?? '').trim());
const activeStudioCategoryLabel = computed(
  () => activeStudioCategory.value || STUDIO_UNCLASSIFIED_LABEL,
);

const catMenuOpen = ref(false);
const catBtnRef = ref<HTMLElement | null>(null);
const catMenuRef = ref<HTMLElement | null>(null);
const catMenuStyle = ref<Record<string, string>>({});
const catManageOpen = ref(false);
const newCatDraft = ref('');

async function refreshDiskStudioCategories() {
  try {
    const folders = await listUserImageFolders();
    const found: string[] = [];
    for (const folder of folders) {
      if (!isStudioGalleryFolder(folder)) continue;
      const label = studioCategoryFromFolder(folder);
      if (label && label !== STUDIO_UNCLASSIFIED_LABEL) found.push(label);
    }
    diskStudioCategories.value = found;
  } catch {
    /* 离线或无目录时静默忽略 */
  }
}

function updateCatMenuPosition() {
  const el = catBtnRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const vWidth = document.documentElement.clientWidth || window.innerWidth;
  const menuW = Math.max(150, Math.min(210, Math.round(rect.width + 52)));
  const left = Math.max(8, Math.min(rect.left, vWidth - menuW - 8));
  catMenuStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(rect.bottom + 5)}px`,
    width: `${menuW}px`,
  };
}

function onCatDocPointerdown(e: PointerEvent) {
  const path = e.composedPath();
  if (catBtnRef.value && path.includes(catBtnRef.value)) return;
  if (catMenuRef.value && path.includes(catMenuRef.value)) return;
  closeCatMenu();
}

function onCatDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeCatMenu();
  }
}

function openCatMenu() {
  updateCatMenuPosition();
  catMenuOpen.value = true;
  document.addEventListener('pointerdown', onCatDocPointerdown, true);
  document.addEventListener('keydown', onCatDocKeydown, true);
  window.addEventListener('resize', updateCatMenuPosition);
}

function closeCatMenu() {
  if (!catMenuOpen.value) return;
  catMenuOpen.value = false;
  document.removeEventListener('pointerdown', onCatDocPointerdown, true);
  document.removeEventListener('keydown', onCatDocKeydown, true);
  window.removeEventListener('resize', updateCatMenuPosition);
}

function toggleCatMenu() {
  if (catMenuOpen.value) closeCatMenu();
  else openCatMenu();
}

function pickStudioCategory(cat: string) {
  setStudioActiveCategory(cat);
  closeCatMenu();
}

function openCatManageModal() {
  closeCatMenu();
  newCatDraft.value = '';
  catManageOpen.value = true;
}

function handleAddCategory() {
  const res = addStudioGalleryCategory(newCatDraft.value);
  if (!res.ok) {
    toastr.warning(res.reason || '无法添加该分类', '绘台分类');
    return;
  }
  setStudioActiveCategory(res.name);
  newCatDraft.value = '';
  toastr.success(`已新建并选中分类「${res.name}」`, '绘台分类');
}

function handleRemoveCategory(cat: string) {
  removeStudioGalleryCategory(cat);
  diskStudioCategories.value = diskStudioCategories.value.filter(c => c !== cat);
  toastr.info(`已从分类列表移除「${cat}」（已保存的图片仍保留在图库中）`, '绘台分类');
}

const customModel = ref<NaiModel>(baseActivePlan.value.model);
const modelOptions = NAI_MODELS;

/**
 * 绘台专属接入点（持久化记忆在 settings.studioEndpointId → winterSnowStore）：
 * - 优先级：绘台专属接入点 > 当前主方案接入点。
 */
const studioEndpointId = computed<string>({
  get: () => settings.studioEndpointId ?? '',
  set: v => {
    settings.studioEndpointId = v;
  },
});

const planBoundEndpoint = computed<NaiEndpoint>(() => naiEndpointFor(baseActivePlan.value));

const effectiveEndpoint = computed<NaiEndpoint>(() => {
  const id = studioEndpointId.value;
  if (id) {
    const found = settings.nai.endpoints.find(e => e.id === id);
    if (found) return found;
  }
  return planBoundEndpoint.value;
});

const effectiveQuotaSnap = computed(() => getNaiQuotaSnapshot(effectiveEndpoint.value));
watch(
  () => [effectiveEndpoint.value.id, effectiveEndpoint.value.url, effectiveEndpoint.value.key],
  () => {
    void refreshNaiQuota(effectiveEndpoint.value);
  },
);

const effectiveModel = computed<NaiModel>(() => customModel.value);

const isV5 = computed(() => isNai5(effectiveModel.value));
const fixedModelParams = computed(() => naiFixedSettings(effectiveModel.value));
const supportsPrecise = computed(() => naiSupportsPreciseRef(effectiveModel.value));
const supportsOutfit = computed(() => naiSupportsOutfitRef(effectiveModel.value));
const supportsInpaintStrength = computed(() => naiSupportsInpaintStrength(effectiveModel.value));

const artistBadgeText = computed(() => {
  if (randomArtistMode.value) return '随机画师串';
  if (selectedArtistName.value.trim()) return selectedArtistName.value.trim();
  if (selectedArtistId.value) {
    const found = listAllNaiArtists().find(a => a.preset.id === selectedArtistId.value)?.preset;
    if (found?.name) return found.name;
  }
  return '画师串';
});

/** 绘台右上角「工作区锁定」：默认开启，误触关窗或切页刷新自动恢复当前任务 */
const studioSessionLocked = computed<boolean>({
  get: () => settings.studioSessionLocked !== false,
  set: v => {
    settings.studioSessionLocked = v;
  },
});

/* ==================== 官方 5 类 × 3 形状（竖 / 横 / 方）画幅尺寸 ==================== */

interface SizeShapeOption {
  shape: 'portrait' | 'landscape' | 'square';
  shapeLabel: string;
  w: number;
  h: number;
}

interface SizeTierGroup {
  id: 'normal' | 'large' | 'wallpaper' | 'small' | 'ultra';
  label: string;
  shapes: SizeShapeOption[];
}

const OFFICIAL_SIZE_TIERS: SizeTierGroup[] = [
  {
    id: 'normal',
    label: '常规',
    shapes: [
      { shape: 'portrait', shapeLabel: '竖版', w: 832, h: 1216 },
      { shape: 'landscape', shapeLabel: '横版', w: 1216, h: 832 },
      { shape: 'square', shapeLabel: '方图', w: 1024, h: 1024 },
    ],
  },
  {
    id: 'large',
    label: '大图',
    shapes: [
      { shape: 'portrait', shapeLabel: '竖版', w: 1024, h: 1536 },
      { shape: 'landscape', shapeLabel: '横版', w: 1536, h: 1024 },
      { shape: 'square', shapeLabel: '方图', w: 1472, h: 1472 },
    ],
  },
  {
    id: 'wallpaper',
    label: '壁纸',
    shapes: [
      { shape: 'portrait', shapeLabel: '竖版', w: 1088, h: 1920 },
      { shape: 'landscape', shapeLabel: '横版', w: 1920, h: 1088 },
      { shape: 'square', shapeLabel: '方图', w: 1536, h: 1536 },
    ],
  },
  {
    id: 'small',
    label: '小图',
    shapes: [
      { shape: 'portrait', shapeLabel: '竖版', w: 512, h: 768 },
      { shape: 'landscape', shapeLabel: '横版', w: 768, h: 512 },
      { shape: 'square', shapeLabel: '方图', w: 640, h: 640 },
    ],
  },
  {
    id: 'ultra',
    label: '超清',
    shapes: [
      { shape: 'portrait', shapeLabel: '竖版', w: 1216, h: 1856 },
      { shape: 'landscape', shapeLabel: '横版', w: 1856, h: 1216 },
      { shape: 'square', shapeLabel: '方图', w: 1600, h: 1600 },
    ],
  },
];

const ALL_SIZE_OPTIONS = OFFICIAL_SIZE_TIERS.flatMap(t => t.shapes.map(s => ({ tierId: t.id, ...s })));

function matchSizeOption(w: number, h: number): { tierId: SizeTierGroup['id']; w: number; h: number } {
  const exact = ALL_SIZE_OPTIONS.find(o => o.w === w && o.h === h);
  if (exact) return { tierId: exact.tierId, w: exact.w, h: exact.h };
  if (!w || !h) return { tierId: 'normal', w: 832, h: 1216 };
  const ratio = w / h;
  let best = ALL_SIZE_OPTIONS[0];
  let bestScore = Infinity;
  // 优先匹配常规/大图两档
  for (const item of ALL_SIZE_OPTIONS.slice(0, 6)) {
    const score = Math.abs(item.w / item.h - ratio) + Math.abs(item.w * item.h - w * h) / (1024 * 1024 * 4);
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return { tierId: best.tierId, w: best.w, h: best.h };
}

const initParsed = parseSize(pickSize(baseActivePlan.value, 'portrait'));
const initSize = initParsed
  ? matchSizeOption(initParsed.width, initParsed.height)
  : { tierId: 'normal' as const, w: 832, h: 1216 };

const activeSizeTier = ref<SizeTierGroup['id']>(initSize.tierId);
const widthVal = ref(initSize.w);
const heightVal = ref(initSize.h);
const currentTierGroup = computed(
  () => OFFICIAL_SIZE_TIERS.find(t => t.id === activeSizeTier.value) ?? OFFICIAL_SIZE_TIERS[0],
);

const stepsVal = ref(baseActivePlan.value.steps);
const scaleVal = ref(baseActivePlan.value.scale);
const cfgRescaleVal = ref(baseActivePlan.value.cfgRescale);
const samplerVal = ref(baseActivePlan.value.sampler);
const noiseScheduleVal = ref(
  isNai5(baseActivePlan.value.model) ? 'karras' : baseActivePlan.value.noiseSchedule,
);

/** 种子模式：随机 / 锁定（默认随机，导入图片不自动锁种） */
const seedLocked = ref(false);
const seedVal = ref(0);
const batchCount = ref(1);
const paramsOpen = ref(false);

const samplerOptions = computed(() =>
  (naiSamplers(effectiveModel.value) ?? NAI_SAMPLERS).map(s => ({ value: s.value, label: s.label })),
);

watch(effectiveModel, nextModel => {
  // V5 官方能力表锁定噪声表为 karras
  if (isNai5(nextModel)) {
    noiseScheduleVal.value = 'karras';
  }
  const fixed = naiFixedSettings(nextModel);
  if (fixed) {
    samplerVal.value = fixed.sampler;
    return;
  }
  const allowed = naiSamplers(nextModel) ?? NAI_SAMPLERS;
  if (!allowed.some(s => s.value === samplerVal.value)) {
    samplerVal.value = allowed[0]?.value ?? 'k_euler_ancestral';
  }
});

const currentModelShort = computed(() => {
  const m = effectiveModel.value;
  if (m === 'nai-diffusion-5-full') return 'V5 Full';
  if (m === 'nai-diffusion-5-full-medium') return 'V5 Medium';
  if (m === 'nai-diffusion-5-curated') return 'V5 Curated';
  if (m === 'nai-diffusion-4-5-full') return '4.5 Full';
  if (m === 'nai-diffusion-4-5-curated') return '4.5 Curated';
  return m;
});

const paramsSummary = computed(() => {
  const s = fixedModelParams.value?.steps ?? stepsVal.value;
  const seedLabel = seedLocked.value && seedVal.value > 0 ? `锁种 ${seedVal.value}` : '随机种子';
  return `${currentModelShort.value} · ${widthVal.value}×${heightVal.value} · ${s}步 · ${seedLabel}`;
});

/* ==================== 正面提示词多分区（前端辅助编辑，所见即所得）与角色槽 ==================== */

interface StudioPromptSection {
  uid: number;
  isMain: boolean;
  label: string;
  text: string;
  collapsed: boolean;
  /** 标记主体区当前承载的是否为导入或挑选的画师串（用于二次换串时智能替换，保护手写词） */
  fromArtist?: boolean;
}

interface StudioCharSlot {
  uid: number;
  name: string;
  tag: string;
  nl: string;
  uc: string;
  center: CharPositionCenter | null;
  posOpen: boolean;
}

let sectionSeq = 2;
let charSeq = 1;
const promptSections = ref<StudioPromptSection[]>([
  { uid: 1, isMain: true, label: '主体', text: '', collapsed: false, fromArtist: false },
]);
const nlText = ref('');
const negativeOverride = ref('');
const showAdvancedText = ref(false);

const combinedPositivePrompt = computed(() =>
  joinPromptSections(promptSections.value.map(s => s.text)),
);

const sectionPromptWraps = new Map<number, HTMLElement>();
function setSectionPromptWrap(uid: number, el: unknown) {
  if (el instanceof HTMLElement) sectionPromptWraps.set(uid, el);
  else sectionPromptWraps.delete(uid);
}

function nextPartitionLabel(): string {
  const extraCount = promptSections.value.filter(s => !s.isMain).length;
  return `分区 ${extraCount + 1}`;
}

function renumberPartitionLabels() {
  let idx = 1;
  for (const sec of promptSections.value) {
    if (sec.isMain) {
      sec.label = '主体';
    } else {
      sec.label = `分区 ${idx}`;
      idx += 1;
    }
  }
}

function addPromptSection(initialText = '') {
  promptSections.value.push({
    uid: sectionSeq++,
    isMain: false,
    label: nextPartitionLabel(),
    text: initialText,
    collapsed: false,
  });
}

function removePromptSection(uid: number) {
  const idx = promptSections.value.findIndex(s => s.uid === uid && !s.isMain);
  if (idx < 0) return;
  promptSections.value.splice(idx, 1);
  sectionPromptWraps.delete(uid);
  renumberPartitionLabels();
}

function togglePromptSection(sec: StudioPromptSection) {
  sec.collapsed = !sec.collapsed;
}

function clearMainPromptSection() {
  const main = promptSections.value[0];
  if (!main) return;
  main.text = '';
  main.fromArtist = false;
  main.collapsed = false;
  if (!randomArtistMode.value) {
    selectedArtistId.value = '';
    selectedArtistName.value = '';
  }
}

const charPromptWraps = new Map<number, HTMLElement>();
function setCharPromptWrap(uid: number, el: unknown) {
  if (el instanceof HTMLElement) charPromptWraps.set(uid, el);
  else charPromptWraps.delete(uid);
}

const characters = ref<StudioCharSlot[]>([]);
const expandedCharUid = ref<number | null>(null);

/** 角色库弹层（支持绘台库 / 全局 / 本聊天 / 已建档角色卡「卡名 → 已建立角色」） */
type CharLibTab = 'all' | 'studio' | 'global' | 'chat' | 'cards';
const charPickerOpen = ref(false);
const charPickerTab = ref<CharLibTab>('all');
const charPickerSearch = ref('');
const charPickerCenter = ref<CharPositionCenter | null>(null);
const charPickerPosOpen = ref(false);
const charPickerAlsoRef = ref(false);

interface CharCatalogItem {
  key: string;
  name: string;
  scope: 'studio' | 'global' | 'chat' | 'card';
  scopeLabel: string;
  /** 仅 scope === 'card' 时填写所属角色卡名 */
  cardName?: string;
  tag: string;
  nl: string;
  uc: string;
  coverPath: string;
}

function findPortraitFor(scope: 'studio' | 'global' | 'chat', name: string): string {
  const portraits = settings.charPortraits ?? {};
  let raw = '';
  if (scope === 'studio') raw = portraits[`studio:${name}`] ?? '';
  else if (scope === 'global') raw = portraits[`global:${name}`] ?? '';
  else {
    for (const [k, p] of Object.entries(portraits)) {
      if (!p) continue;
      if (k.startsWith('chat:') && k.endsWith(`:${name}`)) {
        raw = p;
        break;
      }
    }
    if (!raw) raw = portraits[`global:${name}`] ?? '';
  }
  return raw ? charPortraitSrc(raw) : '';
}

const charCatalog = computed<CharCatalogItem[]>(() => {
  const out: CharCatalogItem[] = [];

  // 1. 绘台专属角色库
  for (const e of ensureStudioChars()) {
    out.push({
      key: `studio:${e.name}`,
      name: e.name,
      scope: 'studio',
      scopeLabel: '绘台',
      tag: buildEntryTag(e),
      nl: e.nl,
      uc: e.uc ?? '',
      coverPath: findPortraitFor('studio', e.name),
    });
  }

  // 2. 全局角色库
  for (const e of globalCharTagLib.entries) {
    out.push({
      key: `global:${e.name}`,
      name: e.name,
      scope: 'global',
      scopeLabel: '全局',
      tag: buildEntryTag(e),
      nl: e.nl,
      uc: e.uc ?? '',
      coverPath: findPortraitFor('global', e.name),
    });
  }

  // 3. 本聊天角色
  for (const e of charTagLib.entries) {
    out.push({
      key: `chat:${e.name}`,
      name: e.name,
      scope: 'chat',
      scopeLabel: '本聊天',
      tag: buildEntryTag(e),
      nl: e.nl,
      uc: e.uc ?? '',
      coverPath: findPortraitFor('chat', e.name),
    });
  }

  // 4. 历史已建过档案的角色卡（卡名 → 已建立角色，脱离聊天直接调用）
  const archive = settings.cardCharArchive ?? {};
  const currentCard = (getContext()?.name2 ?? '').trim();
  const seenCardPair = new Set<string>();
  for (const [cardName, entries] of Object.entries(archive)) {
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const pairKey = `${cardName}::${e.name}`;
      if (seenCardPair.has(pairKey)) continue;
      seenCardPair.add(pairKey);
      out.push({
        key: `card:${pairKey}`,
        name: e.name,
        scope: 'card',
        scopeLabel: cardName,
        cardName,
        tag: buildEntryTag(e),
        nl: e.nl,
        uc: e.uc ?? '',
        coverPath: findPortraitFor('chat', e.name) || findPortraitFor('global', e.name),
      });
    }
  }
  // 补齐当前打开聊天的已建角色（若尚未写入归档）
  if (currentCard && charTagLib.entries.length) {
    for (const e of charTagLib.entries) {
      const pairKey = `${currentCard}::${e.name}`;
      if (seenCardPair.has(pairKey)) continue;
      seenCardPair.add(pairKey);
      out.push({
        key: `card:${pairKey}`,
        name: e.name,
        scope: 'card',
        scopeLabel: currentCard,
        cardName: currentCard,
        tag: buildEntryTag(e),
        nl: e.nl,
        uc: e.uc ?? '',
        coverPath: findPortraitFor('chat', e.name),
      });
    }
  }

  return out;
});

/** 仅包含真正建过公式照封面的角色（供精准参考弹窗选择，不混杂空角色卡头像） */
const realCoverChars = computed(() => {
  const seen = new Set<string>();
  const list: CharCatalogItem[] = [];
  for (const c of charCatalog.value) {
    if (!c.coverPath) continue;
    if (seen.has(c.coverPath)) continue;
    seen.add(c.coverPath);
    list.push(c);
  }
  return list;
});

/** 可设为公式照封面的目标角色（绘台 / 全局 / 本聊天） */
const assignableChars = computed(() =>
  charCatalog.value.filter(
    (c): c is CharCatalogItem & { scope: 'studio' | 'global' | 'chat' } => c.scope !== 'card',
  ),
);

const filteredCharCatalog = computed(() => {
  const q = charPickerSearch.value.trim().toLowerCase();
  return charCatalog.value.filter(c => {
    if (charPickerTab.value === 'studio' && c.scope !== 'studio') return false;
    if (charPickerTab.value === 'global' && c.scope !== 'global') return false;
    if (charPickerTab.value === 'chat' && c.scope !== 'chat') return false;
    if (charPickerTab.value === 'cards' && c.scope !== 'card') return false;
    if (charPickerTab.value === 'all' && c.scope === 'card') {
      const dup = charCatalog.value.some(other => other.scope !== 'card' && other.name === c.name);
      if (dup) return false;
    }
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      (c.cardName ?? '').toLowerCase().includes(q) ||
      c.tag.toLowerCase().includes(q)
    );
  });
});

/** 「角色卡」按「卡名 → 该卡已建立角色」分组折叠展现（默认全折叠，搜索命中自动展开） */
const expandedCharGroups = ref<Set<string>>(new Set());

function isCharGroupExpanded(key: string): boolean {
  if (charPickerSearch.value.trim()) return true;
  return expandedCharGroups.value.has(key);
}

function toggleCharGroup(key: string) {
  const next = new Set(expandedCharGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedCharGroups.value = next;
}

const groupedCardChars = computed(() => {
  const map = new Map<string, CharCatalogItem[]>();
  for (const item of filteredCharCatalog.value) {
    if (item.scope !== 'card') continue;
    const card = item.cardName || '未命名角色卡';
    const arr = map.get(card) ?? [];
    arr.push(item);
    map.set(card, arr);
  }
  return [...map.entries()].map(([cardName, items]) => ({
    key: `card:${cardName}`,
    cardName,
    items,
  }));
});

/** 「全部」标签页同样按分组折叠（绘台/全局/本聊天 + 各独立角色卡，默认全折叠防刷屏） */
const allGroupedChars = computed(() => {
  const sections: { key: string; title: string; items: CharCatalogItem[] }[] = [];
  const studio = filteredCharCatalog.value.filter(i => i.scope === 'studio');
  const global = filteredCharCatalog.value.filter(i => i.scope === 'global');
  const chat = filteredCharCatalog.value.filter(i => i.scope === 'chat');
  if (studio.length) sections.push({ key: 'sec:studio', title: '绘台角色库', items: studio });
  if (global.length) sections.push({ key: 'sec:global', title: '全局角色库', items: global });
  if (chat.length) sections.push({ key: 'sec:chat', title: '本聊天角色', items: chat });
  for (const grp of groupedCardChars.value) {
    sections.push({ key: grp.key, title: `角色卡 · ${grp.cardName}`, items: grp.items });
  }
  return sections;
});

watch(charPickerOpen, open => {
  if (open) {
    charPickerSearch.value = '';
    // 打开弹窗默认按角色卡全折叠；仅在当前只有 1 个来源组时顺手展开它
    expandedCharGroups.value = new Set();
  }
});

function peerMarkers(excludeUid?: number) {
  return characters.value
    .filter(c => c.uid !== excludeUid && c.center)
    .map((c, idx) => ({ label: String(idx + 1), center: c.center! }));
}

function addBlankChar() {
  const slot: StudioCharSlot = {
    uid: charSeq++,
    name: `角色 ${characters.value.length + 1}`,
    tag: '',
    nl: '',
    uc: '',
    center: null,
    posOpen: false,
  };
  characters.value.push(slot);
  expandedCharUid.value = slot.uid;
}

function removeChar(uid: number) {
  const idx = characters.value.findIndex(c => c.uid === uid);
  if (idx >= 0) characters.value.splice(idx, 1);
  if (expandedCharUid.value === uid) expandedCharUid.value = null;
}

async function quickAddCharFromLib(item: CharCatalogItem) {
  const slot: StudioCharSlot = {
    uid: charSeq++,
    name: item.name,
    tag: item.tag,
    nl: item.nl,
    uc: item.uc,
    center: charPickerCenter.value ? { ...charPickerCenter.value } : null,
    posOpen: false,
  };
  characters.value.push(slot);
  if (!slot.tag) expandedCharUid.value = slot.uid;
  if (charPickerAlsoRef.value && item.coverPath && supportsPrecise.value) {
    await appendPreciseRefFromSrc(item.coverPath, `${item.name} · 公式照`, 'character');
  }
  charPickerCenter.value = null;
  charPickerPosOpen.value = false;
  charPickerOpen.value = false;
  toastr.success(
    `已加入「${item.name}」${slot.center ? `（站位 ${centerToGridLabel(slot.center)}）` : ''}`,
    '绘台',
  );
}

/* ==================== 精准参考（强度 0 ~ 5，全类型自由选） ==================== */

interface StudioPreciseRefItem {
  uid: string;
  name: string;
  previewSrc: string;
  rawSrc: string;
  refType: NaiPreciseRefType;
  strength: number;
  fidelity: number;
  preferSameOutfit: boolean;
}

const preciseRefs = ref<StudioPreciseRefItem[]>([]);
const refsOpen = ref(false);
const refPickerOpen = ref(false);
const refFileInput = ref<HTMLInputElement | null>(null);

const refTypeOptions = computed(() =>
  NAI_PRECISE_REF_TYPES.filter(t => !t.v5Only || supportsOutfit.value),
);

const charRefCount = computed(
  () =>
    preciseRefs.value.filter(r => r.refType === 'character' || r.refType === 'character&style')
      .length,
);
const showMultiCharRefHint = computed(
  () => charRefCount.value >= 2 || (charRefCount.value >= 1 && characters.value.length >= 2),
);

async function appendPreciseRefFromSrc(
  src: string,
  name: string,
  refType: NaiPreciseRefType = 'character',
  strength = 0.6,
  fidelity = 1,
  preferSameOutfit = false,
) {
  preciseRefs.value.push({
    uid: randomUuid(),
    name: name || '精准参考',
    previewSrc: src,
    rawSrc: src,
    refType,
    strength: clampRefStrength(strength, 0.6),
    fidelity: clampRefUnit(fidelity, 1),
    preferSameOutfit,
  });
  refsOpen.value = true;
}

async function addPreciseRefFromAsset(asset: NaiRefAsset) {
  try {
    const data = await loadRefAssetData(asset);
    const dataUrl = data.image.startsWith('data:')
      ? data.image
      : `data:${data.mime || 'image/png'};base64,${data.image}`;
    await appendPreciseRefFromSrc(
      dataUrl,
      asset.name,
      asset.refType,
      asset.strength,
      asset.fidelity,
      asset.preferSameOutfit,
    );
    refPickerOpen.value = false;
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function onRefUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  for (const file of files) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取参考图失败'));
      reader.readAsDataURL(file);
    });
    const baseName = file.name.replace(/\.[^.]+$/, '') || '精准参考';
    await appendPreciseRefFromSrc(dataUrl, baseName, 'character');
  }
}

/* ==================== 图生图 / 局部重绘 / 修图工具 底图状态 ==================== */

const baseImageSrc = ref('');
const baseImageBase64 = ref('');
const baseImageWidth = ref(0);
const baseImageHeight = ref(0);
const img2imgStrength = ref(0.65);
const img2imgNoise = ref(0.0);
/** 图生图官方放大增强档位（关闭 / 1.5× / 2× / Max ✨） */
const enhanceScale = ref<NaiEnhanceScale>('none');
/** 局部重绘独立强度（默认 1.00，对齐官方 Web 与 Plana；不与图生图混用，且无额外噪声干扰） */
const infillStrength = ref(1.0);
const infillAddOriginal = ref(true);
/** 桌面端重绘模式是否正在涂抹画布态（出图后置为 false 以便自由切换看纯成品与对比原图，点「涂抹遮罩」随时切回） */
const infillCanvasEditing = ref(true);
const maskBase64 = ref('');
const maskDataUrl = ref('');
const hasMaskStroke = ref(false);
/** 局部重绘框选聚焦矩形（非 null 时启用 Focused Inpainting：裁切缩放到 ≤104万像素免大图扣点送审，出图后无损羽化贴回原大图） */
const inpaintCropBox = ref<InpaintCropBox | null>(null);
const mobileInpaintOpen = ref(false);

const activeFocusedInpaintPlan = computed(() => {
  if (!inpaintCropBox.value) return null;
  const w = baseImageWidth.value || widthVal.value || 832;
  const h = baseImageHeight.value || heightVal.value || 1216;
  return resolveFocusedInpaintPlan(w, h, inpaintCropBox.value);
});

async function enableFocusedInpaintBox() {
  const w = baseImageWidth.value || widthVal.value || 832;
  const h = baseImageHeight.value || heightVal.value || 1216;
  if (maskDataUrl.value && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    try {
      const mImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('mask decode failed'));
        el.src = maskDataUrl.value;
      });
      const mw = Math.max(64, Math.min(512, mImg.naturalWidth || w));
      const mh = Math.max(64, Math.round(mw * ((mImg.naturalHeight || h) / Math.max(1, mImg.naturalWidth || w))));
      const c = document.createElement('canvas');
      c.width = mw;
      c.height = mh;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.drawImage(mImg, 0, 0, mw, mh);
        const frame = ctx.getImageData(0, 0, mw, mh);
        inpaintCropBox.value = suggestInpaintCropBoxFromMaskRgba(frame.data, mw, mh, w, h);
        c.width = 1;
        c.height = 1;
        infillCanvasEditing.value = true;
        if (isMobile.value && baseImageSrc.value) mobileInpaintOpen.value = true;
        return;
      }
    } catch {
      /* fallback below */
    }
  }
  inpaintCropBox.value = resolveFocusedInpaintPlan(w, h, { x: 0.22, y: 0.22, w: 0.56, h: 0.56 }).normBox;
  infillCanvasEditing.value = true;
  if (isMobile.value && baseImageSrc.value) mobileInpaintOpen.value = true;
}

const baseFileInput = ref<HTMLInputElement | null>(null);
const baseGalleryPurpose = ref<'base' | 'ref' | 'recipe' | 'clean'>('base');
const galleryPickerOpen = ref(false);
const baseLibPickerOpen = ref(false);

/* ==================== 「清除数据」独立状态（绝不覆盖当前绘台创作底图与成品历史） ==================== */

const CLEAN_FORMAT_OPTIONS: { value: StudioCleanExportFormat; label: string }[] = [
  { value: 'png', label: 'PNG 无损' },
  { value: 'jpg', label: 'JPG 高清' },
  { value: 'webp', label: 'WebP 轻巧' },
];

interface StudioCleanQueueItem extends StudioCleanInspection {
  id: string;
  /** 去重键（图库路径 / 当前成品ID / 本地文件签名） */
  sourceKey: string;
}

const cleanFileInput = ref<HTMLInputElement | null>(null);
const cleanQueue = ref<StudioCleanQueueItem[]>([]);
const activeCleanId = ref<string | null>(null);
const cleanTarget = computed<StudioCleanQueueItem | null>(() => {
  if (!cleanQueue.value.length) return null;
  if (activeCleanId.value) {
    const hit = cleanQueue.value.find(item => item.id === activeCleanId.value);
    if (hit) return hit;
  }
  return cleanQueue.value[0];
});
const activeCleanIndex = computed(() => {
  const cur = cleanTarget.value;
  if (!cur) return -1;
  return cleanQueue.value.findIndex(item => item.id === cur.id);
});
const cleanMetaFoundCount = computed(() => cleanQueue.value.filter(item => item.hasMetadata).length);
const cleanFormat = ref<StudioCleanExportFormat>('png');
const cleanQuality = ref<number>(95);
const cleanInspecting = ref(false);
const cleanInspectProgress = ref<{ done: number; total: number } | null>(null);
const cleanExporting = ref(false);
const cleanExportProgress = ref<{ done: number; total: number; phase: 'clean' | 'zip' | 'single' } | null>(null);

const cleanActionLabel = computed(() => {
  const fmt = cleanFormat.value.toUpperCase();
  if (cleanExporting.value) {
    const prog = cleanExportProgress.value;
    if (prog && prog.total > 1) {
      if (prog.phase === 'single') return `逐张保存 ${prog.done}/${prog.total}…`;
      return prog.phase === 'zip' ? '正在打包 ZIP…' : `清洗中 ${prog.done}/${prog.total}…`;
    }
    return '正在清除…';
  }
  return `清除并保存 ${fmt}`;
});

const cleanBatchSingleLabel = computed(() => {
  const fmt = cleanFormat.value.toUpperCase();
  if (cleanExporting.value && cleanExportProgress.value?.phase === 'single') {
    return `逐张保存 ${cleanExportProgress.value.done}/${cleanExportProgress.value.total}…`;
  }
  return `逐张保存 ${fmt} (${cleanQueue.value.length})`;
});

const cleanBatchZipLabel = computed(() => {
  const fmt = cleanFormat.value.toUpperCase();
  if (cleanExporting.value) {
    const prog = cleanExportProgress.value;
    if (prog?.phase === 'zip') return '正在打包 ZIP…';
    if (prog?.phase === 'clean' && prog.total > 1) return `清洗中 ${prog.done}/${prog.total}…`;
  }
  return `打包 ZIP · ${fmt}`;
});

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

function selectCleanItem(id: string) {
  activeCleanId.value = id;
  resetStageZoom();
}

function removeCleanItem(id: string) {
  const idx = cleanQueue.value.findIndex(item => item.id === id);
  if (idx < 0) return;
  cleanQueue.value.splice(idx, 1);
  if (activeCleanId.value === id) {
    activeCleanId.value = cleanQueue.value[Math.min(idx, cleanQueue.value.length - 1)]?.id ?? null;
    resetStageZoom();
  }
}

function clearCleanQueue() {
  cleanQueue.value = [];
  activeCleanId.value = null;
  resetStageZoom();
}

async function enqueueCleanTargets(
  entries: ReadonlyArray<{ src?: string; blob?: Blob; name?: string; sourceKey: string }>,
  toastPrefix: string,
) {
  if (!entries.length) return;
  cleanInspecting.value = true;
  cleanInspectProgress.value = entries.length > 1 ? { done: 0, total: entries.length } : null;

  let added = 0;
  let skippedDup = 0;
  let failed = 0;
  let lastFocusedId: string | null = null;

  try {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const existing = cleanQueue.value.find(item => item.sourceKey === entry.sourceKey);
      if (existing) {
        skippedDup += 1;
        lastFocusedId = existing.id;
      } else {
        try {
          const ins = await inspectImageForMetadataClean({
            src: entry.src,
            blob: entry.blob,
            name: entry.name,
          });
          const id = randomUuid();
          cleanQueue.value.push({ ...ins, id, sourceKey: entry.sourceKey });
          added += 1;
          lastFocusedId = id;
        } catch {
          failed += 1;
        }
      }
      if (cleanInspectProgress.value) {
        cleanInspectProgress.value = { done: i + 1, total: entries.length };
      }
    }

    if (lastFocusedId) {
      activeCleanId.value = lastFocusedId;
      resetStageZoom();
    }

    if (added > 0) {
      const extra: string[] = [];
      if (skippedDup > 0) extra.push(`跳过重复 ${skippedDup} 张`);
      if (failed > 0) extra.push(`读取失败 ${failed} 张`);
      const tail = extra.length ? `（${extra.join('，')}）` : '';
      toastr.success(
        added === 1
          ? `已加入待清除队列并完成元数据检测${tail}`
          : `${toastPrefix}已批量加入 ${added} 张图片并完成检测${tail}`,
        '清除数据',
      );
    } else if (skippedDup > 0 && failed === 0) {
      toastr.info(skippedDup === 1 ? '该图片已在待清除队列中' : `所选 ${skippedDup} 张图片均已在队列中`, '清除数据');
    } else if (failed > 0) {
      toastr.error(`有 ${failed} 张图片未能读取，请检查图片文件是否完整`, '清除数据');
    }
  } finally {
    cleanInspecting.value = false;
    cleanInspectProgress.value = null;
  }
}

async function loadCleanTargetFromSrc(src: string, name?: string) {
  const s = src.trim();
  if (!s) return;
  await enqueueCleanTargets([{ src: s, name, sourceKey: `src:${s}` }], '图库');
}

async function loadCleanTargetsFromGallery(srcs: string[]) {
  const list = srcs
    .map(s => s.trim())
    .filter(Boolean)
    .map(src => ({
      src,
      name: decodeURIComponent(src.split('/').pop() ?? 'image.png').replace(/\.[^.]+$/, ''),
      sourceKey: `src:${src}`,
    }));
  await enqueueCleanTargets(list, '图库');
}

async function loadCleanTargetFromCurrent() {
  const curSrc = activeResult.value?.url || baseImageSrc.value;
  if (!curSrc) {
    toastr.warning('当前绘台画布还没有图片，可从「图库」或「本地」挑选', '清除数据');
    return;
  }
  const label = activeResult.value ? '绘台当前成品' : '绘台当前底图';
  const key = activeResult.value ? `res:${activeResult.value.id}` : `base:${curSrc.slice(0, 128)}:${curSrc.length}`;
  await enqueueCleanTargets([{ src: curSrc, name: label, sourceKey: key }], '当前绘台');
}

async function loadAllStudioResultsToClean() {
  if (!results.value.length) return;
  const list = results.value.map((item, idx) => ({
    src: item.url,
    name: `绘台成品_${idx + 1}`,
    sourceKey: `res:${item.id}`,
  }));
  await enqueueCleanTargets(list, '当前绘台');
}

async function onCleanFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = '';
  if (!files.length) return;
  const list = files.map(file => ({
    blob: file,
    name: file.name.replace(/\.[^.]+$/, ''),
    sourceKey: `file:${file.name}:${file.size}:${file.lastModified}`,
  }));
  await enqueueCleanTargets(list, '本地');
}

async function runCleanSingleItem(target: StudioCleanQueueItem) {
  if (!target?.imageSrc || cleanExporting.value) return;
  cleanExporting.value = true;
  cleanExportProgress.value = { done: 0, total: 1, phase: 'clean' };
  try {
    const res = await stripImageMetadataToBlob(target.imageSrc, {
      format: cleanFormat.value,
      quality: cleanQuality.value / 100,
      name: target.name,
    });
    triggerBlobDownload(res.blob, res.filename);
    const fmtLabel = cleanFormat.value.toUpperCase();
    const stealthNote = res.scrubbedStealthPixels > 0 ? '及隐写位' : '';
    toastr.success(
      `已清除全部元数据${stealthNote}并保存 ${fmtLabel}（${formatByteSize(res.blob.size)}）`,
      '清除数据',
    );
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '清除数据');
  } finally {
    cleanExporting.value = false;
    cleanExportProgress.value = null;
  }
}

async function runCleanBatchSingle() {
  if (!cleanQueue.value.length) {
    toastr.warning('请先从「当前 / 图库 / 本地」选择需要清除元数据的图片', '清除数据');
    return;
  }
  if (cleanQueue.value.length === 1) {
    await runCleanSingleItem(cleanQueue.value[0]);
    return;
  }
  if (cleanExporting.value) return;

  const list = [...cleanQueue.value];
  const fmt = cleanFormat.value;
  const quality = cleanQuality.value / 100;
  const usedNames = new Set<string>();
  cleanExporting.value = true;
  cleanExportProgress.value = { done: 0, total: list.length, phase: 'single' };

  let savedCount = 0;
  let totalBytes = 0;
  let totalScrubbedPixels = 0;
  let failedCount = 0;

  try {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      try {
        const res = await stripImageMetadataToBlob(item.imageSrc, {
          format: fmt,
          quality,
          name: item.name,
        });
        const uniqueName = deduplicateCleanFilename(res.filename, usedNames);
        triggerBlobDownload(res.blob, uniqueName);
        savedCount += 1;
        totalBytes += res.blob.size;
        totalScrubbedPixels += res.scrubbedStealthPixels;
        if (i < list.length - 1) {
          await new Promise(resolve => window.setTimeout(resolve, 260));
        }
      } catch {
        failedCount += 1;
      }
      cleanExportProgress.value = { done: i + 1, total: list.length, phase: 'single' };
    }

    if (!savedCount) {
      throw new Error('批量逐张保存未能产出有效图片，请重试');
    }

    const fmtLabel = fmt.toUpperCase();
    const stealthNote = totalScrubbedPixels > 0 ? '与隐写位' : '';
    const failNote = failedCount > 0 ? `，${failedCount} 张跳过` : '';
    toastr.success(
      `已逐张清除并保存 ${savedCount} 张 ${fmtLabel}（共 ${formatByteSize(totalBytes)}，已清元数据${stealthNote}${failNote}）`,
      '清除数据',
    );
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '清除数据');
  } finally {
    cleanExporting.value = false;
    cleanExportProgress.value = null;
  }
}

async function runCleanAndDownload() {
  if (!cleanQueue.value.length) {
    toastr.warning('请先从「当前 / 图库 / 本地」选择需要清除元数据的图片', '清除数据');
    return;
  }
  if (cleanQueue.value.length === 1) {
    await runCleanSingleItem(cleanQueue.value[0]);
    return;
  }
  if (cleanExporting.value) return;

  const list = [...cleanQueue.value];
  const fmt = cleanFormat.value;
  const quality = cleanQuality.value / 100;
  cleanExporting.value = true;
  cleanExportProgress.value = { done: 0, total: list.length, phase: 'clean' };

  const cleanedFiles: Array<{ filename: string; bytes: Uint8Array }> = [];
  let totalScrubbedPixels = 0;
  let failedCount = 0;

  try {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      try {
        const res = await stripImageMetadataToBlob(item.imageSrc, {
          format: fmt,
          quality,
          name: item.name,
        });
        const bytes = new Uint8Array(await res.blob.arrayBuffer());
        cleanedFiles.push({ filename: res.filename, bytes });
        totalScrubbedPixels += res.scrubbedStealthPixels;
      } catch {
        failedCount += 1;
      }
      cleanExportProgress.value = { done: i + 1, total: list.length, phase: 'clean' };
    }

    if (!cleanedFiles.length) {
      throw new Error('批量清洗未能产出有效图片，请重试');
    }

    cleanExportProgress.value = { done: list.length, total: list.length, phase: 'zip' };
    const packed = packCleanedImagesToZip(cleanedFiles);
    const fmtLabel = fmt.toUpperCase();
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const zipName = `柏宝绘_清除数据_${packed.fileCount}张_${fmtLabel}_${stamp}.zip`;
    triggerBlobDownload(packed.blob, zipName);

    const stealthNote = totalScrubbedPixels > 0 ? '与隐写位' : '';
    const failNote = failedCount > 0 ? `，${failedCount} 张跳过` : '';
    toastr.success(
      `已批量清除 ${packed.fileCount} 张图片元数据${stealthNote}并打包 ${fmtLabel}（${formatByteSize(packed.blob.size)}${failNote}）`,
      '清除数据',
    );
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '清除数据');
  } finally {
    cleanExporting.value = false;
    cleanExportProgress.value = null;
  }
}

const augmentType = ref<NaiAugmentReqType>('bg-removal');
const augmentPrompt = ref('');
const augmentEmotion = ref('happy');
const augmentDefry = ref(0);

const activeAugmentMeta = computed(
  () => NAI_AUGMENT_TOOLS.find(t => t.value === augmentType.value) ?? NAI_AUGMENT_TOOLS[0],
);

const isPureUpscaleMode = computed(
  () => mode.value === 'img2img' && enhanceScale.value === 'upscale-2x',
);

const canUseEnhanceMax = computed(() =>
  isEnhanceMaxSupported(
    baseImageWidth.value || widthVal.value,
    baseImageHeight.value || heightVal.value,
    effectiveModel.value,
  ),
);

watch([effectiveModel, baseImageWidth, baseImageHeight], () => {
  if (enhanceScale.value === 'max' && !canUseEnhanceMax.value) {
    enhanceScale.value = '2x';
  }
});

const enhanceScaleOptions = computed<{ value: NaiEnhanceScale; label: string; title?: string }[]>(() => [
  { value: 'none', label: '关闭', title: '按左侧画幅普通图生图' },
  { value: '1.5x', label: '1.5×', title: '官方 Enhance 放大增强：1.5 倍分辨率并按提示词重绘添细节' },
  { value: '2x', label: '2×', title: '官方 Enhance 放大增强：2 倍分辨率并按提示词重绘添细节' },
  ...(canUseEnhanceMax.value
    ? [{ value: 'max' as const, label: 'Max ✨', title: 'V5 官方 Max 放大增强：服务端自动超清重绘' }]
    : []),
  {
    value: 'upscale-2x',
    label: '2×纯超分',
    title: '官方 V5 扩散超分（/ai/upscale）：不改五官构图、不吃提示词，纯清晰度 ×2',
  },
]);

const enhancePreviewDims = computed(() =>
  resolveEnhanceDimensions(
    baseImageWidth.value || widthVal.value,
    baseImageHeight.value || heightVal.value,
    enhanceScale.value,
    effectiveModel.value,
  ),
);

const activeEnhanceMagnitude = computed<number | null>(() => {
  const hit = NAI_ENHANCE_MAGNITUDES.find(
    m =>
      Math.abs(m.strength - img2imgStrength.value) < 0.005 &&
      Math.abs(m.noise - img2imgNoise.value) < 0.005,
  );
  return hit ? hit.level : null;
});

function pickEnhanceScale(next: NaiEnhanceScale) {
  const prev = enhanceScale.value;
  enhanceScale.value = next;
  // 从普通图生图首次切入重绘放大增强时，若仍停在默认 0.65，自动切到官方推荐的 Magnitude 3（0.50 / 0.00）防五官大幅走样
  if (
    prev === 'none' &&
    next !== 'none' &&
    next !== 'upscale-2x' &&
    Math.abs(img2imgStrength.value - 0.65) < 0.005
  ) {
    img2imgStrength.value = 0.5;
    img2imgNoise.value = 0;
  }
}

function pickEnhanceMagnitude(level: number) {
  const found = NAI_ENHANCE_MAGNITUDES.find(m => m.level === level);
  if (!found) return;
  img2imgStrength.value = found.strength;
  img2imgNoise.value = found.noise;
}

const v5UpscalePrice = computed(() =>
  baseImageWidth.value > 0 && baseImageHeight.value > 0
    ? naiV5UpscalePrice(baseImageWidth.value, baseImageHeight.value)
    : null,
);

const savedImg2ImgAssets = computed(() =>
  ensureRefAssets().filter(a => a.kind === 'img2img'),
);
const savedPreciseAssets = computed(() =>
  ensureRefAssets().filter(a => a.kind === 'precise'),
);

async function setBaseImageFromSrc(src: string, adoptSize = true) {
  const loaded = await loadImageAsBase64(src);
  baseImageSrc.value = loaded.dataUrl;
  baseImageBase64.value = loaded.base64;
  baseImageWidth.value = loaded.width;
  baseImageHeight.value = loaded.height;
  maskBase64.value = '';
  maskDataUrl.value = '';
  hasMaskStroke.value = false;
  inpaintCropBox.value = null;
  infillCanvasEditing.value = true;
  compareMode.value = false;
  resetStageZoom();
  if (adoptSize && loaded.width > 0 && loaded.height > 0) {
    const matched = matchSizeOption(loaded.width, loaded.height);
    activeSizeTier.value = matched.tierId;
    widthVal.value = matched.w;
    heightVal.value = matched.h;
  }
}

const baseRatioMismatch = computed(() => {
  if (!baseImageSrc.value || !baseImageWidth.value || !baseImageHeight.value) return false;
  return computeCoverCropRect(baseImageWidth.value, baseImageHeight.value, widthVal.value, heightVal.value).cropped;
});

function alignSizeToBaseImage() {
  if (!baseImageWidth.value || !baseImageHeight.value) return;
  const matched = matchSizeOption(baseImageWidth.value, baseImageHeight.value);
  activeSizeTier.value = matched.tierId;
  widthVal.value = matched.w;
  heightVal.value = matched.h;
  toastr.info(`已对齐底图比例为 ${matched.w}×${matched.h}`, '绘台');
}

watch(mode, nextMode => {
  if (nextMode === 'infill' && baseImageSrc.value && (!activeResult.value || activeResult.value.mode !== 'infill')) {
    infillCanvasEditing.value = true;
  }
});

/* ==================== 统一「导入原图」前置探测 + 用途小卡 + AI 写词 ==================== */

const recipeFileInput = ref<HTMLInputElement | null>(null);
const importModalOpen = ref(false);
const pendingImport = ref<StudioImportInspection | null>(null);
const importMenuOpen = ref(false);
const importMenuBtnRef = ref<HTMLElement | null>(null);
const importMenuRef = ref<HTMLElement | null>(null);
const importMenuStyle = ref<Record<string, string>>({});
const aiModalOpen = ref(false);
const aiIdea = ref('');
const aiBusy = ref(false);

function closeImportMenu() {
  if (!importMenuOpen.value) return;
  importMenuOpen.value = false;
  document.removeEventListener('pointerdown', onImportMenuDocDown, true);
  document.removeEventListener('keydown', onImportMenuDocKey, true);
}

function onImportMenuDocDown(e: PointerEvent) {
  const path = e.composedPath();
  if (importMenuBtnRef.value && path.includes(importMenuBtnRef.value)) return;
  if (importMenuRef.value && path.includes(importMenuRef.value)) return;
  closeImportMenu();
}

function onImportMenuDocKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeImportMenu();
  }
}

function toggleImportMenu() {
  if (importMenuOpen.value) {
    closeImportMenu();
    return;
  }
  const el = importMenuBtnRef.value;
  if (el) {
    const rect = el.getBoundingClientRect();
    const vWidth = document.documentElement.clientWidth || window.innerWidth;
    const menuW = 132;
    const left = Math.max(8, Math.min(rect.right - menuW, vWidth - menuW - 8));
    importMenuStyle.value = {
      left: `${Math.round(left)}px`,
      top: `${Math.round(rect.bottom + 5)}px`,
      width: `${menuW}px`,
    };
  }
  importMenuOpen.value = true;
  document.addEventListener('pointerdown', onImportMenuDocDown, true);
  document.addEventListener('keydown', onImportMenuDocKey, true);
}

function applyBoundParamsToStudio(bp?: Partial<NaiBoundParams>, explicitW = 0, explicitH = 0) {
  if (bp?.model) {
    customModel.value = bp.model;
  }
  if (explicitW > 0 && explicitH > 0) {
    const matched = matchSizeOption(explicitW, explicitH);
    activeSizeTier.value = matched.tierId;
    widthVal.value = matched.w;
    heightVal.value = matched.h;
  } else if (bp?.portraitSize || bp?.landscapeSize) {
    const preferLandscape = widthVal.value > heightVal.value;
    const rawSize = preferLandscape
      ? bp.landscapeSize || bp.portraitSize
      : bp.portraitSize || bp.landscapeSize;
    const parsed = rawSize ? parseSize(rawSize) : null;
    if (parsed) {
      const matched = matchSizeOption(parsed.width, parsed.height);
      activeSizeTier.value = matched.tierId;
      widthVal.value = matched.w;
      heightVal.value = matched.h;
    }
  }
  if (typeof bp?.steps === 'number' && bp.steps > 0) stepsVal.value = bp.steps;
  if (typeof bp?.scale === 'number' && bp.scale >= 0) scaleVal.value = bp.scale;
  if (typeof bp?.cfgRescale === 'number') cfgRescaleVal.value = bp.cfgRescale;
  if (bp?.sampler) samplerVal.value = bp.sampler;
  if (bp?.noiseSchedule) {
    noiseScheduleVal.value = isNai5(customModel.value) ? 'karras' : bp.noiseSchedule;
  }
}

function writeArtistTextIntoMainSection(artistText: string) {
  const clean = artistText.trim();
  const main = promptSections.value[0];
  if (!main) {
    promptSections.value = [
      { uid: sectionSeq++, isMain: true, label: '主体', text: clean, collapsed: true, fromArtist: true },
      { uid: sectionSeq++, isMain: false, label: '分区 1', text: '', collapsed: false },
    ];
    return;
  }
  // 若当前仅有一个主体区且用户已手写了一段非画师串的画面词，自动将手写词顺移到展开的分区 1，绝不冲丢手写词
  if (!main.fromArtist && main.text.trim() && promptSections.value.length === 1) {
    const preserved = main.text.trim();
    main.text = clean;
    main.collapsed = true;
    main.fromArtist = true;
    promptSections.value.push({
      uid: sectionSeq++,
      isMain: false,
      label: '分区 1',
      text: preserved,
      collapsed: false,
    });
    return;
  }
  main.text = clean;
  main.collapsed = !!clean;
  main.fromArtist = !!clean;
  // 若主体区折叠且下方还没有任何分区，自动补一个空展开分区方便直接敲画面词
  if (clean && promptSections.value.length === 1) {
    promptSections.value.push({
      uid: sectionSeq++,
      isMain: false,
      label: '分区 1',
      text: '',
      collapsed: false,
    });
  }
}

const pendingArtistCombinedPos = computed(() => {
  const p = pendingArtistPreset.value;
  if (!p) return '';
  return [p.prompt.trim(), p.quality.trim()].filter(Boolean).join(', ');
});

const pendingArtistHasNeg = computed(() => !!pendingArtistPreset.value?.negative.trim());
const pendingArtistHasParams = computed(() => {
  const bp = pendingArtistPreset.value?.boundParams;
  if (!bp) return false;
  return !!(
    bp.model ||
    bp.steps ||
    typeof bp.scale === 'number' ||
    typeof bp.cfgRescale === 'number' ||
    bp.sampler ||
    bp.noiseSchedule ||
    bp.portraitSize ||
    bp.landscapeSize
  );
});

const pendingArtistParamsHint = computed(() => {
  const bp = pendingArtistPreset.value?.boundParams;
  if (!bp) return '未绑定生成参数';
  const parts: string[] = [];
  if (bp.model) {
    if (bp.model.includes('5-full-medium')) parts.push('V5 Medium');
    else if (bp.model.includes('5-curated')) parts.push('V5 Curated');
    else if (bp.model.includes('5-full')) parts.push('V5 Full');
    else if (bp.model.includes('4-5-curated')) parts.push('4.5 Curated');
    else if (bp.model.includes('4-5-full')) parts.push('4.5 Full');
  }
  if (bp.steps) parts.push(`${bp.steps}步`);
  if (typeof bp.scale === 'number') parts.push(`CFG ${bp.scale}`);
  if (bp.sampler) parts.push(bp.sampler);
  return parts.join(' · ') || '含绑定采样参数';
});

function onArtistPickerSelect(pickedId: string) {
  artistPickerOpen.value = false;
  if (!pickedId) {
    randomArtistMode.value = false;
    selectedArtistId.value = '';
    selectedArtistName.value = '';
    const main = promptSections.value[0];
    if (main?.fromArtist) {
      main.text = '';
      main.fromArtist = false;
      main.collapsed = false;
    }
    toastr.info('已清除绘台画师串', '绘台');
    return;
  }

  if (isRandomNaiArtistId(pickedId)) {
    randomArtistMode.value = true;
    selectedArtistId.value = RANDOM_NAI_ARTIST_ID;
    selectedArtistName.value = '随机画师串';
    const main = promptSections.value[0];
    if (main?.fromArtist) {
      main.text = '';
      main.fromArtist = false;
      main.collapsed = false;
    }
    toastr.success('已启用随机画师串，生图时自动抽取并拼到最前面', '绘台');
    return;
  }

  const found = listAllNaiArtists().find(a => a.preset.id === pickedId)?.preset ?? null;
  if (!found) return;
  pendingArtistPreset.value = found;
  artistImportPos.value = !!(found.prompt.trim() || found.quality.trim());
  artistImportNeg.value = !!found.negative.trim();
  artistImportParams.value = !!found.boundParams && Object.keys(found.boundParams).length > 0;
  artistConfirmOpen.value = true;
}

function confirmArtistImport() {
  const preset = pendingArtistPreset.value;
  artistConfirmOpen.value = false;
  pendingArtistPreset.value = null;
  if (!preset) return;

  randomArtistMode.value = false;
  selectedArtistId.value = preset.id;
  selectedArtistName.value = preset.name;

  const posText = [preset.prompt.trim(), preset.quality.trim()].filter(Boolean).join(', ');
  if (artistImportPos.value && posText) {
    writeArtistTextIntoMainSection(posText);
  }
  if (artistImportNeg.value && preset.negative.trim()) {
    negativeOverride.value = preset.negative.trim();
    showAdvancedText.value = true;
  }
  if (artistImportParams.value && preset.boundParams) {
    applyBoundParamsToStudio(preset.boundParams);
  }
  toastr.success(`已导入画师串「${preset.name}」`, '绘台');
}

function applyInspectionSelection(ins: StudioImportInspection, decision: StudioImportDecision) {
  // 种子默认随机；仅当用户显式勾选「锁定种子」时才锁种
  if (ins.sourceSeed && ins.sourceSeed > 0) {
    seedVal.value = ins.sourceSeed;
    seedLocked.value = decision.lockSeed;
  } else {
    seedLocked.value = false;
  }

  // 1. 人物设定
  if (decision.importCharacters && ins.characters.length) {
    if (ins.recipeOrigin === 'character') {
      const target = ins.characters[0];
      const existing = characters.value.find(c => c.name === target.name);
      if (!existing) {
        characters.value.push({
          uid: charSeq++,
          name: target.name,
          tag: target.tag,
          nl: target.nl,
          uc: target.uc,
          center: target.center,
          posOpen: false,
        });
      }
    } else {
      characters.value = ins.characters.map(c => ({
        uid: charSeq++,
        name: c.name,
        tag: c.tag,
        nl: c.nl,
        uc: c.uc,
        center: c.center,
        posOpen: false,
      }));
    }
  }

  // 2. 正面提示词（库图自动拆为「主体·画师串折叠 + 分区·画面词展开」；本地图全部归入单一主体区）
  if (ins.isLibrarySource) {
    const wantArtist = decision.importArtist && !!ins.artistPrompt.trim();
    const wantPos = decision.importPositive && !!(ins.prompt.trim() || ins.studioSections?.length);

    if (wantArtist) {
      randomArtistMode.value = false;
      selectedArtistId.value = ins.artistId ?? '';
      selectedArtistName.value = ins.artistName ?? '原图画师串';
    }

    if (ins.studioSections?.length && wantArtist && wantPos) {
      promptSections.value = ins.studioSections.map((sec, idx) => ({
        uid: sectionSeq++,
        isMain: idx === 0,
        label: idx === 0 ? '主体' : `分区 ${idx}`,
        text: sec.text.trim(),
        collapsed: idx === 0,
        fromArtist: idx === 0,
      }));
    } else if (wantArtist && wantPos) {
      promptSections.value = [
        {
          uid: sectionSeq++,
          isMain: true,
          label: '主体',
          text: ins.artistPrompt.trim(),
          collapsed: true,
          fromArtist: true,
        },
        {
          uid: sectionSeq++,
          isMain: false,
          label: '分区 1',
          text: ins.prompt.trim(),
          collapsed: false,
        },
      ];
    } else if (wantArtist) {
      writeArtistTextIntoMainSection(ins.artistPrompt.trim());
    } else if (wantPos) {
      const main = promptSections.value[0];
      if (main?.fromArtist && main.text.trim()) {
        promptSections.value = [
          main,
          {
            uid: sectionSeq++,
            isMain: false,
            label: '分区 1',
            text: ins.prompt.trim(),
            collapsed: false,
          },
        ];
      } else {
        promptSections.value = [
          {
            uid: sectionSeq++,
            isMain: true,
            label: '主体',
            text: ins.prompt.trim(),
            collapsed: false,
            fromArtist: false,
          },
        ];
      }
    }

    if (decision.importPositive) {
      nlText.value = ins.nl.trim();
      if (ins.nl.trim()) showAdvancedText.value = true;
    }
  } else if (decision.importPositive && (ins.prompt.trim() || ins.nl.trim())) {
    // 本地图片：无库侧写数据，全部正面词统一放入单一展开的主体区
    randomArtistMode.value = false;
    selectedArtistId.value = '';
    selectedArtistName.value = '';
    promptSections.value = [
      {
        uid: sectionSeq++,
        isMain: true,
        label: '主体',
        text: ins.prompt.trim(),
        collapsed: false,
        fromArtist: false,
      },
    ];
    nlText.value = ins.nl.trim();
    if (ins.nl.trim()) showAdvancedText.value = true;
  }

  // 3. 负面提示词
  if (decision.importNegative && ins.negative.trim()) {
    negativeOverride.value = ins.negative.trim();
    showAdvancedText.value = true;
  }

  // 4. 生成参数（模型、尺寸、步数、CFG、Rescale、采样器、噪声表）
  if (decision.importParams) {
    applyBoundParamsToStudio(ins.boundParams, ins.width, ins.height);
  }
}

async function onImportModalConfirm(decision: StudioImportDecision) {
  const ins = pendingImport.value;
  pendingImport.value = null;
  if (!ins) return;

  try {
    const importedAnyRecipe =
      decision.importArtist ||
      decision.importPositive ||
      decision.importNegative ||
      decision.importCharacters ||
      decision.importParams ||
      decision.lockSeed;

    if (importedAnyRecipe && ins.hasRecipe) {
      applyInspectionSelection(ins, decision);
    }

    if (decision.action === 'img2img' || decision.action === 'infill') {
      floorAnchor.value = ins.floorAnchor ?? null;
      linkedCharName.value = ins.linkedCharName ?? '';
      if (ins.imageSrc) {
        await setBaseImageFromSrc(ins.imageSrc, !importedAnyRecipe || decision.importParams);
      }
      mode.value = decision.action;
      infillCanvasEditing.value = true;
      mobilePane.value = 'edit';
      toastr.success(
        decision.action === 'infill'
          ? '已载入底图进入局部重绘，可涂抹重绘区域'
          : importedAnyRecipe && ins.hasRecipe
            ? '已载入底图并导入所选信息'
            : '已载入底图',
        '绘台',
      );
      return;
    }

    if (decision.action === 'ref') {
      if (decision.replaceExistingRefs) {
        preciseRefs.value = [];
      }
      if (ins.imageSrc) {
        await appendPreciseRefFromSrc(ins.imageSrc, ins.name, decision.refType);
      }
      if (mode.value === 'augment' || mode.value === 'clean') mode.value = 'txt2img';
      mobilePane.value = 'edit';
      toastr.success(`已将「${ins.name}」加入精准参考`, '绘台');
      return;
    }

    // 仅导入提示词与参数（文生图）
    floorAnchor.value = null;
    mode.value = 'txt2img';
    mobilePane.value = 'edit';
    toastr.success('已按勾选导入提示词与参数', '绘台');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function onBaseFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    if (mode.value === 'augment') {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      floorAnchor.value = null;
      await setBaseImageFromSrc(dataUrl, true);
      toastr.success('已载入待处理原图', '绘台');
      return;
    }
    const ins = await inspectImageForStudioImport({
      blob: file,
      name: file.name.replace(/\.[^.]+$/, ''),
      isLibrarySource: false,
      recommendedAction: 'base',
    });
    if (ins.hasRecipe) {
      pendingImport.value = ins;
      importModalOpen.value = true;
    } else {
      floorAnchor.value = null;
      await setBaseImageFromSrc(ins.imageSrc, true);
      toastr.success('已载入底图，可在画布查看或涂抹遮罩', '绘台');
    }
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function onRecipeFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const ins = await inspectImageForStudioImport({
      blob: file,
      name: file.name.replace(/\.[^.]+$/, ''),
      isLibrarySource: false,
      recommendedAction: 'recipe',
    });
    if (!ins.hasRecipe) ins.recommendedAction = 'base';
    pendingImport.value = ins;
    importModalOpen.value = true;
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '导入原图');
  }
}

async function onGalleryPicked(imagePath: string) {
  galleryPickerOpen.value = false;
  if (!imagePath) return;
  try {
    const fname = decodeURIComponent(imagePath.split('/').pop() ?? 'image.png').replace(/\.[^.]+$/, '');
    const imageKey = decodeURIComponent(imagePath).replace(/^\/+/, '');
    if (baseGalleryPurpose.value === 'clean') {
      await loadCleanTargetFromSrc(imagePath, fname);
      return;
    }
    if (baseGalleryPurpose.value === 'ref') {
      await appendPreciseRefFromSrc(imagePath, fname, 'character');
      toastr.success('已从图库添加到精准参考', '绘台');
      return;
    }
    if (mode.value === 'augment' && baseGalleryPurpose.value === 'base') {
      floorAnchor.value = null;
      await setBaseImageFromSrc(imagePath, true);
      toastr.success('已从图库载入待处理原图', '绘台');
      return;
    }
    const ins = await inspectImageForStudioImport({
      src: imagePath,
      imageKey,
      name: fname,
      isLibrarySource: true,
      recommendedAction: baseGalleryPurpose.value === 'recipe' ? 'recipe' : 'base',
    });
    if (baseGalleryPurpose.value === 'base' && !ins.hasRecipe) {
      floorAnchor.value = ins.floorAnchor ?? null;
      await setBaseImageFromSrc(ins.imageSrc || imagePath, true);
      toastr.success('已从图库载入底图', '绘台');
      return;
    }
    if (!ins.hasRecipe) ins.recommendedAction = 'base';
    pendingImport.value = ins;
    importModalOpen.value = true;
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function runAiPolish() {
  if (!aiIdea.value.trim()) {
    toastr.warning('先写一句你想要的画面想法', 'AI 写词');
    return;
  }
  aiBusy.value = true;
  try {
    const res = await polishStudioPromptWithAi(
      aiIdea.value,
      characters.value.map(c => c.name).filter(Boolean),
    );
    // 保护主体区的画师串：若已有画面分区则写入第一个画面分区，若主体是画师串则自动新建画面分区填入
    const firstSceneSec = promptSections.value.find(s => !s.isMain);
    const mainSec = promptSections.value[0];
    if (firstSceneSec) {
      firstSceneSec.text = res.prompt;
      firstSceneSec.collapsed = false;
    } else if (mainSec?.fromArtist && mainSec.text.trim()) {
      addPromptSection(res.prompt);
    } else if (mainSec) {
      mainSec.text = res.prompt;
      mainSec.collapsed = false;
    }
    if (res.nl) {
      nlText.value = res.nl;
      showAdvancedText.value = true;
    }
    aiModalOpen.value = false;
    toastr.success('已填入润色后的提示词', 'AI 写词');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), 'AI 写词');
  } finally {
    aiBusy.value = false;
  }
}

/* ==================== 生成结果胶片条与动作 ==================== */

interface StudioResultItem {
  id: string;
  url: string;
  seed: number | null;
  mode: StudioWorkMode;
  beforeSrc?: string;
  /** 本张生成瞬间快照的完整提示词 tag，供存图写侧写与同词哈希（改左栏词不串旧图） */
  promptTag?: string;
  /** 本张生成瞬间的分区快照（供存绘台图库侧写后二次导回无损还原主体+分区结构） */
  studioSections?: { label: string; text: string; collapsed?: boolean }[];
  /** 存入图库时的分类标签（供界面直观显示已存去向） */
  savedCategory?: string;
  /** 正在自动落盘存图库 */
  saving?: boolean;
  meta?: GenerationMeta;
  savedPath?: string;
  favorited?: boolean;
  createdAt: number;
}

const results = ref<StudioResultItem[]>([]);
const activeResultId = ref<string | null>(null);
const compareMode = ref(false);
const floorAnchor = ref<StudioFloorAnchor | null>(null);
const linkedCharName = ref('');
const coverAssignOpen = ref(false);

/** 响应式追踪当前活跃聊天 ID 与变更计数，切聊天/回主页/删楼瞬间联动隐藏失效的跨对话回填锚点。 */
const currentChatId = ref<string>(String(getContext()?.getCurrentChatId?.() ?? '').trim());
const chatAnchorTick = ref(0);
function refreshCurrentChatAnchorState() {
  currentChatId.value = String(getContext()?.getCurrentChatId?.() ?? '').trim();
  chatAnchorTick.value += 1;
}

/** 仅当 floorAnchor 严格归属于当前打开的对话且目标楼层/槽位存在时才生效，彻底根治跨对话回填串台。 */
const activeFloorAnchor = computed<StudioFloorAnchor | null>(() => {
  void chatAnchorTick.value;
  return isFloorAnchorValidForCurrentChat(floorAnchor.value, currentChatId.value)
    ? floorAnchor.value
    : null;
});

const activeResult = computed(
  () => results.value.find(r => r.id === activeResultId.value) ?? results.value[0] ?? null,
);

const generating = ref(false);
const genStatus = ref('');
let activeAbort: AbortController | null = null;

function buildRunPlan(): NaiPlan {
  const base = cloneNaiPlan(baseActivePlan.value);
  base.model = customModel.value;
  // 随机画师串模式时交由 resolvePlanForGeneration 每张随机抽取并拼到最前；普通模式走所见即所得不叠方案画师串
  base.artistId = randomArtistMode.value ? RANDOM_NAI_ARTIST_ID : '';
  base.vibeIds = [];
  base.vibeStrengths = {};
  base.preciseRefs = [];
  // 绘台专属接入点优先级 > 主方案接入点
  const epId = studioEndpointId.value;
  if (epId && settings.nai.endpoints.some(e => e.id === epId)) {
    base.endpointId = epId;
  }
  base.steps = stepsVal.value;
  base.scale = scaleVal.value;
  base.cfgRescale = cfgRescaleVal.value;
  base.sampler = samplerVal.value;
  base.noiseSchedule = isNai5(customModel.value) ? 'karras' : noiseScheduleVal.value;
  // 绘台种子由 seedLocked 独立掌控，不受全局方案固定种子干扰
  base.seed = 0;
  return base;
}

async function resolveStudioPreciseRefs(targetModel: string): Promise<NaiResolvedPreciseRef[]> {
  if (!naiSupportsPreciseRef(targetModel) || !preciseRefs.value.length) return [];
  if (mode.value === 'infill' && isNai5(targetModel)) return [];
  const out: NaiResolvedPreciseRef[] = [];
  for (const item of preciseRefs.value) {
    const b64 = await preparePreciseRefBase64(item.rawSrc, targetModel);
    out.push({
      imageBase64: b64,
      refType: item.refType,
      strength: item.strength,
      fidelity: item.fidelity,
      preferSameOutfit: item.preferSameOutfit,
      name: item.name,
    });
  }
  return out;
}

async function startGenerate() {
  if (generating.value || mode.value === 'clean') return;
  const ep = effectiveEndpoint.value;
  if (!ep.url.trim() || !ep.key.trim()) {
    toastr.warning('请先在「渠道」页填好 NAI 接入点地址和 API Key', '绘台');
    return;
  }

  if (mode.value !== 'txt2img' && !baseImageBase64.value) {
    toastr.warning('请先选择一张底图再开始处理', '绘台');
    return;
  }
  if (mode.value === 'infill' && !maskBase64.value) {
    toastr.warning('请先在图片上涂抹需要重绘的区域', '绘台');
    return;
  }
  const mergedPrompt = combinedPositivePrompt.value;
  if (mode.value !== 'augment' && !isPureUpscaleMode.value && !mergedPrompt && !randomArtistMode.value) {
    toastr.warning('请先填写正面提示词', '绘台');
    return;
  }

  generating.value = true;
  activeAbort = new AbortController();
  const signal = activeAbort.signal;
  if (isMobile.value) mobilePane.value = 'canvas';

  try {
    // 图生图「2×纯超分」：直接走官方 V5 扩散超分 (/ai/upscale)，不吃提示词与强度、保持五官构图不变
    if (isPureUpscaleMode.value) {
      const price = naiV5UpscalePrice(
        baseImageWidth.value || widthVal.value,
        baseImageHeight.value || heightVal.value,
      );
      if (price === null) {
        toastr.warning('当前原图已超 314 万像素上限，无需再做 2× 纯超分', '绘台');
        return;
      }
      const target = naiV5UpscaleTargetSize(
        baseImageWidth.value || widthVal.value,
        baseImageHeight.value || heightVal.value,
      );
      genStatus.value = `2× 纯超分至 ${target.width}×${target.height}…`;
      const pngBase = await ensurePngImageBase64(baseImageSrc.value || baseImageBase64.value);
      const release = await acquireNaiSlot(signal, ep.id);
      try {
        const res = await upscaleNaiV5Image(
          { endpointId: ep.id, url: ep.url, key: ep.key },
          {
            image: pngBase.base64,
            model: effectiveModel.value,
          },
          signal,
          {
            onRetry: info => {
              genStatus.value = `接口限流，重试中 (${info.attempt}/${info.max})…`;
            },
          },
        );
        const entry: StudioResultItem = {
          id: randomUuid(),
          url: res.url,
          seed: null,
          mode: 'img2img',
          beforeSrc: baseImageSrc.value,
          createdAt: Date.now(),
        };
        results.value.unshift(entry);
        activeResultId.value = entry.id;
        compareMode.value = true;
        void autoArchiveStudioResult(results.value[0]);
        void refreshNaiQuota(ep, { force: true });
      } finally {
        release();
      }
      return;
    }

    if (mode.value === 'augment') {
      genStatus.value = `${activeAugmentMeta.value.label}处理中…`;
      const rawW = baseImageWidth.value || widthVal.value;
      const rawH = baseImageHeight.value || heightVal.value;
      const fit = fitAugmentDimensions(rawW, rawH);
      // 统一经 resizeImageToTarget 对齐 64 倍数/314 万像素上限并确保发出字节为标准 PNG（已是目标尺寸 PNG 时零重绘直出）
      const preparedAugBase = await resizeImageToTarget(
        baseImageSrc.value || baseImageBase64.value,
        fit.width,
        fit.height,
        'image',
      );
      const release = await acquireNaiSlot(signal, ep.id);
      try {
        const list = await augmentNaiImages(
          { endpointId: ep.id, url: ep.url, key: ep.key },
          {
            reqType: augmentType.value,
            image: preparedAugBase.base64,
            width: fit.width,
            height: fit.height,
            prompt: augmentPrompt.value,
            emotion: augmentEmotion.value,
            defry: augmentDefry.value,
          },
          signal,
          {
            onRetry: info => {
              genStatus.value = `接口限流，重试中 (${info.attempt}/${info.max})…`;
            },
          },
        );
        const primary = list[0];
        const entry: StudioResultItem = {
          id: randomUuid(),
          url: primary.url,
          seed: null,
          mode: 'augment',
          beforeSrc: preparedAugBase.dataUrl || baseImageSrc.value,
          createdAt: Date.now(),
        };
        results.value.unshift(entry);
        activeResultId.value = entry.id;
        compareMode.value = true;
        void autoArchiveStudioResult(results.value[0]);
        void refreshNaiQuota(ep, { force: true });
      } finally {
        release();
      }
      return;
    }

    const baseRunPlan = buildRunPlan();
    // 按模型族缓存精准参考预处理结果（V5 走 97 档 1MP 裁切 / V4.5 走黑边填充），确保随机画师串跨模型抽签时绝不发错分桶
    const preciseRefCache = new Map<string, NaiResolvedPreciseRef[]>();
    const getResolvedRefsForModel = async (targetModel: string): Promise<NaiResolvedPreciseRef[]> => {
      if (!naiSupportsPreciseRef(targetModel) || !preciseRefs.value.length) return [];
      if (mode.value === 'infill' && isNai5(targetModel)) return [];
      const bucketKey = isNai5(targetModel) ? 'v5' : 'v45';
      const cached = preciseRefCache.get(bucketKey);
      if (cached) return cached;
      const computedRefs = await resolveStudioPreciseRefs(targetModel);
      preciseRefCache.set(bucketKey, computedRefs);
      return computedRefs;
    };
    const isEnhanceRun = mode.value === 'img2img' && enhanceScale.value !== 'none';
    const isFocusedInfill = mode.value === 'infill' && !!inpaintCropBox.value;
    const fullBaseW = baseImageWidth.value || widthVal.value;
    const fullBaseH = baseImageHeight.value || heightVal.value;
    const focusPlan =
      isFocusedInfill && inpaintCropBox.value
        ? resolveFocusedInpaintPlan(fullBaseW, fullBaseH, inpaintCropBox.value)
        : null;
    const focusedInputs = focusPlan
      ? await prepareFocusedInpaintCrop(
          baseImageSrc.value || baseImageBase64.value,
          maskDataUrl.value || maskBase64.value,
          focusPlan,
        )
      : null;
    if (focusPlan && focusedInputs && !focusedInputs.hasMaskInCrop) {
      toastr.warning('当前框选区域内还没有涂抹遮罩，请在选框内涂抹或移动选框位置', '框选重绘');
      return;
    }

    // 普通图生图 / 整图重绘预先将底图与 8×8 网格量化二值遮罩精确对齐目标画幅（64 倍数）；框选重绘与放大增强则使用各自局部/放大输入
    const alignedBase =
      (mode.value === 'img2img' && !isEnhanceRun) || (mode.value === 'infill' && !focusPlan)
        ? await resizeImageToTarget(
            baseImageSrc.value || baseImageBase64.value,
            widthVal.value,
            heightVal.value,
            'image',
          )
        : { base64: '', dataUrl: '' };
    const alignedMask =
      mode.value === 'infill' && !focusPlan
        ? await resizeImageToTarget(
            maskDataUrl.value || maskBase64.value,
            widthVal.value,
            heightVal.value,
            'mask',
          )
        : { base64: '', dataUrl: '' };
    const enhanceBaseCache = new Map<string, { base64: string; dataUrl: string }>();
    const charPrompts: ImageCharacterPrompt[] = characters.value
      .filter(c => c.tag.trim())
      .map(c => {
        const mappedCenter =
          focusPlan && c.center
            ? mapCharCenterToFocusedCrop(c.center, fullBaseW, fullBaseH, focusPlan)
            : c.center;
        return {
          name: c.name.trim() || '角色',
          tag: c.tag.trim(),
          nl: c.nl.trim(),
          ...(c.uc.trim() ? { uc: c.uc.trim() } : {}),
          ...(mappedCenter ? { center: mappedCenter } : {}),
        };
      });
    const runPromptTag = buildCurrentPromptTagForSidecar();
    const snapshotSections = promptSections.value
      .filter(s => s.text.trim())
      .map(s => ({ label: s.label, text: s.text.trim(), collapsed: s.collapsed }));
    const mainArtistSnap =
      !randomArtistMode.value &&
      promptSections.value[0]?.fromArtist &&
      promptSections.value[0].text.trim()
        ? {
            id: selectedArtistId.value || 'studio_main',
            name: selectedArtistName.value || '主体画师串',
            prompt: promptSections.value[0].text.trim(),
          }
        : null;

    const total = Math.max(1, Math.min(4, batchCount.value));
    for (let i = 0; i < total; i += 1) {
      if (signal.aborted) break;
      const stageVerb = focusPlan ? '框选重绘' : isEnhanceRun ? '放大增强' : '生成';
      genStatus.value =
        total > 1 ? `正在${stageVerb}第 ${i + 1}/${total} 张…` : `正在${stageVerb}…`;
      // 连抽时若开启了随机画师串，每张独立重抽一条画师串；所见即所得模式保持原参数不变
      const runPlan = resolvePlanForGeneration(cloneNaiPlan(baseRunPlan));
      if (!randomArtistMode.value) {
        runPlan.model = customModel.value;
        runPlan.steps = stepsVal.value;
        runPlan.scale = scaleVal.value;
        runPlan.cfgRescale = cfgRescaleVal.value;
        runPlan.sampler = samplerVal.value;
        runPlan.noiseSchedule = isNai5(customModel.value) ? 'karras' : noiseScheduleVal.value;
      }
      const thisSeed =
        i === 0 && seedLocked.value && seedVal.value > 0
          ? Math.floor(seedVal.value)
          : decideSeed('nai', undefined, runPlan);
      const effectiveInpaintStr = naiSupportsInpaintStrength(runPlan.model) ? infillStrength.value : 1.0;
      const runResolvedRefs = await getResolvedRefsForModel(runPlan.model);
      const useClientFeatherComposite =
        mode.value === 'infill' && (!!focusPlan || infillAddOriginal.value);

      let sendW = focusPlan ? focusPlan.sendW : widthVal.value;
      let sendH = focusPlan ? focusPlan.sendH : heightVal.value;
      let runImg2ImgBase = alignedBase;
      let upscaledEnhanceFlag = false;
      if (isEnhanceRun) {
        const enh = resolveEnhanceDimensions(
          baseImageWidth.value || widthVal.value,
          baseImageHeight.value || heightVal.value,
          enhanceScale.value,
          runPlan.model,
        );
        sendW = enh.sendW;
        sendH = enh.sendH;
        upscaledEnhanceFlag = enh.upscaledEnhance;
        const cacheKey = `${sendW}x${sendH}`;
        let cached = enhanceBaseCache.get(cacheKey);
        if (!cached) {
          cached = await resizeImageToTarget(
            baseImageSrc.value || baseImageBase64.value,
            sendW,
            sendH,
            'image',
          );
          enhanceBaseCache.set(cacheKey, cached);
        }
        runImg2ImgBase = cached;
      }

      const infillBase64 = focusPlan && focusedInputs ? focusedInputs.base64 : alignedBase.base64;
      const infillMaskBase64 =
        focusPlan && focusedInputs ? focusedInputs.maskBase64 : alignedMask.base64;

      const output = await generateImage(
        {
          prompt: mergedPrompt || '1girl',
          nl: nlText.value.trim(),
          characters: charPrompts,
          seed: thisSeed,
          width: sendW,
          height: sendH,
          naiPlanOverride: runPlan,
          forceNai: true,
          ignoreComicDirector: true,
          negativeOverride: negativeOverride.value.trim() || undefined,
          studioDirectMode: !randomArtistMode.value,
          preciseRefs: runResolvedRefs,
          skipPlanPreciseRefs: true,
          ...(mode.value === 'img2img'
            ? {
                img2img: {
                  image: runImg2ImgBase.base64,
                  strength: img2imgStrength.value,
                  noise: img2imgNoise.value,
                  ...(isEnhanceRun
                    ? {
                        upscaledEnhance: upscaledEnhanceFlag,
                        allowEnhanceSize: true,
                      }
                    : {}),
                },
              }
            : {}),
          ...(mode.value === 'infill'
            ? {
                infill: {
                  image: infillBase64,
                  mask: infillMaskBase64,
                  strength: effectiveInpaintStr,
                  addOriginalImage: infillAddOriginal.value,
                  clientComposite: useClientFeatherComposite,
                },
              }
            : {}),
        },
        signal,
        {
          onRetry: info => {
            if (info) genStatus.value = `接口限流，重试中 (${info.attempt}/${info.max})…`;
          },
        },
      );

      let finalImageUrl = output.result.url;
      if (focusPlan && focusedInputs && baseImageSrc.value) {
        finalImageUrl = await compositeFocusedInpaintToBase(
          baseImageSrc.value,
          output.result.url,
          focusedInputs.maskDataUrl,
          focusPlan,
        );
      } else if (useClientFeatherComposite && alignedBase.dataUrl && alignedMask.dataUrl) {
        finalImageUrl = await compositeInpaintToBase(
          alignedBase.dataUrl,
          output.result.url,
          alignedMask.dataUrl,
          sendW,
          sendH,
        );
      }

      let finalMeta: GenerationMeta =
        mainArtistSnap && !output.meta.artist
          ? { ...output.meta, artist: mainArtistSnap }
          : output.meta;
      if (focusPlan && fullBaseW > 0 && fullBaseH > 0) {
        finalMeta = { ...finalMeta, width: fullBaseW, height: fullBaseH };
      }

      const entry: StudioResultItem = {
        id: randomUuid(),
        url: finalImageUrl,
        seed: output.seed,
        mode: mode.value,
        beforeSrc:
          mode.value !== 'txt2img'
            ? focusPlan
              ? baseImageSrc.value
              : runImg2ImgBase.dataUrl || alignedBase.dataUrl || baseImageSrc.value
            : undefined,
        promptTag: runPromptTag,
        studioSections: snapshotSections,
        meta: finalMeta,
        createdAt: Date.now(),
      };
      results.value.unshift(entry);
      activeResultId.value = entry.id;
      if (mode.value === 'infill') {
        infillCanvasEditing.value = false;
      }
      compareMode.value = mode.value !== 'txt2img';
      void autoArchiveStudioResult(results.value[0]);
    }
    void refreshNaiQuota(ep, { force: true });
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      toastr.error(err instanceof Error ? err.message : String(err), '绘台');
    }
  } finally {
    generating.value = false;
    genStatus.value = '';
    activeAbort = null;
  }
}

function cancelGenerate() {
  activeAbort?.abort();
}

function buildCurrentPromptTagForSidecar(): string {
  // 若主体区放的是画师串且下方另有画面分区，侧写 prompt 记纯画面词、画师串归入 meta.artist，保持与剧情图库同构
  const main = promptSections.value[0];
  const hasSeparateArtist = !!(main?.fromArtist && main.text.trim() && promptSections.value.length > 1);
  const sceneText = hasSeparateArtist
    ? joinPromptSections(promptSections.value.slice(1).map(s => s.text))
    : combinedPositivePrompt.value;
  const tag = sceneText || combinedPositivePrompt.value;
  if (!tag && !characters.value.some(c => c.tag.trim())) return '';
  const sizeKind = widthVal.value > heightVal.value ? 'landscape' : 'portrait';
  return serializeImageTag({
    tag,
    nl: nlText.value.trim(),
    negative: negativeOverride.value.trim(),
    characters: characters.value
      .filter(c => c.tag.trim())
      .map(c => ({
        name: c.name.trim() || '角色',
        tag: c.tag.trim(),
        nl: c.nl.trim(),
        ...(c.uc.trim() ? { uc: c.uc.trim() } : {}),
        ...(c.center ? { center: c.center } : {}),
      })),
    size: sizeKind,
  });
}

/** 成品出图后自动落盘至绘台图库对应分类（防刷新/切后台丢图）；失败时静默保留手动补存入口。 */
async function autoArchiveStudioResult(item: StudioResultItem): Promise<void> {
  if (item.savedPath || item.saving) return;
  const category = activeStudioCategory.value;
  const catLabel = activeStudioCategoryLabel.value;
  item.saving = true;
  try {
    const path = await saveStudioImageToGallery(item.url, {
      favorite: false,
      category,
      promptTag: item.promptTag ?? '',
      seed: item.seed,
      meta: item.meta,
      studioSections: item.studioSections,
    });
    item.savedPath = path;
    item.savedCategory = catLabel;
  } catch (err) {
    console.warn('[柏宝绘] 绘台成品自动存入图库失败:', err);
    toastr.warning('自动存入图库失败，可点画布下方「存图库」手动补存', '绘台');
  } finally {
    item.saving = false;
  }
}

async function saveActiveToGallery(favorite = false) {
  const item = activeResult.value;
  if (!item) return;
  try {
    // 若正在自动落盘中，等待片刻避免重复上传
    if (item.saving) {
      toastr.info('正在自动存入图库，请稍候…', '绘台');
      return;
    }
    // 若当前成品已自动/手动落盘，点「收藏」直接切换收藏态而不重复上传；点「已存库」则轻提示去向
    if (item.savedPath) {
      if (favorite) {
        const nextFav = !item.favorited;
        setFavoriteImage(item.savedPath, nextFav);
        item.favorited = nextFav;
        toastr.success(nextFav ? '已加入图库收藏' : '已取消收藏', '绘台');
      } else {
        const label = item.savedCategory || activeStudioCategoryLabel.value;
        toastr.info(`已自动存入图库「绘台 · ${label}」`, '绘台');
      }
      return;
    }
    const category = activeStudioCategory.value;
    const catLabel = activeStudioCategoryLabel.value;
    item.saving = true;
    try {
      const path = await saveStudioImageToGallery(item.url, {
        favorite,
        category,
        promptTag: item.promptTag ?? (item.mode !== 'augment' ? buildCurrentPromptTagForSidecar() : ''),
        seed: item.seed,
        meta: item.meta,
        studioSections: item.studioSections,
      });
      item.savedPath = path;
      item.savedCategory = catLabel;
      if (favorite) item.favorited = true;
      toastr.success(
        favorite
          ? `已存入「绘台 · ${catLabel}」并加入收藏`
          : `已存入图库「绘台 · ${catLabel}」`,
        '绘台',
      );
    } finally {
      item.saving = false;
    }
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function writeBackToFloor() {
  const item = activeResult.value;
  const anchor = activeFloorAnchor.value;
  if (!item || !anchor) {
    toastr.warning('当前对话中未关联有效楼层槽位，无法回填', '绘台');
    return;
  }
  try {
    await writeStudioImageBackToFloor(anchor, item.url, item.seed, item.meta);
    toastr.success(`已回填到第 ${anchor.floor + 1} 楼槽位（可在同槽对比查看）`, '绘台');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function assignAsCharCover(charName: string, scope: 'global' | 'chat' | 'studio') {
  const item = activeResult.value;
  if (!item) return;
  coverAssignOpen.value = false;
  try {
    await setStudioImageAsCharCover(item.url, charName, scope);
    toastr.success(`已设为「${charName}」的公式照封面`, '绘台');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

async function useResultAs(targetMode: 'img2img' | 'infill' | 'augment') {
  const item = activeResult.value;
  if (!item) return;
  await setBaseImageFromSrc(item.url, true);
  mode.value = targetMode;
  compareMode.value = false;
  infillCanvasEditing.value = true;
  if (isMobile.value) {
    if (targetMode === 'infill') mobileInpaintOpen.value = true;
    else mobilePane.value = 'edit';
  }
}

/** 对当前画布成品一键执行官方 V5 2× 扩散超分（不改五官构图，输出清晰度翻倍并自动对比）。 */
async function quickUpscaleActiveResult() {
  if (generating.value) return;
  const item = activeResult.value;
  if (!item) return;
  const ep = effectiveEndpoint.value;
  if (!ep.url.trim() || !ep.key.trim()) {
    toastr.warning('请先在「渠道」页填好 NAI 接入点地址和 API Key', '绘台');
    return;
  }

  generating.value = true;
  activeAbort = new AbortController();
  const signal = activeAbort.signal;
  genStatus.value = '读取原图…';

  try {
    const loaded = await loadImageAsBase64(item.url);
    const price = naiV5UpscalePrice(loaded.width, loaded.height);
    if (price === null) {
      toastr.warning(
        `当前图片已是超清大图（${loaded.width}×${loaded.height}），超出 314 万像素上限无需再 2× 超分`,
        '绘台',
      );
      return;
    }
    const target = naiV5UpscaleTargetSize(loaded.width, loaded.height);
    const pngBase = await ensurePngImageBase64(loaded.dataUrl);
    genStatus.value = `2× 超分至 ${target.width}×${target.height}…`;
    const release = await acquireNaiSlot(signal, ep.id);
    try {
      const res = await upscaleNaiV5Image(
        { endpointId: ep.id, url: ep.url, key: ep.key },
        { image: pngBase.base64, model: effectiveModel.value },
        signal,
        {
          onRetry: info => {
            genStatus.value = `接口限流，重试中 (${info.attempt}/${info.max})…`;
          },
        },
      );
      const nextMeta: GenerationMeta | undefined = item.meta
        ? { ...item.meta, width: target.width, height: target.height }
        : undefined;
      const entry: StudioResultItem = {
        id: randomUuid(),
        url: res.url,
        seed: item.seed,
        mode: item.mode,
        beforeSrc: item.url,
        promptTag: item.promptTag,
        studioSections: item.studioSections,
        meta: nextMeta,
        createdAt: Date.now(),
      };
      results.value.unshift(entry);
      activeResultId.value = entry.id;
      if (mode.value === 'infill') infillCanvasEditing.value = false;
      compareMode.value = true;
      void autoArchiveStudioResult(results.value[0]);
      void refreshNaiQuota(ep, { force: true });
      toastr.success(`已完成 2× 超分（${target.width}×${target.height}）`, '绘台');
    } finally {
      release();
    }
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      toastr.error(err instanceof Error ? err.message : String(err), '2× 超分');
    }
  } finally {
    generating.value = false;
    genStatus.value = '';
    activeAbort = null;
  }
}

/* ==================== 画布就地无级缩放与平移（手机双指捏合拖动 / 电脑滚轮缩放+拖移，非灯箱弹窗） ==================== */

const STAGE_MIN_ZOOM = 1;
const STAGE_MAX_ZOOM = 6;
const previewStageRef = ref<HTMLElement | null>(null);
const stageZoomScale = ref(1);
const stagePanX = ref(0);
const stagePanY = ref(0);
const stageSpacePressed = ref(false);
const stagePinching = ref(false);
const stagePanning = ref(false);

const stageZoomPercent = computed(() => Math.round(stageZoomScale.value * 100));

const stageShowingInpaintCanvas = computed(
  () => mode.value === 'infill' && !isMobile.value && !!baseImageSrc.value && infillCanvasEditing.value,
);

const stageShowingCompare = computed(
  () => !stageShowingInpaintCanvas.value && !!(activeResult.value && compareMode.value && activeResult.value.beforeSrc),
);

const stageCanZoom = computed(() => {
  if (mode.value === 'clean') return !!cleanTarget.value?.imageSrc;
  if (stageShowingInpaintCanvas.value) return false;
  return !!(activeResult.value || (mode.value !== 'txt2img' && baseImageSrc.value));
});

function clampStagePan(nx: number, ny: number, scale: number): { x: number; y: number } {
  if (scale <= 1.005) return { x: 0, y: 0 };
  const el = previewStageRef.value;
  const sw = el?.clientWidth || 420;
  const sh = el?.clientHeight || 520;
  const maxX = Math.max(48, (sw * scale) / 2 - 42);
  const maxY = Math.max(48, (sh * scale) / 2 - 42);
  return {
    x: Math.max(-maxX, Math.min(maxX, nx)),
    y: Math.max(-maxY, Math.min(maxY, ny)),
  };
}

function resetStageZoom() {
  stageZoomScale.value = 1;
  stagePanX.value = 0;
  stagePanY.value = 0;
}

function zoomPreviewAtClientPoint(nextRawScale: number, clientX: number, clientY: number) {
  if (!stageCanZoom.value) return;
  const stage = previewStageRef.value;
  const prevScale = stageZoomScale.value;
  const nextScale = Math.max(STAGE_MIN_ZOOM, Math.min(STAGE_MAX_ZOOM, nextRawScale));
  if (nextScale <= 1.01) {
    resetStageZoom();
    return;
  }
  if (!stage) {
    stageZoomScale.value = nextScale;
    return;
  }
  const rect = stage.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const k = nextScale / prevScale;
  const rawX = (clientX - cx) * (1 - k) + stagePanX.value * k;
  const rawY = (clientY - cy) * (1 - k) + stagePanY.value * k;
  const clamped = clampStagePan(rawX, rawY, nextScale);
  stageZoomScale.value = nextScale;
  stagePanX.value = clamped.x;
  stagePanY.value = clamped.y;
}

function stepStageZoom(factor: number) {
  const stage = previewStageRef.value;
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  zoomPreviewAtClientPoint(
    stageZoomScale.value * factor,
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
  );
}

function toggleOrResetStageZoom() {
  if (stageZoomScale.value > 1.02) {
    resetStageZoom();
  } else {
    stepStageZoom(2);
  }
}

function onPreviewStageWheel(e: WheelEvent) {
  if (stageShowingInpaintCanvas.value || !stageCanZoom.value) return;
  e.preventDefault();
  const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
  const factor = Math.exp(-delta * 0.0018);
  zoomPreviewAtClientPoint(stageZoomScale.value * factor, e.clientX, e.clientY);
}

function onPreviewStageDblClick(e: MouseEvent) {
  if (stageShowingInpaintCanvas.value || stageShowingCompare.value || !stageCanZoom.value) return;
  if (stageZoomScale.value > 1.05) {
    resetStageZoom();
  } else {
    zoomPreviewAtClientPoint(2.5, e.clientX, e.clientY);
  }
}

let stagePanTrack: {
  pointerId: number;
  button: number;
  startX: number;
  startY: number;
  originPanX: number;
  originPanY: number;
  moved: boolean;
} | null = null;
let suppressNextContextMenu = false;

function onWindowStagePointerMove(e: PointerEvent) {
  if (!stagePanTrack || e.pointerId !== stagePanTrack.pointerId || stagePinching.value) return;
  const dx = e.clientX - stagePanTrack.startX;
  const dy = e.clientY - stagePanTrack.startY;
  if (!stagePanTrack.moved && Math.hypot(dx, dy) > 4) {
    stagePanTrack.moved = true;
    if (stagePanTrack.button === 2) suppressNextContextMenu = true;
  }
  if (!stagePanTrack.moved) return;
  e.preventDefault();
  const clamped = clampStagePan(
    stagePanTrack.originPanX + dx,
    stagePanTrack.originPanY + dy,
    stageZoomScale.value,
  );
  stagePanX.value = clamped.x;
  stagePanY.value = clamped.y;
}

function detachWindowStagePan() {
  window.removeEventListener('pointermove', onWindowStagePointerMove);
  window.removeEventListener('pointerup', onWindowStagePointerUp);
  window.removeEventListener('pointercancel', onWindowStagePointerUp);
}

function onWindowStagePointerUp(e: PointerEvent) {
  if (!stagePanTrack || e.pointerId !== stagePanTrack.pointerId) return;
  stagePanTrack = null;
  stagePanning.value = false;
  detachWindowStagePan();
}

function onPreviewStagePointerDown(e: PointerEvent) {
  if (stageShowingInpaintCanvas.value || !stageCanZoom.value || stagePinching.value) return;
  // 手机触屏单指在未放大态下不拦截，完整保留手机长按保存图片与对比滑杆手势
  if (e.pointerType === 'touch') return;
  const isRightOrMid = e.button === 1 || e.button === 2;
  const isSpaceLeft = e.button === 0 && stageSpacePressed.value;
  const isZoomedLeftOnPlainImg =
    e.button === 0 && !stageShowingCompare.value && stageZoomScale.value > 1.02;
  if (!isRightOrMid && !isSpaceLeft && !isZoomedLeftOnPlainImg) return;

  if (e.button !== 2) {
    // 右键先不在 pointerdown preventDefault，若未拖动松手仍可正常唤出浏览器「图片另存为」
    e.preventDefault();
  }
  stagePanTrack = {
    pointerId: e.pointerId,
    button: e.button,
    startX: e.clientX,
    startY: e.clientY,
    originPanX: stagePanX.value,
    originPanY: stagePanY.value,
    moved: false,
  };
  stagePanning.value = true;
  window.addEventListener('pointermove', onWindowStagePointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowStagePointerUp);
  window.addEventListener('pointercancel', onWindowStagePointerUp);
}

function onPreviewStageContextMenu(e: MouseEvent) {
  if (suppressNextContextMenu) {
    e.preventDefault();
    suppressNextContextMenu = false;
  }
}

let stageTouchPinch: { lastMidX: number; lastMidY: number; lastDist: number } | null = null;
let stageSingleTouchPan: {
  startX: number;
  startY: number;
  originPanX: number;
  originPanY: number;
} | null = null;

function onPreviewTouchStart(e: TouchEvent) {
  if (stageShowingInpaintCanvas.value || !stageCanZoom.value) return;
  if (e.touches.length >= 2) {
    e.preventDefault();
    stageSingleTouchPan = null;
    stagePinching.value = true;
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    stageTouchPinch = {
      lastMidX: (t0.clientX + t1.clientX) / 2,
      lastMidY: (t0.clientY + t1.clientY) / 2,
      lastDist: Math.max(8, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
    };
    return;
  }
  if (e.touches.length === 1 && stageZoomScale.value > 1.02 && !stageShowingCompare.value) {
    const t = e.touches[0];
    stageSingleTouchPan = {
      startX: t.clientX,
      startY: t.clientY,
      originPanX: stagePanX.value,
      originPanY: stagePanY.value,
    };
  }
}

function onPreviewTouchMove(e: TouchEvent) {
  if (stageShowingInpaintCanvas.value || !stageCanZoom.value) return;
  if (stageTouchPinch && e.touches.length >= 2) {
    e.preventDefault();
    const stage = previewStageRef.value;
    if (!stage) return;
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const midX = (t0.clientX + t1.clientX) / 2;
    const midY = (t0.clientY + t1.clientY) / 2;
    const dist = Math.max(8, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const prevScale = stageZoomScale.value;
    const nextScale = Math.max(
      STAGE_MIN_ZOOM,
      Math.min(STAGE_MAX_ZOOM, prevScale * (dist / stageTouchPinch.lastDist)),
    );
    if (nextScale <= 1.01) {
      resetStageZoom();
    } else {
      const k = nextScale / prevScale;
      const rawX = midX - cx - (stageTouchPinch.lastMidX - cx - stagePanX.value) * k;
      const rawY = midY - cy - (stageTouchPinch.lastMidY - cy - stagePanY.value) * k;
      const clamped = clampStagePan(rawX, rawY, nextScale);
      stageZoomScale.value = nextScale;
      stagePanX.value = clamped.x;
      stagePanY.value = clamped.y;
    }
    stageTouchPinch = { lastMidX: midX, lastMidY: midY, lastDist: dist };
    return;
  }
  if (stageSingleTouchPan && e.touches.length === 1 && stageZoomScale.value > 1.02) {
    e.preventDefault();
    const t = e.touches[0];
    const clamped = clampStagePan(
      stageSingleTouchPan.originPanX + (t.clientX - stageSingleTouchPan.startX),
      stageSingleTouchPan.originPanY + (t.clientY - stageSingleTouchPan.startY),
      stageZoomScale.value,
    );
    stagePanX.value = clamped.x;
    stagePanY.value = clamped.y;
  }
}

function onPreviewTouchEnd(e: TouchEvent) {
  if (e.touches.length < 2) {
    stageTouchPinch = null;
    stagePinching.value = false;
  }
  if (e.touches.length === 0) {
    stageSingleTouchPan = null;
  }
}

function onStageKeyDown(e: KeyboardEvent) {
  if (stageShowingInpaintCanvas.value) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
    return;
  }
  if (e.code === 'Space' && stageCanZoom.value && stageZoomScale.value > 1.02) {
    stageSpacePressed.value = true;
    e.preventDefault();
  }
}

function onStageKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') {
    stageSpacePressed.value = false;
  }
}

function lockResultSeed() {
  if (!activeResult.value?.seed) return;
  seedVal.value = activeResult.value.seed;
  seedLocked.value = true;
  toastr.info(`已锁定种子 ${activeResult.value.seed}`, '绘台');
}

function deleteResult(id: string) {
  const idx = results.value.findIndex(r => r.id === id);
  if (idx < 0) return;
  results.value.splice(idx, 1);
  if (activeResultId.value === id) {
    activeResultId.value = results.value[0]?.id ?? null;
  }
}

async function setBaseFromRefAsset(asset: NaiRefAsset) {
  try {
    const data = await loadRefAssetData(asset);
    const dataUrl = data.image.startsWith('data:')
      ? data.image
      : `data:${data.mime || 'image/png'};base64,${data.image}`;
    floorAnchor.value = null;
    await setBaseImageFromSrc(dataUrl, true);
    baseLibPickerOpen.value = false;
    toastr.success(`已载入底图「${asset.name}」`, '绘台');
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

/* ==================== 消费跨页面「一键导入绘台」总线（统一走前置检测与用途小卡） ==================== */

async function applyHandoff(payload: StudioHandoffPayload) {
  // 1. 来自参考大库的已归类资产（精准参考或底图库），意图已 100% 明确，直接载入不弹窗打扰
  if (payload.sourceHint === 'reflib' || payload.refAssetId || payload.baseImageRefAssetId) {
    floorAnchor.value = null;
    seedLocked.value = false;
    if (payload.baseImageRefAssetId) {
      const asset = ensureRefAssets().find(a => a.id === payload.baseImageRefAssetId);
      if (asset) await setBaseFromRefAsset(asset);
      mode.value = payload.mode ?? 'img2img';
    }
    if (payload.refAssetId) {
      const asset = ensureRefAssets().find(a => a.id === payload.refAssetId);
      if (asset) await addPreciseRefFromAsset(asset);
      if (!payload.baseImageRefAssetId) mode.value = payload.mode ?? 'txt2img';
    }
    mobilePane.value = 'edit';
    return;
  }

  // 2. 角色页无公式照封面时：直接加入角色槽不弹图卡
  const incomingImg = payload.baseImageUrl || payload.preciseRefImageUrl || '';
  if (!incomingImg) {
    if (Array.isArray(payload.characters) && payload.characters.length) {
      for (const c of payload.characters) {
        if (!characters.value.some(x => x.name === c.name)) {
          characters.value.push({
            uid: charSeq++,
            name: c.name,
            tag: c.tag,
            nl: c.nl,
            uc: c.uc ?? '',
            center: c.center ?? null,
            posOpen: false,
          });
        }
      }
      toastr.success(`已将角色「${payload.characters[0].name}」加入绘台角色槽`, '绘台');
    }
    mode.value = 'txt2img';
    mobilePane.value = 'edit';
    return;
  }

  // 3. 楼层卡片 / 图库灯箱 / 角色公式照：统一走前置探测 + 统一导入用途小卡（底图精修 / 精准参考 / 仅读词自由选）
  try {
    const isChar = payload.sourceHint === 'character';
    const firstChar = payload.characters?.[0];
    const ins = await inspectImageForStudioImport({
      src: incomingImg,
      imageKey: payload.imageKey || incomingImg,
      name: payload.preciseRefName || payload.linkedCharName || undefined,
      isLibrarySource: true,
      recommendedAction: isChar ? 'ref' : 'base',
      floorAnchor: payload.floorAnchor ?? null,
      linkedCharName: payload.linkedCharName,
      explicitFloorRecipe:
        !isChar && typeof payload.prompt === 'string' && payload.prompt.trim()
          ? {
              prompt: payload.prompt,
              nl: payload.nl,
              negative: payload.negative,
              characters: payload.characters,
              seed: payload.seed ?? null,
              meta: payload.meta,
            }
          : undefined,
      explicitCharacterRecipe:
        isChar && firstChar
          ? {
              name: firstChar.name,
              tag: firstChar.tag,
              nl: firstChar.nl,
              uc: firstChar.uc,
            }
          : undefined,
    });
    pendingImport.value = ins;
    importModalOpen.value = true;
    mobilePane.value = 'edit';
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : String(err), '绘台');
  }
}

/* ==================== 绘台工作区锁定（会话记忆）自动保存与恢复 ==================== */

let workspaceHydrated = false;
let workspaceSaveTimer: ReturnType<typeof setTimeout> | null = null;

function buildWorkspaceSnapshot(): StudioSessionSnapshot {
  return {
    v: 1,
    savedAt: Date.now(),
    mode: mode.value,
    customModel: customModel.value,
    activeSizeTier: activeSizeTier.value,
    widthVal: widthVal.value,
    heightVal: heightVal.value,
    stepsVal: stepsVal.value,
    scaleVal: scaleVal.value,
    cfgRescaleVal: cfgRescaleVal.value,
    samplerVal: samplerVal.value,
    noiseScheduleVal: noiseScheduleVal.value,
    seedLocked: seedLocked.value,
    seedVal: seedVal.value,
    batchCount: batchCount.value,
    selectedArtistId: selectedArtistId.value,
    selectedArtistName: selectedArtistName.value,
    randomArtistMode: randomArtistMode.value,
    promptSections: promptSections.value.map(s => ({
      isMain: s.isMain,
      label: s.label,
      text: s.text,
      collapsed: s.collapsed,
      fromArtist: s.fromArtist,
    })),
    nlText: nlText.value,
    negativeOverride: negativeOverride.value,
    showAdvancedText: showAdvancedText.value,
    characters: characters.value.map(c => ({
      name: c.name,
      tag: c.tag,
      nl: c.nl,
      uc: c.uc,
      center: c.center ? { ...c.center } : null,
    })),
    preciseRefs: preciseRefs.value.map(r => ({
      name: r.name,
      rawSrc: r.rawSrc,
      refType: r.refType,
      strength: r.strength,
      fidelity: r.fidelity,
      preferSameOutfit: r.preferSameOutfit,
    })),
    refsOpen: refsOpen.value,
    paramsOpen: paramsOpen.value,
    baseImageSrc: baseImageSrc.value,
    baseImageWidth: baseImageWidth.value,
    baseImageHeight: baseImageHeight.value,
    img2imgStrength: img2imgStrength.value,
    img2imgNoise: img2imgNoise.value,
    enhanceScale: enhanceScale.value,
    infillStrength: infillStrength.value,
    infillAddOriginal: infillAddOriginal.value,
    maskDataUrl: maskDataUrl.value,
    hasMaskStroke: hasMaskStroke.value,
    inpaintCropBox: inpaintCropBox.value ? { ...inpaintCropBox.value } : null,
    augmentType: augmentType.value,
    augmentPrompt: augmentPrompt.value,
    augmentEmotion: augmentEmotion.value,
    augmentDefry: augmentDefry.value,
    floorAnchor: floorAnchor.value ? { ...floorAnchor.value } : null,
    linkedCharName: linkedCharName.value,
    results: results.value.map(r => ({
      id: r.id,
      url: r.url,
      seed: r.seed,
      mode: r.mode,
      beforeSrc: r.beforeSrc,
      promptTag: r.promptTag,
      studioSections: r.studioSections,
      savedCategory: r.savedCategory,
      savedPath: r.savedPath,
      favorited: r.favorited,
      meta: r.meta,
      createdAt: r.createdAt,
    })),
    activeResultId: activeResultId.value,
  };
}

async function applyWorkspaceSnapshot(snap: StudioSessionSnapshot) {
  mode.value = snap.mode || 'txt2img';
  if (snap.customModel && NAI_MODELS.some(m => m.value === snap.customModel)) {
    customModel.value = snap.customModel;
  }
  activeSizeTier.value = snap.activeSizeTier || 'normal';
  if (snap.widthVal > 0) widthVal.value = snap.widthVal;
  if (snap.heightVal > 0) heightVal.value = snap.heightVal;
  if (snap.stepsVal > 0) stepsVal.value = snap.stepsVal;
  if (typeof snap.scaleVal === 'number') scaleVal.value = snap.scaleVal;
  if (typeof snap.cfgRescaleVal === 'number') cfgRescaleVal.value = snap.cfgRescaleVal;
  if (snap.samplerVal) samplerVal.value = snap.samplerVal;
  if (snap.noiseScheduleVal) {
    noiseScheduleVal.value = isNai5(customModel.value) ? 'karras' : snap.noiseScheduleVal;
  }
  seedLocked.value = !!snap.seedLocked;
  seedVal.value = typeof snap.seedVal === 'number' ? snap.seedVal : 0;
  batchCount.value = Math.max(1, Math.min(4, snap.batchCount || 1));

  selectedArtistId.value = snap.selectedArtistId || '';
  selectedArtistName.value = snap.selectedArtistName || '';
  randomArtistMode.value = !!snap.randomArtistMode;

  if (Array.isArray(snap.promptSections) && snap.promptSections.length > 0) {
    promptSections.value = snap.promptSections.map((s, idx) => ({
      uid: sectionSeq++,
      isMain: idx === 0,
      label: idx === 0 ? '主体' : `分区 ${idx}`,
      text: s.text ?? '',
      collapsed: !!s.collapsed,
      fromArtist: !!s.fromArtist,
    }));
  }
  nlText.value = snap.nlText ?? '';
  negativeOverride.value = snap.negativeOverride ?? '';
  showAdvancedText.value = !!snap.showAdvancedText;

  if (Array.isArray(snap.characters)) {
    characters.value = snap.characters.map(c => ({
      uid: charSeq++,
      name: c.name ?? '',
      tag: c.tag ?? '',
      nl: c.nl ?? '',
      uc: c.uc ?? '',
      center: c.center ? { ...c.center } : null,
      posOpen: false,
    }));
  }

  if (Array.isArray(snap.preciseRefs)) {
    preciseRefs.value = snap.preciseRefs.map(r => ({
      uid: randomUuid(),
      name: r.name || '精准参考',
      previewSrc: r.rawSrc,
      rawSrc: r.rawSrc,
      refType: r.refType || 'character',
      strength: clampRefStrength(r.strength, 0.6),
      fidelity: clampRefUnit(r.fidelity, 1),
      preferSameOutfit: !!r.preferSameOutfit,
    }));
  }
  refsOpen.value = !!snap.refsOpen;
  paramsOpen.value = !!snap.paramsOpen;

  img2imgStrength.value = typeof snap.img2imgStrength === 'number' ? snap.img2imgStrength : 0.65;
  img2imgNoise.value = typeof snap.img2imgNoise === 'number' ? snap.img2imgNoise : 0;
  enhanceScale.value = snap.enhanceScale ?? 'none';
  infillStrength.value = typeof snap.infillStrength === 'number' ? snap.infillStrength : 1;
  infillAddOriginal.value = snap.infillAddOriginal !== false;

  augmentType.value = NAI_AUGMENT_TOOLS.some(t => t.value === snap.augmentType)
    ? snap.augmentType
    : 'bg-removal';
  augmentPrompt.value = snap.augmentPrompt ?? '';
  augmentEmotion.value = snap.augmentEmotion || 'happy';
  augmentDefry.value = typeof snap.augmentDefry === 'number' ? snap.augmentDefry : 0;

  // 仅保留携带有效 chatId 的楼层锚点（老版本锁定快照里的无 chatId 孤儿锚点自动丢弃防跨对话串台）
  refreshCurrentChatAnchorState();
  floorAnchor.value = snap.floorAnchor?.chatId ? { ...snap.floorAnchor } : null;
  linkedCharName.value = snap.linkedCharName ?? '';

  if (Array.isArray(snap.results)) {
    results.value = snap.results.map(r => ({
      ...r,
      saving: false,
    }));
  }
  activeResultId.value = snap.activeResultId ?? results.value[0]?.id ?? null;

  baseImageSrc.value = snap.baseImageSrc ?? '';
  baseImageWidth.value = snap.baseImageWidth || 0;
  baseImageHeight.value = snap.baseImageHeight || 0;
  if (snap.baseImageSrc) {
    if (snap.baseImageSrc.startsWith('data:') && snap.baseImageSrc.includes(',')) {
      baseImageBase64.value = snap.baseImageSrc.split(',')[1] ?? '';
    } else {
      try {
        const loaded = await loadImageAsBase64(snap.baseImageSrc);
        baseImageSrc.value = loaded.dataUrl;
        baseImageBase64.value = loaded.base64;
        if (loaded.width > 0) baseImageWidth.value = loaded.width;
        if (loaded.height > 0) baseImageHeight.value = loaded.height;
      } catch {
        /* 历史静态底图若已被删除则静默跳过 */
      }
    }
  } else {
    baseImageBase64.value = '';
  }

  maskDataUrl.value = snap.maskDataUrl ?? '';
  hasMaskStroke.value = !!snap.hasMaskStroke;
  inpaintCropBox.value = snap.inpaintCropBox ? { ...snap.inpaintCropBox } : null;
  maskBase64.value =
    snap.maskDataUrl && snap.maskDataUrl.includes(',')
      ? snap.maskDataUrl.split(',')[1] ?? ''
      : snap.maskDataUrl ?? '';
  const hasActiveInfillResult =
    snap.mode === 'infill' &&
    results.value.some(r => r.id === activeResultId.value && r.mode === 'infill');
  infillCanvasEditing.value = !hasActiveInfillResult;
}

function flushWorkspaceSave() {
  if (workspaceSaveTimer) {
    clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer = null;
  }
  if (!workspaceHydrated || !studioSessionLocked.value) return;
  void saveStudioWorkspaceSnapshot(buildWorkspaceSnapshot());
}

function scheduleWorkspaceSave() {
  if (!workspaceHydrated || !studioSessionLocked.value) return;
  if (workspaceSaveTimer) clearTimeout(workspaceSaveTimer);
  workspaceSaveTimer = setTimeout(() => {
    workspaceSaveTimer = null;
    if (workspaceHydrated && studioSessionLocked.value) {
      void saveStudioWorkspaceSnapshot(buildWorkspaceSnapshot());
    }
  }, 260);
}

function toggleStudioSessionLock() {
  const next = !studioSessionLocked.value;
  studioSessionLocked.value = next;
  if (next) {
    void saveStudioWorkspaceSnapshot(buildWorkspaceSnapshot());
    toastr.success('已开启绘台锁定：自动保存当前任务，误触关窗不丢失', '绘台');
  } else {
    if (workspaceSaveTimer) {
      clearTimeout(workspaceSaveTimer);
      workspaceSaveTimer = null;
    }
    void clearStudioWorkspaceSnapshot();
    toastr.info('已解锁绘台：关闭窗口后不再保留当前暂存任务', '绘台');
  }
}

watch(
  [
    mode,
    customModel,
    activeSizeTier,
    widthVal,
    heightVal,
    stepsVal,
    scaleVal,
    cfgRescaleVal,
    samplerVal,
    noiseScheduleVal,
    seedLocked,
    seedVal,
    batchCount,
    selectedArtistId,
    selectedArtistName,
    randomArtistMode,
    promptSections,
    nlText,
    negativeOverride,
    showAdvancedText,
    characters,
    preciseRefs,
    refsOpen,
    paramsOpen,
    baseImageSrc,
    img2imgStrength,
    img2imgNoise,
    enhanceScale,
    infillStrength,
    infillAddOriginal,
    maskDataUrl,
    hasMaskStroke,
    inpaintCropBox,
    augmentType,
    augmentPrompt,
    augmentEmotion,
    augmentDefry,
    floorAnchor,
    linkedCharName,
    results,
    activeResultId,
  ],
  () => {
    scheduleWorkspaceSave();
  },
  { deep: true },
);

watch(
  () => studioBridge.seq,
  () => {
    refreshCurrentChatAnchorState();
    const next = consumeStudioHandoff();
    if (next) void applyHandoff(next);
  },
);

watch(
  () => [ui.open, ui.activePage] as const,
  ([open, page]) => {
    if (open && page === 'studio') {
      refreshCurrentChatAnchorState();
    }
  },
);

let detachChatEvents: (() => void) | null = null;

onMounted(async () => {
  refreshCurrentChatAnchorState();
  mq.addEventListener('change', onMqChange);
  window.addEventListener('keydown', onStageKeyDown);
  window.addEventListener('keyup', onStageKeyUp);
  const ctx = getContext();
  const ev = ctx?.eventTypes ?? ctx?.event_types;
  if (ctx?.eventSource && ev) {
    const onChatEvt = () => refreshCurrentChatAnchorState();
    const boundNames: string[] = [];
    for (const name of [ev.CHAT_CHANGED, ev.MESSAGE_DELETED, ev.MESSAGE_UPDATED]) {
      if (name) {
        ctx.eventSource.on(name, onChatEvt);
        boundNames.push(name);
      }
    }
    detachChatEvents = () => {
      for (const name of boundNames) {
        ctx.eventSource.off?.(name, onChatEvt);
      }
    };
  }
  if (studioSessionLocked.value) {
    const snap = getStudioMemorySnapshot() ?? (await loadStudioWorkspaceSnapshot());
    if (snap) {
      await applyWorkspaceSnapshot(snap);
    }
  }
  workspaceHydrated = true;
  const initial = consumeStudioHandoff();
  if (initial) {
    await applyHandoff(initial);
    flushWorkspaceSave();
  }
  void refreshNaiQuota(effectiveEndpoint.value);
  void refreshDiskStudioCategories();
});

onBeforeUnmount(() => {
  flushWorkspaceSave();
  detachChatEvents?.();
  detachChatEvents = null;
  detachWindowStagePan();
  window.removeEventListener('keydown', onStageKeyDown);
  window.removeEventListener('keyup', onStageKeyUp);
  closeCatMenu();
  closeImportMenu();
  mq.removeEventListener('change', onMqChange);
  if (blurTimer) clearTimeout(blurTimer);
  activeAbort?.abort();
});
</script>

<template>
  <section class="stu-root">
    <!-- 顶部极简条：全局风格分段模式 + 画师串快选 + 官号额度（点数 + V5%） -->
    <header class="stu-topbar">
      <div class="bbi-segmented stu-mode-seg" role="tablist" aria-label="绘台模式">
        <button
          v-for="tab in MODE_TABS"
          :key="tab.value"
          type="button"
          role="tab"
          class="bbi-seg stu-mode-btn"
          :class="{ 'is-on': mode === tab.value }"
          :aria-selected="mode === tab.value"
          @click="mode = tab.value"
        >
          {{ tab.label }}
        </button>
      </div>

      <div class="stu-top-right">
        <button
          v-if="mode !== 'clean'"
          ref="catBtnRef"
          type="button"
          class="bbi-btn bbi-btn-sm stu-cat-btn"
          :class="{ 'is-active': !!activeStudioCategory }"
          :title="`绘台存图分类：${activeStudioCategoryLabel}（未选择自动存入未分类）`"
          aria-haspopup="menu"
          :aria-expanded="catMenuOpen"
          @click.stop="toggleCatMenu"
        >
          <span class="stu-pill-txt">{{ activeStudioCategoryLabel }}</span>
          <Icon name="chevron" :size="10" class="stu-cat-caret" :class="{ 'is-open': catMenuOpen }" />
        </button>

        <button
          v-if="mode !== 'augment' && mode !== 'clean'"
          type="button"
          class="bbi-btn bbi-btn-sm stu-artist-btn"
          :class="{ 'is-active': randomArtistMode || !!selectedArtistName || !!selectedArtistId }"
          :title="randomArtistMode ? '当前为随机画师串：每次生图自动抽取并拼到最前' : '挑选画师串（可选择导入画师串内容与绑定参数）'"
          @click="artistPickerOpen = true"
        >
          <span class="stu-pill-txt">{{ artistBadgeText }}</span>
        </button>

        <button
          type="button"
          class="bbi-btn bbi-btn-sm stu-lock-btn"
          :class="{ 'is-active': studioSessionLocked }"
          :aria-pressed="studioSessionLocked"
          :title="
            studioSessionLocked
              ? '绘台锁定已开启：自动保存当前操作记录，误触关窗不丢失（点击解锁并清除暂存）'
              : '绘台未锁定：关闭窗口后清空当前暂存（点击开启自动保存）'
          "
          aria-label="锁定绘台工作区"
          @click="toggleStudioSessionLock"
        >
          <Icon :name="studioSessionLocked ? 'lock' : 'unlock'" :size="13" />
        </button>

        <NaiQuotaBadge v-if="!isMobile" :endpoint="effectiveEndpoint" />
      </div>
    </header>

    <!-- 手机端双态轻切条（创作 / 画布） -->
    <div v-if="isMobile" class="stu-mobile-switch">
      <button
        type="button"
        class="stu-msw-btn"
        :class="{ 'is-on': mobilePane === 'edit' }"
        @click="mobilePane = 'edit'"
      >
        创作区
      </button>
      <button
        type="button"
        class="stu-msw-btn"
        :class="{ 'is-on': mobilePane === 'canvas' }"
        @click="mobilePane = 'canvas'"
      >
        画布
        <span v-if="mode === 'clean' && cleanQueue.length" class="stu-msw-badge">
          {{ cleanQueue.length > 1 ? cleanQueue.length : '原图' }}
        </span>
        <span v-else-if="mode !== 'clean' && results.length" class="stu-msw-badge">{{ results.length }}</span>
        <span v-else-if="mode !== 'clean' && baseImageSrc && mode !== 'txt2img'" class="stu-msw-badge">底图</span>
      </button>
    </div>

    <!-- 主体：PC 左右双栏 / 手机双态 -->
    <div class="stu-main">
      <!-- 左侧：创作控制区 -->
      <div
        v-show="!isMobile || mobilePane === 'edit'"
        class="stu-left"
        @focusin="onEditorFocusIn"
        @focusout="onEditorFocusOut"
      >
        <div class="stu-scroll">
          <!-- 楼层来源锚点轻提示（严格校验同源聊天 chatId，切对话瞬间自动隐藏） -->
          <div v-if="activeFloorAnchor && mode !== 'clean'" class="stu-anchor-bar">
            <span>已关联第 {{ activeFloorAnchor.floor + 1 }} 楼图片槽位 · 精修后可一键回填</span>
            <button type="button" class="stu-link-btn" @click="floorAnchor = null">解除</button>
          </div>

          <!-- 「清除数据」独立面板：支持 当前 / 图库 / 本地 单图与批量选图，纯本地清除元数据与隐写并自选保存格式 -->
          <template v-if="mode === 'clean'">
            <div class="stu-card">
              <div class="stu-card-head">
                <span class="stu-sec-title">
                  待清除图片<template v-if="cleanQueue.length > 1"> ({{ cleanQueue.length }})</template>
                </span>
                <div class="stu-head-ops">
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    type="button"
                    :disabled="cleanInspecting || cleanExporting"
                    title="加入绘台当前正在查看的成品或底图"
                    @click="loadCleanTargetFromCurrent"
                  >
                    当前
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    type="button"
                    :disabled="cleanInspecting || cleanExporting"
                    title="从图库单选或多选批量导入图片"
                    @click="baseGalleryPurpose = 'clean'; galleryPickerOpen = true"
                  >
                    图库
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    type="button"
                    :disabled="cleanInspecting || cleanExporting"
                    title="从本地单选或多选批量导入图片"
                    @click="cleanFileInput?.click()"
                  >
                    本地
                  </button>
                  <input ref="cleanFileInput" type="file" accept="image/*" multiple hidden @change="onCleanFileChange" />
                </div>
              </div>

              <div v-if="results.length > 1" class="stu-clean-quick-row">
                <button
                  type="button"
                  class="stu-link-btn"
                  :disabled="cleanInspecting || cleanExporting"
                  @click="loadAllStudioResultsToClean"
                >
                  + 一键导入当前绘台全部 {{ results.length }} 张成品
                </button>
              </div>

              <p v-if="cleanInspecting && !cleanQueue.length" class="stu-empty-hint">
                {{
                  cleanInspectProgress
                    ? `正在本地读取并检测元数据 ${cleanInspectProgress.done}/${cleanInspectProgress.total}…`
                    : '正在本地读取并检测图片元数据…'
                }}
              </p>

              <div v-else-if="cleanTarget" class="stu-clean-box">
                <!-- 队列总览栏与批量缩略图条（≥ 2 张时自动展开，单图时极简隐藏不占高度） -->
                <div v-if="cleanQueue.length > 1" class="stu-clean-batch-wrap">
                  <div class="stu-clean-batch-bar">
                    <span class="stu-clean-batch-summary">
                      <template v-if="cleanInspecting && cleanInspectProgress">
                        正在检测 {{ cleanInspectProgress.done }}/{{ cleanInspectProgress.total }}…
                      </template>
                      <template v-else>
                        共 {{ cleanQueue.length }} 张 · {{ cleanMetaFoundCount }} 张检出生图元数据
                      </template>
                    </span>
                    <button
                      type="button"
                      class="stu-link-btn"
                      :disabled="cleanExporting"
                      @click="clearCleanQueue"
                    >
                      清空
                    </button>
                  </div>

                  <div class="stu-clean-strip" role="listbox" aria-label="批量待清除图片队列">
                    <div
                      v-for="item in cleanQueue"
                      :key="item.id"
                      class="stu-clean-thumb-item"
                      :class="{ 'is-on': cleanTarget.id === item.id }"
                      :title="item.name"
                      @click="selectCleanItem(item.id)"
                    >
                      <img :src="item.imageSrc" :alt="item.name" />
                      <span
                        v-if="item.hasMetadata"
                        class="stu-clean-meta-dot"
                        title="检测到生图元数据"
                      />
                      <button
                        type="button"
                        class="stu-film-del"
                        title="从队列移除"
                        :disabled="cleanExporting"
                        @click.stop="removeCleanItem(item.id)"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                </div>

                <!-- 当前选中项详情与实时检测状态 -->
                <div class="stu-base-preview">
                  <img
                    :src="cleanTarget.imageSrc"
                    alt="待清除原图"
                    class="stu-base-thumb"
                    @click="isMobile && (mobilePane = 'canvas')"
                  />
                  <div class="stu-base-meta">
                    <div class="stu-clean-name-row">
                      <div class="stu-clean-name" :title="cleanTarget.name">{{ cleanTarget.name }}</div>
                      <button
                        v-if="cleanQueue.length === 1"
                        type="button"
                        class="stu-link-btn"
                        :disabled="cleanExporting"
                        @click="clearCleanQueue"
                      >
                        清空
                      </button>
                      <button
                        v-else
                        type="button"
                        class="stu-link-btn"
                        :disabled="cleanExporting"
                        title="仅导出当前预览的这一张干净图"
                        @click="runCleanSingleItem(cleanTarget)"
                      >
                        单存此张
                      </button>
                    </div>
                    <div class="stu-base-dim-row">
                      <span>{{ cleanTarget.width }}×{{ cleanTarget.height }}</span>
                      <span class="stu-muted">· {{ cleanTarget.originalFormat }} · {{ formatByteSize(cleanTarget.originalBytes) }}</span>
                    </div>
                  </div>
                </div>
                <div class="stu-clean-status" :class="{ 'is-found': cleanTarget.hasMetadata }">
                  <Icon :name="cleanTarget.hasMetadata ? 'sparkles' : 'check'" :size="12" />
                  <span>{{ cleanTarget.summary }}</span>
                </div>
              </div>

              <p v-else class="stu-empty-hint">
                点右上角「当前 / 图库 / 本地」单选或多选载入图片，可一键彻底清除生图提示词、参数、EXIF 与 Alpha 隐写信息（多图支持逐张保存或打包 ZIP）。
              </p>
            </div>

            <div class="stu-card">
              <div class="stu-card-head">
                <span class="stu-sec-title">保存格式</span>
              </div>
              <div class="bbi-segmented stu-clean-fmt-seg" role="tablist" aria-label="清除数据保存格式">
                <button
                  v-for="opt in CLEAN_FORMAT_OPTIONS"
                  :key="opt.value"
                  type="button"
                  role="tab"
                  class="bbi-seg stu-clean-fmt-btn"
                  :class="{ 'is-on': cleanFormat === opt.value }"
                  :aria-selected="cleanFormat === opt.value"
                  @click="cleanFormat = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>

              <div v-if="cleanFormat !== 'png'" class="stu-slider-row">
                <span class="stu-slider-label">导出画质</span>
                <input
                  v-model.number="cleanQuality"
                  class="bbi-range stu-range"
                  type="range"
                  min="70"
                  max="100"
                  step="1"
                />
                <span class="stu-slider-val">{{ cleanQuality }}%</span>
              </div>

              <p class="stu-augment-cost-tip">
                单张保存与打包 ZIP 均按上方所选格式（{{ cleanFormat.toUpperCase() }}）导出；纯本地像素重绘，彻底剥离 PNG 文本块、Alpha 隐写与 EXIF / XMP 元数据，不上传网络、不消耗点数。
              </p>
            </div>
          </template>

          <!-- 非文生图模式的底图卡片 -->
          <div v-if="mode !== 'txt2img' && mode !== 'clean'" class="stu-card">
            <div class="stu-card-head">
              <span class="stu-sec-title">{{ mode === 'augment' ? '待处理原图' : '底图' }}</span>
              <div class="stu-head-ops">
                <button class="bbi-btn bbi-btn-sm stu-xs-btn" type="button" @click="baseFileInput?.click()">上传</button>
                <button
                  class="bbi-btn bbi-btn-sm stu-xs-btn"
                  type="button"
                  @click="baseGalleryPurpose = 'base'; galleryPickerOpen = true"
                >
                  图库
                </button>
                <button
                  v-if="savedImg2ImgAssets.length"
                  class="bbi-btn bbi-btn-sm stu-xs-btn"
                  type="button"
                  @click="baseLibPickerOpen = true"
                >
                  底图库
                </button>
                <input ref="baseFileInput" type="file" accept="image/*" hidden @change="onBaseFileChange" />
              </div>
            </div>

            <div v-if="baseImageSrc" class="stu-base-preview">
              <img :src="baseImageSrc" alt="底图" class="stu-base-thumb" @click="isMobile && (mobilePane = 'canvas')" />
              <div class="stu-base-meta">
                <div class="stu-base-dim-row">
                  <span>{{ baseImageWidth }}×{{ baseImageHeight }}</span>
                  <button
                    v-if="mode !== 'augment' && !isPureUpscaleMode && baseRatioMismatch"
                    type="button"
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    title="当前画幅与底图比例不同，生成时将自动等比居中裁切；点此一键对齐原图比例"
                    @click="alignSizeToBaseImage"
                  >
                    对齐原图比例
                  </button>
                </div>
                <button
                  v-if="mode === 'infill' && isMobile"
                  type="button"
                  class="bbi-btn bbi-btn-sm bbi-btn-primary"
                  @click="mobileInpaintOpen = true"
                >
                  <Icon name="brush" :size="12" />
                  {{ hasMaskStroke ? '编辑涂抹遮罩' : '全屏涂抹遮罩' }}
                </button>
                <div v-else-if="mode === 'infill'" class="stu-base-dim-row">
                  <span class="stu-muted">
                    {{ hasMaskStroke ? '已涂好重绘遮罩' : '请在右侧画布涂抹重绘区' }}
                  </span>
                  <button
                    v-if="!infillCanvasEditing"
                    type="button"
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    @click="infillCanvasEditing = true; compareMode = false"
                  >
                    <Icon name="brush" :size="11" /> 编辑遮罩
                  </button>
                </div>
              </div>
            </div>
            <p v-else class="stu-empty-hint">选择本地图片、图库图，或直接点楼层图的「绘台」图标导入。</p>

            <!-- 图生图滑块：官方放大（1.5× / 2× / Max ✨ 增强重绘 + 2×纯超分） + 变化强度 + 额外噪声 -->
            <template v-if="mode === 'img2img'">
              <div class="stu-enh-block">
                <div class="stu-enh-row">
                  <span class="stu-slider-label">放大模式</span>
                  <div class="bbi-segmented stu-enh-seg" role="tablist" aria-label="图生图放大模式">
                    <button
                      v-for="opt in enhanceScaleOptions"
                      :key="opt.value"
                      type="button"
                      role="tab"
                      class="bbi-seg stu-enh-seg-btn"
                      :class="{ 'is-on': enhanceScale === opt.value }"
                      :aria-selected="enhanceScale === opt.value"
                      :title="opt.title"
                      @click="pickEnhanceScale(opt.value)"
                    >
                      {{ opt.label }}
                    </button>
                  </div>
                  <span v-if="enhanceScale !== 'none'" class="stu-enh-dim-badge">
                    → {{ enhancePreviewDims.targetW }}×{{ enhancePreviewDims.targetH }}
                  </span>
                </div>
                <div v-if="enhanceScale !== 'none' && !isPureUpscaleMode" class="stu-enh-row">
                  <span class="stu-slider-label">增强幅度</span>
                  <div class="stu-mag-chips">
                    <button
                      v-for="m in NAI_ENHANCE_MAGNITUDES"
                      :key="m.level"
                      type="button"
                      class="bbi-btn bbi-btn-sm stu-mag-btn"
                      :class="{ 'bbi-btn-primary': activeEnhanceMagnitude === m.level }"
                      :title="`官方 Magnitude ${m.level}（强度 ${m.strength.toFixed(2)} / 噪声 ${m.noise.toFixed(2)}）`"
                      @click="pickEnhanceMagnitude(m.level)"
                    >
                      {{ m.level }}
                    </button>
                  </div>
                </div>
                <p v-if="isPureUpscaleMode" class="stu-empty-hint">
                  <template v-if="baseImageWidth > 0 && baseImageHeight > 0">
                    <template v-if="v5UpscalePrice !== null">
                      官方 V5 扩散超分：不改五官构图、无需提示词。
                    </template>
                    <template v-else>
                      当前底图（{{ baseImageWidth }}×{{ baseImageHeight }}）已超过官方 314 万像素超分上限，无需再做 2× 纯超分。
                    </template>
                  </template>
                  <template v-else>
                    官方 V5 扩散超分：保持原图五官与构图，纯清晰度无损放大 2 倍，无需填写提示词。
                  </template>
                </p>
              </div>
              <template v-if="!isPureUpscaleMode">
                <div class="stu-slider-row">
                  <span class="stu-slider-label">变化强度</span>
                  <input v-model.number="img2imgStrength" class="bbi-range stu-range" type="range" min="0.05" max="0.99" step="0.01" />
                  <span class="stu-slider-val">{{ img2imgStrength.toFixed(2) }}</span>
                </div>
                <div class="stu-slider-row">
                  <span class="stu-slider-label">额外噪声</span>
                  <input v-model.number="img2imgNoise" class="bbi-range stu-range" type="range" min="0" max="0.99" step="0.01" />
                  <span class="stu-slider-val">{{ img2imgNoise.toFixed(2) }}</span>
                </div>
              </template>
            </template>

            <!-- 局部重绘滑块（对齐官方 Web 与 Plana：独立重绘强度、框选聚焦免大图扣点、遮罩外羽化无损保留原图） -->
            <template v-else-if="mode === 'infill'">
              <div class="stu-enh-block">
                <div class="stu-enh-row">
                  <span class="stu-slider-label">重绘范围</span>
                  <div class="bbi-segmented stu-enh-seg" role="tablist" aria-label="重绘范围">
                    <button
                      type="button"
                      role="tab"
                      class="bbi-seg stu-enh-seg-btn"
                      :class="{ 'is-on': !inpaintCropBox }"
                      :aria-selected="!inpaintCropBox"
                      @click="inpaintCropBox = null"
                    >
                      整图
                    </button>
                    <button
                      type="button"
                      role="tab"
                      class="bbi-seg stu-enh-seg-btn"
                      :class="{ 'is-on': !!inpaintCropBox }"
                      :aria-selected="!!inpaintCropBox"
                      title="只裁切框选区域按 ≤104万像素送审，大图精修免扣点数并原分辨率无损贴回"
                      @click="enableFocusedInpaintBox"
                    >
                      框选省点
                    </button>
                  </div>
                  <span v-if="activeFocusedInpaintPlan" class="stu-enh-dim-badge">
                    送审 {{ activeFocusedInpaintPlan.sendW }}×{{ activeFocusedInpaintPlan.sendH }}
                  </span>
                </div>
              </div>
              <div class="stu-slider-row">
                <span class="stu-slider-label">重绘强度</span>
                <input
                  v-model.number="infillStrength"
                  class="bbi-range stu-range"
                  type="range"
                  min="0.05"
                  max="1"
                  step="0.01"
                  :disabled="!supportsInpaintStrength"
                  :title="!supportsInpaintStrength ? '当前 V5 Medium 模型官方固定满强度 (1.00) 重绘' : '控制遮罩区域重绘幅度（1.00 为完全重新绘制，调低则保留部分原结构）'"
                />
                <span class="stu-slider-val">
                  {{ (supportsInpaintStrength ? infillStrength : 1).toFixed(2) }}
                </span>
              </div>
              <label class="stu-check-row" title="开启后遮罩外部严格保持底图原像素，边缘柔和羽化无接缝">
                <span>遮罩外严格保持原图像素</span>
                <input v-model="infillAddOriginal" type="checkbox" class="bbi-checkbox" />
              </label>
            </template>

            <!-- Director Tools 修图工具选项 -->
            <template v-if="mode === 'augment'">
              <div class="stu-chip-grid">
                <button
                  v-for="tool in NAI_AUGMENT_TOOLS"
                  :key="tool.value"
                  type="button"
                  class="bbi-btn bbi-btn-sm stu-chip-btn"
                  :class="{ 'bbi-btn-primary': augmentType === tool.value }"
                  :title="tool.desc"
                  @click="augmentType = tool.value"
                >
                  {{ tool.label }}
                </button>
              </div>
              <p class="stu-empty-hint">{{ activeAugmentMeta.desc }}</p>

              <template v-if="activeAugmentMeta.isEmotion">
                <div class="stu-chip-grid stu-emo-grid">
                  <button
                    v-for="emo in NAI_EMOTION_PRESETS"
                    :key="emo.value"
                    type="button"
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    :class="{ 'bbi-btn-primary': augmentEmotion === emo.value }"
                    @click="augmentEmotion = emo.value"
                  >
                    {{ emo.label }}
                  </button>
                </div>
              </template>

              <input
                v-if="activeAugmentMeta.hasPrompt"
                v-model="augmentPrompt"
                class="bbi-input"
                :placeholder="activeAugmentMeta.isEmotion ? '附加表情细节（可选，英文）' : '上色引导词（如 silver hair, sunset）'"
              />
              <div v-if="activeAugmentMeta.hasDefry" class="stu-slider-row">
                <span class="stu-slider-label">变化幅度</span>
                <input v-model.number="augmentDefry" class="bbi-range stu-range" type="range" min="0" max="5" step="1" />
                <span class="stu-slider-val">{{ augmentDefry }}</span>
              </div>
              <p class="stu-augment-cost-tip">修图功能需消耗官方点数，非必要建议使用其他软件。</p>
            </template>
          </div>

          <!-- 非修图、非清除数据且非纯超分模式：正面提示词多分区 + 紧凑角色槽 + 精准参考 + 自由参数区 -->
          <template v-if="mode !== 'augment' && mode !== 'clean' && !isPureUpscaleMode">
            <!-- 1. 正面提示词（支持主体 + 多分区折叠编辑，所见即所得） -->
            <div class="stu-card">
              <div class="stu-card-head">
                <span class="stu-sec-title">
                  正面提示词
                  <span v-if="promptSections.length > 1" class="stu-count">{{ promptSections.length }}</span>
                </span>
                <div class="stu-head-ops">
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    type="button"
                    title="用副 API 把中文想法润色为 NAI 提示词"
                    @click="aiModalOpen = true"
                  >
                    AI 写词
                  </button>
                  <button
                    v-if="mode === 'txt2img'"
                    ref="importMenuBtnRef"
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    type="button"
                    title="从本地或图库导入原图（可按需勾选配方、转底图精修或加入精准参考）"
                    @click.stop="toggleImportMenu"
                  >
                    导入原图
                    <Icon name="chevron" :size="10" />
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn stu-add-sec-btn"
                    type="button"
                    title="新增一个正面提示词分区（前端方便分段编辑，生图时按顺序合并发送）"
                    aria-label="新增正面提示词分区"
                    @click="addPromptSection()"
                  >
                    +
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm stu-xs-btn"
                    :class="{ 'bbi-btn-primary': showAdvancedText }"
                    type="button"
                    @click="showAdvancedText = !showAdvancedText"
                  >
                    自然语言/负面
                  </button>
                  <input ref="recipeFileInput" type="file" accept="image/*" hidden @change="onRecipeFileChange" />
                </div>
              </div>

              <div class="stu-psec-list">
                <div
                  v-for="sec in promptSections"
                  :key="sec.uid"
                  :ref="el => setSectionPromptWrap(sec.uid, el)"
                  class="stu-psec"
                  :class="{ 'is-collapsed': sec.collapsed, 'is-main': sec.isMain }"
                >
                  <div class="stu-psec-head" @click="togglePromptSection(sec)">
                    <Icon
                      name="chevron"
                      :size="11"
                      class="stu-psec-caret"
                      :class="{ 'is-collapsed': sec.collapsed }"
                    />
                    <span class="stu-psec-title">{{ sec.label }}</span>
                    <span v-if="sec.isMain && sec.fromArtist && sec.text.trim()" class="stu-pos-badge">
                      画师串
                    </span>
                    <span v-if="sec.collapsed" class="stu-psec-preview">
                      {{ sec.text.trim() || '（空，点此展开）' }}
                    </span>
                    <span v-else class="stu-psec-spacer" />

                    <button
                      v-if="sec.isMain && sec.text.trim()"
                      type="button"
                      class="stu-psec-clear"
                      title="清空主体内容"
                      @click.stop="clearMainPromptSection"
                    >
                      清空
                    </button>
                    <button
                      v-else-if="!sec.isMain"
                      type="button"
                      class="bbi-icon-mini stu-del-btn"
                      title="移除此分区"
                      @click.stop="removePromptSection(sec.uid)"
                    >
                      <Icon name="close" :size="11" />
                    </button>
                  </div>

                  <div v-if="!sec.collapsed" class="stu-psec-body">
                    <BbiTextarea
                      v-model="sec.text"
                      :rows="sec.isMain && promptSections.length === 1 ? 3 : 2"
                      :max-rows="8"
                      mono
                      :placeholder="
                        sec.isMain && promptSections.length > 1
                          ? '主体提示词 / 画师串…'
                          : '1girl, snowy night, warm lantern light, cozy scarf...'
                      "
                    />
                    <NaiWeightBar
                      v-model="sec.text"
                      :target-el="sectionPromptWraps.get(sec.uid) ?? null"
                      :mini="promptSections.length > 1"
                    />
                  </div>
                </div>
              </div>

              <template v-if="showAdvancedText">
                <BbiTextarea
                  v-model="nlText"
                  :rows="1"
                  :max-rows="4"
                  placeholder="自然语言补充"
                />
                <BbiTextarea
                  v-model="negativeOverride"
                  :rows="1"
                  :max-rows="4"
                  mono
                  placeholder="负面提示词（留空沿用当前模型官方默认负面）"
                />
              </template>
            </div>

            <!-- 2. 紧凑角色槽（5×5 站位默认折叠） -->
            <div class="stu-card">
              <div class="stu-card-head">
                <span class="stu-sec-title">
                  角色 <span v-if="characters.length" class="stu-count">{{ characters.length }}</span>
                </span>
                <div class="stu-head-ops">
                  <button
                    class="bbi-btn bbi-btn-sm bbi-btn-primary stu-xs-btn"
                    type="button"
                    @click="charPickerCenter = null; charPickerPosOpen = false; charPickerAlsoRef = false; charPickerOpen = true"
                  >
                    <Icon name="characters" :size="11" /> 角色库
                  </button>
                  <button class="bbi-btn bbi-btn-sm stu-xs-btn" type="button" @click="addBlankChar">+ 空槽</button>
                </div>
              </div>

              <div v-if="characters.length" class="stu-char-list">
                <div v-for="ch in characters" :key="ch.uid" class="stu-char-item">
                  <div
                    class="stu-char-row"
                    @click="expandedCharUid = expandedCharUid === ch.uid ? null : ch.uid"
                  >
                    <Icon
                      name="chevron"
                      :size="12"
                      class="stu-caret"
                      :class="{ 'is-open': expandedCharUid === ch.uid }"
                    />
                    <span class="stu-char-name">{{ ch.name || '未命名' }}</span>
                    <span class="stu-pos-badge">{{ centerToGridLabel(ch.center) }}</span>
                    <span v-if="ch.uc.trim()" class="stu-uc-badge">UC</span>
                    <span class="stu-char-preview">{{ ch.tag || '点此填写外貌/动作' }}</span>
                    <button
                      type="button"
                      class="bbi-icon-mini stu-del-btn"
                      title="移除角色"
                      @click.stop="removeChar(ch.uid)"
                    >
                      <Icon name="close" :size="12" />
                    </button>
                  </div>

                  <div v-if="expandedCharUid === ch.uid" class="stu-char-detail">
                    <div :ref="el => setCharPromptWrap(ch.uid, el)" class="stu-char-inputs">
                      <input v-model="ch.name" class="bbi-input stu-sm-input" placeholder="角色名" />
                      <BbiTextarea
                        v-model="ch.tag"
                        :rows="2"
                        :max-rows="5"
                        mono
                        placeholder="girl, silver hair, smiling, holding lantern"
                      />
                      <NaiWeightBar
                        v-model="ch.tag"
                        :target-el="charPromptWraps.get(ch.uid) ?? null"
                        mini
                      />
                      <BbiTextarea
                        v-model="ch.uc"
                        :rows="1"
                        :max-rows="3"
                        mono
                        placeholder="角色负面词 UC（可选，如 glasses, hat）"
                      />
                    </div>

                    <!-- 站位默认折叠，点击展开 5×5 网格 -->
                    <div class="stu-pos-fold">
                      <button
                        type="button"
                        class="bbi-btn bbi-btn-sm stu-pos-toggle"
                        @click="ch.posOpen = !ch.posOpen"
                      >
                        <Icon name="chevron" :size="11" class="stu-caret" :class="{ 'is-open': ch.posOpen }" />
                        <span>角色站位：{{ centerToGridLabel(ch.center) }}</span>
                      </button>
                      <div v-if="ch.posOpen" class="stu-pos-body">
                        <StudioCharPosPicker
                          v-model="ch.center"
                          :peers="peerMarkers(ch.uid)"
                          compact
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <p v-else class="stu-empty-hint">可选：点「角色库」拉入外貌、UC 并可选站位。</p>
            </div>

            <!-- 3. 精准参考折叠条（强度 0 ~ 5，高对比度滑块轨道） -->
            <div v-if="supportsPrecise" class="stu-card">
              <div class="stu-fold-head" @click="refsOpen = !refsOpen">
                <Icon name="chevron" :size="12" class="stu-caret" :class="{ 'is-open': refsOpen }" />
                <span class="stu-sec-title">
                  精准参考 <span v-if="preciseRefs.length" class="stu-count">{{ preciseRefs.length }}</span>
                </span>
                <span class="stu-fold-sub">
                  {{ mode === 'infill' && isV5 ? 'V5 重绘暂不叠加' : '角色 · 画风 · 服装' }}
                </span>
                <div class="stu-head-ops" @click.stop>
                  <button class="bbi-btn bbi-btn-sm stu-xs-btn" type="button" @click="refPickerOpen = true">库 / 角色</button>
                  <button class="bbi-btn bbi-btn-sm stu-xs-btn" type="button" @click="refFileInput?.click()">上传</button>
                  <input ref="refFileInput" type="file" accept="image/*" multiple hidden @change="onRefUpload" />
                </div>
              </div>

              <div v-if="refsOpen" class="stu-ref-body">
                <p v-if="showMultiCharRefHint" class="stu-soft-tip">
                  提示：NAI 精准角色参考为全图注入，多人画面或同时挂多张角色图时特征可能互相融合，可按需调低强度或仅保留画风参考。
                </p>

                <div v-if="preciseRefs.length" class="stu-ref-list">
                  <div v-for="(item, idx) in preciseRefs" :key="item.uid" class="stu-ref-row">
                    <img :src="item.previewSrc" :alt="item.name" class="stu-ref-thumb" />
                    <div class="stu-ref-ctrl">
                      <div class="stu-ref-top">
                        <span class="stu-ref-name">{{ item.name }}</span>
                        <button
                          type="button"
                          class="bbi-icon-mini stu-del-btn"
                          title="移除参考图"
                          @click="preciseRefs.splice(idx, 1)"
                        >
                          <Icon name="close" :size="12" />
                        </button>
                      </div>
                      <div class="bbi-segmented stu-ref-seg">
                        <button
                          v-for="opt in refTypeOptions"
                          :key="opt.value"
                          type="button"
                          class="bbi-seg stu-ref-seg-btn"
                          :class="{ 'is-on': item.refType === opt.value }"
                          @click="item.refType = opt.value"
                        >
                          {{ opt.shortLabel }}
                        </button>
                      </div>
                      <div class="stu-slider-row">
                        <span class="stu-slider-label">强度</span>
                        <input
                          class="bbi-range stu-range"
                          type="range"
                          min="0"
                          :max="isV5 ? 5 : 1"
                          step="0.05"
                          :value="isV5 ? item.strength : Math.min(1, item.strength)"
                          @input="item.strength = Number(($event.target as HTMLInputElement).value)"
                        />
                        <span class="stu-slider-val">{{ (isV5 ? item.strength : Math.min(1, item.strength)).toFixed(2) }}</span>
                      </div>
                      <div v-if="!isV5" class="stu-slider-row">
                        <span class="stu-slider-label">忠实</span>
                        <input
                          v-model.number="item.fidelity"
                          class="bbi-range stu-range"
                          type="range"
                          min="0"
                          max="1"
                          step="0.05"
                        />
                        <span class="stu-slider-val">{{ item.fidelity.toFixed(2) }}</span>
                      </div>
                      <label
                        v-if="isV5 && (item.refType === 'character' || item.refType === 'character&style')"
                        class="stu-check-row is-compact"
                      >
                        <span>偏好同服装</span>
                        <input v-model="item.preferSameOutfit" type="checkbox" class="bbi-checkbox" />
                      </label>
                    </div>
                  </div>
                </div>
                <p v-else class="stu-empty-hint">未添加参考图。可从已存参考、角色公式照或本地上传添加。</p>
              </div>
            </div>

            <!-- 4. 参数折叠区（取消已有方案切换，纯自由参数 + 官方 5 类 × 3 形状尺寸 + 种子随机/锁定） -->
            <div class="stu-card">
              <div class="stu-fold-head" @click="paramsOpen = !paramsOpen">
                <Icon name="chevron" :size="12" class="stu-caret" :class="{ 'is-open': paramsOpen }" />
                <span class="stu-fold-summary">{{ paramsSummary }}</span>
              </div>

              <div v-if="paramsOpen" class="stu-params-body">
                <div class="stu-param-row">
                  <span class="stu-param-label">模型</span>
                  <BbiSelect
                    :model-value="customModel"
                    :options="modelOptions"
                    aria-label="出图模型"
                    @update:model-value="customModel = $event as NaiModel"
                  />
                </div>

                <!-- 官方 5 类型 × 3 形状画幅尺寸 -->
                <div class="stu-size-block">
                  <div class="bbi-segmented stu-size-tier-seg" role="tablist" aria-label="画幅档位">
                    <button
                      v-for="tier in OFFICIAL_SIZE_TIERS"
                      :key="tier.id"
                      type="button"
                      role="tab"
                      class="bbi-seg stu-size-tier-btn"
                      :class="{ 'is-on': activeSizeTier === tier.id }"
                      :aria-selected="activeSizeTier === tier.id"
                      @click="activeSizeTier = tier.id"
                    >
                      {{ tier.label }}
                    </button>
                  </div>
                  <div class="stu-size-shapes">
                    <button
                      v-for="opt in currentTierGroup.shapes"
                      :key="`${currentTierGroup.id}-${opt.shape}`"
                      type="button"
                      class="stu-shape-card"
                      :class="{ 'is-on': widthVal === opt.w && heightVal === opt.h }"
                      @click="widthVal = opt.w; heightVal = opt.h"
                    >
                      <span class="stu-shape-name">{{ opt.shapeLabel }}</span>
                      <span class="stu-shape-dim">{{ opt.w }}×{{ opt.h }}</span>
                    </button>
                  </div>
                </div>

                <div class="stu-param-grid">
                  <label class="stu-param-cell">
                    <span>步数</span>
                    <input
                      v-model.number="stepsVal"
                      class="bbi-input stu-sm-input"
                      type="number"
                      min="1"
                      max="50"
                      :disabled="!!fixedModelParams"
                    />
                  </label>
                  <label class="stu-param-cell">
                    <span>CFG</span>
                    <input v-model.number="scaleVal" class="bbi-input stu-sm-input" type="number" step="0.5" min="0" max="35" />
                  </label>
                  <label class="stu-param-cell">
                    <span>Rescale</span>
                    <input
                      v-model.number="cfgRescaleVal"
                      class="bbi-input stu-sm-input"
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      :disabled="!!fixedModelParams"
                    />
                  </label>
                </div>

                <!-- 缩短种子输入栏 + 右侧 随机 / 锁定 切换 -->
                <div class="stu-param-row">
                  <span class="stu-param-label">种子</span>
                  <div class="stu-seed-row">
                    <input
                      v-model.number="seedVal"
                      class="bbi-input stu-sm-input stu-seed-input"
                      type="number"
                      min="0"
                      placeholder="自动随机"
                      :disabled="!seedLocked"
                    />
                    <div class="bbi-segmented stu-seed-seg" role="tablist" aria-label="种子模式">
                      <button
                        type="button"
                        role="tab"
                        class="bbi-seg stu-seed-seg-btn"
                        :class="{ 'is-on': !seedLocked }"
                        @click="seedLocked = false"
                      >
                        随机
                      </button>
                      <button
                        type="button"
                        role="tab"
                        class="bbi-seg stu-seed-seg-btn"
                        :class="{ 'is-on': seedLocked }"
                        @click="seedLocked = true"
                      >
                        锁定
                      </button>
                    </div>
                  </div>
                </div>

                <div class="stu-param-row">
                  <span class="stu-param-label">采样器</span>
                  <BbiSelect
                    v-model="samplerVal"
                    :options="samplerOptions"
                    :disabled="!!fixedModelParams"
                    aria-label="采样器"
                  />
                </div>
                <div class="stu-param-row">
                  <span class="stu-param-label">噪声表</span>
                  <BbiSelect
                    v-model="noiseScheduleVal"
                    :options="NAI_NOISE_SCHEDULES"
                    :disabled="isV5"
                    aria-label="噪声表"
                  />
                </div>
              </div>
            </div>
          </template>
        </div>

        <!-- 桌面端左栏吸底生成条 -->
        <footer
          v-if="!isMobile"
          class="stu-foot"
          :class="{ 'stu-foot--clean-batch': mode === 'clean' && cleanQueue.length > 1 }"
        >
          <template v-if="mode === 'clean'">
            <template v-if="cleanQueue.length > 1">
              <button
                class="bbi-btn bbi-btn-sm stu-clean-batch-btn"
                type="button"
                :disabled="cleanExporting || cleanInspecting"
                :title="`按上方所选 ${cleanFormat.toUpperCase()} 格式逐张下载全部 ${cleanQueue.length} 张干净图片`"
                @click="runCleanBatchSingle"
              >
                <Icon name="download" :size="13" />
                {{ cleanBatchSingleLabel }}
              </button>
              <button
                class="bbi-btn bbi-btn-sm bbi-btn-primary stu-clean-batch-btn"
                type="button"
                :disabled="cleanExporting || cleanInspecting"
                :title="`按上方所选 ${cleanFormat.toUpperCase()} 格式转换全部 ${cleanQueue.length} 张并打包为一个 ZIP`"
                @click="runCleanAndDownload"
              >
                <Icon name="items" :size="13" />
                {{ cleanBatchZipLabel }}
              </button>
            </template>
            <template v-else>
              <span class="stu-cost-note">纯本地处理 · 0 点数消耗</span>
              <div class="stu-foot-right">
                <button
                  class="bbi-btn bbi-btn-sm bbi-btn-primary stu-gen-btn"
                  type="button"
                  :disabled="!cleanQueue.length || cleanExporting || cleanInspecting"
                  @click="runCleanAndDownload"
                >
                  <Icon name="download" :size="13" />
                  {{ cleanActionLabel }}
                </button>
              </div>
            </template>
          </template>
          <template v-else>
            <select
              v-model="studioEndpointId"
              class="bbi-input bbi-select stu-ep-sel"
              :title="studioEndpointId ? '绘台专属接入点（最高优先，已自动记忆）' : `跟随方案接入点：${planBoundEndpoint.name || '未命名'}`"
              aria-label="绘台专属接入点"
            >
              <option value="">跟随方案</option>
              <option v-for="ep in settings.nai.endpoints" :key="ep.id" :value="ep.id">
                {{ ep.name || '未命名接入点' }}
              </option>
            </select>

            <span
              class="stu-cost-note"
              title="实际消耗以 NovelAI 官方结算为准，请在顶部查看实时点数与 V5 余额"
            >
              点数消耗以官方为准
            </span>

            <div class="stu-foot-right">
              <select
                v-if="mode !== 'augment' && !isPureUpscaleMode"
                v-model.number="batchCount"
                class="bbi-input bbi-select stu-batch-sel"
                aria-label="连抽张数"
              >
                <option :value="1">1 张</option>
                <option :value="2">2 张</option>
                <option :value="3">3 张</option>
                <option :value="4">4 张</option>
              </select>

              <button
                v-if="generating"
                class="bbi-btn bbi-btn-sm stu-gen-btn"
                type="button"
                @click="cancelGenerate"
              >
                取消
              </button>
              <button
                v-else
                class="bbi-btn bbi-btn-sm bbi-btn-primary stu-gen-btn"
                type="button"
                @click="startGenerate"
              >
                <Icon name="bolt" :size="13" />
                {{ mode === 'augment' ? activeAugmentMeta.label : isPureUpscaleMode ? '2× 超分' : '生成' }}
              </button>
            </div>
          </template>
        </footer>
      </div>

      <!-- 右侧：画布预览 / 底图预览 / 对比滑杆 / 桌面端涂抹画布 + 底部胶片条 -->
      <div v-show="!isMobile || mobilePane === 'canvas'" class="stu-right">
        <div
          ref="previewStageRef"
          class="stu-stage"
          :class="{
            'is-zoomed': stageCanZoom && stageZoomScale > 1.02 && !stageShowingCompare,
            'is-panning': stagePanning,
            'is-space-pan': stageCanZoom && stageSpacePressed,
          }"
          @wheel="onPreviewStageWheel"
          @pointerdown="onPreviewStagePointerDown"
          @dblclick="onPreviewStageDblClick"
          @touchstart="onPreviewTouchStart"
          @touchmove="onPreviewTouchMove"
          @touchend="onPreviewTouchEnd"
          @touchcancel="onPreviewTouchEnd"
          @contextmenu="onPreviewStageContextMenu"
        >
          <template v-if="mode === 'clean'">
            <div v-if="cleanTarget?.imageSrc" class="stu-base-stage-wrap">
              <div
                class="stu-stage-zoom-content"
                :style="
                  stageZoomScale > 1.005
                    ? { transform: `translate3d(${stagePanX}px, ${stagePanY}px, 0) scale(${stageZoomScale})` }
                    : undefined
                "
              >
                <img :src="cleanTarget.imageSrc" alt="待清除元数据原图" class="stu-result-img" />
              </div>
              <div class="stu-base-stage-bar" @pointerdown.stop>
                <span class="stu-base-stage-tag">
                  <template v-if="cleanQueue.length > 1">第 {{ activeCleanIndex + 1 }}/{{ cleanQueue.length }} 张 · </template>
                  {{ cleanTarget.originalFormat }} · {{ cleanTarget.width }}×{{ cleanTarget.height }} · {{ formatByteSize(cleanTarget.originalBytes) }}
                </span>
              </div>
            </div>
            <div v-else class="stu-stage-empty">
              <Icon name="download" :size="30" class="stu-empty-icon" />
              <p>选择「当前 / 图库 / 本地」单张或多张图片后，即可纯本地彻底清除元数据并按所选格式导出。</p>
            </div>
          </template>

          <StudioInpaintCanvas
            v-else-if="mode === 'infill' && !isMobile && baseImageSrc && infillCanvasEditing"
            v-model:crop-box="inpaintCropBox"
            :image-src="baseImageSrc"
            :initial-mask-data-url="maskDataUrl"
            @update:mask="
              maskBase64 = $event.maskBase64;
              maskDataUrl = $event.maskDataUrl;
              hasMaskStroke = $event.hasStroke;
            "
          />

          <template v-else-if="activeResult && compareMode && activeResult.beforeSrc">
            <div
              class="stu-stage-zoom-content"
              :style="
                stageZoomScale > 1.005
                  ? { transform: `translate3d(${stagePanX}px, ${stagePanY}px, 0) scale(${stageZoomScale})` }
                  : undefined
              "
            >
              <StudioCompareSlider
                :before-src="activeResult.beforeSrc"
                :after-src="activeResult.url"
                :pan-active="stageSpacePressed || stagePinching"
              />
            </div>
          </template>

          <div
            v-else-if="activeResult && (mode === 'txt2img' || activeResult.mode === mode)"
            class="stu-stage-zoom-content"
            :style="
              stageZoomScale > 1.005
                ? { transform: `translate3d(${stagePanX}px, ${stagePanY}px, 0) scale(${stageZoomScale})` }
                : undefined
            "
          >
            <img :src="activeResult.url" alt="绘台成品" class="stu-result-img" />
          </div>

          <div v-else-if="mode !== 'txt2img' && baseImageSrc" class="stu-base-stage-wrap">
            <div
              class="stu-stage-zoom-content"
              :style="
                stageZoomScale > 1.005
                  ? { transform: `translate3d(${stagePanX}px, ${stagePanY}px, 0) scale(${stageZoomScale})` }
                  : undefined
              "
            >
              <img :src="baseImageSrc" alt="已导入底图" class="stu-result-img" />
            </div>
            <div class="stu-base-stage-bar" @pointerdown.stop>
              <span class="stu-base-stage-tag">当前底图 · {{ baseImageWidth }}×{{ baseImageHeight }}</span>
              <button
                v-if="mode === 'infill'"
                type="button"
                class="bbi-btn bbi-btn-sm bbi-btn-primary"
                @click="isMobile ? (mobileInpaintOpen = true) : (infillCanvasEditing = true)"
              >
                <Icon name="brush" :size="12" />
                {{ hasMaskStroke ? '编辑遮罩' : '涂抹遮罩' }}
              </button>
            </div>
          </div>

          <div
            v-else-if="activeResult"
            class="stu-stage-zoom-content"
            :style="
              stageZoomScale > 1.005
                ? { transform: `translate3d(${stagePanX}px, ${stagePanY}px, 0) scale(${stageZoomScale})` }
                : undefined
            "
          >
            <img :src="activeResult.url" alt="绘台成品" class="stu-result-img" />
          </div>

          <div v-else class="stu-stage-empty">
            <Icon name="studio" :size="32" class="stu-empty-icon" />
            <p v-if="generating">{{ genStatus || '正在绘制中…' }}</p>
            <p v-else>填写提示词或导入图片，点击「生成」即可在此预览与对比。</p>
          </div>

          <div
            v-if="stageCanZoom"
            class="stu-zoom-pill"
            title="手机：双指捏合缩放平移；电脑：鼠标滚轮缩放，放大后拖拽（对比模式下右键/中键/空格拖动）平移"
            @pointerdown.stop
          >
            <button type="button" class="stu-zoom-btn" title="缩小" @click="stepStageZoom(1 / 1.25)">
              <Icon name="minus" :size="11" />
            </button>
            <button
              type="button"
              class="stu-zoom-pct"
              :title="stageZoomScale > 1.02 ? '点击复位 100%' : '点击放大至 200%'"
              @click="toggleOrResetStageZoom"
            >
              {{ stageZoomPercent }}%
            </button>
            <button type="button" class="stu-zoom-btn" title="放大" @click="stepStageZoom(1.25)">
              <Icon name="plus" :size="11" />
            </button>
          </div>

          <div v-if="generating && (activeResult || baseImageSrc)" class="stu-busy-pill">
            {{ genStatus || '生成中…' }}
          </div>
        </div>

        <!-- 画布快捷动作条（支持重绘涂抹遮罩 / 看成品 / 对比原图三态自由切换） -->
        <div v-if="activeResult && mode !== 'clean'" class="stu-canvas-ops">
          <button
            v-if="mode === 'infill' && baseImageSrc"
            type="button"
            class="bbi-btn bbi-btn-sm stu-xs-btn"
            :class="{ 'bbi-btn-primary': !isMobile && infillCanvasEditing }"
            @click="
              if (isMobile) {
                mobileInpaintOpen = true;
              } else {
                infillCanvasEditing = !infillCanvasEditing;
                if (infillCanvasEditing) compareMode = false;
              }
            "
          >
            <Icon name="brush" :size="12" /> {{ !isMobile && infillCanvasEditing ? '看成品' : '涂抹遮罩' }}
          </button>
          <button
            v-if="activeResult.beforeSrc"
            type="button"
            class="bbi-btn bbi-btn-sm stu-xs-btn"
            :class="{ 'bbi-btn-primary': compareMode && (!infillCanvasEditing || isMobile || mode !== 'infill') }"
            @click="
              if (mode === 'infill' && !isMobile && infillCanvasEditing) {
                infillCanvasEditing = false;
                compareMode = true;
              } else {
                compareMode = !compareMode;
              }
            "
          >
            <Icon name="columns" :size="12" />
            {{ compareMode && (!infillCanvasEditing || isMobile || mode !== 'infill') ? '看成品' : '对比原图' }}
          </button>
          <button
            v-if="activeFloorAnchor"
            type="button"
            class="bbi-btn bbi-btn-sm bbi-btn-primary stu-xs-btn"
            @click="writeBackToFloor"
          >
            <Icon name="check" :size="12" /> 回填楼层
          </button>
          <button
            type="button"
            class="bbi-btn bbi-btn-sm stu-xs-btn"
            :class="{ 'bbi-btn-primary': !!activeResult.savedPath }"
            :disabled="!!activeResult.saving"
            :title="activeResult.savedPath ? `已自动存入图库「绘台 · ${activeResult.savedCategory || activeStudioCategoryLabel}」` : '手动存入绘台图库'"
            @click="saveActiveToGallery(false)"
          >
            <Icon :name="activeResult.savedPath ? 'check' : 'download'" :size="12" />
            {{ activeResult.saving ? '存库中…' : activeResult.savedPath ? '已存库' : '存图库' }}
          </button>
          <button type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="saveActiveToGallery(true)">
            <Icon :name="activeResult.favorited ? 'star-fill' : 'star'" :size="12" /> 收藏
          </button>
          <button
            type="button"
            class="bbi-btn bbi-btn-sm stu-xs-btn"
            :disabled="generating"
            title="官方 V5 扩散超分：保持五官构图不变，无损放大 2 倍清晰度"
            @click="quickUpscaleActiveResult"
          >
            2× 超分
          </button>
          <button type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="useResultAs('img2img')">图生图</button>
          <button type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="useResultAs('infill')">局部重绘</button>
          <button type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="useResultAs('augment')">修图</button>
          <button v-if="activeResult.seed" type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="lockResultSeed">
            <Icon name="lock" :size="11" /> 锁种
          </button>
          <button
            v-if="assignableChars.length"
            type="button"
            class="bbi-btn bbi-btn-sm stu-xs-btn"
            @click="coverAssignOpen = true"
          >
            <Icon name="characters" :size="12" /> 设封面
          </button>
        </div>

        <!-- 底部横向胶片条（清除数据批量队列 / 绘台成品共用） -->
        <div v-if="mode === 'clean' && cleanQueue.length > 1" class="stu-filmstrip">
          <div
            v-for="item in cleanQueue"
            :key="item.id"
            class="stu-film-item"
            :class="{ 'is-on': cleanTarget?.id === item.id }"
            :title="item.name"
            @click="selectCleanItem(item.id)"
          >
            <img :src="item.imageSrc" :alt="item.name" />
            <span v-if="item.hasMetadata" class="stu-clean-meta-dot" title="检测到生图元数据" />
            <button
              type="button"
              class="stu-film-del"
              title="从队列移除"
              :disabled="cleanExporting"
              @click.stop="removeCleanItem(item.id)"
            >
              ×
            </button>
          </div>
        </div>
        <div v-else-if="results.length && mode !== 'clean'" class="stu-filmstrip">
          <div
            v-for="item in results"
            :key="item.id"
            class="stu-film-item"
            :class="{ 'is-on': activeResult?.id === item.id }"
            @click="activeResultId = item.id; compareMode = false; infillCanvasEditing = false; resetStageZoom()"
          >
            <img :src="item.url" alt="成品缩略图" />
            <button
              type="button"
              class="stu-film-del"
              title="移除此张"
              @click.stop="deleteResult(item.id)"
            >
              ×
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 手机端全屏跟随底部生成条（创作区与画布区均常驻跟随，仅在创作区呼出软键盘时自动避让） -->
    <footer
      v-if="isMobile"
      v-show="!(mobilePane === 'edit' && keyboardOpen)"
      class="stu-foot stu-foot--mobile"
      :class="{ 'stu-foot--clean-batch': mode === 'clean' && cleanQueue.length > 1 }"
    >
      <template v-if="mode === 'clean'">
        <template v-if="cleanQueue.length > 1">
          <button
            class="bbi-btn bbi-btn-sm stu-clean-batch-btn"
            type="button"
            :disabled="cleanExporting || cleanInspecting"
            :title="`按上方所选 ${cleanFormat.toUpperCase()} 格式逐张下载全部 ${cleanQueue.length} 张干净图片`"
            @click="runCleanBatchSingle"
          >
            <Icon name="download" :size="13" />
            {{ cleanBatchSingleLabel }}
          </button>
          <button
            class="bbi-btn bbi-btn-sm bbi-btn-primary stu-clean-batch-btn"
            type="button"
            :disabled="cleanExporting || cleanInspecting"
            :title="`按上方所选 ${cleanFormat.toUpperCase()} 格式转换全部 ${cleanQueue.length} 张并打包为一个 ZIP`"
            @click="runCleanAndDownload"
          >
            <Icon name="items" :size="13" />
            {{ cleanBatchZipLabel }}
          </button>
        </template>
        <template v-else>
          <span class="stu-cost-note">纯本地处理 · 0 消耗</span>
          <div class="stu-foot-right">
            <button
              class="bbi-btn bbi-btn-sm bbi-btn-primary stu-gen-btn"
              type="button"
              :disabled="!cleanQueue.length || cleanExporting || cleanInspecting"
              @click="runCleanAndDownload"
            >
              <Icon name="download" :size="13" />
              {{ cleanActionLabel }}
            </button>
          </div>
        </template>
      </template>
      <template v-else>
        <select
          v-model="studioEndpointId"
          class="bbi-input bbi-select stu-ep-sel"
          :title="studioEndpointId ? '绘台专属接入点（最高优先，已自动记忆）' : `跟随方案接入点：${planBoundEndpoint.name || '未命名'}`"
          aria-label="绘台专属接入点"
        >
          <option value="">跟随方案</option>
          <option v-for="ep in settings.nai.endpoints" :key="ep.id" :value="ep.id">
            {{ ep.name || '未命名接入点' }}
          </option>
        </select>

        <NaiQuotaBadge
          v-if="effectiveQuotaSnap.info"
          :endpoint="effectiveEndpoint"
          compact
        />
        <span
          v-else
          class="stu-cost-note"
          title="实际消耗以 NovelAI 官方结算为准，请在顶部查看实时点数与 V5 余额"
        >
          消耗以官方为准
        </span>

        <div class="stu-foot-right">
          <select
            v-if="mode !== 'augment' && !isPureUpscaleMode"
            v-model.number="batchCount"
            class="bbi-input bbi-select stu-batch-sel"
            aria-label="连抽张数"
          >
            <option :value="1">1 张</option>
            <option :value="2">2 张</option>
            <option :value="3">3 张</option>
            <option :value="4">4 张</option>
          </select>

          <button
            v-if="generating"
            class="bbi-btn bbi-btn-sm stu-gen-btn"
            type="button"
            @click="cancelGenerate"
          >
            取消
          </button>
          <button
            v-else
            class="bbi-btn bbi-btn-sm bbi-btn-primary stu-gen-btn"
            type="button"
            @click="startGenerate"
          >
            <Icon name="bolt" :size="13" />
            {{ mode === 'augment' ? activeAugmentMeta.label : isPureUpscaleMode ? '2× 超分' : '生成' }}
          </button>
        </div>
      </template>
    </footer>

    <!-- 手机端全屏锁定涂抹画布 -->
    <StudioInpaintCanvas
      v-if="isMobile && baseImageSrc"
      v-model:crop-box="inpaintCropBox"
      :open="mobileInpaintOpen"
      :fullscreen="true"
      :image-src="baseImageSrc"
      :initial-mask-data-url="maskDataUrl"
      @update:mask="
        maskBase64 = $event.maskBase64;
        maskDataUrl = $event.maskDataUrl;
        hasMaskStroke = $event.hasStroke;
      "
      @close="mobileInpaintOpen = false"
    />

    <!-- 画师串挑选大窗（选定具体画师串后弹出导入项确认窗） -->
    <NaiArtistPicker
      v-model:open="artistPickerOpen"
      :pick-only="true"
      empty-label="不使用"
      :selected-artist-id="randomArtistMode ? RANDOM_NAI_ARTIST_ID : selectedArtistId"
      title="选择绘台画师串"
      @select="onArtistPickerSelect"
    />

    <!-- 画师串导入项确认弹窗（可选导入 正面 / 负面 / 绑定参数） -->
    <ModalMask :open="artistConfirmOpen && !!pendingArtistPreset" top-layer @close="artistConfirmOpen = false">
      <div
        v-if="pendingArtistPreset"
        class="bbi-modal stu-art-cfm-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导入画师串设置"
      >
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">导入画师串「{{ pendingArtistPreset.name }}」</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="artistConfirmOpen = false">
            <Icon name="close" :size="13" />
          </button>
        </div>

        <p v-if="pendingArtistCombinedPos" class="stu-art-cfm-preview">
          {{ pendingArtistCombinedPos }}
        </p>

        <div class="stu-art-cfm-list">
          <label
            class="stu-art-cfm-row"
            :class="{ 'is-on': artistImportPos, 'is-disabled': !pendingArtistCombinedPos }"
          >
            <input
              v-model="artistImportPos"
              type="checkbox"
              class="bbi-checkbox"
              :disabled="!pendingArtistCombinedPos"
            />
            <span class="stu-art-cfm-info">
              <span class="stu-art-cfm-name">画师串内容（正面）</span>
              <span class="stu-art-cfm-sub">
                {{
                  pendingArtistCombinedPos
                    ? pendingArtistPreset.quality.trim()
                      ? '含自带质量词 · 导入主体区并自动折叠'
                      : '导入主体区并自动折叠'
                    : '该画师串正面为空'
                }}
              </span>
            </span>
          </label>

          <label
            class="stu-art-cfm-row"
            :class="{ 'is-on': artistImportNeg, 'is-disabled': !pendingArtistHasNeg }"
          >
            <input
              v-model="artistImportNeg"
              type="checkbox"
              class="bbi-checkbox"
              :disabled="!pendingArtistHasNeg"
            />
            <span class="stu-art-cfm-info">
              <span class="stu-art-cfm-name">负面提示词</span>
              <span class="stu-art-cfm-sub">
                {{ pendingArtistHasNeg ? '导入并覆盖当前绘台负面词' : '未单独配置（沿用模型官方默认负面）' }}
              </span>
            </span>
          </label>

          <label
            class="stu-art-cfm-row"
            :class="{ 'is-on': artistImportParams, 'is-disabled': !pendingArtistHasParams }"
          >
            <input
              v-model="artistImportParams"
              type="checkbox"
              class="bbi-checkbox"
              :disabled="!pendingArtistHasParams"
            />
            <span class="stu-art-cfm-info">
              <span class="stu-art-cfm-name">绑定生成参数</span>
              <span class="stu-art-cfm-sub">{{ pendingArtistParamsHint }}</span>
            </span>
          </label>
        </div>

        <div class="bbi-modal-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="artistConfirmOpen = false">取消</button>
          <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="confirmArtistImport">
            确定导入
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 角色库弹层（支持 卡名→已建立角色，防压缩、站位默认折叠） -->
    <ModalMask :open="charPickerOpen" @close="charPickerOpen = false">
      <div class="bbi-modal stu-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">角色库 · 选择角色并可选站位</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="charPickerOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>

        <!-- 可折叠站位选择栏 + 公式照同步开关 -->
        <div class="stu-quick-pos-box">
          <div class="stu-quick-pos-head">
            <button
              type="button"
              class="bbi-btn bbi-btn-sm stu-xs-btn"
              @click="charPickerPosOpen = !charPickerPosOpen"
            >
              <Icon name="chevron" :size="11" class="stu-caret" :class="{ 'is-open': charPickerPosOpen }" />
              站位：{{ centerToGridLabel(charPickerCenter) }}
            </button>
            <label v-if="supportsPrecise" class="stu-check-row is-compact">
              <span>同时将公式照加入精准参考</span>
              <input v-model="charPickerAlsoRef" type="checkbox" class="bbi-checkbox" />
            </label>
          </div>
          <div v-if="charPickerPosOpen" class="stu-pos-body">
            <StudioCharPosPicker v-model="charPickerCenter" :peers="peerMarkers()" compact />
          </div>
        </div>

        <!-- 固定高度不压缩的分类切换条 -->
        <div class="bbi-segmented stu-char-tabs" role="tablist">
          <button type="button" class="bbi-seg stu-char-tab-btn" :class="{ 'is-on': charPickerTab === 'all' }" @click="charPickerTab = 'all'">全部</button>
          <button type="button" class="bbi-seg stu-char-tab-btn" :class="{ 'is-on': charPickerTab === 'studio' }" @click="charPickerTab = 'studio'">绘台库</button>
          <button type="button" class="bbi-seg stu-char-tab-btn" :class="{ 'is-on': charPickerTab === 'global' }" @click="charPickerTab = 'global'">全局</button>
          <button type="button" class="bbi-seg stu-char-tab-btn" :class="{ 'is-on': charPickerTab === 'chat' }" @click="charPickerTab = 'chat'">本聊天</button>
          <button type="button" class="bbi-seg stu-char-tab-btn" :class="{ 'is-on': charPickerTab === 'cards' }" @click="charPickerTab = 'cards'">角色卡</button>
        </div>

        <input
          v-model="charPickerSearch"
          class="bbi-input stu-modal-search"
          placeholder="搜索角色名、角色卡名或外貌…"
        />

        <!-- 「全部」与「角色卡」统一按分组/角色卡折叠呈现（与图库页一致，告别全量展开刷屏） -->
        <div v-if="charPickerTab === 'cards'" class="stu-picker-list">
          <template v-if="groupedCardChars.length">
            <section
              v-for="grp in groupedCardChars"
              :key="grp.key"
              class="stu-fold-group"
              :class="{ 'is-collapsed': !isCharGroupExpanded(grp.key) }"
            >
              <button
                type="button"
                class="stu-fold-group-head"
                :aria-expanded="isCharGroupExpanded(grp.key)"
                @click="toggleCharGroup(grp.key)"
              >
                <Icon
                  name="chevron"
                  :size="12"
                  class="stu-fold-group-caret"
                  :class="{ 'is-collapsed': !isCharGroupExpanded(grp.key) }"
                />
                <span class="stu-fold-group-title">{{ grp.cardName }}</span>
                <span class="stu-count">{{ grp.items.length }} 位</span>
              </button>
              <div v-if="isCharGroupExpanded(grp.key)" class="stu-fold-group-body">
                <button
                  v-for="item in grp.items"
                  :key="item.key"
                  type="button"
                  class="stu-picker-item"
                  @click="quickAddCharFromLib(item)"
                >
                  <img v-if="item.coverPath" :src="item.coverPath" :alt="item.name" class="stu-picker-avatar" />
                  <span v-else class="stu-picker-avatar is-empty"><Icon name="characters" :size="16" /></span>
                  <span class="stu-picker-info">
                    <span class="stu-picker-name">
                      {{ item.name }}
                      <span v-if="item.uc" class="stu-uc-badge">UC</span>
                    </span>
                    <span class="stu-picker-sub">{{ item.tag }}</span>
                  </span>
                </button>
              </div>
            </section>
          </template>
          <p v-else class="stu-empty-hint">
            还没有已建过角色档案的角色卡记录。打开过任意建有角色档案的聊天后，该角色卡和已建立角色会自动归档到这里，以后无需进入聊天也能直接调用。
          </p>
        </div>

        <div v-else-if="charPickerTab === 'all'" class="stu-picker-list">
          <template v-if="allGroupedChars.length">
            <section
              v-for="sec in allGroupedChars"
              :key="sec.key"
              class="stu-fold-group"
              :class="{ 'is-collapsed': !isCharGroupExpanded(sec.key) }"
            >
              <button
                type="button"
                class="stu-fold-group-head"
                :aria-expanded="isCharGroupExpanded(sec.key)"
                @click="toggleCharGroup(sec.key)"
              >
                <Icon
                  name="chevron"
                  :size="12"
                  class="stu-fold-group-caret"
                  :class="{ 'is-collapsed': !isCharGroupExpanded(sec.key) }"
                />
                <span class="stu-fold-group-title">{{ sec.title }}</span>
                <span class="stu-count">{{ sec.items.length }} 位</span>
              </button>
              <div v-if="isCharGroupExpanded(sec.key)" class="stu-fold-group-body">
                <button
                  v-for="item in sec.items"
                  :key="item.key"
                  type="button"
                  class="stu-picker-item"
                  @click="quickAddCharFromLib(item)"
                >
                  <img v-if="item.coverPath" :src="item.coverPath" :alt="item.name" class="stu-picker-avatar" />
                  <span v-else class="stu-picker-avatar is-empty"><Icon name="characters" :size="16" /></span>
                  <span class="stu-picker-info">
                    <span class="stu-picker-name">
                      {{ item.name }}
                      <span v-if="item.uc" class="stu-uc-badge">UC</span>
                    </span>
                    <span class="stu-picker-sub">{{ item.tag }}</span>
                  </span>
                </button>
              </div>
            </section>
          </template>
          <p v-else class="stu-empty-hint">当前分类下没有匹配角色，可在「角色管理 → 绘台角色库」添加。</p>
        </div>

        <div v-else-if="filteredCharCatalog.length" class="stu-picker-list">
          <button
            v-for="item in filteredCharCatalog"
            :key="item.key"
            type="button"
            class="stu-picker-item"
            @click="quickAddCharFromLib(item)"
          >
            <img v-if="item.coverPath" :src="item.coverPath" :alt="item.name" class="stu-picker-avatar" />
            <span v-else class="stu-picker-avatar is-empty"><Icon name="characters" :size="16" /></span>
            <span class="stu-picker-info">
              <span class="stu-picker-name">
                {{ item.name }}
                <span class="stu-pos-badge">{{ item.scopeLabel }}</span>
                <span v-if="item.uc" class="stu-uc-badge">UC</span>
              </span>
              <span class="stu-picker-sub">{{ item.tag }}</span>
            </span>
          </button>
        </div>
        <p v-else class="stu-empty-hint">当前分类下没有匹配角色，可在「角色管理 → 绘台角色库」添加。</p>
      </div>
    </ModalMask>

    <!-- 精准参考挑选弹层 -->
    <ModalMask :open="refPickerOpen" @close="refPickerOpen = false">
      <div class="bbi-modal stu-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">添加精准参考</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="refPickerOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>

        <div class="stu-head-ops">
          <button
            class="bbi-btn bbi-btn-sm"
            type="button"
            @click="refPickerOpen = false; baseGalleryPurpose = 'ref'; galleryPickerOpen = true"
          >
            <Icon name="gallery" :size="12" /> 从图库选
          </button>
          <button
            class="bbi-btn bbi-btn-sm"
            type="button"
            @click="refPickerOpen = false; refFileInput?.click()"
          >
            <Icon name="plus" :size="12" /> 本地上传
          </button>
        </div>

        <template v-if="savedPreciseAssets.length">
          <span class="stu-sec-title">已存精准参考</span>
          <div class="stu-picker-grid">
            <button
              v-for="asset in savedPreciseAssets"
              :key="asset.id"
              type="button"
              class="stu-grid-card"
              @click="addPreciseRefFromAsset(asset)"
            >
              <img v-if="asset.thumbnailPath" :src="asset.thumbnailPath" :alt="asset.name" />
              <span class="stu-grid-name">{{ asset.name }}</span>
            </button>
          </div>
        </template>

        <template v-if="realCoverChars.length">
          <span class="stu-sec-title">角色公式照封面</span>
          <div class="stu-picker-grid">
            <button
              v-for="ch in realCoverChars"
              :key="`cov:${ch.key}`"
              type="button"
              class="stu-grid-card"
              @click="appendPreciseRefFromSrc(ch.coverPath, `${ch.name} · 公式照`, 'character'); refPickerOpen = false"
            >
              <img :src="ch.coverPath" :alt="ch.name" />
              <span class="stu-grid-name">{{ ch.name }}</span>
            </button>
          </div>
        </template>
      </div>
    </ModalMask>

    <!-- 底图库挑选弹层 -->
    <ModalMask :open="baseLibPickerOpen" @close="baseLibPickerOpen = false">
      <div class="bbi-modal stu-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">选择已存底图</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="baseLibPickerOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <div class="stu-picker-grid">
          <button
            v-for="asset in savedImg2ImgAssets"
            :key="asset.id"
            type="button"
            class="stu-grid-card"
            @click="setBaseFromRefAsset(asset)"
          >
            <img v-if="asset.thumbnailPath" :src="asset.thumbnailPath" :alt="asset.name" />
            <span class="stu-grid-name">{{ asset.name }}</span>
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 设为角色公式照封面弹层 -->
    <ModalMask :open="coverAssignOpen" @close="coverAssignOpen = false">
      <div class="bbi-modal stu-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">设为哪位角色的公式照封面？</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="coverAssignOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <div class="stu-picker-list">
          <button
            v-for="ch in assignableChars"
            :key="`asg:${ch.key}`"
            type="button"
            class="stu-picker-item"
            @click="assignAsCharCover(ch.name, ch.scope)"
          >
            <span class="stu-picker-name">{{ ch.name }}</span>
            <span class="stu-pos-badge">{{ ch.scopeLabel }}</span>
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- AI 写词弹窗 -->
    <ModalMask :open="aiModalOpen" @close="aiModalOpen = false">
      <div class="bbi-modal stu-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">AI 写词润色</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="aiModalOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <BbiTextarea
          v-model="aiIdea"
          :rows="3"
          :max-rows="6"
          placeholder="用中文描述想要的画面，例如：圣诞雪夜温暖橱窗前，两人共撑一把伞微笑对视，电影感柔和逆光"
        />
        <div class="bbi-modal-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="aiModalOpen = false">取消</button>
          <button
            class="bbi-btn bbi-btn-sm bbi-btn-primary"
            type="button"
            :disabled="aiBusy"
            @click="runAiPolish"
          >
            {{ aiBusy ? '润色中…' : '填入提示词' }}
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 绘台图库分类下拉菜单（Teleport 到 modalHost，防遮挡） -->
    <Teleport :to="modalHost" :disabled="!modalHost">
      <div
        v-if="catMenuOpen"
        ref="catMenuRef"
        class="stu-cat-menu"
        role="menu"
        aria-label="绘台图库分类"
        :style="catMenuStyle"
        @click.stop
      >
        <button
          type="button"
          role="menuitemradio"
          class="stu-cat-item"
          :class="{ 'is-on': !activeStudioCategory }"
          :aria-checked="!activeStudioCategory"
          @click="pickStudioCategory('')"
        >
          <span class="stu-cat-item-label">{{ STUDIO_UNCLASSIFIED_LABEL }}</span>
          <Icon v-if="!activeStudioCategory" name="check" :size="13" class="stu-cat-check" />
        </button>
        <button
          v-for="cat in studioCategories"
          :key="cat"
          type="button"
          role="menuitemradio"
          class="stu-cat-item"
          :class="{ 'is-on': activeStudioCategory === cat }"
          :aria-checked="activeStudioCategory === cat"
          @click="pickStudioCategory(cat)"
        >
          <span class="stu-cat-item-label">{{ cat }}</span>
          <Icon v-if="activeStudioCategory === cat" name="check" :size="13" class="stu-cat-check" />
        </button>
        <div class="stu-cat-sep"></div>
        <button type="button" role="menuitem" class="stu-cat-item is-manage" @click="openCatManageModal">
          <Icon name="settings" :size="13" />
          <span class="stu-cat-item-label">管理分类…</span>
        </button>
      </div>
    </Teleport>

    <!-- 管理绘台图库分类弹窗 -->
    <ModalMask :open="catManageOpen" @close="catManageOpen = false">
      <div class="bbi-modal stu-modal stu-cat-modal">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">绘台图库分类管理</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="catManageOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>

        <div class="stu-cat-add-row">
          <input
            v-model="newCatDraft"
            class="bbi-input stu-sm-input stu-cat-add-input"
            placeholder="输入新分类名（如：圣诞壁纸 / 立绘）"
            maxlength="32"
            @keydown.enter.prevent="handleAddCategory"
          />
          <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="handleAddCategory">
            <Icon name="plus" :size="12" /> 添加
          </button>
        </div>

        <div class="stu-cat-manage-list">
          <div class="stu-cat-manage-row" :class="{ 'is-on': !activeStudioCategory }">
            <button
              type="button"
              class="stu-cat-manage-pick"
              @click="pickStudioCategory(''); catManageOpen = false"
            >
              <Icon name="tag" :size="13" />
              <span>{{ STUDIO_UNCLASSIFIED_LABEL }}</span>
              <span class="stu-pos-badge">默认</span>
            </button>
            <Icon v-if="!activeStudioCategory" name="check" :size="13" class="stu-cat-check" />
          </div>

          <div
            v-for="cat in studioCategories"
            :key="cat"
            class="stu-cat-manage-row"
            :class="{ 'is-on': activeStudioCategory === cat }"
          >
            <button
              type="button"
              class="stu-cat-manage-pick"
              @click="pickStudioCategory(cat); catManageOpen = false"
            >
              <Icon name="tag" :size="13" />
              <span>{{ cat }}</span>
            </button>
            <Icon v-if="activeStudioCategory === cat" name="check" :size="13" class="stu-cat-check" />
            <button
              type="button"
              class="bbi-icon-mini stu-del-btn"
              title="从分类列表移除"
              @click="handleRemoveCategory(cat)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>
        </div>

        <p class="stu-empty-hint">
          未选择分类时存图自动归入「未分类」；移除分类仅移出快捷列表，不会删除图库里已保存的图片。
        </p>
      </div>
    </ModalMask>

    <!-- 文生图「导入原图」极简二项下拉（本地图片 / 从图库选） -->
    <Teleport :to="modalHost" :disabled="!modalHost">
      <div
        v-if="importMenuOpen"
        ref="importMenuRef"
        class="stu-cat-menu"
        role="menu"
        aria-label="导入原图来源"
        :style="importMenuStyle"
        @click.stop
      >
        <button
          type="button"
          role="menuitem"
          class="stu-cat-item"
          @click="closeImportMenu(); recipeFileInput?.click()"
        >
          <Icon name="upload" :size="13" />
          <span class="stu-cat-item-label">本地图片</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="stu-cat-item"
          @click="closeImportMenu(); baseGalleryPurpose = 'recipe'; galleryPickerOpen = true"
        >
          <Icon name="gallery" :size="13" />
          <span class="stu-cat-item-label">从图库选</span>
        </button>
      </div>
    </Teleport>

    <!-- 全站统一「导入图片到绘台」用途小卡 -->
    <StudioImportModal
      v-model:open="importModalOpen"
      :inspection="pendingImport"
      :supports-precise="supportsPrecise"
      :supports-outfit="supportsOutfit"
      :has-existing-refs="preciseRefs.length > 0"
      @confirm="onImportModalConfirm"
    />

    <!-- 从图库挑选（含剧情 / 已收藏 / 绘台三标签；清除数据模式自动支持多选批量导入） -->
    <CharCoverGalleryPicker
      v-model:open="galleryPickerOpen"
      :multiple="baseGalleryPurpose === 'clean'"
      :title="
        baseGalleryPurpose === 'clean'
          ? '从图库选择待清除数据的图片（支持多选）'
          : baseGalleryPurpose === 'ref'
            ? '从图库选择精准参考'
            : baseGalleryPurpose === 'recipe'
              ? '从图库导入原图'
              : '从图库选择底图'
      "
      @select="onGalleryPicked"
      @select-multiple="loadCleanTargetsFromGallery"
    />
  </section>
</template>

<style scoped>
.stu-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bbi-bg);
  touch-action: manipulation;
}

.stu-topbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bbi-segmented.stu-mode-seg {
  padding: 3px;
  gap: 2px;
}

.bbi-seg.stu-mode-btn {
  padding: 4px 10px;
  font-size: 12px;
  justify-content: center;
  white-space: nowrap;
  touch-action: manipulation;
}

.stu-top-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.stu-cat-btn {
  max-width: 118px;
  padding: 4px 8px;
}

.stu-cat-btn.is-active {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.stu-cat-caret {
  flex: 0 0 auto;
  transition: transform 0.15s ease;
}

.stu-cat-caret.is-open {
  transform: rotate(180deg);
}

.stu-cat-menu {
  position: fixed;
  z-index: 10060;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 260px;
  overflow-y: auto;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  box-shadow: var(--bbi-shadow);
}

.stu-cat-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.stu-cat-item:hover {
  background: var(--bbi-surface-2);
}

.stu-cat-item.is-on {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  font-weight: 600;
}

.stu-cat-item.is-manage {
  color: var(--bbi-ink-soft);
}

.stu-cat-item-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-cat-check {
  flex: 0 0 auto;
  color: var(--bbi-accent);
}

.stu-cat-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--bbi-line);
}

.stu-cat-modal {
  width: min(400px, 92vw);
}

.stu-cat-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.stu-cat-add-input {
  flex: 1 1 auto;
  min-width: 0;
}

.stu-cat-manage-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 44dvh;
  overflow-y: auto;
}

.stu-cat-manage-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.stu-cat-manage-row.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.stu-cat-manage-pick {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.stu-artist-btn {
  max-width: 128px;
  padding: 4px 8px;
}

.stu-artist-btn.is-active {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}

.stu-lock-btn {
  padding: 4px 6px;
  min-width: 26px;
  justify-content: center;
  color: var(--bbi-ink-muted);
}

.stu-lock-btn.is-active {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.stu-enh-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.stu-enh-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 11.5px;
}

.stu-enh-seg {
  padding: 2px;
  gap: 2px;
  flex-wrap: wrap;
  max-width: 100%;
}

.stu-enh-seg-btn {
  padding: 3px 6.5px;
  font-size: 11px;
  white-space: nowrap;
}

.stu-enh-dim-badge {
  margin-left: auto;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--bbi-accent);
  font-weight: 600;
  white-space: nowrap;
}

.stu-mag-chips {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.stu-mag-btn {
  min-width: 24px;
  padding: 2px 7px;
  font-size: 11px;
  justify-content: center;
}

.stu-add-sec-btn {
  min-width: 24px;
  justify-content: center;
  font-weight: 700;
  padding: 3px 7px;
}

.stu-psec-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stu-psec {
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  overflow: hidden;
}

.stu-psec.is-main {
  border-color: var(--bbi-line-strong);
}

.stu-psec-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  cursor: pointer;
  user-select: none;
  min-height: 26px;
}

.stu-psec-head:hover {
  background: var(--bbi-surface);
}

.stu-psec-caret {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition: transform 0.15s ease;
}

.stu-psec-caret.is-collapsed {
  transform: rotate(-90deg);
}

.stu-psec-title {
  flex: 0 0 auto;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.stu-psec-preview {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  font-family: var(--bbi-font-mono);
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-psec-spacer {
  flex: 1 1 auto;
}

.stu-psec-clear {
  flex: 0 0 auto;
  border: 0;
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: var(--bbi-ink-muted);
  font-size: 10.5px;
  cursor: pointer;
}

.stu-psec-clear:hover {
  color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

.stu-psec-body {
  padding: 6px 7px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stu-art-cfm-modal {
  width: min(410px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.stu-art-cfm-preview {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  color: var(--bbi-ink-soft);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.stu-art-cfm-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stu-art-cfm-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  cursor: pointer;
  user-select: none;
}

.stu-art-cfm-row.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.stu-art-cfm-row.is-disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.stu-art-cfm-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stu-art-cfm-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.stu-art-cfm-sub {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  line-height: 1.3;
}

.stu-base-dim-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.stu-plan-attach-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  font-size: 11px;
  color: var(--bbi-ink-soft);
}

.stu-pill-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-mobile-switch {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.stu-msw-btn {
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 12.5px;
  padding: 7px 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  touch-action: manipulation;
}

.stu-msw-btn.is-on {
  color: var(--bbi-accent);
  border-bottom-color: var(--bbi-accent);
  font-weight: 600;
}

.stu-msw-badge {
  font-size: 10.5px;
  padding: 0 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.stu-main {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.stu-left {
  width: 44%;
  min-width: 320px;
  max-width: 470px;
  border-right: 1px solid var(--bbi-line);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.stu-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stu-right {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bbi-surface-2);
}

.stu-anchor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 11.5px;
}

.stu-link-btn {
  border: 0;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  font-size: 11.5px;
  cursor: pointer;
}

.stu-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
}

.stu-card-head,
.stu-fold-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.stu-fold-head {
  cursor: pointer;
  user-select: none;
}

.stu-sec-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.stu-count {
  font-size: 10.5px;
  padding: 0 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
}

.stu-fold-sub,
.stu-fold-summary {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-head-ops {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.stu-xs-btn {
  padding: 3px 8px;
  font-size: 11px;
  line-height: 1.4;
}

.stu-chip-btn {
  padding: 4px 10px;
  font-size: 11.5px;
}

.stu-raw-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  cursor: pointer;
}

.stu-caret {
  transition: transform 0.15s ease;
  color: var(--bbi-ink-muted);
  flex: 0 0 auto;
}

.stu-caret.is-open {
  transform: rotate(180deg);
}

.stu-sub-seg {
  padding: 3px;
  align-self: flex-start;
}

.stu-sub-seg-btn {
  padding: 4px 12px;
  font-size: 12px;
}

.stu-char-tabs {
  flex: 0 0 auto;
  width: 100%;
  padding: 3px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 2px;
}

.stu-char-tab-btn {
  padding: 5px 4px;
  font-size: 11.5px;
  justify-content: center;
  white-space: nowrap;
}

.stu-char-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stu-char-item {
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  overflow: hidden;
}

.stu-char-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  cursor: pointer;
}

.stu-char-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
  white-space: nowrap;
}

.stu-pos-badge,
.stu-uc-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-soft);
  white-space: nowrap;
}

.stu-uc-badge {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}

.stu-char-preview {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-char-detail {
  padding: 7px 8px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.stu-char-inputs {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stu-pos-fold {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.stu-pos-toggle {
  padding: 3px 9px;
  font-size: 11.5px;
}

.stu-pos-body {
  padding: 6px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.stu-sm-input {
  font-size: 12px;
  padding: 5px 8px;
}

.stu-del-btn {
  width: 24px;
  height: 24px;
}

.stu-base-preview {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stu-base-thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--bbi-line);
  cursor: pointer;
}

.stu-base-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
}

.stu-muted,
.stu-empty-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  line-height: 1.5;
}

.stu-augment-cost-tip {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  line-height: 1.45;
}

.stu-soft-tip {
  margin: 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11px;
  line-height: 1.45;
}

.stu-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.stu-slider-label {
  width: 48px;
  color: var(--bbi-ink-soft);
  flex: 0 0 auto;
}

.stu-range {
  margin: 0;
  background: var(--bbi-line-strong);
}

.stu-slider-val {
  width: 36px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--bbi-ink-soft);
}

.stu-check-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
  cursor: pointer;
}

.stu-check-row.is-compact {
  font-size: 11.5px;
}

.stu-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.stu-emo-grid {
  max-height: 108px;
  overflow-y: auto;
}

.stu-ref-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
}

.stu-ref-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stu-ref-row {
  display: flex;
  gap: 8px;
  padding: 7px;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
}

.stu-ref-thumb {
  width: 48px;
  height: 48px;
  object-fit: cover;
  border-radius: 5px;
  flex: 0 0 auto;
}

.stu-ref-ctrl {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stu-ref-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.stu-ref-name {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-ref-seg {
  padding: 2px;
  gap: 2px;
  align-self: flex-start;
  flex-wrap: wrap;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
}

.stu-ref-seg-btn {
  padding: 3px 8px;
  font-size: 11px;
}

.stu-params-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 4px;
}

.stu-size-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stu-size-tier-seg {
  width: 100%;
  padding: 3px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 2px;
}

.stu-size-tier-btn {
  padding: 4px 2px;
  font-size: 11.5px;
  justify-content: center;
  white-space: nowrap;
}

.stu-size-shapes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.stu-shape-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 6px 4px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  touch-action: manipulation;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}

.stu-shape-card:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.stu-shape-card.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
}

.stu-shape-name {
  font-size: 11.5px;
  font-weight: 600;
}

.stu-shape-dim {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

.stu-param-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.stu-param-label {
  width: 46px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
  flex: 0 0 auto;
}

.stu-param-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.stu-param-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.stu-seed-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.stu-seed-input {
  width: 118px;
  flex: 0 1 118px;
  min-width: 82px;
}

.stu-seed-seg {
  padding: 2px;
  gap: 2px;
  flex: 0 0 auto;
}

.stu-seed-seg-btn {
  padding: 4px 10px;
  font-size: 11.5px;
}

.stu-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.stu-ep-sel {
  height: 30px;
  width: auto;
  max-width: 118px;
  padding: 0 24px 0 8px;
  font-size: 12px;
}

.stu-cost-note {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.stu-foot-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}

.stu-batch-sel {
  height: 30px;
  width: auto;
  padding: 0 22px 0 7px;
  font-size: 12px;
}

.stu-gen-btn {
  min-width: 74px;
  justify-content: center;
}

.stu-foot--clean-batch {
  gap: 8px;
}

.stu-clean-batch-btn {
  flex: 1 1 0;
  min-width: 0;
  justify-content: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stu-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 10px;
}

.stu-base-stage-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.stu-base-stage-bar {
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.78);
  color: #fff;
  font-size: 11.5px;
  white-space: nowrap;
}

.stu-base-stage-tag {
  font-variant-numeric: tabular-nums;
}

.stu-stage.is-zoomed,
.stu-stage.is-space-pan {
  cursor: grab;
  user-select: none;
}

.stu-stage.is-panning {
  cursor: grabbing;
  user-select: none;
}

.stu-stage-zoom-content {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  transform-origin: center center;
  will-change: transform;
}

.stu-result-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.12);
  touch-action: auto;
}

.stu-zoom-pill {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.74);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #fff;
  backdrop-filter: blur(4px);
}

.stu-zoom-btn {
  width: 24px;
  height: 22px;
  border: 0;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.stu-zoom-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}

.stu-zoom-pct {
  border: 0;
  padding: 0 5px;
  height: 22px;
  min-width: 40px;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.stu-zoom-pct:hover {
  background: rgba(255, 255, 255, 0.16);
}

.stu-stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  max-width: 280px;
  color: var(--bbi-ink-muted);
  font-size: 12.5px;
}

.stu-empty-icon {
  opacity: 0.45;
}

.stu-busy-pill {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 12px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(20, 22, 28, 0.78);
  color: #fff;
  font-size: 11.5px;
}

.stu-canvas-ops {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 7px 10px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.stu-filmstrip {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
  padding: 6px 10px;
  overflow-x: auto;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.stu-film-item {
  position: relative;
  width: 50px;
  height: 50px;
  border-radius: 6px;
  overflow: hidden;
  border: 2px solid transparent;
  flex: 0 0 auto;
  cursor: pointer;
}

.stu-film-item.is-on {
  border-color: var(--bbi-accent);
}

.stu-film-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.stu-film-del {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  padding: 0;
}

.stu-modal {
  width: min(460px, 92vw);
  max-height: 82dvh;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.stu-quick-pos-box {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}

.stu-quick-pos-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.stu-modal-search {
  flex: 0 0 auto;
}

.stu-picker-list {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}

.stu-fold-group {
  flex: 0 0 auto;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  overflow: hidden;
}

.stu-fold-group-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}

.stu-fold-group-head:hover {
  background: var(--bbi-surface-2);
}

.stu-fold-group-caret {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}

.stu-fold-group-caret.is-collapsed {
  transform: rotate(-90deg);
}

.stu-fold-group-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-fold-group-body {
  padding: 6px;
  border-top: 1px solid var(--bbi-line);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stu-picker-item {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  cursor: pointer;
  text-align: left;
  touch-action: manipulation;
}

.stu-picker-item:hover {
  border-color: var(--bbi-accent);
}

.stu-picker-avatar {
  width: 34px;
  height: 34px;
  border-radius: 6px;
  object-fit: cover;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
}

.stu-picker-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stu-picker-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.stu-picker-sub {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stu-picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  gap: 7px;
  max-height: 28vh;
  overflow-y: auto;
}

.stu-grid-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--bbi-line);
  border-radius: 6px;
  background: var(--bbi-surface-2);
  cursor: pointer;
}

.stu-grid-card:hover {
  border-color: var(--bbi-accent);
}

.stu-grid-card img {
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  border-radius: 4px;
}

.stu-grid-name {
  font-size: 11px;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 「清除数据」独立模式样式（支持单图与批量队列自适应） */
.stu-clean-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.stu-clean-quick-row {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  margin-top: -2px;
}
.stu-clean-batch-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stu-clean-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
}
.stu-clean-batch-summary {
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stu-clean-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 2px 1px 4px;
}
.stu-clean-thumb-item {
  position: relative;
  width: 48px;
  height: 48px;
  border-radius: 6px;
  overflow: hidden;
  border: 2px solid var(--bbi-line);
  background: var(--bbi-surface-2);
  flex: 0 0 auto;
  cursor: pointer;
}
.stu-clean-thumb-item.is-on {
  border-color: var(--bbi-accent);
}
.stu-clean-thumb-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.stu-clean-meta-dot {
  position: absolute;
  left: 3px;
  bottom: 3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
  border: 1px solid #fff;
  pointer-events: none;
}
.stu-clean-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.stu-clean-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stu-clean-status {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 7px;
  font-size: 11.5px;
  line-height: 1.48;
  background: color-mix(in srgb, #10b981 10%, var(--bbi-surface-2));
  border: 1px solid color-mix(in srgb, #10b981 30%, var(--bbi-line));
  color: var(--bbi-ink);
  word-break: break-word;
}
.stu-clean-status.is-found {
  background: color-mix(in srgb, #f59e0b 12%, var(--bbi-surface-2));
  border-color: color-mix(in srgb, #f59e0b 38%, var(--bbi-line));
}
.bbi-segmented.stu-clean-fmt-seg {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 3px;
  gap: 3px;
}
.bbi-seg.stu-clean-fmt-btn {
  padding: 6px 6px;
  font-size: 12px;
  justify-content: center;
  text-align: center;
  white-space: nowrap;
}

@media (max-width: 780px) {
  .stu-topbar {
    padding: 6px 8px;
    flex-wrap: wrap;
    row-gap: 6px;
    column-gap: 6px;
  }
  .stu-top-right {
    flex-wrap: nowrap;
    flex: 0 1 auto;
    margin-left: auto;
    gap: 4px;
    justify-content: flex-end;
    min-width: 0;
  }
  .bbi-segmented.stu-mode-seg {
    flex: 1 1 auto;
    max-width: 100%;
    padding: 2px;
    gap: 1px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .bbi-segmented.stu-mode-seg::-webkit-scrollbar {
    display: none;
  }
  .bbi-seg.stu-mode-btn {
    padding: 4px 5px;
    font-size: 11px;
    flex: 1 0 auto;
    justify-content: center;
    text-align: center;
  }
  .stu-cat-btn {
    max-width: 72px;
    padding: 4px 5px;
    font-size: 11px;
    gap: 2px;
  }
  .stu-artist-btn {
    max-width: 72px;
    padding: 4px 6px;
    font-size: 11px;
  }
  .stu-lock-btn {
    padding: 4px 5px;
    min-width: 24px;
  }
  .stu-left {
    width: 100%;
    min-width: 0;
    max-width: none;
    border-right: 0;
  }
  .stu-ep-sel {
    max-width: 96px;
  }
}
</style>
