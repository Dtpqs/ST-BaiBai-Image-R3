<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { listDirectorModeOptions } from '@/autoTag/directorModes';
import {
  normalizePropCard,
  PROP_CARD_EDGES,
  PROP_CARD_LAYOUTS,
  PROP_CARD_MATERIALS,
  PROP_CARD_MOUNTS,
  PROP_CARD_SKINS,
  PROP_CARD_STAMP_STYLES,
  PROP_CARD_TONES,
  PROP_EDGE_LABELS,
  PROP_LAYOUT_LABELS,
  PROP_MATERIAL_LABELS,
  PROP_MOUNT_CAPABLE_SKINS,
  PROP_MOUNT_LABELS,
  PROP_SKIN_LABELS,
  PROP_STAMP_LABELS,
  PROP_TONE_LABELS,
  propCardSummaryTitle,
  propSkinEra,
  type PropCardEdge,
  type PropCardLayout,
  type PropCardMaterial,
  type PropCardMeta,
  type PropCardMount,
  type PropCardSkin,
  type PropCardStampStyle,
  type PropCardTone,
} from '@/autoTag/immersiveDirector';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import {
  NAI_NOISE_SCHEDULES,
  NAI_SAMPLERS,
  naiSamplers,
  naiSupportsCharacterPrompts,
} from '@/backends/nai';
import {
  cloneNaiPlan,
  listAllNaiArtists,
  normalizeCharTagForPrompt,
  resolvePlanForGeneration,
  resolveTemporaryNaiPlan,
} from '@/backends/naiOverride';
import type { Orientation } from '@/backends/size';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import NaiWeightBar from '@/components/NaiWeightBar.vue';
import NaiArtistPicker from '@/pages/backend/panels/NaiArtistPicker.vue';
import { artistPreviewSrc } from '@/pages/backend/panels/artistPreview';
import {
  activeNaiPlan,
  activeOrientationLock,
  ensureDirectorPresets,
  isRandomNaiArtistId,
  naiArtistFor,
  settings,
  type NaiPlan,
} from '@/state/settings';
import {
  buildEntryTag,
  charTagBaseNames,
  charTagLib,
  type CharTagEntry,
} from '@/state/charTags';
import { globalCharTagLib } from '@/state/globalCharTags';
import { containsTagMarkup, type ImageTagContent } from '@/st/imageTagRegex';
import { modalHost } from '@/state/ui';

interface EditableCharacter extends ImageCharacterPrompt {
  uid: number;
}

export interface PromptEditorApplyOptions {
  lockSeed?: boolean;
  naiPlanOverride?: NaiPlan;
  directorModeOverride?: string;
}

const props = defineProps<{
  content: ImageTagContent;
  /** AI 重写返回的新草稿（仅回填输入框，未保存落盘；seq 递增触发回填）。 */
  rewrittenDraft?: { seq: number; content: ImageTagContent } | null;
  /** 开窗时若存在后台暂存的 AI 重写草稿，恢复其对应的临时导演模式 ID。 */
  initialDirectorModeId?: string;
  /** 是否为重新打开弹窗后自动恢复的后台暂存草稿。 */
  restoredDraft?: boolean;
  historyCount: number;
  configured: boolean;
  blockedReason?: string;
  currentSeed?: number | null;
  busy?: boolean;
  rewriting?: boolean;
  rewritten?: boolean;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (e: 'apply', value: ImageTagContent, regenerate: boolean, applyOpts?: PromptEditorApplyOptions): void;
  /** 请求 AI 重写这一张的提示词草稿(携带用户修改要求、临时导演模式与当前实时草稿)。 */
  (e: 'rewrite', instruction: string, directorModeId?: string, currentDraft?: ImageTagContent): void;
  (e: 'cancel-rewrite'): void;
  (e: 'discard-draft'): void;
  (e: 'dirty', value: boolean): void;
  (e: 'close'): void;
}>();

let charUidSeq = 1;
function toEditableCharacters(list: readonly ImageCharacterPrompt[]): EditableCharacter[] {
  return list.map(character => ({
    uid: charUidSeq++,
    name: character.name,
    tag: character.tag,
    nl: character.nl,
    uc: character.uc ?? '',
  }));
}

const mainTagWrap = ref<HTMLElement | null>(null);
const charTagWraps = new Map<number, HTMLElement>();
function setCharTagWrap(uid: number, el: unknown) {
  if (el instanceof HTMLElement) charTagWraps.set(uid, el);
  else charTagWraps.delete(uid);
}

const isBonusSlot = computed(() => Boolean(props.content.bonus));
const isPropSlot = computed(() => Boolean(props.content.prop));
const isSpecialModeLockedSlot = computed(() => isBonusSlot.value || isPropSlot.value);

const rewriteInstruction = ref('');
/** 本次 AI 重写临时切换的导演模式 ID；空串 = 跟随当前全局模式。盲盒与道具卡禁用导演模式切换。 */
const rewriteDirectorModeId = ref(props.content.bonus || props.content.prop ? '' : (props.initialDirectorModeId ?? ''));

/** 本次「应用并重新生成」临时挑选的画师串 ID；空串 = 跟随当前方案画师串。 */
const tempArtistId = ref('');
const artistPickerOpen = ref(false);
/** 本次出图参数微调抽屉（展开后可临时微调 steps / scale / cfgRescale / sampler，绝不动全局方案）。 */
const tempParamsOpen = ref(false);
const tempParamsDirty = ref(false);
const tempSteps = ref(activeNaiPlan().steps);
const tempScale = ref(activeNaiPlan().scale);
const tempCfgRescale = ref(activeNaiPlan().cfgRescale);
const tempSampler = ref(activeNaiPlan().sampler);
const tempNoiseSchedule = ref(activeNaiPlan().noiseSchedule);

const lockSeed = ref(false);
const hasCurrentSeed = computed(
  () => typeof props.currentSeed === 'number' && Number.isFinite(props.currentSeed) && props.currentSeed >= 0,
);

const isNaiBackend = computed(() => settings.defaultBackend === 'nai');
const supportsDirectorModes = computed(
  () => isNaiBackend.value && naiSupportsCharacterPrompts(activeNaiPlan().model),
);
const directorModeOptions = computed(() =>
  supportsDirectorModes.value && !isSpecialModeLockedSlot.value
    ? listDirectorModeOptions(ensureDirectorPresets())
    : [],
);
const activeDirectorModeLabel = computed(() => {
  const activeId = ensureDirectorPresets().activeModeId;
  return directorModeOptions.value.find(opt => opt.id === activeId)?.label ?? '默认模式';
});

const directorSelectOptions = computed(() => {
  const activeId = ensureDirectorPresets().activeModeId;
  return [
    { value: '', label: `模式：${activeDirectorModeLabel.value}` },
    ...directorModeOptions.value
      .filter(opt => opt.id !== activeId)
      .map(opt => ({
        value: opt.id,
        label: `临时：${opt.label}`,
      })),
  ];
});

const currentPlanArtist = computed(() => (isNaiBackend.value ? naiArtistFor(activeNaiPlan()) : null));
const currentPlanIsRandom = computed(
  () => isNaiBackend.value && isRandomNaiArtistId(activeNaiPlan().artistId),
);
const tempArtistIsRandom = computed(() => isRandomNaiArtistId(tempArtistId.value));
const displayArtistIsRandom = computed(
  () => tempArtistIsRandom.value || (!tempArtistId.value && currentPlanIsRandom.value),
);

const selectedTempArtist = computed(() => {
  if (!tempArtistId.value || tempArtistIsRandom.value) return null;
  return listAllNaiArtists().find(a => a.preset.id === tempArtistId.value)?.preset ?? null;
});

const tempArtistPreview = computed(() => {
  if (displayArtistIsRandom.value) return '';
  const preset = selectedTempArtist.value ?? currentPlanArtist.value;
  return preset ? artistPreviewSrc(preset) : '';
});

const tempArtistLabel = computed(() => {
  if (tempArtistIsRandom.value) return '随机画师串';
  if (selectedTempArtist.value) return selectedTempArtist.value.name || selectedTempArtist.value.id;
  if (currentPlanIsRandom.value) return '当前 · 随机画师串';
  if (currentPlanArtist.value) return `当前 · ${currentPlanArtist.value.name || currentPlanArtist.value.id}`;
  return '当前方案（无画师串）';
});

