import { computed, reactive } from 'vue';
import type { BonusTagMeta } from '@/autoTag/bonusPresets';
import { isImageMissing, normalizeImagePath } from '@/floor/missingImages';
import {
  addImagesDeletedListener,
  deleteImageFileOnly,
  promptHash,
  type SlotVersionEntry,
} from '@/floor/storage';
import type { GenerationMeta } from '@/generationMeta';
import { getContext } from '@/st/context';

/**
 * 画集特典「悬浮挂件掉落模式」响应式掉落收件箱（方案 A · 轻盈无冗余 + 同槽多版本对比历史）。
 *
 * 设计口径：
 * - 图片本体在画完时即直接落盘进 user/images/柏宝绘_<角色名>/ 图库与侧写 json（并自动收藏/推送集邮册）；
 * - 掉落袋纯粹承担「待拆收件箱 + 刚拆一批防误关回顾」，彻底取消条数上限截断与「清理已拆」心智负担：
 *   1) 未拆掉落：无论攒了 1 张还是 50 张，全部完整保留永不截断；
 *   2) 一次性拆盒：点开礼盒只播 1 次开盒动画，将全部未拆条目一次性全部拆开（并保留该楼已拆批次供翻看/AI重写/重绘）；
 *   3) 同楼层保活、跨楼自动顶替：同一楼层提前拆开第 1 张后，该楼后续新掉落（或多抽补抽）不会顶掉已拆条目，拆开新掉落后直接聚焦新图且同楼全部缩略图一并保留；仅当新楼层掉落到来时，才自动顶替掉旧楼层已拆完的旧批次（原图早已永久保存在图库「特典」与集邮册中）；
 *   4) 重绘与修改提示词重绘均向该条目的 versions 追加新版本（绝不覆写旧图），与楼层卡片共用右上角 ⋯、
 *      右下角 ◀ 1/2 ▶ 翻页胶囊及全站同一套 SlotCompareModal 并排对比与恢复旧词能力。
 * - 按当前聊天独立持久化至 chatMetadata.bbiBonusDrops（辅以轻量 localStorage 缓存保底），绝不污染楼层正文。
 */

export const CHAT_META_BONUS_DROPS_KEY = 'bbiBonusDrops';
const LOCAL_CACHE_KEY = 'bbi.bonusDrops.cache.v1';
const MAX_LOCAL_CACHED_CHATS = 8;

export interface BonusDropVersion {
  generationId: string;
  /** 归一化后的静态路径（无前导斜杠） */
  path: string;
  /** 原始落盘路径（含前导斜杠，供 <img> src 使用） */
  rawPath: string;
  /** 生成该张图时使用的完整 <bbi_image> 原文（供跨版本对比提示词与一键恢复旧词） */
  prompt: string;
  seed: number | null;
  createdAt: number;
  meta?: GenerationMeta;
}

export interface BonusDropItem {
  id: string;
  chatId: string;
  floor: number;
  swipeId: number;
  /** 当前展示版本的归一化静态路径（无前导斜杠） */
  path: string;
  /** 当前展示版本的原始落盘路径（形如 /user/images/...） */
  rawPath: string;
  /** 当前有效提示词（完整 <bbi_image> 原文，改词但未重绘时与当前展示图的 prompt 不同，触发「旧提示词」提示） */
  tag: string;
  bonus: BonusTagMeta;
  seed: number | null;
  createdAt: number;
  opened: boolean;
  /** 角色分组名（排除 SillyTavern System） */
  character: string;
  meta?: GenerationMeta;
  /** 该掉落特典的全部历史出图版本（按生成时间升序：旧图在左、新图在右，与楼层卡片一致） */
  versions?: BonusDropVersion[];
  /** 当前选中查看的版本 generationId */
  activeGenId?: string;
}

