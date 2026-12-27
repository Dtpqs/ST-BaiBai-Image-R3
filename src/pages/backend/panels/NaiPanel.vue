<script setup lang="ts">
import {
  applyArtistBackupImport,
  buildArtistBackupZip,
  parseArtistBackupZip,
  type ArtistDuplicateStrategy,
  type BackupImportMode,
  type ParsedArtistBackup,
} from '@/backends/artistBackup';
import BackupSelectModal, { type BackupSelectableItem } from '@/components/BackupSelectModal.vue';
import {
  CHATU8_SETTINGS_KEY,
  detectChatu8Artists,
  detectChatu8Vibes,
  importArtistsFromChatu8,
  importVibesFromChatu8,
  planPrefixGroups,
  type Chatu8ArtistDetectInfo,
  type Chatu8ArtistImportResult,
  type Chatu8DetectInfo,
} from '@/backends/chatu8Vibe';
import {
  buildNaiv4vibe,
  encodeVibeImage,
  isBuiltinNaiArtist,
  isNai45,
  isNai5,
  naiDefaultQualityTags,
  naiDefaultUndesired,
  naiFixedSettings,
  naiSamplers,
  naiSupportsVibes,
  NAI_NOISE_SCHEDULES,
  NAI_SAMPLERS,
  parseNaiv4vibe,
  testNaiConnection,
  vibeModelKey,
} from '@/backends/nai';
import {
  clampVibeStrength,
  deleteVibeData,
  loadVibeData,
  saveVibeFiles,
  vibeFingerprint,
  vibeMetaFromData,
} from '@/backends/vibeStore';
import NaiArtistLibrary from '@/pages/backend/panels/NaiArtistLibrary.vue';
import NaiArtistPicker from '@/pages/backend/panels/NaiArtistPicker.vue';
import NaiRefAssetsPanel from '@/pages/backend/panels/NaiRefAssetsPanel.vue';
import NaiQuotaBadge from '@/components/NaiQuotaBadge.vue';
import { artistPreviewSrc } from '@/pages/backend/panels/artistPreview';
import { acquireNaiSlot } from '@/floor/genQueue';
import { makeJpegThumbnail } from '@/st/imageFile';
import {
  groupKey,
  groupVibes,
  isGroupActive,
  matchVibe,
  GROUP_PREFIX,
  NEW_GROUP,
  UNGROUPED,
  type VibeGroup,
} from '@/backends/vibeGroups';
import Collapsible from '@/components/Collapsible.vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { isValidDirectorModeId, listDirectorModeOptions } from '@/autoTag/directorModes';
import { getContext } from '@/st/context';
import {
  activateBonusPlan,
  activateNaiPlan,
  activatePropCardPlan,
  activateQuickRerollPlan,
  activeBonusNaiPlan,
  activePropCardNaiPlan,
  activeQuickRerollPlan,
  allOtherNaiPlans,
  applyQuickVibeGroupToPlan,
  captureNaiParams,
  clearAllVibesInPlan,
  clearQuickVibeGroupFromPlan,
  ensureArtistTags,
  ensureBonusPlans,
  ensureDirectorPresets,
  ensurePropCardPlans,
  ensureQuickRerollPlans,
  ensureQuickVibeGroups,
  newBonusPlan,
  newNaiQuickVibeGroup,
  newPropCardPlan,
  newQuickRerollPlan,
  selectNaiArtist,
  setActiveDirectorMode,
  activeNaiPlan,
  effectiveNai,
  isOfficialNaiEndpoint,
  isRandomNaiArtistId,
  naiArtistFor,
  naiEndpointFor,
  newNaiEndpoint,
  newNaiPlan,
  NAI_CONCURRENCY_MAX,
  NAI_MODELS,
  NAI_OFFICIAL_URL,
  ORIENTATION_LOCKS,
  settings,
  type NaiEndpoint,
  type NaiPlan,
  type NaiQuickVibeGroup,
  type NaiQuickVibeItem,
  type NaiVibe,
} from '@/state/settings';
import { computed, onMounted, ref } from 'vue';

/** 本渠道是否为当前出图渠道;「用 NovelAI 出图」按钮与设置页选择器、页签徽标同属一个开关。 */
const inUse = computed(() => settings.defaultBackend === 'nai');

function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return '操作已取消';
  return error instanceof Error ? error.message : String(error);
}

function modelLabel(model: string): string {
  return NAI_MODELS.find(m => m.value === model)?.label ?? model;
}

/**
 * 方案与接入点共用一个删除确认框(同 ComfyUIPanel):同一时刻只会有一个待删对象。
 * 存 id 而非对象引用——确认前库可能被别处改动,删时按 id 现查。
 */
type OtherPlanKind = 'quickReroll' | 'bonus' | 'propCard';
type DeleteTarget = {
  type: 'plan' | 'quickRerollPlan' | 'bonusPlan' | 'propCardPlan' | 'endpoint';
  id: string;
  name: string;
};
const pendingDelete = ref<DeleteTarget | null>(null);
const deleteOpen = computed({
  get: () => !!pendingDelete.value,
  set: open => {
    if (!open) pendingDelete.value = null;
  },
});
const DELETE_TITLES: Record<DeleteTarget['type'], string> = {
  plan: '删除出图方案',
  quickRerollPlan: '删除快捷重Roll方案',
  bonusPlan: '删除画集特典盲盒方案',
  propCardPlan: '删除剧情道具卡方案',
  endpoint: '删除接入点',
};

function confirmDelete() {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (!target) return;
  if (target.type === 'plan') removePlan(target.id);
  else if (target.type === 'quickRerollPlan') removeOtherPlan('quickReroll', target.id);
  else if (target.type === 'bonusPlan') removeOtherPlan('bonus', target.id);
  else if (target.type === 'propCardPlan') removeOtherPlan('propCard', target.id);
  else removeEndpoint(target.id);
}

function planNames(plans: NaiPlan[]): string {
  return plans.map(p => `「${p.name || '未命名方案'}」`).join('');
}

/** 按**解析后**的引用统计:悬空引用回落到谁,就算谁在用(与出图实际取值同口径)。 */
function plansUsingEndpoint(id: string): NaiPlan[] {
  return [...settings.nai.plans, ...allOtherNaiPlans()].filter(
    p => naiEndpointFor(p).id === id,
  );
}

/* ============ 出图方案 ============ */

/** 当前(出图用的)方案:存的 id 悬空时 activeNaiPlan 回落第一条,列表的选中点也跟着它走。 */
const active = computed(() => activeNaiPlan());
const activeEndpoint = computed(() => naiEndpointFor(active.value));
/** 统一参考大库当前分页：precise=精准参考 | img2img=图生图底图 | vibe=Vibe与快捷组 */
const refHubTab = ref<'precise' | 'img2img' | 'vibe'>('precise');

/** 只剩一套时不给删:plans 恒非空是全局不变式,禁用比「点了没反应」诚实。 */
const canRemove = computed(() => settings.nai.plans.length > 1);

function switchTo(target: { id: string }) {
  activateNaiPlan(target.id);
}

/* ============ 其他方案配置区（快捷重Roll / 画集特典盲盒 / 剧情道具卡，均严格隔离主出图方案与导演模式） ============ */

const otherPlanTab = ref<OtherPlanKind>('quickReroll');
const quickRerollPlans = computed(() => ensureQuickRerollPlans());
const activeQuickReroll = computed(() => activeQuickRerollPlan());
const bonusPlans = computed(() => ensureBonusPlans());
const activeBonusPlan = computed(() => activeBonusNaiPlan());
const propCardPlans = computed(() => ensurePropCardPlans());
const activePropCardPlan = computed(() => activePropCardNaiPlan());

const OTHER_PLAN_META: Record<
  OtherPlanKind,
  {
    tabLabel: string;
    groupLabel: string;
    emptyHint: string;
    descHint: string;
    disableBtnLabel: string;
    disableBtnTitle: string;
    disabledHint: string;
    defaultPrefix: string;
    unnamed: string;
    editTitle: string;
    deleteType: 'quickRerollPlan' | 'bonusPlan' | 'propCardPlan';
  }
> = {
  quickReroll: {
    tabLabel: '快捷重Roll',
    groupLabel: '快捷重Roll方案',
    descHint:
      '专为正文图片快速换画师串 / 换 Q 版串重 Roll 设计，自动绑定到图片菜单中重绘按钮左侧的「循环 K」按钮。仅影响快捷重Roll，绝不改动上方主出图方案与顶栏导演模式；未启用或清空时自动隐藏该按钮。',
    emptyHint:
      '尚未新建快捷重Roll方案。点下方「新建方案」会自动复制当前主方案参数，只需换一条画师串即可一键换串重Roll。',
    disableBtnLabel: '停用按钮',
    disableBtnTitle: '停用快捷重Roll（保留方案列表，但正文图片上暂时隐藏循环K按钮）',
    disabledHint: '已停用 · 点上方任一方案即可启用',
    defaultPrefix: '快捷重Roll',
    unnamed: '未命名快捷重Roll方案',
    editTitle: '编辑快捷重Roll方案',
    deleteType: 'quickRerollPlan',
  },
  bonus: {
    tabLabel: '画集特典盲盒',
    groupLabel: '画集特典盲盒方案',
    descHint:
      '专为画集特典盲盒配置出图方案（如主线用 V5、盲盒用 4.5 或其他）。启用后自动作用于盲盒出图，不改变主出图方案；未启用时自动跟随主方案。',
    emptyHint:
      '尚未新建画集特典盲盒方案（当前默认跟随主出图方案）。点下方「新建方案」即可为盲盒单独配置模型或画师串。',
    disableBtnLabel: '跟随主方案',
    disableBtnTitle: '停用专用盲盒方案（保留列表，盲盒出图改回跟随主出图方案）',
    disabledHint: '当前跟随主方案 · 点上方任一方案即可启用',
    defaultPrefix: '特典盲盒方案',
    unnamed: '未命名特典盲盒方案',
    editTitle: '编辑画集特典盲盒方案',
    deleteType: 'bonusPlan',
  },
  propCard: {
    tabLabel: '剧情道具卡',
    groupLabel: '剧情道具卡方案',
    descHint:
      '专为剧情道具卡配置出图方案（如主线用 V5、道具卡用 4.5 或其他）。启用后自动作用于道具卡出图，不改变主出图方案；未启用时自动跟随主方案。',
    emptyHint:
      '尚未新建剧情道具卡方案（当前默认跟随主出图方案）。点下方「新建方案」即可为道具卡单独配置模型或画师串。',
    disableBtnLabel: '跟随主方案',
    disableBtnTitle: '停用专用道具卡方案（保留列表，道具卡出图改回跟随主出图方案）',
    disabledHint: '当前跟随主方案 · 点上方任一方案即可启用',
    defaultPrefix: '剧情道具卡方案',
    unnamed: '未命名剧情道具卡方案',
    editTitle: '编辑剧情道具卡方案',
    deleteType: 'propCardPlan',
  },
};

function otherPlanListOf(kind: OtherPlanKind): NaiPlan[] {
  if (kind === 'bonus') return ensureBonusPlans();
  if (kind === 'propCard') return ensurePropCardPlans();
  return ensureQuickRerollPlans();
}

function activeOtherPlanOf(kind: OtherPlanKind): NaiPlan | null {
  if (kind === 'bonus') return activeBonusPlan.value;
  if (kind === 'propCard') return activePropCardPlan.value;
  return activeQuickReroll.value;
}

const currentOtherMeta = computed(() => OTHER_PLAN_META[otherPlanTab.value]);
const currentOtherPlans = computed(() => {
  if (otherPlanTab.value === 'bonus') return bonusPlans.value;
  if (otherPlanTab.value === 'propCard') return propCardPlans.value;
  return quickRerollPlans.value;
});
const currentActiveOtherPlan = computed(() => activeOtherPlanOf(otherPlanTab.value));

function switchOtherPlanTo(kind: OtherPlanKind, target: { id: string } | null) {
  const id = target ? target.id : '';
  if (kind === 'bonus') activateBonusPlan(id);
  else if (kind === 'propCard') activatePropCardPlan(id);
  else activateQuickRerollPlan(id);
}

function addOtherPlan(kind: OtherPlanKind) {
  const list = otherPlanListOf(kind);
  const meta = OTHER_PLAN_META[kind];
  const name = `${meta.defaultPrefix} ${list.length + 1}`;
  const created =
    kind === 'bonus'
      ? newBonusPlan(name, active.value)
      : kind === 'propCard'
        ? newPropCardPlan(name, active.value)
        : newQuickRerollPlan(name, active.value);
  list.push(created);
  if (!activeOtherPlanOf(kind)) {
    switchOtherPlanTo(kind, created);
  }
  openPlan(created);
}

function duplicateOtherPlan(kind: OtherPlanKind, source: NaiPlan) {
  const list = otherPlanListOf(kind);
  const name = `${source.name || '未命名方案'} 副本`;
  const created =
    kind === 'bonus'
      ? newBonusPlan(name, source)
      : kind === 'propCard'
        ? newPropCardPlan(name, source)
        : newQuickRerollPlan(name, source);
  const index = list.findIndex(p => p.id === source.id);
  list.splice(index < 0 ? list.length : index + 1, 0, created);
  openPlan(created);
}

function askRemoveOtherPlan(kind: OtherPlanKind, target: NaiPlan) {
  const meta = OTHER_PLAN_META[kind];
  pendingDelete.value = {
    type: meta.deleteType,
    id: target.id,
    name: target.name || meta.unnamed,
  };
}

function removeOtherPlan(kind: OtherPlanKind, id: string) {
  const list = otherPlanListOf(kind);
  const index = list.findIndex(p => p.id === id);
  if (index < 0) return;
  const wasActive = activeOtherPlanOf(kind)?.id === id;
  list.splice(index, 1);
  if (editingPlanId.value === id) editingPlanId.value = '';
  if (wasActive) {
    const nextId = list.length ? list[Math.min(index, list.length - 1)].id : '';
    if (kind === 'bonus') settings.nai.activeBonusPlanId = nextId;
    else if (kind === 'propCard') settings.nai.activePropCardPlanId = nextId;
    else settings.nai.activeQuickRerollPlanId = nextId;
  }
}

/**
 * 方案编辑弹窗的对象（主出图方案与其他方案配置区全部共用同一套弹窗）。
 * 编辑与「选中出图」脱钩:改哪套就点哪套的 ✎,不必先把它设成当前。
 */
const editingPlanId = ref('');
const editingOtherKind = computed<OtherPlanKind | null>(() => {
  const id = editingPlanId.value;
  if (!id) return null;
  if (ensureQuickRerollPlans().some(p => p.id === id)) return 'quickReroll';
  if (ensureBonusPlans().some(p => p.id === id)) return 'bonus';
  if (ensurePropCardPlans().some(p => p.id === id)) return 'propCard';
  return null;
});
const editingIsOtherPlan = computed(() => editingOtherKind.value !== null);
const editingPlanModalTitle = computed(() =>
  editingOtherKind.value ? OTHER_PLAN_META[editingOtherKind.value].editTitle : '编辑方案',
);
const plan = computed(
  () =>
    settings.nai.plans.find(p => p.id === editingPlanId.value) ??
    allOtherNaiPlans().find(p => p.id === editingPlanId.value) ??
    active.value,
);
const planOpen = computed(
  () =>
    !!editingPlanId.value &&
    (settings.nai.plans.some(p => p.id === editingPlanId.value) ||
      allOtherNaiPlans().some(p => p.id === editingPlanId.value)),
);

function openPlan(target: { id: string }) {
  planVibeSearch.value = '';
  tuningPlanVibeId.value = '';
  editingPlanId.value = target.id;
}

function closePlan() {
  editingPlanId.value = '';
}

/** 新建/复制都直接打开它的编辑窗,但不抢「当前」:一套还没配好的方案顶上去只会出不了图。 */
function addPlan() {
  // 新方案沿用当前方案的接入点:多数人只有一个站,省得每次新建都再选一遍
  const created: NaiPlan = {
    ...newNaiPlan(`方案 ${settings.nai.plans.length + 1}`),
    endpointId: naiEndpointFor(active.value).id,
  };
  settings.nai.plans.push(created);
  openPlan(created);
}

