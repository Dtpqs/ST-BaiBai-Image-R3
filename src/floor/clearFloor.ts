import { h, render } from 'vue';
import { cancelFloorTags } from '@/autoTag/runner';
import { clearAutoGenerateForFloor } from '@/floor/autoGenerate';
import ClearFloorModal from '@/floor/ClearFloorModal.vue';
import { cancelGen, pruneGenSlots, slotKey } from '@/floor/genState';
import { hydrateMessage } from '@/floor/hydrate';
import { normalizeImagePath } from '@/floor/missingImages';
import { clearPendingRewriteDraft, cancelSlotRewriteDraft } from '@/floor/promptRewriteStore';
import {
  deleteImageFileOnly,
  mutateStore,
  readStore,
  type BbiImageEntry,
  type BbiImageStore,
} from '@/floor/storage';
import { getContext, isAiStoryMessage } from '@/st/context';
import {
  isBonusImageTag,
  isPropImageTag,
  parseImageTags,
  PROP_TAG_FIND_REGEX,
} from '@/st/imageTagRegex';
import { applyMessageText } from '@/st/messageEdit';
import { isFavoriteImage } from '@/state/settings';

const HOST_ID = 'bbi-app-host';
const PREFS_KEY = 'bbi.clearFloor.prefs.v1';
const LEAVE_MS = 160;
const LATE_HYDRATION_MS = 100;

export type FloorModuleKind = 'story' | 'bonus' | 'prop';

export interface ClearFloorSelection {
  story: boolean;
  bonus: boolean;
  prop: boolean;
}

export interface ClearFloorDeletePrefs {
  /** 是否同时删除库内对应的本地图片文件（默认 false） */
  deleteFiles: boolean;
  /** 同时删除库内图片时是否跳过已收藏图片（默认 true） */
  skipFavorites: boolean;
}

export interface FloorImageItem {
  path: string;
  favorited: boolean;
}

export interface FloorClearSummary {
  storyTagCount: number;
  bonusTagCount: number;
  propTagCount: number;
  totalTagCount: number;
  storyImages: FloorImageItem[];
  bonusImages: FloorImageItem[];
  propImages: FloorImageItem[];
  hasStory: boolean;
  hasBonus: boolean;
  hasProp: boolean;
  hasAnything: boolean;
}

export interface ClearFloorOptions {
  selection: ClearFloorSelection;
  deleteFiles: boolean;
  skipFavorites: boolean;
}

export interface ClearFloorResult {
  ok: boolean;
  removedTagCount: number;
  removedStoreEntries: number;
  deletedFileCount: number;
  skippedFavoriteCount: number;
  failedFileCount: number;
  error?: string;
}

export function isUserLibraryImagePath(path: string): boolean {
  return /^\/?user\/images\//i.test(path.trim());
}

export function loadClearFloorPrefs(): ClearFloorDeletePrefs {
  const defaults: ClearFloorDeletePrefs = {
    deleteFiles: false,
    skipFavorites: true,
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ClearFloorDeletePrefs>;
    return {
      deleteFiles: typeof parsed.deleteFiles === 'boolean' ? parsed.deleteFiles : defaults.deleteFiles,
      skipFavorites: typeof parsed.skipFavorites === 'boolean' ? parsed.skipFavorites : defaults.skipFavorites,
    };
  } catch {
    return defaults;
  }
}

export function saveClearFloorPrefs(prefs: ClearFloorDeletePrefs): void {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        deleteFiles: Boolean(prefs.deleteFiles),
        skipFavorites: Boolean(prefs.skipFavorites),
      }),
    );
  } catch {
    /* ignore quota / privacy mode */
  }
}

export function classifyImageTag(rawTag: string): FloorModuleKind {
  if (isBonusImageTag(rawTag)) return 'bonus';
  if (isPropImageTag(rawTag)) return 'prop';
  return 'story';
}

function classifyStoreEntry(
  entry: BbiImageEntry,
  seqKinds: readonly FloorModuleKind[],
): FloorModuleKind {
  if (entry.prompt) return classifyImageTag(entry.prompt);
  const seq = entry.slotSeq ?? 0;
  return seqKinds[seq] ?? 'story';
}