function makeGenId(): string {
  return `bdv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function toPlainJson<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function sanitizeVersion(raw: unknown, fallbackPrompt: string): BonusDropVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawPath =
    typeof r.rawPath === 'string' && r.rawPath.trim()
      ? r.rawPath.trim()
      : typeof r.path === 'string'
        ? r.path.trim()
        : '';
  const path = normalizeImagePath(rawPath);
  if (!path) return null;
  const generationId =
    typeof r.generationId === 'string' && r.generationId.trim() ? r.generationId.trim() : makeGenId();
  const prompt = typeof r.prompt === 'string' && r.prompt.trim() ? r.prompt.trim() : fallbackPrompt;
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? r.seed : null;
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
  return {
    generationId,
    path,
    rawPath: rawPath.startsWith('/') ? rawPath : `/${path}`,
    prompt,
    seed,
    createdAt,
    ...(r.meta && typeof r.meta === 'object' ? { meta: toPlainJson(r.meta as GenerationMeta) } : {}),
  };
}

/** 归一化某条掉落记录的全部历史版本（兼容早期无 versions 字段的单图记录，按时间升序去重）。 */
export function resolveDropVersions(item: BonusDropItem): BonusDropVersion[] {
  const out: BonusDropVersion[] = [];
  const seenKey = new Set<string>();
  const rawList = Array.isArray(item.versions) && item.versions.length > 0 ? item.versions : null;
  if (rawList) {
    for (const v of rawList) {
      if (!v?.path) continue;
      const key = `${v.generationId}|${v.path}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      out.push(v);
    }
  }
  if (!out.length && item.path) {
    out.push({
      generationId: item.activeGenId || `${item.id}_v0`,
      path: normalizeImagePath(item.path),
      rawPath: item.rawPath.startsWith('/') ? item.rawPath : `/${normalizeImagePath(item.path)}`,
      prompt: item.tag,
      seed: item.seed,
      createdAt: item.createdAt,
      ...(item.meta ? { meta: item.meta } : {}),
    });
  }
  return out.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

/**
 * 把某条掉落特典的全部历史版本转成全站通用的 SlotVersionEntry[]（按时间降序，最新在前），
 * 供 SlotCompareModal 零改动直接渲染并排对比、提示词差异高亮、恢复旧词与批量清废片。
 */
export function buildDropCompareEntries(item: BonusDropItem): SlotVersionEntry[] {
  const currentHash = promptHash(item.tag);
  const versions = resolveDropVersions(item).filter(v => !isImageMissing(v.path));
  return [...versions]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map(v => {
      const bucketHash = promptHash(v.prompt || item.tag);
      return {
        bucketHash,
        isCurrentVersion: bucketHash === currentHash,
        entry: {
          generationId: v.generationId,
          path: v.rawPath.startsWith('/') ? v.rawPath : `/${v.path}`,
          prompt: v.prompt || item.tag,
          seed: v.seed,
          status: 'ready' as const,
          createdAt: v.createdAt,
          ...(v.meta ? { meta: v.meta } : {}),
        },
      };
    });
}

function syncItemFromVersions(
  item: BonusDropItem,
  versions: BonusDropVersion[],
  preferredGenId?: string,
): BonusDropItem | null {
  const sorted = [...versions].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (!sorted.length) return null;
  const active =
    (preferredGenId ? sorted.find(v => v.generationId === preferredGenId) : null) ??
    (item.activeGenId ? sorted.find(v => v.generationId === item.activeGenId) : null) ??
    sorted[sorted.length - 1];
  return {
    ...item,
    path: active.path,
    rawPath: active.rawPath,
    seed: active.seed,
    createdAt: active.createdAt,
    ...(active.meta ? { meta: active.meta } : { meta: undefined }),
    versions: sorted,
    activeGenId: active.generationId,
  };
}

/**
 * 纯函数：向一条掉落记录追加新的出图版本（重绘或改词重绘后调用），旧版本完整保留供对比与翻页。
 */