function duplicatePlan(source: NaiPlan) {
  // 拷全部字段,只换 id 与名字;vibeIds 与 vibeStrengths 必须深拷——浅拷会让两套方案共享同一份勾选/数值
  const created: NaiPlan = {
    ...source,
    id: newNaiPlan().id,
    name: `${source.name || '未命名方案'} 副本`,
    vibeIds: [...source.vibeIds],
    vibeStrengths: source.vibeStrengths ? { ...source.vibeStrengths } : {},
  };
  const list = settings.nai.plans;
  const index = list.findIndex(p => p.id === source.id);
  list.splice(index < 0 ? list.length : index + 1, 0, created);
  openPlan(created);
}

function askRemovePlan(target: NaiPlan) {
  pendingDelete.value = { type: 'plan', id: target.id, name: target.name || '未命名方案' };
}

function removePlan(id: string) {
  const list = settings.nai.plans;
  if (list.length <= 1) return;
  const index = list.findIndex(p => p.id === id);
  if (index < 0) return;
  const wasActive = active.value.id === id;
  list.splice(index, 1);
  // 删掉的是当前项:接位到原位置那一条(已是最后一条则退一格)
  if (wasActive) settings.nai.activePlanId = list[Math.min(index, list.length - 1)].id;
}

const testing = ref(false);

async function onTestConnection() {
  if (testing.value) return;
  testing.value = true;
  const name = naiEndpointFor(active.value).name || 'NovelAI';
  try {
    // 测当前方案所用的接入点,与出图同一份连接
    const result = await testNaiConnection(effectiveNai());
    toastr.success(result.message, `NAI 连接 · ${name}`);
  } catch (error) {
    toastr.error(errorMessage(error), `NAI 连接失败 · ${name}`);
  } finally {
    testing.value = false;
  }
}

/* —— 方案弹窗:来源 —— */

const endpointOptions = computed(() =>
  settings.nai.endpoints.map(e => ({ value: e.id, label: e.name || '未命名接入点' })),
);

/** 取解析后的那个:存的 id 悬空时下拉也显示实际生效的那条,不显示空白。 */
const planEndpointId = computed<string>({
  get: () => naiEndpointFor(plan.value).id,
  set: id => {
    plan.value.endpointId = id;
  },
});

/** BbiSelect 的 modelValue 是 string,而 model 是字面量联合;写入前对一遍 NAI_MODELS。 */
const planModel = computed<string>({
  get: () => plan.value.model,
  set: v => {
    const hit = NAI_MODELS.find(m => m.value === v);
    if (!hit) return;
    const target = plan.value;
    target.model = hit.value;
  },
});

const samplerOptions = computed(() => naiSamplers(plan.value.model));

/** 官方锁死参数的模型(V5 Full Medium):步数/采样器/Rescale/负面词不可调,面板照官方前端收起。 */
const planFixed = computed(() => naiFixedSettings(plan.value.model));
const planFixedSamplerLabel = computed(() => {
  const value = planFixed.value?.sampler ?? '';
  return NAI_SAMPLERS.find(s => s.value === value)?.label ?? value;
});

/* —— 方案弹窗:画风 —— */

/** 取「实际生效的那一条」:随机占位或 id 悬空时 naiArtistFor 返回 null。 */
const planArtist = computed(() => naiArtistFor(plan.value));
const planIsRandomArtist = computed(() => isRandomNaiArtistId(plan.value.artistId));

const planArtistBuiltin = computed(() =>
  planArtist.value ? isBuiltinNaiArtist(planArtist.value.id) : false,
);

const artistBoundModeOptions = computed(() => [
  { value: '', label: '不绑定（保持当前档位）' },
  ...listDirectorModeOptions(ensureDirectorPresets()).map(o => ({
    value: o.id,
    label: o.builtin ? `[${o.label}]` : o.label,
  })),
]);

const planArtistBoundMode = computed<string>({
  get: () => planArtist.value?.boundDirectorMode ?? '',
  set: v => {
    const artist = planArtist.value;
    if (!artist || planArtistBuiltin.value) return;
    artist.boundDirectorMode = v.trim() || undefined;
    if (artist.boundDirectorMode && !editingIsOtherPlan.value && plan.value.id === active.value.id) {
      setActiveDirectorMode(artist.boundDirectorMode);
    }
  },
});

/** 同一条画师串还被哪些别的方案用着:内容是共享的,改之前得知道会连带谁。 */
const artistSharedWith = computed(() => {
  const a = planArtist.value;
  if (!a) return [];
  return [...settings.nai.plans, ...allOtherNaiPlans()].filter(
    p => p.id !== plan.value.id && p.artistId === a.id,
  );
});

/** 挑选弹窗只服务正在编辑的这套方案(plan.id)。 */
const artistPickerOpen = ref(false);

/*
 * 正/负面词跟着方案引用的画师串走:对应字段有值就只用它,留空才回落模型官方词。
 * 方案里的两个框与画师串库编辑的是同一份数据;不选画师串时只读展示官方词。
 */
const officialQuality = computed(() => naiDefaultQualityTags(plan.value.model));
const officialNegative = computed(() => naiDefaultUndesired(plan.value.model));

type WordsKey = 'quality' | 'negative';

function isCustomWords(key: WordsKey): boolean {
  return !!planArtist.value?.[key].trim();
}

/** 「在官方词上改」:把官方词抄进当前画师串当起点;内置条目只读,不提供这个入口。 */
function fillOfficialWords(key: WordsKey) {
  const artist = planArtist.value;
  if (!artist || planArtistBuiltin.value) return;
  artist[key] = key === 'quality' ? officialQuality.value : officialNegative.value;
}

function resetWords(key: WordsKey) {
  const artist = planArtist.value;
  if (artist && !planArtistBuiltin.value) artist[key] = '';
}

/* —— 方案弹窗:Vibe（双折叠栏：1. 快捷 Vibe 组 + 2. 快捷 Vibe 独立调参） —— */

/** 弹窗里的 vibe 搜索(与下方 Vibe 库的搜索各管各的)。 */
const planVibeSearch = ref('');
const planQuickGroupOpen = ref(false);
const planQuickListOpen = ref(false);
/** 快捷 Vibe 列表中当前展开调节条的 vibeId */
const tuningPlanVibeId = ref('');

const planVibesSupported = computed(() => naiSupportsVibes(plan.value.model));
const planVibeKey = computed(() => vibeModelKey(plan.value.model));
const planVibeList = computed(() =>
  settings.nai.vibes.filter(v => matchVibe(v, planVibeSearch.value)),
);
const planVibeCount = computed(() => {
  const ids = new Set(plan.value.vibeIds);
  return settings.nai.vibes.filter(v => ids.has(v.id)).length;
});

/** 勾/不勾一张 vibe。顺序无所谓:effectiveNai 按库内顺序取。 */
function setPlanVibe(target: NaiPlan, id: string, on: boolean) {
  const has = target.vibeIds.includes(id);
  if (on && !has) target.vibeIds.push(id);
  else if (!on && has) target.vibeIds = target.vibeIds.filter(x => x !== id);
}

/** 读取某张 Vibe 在当前方案中的生效强度（未单独设值时实时抓取库内数值）。 */
function effectivePlanVibeStrength(target: NaiPlan, vibe: NaiVibe): number {
  const override = target.vibeStrengths?.[vibe.id];
  return typeof override === 'number' && Number.isFinite(override) ? override : vibe.strength;
}

function hasPlanVibeOverride(target: NaiPlan, vibeId: string): boolean {
  const override = target.vibeStrengths?.[vibeId];
  return typeof override === 'number' && Number.isFinite(override);
}

function setPlanVibeOverride(target: NaiPlan, vibe: NaiVibe, raw: unknown) {
  if (!target.vibeStrengths) target.vibeStrengths = {};
  target.vibeStrengths[vibe.id] = clampVibeStrength(raw, effectivePlanVibeStrength(target, vibe));
}

function commitPlanVibeOverride(target: NaiPlan, vibe: NaiVibe, event: Event) {
  const input = event.target as HTMLInputElement;
  setPlanVibeOverride(target, vibe, input.value);
  input.value = String(effectivePlanVibeStrength(target, vibe));
}

function resetPlanVibeOverride(target: NaiPlan, vibeId: string) {
  if (!target.vibeStrengths) return;
  delete target.vibeStrengths[vibeId];
}

function toggleTunePlanVibe(vibeId: string) {
  tuningPlanVibeId.value = tuningPlanVibeId.value === vibeId ? '' : vibeId;
}

/* —— 快捷 Vibe 组管理与画师串绑定 —— */
const quickGroups = computed(() => ensureQuickVibeGroups());
const filteredQuickGroups = computed(() => {
  const q = planVibeSearch.value.trim().toLowerCase();
  if (!q) return quickGroups.value;
  const vibeById = new Map(settings.nai.vibes.map(v => [v.id, v]));
  return quickGroups.value.filter(g => {
    if (g.name.toLowerCase().includes(q)) return true;
    return g.items.some(it => {
      const v = vibeById.get(it.vibeId);
      return v ? matchVibe(v, q) : false;
    });
  });
});

/** 快捷 Vibe 组编辑弹窗（新建 / 编辑成员与各张独立数值） */
const qgModalOpen = ref(false);
const qgEditingId = ref('');
const qgDraftName = ref('');
const qgDraftItems = ref<NaiQuickVibeItem[]>([]);
const qgPickerSearch = ref('');

const qgVibeMap = computed(() => new Map(settings.nai.vibes.map(v => [v.id, v])));
const qgFilteredVibes = computed(() =>
  settings.nai.vibes.filter(v => matchVibe(v, qgPickerSearch.value)),
);

function openCreateQuickGroup(seedFromCurrentPlan = false) {
  qgEditingId.value = '';
  qgDraftName.value = `快捷组 ${quickGroups.value.length + 1}`;
  qgPickerSearch.value = '';
  if (seedFromCurrentPlan) {
    const validIds = new Set(settings.nai.vibes.map(v => v.id));
    qgDraftItems.value = plan.value.vibeIds
      .filter(id => validIds.has(id))
      .map(vibeId => {
        const ov = plan.value.vibeStrengths?.[vibeId];
        return {
          vibeId,
          ...(typeof ov === 'number' && Number.isFinite(ov) ? { strength: ov } : {}),
        };
      });
  } else {
    qgDraftItems.value = [];
  }
  qgModalOpen.value = true;
}

function openEditQuickGroup(group: NaiQuickVibeGroup) {
  qgEditingId.value = group.id;
  qgDraftName.value = group.name;
  qgPickerSearch.value = '';
  qgDraftItems.value = group.items.map(it => ({ ...it }));
  qgModalOpen.value = true;
}

function closeQuickGroupModal() {
  qgModalOpen.value = false;
  qgEditingId.value = '';
}

function qgDraftHas(vibeId: string): boolean {
  return qgDraftItems.value.some(it => it.vibeId === vibeId);
}

function qgDraftItemFor(vibeId: string): NaiQuickVibeItem | undefined {
  return qgDraftItems.value.find(it => it.vibeId === vibeId);
}

function toggleQgDraftVibe(vibe: NaiVibe, on: boolean) {
  if (on && !qgDraftHas(vibe.id)) {
    qgDraftItems.value.push({ vibeId: vibe.id });
  } else if (!on && qgDraftHas(vibe.id)) {
    qgDraftItems.value = qgDraftItems.value.filter(it => it.vibeId !== vibe.id);
  }
}

function qgItemEffectiveStrength(vibe: NaiVibe): number {
  const it = qgDraftItemFor(vibe.id);
  return typeof it?.strength === 'number' && Number.isFinite(it.strength)
    ? it.strength
    : vibe.strength;
}

function qgItemHasCustomStrength(vibeId: string): boolean {
  const it = qgDraftItemFor(vibeId);
  return typeof it?.strength === 'number' && Number.isFinite(it.strength);
}

function setQgItemStrength(vibe: NaiVibe, raw: unknown) {
  let it = qgDraftItemFor(vibe.id);
  if (!it) {
    it = { vibeId: vibe.id };
    qgDraftItems.value.push(it);
  }
  it.strength = clampVibeStrength(raw, qgItemEffectiveStrength(vibe));
}

function commitQgItemStrength(vibe: NaiVibe, event: Event) {
  const input = event.target as HTMLInputElement;
  setQgItemStrength(vibe, input.value);
  input.value = String(qgItemEffectiveStrength(vibe));
}

function resetQgItemStrength(vibeId: string) {
  const it = qgDraftItemFor(vibeId);
  if (it) delete it.strength;
}

function saveQuickGroup() {
  const name = qgDraftName.value.trim() || `快捷组 ${quickGroups.value.length + 1}`;
  const validSet = new Set(settings.nai.vibes.map(v => v.id));
  const cleanItems = qgDraftItems.value
    .filter(it => validSet.has(it.vibeId))
    .map(it => ({
      vibeId: it.vibeId,
      ...(typeof it.strength === 'number' && Number.isFinite(it.strength)
        ? { strength: clampVibeStrength(it.strength) }
        : {}),
    }));

  const list = ensureQuickVibeGroups();
  if (qgEditingId.value) {
    const existing = list.find(g => g.id === qgEditingId.value);
    if (existing) {
      existing.name = name;
      existing.items = cleanItems;
      // 若当前编辑方案的画师串正绑定此组，同步刷新到方案
      if (planArtist.value?.boundQuickVibeGroupId === existing.id) {
        applyQuickVibeGroupToPlan(plan.value, existing);
      }
    }
  } else {
    const created = newNaiQuickVibeGroup(name);
    created.items = cleanItems;
    list.push(created);
  }
  closeQuickGroupModal();
}

function removeQuickGroup(group: NaiQuickVibeGroup) {
  const list = ensureQuickVibeGroups();
  const idx = list.findIndex(g => g.id === group.id);
  if (idx >= 0) list.splice(idx, 1);
  for (const artist of settings.nai.artistPresets) {
    if (artist.boundQuickVibeGroupId === group.id) {
      artist.boundQuickVibeGroupId = undefined;
    }
  }
}

/** 判断某套快捷 Vibe 组是否与当前方案的勾选 & 生效数值完全一致 */
function isQuickGroupActiveInPlan(group: NaiQuickVibeGroup): boolean {
  if (!group.items.length) return false;
  const vibeMap = qgVibeMap.value;
  const validItems = group.items.filter(it => vibeMap.has(it.vibeId));
  if (!validItems.length) return false;
  const planSet = new Set(plan.value.vibeIds.filter(id => vibeMap.has(id)));
  if (planSet.size !== validItems.length) return false;
  for (const it of validItems) {
    if (!planSet.has(it.vibeId)) return false;
    const v = vibeMap.get(it.vibeId)!;
    const expected = typeof it.strength === 'number' ? it.strength : v.strength;
    if (Math.abs(effectivePlanVibeStrength(plan.value, v) - expected) > 1e-6) return false;
  }
  return true;
}

function isQuickGroupPartlyActiveInPlan(group: NaiQuickVibeGroup): boolean {
  if (!group.items.length || !plan.value.vibeIds.length) return false;
  const planSet = new Set(plan.value.vibeIds);
  return group.items.some(it => planSet.has(it.vibeId));
}

function applyQuickGroup(group: NaiQuickVibeGroup) {
  applyQuickVibeGroupToPlan(plan.value, group);
  toastr.success(`已套用快捷 Vibe 组「${group.name}」`, 'Vibe');
}

function cancelQuickGroup(group: NaiQuickVibeGroup) {
  clearQuickVibeGroupFromPlan(plan.value, group);
  toastr.info(`已取消快捷 Vibe 组「${group.name}」`, 'Vibe');
}

function clearAllPlanVibes() {
  if (!plan.value.vibeIds.length) return;
  clearAllVibesInPlan(plan.value);
  toastr.info('已关闭当前方案的全部 Vibe', 'Vibe');
}

function toggleBindQuickGroupToArtist(group: NaiQuickVibeGroup) {
  const artist = planArtist.value;
  if (!artist || planArtistBuiltin.value) return;
  if (artist.boundQuickVibeGroupId === group.id) {
    artist.boundQuickVibeGroupId = undefined;
    toastr.info(`已解除画师串「${artist.name}」的快捷 Vibe 组绑定`, '画师串');
  } else {
    artist.boundQuickVibeGroupId = group.id;
    applyQuickVibeGroupToPlan(plan.value, group);
    toastr.success(`已将「${group.name}」绑定到画师串「${artist.name}」`, '画师串');
  }
}

/* ============ 接入点库 ============ */

/**
 * 接入点只管「站」的事(地址 / Key / 同时出图数):换站是「同一套设置换个出口」,
 * 模型/画风/采样一概在方案里。列表只放名字,点行进弹窗编辑(与副 API 渠道同款):
 * 弹窗改的是草稿,点「完成」才写回;× / 点遮罩丢弃。官方那条地址固定、不可删、不可改名。
 */