/**
 * 扫描指定楼层当前 swipe 下的柏宝绘模块与关联库内图片（纯函数，便于单测）。
 */
export function inspectFloorModules(
  mes: string,
  store: BbiImageStore | null,
  swipeId: number,
  isFav: (path: string) => boolean = isFavoriteImage,
): FloorClearSummary {
  const tags = parseImageTags(mes ?? '');
  const seqKinds: FloorModuleKind[] = [];
  let storyTagCount = 0;
  let bonusTagCount = 0;
  let propTagCount = 0;

  for (const tag of tags) {
    const kind = classifyImageTag(tag);
    seqKinds.push(kind);
    if (kind === 'bonus') bonusTagCount += 1;
    else if (kind === 'prop') propTagCount += 1;
    else storyTagCount += 1;
  }

  // 兼容存量 <bbi_prop> 占位卡
  const placeholderMatches = (mes ?? '').match(new RegExp(PROP_TAG_FIND_REGEX.source, 'gi'));
  if (placeholderMatches?.length) {
    propTagCount += placeholderMatches.length;
  }

  const seenByKind: Record<FloorModuleKind, Map<string, FloorImageItem>> = {
    story: new Map(),
    bonus: new Map(),
    prop: new Map(),
  };

  const bucket = store?.[String(swipeId)];
  if (bucket && typeof bucket === 'object') {
    for (const list of Object.values(bucket)) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (!entry?.path || !isUserLibraryImagePath(entry.path)) continue;
        const norm = normalizeImagePath(entry.path);
        if (!norm) continue;
        const kind = classifyStoreEntry(entry, seqKinds);
        if (!seenByKind[kind].has(norm)) {
          seenByKind[kind].set(norm, { path: norm, favorited: isFav(norm) });
        }
      }
    }
  }

  const storyImages = [...seenByKind.story.values()];
  const bonusImages = [...seenByKind.bonus.values()];
  const propImages = [...seenByKind.prop.values()];
  const totalTagCount = storyTagCount + bonusTagCount + propTagCount;

  const hasStory = storyTagCount > 0 || storyImages.length > 0;
  const hasBonus = bonusTagCount > 0 || bonusImages.length > 0;
  const hasProp = propTagCount > 0 || propImages.length > 0;

  return {
    storyTagCount,
    bonusTagCount,
    propTagCount,
    totalTagCount,
    storyImages,
    bonusImages,
    propImages,
    hasStory,
    hasBonus,
    hasProp,
    hasAnything: hasStory || hasBonus || hasProp,
  };
}

/** 读取某个楼层当前状态的便捷入口。 */
export function inspectFloorAt(floor: number): FloorClearSummary | null {
  const ctx = getContext();
  const message = Number.isInteger(floor) ? ctx?.chat?.[floor] : undefined;
  if (!ctx || !message || !isAiStoryMessage(message)) return null;
  const swipeId = typeof message.swipe_id === 'number' ? message.swipe_id : 0;
  return inspectFloorModules(message.mes ?? '', readStore(message), swipeId, isFavoriteImage);
}

/**
 * 精准剥离正文中用户勾选的模块标签，并计算剩余 <bbi_image> 的新旧 slotSeq 映射（纯函数）。
 * 绝不碰正文内容和任何第三方前端卡片标签。
 */