export function appendVersionToDrop(
  item: BonusDropItem,
  input: {
    generationId?: string;
    rawPath: string;
    prompt: string;
    seed: number | null;
    createdAt: number;
    meta?: GenerationMeta;
  },
  opts?: { tag?: string; bonus?: BonusTagMeta },
): BonusDropItem {
  const existing = resolveDropVersions(item);
  const path = normalizeImagePath(input.rawPath);
  const nextVer: BonusDropVersion = {
    generationId: input.generationId?.trim() || makeGenId(),
    path,
    rawPath: input.rawPath.startsWith('/') ? input.rawPath : `/${path}`,
    prompt: input.prompt.trim() || opts?.tag?.trim() || item.tag,
    seed: input.seed,
    createdAt: input.createdAt,
    ...(input.meta ? { meta: toPlainJson(input.meta) } : {}),
  };
  const merged = [...existing.filter(v => v.generationId !== nextVer.generationId), nextVer];
  const updated: BonusDropItem = {
    ...item,
    tag: opts?.tag?.trim() || nextVer.prompt || item.tag,
    bonus: opts?.bonus ? toPlainJson(opts.bonus) : item.bonus,
  };
  return syncItemFromVersions(updated, merged, nextVer.generationId) ?? updated;
}

function sanitizeDropItem(raw: unknown, fallbackChatId: string): BonusDropItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawPath =
    typeof r.rawPath === 'string' && r.rawPath.trim()
      ? r.rawPath.trim()
      : typeof r.path === 'string'
        ? r.path.trim()
        : '';
  const path = normalizeImagePath(rawPath);
  const tag = typeof r.tag === 'string' ? r.tag.trim() : '';
  const bonus = r.bonus && typeof r.bonus === 'object' ? (r.bonus as BonusTagMeta) : null;
  if (!tag || !bonus?.presetId || !bonus?.title) return null;

  const id =
    typeof r.id === 'string' && r.id.trim()
      ? r.id.trim()
      : `bd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const floor = typeof r.floor === 'number' && Number.isInteger(r.floor) && r.floor >= 0 ? r.floor : 0;
  const swipeId = typeof r.swipeId === 'number' && Number.isInteger(r.swipeId) && r.swipeId >= 0 ? r.swipeId : 0;
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? r.seed : null;
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
  const character =
    typeof r.character === 'string' &&
    r.character.trim() &&
    r.character.trim().toLowerCase() !== 'sillytavern system'
      ? r.character.trim()
      : '未命名角色';

  const rawVersions = Array.isArray(r.versions)
    ? r.versions
        .map(v => sanitizeVersion(v, tag))
        .filter((v): v is BonusDropVersion => v !== null)
        .filter(v => !isImageMissing(v.path))
    : [];

  let versions = rawVersions;
  if (!versions.length) {
    if (!path || isImageMissing(path)) return null;
    versions = [
      {
        generationId:
          typeof r.activeGenId === 'string' && r.activeGenId.trim() ? r.activeGenId.trim() : `${id}_v0`,
        path,
        rawPath: rawPath.startsWith('/') ? rawPath : `/${path}`,
        prompt: tag,
        seed,
        createdAt,
        ...(r.meta && typeof r.meta === 'object' ? { meta: toPlainJson(r.meta as GenerationMeta) } : {}),
      },
    ];
  }

  const base: BonusDropItem = {
    id,
    chatId: typeof r.chatId === 'string' && r.chatId.trim() ? r.chatId.trim() : fallbackChatId,
    floor,
    swipeId,
    path: versions[versions.length - 1].path,
    rawPath: versions[versions.length - 1].rawPath,
    tag,
    bonus: toPlainJson(bonus),
    seed,
    createdAt,
    opened: Boolean(r.opened),
    character,
    ...(r.meta && typeof r.meta === 'object' ? { meta: toPlainJson(r.meta as GenerationMeta) } : {}),
    versions,
    activeGenId: typeof r.activeGenId === 'string' && r.activeGenId.trim() ? r.activeGenId.trim() : undefined,
  };

  return syncItemFromVersions(base, versions, base.activeGenId);
}

/**
 * 方案 A 纯函数收件箱规则（同楼层保活）：
 * - 去重并按创建时间降序；
 * - 若存在未拆掉落：未拆掉落全部完整保留（不设任何条数截断），同时保留与未拆项处于同一楼层的已拆条目
 *   （避免同楼多张掉落提前偷看第 1 张后，后续张画完顶掉第 1 张），仅自动顶替掉其他旧楼层的已拆旧批次；
 * - 若全部已拆：保留当前已拆批次，防误关弹窗还能回头重绘/AI重写/版本对比。
 */
export function normalizeBonusInbox(items: readonly BonusDropItem[]): BonusDropItem[] {
  const deduped: BonusDropItem[] = [];
  const seenIds = new Set<string>();
  const sorted = [...items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  for (const item of sorted) {
    if (!item?.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    deduped.push(item);
  }
  const unopened = deduped.filter(i => !i.opened);
  if (unopened.length > 0) {
    const activeFloors = new Set(unopened.map(i => i.floor));
    return deduped.filter(i => !i.opened || activeFloors.has(i.floor));
  }
  return deduped;
}

interface LocalDropCache {
  order: string[];
  byChat: Record<string, BonusDropItem[]>;
}

function readLocalCache(): LocalDropCache {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return { order: [], byChat: {} };
    const parsed = JSON.parse(raw) as Partial<LocalDropCache>;
    return {
      order: Array.isArray(parsed.order) ? parsed.order.filter((x): x is string => typeof x === 'string') : [],
      byChat: parsed.byChat && typeof parsed.byChat === 'object' ? parsed.byChat : {},
    };
  } catch {
    return { order: [], byChat: {} };
  }
}

function writeLocalCache(chatId: string, items: BonusDropItem[]): void {
  if (!chatId) return;
  try {
    const cache = readLocalCache();
    cache.order = [chatId, ...cache.order.filter(id => id !== chatId)].slice(0, MAX_LOCAL_CACHED_CHATS);
    cache.byChat[chatId] = toPlainJson(items);
    const keepSet = new Set(cache.order);
    for (const k of Object.keys(cache.byChat)) {
      if (!keepSet.has(k)) delete cache.byChat[k];
    }
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

const state = reactive<{ chatId: string; items: BonusDropItem[] }>({
  chatId: '',
  items: [],
});

/** 会话级轻量近楼防重记录（即使旧已拆批次被顶替，近 2 楼掉落过的 presetId 仍防连续撞款）。 */
const recentDroppedByChat = new Map<string, Array<{ floor: number; presetId: string }>>();

function rememberRecentDrop(chatId: string, floor: number, presetId: string): void {
  if (!chatId || !presetId) return;
  const list = recentDroppedByChat.get(chatId) ?? [];
  list.push({ floor, presetId });
  if (list.length > 40) list.splice(0, list.length - 40);
  recentDroppedByChat.set(chatId, list);
}

let bound = false;

function resolveActiveChatId(): string {
  return getContext()?.getCurrentChatId?.() ?? '';
}

function persistCurrentChatDrops(): void {
  const ctx = getContext();
  const chatId = state.chatId || resolveActiveChatId();
  if (!chatId) return;
  const plain = toPlainJson(state.items);
  if (ctx?.chatMetadata && ctx.getCurrentChatId?.() === chatId) {
    if (plain.length > 0) {
      ctx.chatMetadata[CHAT_META_BONUS_DROPS_KEY] = plain;
    } else {
      delete ctx.chatMetadata[CHAT_META_BONUS_DROPS_KEY];
    }
    if (typeof ctx.saveMetadataDebounced === 'function') {
      ctx.saveMetadataDebounced();
    } else {
      void ctx.saveChat?.();
    }
  }
  writeLocalCache(chatId, plain);
}

/** 从当前聊天的 chatMetadata（及本地缓存兜底）重新载入掉落收件箱。 */
export function reloadBonusDropsForCurrentChat(): void {
  const ctx = getContext();
  const chatId = ctx?.getCurrentChatId?.() ?? '';
  state.chatId = chatId;
  if (!chatId) {
    state.items = [];
    return;
  }

  let rawList: unknown = ctx?.chatMetadata?.[CHAT_META_BONUS_DROPS_KEY];
  if (!Array.isArray(rawList)) {
    rawList = readLocalCache().byChat[chatId];
  }

  const clean: BonusDropItem[] = [];
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      const item = sanitizeDropItem(entry, chatId);
      if (item) clean.push(item);
    }
  }
  state.items = normalizeBonusInbox(clean);
}

function ensureSyncedChat(): string {
  const chatId = resolveActiveChatId();
  if (chatId !== state.chatId) {
    reloadBonusDropsForCurrentChat();
  }
  return chatId;
}

/**
 * 新增一条新掉落：未拆掉落全部保留，若袋内此前存有已拆旧批次则自动顶替掉（原图在图库与集邮册永久安全）。
 */
export function addBonusDrop(
  input: Omit<BonusDropItem, 'id' | 'path' | 'opened'> & { id?: string; opened?: boolean },
): BonusDropItem | null {
  const targetChatId = input.chatId || resolveActiveChatId();
  const item = sanitizeDropItem(
    {
      ...input,
      id: input.id || `bd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      path: normalizeImagePath(input.rawPath),
      opened: input.opened ?? false,
    },
    targetChatId,
  );
  if (!item) return null;

  rememberRecentDrop(targetChatId, item.floor, item.bonus.presetId);

  const activeChatId = ensureSyncedChat();
  if (targetChatId === activeChatId) {
    state.items = normalizeBonusInbox([item, ...state.items]);
    persistCurrentChatDrops();
  } else if (targetChatId) {
    const cache = readLocalCache();
    const prev = Array.isArray(cache.byChat[targetChatId])
      ? cache.byChat[targetChatId]
          .map(x => sanitizeDropItem(x, targetChatId))
          .filter((x): x is BonusDropItem => Boolean(x))
      : [];
    writeLocalCache(targetChatId, normalizeBonusInbox([item, ...prev]));
  }
  return item;
}