const samplerOptions = computed(() => {
  const basePlan =
    tempArtistId.value && !tempArtistIsRandom.value
      ? (resolveTemporaryNaiPlan(`artist:${tempArtistId.value}`).plan ?? activeNaiPlan())
      : activeNaiPlan();
  const list = naiSamplers(basePlan.model) ?? NAI_SAMPLERS;
  return list.map(s => ({ value: s.value, label: s.label }));
});

const noiseScheduleOptions = NAI_NOISE_SCHEDULES;

function syncTempParamsFromPlan(plan: NaiPlan): void {
  tempSteps.value = plan.steps;
  tempScale.value = plan.scale;
  tempCfgRescale.value = plan.cfgRescale;
  tempSampler.value = plan.sampler;
  tempNoiseSchedule.value = plan.noiseSchedule;
  tempParamsDirty.value = false;
}

function onPickTempArtist(artistId: string): void {
  tempArtistId.value = artistId;
  if (!artistId || isRandomNaiArtistId(artistId)) {
    syncTempParamsFromPlan(activeNaiPlan());
    return;
  }
  const resolved = resolveTemporaryNaiPlan(`artist:${artistId}`).plan ?? activeNaiPlan();
  syncTempParamsFromPlan(resolved);
}

function resetTempArtist(): void {
  tempArtistId.value = '';
  syncTempParamsFromPlan(activeNaiPlan());
}

function buildEffectiveNaiPlanOverride(): NaiPlan | undefined {
  if (!isNaiBackend.value) return undefined;
  if (!tempArtistId.value && !tempParamsDirty.value) return undefined;
  const base = tempArtistId.value
    ? (resolveTemporaryNaiPlan(`artist:${tempArtistId.value}`).plan ?? cloneNaiPlan(activeNaiPlan()))
    : cloneNaiPlan(resolvePlanForGeneration(activeNaiPlan()));
  if (tempParamsDirty.value) {
    base.steps = Math.max(1, Math.min(50, Math.round(Number(tempSteps.value) || base.steps)));
    base.scale = Math.max(0, Math.min(20, Number(tempScale.value) || base.scale));
    base.cfgRescale = Math.max(0, Math.min(1, Number(tempCfgRescale.value) || 0));
    base.sampler = tempSampler.value || base.sampler;
    base.noiseSchedule = tempNoiseSchedule.value || base.noiseSchedule;
  }
  return base;
}

const open = ref(false);

const initialDraftSource = props.rewrittenDraft?.content ?? props.content;
const tag = ref(initialDraftSource.tag);
const nl = ref(initialDraftSource.nl);
const negative = ref(initialDraftSource.negative);
const size = ref<Orientation>(initialDraftSource.size);
const characters = ref<EditableCharacter[]>(toEditableCharacters(initialDraftSource.characters));

/* —— 实体媒介卡编辑态（仅非盲盒图；修改卡面不触发原图重绘） —— */
interface EditablePropRow {
  uid: number;
  k: string;
  v: string;
}
let propRowUidSeq = 1;

const propEnabled = ref(Boolean(initialDraftSource.prop && !props.content.bonus));
const propPanelOpen = ref(false);
const propSkin = ref<PropCardSkin | ''>(initialDraftSource.prop?.skin ?? '');
const propTone = ref<PropCardTone>(initialDraftSource.prop?.tone ?? 'default');
const propMount = ref<PropCardMount>(initialDraftSource.prop?.mount ?? 'none');
const propLayout = ref<PropCardLayout>(initialDraftSource.prop?.layout ?? 'record');
const propMaterial = ref<PropCardMaterial>(initialDraftSource.prop?.material ?? 'clean');
const propEdge = ref<PropCardEdge | ''>(initialDraftSource.prop?.edge ?? '');
const propAccent = ref(initialDraftSource.prop?.accent ?? '');
const propTitle = ref(initialDraftSource.prop?.title ?? '');
const propMeta = ref(initialDraftSource.prop?.meta ?? '');
const propBody = ref(initialDraftSource.prop?.body ?? '');
const propStamp = ref(initialDraftSource.prop?.stamp ?? '');
const propStampStyle = ref<PropCardStampStyle | ''>(initialDraftSource.prop?.stampStyle ?? '');
const propBarcode = ref(initialDraftSource.prop?.barcode ?? '');
const propHighlight = ref<number | null>(
  typeof initialDraftSource.prop?.highlight === 'number' ? initialDraftSource.prop.highlight : null,
);
const propRows = ref<EditablePropRow[]>(
  (initialDraftSource.prop?.rows ?? []).map(([k, v]) => ({ uid: propRowUidSeq++, k, v })),
);

function syncPropFromContent(source: PropCardMeta | null | undefined): void {
  const valid = source && !props.content.bonus ? normalizePropCard(source) : null;
  propEnabled.value = Boolean(valid);
  propSkin.value = valid?.skin ?? '';
  propTone.value = valid?.tone ?? 'default';
  propMount.value = valid?.mount ?? 'none';
  propLayout.value = valid?.layout ?? 'record';
  propMaterial.value = valid?.material ?? 'clean';
  propEdge.value = valid?.edge ?? '';
  propAccent.value = valid?.accent ?? '';
  propTitle.value = valid?.title ?? '';
  propMeta.value = valid?.meta ?? '';
  propBody.value = valid?.body ?? '';
  propStamp.value = valid?.stamp ?? '';
  propStampStyle.value = valid?.stampStyle ?? '';
  propBarcode.value = valid?.barcode ?? '';
  propHighlight.value = typeof valid?.highlight === 'number' ? valid.highlight : null;
  propRows.value = (valid?.rows ?? []).map(([k, v]) => ({ uid: propRowUidSeq++, k, v }));
}

function enablePropCard(): void {
  propEnabled.value = true;
  propPanelOpen.value = true;
  if (!propTitle.value.trim() && !propBody.value.trim() && !propRows.value.length) {
    propTitle.value = '剧情物件记录';
  }
}

function disablePropCard(): void {
  propEnabled.value = false;
  propPanelOpen.value = false;
}

function addPropRow(): void {
  if (propRows.value.length >= 8) return;
  propRows.value.push({ uid: propRowUidSeq++, k: '', v: '' });
}

function removePropRow(idx: number): void {
  propRows.value.splice(idx, 1);
  if (propHighlight.value === idx) propHighlight.value = null;
  else if (propHighlight.value !== null && propHighlight.value > idx) propHighlight.value -= 1;
}

const propSkinSelectOptions = [
  { value: '', label: '自由乐高模式（自定义版式/材质/边饰）' },
  ...PROP_CARD_SKINS.map(v => ({ value: v, label: PROP_SKIN_LABELS[v] })),
];
const propToneSelectOptions = PROP_CARD_TONES.map(v => ({ value: v, label: PROP_TONE_LABELS[v] }));
const propMountSelectOptions = PROP_CARD_MOUNTS.map(v => ({ value: v, label: PROP_MOUNT_LABELS[v] }));
const propCanChooseMount = computed(() => Boolean(propSkin.value && PROP_MOUNT_CAPABLE_SKINS.has(propSkin.value)));
const propIsAncientSkin = computed(() => Boolean(propSkin.value && propSkinEra(propSkin.value) === 'ancient'));

const propLayoutSelectOptions = PROP_CARD_LAYOUTS.map(v => ({ value: v, label: PROP_LAYOUT_LABELS[v] }));
const propMaterialSelectOptions = PROP_CARD_MATERIALS.map(v => ({ value: v, label: PROP_MATERIAL_LABELS[v] }));
const propEdgeSelectOptions = [
  { value: '', label: '自动匹配边饰' },
  ...PROP_CARD_EDGES.map(v => ({ value: v, label: PROP_EDGE_LABELS[v] })),
];
const propStampStyleSelectOptions = [
  { value: '', label: '自动匹配印章' },
  ...PROP_CARD_STAMP_STYLES.map(v => ({ value: v, label: PROP_STAMP_LABELS[v] })),
];

/** 展开中的角色卡片 uid 集合（默认全部收起为紧凑预览条，点击即展开为多行编辑卡片）。 */
const expandedCharUids = ref<Set<number>>(new Set());