export function stripSelectedFloorTags(
  mes: string,
  selection: ClearFloorSelection,
): {
  text: string;
  removedTagCount: number;
  removedSeqs: number[];
  seqRemap: Map<number, number>;
  seqKindsBefore: FloorModuleKind[];
  remainingTagCount: number;
} {
  const seqRemap = new Map<number, number>();
  const removedSeqs: number[] = [];
  const seqKindsBefore: FloorModuleKind[] = [];
  let oldSeq = 0;
  let nextSeq = 0;
  let removedTagCount = 0;

  let text = (mes ?? '').replace(
    /[ \t]*<bbi_image>[\s\S]+?<\/bbi_image>[ \t]*(?:\r?\n)?/gi,
    fullMatch => {
      const seq = oldSeq++;
      const tagMatch = fullMatch.match(/<bbi_image>[\s\S]+?<\/bbi_image>/i);
      const rawTag = tagMatch ? tagMatch[0] : fullMatch;
      const kind = classifyImageTag(rawTag);
      seqKindsBefore.push(kind);
      if (selection[kind]) {
        removedTagCount += 1;
        removedSeqs.push(seq);
        return '';
      }
      seqRemap.set(seq, nextSeq++);
      return fullMatch;
    },
  );

  if (selection.prop) {
    text = text.replace(/[ \t]*<bbi_prop>[\s\S]+?<\/bbi_prop>[ \t]*(?:\r?\n)?/gi, () => {
      removedTagCount += 1;
      return '';
    });
  }

  if (removedTagCount > 0) {
    // 温和收拢因删掉标签产生的 3 行以上连续空行，并裁剪末尾孤立空白行
    text = text.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n+$/, '');
  }

  return {
    text,
    removedTagCount,
    removedSeqs,
    seqRemap,
    seqKindsBefore,
    remainingTagCount: nextSeq,
  };
}

/**
 * 按清除勾选同步裁剪 extra.bbiImage[swipeId]，并顺移保留条目的 slotSeq（纯函数）。
 * 返回：新 store、剔除条目数、以及安全的待删库内图片路径集合（自动排除仍被保留模块引用的路径）。
 */
export function pruneStoreForClearedModules(
  store: BbiImageStore,
  swipeId: number,
  selection: ClearFloorSelection,
  seqKindsBefore: readonly FloorModuleKind[],
  seqRemap: ReadonlyMap<number, number>,
): {
  nextStore: BbiImageStore;
  removedEntries: number;
  candidateFilePaths: string[];
} {
  const swipeKey = String(swipeId);
  const bucket = store[swipeKey];
  if (!bucket || typeof bucket !== 'object') {
    return { nextStore: store, removedEntries: 0, candidateFilePaths: [] };
  }

  let removedEntries = 0;
  let changed = false;
  const nextBucket: Record<string, BbiImageEntry[]> = {};
  const removedPaths = new Set<string>();
  const keptPaths = new Set<string>();

  for (const [hashKey, list] of Object.entries(bucket)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const keptList: BbiImageEntry[] = [];
    for (const entry of list) {
      const kind = classifyStoreEntry(entry, seqKindsBefore);
      if (selection[kind]) {
        removedEntries += 1;
        changed = true;
        if (entry?.path && isUserLibraryImagePath(entry.path)) {
          const norm = normalizeImagePath(entry.path);
          if (norm) removedPaths.add(norm);
        }
      } else {
        const oldSeq = entry.slotSeq ?? 0;
        const mappedSeq = seqRemap.get(oldSeq);
        const nextEntry =
          mappedSeq !== undefined && mappedSeq !== oldSeq
            ? { ...entry, slotSeq: mappedSeq }
            : entry;
        if (nextEntry !== entry) changed = true;
        keptList.push(nextEntry);
        if (entry?.path && isUserLibraryImagePath(entry.path)) {
          const norm = normalizeImagePath(entry.path);
          if (norm) keptPaths.add(norm);
        }
      }
    }
    if (keptList.length > 0) {
      nextBucket[hashKey] = keptList;
    } else if (list.length > 0) {
      changed = true;
    }
  }

  const candidateFilePaths = [...removedPaths].filter(p => !keptPaths.has(p));
  if (!changed) {
    return { nextStore: store, removedEntries: 0, candidateFilePaths };
  }

  const nextStore: BbiImageStore = { ...store };
  if (Object.keys(nextBucket).length > 0) {
    nextStore[swipeKey] = nextBucket;
  } else {
    delete nextStore[swipeKey];
  }
  return { nextStore, removedEntries, candidateFilePaths };
}

/**
 * 执行一键清除楼内图片与模块：
 * 1) 取消该楼在途自动 tag / 对应槽位生图与重写任务；
 * 2) 走 applyMessageText 身份 CAS 精准剥离所选模块标签；
 * 3) 原子清理 extra.bbiImage 当前 swipe 记录并重映射剩余槽位序号；
 * 4) 重水合楼层 DOM 立即生效；
 * 5) 若用户勾选「同时删除库内图片」，按 skipFavorites 规则安全删除图片及侧写并通知集邮册。
 */
