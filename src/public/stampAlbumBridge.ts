import { reactive, watch } from 'vue';

import {
  getBonusCategoryLabel,
  listAllBonusCategories,
  listAllBonusPresets,
  type BonusCategory,
  type BonusTagMeta,
} from '@/autoTag/bonusPresets';
import { openBonusDrawModal } from '@/floor/bonusDraw';
import { listCurrentChatDropEntries } from '@/floor/bonusDropStore';
import { isImageMissing, markImagesMissing, normalizeImagePath } from '@/floor/missingImages';
import { addImagesDeletedListener, deleteImageFileOnly, readStore } from '@/floor/storage';
import type { GenerationMeta } from '@/generationMeta';
import { addBonusFloorBackfillListener, findFloorContextByImagePath } from '@/pages/studio/studioHelpers';
import { clonePublic } from '@/public/api';
import { getContext } from '@/st/context';
import { isBonusImageTag, parseImageTagContent } from '@/st/imageTagRegex';
import { ensureBonusSettings } from '@/state/settings';
import { sendToStudio } from '@/state/studioBridge';
import { PLUGIN_VERSION } from '@/version';

/**
 * 柏宝绘·二创冬雪版（v0.0.9+）专属盲盒联动桥。
 *
 * 设计纪律：
 * - 仅存在于冬雪版 v0.0.9+，与原版柏宝绘和旧版冬雪版天然隔离，避免版本误触发；
 * - 未安装联动集邮册插件时，冬雪版 UI 与「自动加入图库已收藏」逻辑 100% 保持原样；
 * - 独立插件注册后，采用方案 A：盲盒区展示快捷入口，原自动收藏开关语义升级为
 *   「特典图片生成后自动加入集邮册」，出图后推送给集邮册且不再重复占用图库「已收藏」；
 * - 一律深拷贝对外交付普通可克隆对象，所有外部回调均做异常隔离，绝不连累冬雪版出图主流程。
 */

export const WINTER_SNOW_BONUS_BRIDGE_VERSION = 1 as const;
export const WINTER_SNOW_BONUS_READY_EVENT = 'st-baibai-winter-snow-bonus:ready';
export const WINTER_SNOW_BONUS_LIBRARY_CHANGED_EVENT = 'st-baibai-winter-snow-bonus:library-changed';
export const WINTER_SNOW_BONUS_GENERATED_EVENT = 'st-baibai-winter-snow-bonus:generated';
export const WINTER_SNOW_BONUS_IMAGES_DELETED_EVENT = 'st-baibai-winter-snow-bonus:images-deleted';

export interface PublicBonusCategory {
  id: BonusCategory;
  name: string;
  builtin: boolean;
  baseCategory: string;
  isNsfw: boolean;
  enabled: boolean;
}

export interface PublicBonusPreset {
  id: string;
  name: string;
  category: BonusCategory;
  categoryLabel: string;
  isNsfw: boolean;
  enabled: boolean;
  builtin: boolean;
  prompt: string;
  orientation: 'portrait' | 'landscape' | 'auto';
  restyleOutfit: boolean;
}

export interface PublicBonusLibrarySnapshot {
  bridgeVersion: typeof WINTER_SNOW_BONUS_BRIDGE_VERSION;
  edition: 'winter-snow';
  pluginVersion: string;
  revision: number;
  autoCollect: boolean;
  allowNsfwInRandom: boolean;
  categories: PublicBonusCategory[];
  presets: PublicBonusPreset[];
}

export interface PublicBonusChatContext {
  chatId: string | null;
  character: string;
  latestAiFloor: number | null;
}

export interface PublicBonusGeneratedEvent {
  /** 归一化后的静态图片路径（如 user/images/柏宝绘_角色/bbi_xxx.png，前端展示可加前导 /） */
  path: string;
  /** 原始落盘路径（形如 /user/images/...） */
  rawPath: string;
  /** 归属角色分组名（与 user/images/柏宝绘_<character>/ 口径完全一致） */
  character: string;
  chatId: string | null;
  floor: number;
  swipeId: number;
  bonus: BonusTagMeta;
  /** 完整 <bbi_image> tag 原文，供集邮册解析提示词与 NSFW 自动词条识别 */
  prompt: string;
  seed: number | null;
  createdAt: number;
  meta?: GenerationMeta;
  /** 当前冬雪版「自动加入集邮册」开关状态 */
  autoCollect: boolean;
}

