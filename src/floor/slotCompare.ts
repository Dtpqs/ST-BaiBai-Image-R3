import { h, render } from 'vue';

import SlotCompareModal from '@/floor/SlotCompareModal.vue';
import { hydrateMessage } from '@/floor/hydrate';
import { isImageMissing } from '@/floor/missingImages';
import {
  allSlotEntries,
  deleteImageResults,
  promptHash,
  readStore,
  type SlotVersionEntry,
} from '@/floor/storage';
import { getContext } from '@/st/context';
import {
  parseImageTagContent,
  parseImageTags,
  replaceImageTagAt,
} from '@/st/imageTagRegex';
import { applyMessageText } from '@/st/messageEdit';

const HOST_ID = 'bbi-app-host';
const LEAVE_MS = 160;
const LATE_HYDRATION_MS = 100;

export interface SlotCompareAt {
  chatId: string;
  messageId: number;
  swipeId: number;
  seq: number;
  rawTag: string;
  isBonus?: boolean;
  /** 是否允许一键恢复旧版提示词（漫画分镜不支持手改/恢复单槽 tag）。 */
  allowRestorePrompt?: boolean;
}

export interface SlotCompareOptions {
  at: SlotCompareAt;
  /** 当前楼层卡片正在展示的图片 generationId（用于默认高亮）。 */
  activeGenId?: string;
}

export interface PromptTagDiff {
  onlyA: string[];
  onlyB: string[];
  commonCount: number;
  charNamesA: string[];
  charNamesB: string[];
}

/**
 * 为同槽不同旧提示词桶按时间先后（最早的为「旧词 1」，依次递增）分配明确编号。
 * 同一旧提示词桶下的多张图共享同一编号；当前词不进此表（统一展示「当前词」）。
 */
export function buildOldVersionIndexMap(items: readonly SlotVersionEntry[]): Map<string, number> {
  // 统计每个旧词桶的最早生成时间（用于按真实时间线从最早到最新排号）
  const earliestByHash = new Map<string, number>();
  for (const item of items) {
    if (item.isCurrentVersion) continue;
    const ts = item.entry.createdAt || 0;
    const prev = earliestByHash.get(item.bucketHash);
    if (prev === undefined || ts < prev) {
      earliestByHash.set(item.bucketHash, ts);
    }
  }
  const orderedHashes = [...earliestByHash.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([hash]) => hash);

  const map = new Map<string, number>();
  orderedHashes.forEach((hash, idx) => {
    map.set(hash, idx + 1);
  });
  return map;
}

function splitTagTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * 对比两条 `<bbi_image>` 原文的画面 tag 与角色名差异（纯函数，供跨版本对比面板展示）。
 */
export function diffPromptTags(rawTagA: string, rawTagB: string): PromptTagDiff {
  const parsedA = parseImageTagContent(rawTagA);
  const parsedB = parseImageTagContent(rawTagB);
  const tokensA = splitTagTokens(parsedA.tag);
  const tokensB = splitTagTokens(parsedB.tag);
  const setA = new Set(tokensA.map(t => t.toLowerCase()));
  const setB = new Set(tokensB.map(t => t.toLowerCase()));

  const onlyA = tokensA.filter(t => !setB.has(t.toLowerCase()));
  const onlyB = tokensB.filter(t => !setA.has(t.toLowerCase()));
  const commonCount = tokensA.length - onlyA.length;

  const charNamesA = parsedA.characters.map(c => c.name.trim()).filter(Boolean);
  const charNamesB = parsedB.characters.map(c => c.name.trim()).filter(Boolean);
  return { onlyA, onlyB, commonCount, charNamesA, charNamesB };
}

/** 同槽挑图弹窗同时只保留一个，重复打开先关闭旧实例。 */
let closeCurrent: (() => void) | null = null;

function readLiveSlotItems(
  messageId: number,
  swipeId: number,
  currentHash: string,
  seq: number,
  isBonus: boolean,
): SlotVersionEntry[] {
  const ctx = getContext();
  const message = ctx?.chat?.[messageId];
  if (!message) return [];
  const store = readStore(message);
  return allSlotEntries(store, swipeId, currentHash, seq, { isBonus }).filter(
    item => !isImageMissing(item.entry.path),
  );
}

export function openSlotCompare(options: SlotCompareOptions): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;
  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);

  let rawTag = options.at.rawTag;
  let currentHash = promptHash(rawTag);
  const isBonus = !!options.at.isBonus;
  let items = readLiveSlotItems(options.at.messageId, options.at.swipeId, currentHash, options.at.seq, isBonus);
  if (!items.length) {
    container.remove();
    toastr.info('当前槽位没有可对比的历史图片', '柏宝绘');
    return;
  }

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

  const refreshItems = () => {
    items = readLiveSlotItems(options.at.messageId, options.at.swipeId, currentHash, options.at.seq, isBonus);
    if (!items.length) {
      close();
      return;
    }
    paint();
  };

  const rehydrate = () => {
    const ctx = getContext();
    if (!ctx) return;
    hydrateMessage(options.at.messageId, ctx);
    setTimeout(() => {
      const later = getContext();
      if (!later || later.getCurrentChatId() !== options.at.chatId) return;
      hydrateMessage(options.at.messageId, later);
    }, LATE_HYDRATION_MS);
  };

  const handleDelete = async (targets: Array<{ hash: string; generationId: string }>) => {
    if (busy || closing || !targets.length) return;
    busy = true;
    paint();
    try {
      const res = await deleteImageResults(options.at.messageId, options.at.swipeId, targets);
      if (!res.ok) {
        toastr.error('删除失败，聊天记录未能保存', '柏宝绘');
      } else if (res.removedCount > 0) {
        toastr.success(`已清理 ${res.removedCount} 张图片`, '柏宝绘');
        rehydrate();
      }
    } finally {
      busy = false;
      refreshItems();
    }
  };

  const handleRestorePrompt = async (targetRawTag: string) => {
    if (busy || closing || !targetRawTag) return;
    const ctx = getContext();
    const message = ctx?.chat?.[options.at.messageId];
    if (!ctx || !message) {
      toastr.error('当前楼层已不可用，无法恢复提示词', '柏宝绘');
      return;
    }
    busy = true;
    paint();
    try {
      const result = await applyMessageText(
        options.at.messageId,
        currentText => {
          if (parseImageTags(currentText)[options.at.seq] !== rawTag) return null;
          return replaceImageTagAt(currentText, options.at.seq, targetRawTag);
        },
        options.at.chatId,
        options.at.swipeId,
        message,
      );
      if (result !== 'saved') {
        toastr.warning('正文里的这条提示词已变化或已切楼，未能恢复旧版本', '柏宝绘');
        return;
      }
      rawTag = targetRawTag;
      currentHash = promptHash(rawTag);
      rehydrate();
      toastr.success('已恢复该版本的提示词，卡片已无缝切回对应版本', '柏宝绘');
    } catch (error) {
      toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
    } finally {
      busy = false;
      refreshItems();
    }
  };

  const paint = () => {
    if (closed) return;
    render(
      h(SlotCompareModal, {
        items,
        activeGenId: options.activeGenId ?? '',
        allowRestorePrompt: options.at.allowRestorePrompt !== false,
        busy,
        closing,
        onDeleteItems: (targets: Array<{ hash: string; generationId: string }>) => {
          void handleDelete(targets);
        },
        onRestorePrompt: (targetRawTag: string) => {
          void handleRestorePrompt(targetRawTag);
        },
        onClose: close,
      }),
      container,
    );
  };

  paint();
}