export async function clearFloorModules(
  floor: number,
  opts: ClearFloorOptions,
): Promise<ClearFloorResult> {
  const ctx = getContext();
  const chatId = ctx?.getCurrentChatId?.() ?? '';
  const message = Number.isInteger(floor) ? ctx?.chat?.[floor] : undefined;
  if (!ctx || !chatId || !message) {
    return {
      ok: false,
      removedTagCount: 0,
      removedStoreEntries: 0,
      deletedFileCount: 0,
      skippedFavoriteCount: 0,
      failedFileCount: 0,
      error: '找不到这一楼的消息，请刷新页面后重试',
    };
  }
  if (!isAiStoryMessage(message)) {
    return {
      ok: false,
      removedTagCount: 0,
      removedStoreEntries: 0,
      deletedFileCount: 0,
      skippedFavoriteCount: 0,
      failedFileCount: 0,
      error: '当前楼层不是剧情楼层，无需清除',
    };
  }

  const { selection, deleteFiles, skipFavorites } = opts;
  if (!selection.story && !selection.bonus && !selection.prop) {
    return {
      ok: false,
      removedTagCount: 0,
      removedStoreEntries: 0,
      deletedFileCount: 0,
      skippedFavoriteCount: 0,
      failedFileCount: 0,
      error: '请至少选择一项要清除的模块',
    };
  }

  const swipeId = typeof message.swipe_id === 'number' ? message.swipe_id : 0;
  // applyMessageText 的身份校验与 messageEdit.ts currentSwipeId 同口径：无 swipes 数组时为 null
  const expectedSwipeId = Array.isArray(message.swipes) ? swipeId : null;
  const rawBefore = message.mes ?? '';
  const prePlan = stripSelectedFloorTags(rawBefore, selection);

  // 先收口本楼在途写词/生图/重写任务，避免刚清完又异步落盘写回
  cancelFloorTags(floor);
  clearAutoGenerateForFloor(chatId, floor);
  for (const seq of prePlan.removedSeqs) {
    const key = slotKey(chatId, floor, swipeId, seq);
    cancelGen(key);
    cancelSlotRewriteDraft(key);
    clearPendingRewriteDraft(key);
  }
  if (prePlan.removedTagCount > 0) {
    pruneGenSlots(chatId, floor, swipeId, prePlan.remainingTagCount);
  }

  let actualPlan = prePlan;
  if (prePlan.removedTagCount > 0) {
    const applyRes = await applyMessageText(
      floor,
      currentText => {
        actualPlan = stripSelectedFloorTags(currentText, selection);
        return actualPlan.text;
      },
      chatId,
      expectedSwipeId,
      message,
    );
    if (applyRes !== 'saved') {
      const reasonMap: Record<string, string> = {
        'chat-changed': '聊天已切换，未执行清除',
        'floor-changed': '楼层已变化，未执行清除',
        'swipe-changed': '已切换到其他分支（Swipe），未执行清除',
        'build-failed': '正文内容已变化，请重试',
        unavailable: 'SillyTavern 上下文不可用，未执行清除',
      };
      return {
        ok: false,
        removedTagCount: 0,
        removedStoreEntries: 0,
        deletedFileCount: 0,
        skippedFavoriteCount: 0,
        failedFileCount: 0,
        error: reasonMap[applyRes] ?? '正文写入失败，未执行清除',
      };
    }
  }

  let removedStoreEntries = 0;
  let candidateFilePaths: string[] = [];
  const storeSaved = await mutateStore(ctx, floor, store => {
    const res = pruneStoreForClearedModules(
      store,
      swipeId,
      selection,
      actualPlan.seqKindsBefore,
      actualPlan.seqRemap,
    );
    removedStoreEntries = res.removedEntries;
    candidateFilePaths = res.candidateFilePaths;
    return res.nextStore;
  });

  if (!storeSaved && removedStoreEntries > 0) {
    console.warn('[柏宝绘] 清除楼层 extra 记录写回失败', { floor, swipeId });
  }

  // 立即刷新楼层水合（加晚班补水合兜底，与 promptEditor 同口径）
  hydrateMessage(floor, ctx);
  setTimeout(() => {
    const later = getContext();
    if (!later || later.getCurrentChatId() !== chatId) return;
    hydrateMessage(floor, later);
  }, LATE_HYDRATION_MS);

  let deletedFileCount = 0;
  let skippedFavoriteCount = 0;
  let failedFileCount = 0;

  if (deleteFiles && candidateFilePaths.length > 0) {
    for (const path of candidateFilePaths) {
      if (skipFavorites && isFavoriteImage(path)) {
        skippedFavoriteCount += 1;
        continue;
      }
      try {
        await deleteImageFileOnly(path);
        deletedFileCount += 1;
      } catch (error) {
        failedFileCount += 1;
        console.warn('[柏宝绘] 清除楼层时删除库内图片失败', path, error);
      }
    }
  }

  return {
    ok: true,
    removedTagCount: actualPlan.removedTagCount,
    removedStoreEntries,
    deletedFileCount,
    skippedFavoriteCount,
    failedFileCount,
  };
}