const epDraft = ref<NaiEndpoint | null>(null);
/** 正在编辑的接入点 id;空串 = 新建(完成时 push)。 */
const epEditingId = ref('');
const epKeyShown = ref(false);
const epDraftOfficial = computed(() => !!epDraft.value && isOfficialNaiEndpoint(epDraft.value.id));

function openEndpoint(ep: NaiEndpoint) {
  epKeyShown.value = false;
  epEditingId.value = ep.id;
  epDraft.value = { ...ep };
}

function addEndpoint() {
  epKeyShown.value = false;
  epEditingId.value = '';
  epDraft.value = newNaiEndpoint(`接入点 ${settings.nai.endpoints.length + 1}`);
}

function closeEndpoint() {
  epDraft.value = null;
  epEditingId.value = '';
}

function confirmEndpoint() {
  const draft = epDraft.value;
  if (draft) {
    const n = Math.round(Number(draft.concurrency));
    draft.concurrency = Number.isFinite(n) ? Math.min(NAI_CONCURRENCY_MAX, Math.max(1, n)) : 1;
    const list = settings.nai.endpoints;
    const index = epEditingId.value ? list.findIndex(e => e.id === epEditingId.value) : -1;
    // 编辑期间原条目被删等异常 → 兜底为新增
    if (index >= 0) list[index] = draft;
    else list.push(draft);
  }
  closeEndpoint();
}

/** 删不了的原因;空串 = 可删。新建草稿还没入库,「删除」等于丢弃。 */
const epRemoveBlock = computed(() => {
  const draft = epDraft.value;
  if (!draft || !epEditingId.value) return '';
  if (isOfficialNaiEndpoint(draft.id)) return '官方接入点不可删除';
  const users = plansUsingEndpoint(draft.id);
  return users.length ? `正被${planNames(users)}使用,先给它们换一个再删` : '';
});

function askRemoveEndpoint() {
  const draft = epDraft.value;
  if (!draft || epRemoveBlock.value) return;
  if (!epEditingId.value) return closeEndpoint();
  pendingDelete.value = { type: 'endpoint', id: draft.id, name: draft.name || '未命名接入点' };
}

function removeEndpoint(id: string) {
  // 官方条不可删(endpoints 恒非空靠它保底);被方案引用的也不给删
  if (isOfficialNaiEndpoint(id) || plansUsingEndpoint(id).length) return;
  const list = settings.nai.endpoints;
  const index = list.findIndex(e => e.id === id);
  if (index >= 0) list.splice(index, 1);
  if (epEditingId.value === id) closeEndpoint();
}

const testingEndpoint = ref(false);

/** 测的是草稿:改完地址/Key 先测通再点完成。 */
async function onTestEndpoint() {
  const draft = epDraft.value;
  if (!draft || testingEndpoint.value) return;
  testingEndpoint.value = true;
  const name = draft.name || '接入点';
  try {
    const result = await testNaiConnection(draft);
    toastr.success(result.message, `NAI 连接 · ${name}`);
  } catch (error) {
    toastr.error(errorMessage(error), `NAI 连接失败 · ${name}`);
  } finally {
    testingEndpoint.value = false;
  }
}

/* ============ 从智绘姬迁移提示词预设 ============ */

/**
 * 智绘姬(st-chatu8)的提示词预设整批搬进画师串库:
 * 前置固定正向 → 画师串,后置固定正向 / 固定负向 → 画师串的自带正/负面词。
 * 只建副本、不改源数据;同名覆盖更新、内容相同跳过,随时可再来。
 * 纯逻辑在 chatu8Vibe.ts,这里只做检测展示、弹窗预览与落盘。
 *
 * 刻意不做「还剩 N 个可导入」的常驻提示:去重键是名字+内容,用户改过或删过
 * 本地副本后键就对不上,提示会反复复活,很吵。
 */
const chatu8ArtistDetect = ref<Chatu8ArtistDetectInfo>({ found: false, total: 0 });
const artistImportResult = ref<Chatu8ArtistImportResult | null>(null);
const artistImportOpen = ref(false);
/** 导入后是否让当前方案改用智绘姬当前使用的那条(连同它的正/负面词)。 */
const switchActiveArtist = ref(true);

const chatu8ActiveRef = computed(() => artistImportResult.value?.plans.find(p => p.active) ?? null);

function openArtistImport() {
  const chatu8 = getContext()?.extensionSettings?.[CHATU8_SETTINGS_KEY];
  artistImportResult.value = importArtistsFromChatu8(settings.nai.artistPresets, chatu8, active.value.model);
  switchActiveArtist.value = true;
  artistImportOpen.value = true;
}

/** 纯同步:结果在打开弹窗时就算好了,确认只是 push/覆盖 + 可选切换。 */
function runArtistImport() {
  const result = artistImportResult.value;
  artistImportOpen.value = false;
  if (!result || (result.imported === 0 && result.overwritten === 0)) return;
  for (const item of result.plans) {
    if (item.state === 'import') {
      settings.nai.artistPresets.push(item.preset!);
    } else if (item.state === 'overwrite') {
      const target = settings.nai.artistPresets.find(p => p.id === item.targetId);
      if (target && item.preset) {
        target.prompt = item.preset.prompt;
        target.quality = item.preset.quality;
        target.negative = item.preset.negative;
      }
    }
  }
  const switched = switchActiveArtist.value && !!result.activeArtistId;
  if (switched) {
    // 正/负面词存在画师串上,换引用即整套切换,不再复制进方案。
    selectNaiArtist(active.value, result.activeArtistId);
  }
  const parts = [`新增 ${result.imported} 个`];
  if (result.overwritten) parts.push(`覆盖更新 ${result.overwritten} 个`);
  if (result.duplicates) parts.push(`相同跳过 ${result.duplicates}`);
  if (switched) parts.push(`方案「${active.value.name}」已改用智绘姬当前使用的预设`);
  toastr.success(parts.join(', '), '从智绘姬导入');
  artistImportResult.value = null;
}

/* ============ Vibe 库 ============ */

/*
 * 库是全局的,勾选(叠加哪几张)记在方案上。这里的勾选作用于**当前方案**;
 * 编辑别的方案时在方案弹窗里勾。编码按当前方案的模型与接入点进行。
 */
const vibeEncoding = ref(false);
const vibeFileInput = ref<HTMLInputElement | null>(null);
const vibeImportInput = ref<HTMLInputElement | null>(null);

let vibeSeq = 0;

/** 当前方案模型的 vibe 编码 key;vibe 缺此 key 时生成会被跳过,列表里给「补编码」入口。 */
const currentVibeKey = computed(() => vibeModelKey(active.value.model));
const vibesSupported = computed(() => naiSupportsVibes(active.value.model));

const activeVibeIds = computed(() => new Set(active.value.vibeIds));

/** 生成 vibe 列表缩略图(最长边 96px 的 jpeg dataURL);失败回空串,由入库方按「无缩略图」处理。 */
async function makeThumbnail(dataUrl: string): Promise<string> {
  try {
    return await makeJpegThumbnail(dataUrl, 96);
  } catch {
    return '';
  }
}

/**
 * 取闸门槽位跑一次 vibe 编码。
 *
 * 编码是一次真实的 NAI 请求,所以与楼层卡片共用同一个接入点闸门(floor/genQueue.ts):
 * 否则「一边出图一边编码」在账号上就是两条并发,且完全绕过 429 冷却。
 * 代价是出图在跑时点编码会先等出图完 —— 这是对的,按钮那边有 vibeEncoding 转圈提示。
 */
async function encodeVibeGated(imageBase64: string): Promise<string> {
  const nai = effectiveNai();
  const release = await acquireNaiSlot(undefined, nai.endpointId);
  try {
    return await encodeVibeImage(nai, imageBase64, active.value.model);
  } finally {
    release();
  }
}

/** 新入库的 vibe 直接加进当前方案:上传/导入它就是为了马上用。 */
function addVibeToLibrary(vibe: NaiVibe) {
  settings.nai.vibes.push(vibe);
  setPlanVibe(active.value, vibe.id, true);
}

/** 上传参考图 → 调 /ai/encode-vibe 编码(按当前方案的模型)→ 入库。 */
async function onVibeFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || vibeEncoding.value) return;
  vibeEncoding.value = true;
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
    const imageBase64 = dataUrl.split(',')[1] ?? '';
    const model = active.value.model;
    const encoding = await encodeVibeGated(imageBase64);
    const thumbnail = await makeThumbnail(dataUrl);
    const id = `vibe_${Date.now()}_${++vibeSeq}`;
    const data = {
      image: imageBase64,
      thumbnail,
      encodings: { [vibeModelKey(model)]: { encoding, infoExtracted: 1 } },
    };
    const paths = await saveVibeFiles(data, null, id);
    addVibeToLibrary(
      vibeMetaFromData(
        id,
        file.name.replace(/\.[^.]+$/, '') || `Vibe ${settings.nai.vibes.length + 1}`,
        paths.dataPath,
        paths.thumbnailPath,
        data,
        0.6,
      ),
    );
    toastr.success(`已按 ${modelLabel(model)} 编码,加入 Vibe 库并在当前方案启用`, 'Vibe');
  } catch (error) {
    toastr.error(errorMessage(error), 'Vibe 编码失败');
  } finally {
    vibeEncoding.value = false;
  }
}

/** vibe 缺当前方案模型的编码时单独补(切换模型后常见)。 */
async function reencodeVibe(vibe: NaiVibe) {
  if (!vibe.hasImage || vibeEncoding.value) return;
  vibeEncoding.value = true;
  try {
    const model = active.value.model;
    const data = await loadVibeData(vibe);
    if (!data.image) throw new Error('该 Vibe 没有参考原图');
    const encoding = await encodeVibeGated(data.image);
    data.encodings[vibeModelKey(model)] = { encoding, infoExtracted: 1 };
    const paths = await saveVibeFiles(data, vibe, vibe.id);
    vibe.dataPath = paths.dataPath;
    vibe.thumbnailPath = paths.thumbnailPath;
    vibe.modelKeys = Object.keys(data.encodings);
    vibe.fingerprint = vibeFingerprint(data.encodings);
    toastr.success(`「${vibe.name}」已补 ${modelLabel(model)} 编码`, 'Vibe');
  } catch (error) {
    toastr.error(errorMessage(error), 'Vibe 编码失败');
  } finally {
    vibeEncoding.value = false;
  }
}

/* ============ Vibe 分组（默认全折叠，搜索命中时自动临时展开） ============ */

/** 归拢/搜索/生效判定的纯逻辑在 backends/vibeGroups.ts,此处只做交互与落盘。 */
const vibeSearch = ref('');
/** 手动展开的组 key 集合（初始为空 = 默认全部折叠）。 */
const expandedGroups = ref<Set<string>>(new Set());

const vibeGroups = computed(() => groupVibes(settings.nai.vibes, vibeSearch.value));

/** 搜索命中总数:用于「没有匹配」空态,不必再算一遍列表。 */
const matchedCount = computed(() =>
  settings.nai.vibes.reduce((n, v) => n + (matchVibe(v, vibeSearch.value) ? 1 : 0), 0),
);

/** 库里已有的组名(去重,给「移到分组」下拉用;基于全库而非搜索结果)。 */
const groupNames = computed(() => {
  const names = new Set<string>();
  for (const vibe of settings.nai.vibes) {
    const name = vibe.group.trim();
    if (name) names.add(name);
  }
  return [...names];
});

/** 单条 vibe 的「所属分组」下拉项:未分组 + 已有组 + 新建(组名装箱,避免与哨兵撞名)。 */
const groupOptions = computed(() => [
  { value: UNGROUPED, label: '未分组' },
  ...groupNames.value.map(name => ({ value: `${GROUP_PREFIX}${name}`, label: name })),
  { value: NEW_GROUP, label: '＋ 新建分组…' },
]);

/** 选「新建分组」时就地问一个名字;取消或空名则维持原值(下拉是受控的,得回写)。 */
function onGroupPick(vibe: NaiVibe, value: string, selectEl?: HTMLSelectElement) {
  if (value === UNGROUPED) {
    vibe.group = '';
    return;
  }
  if (value.startsWith(GROUP_PREFIX)) {
    vibe.group = value.slice(GROUP_PREFIX.length);
    return;
  }
  const name = window.prompt('新分组名称')?.trim();
  if (name) {
    vibe.group = name;
    // 新建分组后顺手展开它，方便立即看到刚移进去的条目
    const next = new Set(expandedGroups.value);
    next.add(groupKey(name));
    expandedGroups.value = next;
  } else if (selectEl) {
    // 取消新建时把原生 <select> 的显示值回写回当前真实分组
    selectEl.value = groupKey(vibe.group);
  }
}

function isGroupCollapsed(key: string): boolean {
  if (vibeSearch.value.trim()) return false;
  return !expandedGroups.value.has(key);
}

function toggleGroup(key: string) {
  const next = new Set(expandedGroups.value);
  if (!next.delete(key)) next.add(key);
  expandedGroups.value = next;
}

function groupActive(group: VibeGroup): boolean {
  return isGroupActive(group, settings.nai.vibes, activeVibeIds.value);
}

/** 只开这组:当前方案只叠加本组。解决「换一套搭配」要逐条点的痛点。 */
function soloGroup(group: VibeGroup) {
  active.value.vibeIds = group.all.map(v => v.id);
}

/** 全开/全关只动本组,组外不碰——想叠加两组就各点一次「全开」。 */
function setGroupEnabled(group: VibeGroup, enabled: boolean) {
  const ids = new Set(active.value.vibeIds);
  for (const vibe of group.all) {
    if (enabled) ids.add(vibe.id);
    else ids.delete(vibe.id);
  }
  active.value.vibeIds = [...ids];
}

const enabledCount = computed(
  () => settings.nai.vibes.filter(v => activeVibeIds.value.has(v.id)).length,
);

function groupEnabledCount(group: VibeGroup): number {
  return group.all.filter(v => activeVibeIds.value.has(v.id)).length;
}

/** 重命名整组:对成员 group 字段批量赋值,不存在悬空引用。 */
function renameGroup(group: VibeGroup) {
  if (!group.name) return;
  const name = window.prompt('重命名分组', group.name)?.trim();
  if (!name || name === group.name) return;
  for (const vibe of settings.nai.vibes) {
    if (vibe.group.trim() === group.name) vibe.group = name;
  }
  // 展开状态跟着改名走(集合里存的是装箱 key),否则改完名字会莫名收起
  const from = groupKey(group.name);
  if (expandedGroups.value.has(from)) {
    const next = new Set(expandedGroups.value);
    next.delete(from);
    next.add(groupKey(name));
    expandedGroups.value = next;
  }
}

/** 解散分组:只清 group 字段,vibe 本体与各方案的勾选都不动(不是删除)。 */
function dissolveGroup(group: VibeGroup) {
  if (!group.name) return;
  for (const vibe of settings.nai.vibes) {
    if (vibe.group.trim() === group.name) vibe.group = '';
  }
}

/**
 * 旧版从智绘姬迁移时把组名拼进了显示名(「组名 · 原名」),分组结构因此丢失。
 * 这里按前缀还原:只动未分组的条目,不覆盖用户已手工分好的组。
 * 按钮仅在真有可整理的条目时出现。
 */
const prefixGroupPlans = computed(() => planPrefixGroups(settings.nai.vibes));

function applyPrefixGroups() {
  const items = prefixGroupPlans.value;
  if (!items.length) return;
  const byId = new Map(settings.nai.vibes.map(v => [v.id, v]));
  for (const item of items) {
    const vibe = byId.get(item.id);
    if (!vibe) continue;
    vibe.group = item.group;
    vibe.name = item.name;
  }
  const groups = new Set(items.map(p => p.group)).size;
  toastr.success(`已把 ${items.length} 个 Vibe 整理进 ${groups} 个分组`, 'Vibe');
}

/* ============ 从智绘姬迁移 vibe ============ */

/**
 * 智绘姬 vibe 检测:面板挂载时做一次(读的是 settings 里的引用列表,同步廉价)。
 * 不做「只问一次」那套:区块常驻,迁移幂等(内容指纹去重),用户随时可以再来。
 */
const chatu8Detect = ref<Chatu8DetectInfo>({ found: false, total: 0, presets: 0, groups: 0 });
onMounted(() => {
  chatu8Detect.value = detectChatu8Vibes(getContext()?.extensionSettings?.[CHATU8_SETTINGS_KEY]);
  chatu8ArtistDetect.value = detectChatu8Artists(getContext()?.extensionSettings?.[CHATU8_SETTINGS_KEY]);
});