export interface PublicBonusChatEntry {
  path: string;
  rawPath: string;
  character: string;
  chatId: string | null;
  floor: number;
  swipeId: number;
  bonus: BonusTagMeta;
  prompt: string;
  seed: number | null;
  createdAt: number;
  meta?: GenerationMeta;
}

export interface PublicBonusImagesDeletedEvent {
  /** 已归一化的被删除图片路径（如 user/images/柏宝绘_角色/bbi_xxx.png） */
  paths: string[];
  deletedAt: number;
}

export interface PublicBonusStudioOpenOptions {
  path: string;
  character?: string;
  prompt?: string;
  seed?: number | null;
}

export interface PublicBonusDeleteFileResult {
  deletedFile: boolean;
  normalizedPath: string;
}

export interface StampAlbumOpenOptions {
  character?: string;
  presetId?: string;
  tab?: 'album' | 'stats';
}

export interface StampAlbumBadgeSummary {
  unlockedCount: number;
  totalCount: number;
  totalImages?: number;
}

export interface StampAlbumAdapter {
  id: string;
  name: string;
  version?: string;
  open: (options?: StampAlbumOpenOptions) => void;
  onBonusGenerated?: (event: PublicBonusGeneratedEvent) => void;
  onImagesDeleted?: (event: PublicBonusImagesDeletedEvent) => void;
  getBadgeSummary?: () => StampAlbumBadgeSummary | null;
}

export type BonusLibraryListener = (snapshot: PublicBonusLibrarySnapshot) => void;
export type BonusGeneratedListener = (event: PublicBonusGeneratedEvent) => void;
export type BonusImagesDeletedListener = (event: PublicBonusImagesDeletedEvent) => void;

export interface STBaiBaiWinterSnowBonusBridge {
  readonly bridgeVersion: typeof WINTER_SNOW_BONUS_BRIDGE_VERSION;
  readonly edition: 'winter-snow';
  readonly pluginVersion: string;
  getBonusLibrary(): PublicBonusLibrarySnapshot;
  getCurrentContext(): PublicBonusChatContext;
  getCurrentChatBonusEntries(): PublicBonusChatEntry[];
  registerAlbum(adapter: StampAlbumAdapter): () => void;
  notifyAlbumUpdated(): void;
  subscribeLibraryChange(listener: BonusLibraryListener): () => void;
  subscribeBonusGenerated(listener: BonusGeneratedListener): () => void;
  subscribeImagesDeleted(listener: BonusImagesDeletedListener): () => void;
  openBonusDraw(options?: { presetId?: string; floor?: number }): boolean;
  openInStudio(options: PublicBonusStudioOpenOptions): boolean;
  deleteImageFile(rawPath: string): Promise<PublicBonusDeleteFileResult>;
}

/** 供冬雪版自身 UI 响应的集邮册连接态（未装插件时 connected=false）。 */
export const stampAlbumState = reactive<{
  connected: boolean;
  id: string;
  name: string;
  version: string;
  badge: StampAlbumBadgeSummary | null;
}>({
  connected: false,
  id: '',
  name: '',
  version: '',
  badge: null,
});

let bridgeRegistered = false;
let bridgeReady = false;
let libraryRevision = 0;
let libraryNotifyQueued = false;
let activeAdapter: StampAlbumAdapter | null = null;

const libraryListeners = new Set<BonusLibraryListener>();
const generatedListeners = new Set<BonusGeneratedListener>();
const deletedListeners = new Set<BonusImagesDeletedListener>();
let storageDeleteHookBound = false;
let bonusBackfillHookBound = false;

function safeWindowDispatch(eventName: string, detail: unknown): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(eventName, { detail: clonePublic(detail) }));
  } catch (error) {
    console.warn(`[柏宝绘] 派发盲盒联动事件 ${eventName} 失败`, error);
  }
}

export function getBonusLibrarySnapshot(): PublicBonusLibrarySnapshot {
  const cfg = ensureBonusSettings();
  const categories = listAllBonusCategories(cfg);
  const categoryMap = new Map(categories.map(c => [c.id, c]));
  const presets = listAllBonusPresets(cfg);

  return {
    bridgeVersion: WINTER_SNOW_BONUS_BRIDGE_VERSION,
    edition: 'winter-snow',
    pluginVersion: PLUGIN_VERSION,
    revision: libraryRevision,
    autoCollect: !!cfg.autoFavorite,
    allowNsfwInRandom: !!cfg.allowNsfwInRandom,
    categories: categories.map(cat => ({
      id: cat.id,
      name: cat.name,
      builtin: cat.builtin,
      baseCategory: cat.baseCategory,
      isNsfw: !!cat.isNsfw,
      enabled: !!cat.enabled,
    })),
    presets: presets.map(preset => {
      const cat = categoryMap.get(preset.category);
      return {
        id: preset.id,
        name: preset.name,
        category: preset.category,
        categoryLabel: getBonusCategoryLabel(cfg, preset.category),
        isNsfw: !!(cat?.isNsfw || preset.category === 'nsfw'),
        enabled: !!preset.enabled,
        builtin: !!preset.builtin,
        prompt: preset.prompt,
        orientation: preset.orientation,
        restyleOutfit: !!preset.restyleOutfit,
      };
    }),
  };
}