let closeCurrent: (() => void) | null = null;

/**
 * 命令式弹出「清除本楼图片与模块」确认窗（挂于插件 shadowRoot，暗亮主题/移动端自适应）。
 */
export function openClearFloorModal(
  floor: number,
  callbacks?: { onCleared?: (result: ClearFloorResult) => void },
): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;

  const summary = inspectFloorAt(floor);
  if (!summary) {
    toastr.warning('找不到这一楼的剧情消息，请刷新页面后重试', '柏宝绘');
    return;
  }
  if (!summary.hasAnything) {
    toastr.info(`第 ${floor} 楼当前没有可清除的图片或模块`, '柏宝绘');
    return;
  }

  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);

  const initialPrefs = loadClearFloorPrefs();
  let busy = false;
  let closing = false;
  let closed = false;

  const close = () => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    closing = true;
    paint();
    setTimeout(() => {
      closed = true;
      render(null, container);
      container.remove();
    }, LEAVE_MS);
  };
  closeCurrent = close;

  const handleConfirm = async (payload: {
    selection: ClearFloorSelection;
    deleteFiles: boolean;
    skipFavorites: boolean;
    hasSelectableFiles: boolean;
  }) => {
    if (busy || closing) return;
    // 仅当本楼确实关联了库内图片文件时记住文件删除偏好，避免无图楼层误把用户习惯冲掉
    if (payload.hasSelectableFiles) {
      saveClearFloorPrefs({
        deleteFiles: payload.deleteFiles,
        skipFavorites: payload.skipFavorites,
      });
    }
    busy = true;
    paint();
    try {
      const res = await clearFloorModules(floor, {
        selection: payload.selection,
        deleteFiles: payload.deleteFiles,
        skipFavorites: payload.skipFavorites,
      });
      busy = false;
      if (!res.ok) {
        toastr.warning(res.error || '清除失败，请稍后重试', '柏宝绘');
        paint();
        return;
      }

      const parts: string[] = [];
      if (res.removedTagCount > 0) parts.push(`已清除第 ${floor} 楼 ${res.removedTagCount} 个模块`);
      else parts.push(`已清理第 ${floor} 楼残留图片记录`);
      if (payload.deleteFiles) {
        if (res.deletedFileCount > 0) parts.push(`删除 ${res.deletedFileCount} 张库内图片`);
        if (res.skippedFavoriteCount > 0) parts.push(`已跳过 ${res.skippedFavoriteCount} 张已收藏`);
        if (res.failedFileCount > 0) parts.push(`${res.failedFileCount} 张删除失败`);
      }
      toastr.success(parts.join('，'), '柏宝绘');
      callbacks?.onCleared?.(res);
      close();
    } catch (error) {
      busy = false;
      toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
      paint();
    }
  };

  const paint = () => {
    if (closed) return;
    render(
      h(ClearFloorModal, {
        floor,
        summary,
        initialDeleteFiles: initialPrefs.deleteFiles,
        initialSkipFavorites: initialPrefs.skipFavorites,
        busy,
        closing,
        onConfirm: payload => void handleConfirm(payload),
        onClose: () => {
          if (!busy) close();
        },
      }),
      container,
    );
  };

  paint();
}