/**
 * 一次性拆开当前全部未拆掉落（只播 1 次盲盒动画后调用）：
 * 全部未拆标为 opened=true，并与同楼层此前已拆条目一并保留供翻看/重绘/AI重写/对比；
 * 仅返回本次新拆出的条目（供舞台把大图聚焦到刚揭晓的新图上）。
 */
export function openAllUnopenedBonusDrops(): BonusDropItem[] {
  ensureSyncedChat();
  const unopened = state.items.filter(i => !i.opened);
  if (!unopened.length) return [];
  const openedFloors = new Set(unopened.map(i => i.floor));
  const newlyOpened = unopened.map(i => ({ ...i, opened: true }));
  const keptSameFloorOpened = state.items.filter(i => i.opened && openedFloors.has(i.floor));
  state.items = [...newlyOpened, ...keptSameFloorOpened].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
  );
  persistCurrentChatDrops();
  return newlyOpened;
}

/** 重绘或改词重绘后，向该条掉落记录追加新版本（旧版本完整留存供右下角 1/2 翻页与并排对比）。 */
export function appendBonusDropVersion(
  id: string,
  version: {
    generationId?: string;
    rawPath: string;
    prompt: string;
    seed: number | null;
    createdAt: number;
    meta?: GenerationMeta;
  },
  opts?: { tag?: string; bonus?: BonusTagMeta },
): BonusDropItem | null {
  ensureSyncedChat();
  const idx = state.items.findIndex(i => i.id === id);
  if (idx < 0) return null;
  const next = appendVersionToDrop(state.items[idx], version, opts);
  const copy = [...state.items];
  copy[idx] = next;
  state.items = copy;
  persistCurrentChatDrops();
  return next;
}