const migrateConfirmOpen = ref(false);
const migrating = ref(false);
const migrateMsg = ref('');

async function runMigrate() {
  migrateConfirmOpen.value = false;
  if (migrating.value) return;
  migrating.value = true;
  migrateMsg.value = '';
  try {
    const result = await importVibesFromChatu8(settings.nai.vibes, {
      onProgress: (current, total) => {
        migrateMsg.value = `正在迁移 ${current}/${total}…`;
      },
    });
    // 迁移进来的不加进任何方案:一次几十张,全叠上去画面就糊了
    settings.nai.vibes.push(...result.vibes);
    const parts = [`新增 ${result.imported} 个`];
    if (result.duplicates) parts.push(`重复跳过 ${result.duplicates}`);
    if (result.failed) parts.push(`失败 ${result.failed}`);
    migrateMsg.value = `迁移完成：${parts.join(' / ')}。`;
    if (result.imported) migrateMsg.value += '新迁移的 Vibe 没有加进任何方案，请按需勾选。';
    if (result.failed) migrateMsg.value += '失败项可能不在本机浏览器，或保存文件时出错。';
    toastr.success(migrateMsg.value, '从智绘姬迁移');
  } catch (error) {
    migrateMsg.value = `迁移失败：${errorMessage(error)}`;
  } finally {
    migrating.value = false;
  }
}

async function onVibeImportChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const parsed = parseNaiv4vibe(await file.text());
    const id = `vibe_${Date.now()}_${++vibeSeq}`;
    const data = { image: parsed.image, thumbnail: parsed.thumbnail, encodings: parsed.encodings };
    const paths = await saveVibeFiles(data, null, id);
    addVibeToLibrary(
      vibeMetaFromData(id, parsed.name, paths.dataPath, paths.thumbnailPath, data, parsed.strength),
    );
    toastr.success(`已导入「${parsed.name}」并在当前方案启用`, 'Vibe');
  } catch (error) {
    toastr.error(errorMessage(error), 'Vibe 导入失败');
  }
}

async function exportVibe(vibe: NaiVibe) {
  try {
    const json = await buildNaiv4vibe(vibe, await loadVibeData(vibe));
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${vibe.name || 'vibe'}.naiv4vibe`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    toastr.error(errorMessage(error), 'Vibe 导出失败');
  }
}

/**
 * 强度取值:滑块与数字框共用 clampVibeStrength(与设置反序列化、vibe 导入同一口径)。
 * 滑块步进 0.01 只是「拖着好用」的粒度,数字框 step="any" 才是真正的自由填值。
 */
function setVibeStrength(vibe: NaiVibe, raw: unknown) {
  vibe.strength = clampVibeStrength(raw, vibe.strength);
}

/**
 * 数字框走 change(而非 input):中途输入 "0." / "-" 这类残缺串不该立刻被夹成 0。
 * 夹取后回写 input.value——填了 5 会被夹到 1,而当强度本来就是 1 时模型值没变、
 * Vue 不会重渲染,框里就会留着一个骗人的 "5"。
 */
function commitVibeStrength(vibe: NaiVibe, event: Event) {
  const input = event.target as HTMLInputElement;
  setVibeStrength(vibe, input.value);
  input.value = String(vibe.strength);
}

async function removeVibe(vibe: NaiVibe) {
  let deleteError: unknown = null;
  try {
    await deleteVibeData(vibe);
  } catch (error) {
    deleteError = error;
  }
  const index = settings.nai.vibes.indexOf(vibe);
  if (index >= 0) settings.nai.vibes.splice(index, 1);
  // 各方案（含其他方案配置区全部子方案）的勾选、单独强度与快捷 Vibe 组引用一并清掉,不留指向已删 vibe 的悬空 id
  for (const p of [...settings.nai.plans, ...allOtherNaiPlans()]) {
    if (p.vibeIds.includes(vibe.id)) p.vibeIds = p.vibeIds.filter(id => id !== vibe.id);
    if (p.vibeStrengths && vibe.id in p.vibeStrengths) delete p.vibeStrengths[vibe.id];
  }
  for (const g of ensureQuickVibeGroups()) {
    if (g.items.some(it => it.vibeId === vibe.id)) {
      g.items = g.items.filter(it => it.vibeId !== vibe.id);
    }
  }
  if (deleteError) toastr.warning(`索引已删除，但文件清理失败：${errorMessage(deleteError)}`, 'Vibe');
}

/* ============ 画师串备份（含预览图 ZIP 导入 / 导出） ============ */

const backupExportModalOpen = ref(false);
const backupSelectedIds = ref<Set<string>>(new Set());
const backupExporting = ref(false);

const backupImportFileInput = ref<HTMLInputElement | null>(null);
const backupParsed = ref<ParsedArtistBackup | null>(null);
const backupImportModalOpen = ref(false);
const backupImportItems = ref<BackupSelectableItem[]>([]);
const backupImporting = ref(false);

const allBackupSelected = computed(
  () =>
    settings.nai.artistPresets.length > 0 &&
    settings.nai.artistPresets.every(p => backupSelectedIds.value.has(p.id)),
);

function openBackupExportModal() {
  // 默认全选自建画师串，可勾选部分导出
  backupSelectedIds.value = new Set(settings.nai.artistPresets.map(p => p.id));
  backupExportModalOpen.value = true;
}

function toggleBackupSelectAll() {
  if (allBackupSelected.value) {
    backupSelectedIds.value = new Set();
  } else {
    backupSelectedIds.value = new Set(settings.nai.artistPresets.map(p => p.id));
  }
}

function toggleBackupItem(id: string) {
  const next = new Set(backupSelectedIds.value);
  if (!next.delete(id)) next.add(id);
  backupSelectedIds.value = next;
}

async function runBackupExport(exportAll = false) {
  if (backupExporting.value) return;
  const targets = exportAll
    ? settings.nai.artistPresets
    : settings.nai.artistPresets.filter(p => backupSelectedIds.value.has(p.id));
  if (!targets.length) {
    toastr.info('请至少勾选一条要导出的画师串', '画师串备份');
    return;
  }
  backupExporting.value = true;
  try {
    const zipBytes = await buildArtistBackupZip(
      targets,
      ensureQuickVibeGroups(),
      settings.nai.vibes,
    );
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `柏宝绘_画师串备份_${stamp}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    backupExportModalOpen.value = false;
    toastr.success(`已导出 ${targets.length} 条画师串（含预览图）`, '画师串备份');
  } catch (error) {
    toastr.error(errorMessage(error), '画师串导出失败');
  } finally {
    backupExporting.value = false;
  }
}

async function onBackupImportFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || backupImporting.value) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseArtistBackupZip(bytes, settings.nai.artistPresets);
    if (!parsed.manifest.artists.length) {
      toastr.info('备份包内没有画师串条目', '画师串备份');
      return;
    }
    const existingNames = new Set(settings.nai.artistPresets.map(p => p.name.trim()).filter(Boolean));
    backupParsed.value = parsed;
    backupImportItems.value = parsed.manifest.artists.map((entry, idx) => {
      const name = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : `画师串 ${idx + 1}`;
      const hasPreview = Boolean(entry.previewFile && parsed.previews.has(entry.previewFile));
      return {
        key: String(idx),
        name,
        badge: hasPreview ? '含预览图' : undefined,
        conflict: existingNames.has(name),
        defaultChecked: true,
      };
    });
    backupImportModalOpen.value = true;
  } catch (error) {
    toastr.error(errorMessage(error), '读取画师串备份失败');
  }
}

async function confirmBackupImportModal(payload: {
  selectedKeys: Set<string>;
  mode: BackupImportMode;
  duplicateStrategy: ArtistDuplicateStrategy;
}) {
  const parsed = backupParsed.value;
  if (!parsed) return;
  const selectedIndices = new Set<number>();
  for (const k of payload.selectedKeys) {
    const idx = Number(k);
    if (Number.isInteger(idx)) selectedIndices.add(idx);
  }
  await executeBackupImport(parsed, payload.duplicateStrategy, payload.mode, selectedIndices);
}

async function executeBackupImport(
  parsed: ParsedArtistBackup,
  strategy: ArtistDuplicateStrategy,
  mode: BackupImportMode = 'merge',
  selectedIndices?: ReadonlySet<number>,
) {
  if (backupImporting.value) return;
  backupImporting.value = true;
  try {
    const dp = ensureDirectorPresets();
    const summary = await applyArtistBackupImport(
      parsed,
      strategy,
      settings.nai.artistPresets,
      ensureArtistTags(),
      ensureQuickVibeGroups(),
      settings.nai.vibes,
      id => isValidDirectorModeId(dp, id),
      { mode, selectedIndices },
    );
    backupImportModalOpen.value = false;
    backupParsed.value = null;
    const parts: string[] = [];
    if (summary.imported) parts.push(`新增 ${summary.imported} 条`);
    if (summary.overwritten) parts.push(`覆盖更新 ${summary.overwritten} 条`);
    if (summary.skipped) parts.push(`跳过同名 ${summary.skipped} 条`);
    if (summary.previewUploaded) parts.push(`还原预览图 ${summary.previewUploaded} 张`);
    if (summary.previewFailed) parts.push(`预览图上传失败 ${summary.previewFailed} 张`);
    toastr.success(parts.join('，') || '导入完成', '画师串备份');
  } catch (error) {
    toastr.error(errorMessage(error), '画师串导入失败');
  } finally {
    backupImporting.value = false;
  }
}
</script>

