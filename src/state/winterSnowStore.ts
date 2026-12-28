import type { BonusSettings } from '@/autoTag/bonusPresets';
import type { DirectorPresetsConfig } from '@/autoTag/directorModes';
import type { NaiPreciseRefBinding, NaiRefAsset } from '@/backends/refLibraryStore';
import { utf8ToBase64 } from '@/base64';
import { uploadBase64File } from '@/floor/upload';
import type { AppearanceSettings } from '@/state/appearanceThemes';
import type { CharTagEntry } from '@/state/charTags';
import type {
  CharPortraitPresetKey,
  CharPortraitTrialRecord,
  ImageSettings,
  NaiPlan,
  NaiQuickVibeGroup,
  PropCardStylePool,
  RecordedImageKind,
  SelectDrawSettings,
} from '@/state/settings';

/**
 * 柏宝绘·二创冬雪版 —— 独立服务端文件仓 (`user/files/bbi-wintersnow-store.json`)。
 *
 * 设计目标（一箭双雕）：
 * 1. **给 SillyTavern 的 `settings.json` 彻底瘦身**：把上千条盲盒词库、自定义美化主题包、
 *    导演模式/思维链、快捷重Roll、画师串扩展元数据、快捷 Vibe 组、收藏与角色定妆照索引等
 *    冬雪版专属数据从 `extension_settings.baibai_image` 中剥离出来，独立落盘到
 *    `user/files/bbi-wintersnow-store.json`（与 Vibe / 侧写同源通道，多设备登录同一酒馆实时同步）。
 *    改盲盒、换皮肤、点收藏时只写本小文件，绝不再触发整份 16MB+ `settings.json` 序列化落盘；
 * 2. **与原版柏宝绘 100% 物理隔离**：原版启动时只认 `baibai_image`，根本碰不到本独立文件。
 *    即便用户在同账号下切开过原版导致 `baibai_image` 被洗回原版字段，切回冬雪版启动瞬间
 *    也会从本独立文件完整无感恢复全部冬雪版数据；
 * 3. **零丢数据安全防线**：
 *    - 首次升级老用户时，**必须确认独立文件写盘成功后**才瘦身清理 `baibai_image`；若当前环境
 *      不支持 `/api/files/upload`（如离线/受限环境），自动降级维持旧存储，绝不删旧数据；
 *    - 每次覆盖主文件前，将上一版稳定快照滚动写入 `bbi-wintersnow-store.bak.json`；
 *    - 同步在浏览器 IndexedDB 留存一份本地应急镜像，读取时按 主文件 → `.bak.json` → IndexedDB 逐级兜底。
 */

export const WINTER_SNOW_STORE_FILE = 'bbi-wintersnow-store.json';
export const WINTER_SNOW_BACKUP_FILE = 'bbi-wintersnow-store.bak.json';
export const WINTER_SNOW_STORE_URL = `/user/files/${WINTER_SNOW_STORE_FILE}`;
export const WINTER_SNOW_BACKUP_URL = `/user/files/${WINTER_SNOW_BACKUP_FILE}`;

const FETCH_TIMEOUT_MS = 12_000;
const IDB_NAME = 'baibai_image_wintersnow_store';
const IDB_VERSION = 1;
const IDB_STORE = 'kv';
const IDB_KEY = 'payload';

export interface WinterSnowArtistExt {
  tags?: string[];
  previewPath?: string;
  boundDirectorMode?: string;
  boundQuickVibeGroupId?: string;
  sourceSeed?: string;
}