function isCharExpanded(uid: number): boolean {
  return expandedCharUids.value.has(uid);
}

function toggleCharExpanded(uid: number): void {
  const next = new Set(expandedCharUids.value);
  if (next.has(uid)) next.delete(uid);
  else next.add(uid);
  expandedCharUids.value = next;
}

const allCharsExpanded = computed(
  () => characters.value.length > 0 && characters.value.every(c => expandedCharUids.value.has(c.uid)),
);

function toggleAllCharsExpanded(): void {
  if (allCharsExpanded.value) {
    expandedCharUids.value = new Set();
  } else {
    expandedCharUids.value = new Set(characters.value.map(c => c.uid));
  }
}

/* —— 角色库速选抽屉 —— */
const charLibOpen = ref(false);
const charLibSearch = ref('');
const charLibTargetUid = ref<number | null>(null);
const charLibEl = ref<HTMLElement | null>(null);

interface CharLibPickerItem {
  entry: CharTagEntry;
  scope: 'chat' | 'global';
  tagText: string;
}

const globalCharNameSet = computed(() => new Set(globalCharTagLib.entries.map(e => e.name)));

const charLibItems = computed<CharLibPickerItem[]>(() => {
  const result: CharLibPickerItem[] = [];
  for (const entry of charTagLib.entries) {
    const isChat = charTagBaseNames.has(entry.name) || !globalCharNameSet.value.has(entry.name);
    result.push({
      entry,
      scope: isChat ? 'chat' : 'global',
      tagText: normalizeCharTagForPrompt(buildEntryTag(entry)),
    });
  }
  result.sort((a, b) => Number(a.scope === 'global') - Number(b.scope === 'global'));
  return result;
});

const filteredCharLibItems = computed(() => {
  const q = charLibSearch.value.trim().toLowerCase();
  if (!q) return charLibItems.value;
  return charLibItems.value.filter(
    item =>
      item.entry.name.toLowerCase().includes(q) ||
      item.tagText.toLowerCase().includes(q) ||
      item.entry.nl.toLowerCase().includes(q),
  );
});

const existingCharNames = computed(() =>
  new Set(characters.value.map(c => c.name.trim()).filter(Boolean)),
);