/** 切换某条掉落当前展示的历史版本（保留当前有效 tag 不被旧版本覆盖，方便比对与标示旧提示词）。 */
export function selectBonusDropVersion(id: string, generationId: string): BonusDropItem | null {
  ensureSyncedChat();
  const idx = state.items.findIndex(i => i.id === id);
  if (idx < 0) return null;
  const cur = state.items[idx];
  const versions = resolveDropVersions(cur);
  if (!versions.some(v => v.generationId === generationId)) return null;
  const next = syncItemFromVersions(cur, versions, generationId);
  if (!next) return null;
  const copy = [...state.items];
  copy[idx] = next;
  state.items = copy;
  persistCurrentChatDrops();
  return next;
}

/** 仅更新当前有效提示词（例如编辑提示词点「应用」或对比窗点「恢复此版本提示词」），不丢旧图。 */
export function updateBonusDropPrompt(id: string, nextTag: string): BonusDropItem | null {
  ensureSyncedChat();
  const idx = state.items.findIndex(i => i.id === id);
  if (idx < 0) return null;
  const clean = nextTag.trim();
  if (!clean) return null;
  const cur = state.items[idx];
  const versions = resolveDropVersions(cur);
  const targetHash = promptHash(clean);
  // 若该提示词恰好匹配某个已有历史版本（例如「恢复旧词」），无缝切到该词桶最新的一张图！
  const matched = [...versions]
    .reverse()
    .find(v => promptHash(v.prompt || cur.tag) === targetHash);
  const next = syncItemFromVersions(
    { ...cur, tag: clean },
    versions,
    matched?.generationId ?? cur.activeGenId,
  );
  if (!next) return null;
  const copy = [...state.items];
  copy[idx] = next;
  state.items = copy;
  persistCurrentChatDrops();
  return next;
}