export interface WinterSnowStorePayload {
  schemaVersion: 1;
  savedAt: number;
  quickRerollPlans: NaiPlan[];
  activeQuickRerollPlanId: string;
  bonusPlans?: NaiPlan[];
  activeBonusPlanId?: string;
  propCardPlans?: NaiPlan[];
  activePropCardPlanId?: string;
  artistTags: string[];
  quickVibeGroups: NaiQuickVibeGroup[];
  refAssets?: NaiRefAsset[];
  artistExts: Record<string, WinterSnowArtistExt>;
  planVibeStrengths: Record<string, Record<string, number>>;
  planPreciseRefs?: Record<string, NaiPreciseRefBinding[]>;
  directorPresets: DirectorPresetsConfig;
  selectDraw: SelectDrawSettings;
  bonus: BonusSettings;
  propCardMode?: 'off' | 'always';
  propCardTiming?: 'same_round' | 'separate';
  propCardStylePool?: PropCardStylePool;
  propCardEnabled?: boolean;
  keepJpegExif: boolean;
  favoriteImages: string[];
  imageKinds?: Record<string, RecordedImageKind>;
  charPortraits: Record<string, string>;
  charPortraitHistory: Record<string, Partial<Record<CharPortraitPresetKey, CharPortraitTrialRecord[]>>>;
  studioChars?: CharTagEntry[];
  cardCharArchive?: Record<string, CharTagEntry[]>;
  studioEndpointId?: string;
  studioGalleryCategories?: string[];
  studioActiveCategory?: string;
  studioSessionLocked?: boolean;
  appearance: AppearanceSettings;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 从内存完整 `settings` 中抽取冬雪版专属载荷（用于写入独立文件仓与计算指纹）。 */
export function extractWinterSnowPayload(
  s: ImageSettings,
  savedAt = 0,
): WinterSnowStorePayload {
  const artistExts: Record<string, WinterSnowArtistExt> = {};
  for (const preset of s.nai?.artistPresets ?? []) {
    if (!preset?.id) continue;
    const ext: WinterSnowArtistExt = {};
    if (Array.isArray(preset.tags) && preset.tags.length > 0) ext.tags = [...preset.tags];
    if (preset.previewPath) ext.previewPath = preset.previewPath;
    if (preset.boundDirectorMode) ext.boundDirectorMode = preset.boundDirectorMode;
    if (preset.boundQuickVibeGroupId) ext.boundQuickVibeGroupId = preset.boundQuickVibeGroupId;
    if (preset.sourceSeed) ext.sourceSeed = preset.sourceSeed;
    if (Object.keys(ext).length > 0) artistExts[preset.id] = ext;
  }

  const planVibeStrengths: Record<string, Record<string, number>> = {};
  const planPreciseRefs: Record<string, NaiPreciseRefBinding[]> = {};
  for (const plan of s.nai?.plans ?? []) {
    if (!plan?.id) continue;
    if (plan.vibeStrengths) {
      const entries = Object.entries(plan.vibeStrengths);
      if (entries.length > 0) {
        planVibeStrengths[plan.id] = { ...plan.vibeStrengths };
      }
    }
    if (Array.isArray(plan.preciseRefs) && plan.preciseRefs.length > 0) {
      planPreciseRefs[plan.id] = cloneJson(plan.preciseRefs);
    }
  }

  const rawPropMode = s.autoTag.propCardMode as string | undefined;
  const rawPropPool = s.autoTag.propCardStylePool;
  const propCardStylePool: PropCardStylePool =
    rawPropPool === 'modern' ||
    rawPropPool === 'ancient' ||
    rawPropPool === 'fantasy' ||
    rawPropPool === 'scifi' ||
    rawPropPool === 'all'
      ? rawPropPool
      : 'auto';
  return cloneJson({
    schemaVersion: 1,
    savedAt,
    quickRerollPlans: Array.isArray(s.nai?.quickRerollPlans) ? s.nai.quickRerollPlans : [],
    activeQuickRerollPlanId: s.nai?.activeQuickRerollPlanId ?? '',
    bonusPlans: Array.isArray(s.nai?.bonusPlans) ? s.nai.bonusPlans : [],
    activeBonusPlanId: s.nai?.activeBonusPlanId ?? '',
    propCardPlans: Array.isArray(s.nai?.propCardPlans) ? s.nai.propCardPlans : [],
    activePropCardPlanId: s.nai?.activePropCardPlanId ?? '',
    artistTags: Array.isArray(s.nai?.artistTags) ? s.nai.artistTags : [],
    quickVibeGroups: Array.isArray(s.nai?.quickVibeGroups) ? s.nai.quickVibeGroups : [],
    refAssets: Array.isArray(s.nai?.refAssets) ? s.nai.refAssets : [],
    artistExts,
    planVibeStrengths,
    planPreciseRefs,
    directorPresets: s.autoTag.directorPresets!,
    selectDraw: s.autoTag.selectDraw!,
    bonus: s.autoTag.bonus!,
    propCardMode:
      rawPropMode === 'off'
        ? 'off'
        : rawPropMode === 'always' || rawPropMode === 'random'
          ? 'always'
          : s.autoTag.propCardEnabled === false
            ? 'off'
            : 'always',
    propCardTiming: s.autoTag.propCardTiming === 'separate' ? 'separate' : 'same_round',
    propCardStylePool,
    keepJpegExif: !!s.storage?.keepJpegExif,
    favoriteImages: Array.isArray(s.favoriteImages) ? s.favoriteImages : [],
    imageKinds: s.imageKinds && typeof s.imageKinds === 'object' ? s.imageKinds : {},
    charPortraits: s.charPortraits ?? {},
    charPortraitHistory: s.charPortraitHistory ?? {},
    studioChars: Array.isArray(s.studioChars) ? s.studioChars : [],
    cardCharArchive: s.cardCharArchive ?? {},
    studioEndpointId: typeof s.studioEndpointId === 'string' ? s.studioEndpointId : '',
    studioGalleryCategories: Array.isArray(s.studioGalleryCategories) ? s.studioGalleryCategories : [],
    studioActiveCategory: typeof s.studioActiveCategory === 'string' ? s.studioActiveCategory : '',
    studioSessionLocked: s.studioSessionLocked !== false,
    appearance: s.appearance!,
  });
}

/** 计算冬雪版专属数据的稳定内容指纹（忽略 savedAt 时间戳，防止无改动时重复写盘）。 */
export function winterSnowFingerprint(s: ImageSettings): string {
  return JSON.stringify(extractWinterSnowPayload(s, 0));
}

/**
 * 生成写入 `extension_settings.baibai_image`（即 `settings.json`）的**瘦身原版兼容快照**：
 * 完整保留原版柏宝绘认识的所有基础配置（API Key、接入点、主方案、画师串正负面本体与预览图路径、
 * Vibe 索引、ComfyUI 工作流、副 API 渠道、排除名单等），同时剥离冬雪版重字段，
 * 避免上千条盲盒或自定义美化主题包撑大 `settings.json`。
 */
export function stripWinterSnowFromBase(s: ImageSettings): Record<string, unknown> {
  const copy = cloneJson(s) as unknown as Record<string, unknown>;
  delete copy.favoriteImages;
  delete copy.imageKinds;
  delete copy.charPortraits;
  delete copy.charPortraitHistory;
  delete copy.studioChars;
  delete copy.cardCharArchive;
  delete copy.studioEndpointId;
  delete copy.studioGalleryCategories;
  delete copy.studioActiveCategory;
  delete copy.studioSessionLocked;
  delete copy.appearance;

  const autoTag = copy.autoTag as Record<string, unknown> | undefined;
  if (autoTag && typeof autoTag === 'object') {
    delete autoTag.directorPresets;
    delete autoTag.selectDraw;
    delete autoTag.bonus;
    delete autoTag.propCardMode;
    delete autoTag.propCardTiming;
    delete autoTag.propCardStylePool;
    delete autoTag.propCardEnabled;
  }

  const storage = copy.storage as Record<string, unknown> | undefined;
  if (storage && typeof storage === 'object') {
    delete storage.keepJpegExif;
  }

  const nai = copy.nai as Record<string, unknown> | undefined;
  if (nai && typeof nai === 'object') {
    delete nai.quickRerollPlans;
    delete nai.activeQuickRerollPlanId;
    delete nai.bonusPlans;
    delete nai.activeBonusPlanId;
    delete nai.propCardPlans;
    delete nai.activePropCardPlanId;
    delete nai.artistTags;
    delete nai.quickVibeGroups;
    delete nai.refAssets;

    if (Array.isArray(nai.plans)) {
      for (const p of nai.plans) {
        if (p && typeof p === 'object') {
          delete (p as Record<string, unknown>).vibeStrengths;
          delete (p as Record<string, unknown>).preciseRefs;
        }
      }
    }
    if (Array.isArray(nai.artistPresets)) {
      for (const a of nai.artistPresets) {
        if (a && typeof a === 'object') {
          const ao = a as Record<string, unknown>;
          delete ao.tags;
          delete ao.boundDirectorMode;
          delete ao.boundQuickVibeGroupId;
          delete ao.sourceSeed;
        }
      }
    }
  }
  return copy;
}

/** 检查原始 `baibai_image` 对象里是否还残留未迁出的冬雪版专属字段。 */
export function hasLegacyWinterSnowFields(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (
    'favoriteImages' in r ||
    'imageKinds' in r ||
    'charPortraits' in r ||
    'charPortraitHistory' in r ||
    'studioChars' in r ||
    'cardCharArchive' in r ||
    'studioEndpointId' in r ||
    'studioGalleryCategories' in r ||
    'studioActiveCategory' in r ||
    'studioSessionLocked' in r ||
    'appearance' in r
  ) {
    return true;
  }
  const autoTag = r.autoTag as Record<string, unknown> | undefined;
  if (autoTag && typeof autoTag === 'object') {
    if (
      'directorPresets' in autoTag ||
      'selectDraw' in autoTag ||
      'bonus' in autoTag ||
      'propCardMode' in autoTag ||
      'propCardTiming' in autoTag ||
      'propCardStylePool' in autoTag ||
      'propCardEnabled' in autoTag
    ) {
      return true;
    }
  }
  const storage = r.storage as Record<string, unknown> | undefined;
  if (storage && typeof storage === 'object' && 'keepJpegExif' in storage) return true;
  const nai = r.nai as Record<string, unknown> | undefined;
  if (nai && typeof nai === 'object') {
    if (
      'quickRerollPlans' in nai ||
      'activeQuickRerollPlanId' in nai ||
      'bonusPlans' in nai ||
      'activeBonusPlanId' in nai ||
      'propCardPlans' in nai ||
      'activePropCardPlanId' in nai ||
      'artistTags' in nai ||
      'quickVibeGroups' in nai ||
      'refAssets' in nai
    ) {
      return true;
    }
    if (
      Array.isArray(nai.plans) &&
      nai.plans.some(p => p && typeof p === 'object' && ('vibeStrengths' in p || 'preciseRefs' in p))
    ) {
      return true;
    }
    if (
      Array.isArray(nai.artistPresets) &&
      nai.artistPresets.some(
        a =>
          a &&
          typeof a === 'object' &&
          ('tags' in a || 'boundDirectorMode' in a || 'boundQuickVibeGroupId' in a || 'sourceSeed' in a),
      )
    ) {
      return true;
    }
  }
  return false;
}

function isValidPayload(raw: unknown): raw is WinterSnowStorePayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return r.schemaVersion === 1;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasAnyDirectorCustomData(dp: unknown): boolean {
  if (!isPlainObject(dp)) return false;
  if (Array.isArray(dp.customModes) && dp.customModes.length > 0) return true;
  if (Array.isArray(dp.customThinkings) && dp.customThinkings.length > 0) return true;
  if (isPlainObject(dp.builtinOverrides) && Object.values(dp.builtinOverrides).some(v => typeof v === 'string' && v.trim())) {
    return true;
  }
  if (
    isPlainObject(dp.builtinThinkingOverrides) &&
    Object.values(dp.builtinThinkingOverrides).some(v => typeof v === 'string' && v.trim())
  ) {
    return true;
  }
  return false;
}

function hasAnyBonusCustomData(b: unknown): boolean {
  if (!isPlainObject(b)) return false;
  if (Array.isArray(b.customPresets) && b.customPresets.length > 0) return true;
  if (Array.isArray(b.customCategories) && b.customCategories.length > 0) return true;
  if (isPlainObject(b.builtinOverrides) && Object.keys(b.builtinOverrides).length > 0) return true;
  return false;
}

/**
 * 将独立文件仓读出的 `payload` 合入 `rawBase`（交由 `normalize()` 统一校验归一化）。
 * - 正常瘦身后 `rawBase` 不含冬雪版专属键，此时 100% 以独立文件仓为真源（清空/删除操作绝不幽灵复活）；
 * - 若用户手动还原了一份旧版全量 `settings.json` 备份（`rawBase` 含有非空冬雪版旧字段）而独立文件仓对应字段为空，
 *   则遵循「空不盖非空」自动领养旧备份数据，避免空壳文件仓反手覆盖刚还原的旧备份；
 * - 画师串扩展属性按 `id` 精确回填到 `rawBase.nai.artistPresets`（已在原版删掉的画师串自动跳过，绝不幽灵复活）；
 * - 主方案的 `vibeStrengths` 按 `plan.id` 精确回填。
 */
export function mergeWinterSnowIntoRaw(
  rawBase: Record<string, unknown>,
  payload: WinterSnowStorePayload,
): Record<string, unknown> {
  const merged = cloneJson(rawBase);

  const baseFavs = Array.isArray(rawBase.favoriteImages) ? rawBase.favoriteImages : [];
  merged.favoriteImages =
    (payload.favoriteImages?.length ?? 0) > 0 || baseFavs.length === 0
      ? cloneJson(payload.favoriteImages ?? [])
      : cloneJson(baseFavs);

  const baseKinds = isPlainObject(rawBase.imageKinds) ? rawBase.imageKinds : {};
  merged.imageKinds =
    Object.keys(payload.imageKinds ?? {}).length > 0 || Object.keys(baseKinds).length === 0
      ? cloneJson(payload.imageKinds ?? {})
      : cloneJson(baseKinds);

  const basePortraits = isPlainObject(rawBase.charPortraits) ? rawBase.charPortraits : {};
  merged.charPortraits =
    Object.keys(payload.charPortraits ?? {}).length > 0 || Object.keys(basePortraits).length === 0
      ? cloneJson(payload.charPortraits ?? {})
      : cloneJson(basePortraits);

  const baseHist = isPlainObject(rawBase.charPortraitHistory) ? rawBase.charPortraitHistory : {};
  merged.charPortraitHistory =
    Object.keys(payload.charPortraitHistory ?? {}).length > 0 || Object.keys(baseHist).length === 0
      ? cloneJson(payload.charPortraitHistory ?? {})
      : cloneJson(baseHist);

  const baseStudioChars = Array.isArray(rawBase.studioChars) ? rawBase.studioChars : [];
  merged.studioChars =
    (payload.studioChars?.length ?? 0) > 0 || baseStudioChars.length === 0
      ? cloneJson(payload.studioChars ?? [])
      : cloneJson(baseStudioChars);

  const baseArchive = isPlainObject(rawBase.cardCharArchive) ? rawBase.cardCharArchive : {};
  merged.cardCharArchive =
    Object.keys(payload.cardCharArchive ?? {}).length > 0 || Object.keys(baseArchive).length === 0
      ? cloneJson(payload.cardCharArchive ?? {})
      : cloneJson(baseArchive);

  merged.studioEndpointId =
    typeof payload.studioEndpointId === 'string'
      ? payload.studioEndpointId
      : typeof rawBase.studioEndpointId === 'string'
        ? rawBase.studioEndpointId
        : '';

  const baseCats = Array.isArray(rawBase.studioGalleryCategories) ? rawBase.studioGalleryCategories : [];
  merged.studioGalleryCategories =
    (payload.studioGalleryCategories?.length ?? 0) > 0 || baseCats.length === 0
      ? cloneJson(payload.studioGalleryCategories ?? [])
      : cloneJson(baseCats);

  merged.studioActiveCategory =
    typeof payload.studioActiveCategory === 'string'
      ? payload.studioActiveCategory
      : typeof rawBase.studioActiveCategory === 'string'
        ? rawBase.studioActiveCategory
        : '';

  merged.studioSessionLocked =
    typeof payload.studioSessionLocked === 'boolean'
      ? payload.studioSessionLocked
      : typeof rawBase.studioSessionLocked === 'boolean'
        ? rawBase.studioSessionLocked
        : true;

  if (payload.appearance) {
    const baseApp = isPlainObject(rawBase.appearance) ? rawBase.appearance : null;
    const basePacks = baseApp && Array.isArray(baseApp.customPacks) ? baseApp.customPacks : [];
    const payloadPacks = Array.isArray(payload.appearance.customPacks) ? payload.appearance.customPacks : [];
    merged.appearance =
      payloadPacks.length > 0 || basePacks.length === 0
        ? cloneJson(payload.appearance)
        : cloneJson({ ...payload.appearance, customPacks: basePacks });
  }

  const baseAutoTag = isPlainObject(rawBase.autoTag) ? rawBase.autoTag : {};
  const autoTag: Record<string, unknown> = isPlainObject(merged.autoTag) ? { ...merged.autoTag } : {};
  if (payload.directorPresets) {
    autoTag.directorPresets =
      hasAnyDirectorCustomData(payload.directorPresets) || !hasAnyDirectorCustomData(baseAutoTag.directorPresets)
        ? cloneJson(payload.directorPresets)
        : cloneJson(baseAutoTag.directorPresets);
  }
  if (payload.selectDraw) autoTag.selectDraw = cloneJson(payload.selectDraw);
  if (payload.bonus) {
    autoTag.bonus =
      hasAnyBonusCustomData(payload.bonus) || !hasAnyBonusCustomData(baseAutoTag.bonus)
        ? cloneJson(payload.bonus)
        : cloneJson(baseAutoTag.bonus);
  }
  const payloadPropMode = payload.propCardMode as string | undefined;
  const basePropMode = baseAutoTag.propCardMode as string | undefined;
  const resolvedPropMode: 'off' | 'always' =
    payloadPropMode === 'off'
      ? 'off'
      : payloadPropMode === 'always' || payloadPropMode === 'random'
        ? 'always'
        : payload.propCardEnabled === false
          ? 'off'
          : basePropMode === 'off'
            ? 'off'
            : basePropMode === 'always' || basePropMode === 'random'
              ? 'always'
              : baseAutoTag.propCardEnabled === false
                ? 'off'
                : 'always';
  autoTag.propCardMode = resolvedPropMode;
  autoTag.propCardTiming =
    payload.propCardTiming === 'separate'
      ? 'separate'
      : payload.propCardTiming === 'same_round'
        ? 'same_round'
        : baseAutoTag.propCardTiming === 'separate'
          ? 'separate'
          : 'same_round';
  const validPool = (v: unknown): v is PropCardStylePool =>
    v === 'auto' || v === 'modern' || v === 'ancient' || v === 'fantasy' || v === 'scifi' || v === 'all';
  autoTag.propCardStylePool = validPool(payload.propCardStylePool)
    ? payload.propCardStylePool
    : validPool(baseAutoTag.propCardStylePool)
      ? baseAutoTag.propCardStylePool
      : 'auto';
  merged.autoTag = autoTag;

  const baseStorage = isPlainObject(rawBase.storage) ? rawBase.storage : {};
  const storage: Record<string, unknown> = isPlainObject(merged.storage) ? { ...merged.storage } : {};
  storage.keepJpegExif = !!payload.keepJpegExif || baseStorage.keepJpegExif === true;
  merged.storage = storage;

  const baseNai = isPlainObject(rawBase.nai) ? rawBase.nai : {};
  const nai: Record<string, unknown> = isPlainObject(merged.nai) ? { ...merged.nai } : {};
  const mergeExtraPlanList = (
    listKey: 'quickRerollPlans' | 'bonusPlans' | 'propCardPlans',
    activeKey: 'activeQuickRerollPlanId' | 'activeBonusPlanId' | 'activePropCardPlanId',
  ) => {
    const baseList = Array.isArray(baseNai[listKey]) ? baseNai[listKey] : [];
    const payloadList = Array.isArray(payload[listKey]) ? payload[listKey] : [];
    if (payloadList.length > 0 || baseList.length === 0) {
      nai[listKey] = cloneJson(payloadList);
      nai[activeKey] = typeof payload[activeKey] === 'string' ? payload[activeKey] : '';
    } else {
      nai[listKey] = cloneJson(baseList);
      nai[activeKey] = typeof baseNai[activeKey] === 'string' ? baseNai[activeKey] : '';
    }
  };
  mergeExtraPlanList('quickRerollPlans', 'activeQuickRerollPlanId');
  mergeExtraPlanList('bonusPlans', 'activeBonusPlanId');
  mergeExtraPlanList('propCardPlans', 'activePropCardPlanId');

  const baseArtistTags = Array.isArray(baseNai.artistTags) ? baseNai.artistTags : [];
  nai.artistTags =
    (payload.artistTags?.length ?? 0) > 0 || baseArtistTags.length === 0
      ? cloneJson(payload.artistTags ?? [])
      : cloneJson(baseArtistTags);

  const baseVibeGroups = Array.isArray(baseNai.quickVibeGroups) ? baseNai.quickVibeGroups : [];
  nai.quickVibeGroups =
    (payload.quickVibeGroups?.length ?? 0) > 0 || baseVibeGroups.length === 0
      ? cloneJson(payload.quickVibeGroups ?? [])
      : cloneJson(baseVibeGroups);

  const baseRefAssets = Array.isArray(baseNai.refAssets) ? baseNai.refAssets : [];
  nai.refAssets =
    (payload.refAssets?.length ?? 0) > 0 || baseRefAssets.length === 0
      ? cloneJson(payload.refAssets ?? [])
      : cloneJson(baseRefAssets);

  const artistExts = payload.artistExts ?? {};
  if (Array.isArray(nai.artistPresets)) {
    nai.artistPresets = nai.artistPresets.map(item => {
      if (!isPlainObject(item)) return item;
      const a = { ...item };
      const id = typeof a.id === 'string' ? a.id : '';
      const ext = id ? artistExts[id] : undefined;
      if (ext) {
        if (Array.isArray(ext.tags) && ext.tags.length > 0) a.tags = [...ext.tags];
        if (!a.previewPath && ext.previewPath) a.previewPath = ext.previewPath;
        if (ext.boundDirectorMode) a.boundDirectorMode = ext.boundDirectorMode;
        if (ext.boundQuickVibeGroupId) a.boundQuickVibeGroupId = ext.boundQuickVibeGroupId;
        if (ext.sourceSeed) a.sourceSeed = ext.sourceSeed;
      }
      return a;
    });
  }

  const planVibeStrengths = payload.planVibeStrengths ?? {};
  const planPreciseRefs = payload.planPreciseRefs ?? {};
  if (Array.isArray(nai.plans)) {
    nai.plans = nai.plans.map(item => {
      if (!isPlainObject(item)) return item;
      const p = { ...item };
      const id = typeof p.id === 'string' ? p.id : '';
      const strengths = id ? planVibeStrengths[id] : undefined;
      if (strengths && Object.keys(strengths).length > 0) {
        p.vibeStrengths = { ...strengths };
      }
      const pRefs = id ? planPreciseRefs[id] : undefined;
      if (Array.isArray(pRefs) && pRefs.length > 0) {
        p.preciseRefs = cloneJson(pRefs);
      }
      return p;
    });
  }

  merged.nai = nai;
  return merged;
}

/* ==================== IndexedDB 应急镜像 ==================== */

let idbPromise: Promise<IDBDatabase> | null = null;

function openIdb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === 'undefined') return null;
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
    } catch (err) {
      reject(err);
    }
  });
  return idbPromise;
}