function openCharLib(targetUid: number | null = null): void {
  if (charLibOpen.value && charLibTargetUid.value === targetUid) {
    charLibOpen.value = false;
    charLibTargetUid.value = null;
    return;
  }
  charLibTargetUid.value = targetUid;
  charLibSearch.value = '';
  charLibOpen.value = true;
  void nextTick(() => {
    charLibEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

function closeCharLib(): void {
  charLibOpen.value = false;
  charLibTargetUid.value = null;
}

function applyCharFromLib(item: CharLibPickerItem, mode: 'auto' | 'append' | 'replace' = 'auto'): void {
  const targetUid = charLibTargetUid.value;
  if (targetUid !== null) {
    const target = characters.value.find(c => c.uid === targetUid);
    if (target) {
      target.name = item.entry.name;
      target.tag = item.tagText;
      if (item.entry.nl.trim()) target.nl = item.entry.nl.trim();
      if (item.entry.uc?.trim()) target.uc = item.entry.uc.trim();
      const next = new Set(expandedCharUids.value);
      next.add(target.uid);
      expandedCharUids.value = next;
    }
    closeCharLib();
    return;
  }

  const existing = characters.value.find(c => c.name.trim() === item.entry.name.trim());
  if (existing && mode !== 'append') {
    existing.tag = item.tagText;
    if (item.entry.nl.trim()) existing.nl = item.entry.nl.trim();
    if (item.entry.uc?.trim()) existing.uc = item.entry.uc.trim();
    const next = new Set(expandedCharUids.value);
    next.add(existing.uid);
    expandedCharUids.value = next;
    closeCharLib();
    return;
  }

  const created: EditableCharacter = {
    uid: charUidSeq++,
    name: item.entry.name,
    tag: item.tagText,
    nl: item.entry.nl.trim(),
    uc: item.entry.uc?.trim() ?? '',
  };
  characters.value.push(created);
  const next = new Set(expandedCharUids.value);
  next.add(created.uid);
  expandedCharUids.value = next;
  closeCharLib();
}

function syncCharFromLibDirect(character: EditableCharacter): void {
  const name = character.name.trim();
  if (name) {
    const found = charLibItems.value.find(item => item.entry.name.trim() === name);
    if (found) {
      character.tag = found.tagText;
      if (found.entry.nl.trim()) character.nl = found.entry.nl.trim();
      if (found.entry.uc?.trim()) character.uc = found.entry.uc.trim();
      toastr.success(`已从角色库同步「${name}」的外貌`, '柏宝绘');
      return;
    }
  }
  openCharLib(character.uid);
}

const lockedSize = computed<Orientation | null>(() => {
  const lock = activeOrientationLock();
  return lock === 'auto' ? null : lock;
});

function oneLine(text: string): string {
  return text.trim().replace(/[\r\n]+/g, ' ');
}

const builtPropDraft = computed<PropCardMeta | null>(() => {
  if (!propEnabled.value || props.content.bonus) return null;
  const rows: Array<[string, string]> = [];
  let mappedHighlight: number | undefined;
  propRows.value.forEach((row, rawIdx) => {
    const k = oneLine(row.k);
    const v = oneLine(row.v);
    if (k && v) {
      if (propHighlight.value === rawIdx) mappedHighlight = rows.length;
      rows.push([k, v]);
    }
  });
  return normalizePropCard({
    ...(propSkin.value ? { skin: propSkin.value } : {}),
    ...(propTone.value !== 'default' ? { tone: propTone.value } : {}),
    ...(propCanChooseMount.value && propMount.value !== 'none' ? { mount: propMount.value } : {}),
    layout: propLayout.value,
    material: propMaterial.value,
    ...(propEdge.value ? { edge: propEdge.value } : {}),
    ...(propAccent.value.trim() ? { accent: propAccent.value.trim() } : {}),
    title: propTitle.value,
    meta: propMeta.value,
    rows,
    ...(mappedHighlight !== undefined ? { highlight: mappedHighlight } : {}),
    body: propBody.value,
    stamp: propStamp.value,
    ...(propStamp.value.trim() && propStampStyle.value ? { stampStyle: propStampStyle.value } : {}),
    barcode: propBarcode.value,
  });
});

const draft = computed<ImageTagContent>(() => ({
  tag: oneLine(tag.value),
  nl: oneLine(nl.value),
  negative: oneLine(negative.value),
  characters: characters.value
    .map(character => {
      const uc = oneLine(character.uc ?? '');
      return {
        name: oneLine(character.name),
        tag: oneLine(character.tag),
        nl: oneLine(character.nl),
        ...(uc ? { uc } : {}),
      };
    })
    .filter(character => character.name && character.tag),
  size: size.value,
  ...(props.content.bonus ? { bonus: props.content.bonus } : {}),
  ...(builtPropDraft.value ? { prop: builtPropDraft.value } : {}),
}));

function sameProp(a: PropCardMeta | null | undefined, b: PropCardMeta | null | undefined): boolean {
  const na = a ? normalizePropCard(a) : null;
  const nb = b ? normalizePropCard(b) : null;
  return JSON.stringify(na) === JSON.stringify(nb);
}

function sameCharacters(a: ImageCharacterPrompt[], b: ImageCharacterPrompt[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      item.name === b[index].name &&
      item.tag === b[index].tag &&
      item.nl === b[index].nl &&
      (item.uc ?? '') === (b[index].uc ?? ''),
  );
}

const dirty = computed(() => {
  const next = draft.value;
  return (
    next.tag !== props.content.tag ||
    next.nl !== props.content.nl ||
    next.negative !== props.content.negative ||
    next.size !== props.content.size ||
    !sameCharacters(next.characters, props.content.characters) ||
    !sameProp(next.prop, props.content.prop)
  );
});

const error = computed(() => {
  const next = draft.value;
  if (!next.tag) return '画面 tag 不能为空';
  const fields: Array<[string, string]> = [
    ['画面 tag', next.tag],
    ['自然语言', next.nl],
    ['负面提示词', next.negative],
  ];
  for (const character of next.characters) {
    fields.push([`角色「${character.name}」`, `${character.name} ${character.tag} ${character.nl}`]);
  }
  for (const [label, value] of fields) {
    if (value && containsTagMarkup(value)) {
      return `${label}不能包含 <bbi_image> / <tag> / <nl> / <negative> / <characters> / <size> 标签`;
    }
  }
  return '';
});

const canApply = computed(() => !error.value && !props.busy && !props.rewriting);

const drawBlocked = computed(
  () => props.blockedReason || (props.configured ? '' : '请先在柏宝绘「渠道」页完成配置'),
);

const overrideNotice = computed(() => {
  const parts: string[] = [];
  if (!isSpecialModeLockedSlot.value && rewriteDirectorModeId.value) {
    const label = directorModeOptions.value.find(opt => opt.id === rewriteDirectorModeId.value)?.label ?? rewriteDirectorModeId.value;
    parts.push(`临时模式「${label}」`);
  }
  if (lockSeed.value && hasCurrentSeed.value) {
    parts.push(`锁定种子 #${props.currentSeed}`);
  }
  if (selectedTempArtist.value) {
    parts.push(`临时换串「${selectedTempArtist.value.name || selectedTempArtist.value.id}」`);
  }
  if (tempParamsDirty.value) {
    parts.push(`参数微调(${tempSteps.value}步 / CFG ${tempScale.value})`);
  }
  if (!parts.length) return '';
  return `仅本次「应用并重新生成」生效：${parts.join(' · ')}，不影响全局设置。`;
});

watch(
  () => props.rewrittenDraft?.seq,
  seq => {
    if (!seq || !props.rewrittenDraft) return;
    const next = props.rewrittenDraft.content;
    tag.value = next.tag;
    nl.value = next.nl;
    negative.value = next.negative;
    size.value = next.size;
    characters.value = toEditableCharacters(next.characters);
    syncPropFromContent(next.prop);
    expandedCharUids.value = new Set();
  },
);

function addCharacter(): void {
  const created: EditableCharacter = { uid: charUidSeq++, name: '', tag: '', nl: '' };
  characters.value.push(created);
  const next = new Set(expandedCharUids.value);
  next.add(created.uid);
  expandedCharUids.value = next;
}

function removeCharacter(index: number): void {
  const removed = characters.value[index];
  characters.value.splice(index, 1);
  if (removed && expandedCharUids.value.has(removed.uid)) {
    const next = new Set(expandedCharUids.value);
    next.delete(removed.uid);
    expandedCharUids.value = next;
  }
  if (removed && charLibTargetUid.value === removed.uid) {
    closeCharLib();
  }
}

function apply(regenerate: boolean): void {
  if (!canApply.value) return;
  if (!regenerate && !dirty.value && overrideNotice.value) {
    toastr.info('临时模式 / 画师串 / 锁种子仅在点击「应用并重新生成」时生效', '柏宝绘');
  }
  const planOverride = regenerate ? buildEffectiveNaiPlanOverride() : undefined;
  const modeOverride =
    regenerate && !isSpecialModeLockedSlot.value && rewriteDirectorModeId.value.trim()
      ? rewriteDirectorModeId.value.trim()
      : undefined;
  const applyOpts: PromptEditorApplyOptions | undefined = regenerate
    ? {
        lockSeed: lockSeed.value && hasCurrentSeed.value,
        ...(planOverride ? { naiPlanOverride: planOverride } : {}),
        ...(modeOverride ? { directorModeOverride: modeOverride } : {}),
      }
    : undefined;
  emit('apply', draft.value, regenerate, applyOpts);
}

function rewrite(): void {
  if (props.busy || props.rewriting || drawBlocked.value) return;
  // 只有当草稿相对正文原词有改动时才传入 currentDraft（避免把空白或未改草稿当改动基准）
  const liveDraft = dirty.value ? draft.value : undefined;
  const nextDirectorModeId = isSpecialModeLockedSlot.value ? '' : rewriteDirectorModeId.value;
  emit('rewrite', rewriteInstruction.value.trim(), nextDirectorModeId, liveDraft);
}

function restoreOriginalContent(): void {
  tag.value = props.content.tag;
  nl.value = props.content.nl;
  negative.value = props.content.negative;
  size.value = props.content.size;
  characters.value = toEditableCharacters(props.content.characters);
  syncPropFromContent(props.content.prop);
  expandedCharUids.value = new Set();
  emit('discard-draft');
}

function requestClose(): void {
  if (props.busy) return;
  emit('close');
}

/** 防手滑：AI 重写进行中时点击遮罩外围不直接关窗，需主动点右上角 × 或取消钮才关窗。 */
function onMaskClose(): void {
  if (props.rewriting) return;
  requestClose();
}

watch(dirty, value => emit('dirty', value), { immediate: true });

watch(
  () => props.closing,
  value => {
    if (value) open.value = false;
  },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (artistPickerOpen.value) return;
  // 若自绘下拉菜单正展开，放行 Esc 给 BbiSelect 先收起下拉
  if (modalHost.value?.querySelector('.bbi-select-menu')) return;
  event.stopPropagation();
  // AI 重写进行中时防误按 Esc 关窗，想关请点右上角 × 或先点取消重写
  if (props.rewriting) return;
  if (charLibOpen.value) {
    closeCharLib();
    return;
  }
  requestClose();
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
  <ModalMask :open="open" top-layer @close="onMaskClose">
    <div
      class="bbi-modal bbi-pe-modal"
      role="dialog"
      aria-modal="true"
      aria-label="编辑提示词"
    >
      <!-- 固定顶栏：关闭键稳钉最右上角 -->
      <header class="bbi-pe-head">
        <span class="bbi-modal-title">编辑提示词</span>
        <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="requestClose">
          <Icon name="close" />
        </button>
      </header>

      <!-- 中部独立滚动主体 -->
      <div class="bbi-pe-body">
        <!-- AI 重写区：输入框 + 自绘导演模式下拉 + 重写钮 -->
        <section class="bbi-pe-rewrite">
          <template v-if="!rewriting">
            <div class="bbi-pe-rewrite-row">
              <input
                v-model="rewriteInstruction"
                class="bbi-input bbi-pe-rewrite-input"
                type="text"
                :disabled="busy || !!drawBlocked"
                placeholder="可选：输入 AI 修改要求（如：换成俯视特写 / 改雨夜氛围）"
                @keydown.enter.prevent="rewrite"
              />
              <BbiSelect
                v-if="directorModeOptions.length > 1"
                v-model="rewriteDirectorModeId"
                class="bbi-pe-mode-select"
                :options="directorSelectOptions"
                :disabled="busy || !!drawBlocked"
                :active="!!rewriteDirectorModeId"
                aria-label="本次 AI 重写导演模式"
                compact
              />
              <button
                class="bbi-btn bbi-btn-sm bbi-btn-primary bbi-pe-rewrite-btn"
                type="button"
                :disabled="busy || !!drawBlocked"
                :title="drawBlocked || '让 AI 结合修改要求与本楼正文重写这一张的提示词'"
                @click="rewrite"
              >
                <Icon name="sparkles" /> {{ rewriteInstruction.trim() ? '按要求重写' : 'AI 重写' }}
              </button>
            </div>
            <p v-if="!isSpecialModeLockedSlot && rewriteDirectorModeId" class="bbi-pe-inline-hint is-accent">
              所选临时模式将同时用于「AI 重写」与本次「应用并重新生成」，不影响全局导演模式。
            </p>
          </template>
          <div v-else class="bbi-pe-rewrite-row">
            <span class="bbi-rewrite-busy">
              <span class="bbi-rewrite-spin" />
              AI 正在重写提示词草稿…
            </span>
            <span class="bbi-modal-foot-spacer" />
            <button class="bbi-btn bbi-btn-sm" type="button" @click="emit('cancel-rewrite')">
              取消重写
            </button>
          </div>
        </section>

        <p v-if="rewriting" class="bbi-editor-note">
          正在生成提示词草稿，关闭窗口不会中断。
        </p>
        <div v-else-if="rewritten || restoredDraft" class="bbi-editor-note bbi-editor-note-row">
          <span>
            {{
              restoredDraft
                ? '已恢复上次暂存草稿（尚未保存），确认后点「应用」生效。'
                : '草稿已填入（尚未保存），确认后点「应用」生效。'
            }}
          </span>
          <button class="bbi-pe-chip-btn" type="button" @click="restoreOriginalContent">
            还原原词
          </button>
        </div>

        <!-- 正文主提示词 -->
        <div ref="mainTagWrap" class="bbi-modal-field">
          <span class="bbi-modal-label">画面 tag <span class="bbi-pe-sublabel">danbooru 短 tag，逗号分隔</span></span>
          <BbiTextarea
            v-model="tag"
            class="bbi-prompt-area"
            :rows="4"
            :max-rows="12"
            mono
            placeholder="1girl, long black hair, school uniform, classroom"
          />
          <NaiWeightBar v-if="isNaiBackend" v-model="tag" :target-el="mainTagWrap" />
        </div>

        <!-- 自然语言与负面：为空时仅占 1 行 -->
        <div class="bbi-modal-field">
          <span class="bbi-modal-label">自然语言 <span class="bbi-pe-sublabel">可留空；部分后端 / 模型使用</span></span>
          <BbiTextarea
            v-model="nl"
            class="bbi-prompt-area"
            :rows="1"
            :max-rows="8"
            placeholder="A girl standing by the classroom window at sunset."
          />
        </div>

        <div class="bbi-modal-field">
          <span class="bbi-modal-label">本画面负面提示词 <span class="bbi-pe-sublabel">可留空；与渠道级负面词叠加</span></span>
          <BbiTextarea
            v-model="negative"
            class="bbi-prompt-area"
            :rows="1"
            :max-rows="8"
            mono
            placeholder="extra people, duplicate"
          />
        </div>

        <!-- 角色提示词区（方案 A 精修 + 一键角色库选人） -->
        <section class="bbi-pe-chars">
          <div class="bbi-pe-section-head">
            <div class="bbi-pe-section-title">
              <span class="bbi-modal-label">角色提示词</span>
              <span v-if="characters.length" class="bbi-pe-badge">{{ characters.length }}</span>
              <span class="bbi-pe-sublabel">仅 NAI 多角色发送</span>
            </div>
            <div class="bbi-pe-section-actions">
              <button
                class="bbi-pe-chip-btn"
                :class="{ 'is-on': charLibOpen && charLibTargetUid === null }"
                type="button"
                title="从本聊天或全局角色外貌库中一键选择角色插入"
                @click="openCharLib(null)"
              >
                <Icon name="characters" :size="12" /> 角色库
              </button>
              <button
                class="bbi-pe-chip-btn"
                type="button"
                title="手动新增一条空白角色提示词"
                @click="addCharacter"
              >
                <Icon name="plus" :size="12" /> 手动添加
              </button>
              <button
                v-if="characters.length >= 2"
                class="bbi-pe-chip-btn"
                type="button"
                @click="toggleAllCharsExpanded"
              >
                {{ allCharsExpanded ? '全部收起' : '全部展开' }}
              </button>
            </div>
          </div>

          <!-- 角色库速选抽屉 -->
          <div v-if="charLibOpen" ref="charLibEl" class="bbi-pe-charlib">
            <div class="bbi-pe-charlib-head">
              <span class="bbi-pe-charlib-title">
                {{ charLibTargetUid !== null ? '选择角色以同步外貌到当前行' : '从角色外貌库插入' }}
              </span>
              <input
                v-if="charLibItems.length > 4"
                v-model="charLibSearch"
                class="bbi-input bbi-pe-charlib-search"
                type="text"
                placeholder="搜角色名或外貌词…"
              />
              <button class="bbi-icon-mini bbi-pe-xs-icon" type="button" title="收起角色库" @click="closeCharLib">
                <Icon name="close" :size="13" />
              </button>
            </div>
            <div v-if="filteredCharLibItems.length" class="bbi-pe-charlib-list">
              <div
                v-for="item in filteredCharLibItems"
                :key="`${item.scope}:${item.entry.name}`"
                class="bbi-pe-charlib-item"
              >
                <button
                  class="bbi-pe-charlib-main"
                  type="button"
                  :title="item.tagText || '暂无外貌 tag'"
                  @click="applyCharFromLib(item, 'auto')"
                >
                  <span class="bbi-pe-charlib-row1">
                    <span class="bbi-pe-charlib-name">{{ item.entry.name }}</span>
                    <span class="bbi-pe-scope-pill" :class="item.scope === 'global' ? 'is-global' : 'is-chat'">
                      {{ item.scope === 'global' ? '全局' : '本聊天' }}
                    </span>
                    <span
                      v-if="charLibTargetUid === null && existingCharNames.has(item.entry.name.trim())"
                      class="bbi-pe-exists-pill"
                    >
                      已在列表 · 点此更新外貌
                    </span>
                  </span>
                  <span class="bbi-pe-charlib-preview">{{ item.tagText || '（暂无外貌 tag）' }}</span>
                </button>
                <button
                  v-if="charLibTargetUid === null && existingCharNames.has(item.entry.name.trim())"
                  class="bbi-pe-chip-btn bbi-pe-charlib-append"
                  type="button"
                  title="不覆盖已有行，另追加一条"
                  @click="applyCharFromLib(item, 'append')"
                >
                  + 追加
                </button>
              </div>
            </div>
            <p v-else class="bbi-pe-charlib-empty">
              {{ charLibItems.length ? '没有匹配的角色。' : '角色库里还没有档案，可以先在「角色」页建档或手动添加。' }}
            </p>
          </div>

          <!-- 角色列表：收起态紧凑条 ↔ 展开态舒展卡片 -->
          <div v-if="characters.length" class="bbi-pe-char-list">
            <div
              v-for="(character, index) in characters"
              :key="character.uid"
              class="bbi-pe-char-card"
              :class="{ 'is-open': isCharExpanded(character.uid) }"
            >
              <div
                v-if="!isCharExpanded(character.uid)"
                class="bbi-pe-char-summary"
                role="button"
                tabindex="0"
                title="点击展开多行编辑"
                @click="toggleCharExpanded(character.uid)"
                @keydown.enter.prevent="toggleCharExpanded(character.uid)"
                @keydown.space.prevent="toggleCharExpanded(character.uid)"
              >
                <span class="bbi-pe-char-caret" aria-hidden="true">
                  <Icon name="chevron" :size="13" />
                </span>
                <span class="bbi-pe-char-name-chip" :class="{ 'is-empty': !character.name.trim() }">
                  {{ character.name.trim() || '未命名角色' }}
                </span>
                <span class="bbi-pe-char-tag-preview" :class="{ 'is-empty': !character.tag.trim() }">
                  {{ character.tag.trim() || '点击展开填写角色外貌、服装与动作 tag…' }}
                </span>
                <span v-if="character.nl.trim()" class="bbi-pe-nl-pill" title="已填写自然语言描述">NL</span>
                <button
                  class="bbi-icon-mini bbi-pe-xs-icon bbi-pe-char-del"
                  type="button"
                  title="删除这个角色"
                  @click.stop="removeCharacter(index)"
                >
                  <Icon name="trash" :size="13" />
                </button>
              </div>

              <div v-else class="bbi-pe-char-detail">
                <div class="bbi-pe-char-detail-head">
                  <button
                    class="bbi-icon-mini bbi-pe-xs-icon"
                    type="button"
                    title="收起为紧凑单行"
                    @click="toggleCharExpanded(character.uid)"
                  >
                    <Icon name="chevron" :size="13" />
                  </button>
                  <input
                    v-model="character.name"
                    class="bbi-input bbi-pe-char-name-input"
                    type="text"
                    placeholder="角色名（如：小雪）"
                  />
                  <button
                    class="bbi-pe-chip-btn"
                    type="button"
                    title="从角色库按名字同步固定外貌，未命中时打开角色库挑选"
                    @click="syncCharFromLibDirect(character)"
                  >
                    <Icon name="refresh" :size="11" /> 同步外貌
                  </button>
                  <button
                    class="bbi-icon-mini bbi-pe-xs-icon bbi-pe-char-del"
                    type="button"
                    title="删除这个角色"
                    @click="removeCharacter(index)"
                  >
                    <Icon name="trash" :size="13" />
                  </button>
                </div>

                <div :ref="el => setCharTagWrap(character.uid, el)" class="bbi-pe-char-sub">
                  <span class="bbi-pe-char-sublabel">角色 tag（外貌、服饰、表情、动作）</span>
                  <BbiTextarea
                    v-model="character.tag"
                    class="bbi-prompt-area"
                    :rows="2"
                    :max-rows="8"
                    mono
                    placeholder="girl, long black hair, red eyes, school uniform, smile, looking at viewer"
                  />
                  <NaiWeightBar
                    v-if="isNaiBackend"
                    v-model="character.tag"
                    :target-el="charTagWraps.get(character.uid) ?? null"
                    mini
                  />
                </div>

                <div class="bbi-pe-char-sub">
                  <span class="bbi-pe-char-sublabel">角色负面词（UC，可选，NAI 4.5 / V5 生效）</span>
                  <BbiTextarea
                    :model-value="character.uc ?? ''"
                    class="bbi-prompt-area"
                    :rows="1"
                    :max-rows="4"
                    mono
                    placeholder="glasses, hat, extra accessories"
                    @update:model-value="character.uc = $event"
                  />
                </div>

                <div class="bbi-pe-char-sub">
                  <span class="bbi-pe-char-sublabel">角色自然语言（可空）</span>
                  <BbiTextarea
                    v-model="character.nl"
                    class="bbi-prompt-area"
                    :rows="1"
                    :max-rows="5"
                    placeholder="A slender girl with long black hair smiling gently toward the viewer."
                  />
                </div>
              </div>
            </div>
          </div>
          <p v-else class="bbi-pe-char-empty">
            暂无角色提示词。可点右上角「角色库」一键插入，或「手动添加」。
          </p>
          <span v-if="characters.length" class="bbi-field-hint">
            角色名与 tag 都填了才会生效，留空的行保存时自动丢弃。
          </span>
        </section>

        <!-- 本次出图参数整合胶囊栏：画幅 + 锁种子 + 联动「挑选画师串」大窗 + 快捷调参 -->
        <section class="bbi-pe-runbar">
          <div class="bbi-pe-runbar-row">
            <div class="bbi-pe-runbar-group">
              <span class="bbi-pe-runbar-label">画幅</span>
              <div class="bbi-segmented bbi-pe-seg" role="tablist" aria-label="画幅方向">
                <button
                  class="bbi-seg"
                  :class="{ 'is-on': (lockedSize ?? size) === 'portrait' }"
                  type="button"
                  role="tab"
                  :aria-selected="(lockedSize ?? size) === 'portrait'"
                  :disabled="!!lockedSize"
                  @click="size = 'portrait'"
                >
                  竖屏
                </button>
                <button
                  class="bbi-seg"
                  :class="{ 'is-on': (lockedSize ?? size) === 'landscape' }"
                  type="button"
                  role="tab"
                  :aria-selected="(lockedSize ?? size) === 'landscape'"
                  :disabled="!!lockedSize"
                  @click="size = 'landscape'"
                >
                  横屏
                </button>
              </div>
            </div>

            <label
              v-if="hasCurrentSeed"
              class="bbi-pe-seed-pill"
              :class="{ 'is-on': lockSeed }"
              title="勾选后仅对本次「应用并重新生成」锁定原图种子，便于微调细节"
            >
              <input v-model="lockSeed" type="checkbox" class="bbi-pe-sr-check" />
              <Icon :name="lockSeed ? 'lock' : 'sparkles'" :size="12" />
              <span>锁种子</span>
              <span class="bbi-pe-seed-num">#{{ currentSeed }}</span>
            </label>

            <!-- 联动「挑选画师串」画廊弹窗 + 本次调参入口 -->
            <div v-if="isNaiBackend" class="bbi-pe-runbar-group bbi-pe-runbar-grow">
              <button
                class="bbi-pe-artist-trigger"
                :class="{ 'is-active': !!tempArtistId }"
                type="button"
                title="打开画师串画廊临时换串（仅本次重绘生效，不影响全局方案）"
                @click="artistPickerOpen = true"
              >
                <Icon v-if="displayArtistIsRandom" name="shuffle" :size="13" />
                <img v-else-if="tempArtistPreview" class="bbi-pe-artist-thumb" :src="tempArtistPreview" alt="" />
                <Icon v-else name="palette" :size="13" />
                <span class="bbi-pe-artist-name">{{ tempArtistLabel }}</span>
                <span class="bbi-pe-artist-action">换串</span>
              </button>
              <button
                v-if="tempArtistId"
                class="bbi-icon-mini bbi-pe-xs-icon"
                type="button"
                title="恢复跟随当前方案画师串"
                @click="resetTempArtist"
              >
                <Icon name="close" :size="12" />
              </button>
              <button
                class="bbi-pe-chip-btn bbi-pe-param-toggle"
                :class="{ 'is-on': tempParamsOpen || tempParamsDirty }"
                type="button"
                title="临时微调本次重绘的步数、CFG 与采样器（不动全局方案）"
                @click="tempParamsOpen = !tempParamsOpen"
              >
                <Icon name="settings" :size="12" /> 参数
              </button>
            </div>
          </div>

          <!-- 临时快速调参面板（展开才出现，平时零占位） -->
          <div v-if="isNaiBackend && tempParamsOpen" class="bbi-pe-params">
            <label class="bbi-pe-param-item">
              <span>步数</span>
              <input
                v-model.number="tempSteps"
                class="bbi-input bbi-pe-param-num"
                type="number"
                min="1"
                max="50"
                @input="tempParamsDirty = true"
              />
            </label>
            <label class="bbi-pe-param-item">
              <span>CFG</span>
              <input
                v-model.number="tempScale"
                class="bbi-input bbi-pe-param-num"
                type="number"
                min="0"
                max="20"
                step="0.5"
                @input="tempParamsDirty = true"
              />
            </label>
            <label class="bbi-pe-param-item">
              <span>Rescale</span>
              <input
                v-model.number="tempCfgRescale"
                class="bbi-input bbi-pe-param-num"
                type="number"
                min="0"
                max="1"
                step="0.05"
                @input="tempParamsDirty = true"
              />
            </label>
            <div class="bbi-pe-param-item bbi-pe-param-sampler">
              <span>采样器</span>
              <BbiSelect
                :model-value="tempSampler"
                class="bbi-pe-sampler-select"
                :options="samplerOptions"
                aria-label="临时采样器"
                compact
                @update:model-value="val => { tempSampler = val; tempParamsDirty = true; }"
              />
            </div>
            <div class="bbi-pe-param-item bbi-pe-param-sampler">
              <span>噪声表</span>
              <BbiSelect
                :model-value="tempNoiseSchedule"
                class="bbi-pe-sampler-select"
                :options="noiseScheduleOptions"
                aria-label="临时噪声表"
                compact
                @update:model-value="val => { tempNoiseSchedule = val; tempParamsDirty = true; }"
              />
            </div>
          </div>

          <p v-if="lockedSize" class="bbi-pe-inline-hint">
            当前渠道已锁定{{ lockedSize === 'portrait' ? '竖屏' : '横屏' }}，出图按锁定方向走；如需按单图切换，可在「渠道」页将尺寸锁改回自动。
          </p>
          <p v-if="overrideNotice" class="bbi-pe-inline-hint is-accent">
            {{ overrideNotice }}
          </p>
        </section>

        <!-- 实体媒介卡外壳微调区（仅改卡面文字与样式不触发原图重绘） -->
        <section v-if="!props.content.bonus" class="bbi-pe-prop-box">
          <div class="bbi-pe-prop-head">
            <button
              class="bbi-pe-prop-toggle"
              type="button"
              @click="propEnabled ? (propPanelOpen = !propPanelOpen) : enablePropCard()"
            >
              <Icon name="card-shell" :size="14" />
              <span class="bbi-pe-prop-title">
                {{
                  propEnabled
                    ? `剧情道具卡 · ${builtPropDraft ? propCardSummaryTitle(builtPropDraft) : '待填写内容'}`
                    : '剧情道具卡（未启用）'
                }}
              </span>
              <span class="bbi-pe-prop-badge">改卡面不重画原图</span>
            </button>
            <button
              v-if="propEnabled"
              class="bbi-pe-chip-btn bbi-pe-chip-danger"
              type="button"
              title="移除剧情道具卡外壳，恢复为纯图展示"
              @click="disablePropCard"
            >
              移除外壳
            </button>
            <button
              v-else
              class="bbi-pe-chip-btn"
              type="button"
              @click="enablePropCard"
            >
              <Icon name="plus" :size="11" /> 添加外壳
            </button>
          </div>

          <div v-if="propEnabled && propPanelOpen" class="bbi-pe-prop-body">
            <div class="bbi-pe-prop-grid bbi-pe-prop-grid--2">
              <div class="bbi-pe-prop-field">
                <span>专属实体外壳（时代专属 / 自由乐高）</span>
                <BbiSelect
                  v-model="propSkin"
                  :options="propSkinSelectOptions"
                  aria-label="实体卡专属外壳"
                  compact
                />
              </div>
              <div class="bbi-pe-prop-field">
                <span>乐高底色 / 材质色调</span>
                <BbiSelect
                  v-model="propTone"
                  :options="propToneSelectOptions"
                  aria-label="实体卡色调"
                  compact
                />
              </div>
            </div>

            <div v-if="propSkin" class="bbi-pe-prop-grid bbi-pe-prop-grid--2">
              <div v-if="propCanChooseMount" class="bbi-pe-prop-field">
                <span>基础款边角附件</span>
                <BbiSelect
                  v-model="propMount"
                  :options="propMountSelectOptions"
                  aria-label="实体卡边角附件"
                  compact
                />
              </div>
              <div class="bbi-pe-prop-field">
                <span>印章风格</span>
                <BbiSelect
                  v-model="propStampStyle"
                  :options="propStampStyleSelectOptions"
                  aria-label="实体卡印章风格"
                  compact
                />
              </div>
            </div>

            <div v-else class="bbi-pe-prop-grid">
              <div class="bbi-pe-prop-field">
                <span>版式</span>
                <BbiSelect
                  v-model="propLayout"
                  :options="propLayoutSelectOptions"
                  aria-label="实体卡版式"
                  compact
                />
              </div>
              <div class="bbi-pe-prop-field">
                <span>材质</span>
                <BbiSelect
                  v-model="propMaterial"
                  :options="propMaterialSelectOptions"
                  aria-label="实体卡材质"
                  compact
                />
              </div>
              <div class="bbi-pe-prop-field">
                <span>装帧边饰</span>
                <BbiSelect
                  v-model="propEdge"
                  :options="propEdgeSelectOptions"
                  aria-label="实体卡边饰"
                  compact
                />
              </div>
              <div class="bbi-pe-prop-field">
                <span>印章风格</span>
                <BbiSelect
                  v-model="propStampStyle"
                  :options="propStampStyleSelectOptions"
                  aria-label="实体卡印章风格"
                  compact
                />
              </div>
            </div>

            <div class="bbi-pe-prop-grid bbi-pe-prop-grid--2">
              <label class="bbi-pe-prop-field">
                <span>抬头 / 标题</span>
                <input v-model="propTitle" class="bbi-input" type="text" placeholder="如：物证提取单 / 校园一卡通回执" />
              </label>
              <label class="bbi-pe-prop-field">
                <span>编号 / 时间 / 机位</span>
                <input v-model="propMeta" class="bbi-input" type="text" placeholder="如：CAM-03 · 02:14 或 编号 2026-0914" />
              </label>
            </div>

            <div class="bbi-pe-prop-grid bbi-pe-prop-grid--3">
              <label class="bbi-pe-prop-field">
                <span>印章文案（可选）</span>
                <input v-model="propStamp" class="bbi-input" type="text" placeholder="如：机密 / 教务处 / 已核验" />
              </label>
              <label class="bbi-pe-prop-field">
                <span>强调色（HEX，可选）</span>
                <input v-model="propAccent" class="bbi-input" type="text" placeholder="#0f766e" />
              </label>
              <label v-if="propMaterial !== 'parchment' && !propIsAncientSkin" class="bbi-pe-prop-field">
                <span>条码编号（现代/科幻）</span>
                <input v-model="propBarcode" class="bbi-input" type="text" placeholder="EV-20260914-04" />
              </label>
            </div>

            <div class="bbi-pe-prop-rows">
              <div class="bbi-pe-prop-rows-head">
                <span>明细键值对（适用于单据 / 档案）</span>
                <button
                  class="bbi-pe-chip-btn"
                  type="button"
                  :disabled="propRows.length >= 8"
                  @click="addPropRow"
                >
                  <Icon name="plus" :size="11" /> 添加一行
                </button>
              </div>
              <div v-for="(row, idx) in propRows" :key="row.uid" class="bbi-pe-prop-row">
                <input v-model="row.k" class="bbi-input bbi-pe-prop-rk" type="text" placeholder="项目名" />
                <input v-model="row.v" class="bbi-input bbi-pe-prop-rv" type="text" placeholder="内容值" />
                <button
                  class="bbi-icon-mini bbi-pe-xs-icon"
                  :class="{ 'is-hl': propHighlight === idx }"
                  type="button"
                  :title="propHighlight === idx ? '取消高亮该行' : '高亮该行数值'"
                  @click="propHighlight = propHighlight === idx ? null : idx"
                >
                  <Icon :name="propHighlight === idx ? 'star-fill' : 'star'" :size="12" />
                </button>
                <button
                  class="bbi-icon-mini bbi-pe-xs-icon bbi-pe-char-del"
                  type="button"
                  title="删除该行"
                  @click="removePropRow(idx)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>

            <label class="bbi-pe-prop-field">
              <span>正文摘录 / 图注 / 终端消息（可选）</span>
              <BbiTextarea
                v-model="propBody"
                class="bbi-prompt-area"
                :rows="2"
                :max-rows="5"
                placeholder="用于相纸题注、报刊剪报、书信便签或电子屏短消息"
              />
            </label>
          </div>
        </section>

        <p v-if="historyCount > 1" class="bbi-editor-note">
          当前词下已有 {{ historyCount }} 张图。修改后卡片会切到新版本，旧词图片仍完整保留，可随时在卡片的「挑图与版本对比」里查看与恢复。
        </p>

        <p v-if="error" class="bbi-editor-error">{{ error }}</p>
      </div>

      <!-- 固定底栏 -->
      <footer class="bbi-pe-foot">
        <span class="bbi-modal-foot-spacer" />
        <button class="bbi-btn" type="button" :disabled="busy" @click="requestClose">取消</button>
        <button class="bbi-btn" type="button" :disabled="!canApply" @click="apply(false)">
          应用
        </button>
        <button
          class="bbi-btn bbi-btn-primary"
          type="button"
          :disabled="!canApply || !!drawBlocked"
          :title="drawBlocked || '保存提示词并立即出图'"
          @click="apply(true)"
        >
          <Icon name="palette" /> 应用并重新生成
        </button>
      </footer>

      <!-- 联动挑选画师串画廊大窗（临时选串模式，绝不改全局方案） -->
      <NaiArtistPicker
        v-if="isNaiBackend"
        v-model:open="artistPickerOpen"
        pick-only
        :selected-artist-id="tempArtistId"
        title="临时挑选画师串（仅本次重绘生效）"
        @select="onPickTempArtist"
      />
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-pe-modal {
  max-width: min(calc(100vw - 16px), 720px);
  width: min(calc(100vw - 16px), 720px);
  max-height: min(88dvh, 840px);
  padding: 0;
  gap: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.bbi-pe-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 12px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.bbi-pe-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.bbi-pe-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 16px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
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
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-pe-xs-icon {
  width: 26px;
  height: 26px;
  font-size: 12px;
}

.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}

.bbi-pe-sublabel {
  margin-left: 6px;
  font-size: 11px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
}

.bbi-prompt-area {
  line-height: 1.58;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

/* —— AI 重写条 —— */
.bbi-pe-rewrite {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-pe-rewrite-row {
  display: flex;
  gap: 7px;
  align-items: center;
  flex-wrap: wrap;
}

.bbi-pe-rewrite-input {
  flex: 1 1 200px;
  min-width: 0;
  font-size: 12.5px;
  height: 30px;
  padding: 0 10px;
}

.bbi-pe-mode-select {
  flex: 0 1 165px;
  min-width: 128px;
}

.bbi-pe-rewrite-btn {
  flex: 0 0 auto;
  height: 30px;
}

.bbi-rewrite-busy {
  display: inline-flex;
  gap: 7px;
  align-items: center;
  font-size: 12.5px;
  color: var(--bbi-ink-soft);
}

.bbi-rewrite-spin {
  width: 12px;
  height: 12px;
  border: 2px solid var(--bbi-line-strong);
  border-top-color: var(--bbi-accent);
  border-radius: 50%;
  animation: bbi-rewrite-spin 0.7s linear infinite;
}

@keyframes bbi-rewrite-spin {
  to {
    transform: rotate(360deg);
  }
}

.bbi-pe-inline-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}
.bbi-pe-inline-hint.is-accent {
  color: var(--bbi-accent);
}

/* —— 角色提示词区（方案 A 精修） —— */
.bbi-pe-chars {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bbi-pe-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-pe-section-title {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.bbi-pe-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bbi-accent) 14%, var(--bbi-surface-2));
  color: var(--bbi-accent);
  font-size: 11px;
  font-weight: 600;
}

.bbi-pe-section-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bbi-pe-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: 999px;
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.bbi-pe-chip-btn:hover,
.bbi-pe-chip-btn.is-on {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 8%, var(--bbi-surface));
}

.bbi-pe-charlib {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid color-mix(in srgb, var(--bbi-accent) 32%, var(--bbi-line));
  background: var(--bbi-surface-2);
}

.bbi-pe-charlib-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bbi-pe-charlib-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
  flex: 1 1 auto;
  min-width: 0;
}

.bbi-pe-charlib-search {
  width: 170px;
  height: 26px;
  padding: 0 8px;
  font-size: 11.5px;
}

.bbi-pe-charlib-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 178px;
  overflow-y: auto;
}

.bbi-pe-charlib-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bbi-pe-charlib-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 9px;
  text-align: left;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.bbi-pe-charlib-main:hover {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 5%, var(--bbi-surface));
}