export function getCurrentBonusChatContext(): PublicBonusChatContext {
  const ctx = getContext();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const chatId = ctx?.getCurrentChatId?.() ?? null;
  let latestAiFloor: number | null = null;
  for (let i = chat.length - 1; i >= 0; i--) {
    const msg = chat[i];
    if (msg && !msg.is_user && !msg.is_system) {
      latestAiFloor = i;
      break;
    }
  }
  if (latestAiFloor === null && chat.length > 0) {
    latestAiFloor = chat.length - 1;
  }
  const rawName = ctx?.name2?.trim() || '';
  const character =
    chatId && rawName && rawName.toLowerCase() !== 'sillytavern system' ? rawName : '';
  return {
    chatId,
    character,
    latestAiFloor,
  };
}

export function getCurrentChatBonusEntries(): PublicBonusChatEntry[] {
  const ctx = getContext();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const chatId = ctx?.getCurrentChatId?.() ?? null;
  const rawFallback = ctx?.name2?.trim() || '';
  const fallbackChar =
    rawFallback && rawFallback.toLowerCase() !== 'sillytavern system' ? rawFallback : '未命名角色';
  const results: PublicBonusChatEntry[] = [];
  const seenPath = new Set<string>();

  for (let floor = 0; floor < chat.length; floor++) {
    const message = chat[floor];
    if (!message) continue;
    const store = readStore(message);
    if (!store) continue;
    const character = message.name?.trim() || fallbackChar;

    for (const [swipeKey, bucket] of Object.entries(store)) {
      const swipeId = Number(swipeKey);
      if (!bucket || typeof bucket !== 'object') continue;
      for (const list of Object.values(bucket)) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (!entry?.path || !entry.prompt || !isBonusImageTag(entry.prompt)) continue;
          const normPath = normalizeImagePath(entry.path);
          if (!normPath || seenPath.has(normPath) || isImageMissing(normPath)) continue;
          const parsed = parseImageTagContent(entry.prompt);
          if (!parsed.bonus) continue;
          seenPath.add(normPath);
          results.push({
            path: normPath,
            rawPath: entry.path,
            character,
            chatId,
            floor,
            swipeId: Number.isFinite(swipeId) ? swipeId : 0,
            bonus: clonePublic(parsed.bonus),
            prompt: entry.prompt,
            seed: entry.seed ?? null,
            createdAt: entry.createdAt ?? 0,
            ...(entry.meta ? { meta: clonePublic(entry.meta) } : {}),
          });
        }
      }
    }
  }
  // 同时并入悬浮挂件掉落模式的当前聊天盲盒掉落记录，确保集邮册一键同步零遗漏
  for (const drop of listCurrentChatDropEntries()) {
    const normPath = normalizeImagePath(drop.path);
    if (!normPath || seenPath.has(normPath) || isImageMissing(normPath)) continue;
    seenPath.add(normPath);
    results.push({
      path: normPath,
      rawPath: drop.rawPath,
      character: drop.character || fallbackChar,
      chatId: drop.chatId || chatId,
      floor: drop.floor,
      swipeId: drop.swipeId,
      bonus: clonePublic(drop.bonus),
      prompt: drop.tag,
      seed: drop.seed ?? null,
      createdAt: drop.createdAt ?? 0,
      ...(drop.meta ? { meta: clonePublic(drop.meta) } : {}),
    });
  }
  return results;
}