<template>
  <div class="panel">
    <div class="bbi-sections">
      <Collapsible title="出图方案">
        <!-- 一套方案 = 接入点 + 模型 + 画风 + 采样;点行整套切换,点 ✎ 才弹出它的全部设置 -->
        <div class="grp" role="radiogroup" aria-label="出图方案">
          <div
            v-for="p in settings.nai.plans"
            :key="p.id"
            class="grp-item plan-item"
            :class="{ 'is-on': p.id === active.id }"
          >
            <button
              class="item-main"
              type="button"
              role="radio"
              :aria-checked="p.id === active.id"
              :title="p.id === active.id ? '当前出图用的方案' : '改用这套方案出图'"
              @click="switchTo(p)"
            >
              <span class="plan-radio" aria-hidden="true"></span>
              <span class="item-name">{{ p.name || '未命名方案' }}</span>
            </button>
            <span class="item-ops">
              <button class="icon-btn" type="button" title="编辑这套方案" aria-label="编辑这套方案" @click="openPlan(p)">
                <Icon name="edit" :size="14" />
              </button>
              <button class="icon-btn" type="button" title="复制这套方案" aria-label="复制这套方案" @click="duplicatePlan(p)">
                <Icon name="copy" :size="14" />
              </button>
              <button
                class="icon-btn is-danger"
                type="button"
                :disabled="!canRemove"
                :title="canRemove ? '删除这套方案' : '至少要保留一套方案'"
                aria-label="删除这套方案"
                @click="askRemovePlan(p)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </div>
        </div>
        <div class="list-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="addPlan">
            <Icon name="plus" :size="12" />
            新建方案
          </button>
          <span class="list-foot-spacer"></span>
          <NaiQuotaBadge :endpoint="activeEndpoint" />
          <button
            class="quiet-btn"
            type="button"
            :disabled="testing"
            title="测试当前方案所用的接入点"
            @click="onTestConnection"
          >
            <Icon name="plug" :size="13" />
            {{ testing ? '连接中…' : '测试连接' }}
          </button>
          <span v-if="inUse" class="in-use"><Icon name="check" :size="13" /> 正在用 NovelAI 出图</span>
          <button
            v-else
            class="bbi-btn bbi-btn-sm bbi-btn-primary"
            type="button"
            title="tag 书写规范会切到 NAI"
            @click="settings.defaultBackend = 'nai'"
          >
            用 NovelAI 出图
          </button>
        </div>
      </Collapsible>

      <Collapsible title="其他方案配置区" :open="false">
        <div class="ref-hub-tabs other-plan-tabs" role="tablist" aria-label="其他方案用途切换">
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': otherPlanTab === 'quickReroll' }"
            type="button"
            role="tab"
            :aria-selected="otherPlanTab === 'quickReroll'"
            @click="otherPlanTab = 'quickReroll'"
          >
            快捷重Roll<span v-if="activeQuickReroll" class="other-plan-dot" aria-hidden="true"></span>
          </button>
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': otherPlanTab === 'bonus' }"
            type="button"
            role="tab"
            :aria-selected="otherPlanTab === 'bonus'"
            @click="otherPlanTab = 'bonus'"
          >
            画集特典盲盒<span v-if="activeBonusPlan" class="other-plan-dot" aria-hidden="true"></span>
          </button>
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': otherPlanTab === 'propCard' }"
            type="button"
            role="tab"
            :aria-selected="otherPlanTab === 'propCard'"
            @click="otherPlanTab = 'propCard'"
          >
            剧情道具卡<span v-if="activePropCardPlan" class="other-plan-dot" aria-hidden="true"></span>
          </button>
        </div>

        <p class="bbi-field-hint vibe-hint">
          {{ currentOtherMeta.descHint }}
        </p>

        <div
          v-if="currentOtherPlans.length"
          class="grp"
          role="radiogroup"
          :aria-label="currentOtherMeta.groupLabel"
        >
          <div
            v-for="p in currentOtherPlans"
            :key="p.id"
            class="grp-item plan-item"
            :class="{ 'is-on': currentActiveOtherPlan?.id === p.id }"
          >
            <button
              class="item-main"
              type="button"
              role="radio"
              :aria-checked="currentActiveOtherPlan?.id === p.id"
              :title="
                currentActiveOtherPlan?.id === p.id
                  ? `当前生效的${currentOtherMeta.groupLabel}`
                  : `切换为这套${currentOtherMeta.groupLabel}`
              "
              @click="switchOtherPlanTo(otherPlanTab, p)"
            >
              <span class="plan-radio" aria-hidden="true"></span>
              <span class="item-name">{{ p.name || currentOtherMeta.unnamed }}</span>
            </button>
            <span class="item-ops">
              <button
                class="icon-btn"
                type="button"
                :title="`编辑这套${currentOtherMeta.groupLabel}`"
                :aria-label="`编辑这套${currentOtherMeta.groupLabel}`"
                @click="openPlan(p)"
              >
                <Icon name="edit" :size="14" />
              </button>
              <button
                class="icon-btn"
                type="button"
                :title="`复制这套${currentOtherMeta.groupLabel}`"
                :aria-label="`复制这套${currentOtherMeta.groupLabel}`"
                @click="duplicateOtherPlan(otherPlanTab, p)"
              >
                <Icon name="copy" :size="14" />
              </button>
              <button
                class="icon-btn is-danger"
                type="button"
                :title="`删除这套${currentOtherMeta.groupLabel}`"
                :aria-label="`删除这套${currentOtherMeta.groupLabel}`"
                @click="askRemoveOtherPlan(otherPlanTab, p)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </div>
        </div>
        <p v-else class="bbi-field-hint">
          {{ currentOtherMeta.emptyHint }}
        </p>
        <div class="list-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="addOtherPlan(otherPlanTab)">
            <Icon name="plus" :size="12" />
            新建方案
          </button>
          <span class="list-foot-spacer"></span>
          <button
            v-if="currentActiveOtherPlan"
            class="quiet-btn"
            type="button"
            :title="currentOtherMeta.disableBtnTitle"
            @click="switchOtherPlanTo(otherPlanTab, null)"
          >
            {{ currentOtherMeta.disableBtnLabel }}
          </button>
          <span v-else-if="currentOtherPlans.length" class="bbi-field-hint" style="margin: 0">
            {{ currentOtherMeta.disabledHint }}
          </span>
        </div>
      </Collapsible>

      <Collapsible title="接入点" :open="false">
        <!-- 只列名字,点行进弹窗编辑(与副 API 渠道同款) -->
        <div class="grp">
          <div v-for="ep in settings.nai.endpoints" :key="ep.id" class="grp-item ep-item">
            <button class="item-main" type="button" title="编辑这个接入点" @click="openEndpoint(ep)">
              <span class="item-name">{{ ep.name || '未命名接入点' }}</span>
              <NaiQuotaBadge :endpoint="ep" compact />
              <Icon name="chevron" class="ep-chevron" :size="14" />
            </button>
          </div>
        </div>
        <div class="list-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="addEndpoint">
            <Icon name="plus" :size="12" />
            添加接入点
          </button>
        </div>
      </Collapsible>

      <Collapsible title="画师串库" :open="false">
        <NaiArtistLibrary />
      </Collapsible>

      <Collapsible title="精准参考 · 底图 · Vibe" :open="false">
        <div class="ref-hub-tabs" role="tablist" aria-label="精准参考、底图与 Vibe">
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': refHubTab === 'precise' }"
            type="button"
            role="tab"
            :aria-selected="refHubTab === 'precise'"
            @click="refHubTab = 'precise'"
          >
            精准参考
          </button>
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': refHubTab === 'img2img' }"
            type="button"
            role="tab"
            :aria-selected="refHubTab === 'img2img'"
            @click="refHubTab = 'img2img'"
          >
            图生图底图
          </button>
          <button
            class="ref-hub-tab"
            :class="{ 'is-on': refHubTab === 'vibe' }"
            type="button"
            role="tab"
            :aria-selected="refHubTab === 'vibe'"
            @click="refHubTab = 'vibe'"
          >
            Vibe 与快捷组
          </button>
        </div>

        <NaiRefAssetsPanel v-if="refHubTab === 'precise'" kind="precise" />
        <NaiRefAssetsPanel v-else-if="refHubTab === 'img2img'" kind="img2img" />

        <template v-else>
        <p v-if="vibesSupported" class="bbi-field-hint vibe-hint">
          上传参考图,生成时叠加其风格/氛围;编码按当前方案「{{ active.name }}」的模型进行,会消耗一次接口调用。
          这里的勾选作用于当前方案,别的方案在它的编辑窗里勾。
        </p>
        <p v-else class="bbi-field-hint vibe-hint">
          当前方案用的是 NAI 5,官方暂不支持 Vibe:勾选会保留,但出图时跳过;编码要先切到 4.5 方案。
        </p>

        <div class="vibe-actions">
          <button
            class="bbi-btn"
            type="button"
            :disabled="vibeEncoding || !vibesSupported"
            @click="vibeFileInput?.click()"
          >
            <Icon name="plus" />
            {{ vibeEncoding ? '编码中…' : '上传图片编码' }}
          </button>
          <button class="bbi-btn" type="button" @click="vibeImportInput?.click()">
            <Icon name="download" />
            导入 .naiv4vibe
          </button>
          <input ref="vibeFileInput" type="file" accept="image/*" hidden @change="onVibeFileChange" />
          <input ref="vibeImportInput" type="file" accept=".naiv4vibe" hidden @change="onVibeImportChange" />
        </div>

        <p v-if="!settings.nai.vibes.length" class="bbi-field-hint">还没有 vibe;上传一张参考图开始。</p>

        <template v-else>
          <div class="vibe-toolbar">
            <input
              class="bbi-input vibe-search"
              type="search"
              v-model="vibeSearch"
              placeholder="搜索名称或分组…"
              spellcheck="false"
              aria-label="搜索 Vibe"
            />
            <span class="vibe-count">
              共 {{ settings.nai.vibes.length }} 个 · 当前方案叠加 {{ enabledCount }}
            </span>
            <button
              v-if="prefixGroupPlans.length"
              class="bbi-btn bbi-btn-sm"
              type="button"
              title="旧版迁移把组名拼进了名字,点此还原成真正的分组"
              @click="applyPrefixGroups"
            >
              <Icon name="checklist" :size="12" />
              按名称整理分组({{ prefixGroupPlans.length }})
            </button>
          </div>

          <p v-if="!matchedCount" class="bbi-field-hint">没有匹配「{{ vibeSearch }}」的 Vibe。</p>

          <div v-for="group in vibeGroups" :key="group.key" class="vibe-group">
            <div class="vibe-group-head">
              <button
                class="vibe-group-toggle"
                type="button"
                :aria-expanded="!isGroupCollapsed(group.key)"
                @click="toggleGroup(group.key)"
              >
                <Icon
                  name="chevron"
                  :size="14"
                  class="vibe-group-chevron"
                  :class="{ 'is-collapsed': isGroupCollapsed(group.key) }"
                />
                <span class="vibe-group-name">{{ group.label }}</span>
                <span class="vibe-group-meta">
                  {{ groupEnabledCount(group) }}/{{ group.all.length }}
                  <template v-if="group.items.length !== group.all.length">
                    · 显示 {{ group.items.length }}
                  </template>
                </span>
                <span v-if="groupActive(group)" class="bbi-prompt-state vibe-group-active">
                  生效中
                </span>
              </button>
              <span class="vibe-group-ops">
                <button
                  class="bbi-btn bbi-btn-sm bbi-btn-primary"
                  type="button"
                  title="当前方案只叠加这一组:关掉组外全部勾选,开启本组"
                  @click="soloGroup(group)"
                >
                  只开这组
                </button>
                <button
                  class="bbi-btn bbi-btn-sm"
                  type="button"
                  title="开启本组,不影响其它组(用来叠加多组)"
                  @click="setGroupEnabled(group, true)"
                >
                  全开
                </button>
                <button
                  class="bbi-btn bbi-btn-sm"
                  type="button"
                  title="关闭本组"
                  @click="setGroupEnabled(group, false)"
                >
                  全关
                </button>
                <button
                  v-if="group.name"
                  class="bbi-icon-mini"
                  type="button"
                  title="重命名分组"
                  aria-label="重命名分组"
                  @click="renameGroup(group)"
                >
                  <Icon name="edit" :size="12" />
                </button>
                <button
                  v-if="group.name"
                  class="bbi-icon-mini"
                  type="button"
                  title="解散分组(只取消归类,不删除 Vibe)"
                  aria-label="解散分组"
                  @click="dissolveGroup(group)"
                >
                  <Icon name="close" :size="12" />
                </button>
              </span>
            </div>

            <div v-show="!isGroupCollapsed(group.key)" class="vibe-group-body">
              <div v-for="vibe in group.items" :key="vibe.id" class="vibe-item">
                <img
                  v-if="vibe.thumbnailPath"
                  class="vibe-thumb"
                  :src="vibe.thumbnailPath"
                  :alt="vibe.name"
                  loading="lazy"
                  decoding="async"
                />
                <div v-else class="vibe-thumb vibe-thumb--empty"><Icon name="generate" /></div>
                <div class="vibe-main">
                  <div class="vibe-head">
                    <input class="bbi-input vibe-name" type="text" v-model="vibe.name" spellcheck="false" />
                    <label class="vibe-enable" title="当前方案出图时叠加此 vibe">
                      <input
                        type="checkbox"
                        class="bbi-checkbox"
                        :checked="activeVibeIds.has(vibe.id)"
                        @change="setPlanVibe(active, vibe.id, ($event.target as HTMLInputElement).checked)"
                      />
                      叠加
                    </label>
                  </div>
                  <div class="vibe-strength">
                    <span class="vibe-strength-label">强度</span>
                    <input
                      class="bbi-range"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      :value="vibe.strength"
                      aria-label="强度"
                      @input="setVibeStrength(vibe, ($event.target as HTMLInputElement).value)"
                    />
                    <input
                      class="bbi-input vibe-strength-num"
                      type="number"
                      min="0"
                      max="1"
                      step="any"
                      :value="vibe.strength"
                      aria-label="强度数值"
                      @change="commitVibeStrength(vibe, $event)"
                    />
                  </div>
                  <div class="vibe-ops">
                    <select
                      class="bbi-input bbi-select vibe-group-select"
                      :value="groupKey(vibe.group)"
                      aria-label="所属分组"
                      @change="onGroupPick(vibe, ($event.target as HTMLSelectElement).value, $event.target as HTMLSelectElement)"
                    >
                      <option
                        v-for="opt in groupOptions"
                        :key="opt.value"
                        :value="opt.value"
                      >
                        {{ opt.label }}
                      </option>
                    </select>
                    <button
                      v-if="vibesSupported && !vibe.modelKeys.includes(currentVibeKey) && vibe.hasImage"
                      class="bbi-btn bbi-btn-sm"
                      type="button"
                      :disabled="vibeEncoding"
                      title="该 vibe 缺当前方案模型的编码,生成时会被跳过;点击补编码"
                      @click="reencodeVibe(vibe)"
                    >
                      <Icon name="refresh" :size="12" /> 补当前模型编码
                    </button>
                    <span
                      v-else-if="vibesSupported && !vibe.modelKeys.includes(currentVibeKey)"
                      class="vibe-missing"
                    >
                      缺当前模型编码且无原图,无法使用
                    </span>
                    <button
                      class="bbi-btn bbi-btn-sm"
                      type="button"
                      title="导出 .naiv4vibe"
                      @click="exportVibe(vibe)"
                    >
                      <Icon name="upload" :size="12" /> 导出
                    </button>
                    <button
                      class="bbi-btn bbi-btn-sm"
                      type="button"
                      title="从库里删除(所有方案的勾选一并移除)"
                      @click="removeVibe(vibe)"
                    >
                      <Icon name="trash" :size="12" /> 删除
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
        </template>
      </Collapsible>

      <Collapsible title="从智绘姬迁移" :open="false">
        <p class="bbi-field-hint vibe-hint">
          复制智绘姬(st-chatu8)的 vibe 到本库:只建副本、不改源数据,重复的自动跳过。
        </p>
        <p class="bbi-field-hint">
          <template v-if="!chatu8Detect.found">未检测到智绘姬（插件未安装或未启用）。</template>
          <template v-else-if="!chatu8Detect.total">智绘姬里没有找到 vibe。</template>
          <template v-else>
            检测到智绘姬有 {{ chatu8Detect.total }} 个 vibe（预设 {{ chatu8Detect.presets }} 个 / 组内
            {{ chatu8Detect.groups }} 个）。
          </template>
        </p>
        <div class="migrate-actions">
          <button
            class="bbi-btn"
            type="button"
            :disabled="migrating || !chatu8Detect.total"
            @click="migrateConfirmOpen = true"
          >
            <Icon name="download" />
            {{ migrating ? '迁移中…' : '迁移智绘姬的 vibe' }}
          </button>
        </div>
        <p v-if="migrateMsg" class="bbi-field-hint">{{ migrateMsg }}</p>

        <hr class="art-divider" />

        <!-- 提示词预设导入:与 vibe 同区同级;有没有新预设不在这里报,点开弹窗看预览 -->
        <p class="bbi-field-hint vibe-hint">
          提示词预设同理:前置固定正向 → 画师串，后置固定正向 / 固定负向 → 画师串的正/负面词（选中后自动生效）。
        </p>
        <p class="bbi-field-hint">
          <template v-if="!chatu8ArtistDetect.found">未检测到智绘姬（插件未安装或未启用）。</template>
          <template v-else-if="!chatu8ArtistDetect.total">智绘姬里没有找到提示词预设。</template>
          <template v-else>检测到智绘姬有 {{ chatu8ArtistDetect.total }} 个提示词预设。</template>
        </p>
        <div class="migrate-actions">
          <button
            class="bbi-btn"
            type="button"
            :disabled="!chatu8ArtistDetect.total"
            @click="openArtistImport"
          >
            <Icon name="download" />
            导入智绘姬的提示词预设
          </button>
        </div>
      </Collapsible>

      <Collapsible title="画师串备份" :open="false">
        <p class="bbi-field-hint vibe-hint">
          将自建画师串（含已上传预览图、标签、绑定采样参数与快捷 Vibe 组引用）打包为单个 .zip 备份包，方便跨设备迁移与分享。
        </p>
        <p class="bbi-field-hint">
          当前库中有 {{ settings.nai.artistPresets.length }} 条自建画师串。
        </p>
        <div class="migrate-actions backup-actions">
          <button
            class="bbi-btn"
            type="button"
            :disabled="!settings.nai.artistPresets.length || backupExporting"
            @click="openBackupExportModal"
          >
            <Icon name="upload" />
            {{ backupExporting ? '正在打包…' : '导出画师串备份 (.zip)' }}
          </button>
          <button
            class="bbi-btn"
            type="button"
            :disabled="backupImporting"
            @click="backupImportFileInput?.click()"
          >
            <Icon name="download" />
            {{ backupImporting ? '正在导入…' : '导入画师串备份 (.zip)' }}
          </button>
          <input
            ref="backupImportFileInput"
            type="file"
            accept=".zip,application/zip"
            hidden
            @change="onBackupImportFileChange"
          />
        </div>
      </Collapsible>
    </div>

    <ConfirmDialog
      v-model:open="deleteOpen"
      :title="pendingDelete ? DELETE_TITLES[pendingDelete.type] : ''"
      confirm-text="删除"
      confirm-icon="trash"
      tone="danger"
      top-layer
      @confirm="confirmDelete"
    >
      确定删除「{{ pendingDelete?.name }}」？删除后无法恢复。
    </ConfirmDialog>

    <!-- ===== 接入点编辑弹窗:改的是草稿,点「完成」才写回 ===== -->
    <ModalMask :open="!!epDraft" @close="closeEndpoint">
      <div v-if="epDraft" class="bbi-modal ep-modal" role="dialog" aria-modal="true" aria-label="编辑接入点">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">{{ epEditingId ? '编辑接入点' : '添加接入点' }}</span>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="closeEndpoint">
            <Icon name="close" />
          </button>
        </header>

        <label class="bbi-modal-field">
          <span class="bbi-modal-label">名称</span>
          <input
            v-model="epDraft.name"
            class="bbi-input"
            type="text"
            placeholder="名称"
            spellcheck="false"
            :readonly="epDraftOfficial"
          />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">地址</span>
          <input
            v-model="epDraft.url"
            class="bbi-input"
            type="text"
            :placeholder="NAI_OFFICIAL_URL"
            spellcheck="false"
            :readonly="epDraftOfficial"
          />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">API Key</span>
          <span class="ep-key-row">
            <input
              v-model="epDraft.key"
              class="bbi-input"
              :type="epKeyShown ? 'text' : 'password'"
              placeholder="nai-..."
              spellcheck="false"
              autocomplete="off"
            />
            <button
              class="bbi-icon-mini ep-key-eye"
              type="button"
              :title="epKeyShown ? '隐藏 Key' : '显示 Key'"
              :aria-label="epKeyShown ? '隐藏 Key' : '显示 Key'"
              :aria-pressed="epKeyShown"
              @click.prevent="epKeyShown = !epKeyShown"
            >
              <Icon :name="epKeyShown ? 'eye-off' : 'eye'" :size="14" />
            </button>
          </span>
        </label>
        <label class="ep-conc-row" title="并发高容易被限流(429),官方站建议 1">
          <span class="bbi-modal-label">同时出图数</span>
          <input
            v-model.number="epDraft.concurrency"
            class="bbi-input ep-conc"
            type="number"
            min="1"
            :max="NAI_CONCURRENCY_MAX"
          />
        </label>

        <footer class="bbi-modal-foot">
          <!-- 删除靠左、与「完成」拉开,降低误触;删不了时置灰并在 title 里说原因 -->
          <button
            class="bbi-btn bbi-btn-danger"
            type="button"
            :disabled="!!epRemoveBlock"
            :title="epRemoveBlock || '删除这个接入点'"
            @click="askRemoveEndpoint"
          >
            <Icon name="trash" :size="13" /> 删除
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" :disabled="testingEndpoint" @click="onTestEndpoint">
            <Icon :name="testingEndpoint ? 'refresh' : 'plug'" :size="13" /> {{ testingEndpoint ? '连接中…' : '测试' }}
          </button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="confirmEndpoint">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 方案编辑弹窗:按「来源 / 画风 / Vibe / 画面 / 采样」分组,改动即时生效 ===== -->
    <ModalMask :open="planOpen" @close="closePlan">
      <div v-if="planOpen" class="bbi-modal plan-modal" role="dialog" aria-modal="true" :aria-label="editingPlanModalTitle">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">{{ editingPlanModalTitle }}</span>
          <button class="bbi-icon-mini" type="button" title="关闭" aria-label="关闭" @click="closePlan">
            <Icon name="close" />
          </button>
        </header>

        <input
          v-model="plan.name"
          class="bbi-input plan-name-input"
          type="text"
          placeholder="方案名称"
          spellcheck="false"
          aria-label="方案名称"
        />

        <section class="grp-sec">
          <div class="grp-cap">来源</div>
          <div class="grp">
            <div class="grp-row">
              <span class="grp-label">接入点</span>
              <BbiSelect
                class="grp-ctl-w"
                v-model="planEndpointId"
                :options="endpointOptions"
                aria-label="方案使用的接入点"
              />
            </div>
            <div class="grp-row">
              <span class="grp-label">模型</span>
              <BbiSelect class="grp-ctl-w" v-model="planModel" :options="NAI_MODELS" aria-label="NAI 模型" />
            </div>
          </div>
          <p class="grp-foot">接入点的地址与 Key 在面板的「接入点」里管理。</p>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">画风</div>
          <div class="grp">
            <div class="grp-row">
              <span class="grp-label">画师串</span>
              <span class="grp-ctl">
                <button
                  class="art-trigger grp-ctl-w"
                  type="button"
                  aria-haspopup="dialog"
                  :title="planIsRandomArtist ? '每次生图从全库随机抽选画师串' : planArtist ? planArtist.prompt : '挑选画师串'"
                  @click="artistPickerOpen = true"
                >
                  <Icon v-if="planIsRandomArtist" name="shuffle" class="art-trigger-icon" :size="14" />
                  <img
                    v-else-if="planArtist?.previewPath"
                    class="art-trigger-thumb"
                    :src="artistPreviewSrc(planArtist)"
                    alt=""
                    decoding="async"
                  />
                  <span class="art-trigger-name" :class="{ 'is-none': !planArtist && !planIsRandomArtist }">
                    {{ planIsRandomArtist ? '随机画师串' : planArtist ? planArtist.name || '未命名画师串' : '不使用' }}
                  </span>
                  <span v-if="planIsRandomArtist" class="art-trigger-tag">全库随机</span>
                  <span v-else-if="planArtistBuiltin" class="art-trigger-tag">内置</span>
                  <Icon name="chevron" class="ep-chevron" :size="14" />
                </button>
              </span>
            </div>
            <div v-if="planIsRandomArtist" class="grp-row is-stack">
              <span class="grp-note">
                每次生图从全库随机抽选画师串（含连续避重）。质量词、负面词及已绑定的参数 / 快捷 Vibe 优先跟随原串，未绑定参数的画师串沿用下方方案设置；随机抽到 NAI 4.5 模型时自动关闭发送自然语言（防超 token），其他模型跟随下方开关。
              </span>
            </div>
            <div v-if="planArtist && !planArtistBuiltin" class="grp-row">
              <span class="grp-label">参数绑定</span>
              <span class="grp-ctl">
                <button type="button" class="bbi-btn bbi-btn-sm artist-bind-btn" @click="planArtist.boundParams = captureNaiParams(plan)">绑定当前参数到画师串({{ planArtist.boundParams ? '已绑定' : '未绑定' }})</button>
              </span>
            </div>
            <div v-if="planArtist && !planArtistBuiltin" class="grp-row">
              <span class="grp-label">
                绑定模式
                <small class="grp-sub">选中该画师串时顶栏导演模式自动跟随切换</small>
              </span>
              <BbiSelect
                class="grp-ctl-w"
                v-model="planArtistBoundMode"
                :options="artistBoundModeOptions"
                aria-label="画师串绑定导演模式"
              />
            </div>
            <div v-if="planArtist" class="grp-row is-stack">
              <span class="grp-note">
                <template v-if="planArtistBuiltin">内置画师串随插件更新,不可直接改;到画师串库里复制一条再改。</template>
                <template v-else-if="artistSharedWith.length">
                  拼在提示词最前面。{{ planNames(artistSharedWith) }}也在用这条,改动会一起生效。
                </template>
                <template v-else>拼在提示词最前面。</template>
              </span>
              <BbiTextarea
                v-model="planArtist.prompt"
                class="grp-textarea"
                :rows="2"
                :max-rows="8"
                mono
                :readonly="planArtistBuiltin"
                placeholder="artist:xxx, artist:yyy"
              />
            </div>
            <div class="grp-row is-stack">
              <span class="words-head">
                <span class="grp-label">正面质量词</span>
                <span class="bbi-prompt-state" :class="{ 'is-custom': isCustomWords('quality') }">
                  {{ isCustomWords('quality') ? '画师串' : '官方' }}
                </span>
                <template v-if="planArtist && !planArtistBuiltin">
                  <span class="list-foot-spacer"></span>
                  <button
                    v-if="isCustomWords('quality')"
                    class="quiet-btn"
                    type="button"
                    title="清空当前画师串的质量词,改回跟随模型官方词"
                    @click="resetWords('quality')"
                  >
                    <Icon name="refresh" :size="13" /> 恢复官方
                  </button>
                  <button v-else class="quiet-btn" type="button" @click="fillOfficialWords('quality')">
                    <Icon name="edit" :size="13" /> 在官方词上改
                  </button>
                </template>
              </span>
              <BbiTextarea
                v-if="planArtist"
                v-model="planArtist.quality"
                class="grp-textarea"
                :rows="2"
                :max-rows="8"
                mono
                :readonly="planArtistBuiltin"
                :placeholder="officialQuality"
              />
              <BbiTextarea
                v-else
                :model-value="officialQuality"
                class="grp-textarea"
                :rows="2"
                :max-rows="8"
                mono
                readonly
              />
            </div>
            <div v-if="planFixed" class="grp-row is-stack">
              <span class="words-head">
                <span class="grp-label">负面提示词</span>
                <span class="bbi-prompt-state">官方固定</span>
              </span>
              <BbiTextarea
                :model-value="officialNegative"
                class="grp-textarea"
                :rows="3"
                :max-rows="10"
                mono
                readonly
              />
            </div>
            <div v-else class="grp-row is-stack">
              <span class="words-head">
                <span class="grp-label">负面提示词</span>
                <span class="bbi-prompt-state" :class="{ 'is-custom': isCustomWords('negative') }">
                  {{ isCustomWords('negative') ? '画师串' : '官方' }}
                </span>
                <template v-if="planArtist && !planArtistBuiltin">
                  <span class="list-foot-spacer"></span>
                  <button
                    v-if="isCustomWords('negative')"
                    class="quiet-btn"
                    type="button"
                    title="清空当前画师串的负面词,改回跟随模型官方词"
                    @click="resetWords('negative')"
                  >
                    <Icon name="refresh" :size="13" /> 恢复官方
                  </button>
                  <button v-else class="quiet-btn" type="button" @click="fillOfficialWords('negative')">
                    <Icon name="edit" :size="13" /> 在官方词上改
                  </button>
                </template>
              </span>
              <BbiTextarea
                v-if="planArtist"
                v-model="planArtist.negative"
                class="grp-textarea"
                :rows="3"
                :max-rows="10"
                mono
                :readonly="planArtistBuiltin"
                :placeholder="officialNegative"
              />
              <BbiTextarea
                v-else
                :model-value="officialNegative"
                class="grp-textarea"
                :rows="3"
                :max-rows="10"
                mono
                readonly
              />
            </div>
          </div>
          <p class="grp-foot">
            顺序:画师串 → 画面 tag → 质量词。正/负面词随当前画师串切换,两栏分别留空时使用当前模型的官方词(灰字就是实际生效的内容)。
          </p>
          <p v-if="planArtist && !planArtistBuiltin" class="grp-foot">
            这里改的是画师串本身;在「画师串库」里也能编辑,共用这条的其它方案会一起生效。
          </p>
          <p v-if="planFixed" class="grp-foot">
            Medium 档的负面词由官方固定,不能自定义,上面显示的就是实际发出去的内容;画师串里自填过的负面词仍保留着,换回其它模型照常生效。
          </p>
          <p v-if="planArtist && isNai5(plan.model)" class="grp-foot is-warn">
            NAI 5 对画师串的响应与 4.5 差异很大,旧画师串直接套用效果可能跑偏,建议重新调试。
          </p>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">
            Vibe
            <span class="grp-cap-tools">
              <span class="cap-count">已选 {{ planVibeCount }} 张</span>
            </span>
          </div>
          <div class="grp">
            <label class="grp-row is-clickable">
              <span class="grp-label">
                强度归一化
                <small class="grp-sub">多张 vibe 强度总和超过 1 时按比例压回 1</small>
              </span>
              <input v-model="plan.normalizeRefStrength" type="checkbox" class="bbi-checkbox" />
            </label>
            <div v-if="!settings.nai.vibes.length" class="grp-row">
              <span class="grp-note">Vibe 库是空的;在面板的「Vibe 库」里上传或导入。</span>
            </div>
            <template v-else>
              <div class="grp-row">
                <input
                  v-model="planVibeSearch"
                  class="bbi-input pv-search"
                  type="search"
                  placeholder="搜索名称或分组…"
                  spellcheck="false"
                  aria-label="搜索 Vibe"
                />
              </div>

              <!-- 折叠栏 1：快捷 Vibe 组（自定义多 Vibe + 独立数值组，可绑定到画师串，不影响 Vibe 库） -->
              <div class="pv-fold">
                <div class="pv-fold-head">
                  <button
                    class="pv-fold-toggle"
                    type="button"
                    :aria-expanded="planQuickGroupOpen"
                    @click="planQuickGroupOpen = !planQuickGroupOpen"
                  >
                    <Icon
                      name="chevron"
                      :size="13"
                      class="vibe-group-chevron"
                      :class="{ 'is-collapsed': !planQuickGroupOpen }"
                    />
                    <span class="pv-fold-title">快捷 Vibe 组</span>
                    <span class="pv-fold-count">{{ quickGroups.length }} 组</span>
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm"
                    type="button"
                    title="新建自定义快捷 Vibe 组"
                    @click="openCreateQuickGroup(false); planQuickGroupOpen = true"
                  >
                    <Icon name="plus" :size="11" /> 新建组
                  </button>
                  <button
                    v-if="planVibeCount > 0"
                    class="quiet-btn"
                    type="button"
                    title="将当前方案已选的 Vibe 与数值存为快捷组"
                    @click="openCreateQuickGroup(true); planQuickGroupOpen = true"
                  >
                    存当前为组
                  </button>
                </div>

                <div v-show="planQuickGroupOpen" class="pv-fold-body">
                  <div v-if="!filteredQuickGroups.length" class="grp-row">
                    <span class="grp-note">
                      {{ quickGroups.length ? `没有匹配「${planVibeSearch}」的快捷组。` : '还没有快捷 Vibe 组；点右上「新建组」搭配多张 Vibe 并单独设定数值（不影响 Vibe 库）。' }}
                    </span>
                  </div>
                  <div v-else class="qg-list">
                    <div
                      v-for="g in filteredQuickGroups"
                      :key="g.id"
                      class="qg-row"
                      :class="{ 'is-active': isQuickGroupActiveInPlan(g) }"
                    >
                      <div class="qg-info">
                        <span class="qg-title">
                          {{ g.name }}
                          <span v-if="isQuickGroupActiveInPlan(g)" class="bbi-prompt-state is-custom">当前生效</span>
                          <span
                            v-if="planArtist && !planArtistBuiltin && planArtist.boundQuickVibeGroupId === g.id"
                            class="bbi-prompt-state"
                          >
                            已绑当前画师串
                          </span>
                        </span>
                        <small class="grp-sub">
                          {{ g.items.length }} 张 Vibe<template v-if="g.items.length">
                            ·
                            {{
                              g.items
                                .map(it => {
                                  const vb = qgVibeMap.get(it.vibeId);
                                  if (!vb) return '';
                                  const s = typeof it.strength === 'number' ? it.strength : vb.strength;
                                  return `${vb.name}(${s})`;
                                })
                                .filter(Boolean)
                                .join('、')
                            }}
                          </template>
                        </small>
                      </div>
                      <div class="qg-ops">
                        <button
                          class="bbi-btn bbi-btn-sm bbi-btn-primary"
                          type="button"
                          :disabled="!g.items.length"
                          title="将本组的 Vibe 与数值套用到当前方案"
                          @click="applyQuickGroup(g)"
                        >
                          套用
                        </button>
                        <button
                          class="bbi-btn bbi-btn-sm"
                          type="button"
                          :disabled="!isQuickGroupPartlyActiveInPlan(g)"
                          title="取消本组 Vibe 在当前方案中的勾选与对应独立数值"
                          @click="cancelQuickGroup(g)"
                        >
                          取消
                        </button>
                        <button
                          v-if="planArtist && !planArtistBuiltin"
                          class="bbi-btn bbi-btn-sm"
                          type="button"
                          :title="planArtist.boundQuickVibeGroupId === g.id ? '解除与当前画师串的绑定' : `绑定到画师串「${planArtist.name}」（切换该画师串时自动套用此组）`"
                          @click="toggleBindQuickGroupToArtist(g)"
                        >
                          {{ planArtist.boundQuickVibeGroupId === g.id ? '解绑画师串' : '绑画师串' }}
                        </button>
                        <button
                          class="bbi-icon-mini"
                          type="button"
                          title="编辑此快捷 Vibe 组"
                          aria-label="编辑快捷组"
                          @click="openEditQuickGroup(g)"
                        >
                          <Icon name="edit" :size="12" />
                        </button>
                        <button
                          class="bbi-icon-mini"
                          type="button"
                          title="删除此快捷 Vibe 组"
                          aria-label="删除快捷组"
                          @click="removeQuickGroup(g)"
                        >
                          <Icon name="trash" :size="12" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- 折叠栏 2：快捷 Vibe（原 Vibe 列表折叠，勾选框左侧带独立调节按钮） -->
              <div class="pv-fold">
                <div class="pv-fold-head">
                  <button
                    class="pv-fold-toggle"
                    type="button"
                    :aria-expanded="planQuickListOpen || !!planVibeSearch.trim()"
                    @click="planQuickListOpen = !planQuickListOpen"
                  >
                    <Icon
                      name="chevron"
                      :size="13"
                      class="vibe-group-chevron"
                      :class="{ 'is-collapsed': !(planQuickListOpen || !!planVibeSearch.trim()) }"
                    />
                    <span class="pv-fold-title">快捷 Vibe</span>
                    <span class="pv-fold-count">已勾 {{ planVibeCount }}/{{ settings.nai.vibes.length }}</span>
                  </button>
                  <button
                    class="bbi-btn bbi-btn-sm"
                    type="button"
                    :disabled="planVibeCount === 0"
                    title="取消当前方案已勾选的全部 Vibe"
                    @click="clearAllPlanVibes"
                  >
                    全关
                  </button>
                </div>

                <div v-show="planQuickListOpen || !!planVibeSearch.trim()" class="pv-list">
                  <div v-for="v in planVibeList" :key="v.id" class="pv-item-wrap">
                    <div class="grp-row pv-row">
                      <img
                        v-if="v.thumbnailPath"
                        class="pv-thumb"
                        :src="v.thumbnailPath"
                        :alt="v.name"
                        loading="lazy"
                        decoding="async"
                      />
                      <span v-else class="pv-thumb pv-thumb--empty"><Icon name="generate" :size="14" /></span>
                      <span class="pv-name" @click="setPlanVibe(plan, v.id, !plan.vibeIds.includes(v.id))">
                        {{ v.name }}
                        <small class="grp-sub">
                          <template v-if="v.group">{{ v.group }} · </template>强度 {{ effectivePlanVibeStrength(plan, v) }}<template v-if="hasPlanVibeOverride(plan, v.id)">（方案独立值，库 {{ v.strength }}）</template>
                        </small>
                      </span>
                      <span
                        v-if="planVibesSupported && !v.modelKeys.includes(planVibeKey)"
                        class="vibe-missing"
                        title="缺这个模型的编码,出图时会跳过;在 Vibe 库里补编码"
                      >
                        缺编码
                      </span>
                      <button
                        type="button"
                        class="bbi-icon-mini pv-tune-btn"
                        :class="{ 'is-on': tuningPlanVibeId === v.id || hasPlanVibeOverride(plan, v.id) }"
                        title="单独调节本方案中该 Vibe 的强度（不影响 Vibe 库）"
                        aria-label="单独调节强度"
                        @click.stop="toggleTunePlanVibe(v.id)"
                      >
                        <Icon name="settings" :size="13" />
                      </button>
                      <input
                        type="checkbox"
                        class="bbi-checkbox"
                        :checked="plan.vibeIds.includes(v.id)"
                        @change="setPlanVibe(plan, v.id, ($event.target as HTMLInputElement).checked)"
                      />
                    </div>

                    <!-- 单张 Vibe 方案级独立数值调节栏 -->
                    <div v-if="tuningPlanVibeId === v.id" class="pv-tune-bar">
                      <span class="vibe-strength-label">方案强度</span>
                      <input
                        class="bbi-range pv-tune-range"
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        :value="effectivePlanVibeStrength(plan, v)"
                        aria-label="方案内 Vibe 强度"
                        @input="setPlanVibeOverride(plan, v, ($event.target as HTMLInputElement).value)"
                      />
                      <input
                        class="bbi-input vibe-strength-num pv-tune-num"
                        type="number"
                        min="0"
                        max="1"
                        step="any"
                        :value="effectivePlanVibeStrength(plan, v)"
                        aria-label="方案内 Vibe 强度数值"
                        @change="commitPlanVibeOverride(plan, v, $event)"
                      />
                      <button
                        type="button"
                        class="bbi-icon-mini pv-reset-btn"
                        :disabled="!hasPlanVibeOverride(plan, v.id)"
                        :title="hasPlanVibeOverride(plan, v.id) ? `恢复跟随 Vibe 库数值 (${v.strength})` : `当前已跟随 Vibe 库数值 (${v.strength})`"
                        aria-label="恢复跟随库内数值"
                        @click="resetPlanVibeOverride(plan, v.id)"
                      >
                        <Icon name="refresh" :size="12" />
                      </button>
                    </div>
                  </div>
                  <div v-if="!planVibeList.length" class="grp-row">
                    <span class="grp-note">没有匹配「{{ planVibeSearch }}」的 Vibe。</span>
                  </div>
                </div>
              </div>
            </template>
          </div>
          <p v-if="!planVibesSupported" class="grp-foot is-warn">
            {{ modelLabel(plan.model) }} 官方暂不支持 Vibe:出图时整批跳过,勾选照样保留——切回 4.5,或官方日后开放,就会生效。
          </p>
          <p v-else class="grp-foot">
            未单独调节数值时自动实时抓取 Vibe 库内强度；在「快捷 Vibe 组」或调节按钮里改的值互不影响 Vibe 库原数值。多张强度总和超过 1 时按上方开关归一化。
          </p>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">画面</div>
          <div class="grp">
            <div class="grp-row">
              <span class="grp-label">画幅方向</span>
              <div
                class="bbi-segmented seg-sm"
                role="radiogroup"
                aria-label="画幅方向"
                title="正文里已记下的方向不会被改写,改回「自动」即恢复"
              >
                <button
                  v-for="opt in ORIENTATION_LOCKS"
                  :key="opt.value"
                  class="bbi-seg"
                  :class="{ 'is-on': plan.orientationLock === opt.value }"
                  type="button"
                  role="radio"
                  :aria-checked="plan.orientationLock === opt.value"
                  @click="plan.orientationLock = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <label class="grp-row">
              <span class="grp-label">竖屏尺寸</span>
              <input
                class="bbi-input grp-short"
                type="text"
                v-model="plan.portraitSize"
                list="nai-portrait-presets"
                placeholder="832×1216"
                spellcheck="false"
              />
            </label>
            <label class="grp-row">
              <span class="grp-label">横屏尺寸</span>
              <input
                class="bbi-input grp-short"
                type="text"
                v-model="plan.landscapeSize"
                list="nai-landscape-presets"
                placeholder="1216×832"
                spellcheck="false"
              />
            </label>
            <label class="grp-row is-clickable">
              <span class="grp-label">
                发送自然语言
                <small class="grp-sub">
                  始终生成并保留自然语言；此开关仅控制发送给 NAI 的 Base 与角色描述，不删除面板内容。
                </small>
              </span>
              <input v-model="plan.naturalLanguage" type="checkbox" class="bbi-checkbox" />
            </label>
          </div>
          <p class="grp-foot">「自动」由 AI 按画面定横竖;锁定后这套方案每张都按该方向出,AI 也按此构图。</p>
          <datalist id="nai-portrait-presets">
            <option value="832×1216">竖版</option>
            <option value="1024×1536">大竖版</option>
            <option value="1024×1024">方图</option>
          </datalist>
          <datalist id="nai-landscape-presets">
            <option value="1216×832">横版</option>
            <option value="1536×1024">大横版</option>
            <option value="1024×1024">方图</option>
          </datalist>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">采样</div>
          <div class="grp">
            <div class="grp-row">
              <span class="grp-label">采样器</span>
              <span v-if="planFixed" class="grp-note">官方固定 {{ planFixedSamplerLabel }}</span>
              <BbiSelect v-else class="grp-ctl-w" v-model="plan.sampler" :options="samplerOptions" aria-label="采样器" />
            </div>
            <div class="grp-row">
              <span class="grp-label">噪声表</span>
              <BbiSelect
                class="grp-ctl-w"
                v-model="plan.noiseSchedule"
                :options="NAI_NOISE_SCHEDULES"
                aria-label="噪声表"
              />
            </div>
            <div v-if="planFixed" class="grp-row">
              <span class="grp-label">步数</span>
              <span class="grp-note">官方固定 {{ planFixed.steps }}</span>
            </div>
            <label v-else class="grp-row">
              <span class="grp-label">步数</span>
              <input class="bbi-input grp-short" type="number" v-model.number="plan.steps" min="1" max="50" />
            </label>
            <label class="grp-row">
              <span class="grp-label">
                Scale
                <small class="grp-sub">提示词相关性</small>
              </span>
              <input
                class="bbi-input grp-short"
                type="number"
                v-model.number="plan.scale"
                min="0"
                max="35"
                step="0.1"
              />
            </label>
            <label v-if="!planFixed" class="grp-row">
              <span class="grp-label">
                Rescale
                <small class="grp-sub">相关性调整</small>
              </span>
              <input
                class="bbi-input grp-short"
                type="number"
                v-model.number="plan.cfgRescale"
                min="0"
                max="1"
                step="0.05"
              />
            </label>
            <label class="grp-row">
              <span class="grp-label">
                种子
                <small class="grp-sub">0 = 每次随机</small>
              </span>
              <input class="bbi-input grp-short" type="number" v-model.number="plan.seed" min="0" />
            </label>
            <label class="grp-row is-clickable">
              <span class="grp-label">
                Variety Boost
                <small class="grp-sub">画面多样性,按尺寸自动计算</small>
              </span>
              <input v-model="plan.varietyBoost" type="checkbox" class="bbi-checkbox" />
            </label>
          </div>
          <p v-if="planFixed" class="grp-foot">
            Medium 档是官方的省点数版本:采样器、步数固定,不支持 Rescale。想自己调,换回 NAI 5 Full。
          </p>
        </section>

        <footer class="bbi-modal-foot">
          <template v-if="editingOtherKind">
            <span v-if="activeOtherPlanOf(editingOtherKind)?.id === plan.id" class="plan-current">
              <Icon name="check" :size="13" /> 当前启用
            </span>
            <button v-else class="bbi-btn" type="button" @click="switchOtherPlanTo(editingOtherKind, plan)">
              设为当前启用
            </button>
          </template>
          <template v-else>
            <span v-if="plan.id === active.id" class="plan-current"><Icon name="check" :size="13" /> 当前方案</span>
            <button v-else class="bbi-btn" type="button" @click="switchTo(plan)">设为当前方案</button>
          </template>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closePlan">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- 只从方案弹窗里唤起,叠在它上面 -->
    <NaiArtistPicker v-model:open="artistPickerOpen" :plan-id="plan.id" />

    <ModalMask :open="migrateConfirmOpen" @close="migrateConfirmOpen = false">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="从智绘姬迁移">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">从智绘姬迁移 vibe</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="migrateConfirmOpen = false">
            <Icon name="close" />
          </button>
        </header>
        <p class="bbi-modal-label">
          将把智绘姬的 {{ chatu8Detect.total }} 个 vibe 复制到柏宝绘 Vibe
          库，只是创建副本，不会改动智绘姬的数据。内容相同的会自动跳过，重复迁移不会产生重复条目。
          迁移来的 vibe 不会自动叠加到任何方案，需要时在方案里勾选。
        </p>
        <p class="bbi-modal-label">
          注意：智绘姬未开「酒馆储存」时 vibe 存在浏览器本地存储里，只有本设备本浏览器读得到。
        </p>
        <footer class="bbi-modal-foot">
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="migrateConfirmOpen = false">取消</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="runMigrate">开始迁移</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 从智绘姬导入提示词预设:预览 + 确认(打开时算一次结果,纯函数不落盘) ===== -->
    <ModalMask :open="artistImportOpen" @close="artistImportOpen = false">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="从智绘姬导入提示词预设">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">从智绘姬导入提示词预设</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="artistImportOpen = false">
            <Icon name="close" />
          </button>
        </header>
        <p class="bbi-modal-label">
          把智绘姬的全部 {{ artistImportResult?.plans.length ?? 0 }} 个提示词预设复制到柏宝绘的画师串库，只建副本、不改动智绘姬的数据。
          映射：前置固定正向 → 画师串，后置固定正向 / 固定负向 → 画师串的自带正 / 负面词（负向前面自动拼上当前模型的官方基线）。
          选中导入的画师串后，它的正/负面词会一起生效；留空的字段使用当前模型官方词。
          同名条目会覆盖更新（之前导入过的可直接重新导入修复），内容完全相同的自动跳过。
        </p>
        <ul class="art-import-list">
          <li v-for="(item, i) in artistImportResult?.plans ?? []" :key="i" class="art-import-item">
            <div class="art-import-head">
              <span class="art-import-name" :title="item.source">{{ item.source || '(未命名)' }}</span>
              <span class="art-import-badge" :class="`is-${item.state}`">
                {{ item.state === 'import' ? '将导入' : item.state === 'overwrite' ? '将覆盖' : '已存在' }}
              </span>
              <span v-if="item.active" class="art-import-badge is-active">当前使用中</span>
            </div>
            <div class="art-import-fields">
              <code class="art-import-line" :title="item.prompt"
                ><span class="art-import-key">画师串</span>{{ item.prompt || '(空)' }}</code
              >
              <code class="art-import-line" :title="item.quality"
                ><span class="art-import-key">正向</span>{{ item.quality || '(空)' }}</code
              >
              <code class="art-import-line" :title="item.negative"
                ><span class="art-import-key">负向</span>{{ item.negative || '(空)' }}</code
              >
            </div>
          </li>
        </ul>
        <label v-if="chatu8ActiveRef" class="art-import-switch">
          <input type="checkbox" v-model="switchActiveArtist" />
          <span>
            导入后让当前方案「{{ active.name || '未命名方案' }}」改用智绘姬当前使用的预设
            <code>{{ chatu8ActiveRef.source }}</code>
            （连同它的正 / 负面词）
          </span>
        </label>
        <footer class="bbi-modal-foot">
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="artistImportOpen = false">取消</button>
          <button
            class="bbi-btn bbi-btn-primary"
            type="button"
            :disabled="!artistImportResult || artistImportResult.imported + artistImportResult.overwritten === 0"
            @click="runArtistImport"
          >
            {{ artistImportResult && artistImportResult.imported + artistImportResult.overwritten === 0 ? '全部相同' : '开始导入' }}
          </button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 快捷 Vibe 组编辑弹窗（叠在方案弹窗之上） ===== -->
    <ModalMask :open="qgModalOpen" top-layer @close="closeQuickGroupModal">
      <div
        v-if="qgModalOpen"
        class="bbi-modal qg-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="qgEditingId ? '编辑快捷 Vibe 组' : '新建快捷 Vibe 组'"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">{{ qgEditingId ? '编辑快捷 Vibe 组' : '新建快捷 Vibe 组' }}</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeQuickGroupModal">
            <Icon name="close" />
          </button>
        </header>

        <label class="bbi-modal-field">
          <span class="bbi-modal-label">组名称</span>
          <input
            v-model="qgDraftName"
            class="bbi-input"
            type="text"
            placeholder="例如：清冷光影组 / 厚涂角色组"
            spellcheck="false"
          />
        </label>

        <div class="bbi-modal-field">
          <span class="bbi-modal-label">
            勾选要组合的 Vibe 并调节组内数值（已选 {{ qgDraftItems.length }} 张，不影响 Vibe 库原值）
          </span>
          <input
            v-model="qgPickerSearch"
            class="bbi-input"
            type="search"
            placeholder="筛选 Vibe 库…"
            spellcheck="false"
          />
          <div class="qg-picker-list">
            <div v-for="v in qgFilteredVibes" :key="v.id" class="qg-picker-item">
              <label class="qg-picker-head">
                <input
                  type="checkbox"
                  class="bbi-checkbox"
                  :checked="qgDraftHas(v.id)"
                  @change="toggleQgDraftVibe(v, ($event.target as HTMLInputElement).checked)"
                />
                <img
                  v-if="v.thumbnailPath"
                  class="pv-thumb"
                  :src="v.thumbnailPath"
                  :alt="v.name"
                  loading="lazy"
                />
                <span v-else class="pv-thumb pv-thumb--empty"><Icon name="generate" :size="13" /></span>
                <span class="pv-name">
                  {{ v.name }}
                  <small class="grp-sub">
                    <template v-if="v.group">{{ v.group }} · </template>库默认强度 {{ v.strength }}
                  </small>
                </span>
              </label>
              <div v-if="qgDraftHas(v.id)" class="pv-tune-bar qg-item-tune">
                <span class="vibe-strength-label">组内强度</span>
                <input
                  class="bbi-range pv-tune-range"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  :value="qgItemEffectiveStrength(v)"
                  @input="setQgItemStrength(v, ($event.target as HTMLInputElement).value)"
                />
                <input
                  class="bbi-input vibe-strength-num pv-tune-num"
                  type="number"
                  min="0"
                  max="1"
                  step="any"
                  :value="qgItemEffectiveStrength(v)"
                  @change="commitQgItemStrength(v, $event)"
                />
                <button
                  type="button"
                  class="bbi-icon-mini pv-reset-btn"
                  :disabled="!qgItemHasCustomStrength(v.id)"
                  :title="qgItemHasCustomStrength(v.id) ? `恢复跟随 Vibe 库数值 (${v.strength})` : `当前已跟随 Vibe 库数值 (${v.strength})`"
                  aria-label="恢复跟随库内数值"
                  @click="resetQgItemStrength(v.id)"
                >
                  <Icon name="refresh" :size="12" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <footer class="bbi-modal-foot">
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="closeQuickGroupModal">取消</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="saveQuickGroup">保存快捷组</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 画师串备份导出弹窗（默认全选，可勾选部分或一键全部导出） ===== -->
    <ModalMask :open="backupExportModalOpen" @close="backupExportModalOpen = false">
      <div
        v-if="backupExportModalOpen"
        class="bbi-modal bk-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导出画师串备份"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">导出画师串备份 (.zip)</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="backupExportModalOpen = false">
            <Icon name="close" />
          </button>
        </header>

        <p class="bbi-field-hint vibe-hint">
          默认全选全部自建画师串，也可取消勾选不想导出的条目；已上传的预览图、标签、参数与快捷 Vibe 组引用将一并打入备份包。
        </p>

        <div class="bk-bar">
          <span class="bk-count">已选 {{ backupSelectedIds.size }} / {{ settings.nai.artistPresets.length }} 条</span>
          <button class="quiet-btn" type="button" @click="toggleBackupSelectAll">
            {{ allBackupSelected ? '取消全选' : '全选' }}
          </button>
        </div>

        <div class="bk-list">
          <label
            v-for="p in settings.nai.artistPresets"
            :key="p.id"
            class="bk-row"
          >
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="backupSelectedIds.has(p.id)"
              @change="toggleBackupItem(p.id)"
            />
            <img
              v-if="p.previewPath"
              class="pv-thumb"
              :src="artistPreviewSrc(p)"
              alt=""
              loading="lazy"
            />
            <span v-else class="pv-thumb pv-thumb--empty"><Icon name="palette" :size="13" /></span>
            <span class="pv-name">
              {{ p.name || '未命名画师串' }}
              <small class="grp-sub">
                <template v-if="p.tags?.length">[{{ p.tags.join(' / ') }}] </template>
                {{ p.previewPath ? '含预览图' : '无预览图' }}
              </small>
            </span>
          </label>
        </div>

        <footer class="bbi-modal-foot">
          <button
            class="bbi-btn"
            type="button"
            :disabled="backupExporting"
            @click="runBackupExport(true)"
          >
            全部导出 ({{ settings.nai.artistPresets.length }})
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="backupExportModalOpen = false">取消</button>
          <button
            class="bbi-btn bbi-btn-primary"
            type="button"
            :disabled="!backupSelectedIds.size || backupExporting"
            @click="runBackupExport(false)"
          >
            {{ backupExporting ? '打包中…' : `导出所选 (${backupSelectedIds.size})` }}
          </button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 画师串备份导入（统一支持增量合并 / 全量覆盖 / 同名策略 / 逐条勾选） ===== -->
    <BackupSelectModal
      :open="backupImportModalOpen"
      kind="import"
      title="导入画师串备份"
      hint="仅导入勾选的画师串与预览图，不改动出图方案与接入点设置。"
      replace-warning="将清空当前本地画师串库后再导入勾选项，出图方案与接口设置不受影响。"
      :items="backupImportItems"
      :busy="backupImporting"
      busy-text="正在导入…"
      @close="backupImportModalOpen = false"
      @confirm="confirmBackupImportModal"
    />
  </div>