.bbi-pe-charlib-row1 {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bbi-pe-charlib-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-pe-scope-pill {
  font-size: 10px;
  padding: 0 6px;
  line-height: 17px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-muted);
  background: var(--bbi-surface-2);
}
.bbi-pe-scope-pill.is-global {
  color: var(--bbi-accent);
  border-color: color-mix(in srgb, var(--bbi-accent) 35%, transparent);
}

.bbi-pe-exists-pill {
  font-size: 10.5px;
  color: var(--bbi-accent);
}

.bbi-pe-charlib-preview {
  font-size: 11px;
  font-family: var(--bbi-font-mono);
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-pe-charlib-append {
  flex: 0 0 auto;
}

.bbi-pe-charlib-empty {
  margin: 2px 0;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

.bbi-pe-char-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bbi-pe-char-card {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  transition: border-color 0.15s, background 0.15s;
}
.bbi-pe-char-card:hover {
  border-color: var(--bbi-line-strong);
}
.bbi-pe-char-card.is-open {
  border-color: color-mix(in srgb, var(--bbi-accent) 45%, var(--bbi-line));
  background: var(--bbi-surface-2);
}

.bbi-pe-char-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 5px 8px 5px 9px;
  cursor: pointer;
  user-select: none;
}

.bbi-pe-char-caret {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--bbi-ink-muted);
  transform: rotate(-90deg);
  transition: transform 0.15s, color 0.15s;
}
.bbi-pe-char-summary:hover .bbi-pe-char-caret {
  color: var(--bbi-accent);
}