function refreshAlbumBadge(): void {
  if (!activeAdapter) {
    stampAlbumState.badge = null;
    return;
  }
  if (typeof activeAdapter.getBadgeSummary !== 'function') {
    stampAlbumState.badge = null;
    return;
  }
  try {
    const raw = activeAdapter.getBadgeSummary();
    if (
      raw &&
      typeof raw === 'object' &&
      typeof raw.unlockedCount === 'number' &&
      typeof raw.totalCount === 'number'
    ) {
      stampAlbumState.badge = {
        unlockedCount: Math.max(0, Math.floor(raw.unlockedCount)),
        totalCount: Math.max(0, Math.floor(raw.totalCount)),
        ...(typeof raw.totalImages === 'number' ? { totalImages: Math.max(0, Math.floor(raw.totalImages)) } : {}),
      };
    } else {
      stampAlbumState.badge = null;
    }
  } catch (error) {
    console.warn('[柏宝绘] 读取集邮册进度摘要异常', error);
    stampAlbumState.badge = null;
  }
}

export function registerStampAlbumAdapter(adapter: StampAlbumAdapter): () => void {
  if (!adapter || typeof adapter !== 'object' || typeof adapter.open !== 'function') {
    throw new TypeError('registerAlbum 需要包含 open() 方法的适配器对象');
  }
  const normalized: StampAlbumAdapter = {
    id: typeof adapter.id === 'string' && adapter.id.trim() ? adapter.id.trim() : 'stamp-album',
    name: typeof adapter.name === 'string' && adapter.name.trim() ? adapter.name.trim() : '特典集邮册',
    version: typeof adapter.version === 'string' ? adapter.version.trim() : '',
    open: adapter.open,
    onBonusGenerated: adapter.onBonusGenerated,
    onImagesDeleted: adapter.onImagesDeleted,
    getBadgeSummary: adapter.getBadgeSummary,
  };
  activeAdapter = normalized;
  stampAlbumState.connected = true;
  stampAlbumState.id = normalized.id;
  stampAlbumState.name = normalized.name;
  stampAlbumState.version = normalized.version ?? '';
  refreshAlbumBadge();

  return () => {
    if (activeAdapter !== normalized) return;
    activeAdapter = null;
    stampAlbumState.connected = false;
    stampAlbumState.id = '';
    stampAlbumState.name = '';
    stampAlbumState.version = '';
    stampAlbumState.badge = null;
  };
}

export function isStampAlbumConnected(): boolean {
  return activeAdapter !== null;
}

export function openRegisteredStampAlbum(options?: StampAlbumOpenOptions): boolean {
  if (!activeAdapter) return false;
  try {
    activeAdapter.open(options ? clonePublic(options) : undefined);
    return true;
  } catch (error) {
    console.warn('[柏宝绘] 打开联动特典集邮册异常', error);
    return false;
  }
}

/**
 * 盲盒图片落盘后由 Card.vue 触发。
 * 返回值表示是否已存在连接的集邮册插件（方案 A：true 时不再重复写入图库「已收藏」）。
 */
export function notifyBonusImageGenerated(input: {
  rawPath: string;
  character: string;
  chatId: string | null;
  floor: number;
  swipeId: number;
  bonus: BonusTagMeta;
  prompt: string;
  seed: number | null;
  createdAt: number;
  meta?: GenerationMeta;
  autoCollect: boolean;
}): boolean {
  const cleanChar = input.character.trim();
  const safeChar =
    cleanChar && cleanChar.toLowerCase() !== 'sillytavern system' ? cleanChar : '未命名角色';
  const payload: PublicBonusGeneratedEvent = {
    path: normalizeImagePath(input.rawPath),
    rawPath: input.rawPath,
    character: safeChar,
    chatId: input.chatId,
    floor: input.floor,
    swipeId: input.swipeId,
    bonus: clonePublic(input.bonus),
    prompt: input.prompt,
    seed: input.seed,
    createdAt: input.createdAt,
    ...(input.meta ? { meta: clonePublic(input.meta) } : {}),
    autoCollect: !!input.autoCollect,
  };

  if (activeAdapter?.onBonusGenerated) {
    try {
      activeAdapter.onBonusGenerated(clonePublic(payload));
      refreshAlbumBadge();
    } catch (error) {
      console.warn('[柏宝绘] 联动集邮册 onBonusGenerated 回调异常', error);
    }
  }

  for (const listener of generatedListeners) {
    try {
      listener(clonePublic(payload));
    } catch (error) {
      console.warn('[柏宝绘] 盲盒出图订阅回调异常', error);
    }
  }
  safeWindowDispatch(WINTER_SNOW_BONUS_GENERATED_EVENT, payload);

  return activeAdapter !== null;
}

/**
 * 柏宝绘删除图片（楼层单删 / 批量清废片 / 图库删图）后通知联动集邮册同步清理。
 * 未安装集邮册时仅零开销空转，绝不干扰删图主流程。
 */