</template>

<style scoped>
/* ==========================================================================
   分组列表:与 ComfyUIPanel 同一套排布语言(小标题 grp-cap + 白卡 grp + 卡内行 grp-row / grp-item)。
   scoped 不跨组件,故整套规则在这里补一份——两个面板读起来要是一个产品。
   ========================================================================== */
.grp {
  --ctl-w: 260px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  overflow: hidden;
}
.grp-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
}
.grp-cap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-height: 28px;
  padding: 0 2px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--bbi-ink-soft);
}
.grp-cap-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  letter-spacing: 0;
}
.cap-count {
  font-weight: 400;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}
.grp-foot {
  margin: 0 4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--bbi-ink-muted);
}
.grp-foot.is-warn {
  color: var(--bbi-warning);
}
.list-foot + .grp-foot {
  margin-top: 10px;
}

/* —— 设置行:左标签 / 右控件 —— */
.grp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 46px;
  padding: 7px 12px 7px 14px;
}
.grp-row + .grp-row,
.grp-item + .grp-item {
  border-top: 1px solid var(--bbi-line);
}
.grp-row.is-clickable {
  cursor: pointer;
}
.grp-row.is-stack {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 10px 12px 12px 14px;
}
.grp-label {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 13px;
  color: var(--bbi-ink);
  white-space: nowrap;
}
.grp-sub {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
  white-space: normal;
}
.grp-note {
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}
.artist-bind-btn {
  margin-left: auto;
  max-width: 100%;
  white-space: normal;
  text-align: center;
}
.grp-ctl {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
}
.grp .grp-ctl-w {
  width: var(--ctl-w);
  flex: 0 1 auto;
  min-width: 0;
}