.bbi-pe-char-name-chip {
  flex: 0 0 auto;
  max-width: 112px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bbi-pe-char-name-chip.is-empty {
  font-weight: 400;
  font-style: italic;
  color: var(--bbi-ink-muted);
}

.bbi-pe-char-tag-preview {
  flex: 1 1 0;
  min-width: 0;
  font-size: 12px;
  font-family: var(--bbi-font-mono);
  color: var(--bbi-ink-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bbi-pe-char-tag-preview.is-empty {
  font-family: var(--bbi-font-sans);
  color: var(--bbi-ink-muted);
}

.bbi-pe-nl-pill {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 12%, var(--bbi-surface));
}

.bbi-pe-char-del:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
}

.bbi-pe-char-detail {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 11px 11px;
}

.bbi-pe-char-detail-head {
  display: flex;
  align-items: center;
  gap: 7px;
}

.bbi-pe-char-name-input {
  flex: 1 1 140px;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  font-size: 12.5px;
  font-weight: 600;
}

.bbi-pe-char-sub {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bbi-pe-char-sublabel {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}

.bbi-pe-char-empty {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--bbi-radius-sm);
  border: 1px dashed var(--bbi-line-strong);
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* —— 本次出图参数整合胶囊栏 —— */
.bbi-pe-runbar {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border-radius: var(--bbi-radius-sm);
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.bbi-pe-runbar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bbi-pe-runbar-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.bbi-pe-runbar-grow {
  flex: 1 1 200px;
}

.bbi-pe-runbar-label {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--bbi-ink-soft);
}

.bbi-pe-seg {
  height: 30px;
}

/* 联动「挑选画师串」触发钮 */
.bbi-pe-artist-trigger {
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
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.bbi-pe-artist-trigger:hover,
.bbi-pe-artist-trigger.is-active {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 7%, var(--bbi-surface));
}

.bbi-pe-artist-thumb {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  object-fit: cover;
  border: 1px solid var(--bbi-line);
}

.bbi-pe-artist-name {
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bbi-pe-artist-action {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--bbi-accent);
  font-weight: 600;
}

.bbi-pe-param-toggle {
  flex: 0 0 auto;
  height: 30px;
  border-radius: var(--bbi-radius-sm);
}

/* 临时快速调参面板 */
.bbi-pe-params {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 7px;
  border-top: 1px dashed var(--bbi-line);
}

.bbi-pe-param-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
}

.bbi-pe-param-num {
  width: 62px;
  height: 28px;
  padding: 0 7px;
  font-size: 12px;
  font-family: var(--bbi-font-mono);
}

.bbi-pe-param-sampler {
  flex: 1 1 170px;
  min-width: 0;
}

.bbi-pe-sampler-select {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
}

.bbi-pe-seed-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.bbi-pe-seed-pill:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}
.bbi-pe-seed-pill.is-on {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 10%, var(--bbi-surface));
  font-weight: 600;
}