export function updateBonusDrop(
  id: string,
  patch: Partial<Pick<BonusDropItem, 'path' | 'rawPath' | 'tag' | 'bonus' | 'seed' | 'createdAt' | 'meta' | 'opened'>>,
): BonusDropItem | null {
  ensureSyncedChat();
  const idx = state.items.findIndex(i => i.id === id);
  if (idx < 0) return null;
  const cur = state.items[idx];
  if (patch.tag && !patch.rawPath && !patch.path && !patch.bonus && patch.opened === undefined) {
    return updateBonusDropPrompt(id, patch.tag);
  }
  const nextRawPath = patch.rawPath ?? patch.path ?? cur.rawPath;
  const next = sanitizeDropItem(
    {
      ...cur,
      ...patch,
      rawPath: nextRawPath,
      path: normalizeImagePath(nextRawPath),
    },
    cur.chatId,
  );
  if (!next) return null;
  const copy = [...state.items];
  copy[idx] = next;
  state.items = copy;
  persistCurrentChatDrops();
  return next;
}

/**
 * 删除某条掉落记录中的指定一个或多个历史版本（支持从对比弹窗批量清废片或点右上角删当前张）。
 * 返回实际移除的张数；若该条目全部版本都被清空，则自动将整条掉落移出收件箱。
 */
export async function deleteBonusDropVersions(
  id: string,
  generationIds: readonly string[],
  opts?: { deleteFiles?: boolean },
): Promise<number> {
  ensureSyncedChat();
  const idx = state.items.findIndex(i => i.id === id);
  if (idx < 0 || !generationIds.length) return 0;
  const cur = state.items[idx];
  const dropSet = new Set(generationIds);
  const versions = resolveDropVersions(cur);
  const removed = versions.filter(v => dropSet.has(v.generationId));
  if (!removed.length) return 0;
  const kept = versions.filter(v => !dropSet.has(v.generationId));

  if (kept.length === 0) {
    state.items = state.items.filter(i => i.id !== id);
  } else {
    const curPos = versions.findIndex(v => v.generationId === cur.activeGenId);
    const fallbackVer = kept[Math.min(Math.max(0, curPos), kept.length - 1)] ?? kept[kept.length - 1];
    const next = syncItemFromVersions(cur, kept, fallbackVer.generationId);
    const copy = [...state.items];
    if (next) copy[idx] = next;
    else copy.splice(idx, 1);
    state.items = copy;
  }
  persistCurrentChatDrops();

  if (opts?.deleteFiles) {
    for (const v of removed) {
      if (!v.path) continue;
      try {
        await deleteImageFileOnly(v.path);
      } catch (error) {
        console.warn('[柏宝绘] 删除掉落特典图片文件失败', v.path, error);
      }
    }
  }
  return removed.length;
}