async function readIdbMirror(): Promise<WinterSnowStorePayload | null> {
  try {
    const p = openIdb();
    if (!p) return null;
    const db = await p;
    const raw = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return isValidPayload(raw) ? raw : null;
  } catch {
    return null;
  }
}

async function writeIdbMirror(payload: WinterSnowStorePayload): Promise<void> {
  try {
    const p = openIdb();
    if (!p) return;
    const db = await p;
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(cloneJson(payload), IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    /* 浏览器隐私模式或测试环境无 IndexedDB 时静默跳过 */
  }
}

/* ==================== ST user/files 读写 ==================== */

interface WinterSnowFetchResult {
  payload: WinterSnowStorePayload | null;
  rawText: string;
  /**
   * 没读到合法数据时，服务端这份文件是否「可能仍存有真数据」：
   * - false：明确 404，或文件确实为空 / JSON 被截断损坏 → 覆盖不会再丢东西；
   * - true：超时、断网、401/403/429/5xx、拿到 HTML 页面、schemaVersion 不认识 → 状态未知，禁止覆盖。
   */
  mayHoldData: boolean;
  detail: string;
}

/** 超时、瞬断网络错、429 或 5xx 只重试一次，间隔 1s，重试那次放宽超时；其余失败不重试。 */
const FETCH_RETRY_DELAY_MS = 1_000;
const FETCH_RETRY_TIMEOUT_MS = 20_000;

type WinterSnowFetchAttempt = WinterSnowFetchResult & { retryable: boolean };

async function fetchJsonFileOnce(url: string, timeoutMs: number): Promise<WinterSnowFetchAttempt> {
  const fail = (mayHoldData: boolean, detail: string, retryable = false): WinterSnowFetchAttempt => ({
    payload: null,
    rawText: '',
    mayHoldData,
    detail,
    retryable,
  });
  if (typeof fetch !== 'function') return fail(true, '当前环境不支持 fetch');
  const sep = url.includes('?') ? '&' : '?';
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${url}${sep}t=${Date.now()}`, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (res.status === 404) return fail(false, 'HTTP 404');
    if (!res.ok) return fail(true, `HTTP ${res.status}`, res.status >= 500 || res.status === 429);
    const text = await res.text();
    if (!text.trim()) return fail(false, '文件内容为空');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      const looksLikeHtml = text.trimStart().startsWith('<');
      return looksLikeHtml
        ? fail(true, '拿到的是 HTML 页面（可能是登录页或反代错误页）')
        : fail(false, 'JSON 解析失败（文件可能被截断）');
    }
    if (!isValidPayload(parsed)) return fail(true, '文件结构或 schemaVersion 不认识（可能来自更新版本）');
    return { payload: parsed, rawText: text, mayHoldData: true, detail: '', retryable: false };
  } catch (err) {
    const aborted = !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
    return aborted
      ? fail(true, `读取超时（>${timeoutMs / 1000}s）`, true)
      : fail(true, `网络错误：${String(err)}`, true);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchJsonFile(url: string): Promise<WinterSnowFetchResult> {
  const first = await fetchJsonFileOnce(url, FETCH_TIMEOUT_MS);
  if (!first.retryable) return first;
  await new Promise<void>(resolve => setTimeout(resolve, FETCH_RETRY_DELAY_MS));
  return fetchJsonFileOnce(url, FETCH_RETRY_TIMEOUT_MS);
}

/**
 * 首次建仓/迁移后实测一次 GET 读回校验：确认当前服务端能正常读回刚落盘的主文件。
 * 若云酒馆/反代写 200 但读不通 `/user/files/*`，返回 false，由调用方降级回酒馆设置存储，绝不删旧数据。
 */
export async function verifyWinterSnowStoreReadable(): Promise<boolean> {
  const check = await fetchJsonFileOnce(WINTER_SNOW_STORE_URL, FETCH_TIMEOUT_MS);
  return check.payload !== null;
}

export interface LoadWinterSnowResult {
  payload: WinterSnowStorePayload | null;
  /**
   * - server / backup：从服务端读到真数据；
   * - idb：服务端没读到，用了本机浏览器镜像；
   * - none：服务端确认没有可保护的数据且本机无镜像 → 这才是真正的「首次启用」；
   * - unreadable：服务端读取失败且无本机镜像 → 状态未知，绝不能当成空仓写默认值。
   */
  source: 'server' | 'backup' | 'idb' | 'none' | 'unreadable';
  rawText: string;
  /** 服务端未能确认时的失败原因，供控制台排查。 */
  detail: string;
}

/**
 * 写盘保护闸：本次会话服务端文件仓「可能有数据却没读到」时置位，
 * 期间 saveWinterSnowStore() 一律拒绝写入，防止默认值或过期数据覆盖服务端真数据。
 */
let writeBlockedReason = '';

export function getWinterSnowWriteBlockReason(): string {
  return writeBlockedReason;
}

/**
 * 读取独立文件仓：按 服务端主文件 → 服务端 `.bak.json` → 浏览器 IndexedDB 应急镜像 逐级兜底。
 * 只有服务端确认没有可保护的数据时才视为「空仓」；其余失败一律置位写盘保护闸。
 */
export async function loadWinterSnowStore(): Promise<LoadWinterSnowResult> {
  const primary = await fetchJsonFile(WINTER_SNOW_STORE_URL);
  if (primary.payload) {
    writeBlockedReason = '';
    void writeIdbMirror(primary.payload);
    return { payload: primary.payload, source: 'server', rawText: primary.rawText, detail: '' };
  }
  const backup = await fetchJsonFile(WINTER_SNOW_BACKUP_URL);
  if (backup.payload) {
    if (primary.mayHoldData) {
      // 主文件只是「这次没读到」，可能比备份更新：只读使用备份，不回写主文件、不覆盖本机镜像
      writeBlockedReason = `主文件读取失败：${primary.detail}`;
      console.warn('[柏宝绘] 冬雪版主文件暂时读不到，已只读加载滚动备份，本次会话不会写盘', primary.detail);
    } else {
      writeBlockedReason = '';
      console.warn('[柏宝绘] 冬雪版主文件仓缺失或损坏，已自动从滚动备份恢复', primary.detail);
      void writeIdbMirror(backup.payload);
    }
    return { payload: backup.payload, source: 'backup', rawText: backup.rawText, detail: primary.detail };
  }
  const serverMayHoldData = primary.mayHoldData || backup.mayHoldData;
  const detail = `主文件：${primary.detail}；备份：${backup.detail}`;
  writeBlockedReason = serverMayHoldData ? detail : '';
  const idb = await readIdbMirror();
  if (idb) {
    console.warn('[柏宝绘] 服务端冬雪版文件仓暂不可读，已从浏览器应急镜像恢复', detail);
    return { payload: idb, source: 'idb', rawText: JSON.stringify(idb), detail };
  }
  if (!serverMayHoldData) return { payload: null, source: 'none', rawText: '', detail };
  console.error('[柏宝绘] 冬雪版文件仓读取失败且无本机镜像，本次会话已锁定写盘以保护服务端数据', detail);
  return { payload: null, source: 'unreadable', rawText: '', detail };
}

/**
 * 串行写入队列：保证并发修改时永远按序落盘、绝不写花。
 * 滚动备份策略（每次启动/刷新酒馆页面最多滚存 1 次）：
 * - 在本次页面会话里首次发生写入且此前已有已落盘的稳定快照时，将该“启动前稳定快照”写一份到 `.bak.json`；
 * - 本次会话后续无论频繁修改多少次，一律只写主文件 `bbi-wintersnow-store.json`，
 *   既避免云电脑频繁双倍上传卡顿，又保证 `.bak.json` 始终锚定在本次打开酒馆前的完好状态。
 */
let lastPersistedServerText = '';
let backedUpInSession = false;
let writeChain: Promise<boolean> = Promise.resolve(true);

export function primeLastWinterSnowText(rawText: string): void {
  lastPersistedServerText = rawText;
}

export function resetWinterSnowWriteState(): void {
  lastPersistedServerText = '';
  backedUpInSession = false;
  writeBlockedReason = '';
  writeChain = Promise.resolve(true);
}

/**
 * 立即将 `payload` 落盘到服务端 `user/files/bbi-wintersnow-store.json`（并在本会话首次变更时滚存 `.bak.json`）。
 * 返回 `true` 表示服务端主文件确认写入成功；`false` 表示服务端写入失败或被写盘保护闸拦截（调用方不得清理旧数据）。
 */
export function saveWinterSnowStore(payload: WinterSnowStorePayload): Promise<boolean> {
  if (writeBlockedReason) {
    // 服务端可能仍有真数据却没读到：既不写服务端，也不写本机镜像（镜像可能比当前内存数据更新）
    console.warn('[柏宝绘] 冬雪版文件仓处于写盘保护状态，本次修改未保存。请刷新酒馆页面重试', writeBlockedReason);
    return Promise.resolve(false);
  }

  const snapshot = cloneJson(payload);
  snapshot.savedAt = Date.now();
  const nextText = JSON.stringify(snapshot);

  void writeIdbMirror(snapshot);

  const task = writeChain.then(async () => {
    try {
      // 每次启动/刷新酒馆会话仅在首次覆盖主文件前滚存一次启动前快照到 .bak.json（失败不阻断主保存）
      if (!backedUpInSession && lastPersistedServerText && lastPersistedServerText !== nextText) {
        try {
          await uploadBase64File(WINTER_SNOW_BACKUP_FILE, utf8ToBase64(lastPersistedServerText));
          backedUpInSession = true;
        } catch (bakErr) {
          console.warn('[柏宝绘] 写入冬雪版滚动备份失败（不影响主文件保存）', bakErr);
        }
      }
      await uploadBase64File(WINTER_SNOW_STORE_FILE, utf8ToBase64(nextText));
      lastPersistedServerText = nextText;
      return true;
    } catch (err) {
      console.warn('[柏宝绘] 写入冬雪版独立文件仓失败', err);
      return false;
    }
  });

  writeChain = task.catch(() => false);
  return task;
}