export function notifyBonusImagesDeleted(rawPaths: Iterable<string>): void {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawPaths) {
    const norm = normalizeImagePath(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    paths.push(norm);
  }
  if (!paths.length) return;

  const payload: PublicBonusImagesDeletedEvent = {
    paths,
    deletedAt: Date.now(),
  };

  if (activeAdapter?.onImagesDeleted) {
    try {
      activeAdapter.onImagesDeleted(clonePublic(payload));
      refreshAlbumBadge();
    } catch (error) {
      console.warn('[柏宝绘] 联动集邮册 onImagesDeleted 回调异常', error);
    }
  }

  for (const listener of deletedListeners) {
    try {
      listener(clonePublic(payload));
    } catch (error) {
      console.warn('[柏宝绘] 图片删除订阅回调异常', error);
    }
  }
  safeWindowDispatch(WINTER_SNOW_BONUS_IMAGES_DELETED_EVENT, payload);
}

function bindStorageDeleteHook(): void {
  if (!storageDeleteHookBound && typeof addImagesDeletedListener === 'function') {
    storageDeleteHookBound = true;
    addImagesDeletedListener(paths => notifyBonusImagesDeleted(paths));
  }
  if (!bonusBackfillHookBound && typeof addBonusFloorBackfillListener === 'function') {
    bonusBackfillHookBound = true;
    addBonusFloorBackfillListener(payload => {
      const autoCollect = !!ensureBonusSettings().autoFavorite;
      notifyBonusImageGenerated({
        ...payload,
        autoCollect,
      });
    });
  }
}

function queueLibraryChangedNotice(): void {
  if (libraryNotifyQueued) return;
  libraryNotifyQueued = true;
  queueMicrotask(() => {
    libraryNotifyQueued = false;
    libraryRevision += 1;
    if (!bridgeReady) return;
    const snapshot = getBonusLibrarySnapshot();
    for (const listener of libraryListeners) {
      try {
        listener(clonePublic(snapshot));
      } catch (error) {
        console.warn('[柏宝绘] 盲盒词库变更订阅回调异常', error);
      }
    }
    safeWindowDispatch(WINTER_SNOW_BONUS_LIBRARY_CHANGED_EVENT, snapshot);
    refreshAlbumBadge();
  });
}

function openBonusDrawFromBridge(options?: { presetId?: string; floor?: number }): boolean {
  const current = getCurrentBonusChatContext();
  const targetFloor =
    typeof options?.floor === 'number' && Number.isInteger(options.floor) && options.floor >= 0
      ? options.floor
      : current.latestAiFloor;
  if (targetFloor === null) return false;
  const presetId = typeof options?.presetId === 'string' && options.presetId.trim() ? options.presetId.trim() : undefined;
  openBonusDrawModal(targetFloor, presetId ? { initialPresetId: presetId } : {});
  return true;
}

function toBrowserImageUrl(normalizedPath: string): string {
  const clean = normalizeImagePath(normalizedPath);
  if (!clean) return '';
  return (
    '/' +
    clean
      .split('/')
      .filter(Boolean)
      .map(seg => encodeURIComponent(seg))
      .join('/')
  );
}

/** 从集邮册一键送入柏宝绘绘台（与图库灯箱同一口径：命中当前楼层自动携带回填锚点与配方）。 */
function openInStudioFromBridge(options: PublicBonusStudioOpenOptions): boolean {
  const normPath = normalizeImagePath(options?.path || '');
  if (!normPath) return false;
  const src = toBrowserImageUrl(normPath);
  if (!src) return false;
  const linkedChar =
    typeof options?.character === 'string' &&
    options.character.trim() &&
    options.character.trim() !== '未命名角色'
      ? options.character.trim()
      : undefined;

  try {
    const matched = findFloorContextByImagePath(normPath);
    if (matched) {
      sendToStudio({
        mode: 'img2img',
        sourceHint: 'floor',
        baseImageUrl: src,
        imageKey: normPath,
        prompt: matched.parsed.tag,
        nl: matched.parsed.nl,
        negative: matched.parsed.negative,
        characters: matched.parsed.characters,
        ...(matched.seed !== null ? { seed: matched.seed } : {}),
        ...(matched.meta ? { meta: matched.meta } : {}),
        floorAnchor: matched.anchor,
        ...(linkedChar ? { linkedCharName: linkedChar } : {}),
      });
      return true;
    }
    sendToStudio({
      mode: 'img2img',
      sourceHint: 'gallery',
      baseImageUrl: src,
      imageKey: normPath,
      ...(linkedChar ? { linkedCharName: linkedChar } : {}),
    });
    return true;
  } catch (error) {
    console.warn('[柏宝绘] 从集邮册打开绘台失败', error);
    return false;
  }
}