/* —— 方案弹窗:画师串入口。外观对齐 BbiSelect 的触发器,有预览图时左侧多一枚 3:4 小图 —— */
.art-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 4px 10px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.art-trigger:hover {
  background: var(--bbi-surface-2);
}
.art-trigger:hover .ep-chevron {
  color: var(--bbi-accent);
}
.art-trigger:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 1px;
}
.art-trigger-icon {
  flex: none;
  color: var(--bbi-accent);
}
.art-trigger-thumb {
  flex: none;
  width: 24px;
  height: 32px;
  margin-left: -6px;
  border-radius: 3px;
  object-fit: cover;
  background: var(--bbi-surface-2);
}
.art-trigger-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.art-trigger-name.is-none {
  color: var(--bbi-ink-muted);
}
.art-trigger-tag {
  flex: none;
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
.grp :deep(.bbi-input) {
  padding-top: 6px;
  padding-bottom: 6px;
  line-height: 1.5;
}
.grp-short {
  width: 124px;
  flex: none;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.grp .grp-textarea {
  border-color: transparent;
  background: var(--bbi-surface-2);
}
.grp .grp-textarea:focus {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
/* 质量词 / 负面词的行头:标签 + 状态药丸 + 右侧一个动作 */
.words-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
}

.seg-sm {
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: var(--bbi-radius-sm);
}
.seg-sm .bbi-seg {
  padding: 4px 12px;
  font-size: 12.5px;
  border-radius: 6px;
}

/* —— 列表行:主体可点(选中),操作钮挂在行尾 —— */
.grp-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 8px;
}
.item-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 6px 10px 14px;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  text-align: left;
  cursor: pointer;
}
.item-main:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
  border-radius: var(--bbi-radius-sm);
}
.item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  transition: color var(--bbi-dur) var(--bbi-ease);
}
.item-main:hover .item-name {
  color: var(--bbi-accent);
}
.item-ops {
  display: flex;
  gap: 2px;
  flex: none;
}