export async function removeBonusDrop(id: string, opts?: { deleteFile?: boolean }): Promise<boolean> {
  ensureSyncedChat();
  const target = state.items.find(i => i.id === id);
  if (!target) return false;
  const versions = resolveDropVersions(target);
  state.items = state.items.filter(i => i.id !== id);
  persistCurrentChatDrops();
  if (opts?.deleteFile) {
    for (const v of versions) {
      if (!v.path) continue;
      try {
        await deleteImageFileOnly(v.path);
      } catch (error) {
        console.warn('[柏宝绘] 删除掉落特典图片文件失败', v.path, error);
      }
    }
  }
  return true;
}

/** 供 runner.ts 近 2 楼盲盒防重冷却读取：收集当前聊天掉落袋及近期记录中 floor 附近的 presetId。 */
export function listDropPresetIdsNearFloor(floor: number, windowSize = 2): string[] {
  const chatId = ensureSyncedChat();
  const minFloor = Math.max(0, floor - windowSize);
  const ids = new Set<string>();
  for (const item of state.items) {
    if (item.floor >= minFloor && item.floor <= floor && item.bonus?.presetId) {
      ids.add(item.bonus.presetId);
    }
  }
  for (const rec of recentDroppedByChat.get(chatId) ?? []) {
    if (rec.floor >= minFloor && rec.floor <= floor && rec.presetId) {
      ids.add(rec.presetId);
    }
  }
  return [...ids];
}

/** 供 stampAlbumBridge 同步当前聊天历史解锁：返回掉落收件箱里所有有效条目（含多版本重绘图）。 */
export function listCurrentChatDropEntries(): BonusDropItem[] {
  ensureSyncedChat();
  const out: BonusDropItem[] = [];
  for (const item of state.items) {
    const versions = resolveDropVersions(item).filter(v => !isImageMissing(v.path));
    for (const v of versions) {
      out.push({
        ...item,
        path: v.path,
        rawPath: v.rawPath,
        tag: v.prompt || item.tag,
        seed: v.seed,
        createdAt: v.createdAt,
        ...(v.meta ? { meta: v.meta } : {}),
      });
    }
  }
  return out;
}

export const currentChatBonusDrops = computed(() => state.items);
export const unopenedBonusDrops = computed(() => state.items.filter(i => !i.opened));
export const unopenedBonusDropCount = computed(() => unopenedBonusDrops.value.length);
export const lastOpenedBonusDrops = computed(() => state.items.filter(i => i.opened));

/** 绑定聊天切换与全局删图通知监听（幂等，在 index.ts 启动时调用一次）。 */
export function bindBonusDropStore(): void {
  if (bound) return;
  bound = true;
  reloadBonusDropsForCurrentChat();

  const ctx = getContext();
  const chatChanged = ctx?.eventTypes?.CHAT_CHANGED;
  if (ctx?.eventSource && chatChanged) {
    ctx.eventSource.on(chatChanged, () => {
      reloadBonusDropsForCurrentChat();
    });
  }

  addImagesDeletedListener(deletedPaths => {
    if (!deletedPaths.length || !state.items.length) return;
    const removedSet = new Set(deletedPaths.map(normalizeImagePath));
    let changed = false;
    const nextList: BonusDropItem[] = [];
    for (const item of state.items) {
      const versions = resolveDropVersions(item);
      const kept = versions.filter(v => !removedSet.has(normalizeImagePath(v.path)));
      if (kept.length !== versions.length) {
        changed = true;
        if (kept.length > 0) {
          const synced = syncItemFromVersions(item, kept);
          if (synced) nextList.push(synced);
        }
      } else {
        nextList.push(item);
      }
    }
    if (changed) {
      state.items = nextList;
      persistCurrentChatDrops();
    }
  });
}