.bbi-pe-sr-check {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  pointer-events: none;
}

.bbi-pe-seed-num {
  font-size: 11px;
  font-family: var(--bbi-font-mono);
  opacity: 0.85;
}

.bbi-editor-note {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  font-size: 12px;
  line-height: 1.65;
  color: var(--bbi-ink-soft);
}

.bbi-editor-note-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.bbi-editor-error {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--bbi-danger);
}

/* 实体媒介卡编辑抽屉 */
.bbi-pe-prop-box {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bbi-pe-prop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bbi-pe-prop-toggle {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--bbi-ink);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.bbi-pe-prop-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bbi-pe-prop-badge {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--bbi-ink-soft);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
}

.bbi-pe-chip-danger {
  color: var(--bbi-danger);
}

.bbi-pe-prop-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--bbi-line);
}

.bbi-pe-prop-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.bbi-pe-prop-grid--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.bbi-pe-prop-grid--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.bbi-pe-prop-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
  min-width: 0;
}

.bbi-pe-prop-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bbi-pe-prop-rows-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
}

.bbi-pe-prop-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bbi-pe-prop-rk {
  width: 34%;
  flex-shrink: 0;
}

.bbi-pe-prop-rv {
  flex: 1;
  min-width: 0;
}

.bbi-pe-prop-row .is-hl {
  color: var(--bbi-accent);
}

@media (max-width: 560px) {
  .bbi-pe-prop-grid,
  .bbi-pe-prop-grid--2,
  .bbi-pe-prop-grid--3 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bbi-pe-prop-badge {
    display: none;
  }
  .bbi-pe-head,
  .bbi-pe-foot {
    padding: 11px 14px;
  }
  .bbi-pe-body {
    padding: 12px 14px 14px;
  }
  .bbi-pe-mode-select {
    flex: 1 1 140px;
  }
  .bbi-pe-charlib-search {
    width: 120px;
  }
  .bbi-pe-char-name-chip {
    max-width: 84px;
  }
}
</style>