/* 方案行:只有圆点 + 名字;圆点 = 当前出图用的那套 */
.plan-item .item-main {
  min-height: 46px;
}
.plan-item.is-on {
  background: linear-gradient(90deg, var(--bbi-accent-soft), transparent 70%);
}
.plan-radio {
  position: relative;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--bbi-line-strong);
  border-radius: 50%;
  transition: border-color var(--bbi-dur) var(--bbi-ease);
}
.item-main:hover .plan-radio,
.plan-item.is-on .plan-radio {
  border-color: var(--bbi-accent);
}
/* 不用 inset 简写:部分移动端 WebView 不认(同 base.css .bbi-overlay) */
.plan-item.is-on .plan-radio::after {
  content: '';
  position: absolute;
  top: 3px;
  right: 3px;
  bottom: 3px;
  left: 3px;
  border-radius: 50%;
  background: var(--bbi-accent);
}

/* 接入点行:只有名字,整行可点进弹窗;行尾小箭头提示「点开编辑」 */
.ep-item {
  padding-right: 0;
}
.ep-item .item-main {
  min-height: 44px;
  padding-right: 14px;
}
.ep-chevron {
  flex: none;
  margin-left: auto;
  color: var(--bbi-ink-muted);
  transform: rotate(-90deg);
  transition: color var(--bbi-dur) var(--bbi-ease);
}
.ep-item .item-main:hover .ep-chevron {
  color: var(--bbi-accent);
}

/* —— 接入点弹窗 —— */
.ep-modal {
  max-width: 440px;
}
.ep-modal .bbi-input[readonly] {
  color: var(--bbi-ink-soft);
}
.ep-key-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
.ep-key-row .bbi-input {
  flex: 1 1 auto;
  min-width: 0;
}
/* 拉伸到与输入框等高;选择器要压过文件末尾借来的 .bbi-icon-mini 基础规则(26px) */
.ep-key-row .ep-key-eye {
  width: 34px;
  height: auto;
}
.ep-conc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.ep-conc-row .bbi-modal-label {
  font-size: 13px;
  color: var(--bbi-ink);
}
.ep-conc {
  width: 88px;
}


.list-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.list-foot-spacer {
  flex: 1 1 auto;
}
.in-use,
.plan-current {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-accent);
  white-space: nowrap;
}

/* —— 按钮:图标钮(行尾操作)与文字钮(次要动作),都不带框 —— */
.icon-btn {
  flex: none;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.icon-btn:hover:not(:disabled) {
  color: var(--bbi-ink);
  background: var(--bbi-surface-2);
}
.icon-btn.is-danger:not(:disabled) {
  color: var(--bbi-danger);
}
.icon-btn.is-danger:not(:disabled):hover {
  background: var(--bbi-danger-soft);
}
.icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.icon-btn:focus-visible,
.quiet-btn:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
}
.quiet-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.quiet-btn:hover:not(:disabled) {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.quiet-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

/* —— 方案弹窗 —— */
.plan-modal {
  max-width: 600px;
  gap: 16px;
}
.plan-name-input {
  padding: 9px 12px;
  font-size: 14px;
  font-weight: 600;
}
/* 底栏钉在底部:弹窗内容长,滚到哪都能一键「完成」。负 margin 抵消 .bbi-modal 内边距(同 .bbi-modal-head) */
.plan-modal .bbi-modal-foot {
  position: sticky;
  bottom: -18px;
  z-index: 1;
  align-items: center;
  margin: 0 -18px -18px;
  padding: 12px 18px 18px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-bg);
}

/* 方案弹窗里的 vibe 勾选清单:库可能上百张,框定高度自己滚,不把下面的「画面 / 采样」推出视野 */
.pv-search {
  flex: 1 1 auto;
  min-width: 0;
}
.pv-list {
  max-height: 260px;
  overflow-y: auto;
  border-top: 1px solid var(--bbi-line);
}
.pv-row {
  justify-content: flex-start;
  gap: 10px;
  min-height: 0;
  padding: 6px 12px 6px 14px;
}
.pv-thumb {
  flex: none;
  width: 32px;
  height: 32px;
  object-fit: cover;
  border-radius: 5px;
}
.pv-thumb--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-muted);
}
.pv-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.pv-name .grp-sub {
  margin-top: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vibe-hint {
  margin-top: 0;
}
.art-divider {
  border: 0;
  border-top: 1px dashed var(--bbi-line);
  margin: 12px 0;
}

/* —— 从智绘姬迁移提示词预设 —— */
.art-import-list {
  list-style: none;
  margin: 10px 0 4px;
  padding: 0;
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.art-import-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 8px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}
.art-import-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.art-import-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
}
.art-import-fields {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.art-import-line {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.75;
}
.art-import-key {
  opacity: 0.55;
  margin-right: 6px;
}
.art-import-badge {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  white-space: nowrap;
}
.art-import-badge.is-skip {
  background: var(--bbi-line);
  color: var(--bbi-ink-muted);
}
.art-import-badge.is-overwrite {
  background: var(--bbi-warning-soft);
  color: var(--bbi-warning);
}
.art-import-badge.is-active {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}
.art-import-switch {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 13px;
  cursor: pointer;
}
.art-import-switch code {
  font-size: 12px;
  background: var(--bbi-surface-2);
  border-radius: 4px;
  padding: 0 4px;
}

.migrate-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* —— Vibe 库 —— */
.vibe-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.vibe-item {
  display: flex;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--bbi-border, rgba(127, 127, 127, 0.2));
}
.vibe-thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 6px;
  flex: 0 0 auto;
}
.vibe-thumb--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(127, 127, 127, 0.12);
  color: var(--bbi-ink-muted);
}
.vibe-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.vibe-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vibe-name {
  flex: 1 1 auto;
  min-width: 0;
  padding: 4px 8px;
  font-size: 13px;
}
.vibe-enable {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}
.vibe-strength {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vibe-strength-label {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}
.vibe-strength input[type='range'] {
  flex: 1 1 auto;
  min-width: 0;
  /* .bbi-range 的 margin 是给「整行占一栏」的设置页留的,这里在同一行里要压掉 */
  margin: 0;
}
/* 数字框窄一档:四位小数够用,再宽就把滑块挤没了 */
.vibe-strength-num {
  flex: 0 0 auto;
  width: 68px;
  padding: 4px 6px;
  font-size: 12px;
  text-align: right;
  -moz-appearance: textfield;
  appearance: textfield;
}
/* step="any" 下浏览器仍画上下箭头,但规范让 stepUp/stepDown 直接抛错 → 按了没反应。
   摆一对点不动的箭头不如不摆;要微调用左边滑块(方向键 0.01 一档)。 */
.vibe-strength-num::-webkit-inner-spin-button,
.vibe-strength-num::-webkit-outer-spin-button {
  -webkit-appearance: none;
  appearance: none;
  margin: 0;
}
.vibe-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.vibe-missing {
  flex: none;
  font-size: 12px;
  color: #c44747;
}

/* —— 分组 —— */
/* 长列表口径与设置页排除弹窗一致(搜索 + 子串匹配收敛渲染量),故不做分页 */
.vibe-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.vibe-search {
  flex: 1 1 160px;
  min-width: 0;
  padding: 6px 10px;
  font-size: 13px;
}
.vibe-count {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}
.vibe-group {
  margin-top: 10px;
}
.vibe-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
}
.vibe-group-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.vibe-group-chevron {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}
.vibe-group-chevron.is-collapsed {
  transform: rotate(-90deg);
}
.vibe-group-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vibe-group-meta {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}
.vibe-group-active {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  border-color: transparent;
}
.vibe-group-ops {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}
.vibe-group-body {
  padding-left: 10px;
}
.vibe-group-body > .vibe-item:first-child {
  border-top: 0;
}
.vibe-group-select {
  width: 130px;
  padding-top: 5px;
  padding-bottom: 5px;
  font-size: 12px;
  cursor: pointer;
}

/* 以下为借用的「看起来全局」的类名:它们只在别的组件 scoped 块里声明,
   scoped 不跨组件,故连 base 规则一起补一份(漏了会渲染成浏览器原生样式)。 */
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
  font-size: 12px;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}
/* 危险操作按钮(同副 API 渠道弹窗):描边低调,hover 才显红,避免误触 */
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover:not(:disabled) {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
}
.bbi-btn-danger:disabled {
  color: var(--bbi-ink-muted);
  cursor: not-allowed;
  opacity: 0.6;
}

/* —— 方案弹窗 Vibe 双折叠栏 & 独立数值调节 —— */
.pv-fold {
  border-top: 1px solid var(--bbi-line);
}
.pv-fold-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 8px 14px;
  background: var(--bbi-surface-2);
}
.pv-fold-toggle {
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.pv-fold-title {
  white-space: nowrap;
}
.pv-fold-count {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
}
.pv-fold-body {
  border-top: 1px solid var(--bbi-line);
}
.pv-item-wrap + .pv-item-wrap {
  border-top: 1px solid var(--bbi-line);
}
.pv-name {
  cursor: pointer;
}
.pv-tune-btn.is-on {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.pv-tune-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 8px 56px;
  background: var(--bbi-surface);
  border-top: 1px dashed var(--bbi-line);
}
/* 显式画出清晰轨道(--bbi-line-strong),与 Vibe 库白底灰轨保持同款对比度,避免与底色融为一体看不见轨道 */
.pv-tune-bar .pv-tune-range {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  height: 4px;
  background: var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
}
/* 数值框紧凑等宽:收窄至 44px(够填 0.xx,与小操作钮视觉同量级),配常驻占位的 26px 还原按钮,滑动时滑块零抖动不挤压 */
.pv-tune-bar .pv-tune-num {
  width: 44px;
  height: 26px;
  padding: 2px 4px;
  font-size: 11.5px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.pv-reset-btn:disabled {
  opacity: 0.32;
  cursor: default;
}
.pv-reset-btn:disabled:hover {
  color: var(--bbi-ink-soft);
  border-color: var(--bbi-line-strong);
}

/* —— 快捷 Vibe 组列表与编辑弹窗 —— */
.qg-list {
  max-height: 240px;
  overflow-y: auto;
}
.qg-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 12px 8px 14px;
}
.qg-row + .qg-row {
  border-top: 1px solid var(--bbi-line);
}
.qg-row.is-active {
  background: linear-gradient(90deg, var(--bbi-accent-soft), transparent 75%);
}
.qg-info {
  flex: 1 1 180px;
  min-width: 0;
}
.qg-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}
.qg-ops {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.qg-modal {
  max-width: 540px;
}
.qg-picker-list {
  max-height: 46vh;
  overflow-y: auto;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
}
.qg-picker-item + .qg-picker-item {
  border-top: 1px solid var(--bbi-line);
}
.qg-picker-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  cursor: pointer;
}
.qg-item-tune {
  padding-left: 38px;
}

/* —— 画师串备份区域与弹窗 —— */
.backup-actions {
  flex-wrap: wrap;
}
.bk-modal {
  max-width: 520px;
}
.bk-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bk-count {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-accent);
}
.bk-list {
  max-height: 44vh;
  overflow-y: auto;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
}
.bk-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  cursor: pointer;
}
.bk-row + .bk-row {
  border-top: 1px solid var(--bbi-line);
}
.bk-strategies {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bk-strategy-opt {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  cursor: pointer;
}
.bk-strategy-opt input[type='radio'] {
  margin-top: 3px;
}
.bk-strategy-opt.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.ref-hub-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  margin-bottom: 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  max-width: 100%;
  overflow-x: auto;
}
.ref-hub-tab {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 12px;
  padding: 4px 11px;
  border-radius: var(--bbi-radius-pill);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}
.ref-hub-tab:hover {
  color: var(--bbi-ink);
}
.ref-hub-tab.is-on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 500;
}
.other-plan-tabs {
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.other-plan-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 5px;
  border-radius: 50%;
  background: var(--bbi-accent);
  vertical-align: middle;
}
.ref-hub-tab.is-on .other-plan-dot {
  background: var(--bbi-accent-ink);
}
@media (max-width: 640px) {
  .other-plan-tabs {
    border-radius: 14px;
    gap: 2px;
  }
  .other-plan-tabs .ref-hub-tab {
    font-size: 11.5px;
    padding: 4px 8px;
  }
  .other-plan-tabs .other-plan-dot {
    width: 5px;
    height: 5px;
    margin-left: 4px;
  }
}

@media (max-width: 640px) {
  .pv-tune-bar {
    padding-left: 14px;
  }
}

@media (max-width: 640px) {
  .grp {
    --ctl-w: 210px;
  }
  .vibe-group-ops {
    width: 100%;
    justify-content: flex-end;
  }
  .vibe-group-body {
    padding-left: 0;
  }
}
</style>