/**
 * 供集邮册直接执行图片管理删除：
 * - user/images/ 下的图片：同步删服务器原图 + 删侧写 json + 移出图库收藏 + 标记楼层 missing 隐藏破图；
 * - 早期 user/files/ 历史图：遵守 ST 约定不删磁盘原文件，仅返回 deletedFile: false。
 */
async function deleteImageFileFromBridge(rawPath: string): Promise<PublicBonusDeleteFileResult> {
  const norm = normalizeImagePath(rawPath || '');
  if (!norm) return { deletedFile: false, normalizedPath: '' };
  if (!/^user\/images\//i.test(norm)) {
    return { deletedFile: false, normalizedPath: norm };
  }
  await deleteImageFileOnly(norm);
  markImagesMissing([norm]);
  return { deletedFile: true, normalizedPath: norm };
}

function createWinterSnowBonusBridge(): STBaiBaiWinterSnowBonusBridge {
  return Object.freeze({
    bridgeVersion: WINTER_SNOW_BONUS_BRIDGE_VERSION,
    edition: 'winter-snow' as const,
    pluginVersion: PLUGIN_VERSION,
    getBonusLibrary: () => clonePublic(getBonusLibrarySnapshot()),
    getCurrentContext: () => clonePublic(getCurrentBonusChatContext()),
    getCurrentChatBonusEntries: () => clonePublic(getCurrentChatBonusEntries()),
    registerAlbum: (adapter: StampAlbumAdapter) => registerStampAlbumAdapter(adapter),
    notifyAlbumUpdated: () => refreshAlbumBadge(),
    subscribeLibraryChange(listener: BonusLibraryListener) {
      if (typeof listener !== 'function') throw new TypeError('subscribeLibraryChange listener 必须是函数');
      libraryListeners.add(listener);
      return () => libraryListeners.delete(listener);
    },
    subscribeBonusGenerated(listener: BonusGeneratedListener) {
      if (typeof listener !== 'function') throw new TypeError('subscribeBonusGenerated listener 必须是函数');
      generatedListeners.add(listener);
      return () => generatedListeners.delete(listener);
    },
    subscribeImagesDeleted(listener: BonusImagesDeletedListener) {
      if (typeof listener !== 'function') throw new TypeError('subscribeImagesDeleted listener 必须是函数');
      deletedListeners.add(listener);
      return () => deletedListeners.delete(listener);
    },
    openBonusDraw: (options?: { presetId?: string; floor?: number }) => openBonusDrawFromBridge(options),
    openInStudio: (options: PublicBonusStudioOpenOptions) => openInStudioFromBridge(options),
    deleteImageFile: (rawPath: string) => deleteImageFileFromBridge(rawPath),
  });
}

export function registerWinterSnowBonusBridge(): void {
  bindStorageDeleteHook();
  if (bridgeRegistered) return;
  bridgeRegistered = true;

  libraryRevision += 1;
  const bridge = createWinterSnowBonusBridge();
  (
    globalThis as typeof globalThis & { STBaiBaiWinterSnowBonus?: STBaiBaiWinterSnowBonusBridge }
  ).STBaiBaiWinterSnowBonus = bridge;

  watch(
    () => ensureBonusSettings(),
    () => queueLibraryChangedNotice(),
    { deep: true },
  );

  bridgeReady = true;
  safeWindowDispatch(WINTER_SNOW_BONUS_READY_EVENT, {
    bridgeVersion: WINTER_SNOW_BONUS_BRIDGE_VERSION,
    edition: 'winter-snow',
    pluginVersion: PLUGIN_VERSION,
    revision: libraryRevision,
  });
  console.log(`[柏宝绘·二创冬雪版] 盲盒联动桥已就绪 v${WINTER_SNOW_BONUS_BRIDGE_VERSION}`);
}

/** 测试辅助：复位适配器与监听器状态，不影响真实生产流程。 */
export function resetStampAlbumBridgeForTest(): void {
  activeAdapter = null;
  stampAlbumState.connected = false;
  stampAlbumState.id = '';
  stampAlbumState.name = '';
  stampAlbumState.version = '';
  stampAlbumState.badge = null;
  libraryListeners.clear();
  generatedListeners.clear();
  deletedListeners.clear();
}
