/**
 * 绘台「工作区锁定（会话记忆）」双层持久化仓：
 * - 第一层（模块内存缓存）：切分页或误触外部关闭柏宝绘弹窗再重新打开时，0ms 同步原样恢复（连尚未落盘完的图片与重绘遮罩都 100% 在）；
 * - 第二层（浏览器 IndexedDB 本地仓）：刷新网页、手机浏览器切后台被杀后再回来，自动恢复上次未完成的提示词分区、角色槽、底图、遮罩、精准参考、模型与参数及历史已存图；
 * - 完全不写入 `settings.json` 或服务端大文件，零网络请求负担。
 */

import type { NaiAugmentReqType, NaiEnhanceScale } from '@/backends/nai';
import type { CharPositionCenter } from '@/backends/naiPromptTools';
import type { NaiPreciseRefType } from '@/backends/refLibraryStore';
import type { GenerationMeta } from '@/generationMeta';
import type { NaiModel } from '@/state/settings';
import type { StudioFloorAnchor, StudioWorkMode } from '@/state/studioBridge';
import type { InpaintCropBox } from '@/pages/studio/studioHelpers';

export interface PersistedStudioSection {
  isMain: boolean;
  label: string;
  text: string;
  collapsed: boolean;
  fromArtist?: boolean;
}

export interface PersistedStudioChar {
  name: string;
  tag: string;
  nl: string;
  uc: string;
  center: CharPositionCenter | null;
}

export interface PersistedStudioPreciseRef {
  name: string;
  rawSrc: string;
  refType: NaiPreciseRefType;
  strength: number;
  fidelity: number;
  preferSameOutfit: boolean;
}

export interface PersistedStudioResult {
  id: string;
  url: string;
  seed: number | null;
  mode: StudioWorkMode;
  beforeSrc?: string;
  promptTag?: string;
  studioSections?: { label: string; text: string; collapsed?: boolean }[];
  savedCategory?: string;
  savedPath?: string;
  favorited?: boolean;
  meta?: GenerationMeta;
  createdAt: number;
}

export interface StudioSessionSnapshot {
  v: 1;
  savedAt: number;
  mode: StudioWorkMode;
  customModel: NaiModel;
  activeSizeTier: 'normal' | 'large' | 'wallpaper' | 'small' | 'ultra';
  widthVal: number;
  heightVal: number;
  stepsVal: number;
  scaleVal: number;
  cfgRescaleVal: number;
  samplerVal: string;
  noiseScheduleVal: string;
  seedLocked: boolean;
  seedVal: number;
  batchCount: number;
  selectedArtistId: string;
  selectedArtistName: string;
  randomArtistMode: boolean;
  promptSections: PersistedStudioSection[];
  nlText: string;
  negativeOverride: string;
  showAdvancedText: boolean;
  characters: PersistedStudioChar[];
  preciseRefs: PersistedStudioPreciseRef[];
  refsOpen: boolean;
  paramsOpen: boolean;
  baseImageSrc: string;
  baseImageWidth: number;
  baseImageHeight: number;
  img2imgStrength: number;
  img2imgNoise: number;
  enhanceScale: NaiEnhanceScale;
  infillStrength: number;
  infillAddOriginal: boolean;
  maskDataUrl: string;
  hasMaskStroke: boolean;
  inpaintCropBox?: InpaintCropBox | null;
  augmentType: NaiAugmentReqType;
  augmentPrompt: string;
  augmentEmotion: string;
  augmentDefry: number;
  floorAnchor: StudioFloorAnchor | null;
  linkedCharName: string;
  results: PersistedStudioResult[];
  activeResultId: string | null;
}

const DB_NAME = 'baibai_image_studio_workspace';
const DB_VERSION = 1;
const STORE_NAME = 'session';
const SESSION_KEY = 'active_v1';

let memorySnapshot: StudioSessionSnapshot | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

function openWorkspaceDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === 'undefined') return null;
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('打开绘台本地会话仓失败'));
      req.onblocked = () => reject(new Error('绘台本地会话仓被占用'));
    } catch (err) {
      reject(err);
    }
  });
  return dbPromise;
}

/** 读取内存中的绘台热快照（关窗重开 / 切页切回 0ms 瞬时恢复）。 */
export function getStudioMemorySnapshot(): StudioSessionSnapshot | null {
  return memorySnapshot;
}

/** 脱壳剥离 Vue 响应式 Proxy，避免 IndexedDB 写入抛 DataCloneError 静默丢会话。 */
export function sanitizeStudioSnapshotForStorage(snap: StudioSessionSnapshot): StudioSessionSnapshot {
  const compactResults: PersistedStudioResult[] = snap.results.slice(0, 12).map(r => {
    const staticUrl = r.savedPath
      ? r.savedPath.startsWith('/')
        ? r.savedPath
        : `/${r.savedPath}`
      : r.url;
    const keepBefore =
      r.beforeSrc && (!r.beforeSrc.startsWith('data:') || r.beforeSrc === snap.baseImageSrc)
        ? r.beforeSrc
        : undefined;
    return {
      ...r,
      url: staticUrl,
      beforeSrc: keepBefore,
    };
  });
  return JSON.parse(
    JSON.stringify({
      ...snap,
      results: compactResults,
    }),
  ) as StudioSessionSnapshot;
}

/** 更新内存快照并异步落入 IndexedDB（IndexedDB 侧对超大 base64 结果图优先保存已落盘的静态 `/user/images/...` URL，省空间且防爆）。 */
export async function saveStudioWorkspaceSnapshot(snap: StudioSessionSnapshot): Promise<void> {
  memorySnapshot = snap;
  const p = openWorkspaceDb();
  if (!p) return;
  try {
    const db = await p;
    // 落入 IDB 时：已自动归档落盘的成品直接存服务端静态路径（几十字而非几 MB base64），并彻底剥离 Vue Proxy
    const toStore = sanitizeStudioSnapshotForStorage(snap);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(toStore, SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('写入绘台会话失败'));
    });
  } catch {
    /* 隐私模式或无 IDB 环境静默降级为纯内存保存 */
  }
}

/** 从 IndexedDB 读取上次页面刷新前保存的绘台任务状态。 */
export async function loadStudioWorkspaceSnapshot(): Promise<StudioSessionSnapshot | null> {
  if (memorySnapshot) return memorySnapshot;
  const p = openWorkspaceDb();
  if (!p) return null;
  try {
    const db = await p;
    const raw = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(SESSION_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (raw && typeof raw === 'object' && (raw as StudioSessionSnapshot).v === 1) {
      memorySnapshot = raw as StudioSessionSnapshot;
      return memorySnapshot;
    }
    return null;
  } catch {
    return null;
  }
}

/** 用户主动关闭「绘台锁定」开关时清空内存与本地会话快照。 */
export async function clearStudioWorkspaceSnapshot(): Promise<void> {
  memorySnapshot = null;
  const p = openWorkspaceDb();
  if (!p) return;
  try {
    const db = await p;
    await new Promise<void>(resolve => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}
