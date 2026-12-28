import { normalizeImagePath } from '@/floor/missingImages';
import { isBonusImageTag, isPropImageTag } from '@/st/imageTagRegex';

/** 图库剧情页的图片固有来源类型（互斥三选一）。 */
export type GalleryMediaKind = 'story' | 'bonus' | 'prop';

/** 未进管理（浏览态）顶部单选筛选。 */
export type GalleryBrowseFilter = 'all' | 'story' | 'bonus' | 'favorite' | 'prop';

/** 管理态收藏过滤模式：all = 不过滤，exclude = 排除已收藏，only = 仅看已收藏。 */
export type GalleryFavoriteMode = 'all' | 'exclude' | 'only';

/** 管理态顶部多选筛选与排除条件。 */
export interface GalleryManageFilter {
  story: boolean;
  bonus: boolean;
  prop: boolean;
  favoriteMode: GalleryFavoriteMode;
}

export const GALLERY_KIND_CACHE_KEY = 'bbi.ui.galleryKindCache.v1';
export const STAMP_ALBUM_DATA_URL = '/user/files/bonus_stamp_album_v1.json';
const MAX_LOCAL_CACHE_ENTRIES = 20_000;

type CompactKind = 's' | 'b' | 'p';

function toCompact(kind: GalleryMediaKind): CompactKind {
  if (kind === 'bonus') return 'b';
  if (kind === 'prop') return 'p';
  return 's';
}

function fromCompact(code: unknown): GalleryMediaKind | null {
  if (code === 'b') return 'bonus';
  if (code === 'p') return 'prop';
  if (code === 's') return 'story';
  return null;
}

/** 按生图 tag 原文判定固有来源类型（特典 > 道具卡 > 普通剧情）。 */
export function classifyTagKind(rawTag: string): GalleryMediaKind {
  if (!rawTag) return 'story';
  if (isBonusImageTag(rawTag)) return 'bonus';
  if (isPropImageTag(rawTag)) return 'prop';
  return 'story';
}

/** 从浏览态单选无缝映射为进入管理态时的多选过滤条件（非收藏态默认开启「排除已收藏」防误删）。 */
export function browseToManageFilter(browse: GalleryBrowseFilter): GalleryManageFilter {
  if (browse === 'story') {
    return { story: true, bonus: false, prop: false, favoriteMode: 'exclude' };
  }
  if (browse === 'bonus') {
    return { story: false, bonus: true, prop: false, favoriteMode: 'exclude' };
  }
  if (browse === 'prop') {
    return { story: false, bonus: false, prop: true, favoriteMode: 'exclude' };
  }
  if (browse === 'favorite') {
    return { story: true, bonus: true, prop: true, favoriteMode: 'only' };
  }
  return { story: true, bonus: true, prop: true, favoriteMode: 'exclude' };
}

/** 浏览态筛选判定。 */
export function matchesBrowseFilter(
  kind: GalleryMediaKind,
  isFavorite: boolean,
  filter: GalleryBrowseFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'favorite') return isFavorite;
  return kind === filter;
}

/** 管理态多选 + 收藏排除判定。 */
export function matchesManageFilter(
  kind: GalleryMediaKind,
  isFavorite: boolean,
  filter: GalleryManageFilter,
): boolean {
  if (filter.favoriteMode === 'exclude' && isFavorite) return false;
  if (filter.favoriteMode === 'only' && !isFavorite) return false;
  return filter[kind];
}

/** 判断管理态是否存在生效中的类型或收藏过滤。 */
export function isManageFilterActive(filter: GalleryManageFilter): boolean {
  return !(filter.story && filter.bonus && filter.prop && filter.favoriteMode === 'all');
}

/** 从 localStorage 读取已扫描老图的分类缓存（仅记录曾经读取过侧写 .json 或已知的定性结果）。 */
export function loadKindScanCache(): Map<string, GalleryMediaKind> {
  const out = new Map<string, GalleryMediaKind>();
  try {
    const raw = localStorage.getItem(GALLERY_KIND_CACHE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const kind = fromCompact(val);
      const norm = normalizeImagePath(key);
      if (norm && kind) out.set(norm, kind);
    }
  } catch {
    /* 缓存损坏或 localStorage 不可用时安全回落空表 */
  }
  return out;
}

/** 持久化已扫描老图的分类缓存，超量时按 FIFO 裁剪最早条目。 */
export function saveKindScanCache(cache: ReadonlyMap<string, GalleryMediaKind>): void {
  try {
    const entries = [...cache.entries()];
    const sliced =
      entries.length > MAX_LOCAL_CACHE_ENTRIES
        ? entries.slice(entries.length - MAX_LOCAL_CACHE_ENTRIES)
        : entries;
    const obj: Record<string, CompactKind> = {};
    for (const [k, v] of sliced) {
      obj[k] = toCompact(v);
    }
    localStorage.setItem(GALLERY_KIND_CACHE_KEY, JSON.stringify(obj));
  } catch {
    /* 静默降级为内存态 */
  }
}

/**
 * 尝试轻量读取联动特典集邮册索引文件（最多 1 次请求，404 或失败静默返回空数组）。
 * 用于在未展开角色、跨聊天场景下秒级认出全部已入册的特典盲盒图片。
 */
export async function fetchStampAlbumBonusPaths(timeoutMs = 3500): Promise<string[]> {
  if (typeof fetch !== 'function') return [];
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetch(STAMP_ALBUM_DATA_URL, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) return [];
    const data = (await response.json()) as {
      slots?: Record<string, { images?: Array<{ path?: unknown }> }>;
    };
    if (!data || typeof data !== 'object' || !data.slots || typeof data.slots !== 'object') {
      return [];
    }
    const out = new Set<string>();
    for (const slot of Object.values(data.slots)) {
      if (!slot || !Array.isArray(slot.images)) continue;
      for (const img of slot.images) {
        if (typeof img?.path !== 'string' || !img.path.trim()) continue;
        const norm = normalizeImagePath(img.path);
        if (norm) out.add(norm);
      }
    }
    return [...out];
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface DeleteConfirmSummaryOptions {
  count: number;
  favoriteCount: number;
  bonusCount: number;
  propCount: number;
  protectedSkipped?: {
    bonus: number;
    prop: number;
  };
  single?: boolean;
}

/** 生成带分类身份与保护提醒的删除确认文案（批量删与灯箱单删共用同一口径）。 */
export function buildGalleryDeleteConfirmText(opts: DeleteConfirmSummaryOptions): string {
  const parts: string[] = [];
  const skippedBonus = opts.protectedSkipped?.bonus ?? 0;
  const skippedProp = opts.protectedSkipped?.prop ?? 0;
  if (skippedBonus > 0 || skippedProp > 0) {
    const skippedLabels: string[] = [];
    if (skippedBonus > 0) skippedLabels.push(`${skippedBonus} 张存量特典盲盒`);
    if (skippedProp > 0) skippedLabels.push(`${skippedProp} 张存量剧情道具卡`);
    parts.push(`已自动核验并保护 ${skippedLabels.join('、')}，不纳入本次删除。`);
  }

  parts.push(
    opts.single
      ? '将从磁盘删除这张图片及其提示词侧写文件，无法恢复。'
      : `将从磁盘删除这 ${opts.count} 张图片及其提示词侧写文件，无法恢复。`,
  );

  const notices: string[] = [];
  if (opts.favoriteCount > 0) {
    notices.push(
      opts.single
        ? '• 已收藏图片（删除后将同步移出图库收藏）'
        : `• 已收藏图片：${opts.favoriteCount} 张（删除后将同步移出图库收藏）`,
    );
  }
  if (opts.bonusCount > 0) {
    notices.push(
      opts.single
        ? '• 特典盲盒（删除后将同步移出特典集邮册）'
        : `• 特典盲盒：${opts.bonusCount} 张（删除后将同步移出特典集邮册）`,
    );
  }
  if (opts.propCount > 0) {
    notices.push(
      opts.single
        ? '• 剧情道具卡'
        : `• 剧情道具卡：${opts.propCount} 张`,
    );
  }

  if (notices.length > 0) {
    const header = opts.single ? '⚠ 这张图片属于受保护内容：' : '⚠ 待删清单包含受保护内容：';
    parts.push(`${header}\n${notices.join('\n')}`);
  }

  parts.push('聊天记录不会被改动：楼层卡片会显示「图片文件已删除」并退回可重新生成的状态。');
  return parts.join('\n\n');
}
