import { ref } from 'vue';

import type { ImageTagContent } from '@/st/imageTagRegex';

export interface PendingRewriteDraft {
  /** 发起重写时正文里该槽位的原 tag；正文变更后自动作废，防止张冠李戴。 */
  rawTag: string;
  content: ImageTagContent;
  /** 本次重写选用的临时导演模式 ID（空串 = 跟随全局）。 */
  directorModeId: string;
  savedAt: number;
}

interface InFlightRewrite {
  rawTag: string;
  directorModeId: string;
  controller: AbortController;
  promise: Promise<void>;
}

type Listener = (event: { kind: 'done'; draft: PendingRewriteDraft } | { kind: 'error'; message: string } | { kind: 'cancelled' }) => void;

const inFlight = new Map<string, InFlightRewrite>();
const drafts = new Map<string, PendingRewriteDraft>();
const listeners = new Map<string, Set<Listener>>();

/** 响应式修订号：让 Card.vue 等展示组件实时感知某槽位是否正在后台重写草稿。 */
export const rewriteStoreTick = ref(0);

function bump(): void {
  rewriteStoreTick.value += 1;
}

function notify(slotKey: string, event: Parameters<Listener>[0]): void {
  const set = listeners.get(slotKey);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(event);
    } catch {
      /* 单个订阅方异常不影响其余通知 */
    }
  }
}

export function isSlotRewriting(slotKey: string): boolean {
  return inFlight.has(slotKey);
}

/** 当前在途后台提示词重写草稿数量（供队列状态浮条汇总）。 */
export function activeRewriteCount(): number {
  void rewriteStoreTick.value;
  return inFlight.size;
}

export function getInFlightRewriteDirectorMode(slotKey: string): string {
  return inFlight.get(slotKey)?.directorModeId ?? '';
}

export function getPendingRewriteDraft(
  slotKey: string,
  currentRawTag: string,
): PendingRewriteDraft | null {
  const item = drafts.get(slotKey);
  if (!item) return null;
  if (item.rawTag !== currentRawTag) {
    drafts.delete(slotKey);
    bump();
    return null;
  }
  return item;
}

export function clearPendingRewriteDraft(slotKey: string): void {
  if (drafts.delete(slotKey)) bump();
}

export function subscribeSlotRewrite(slotKey: string, listener: Listener): () => void {
  let set = listeners.get(slotKey);
  if (!set) {
    set = new Set();
    listeners.set(slotKey, set);
  }
  set.add(listener);
  return () => {
    const cur = listeners.get(slotKey);
    if (!cur) return;
    cur.delete(listener);
    if (!cur.size) listeners.delete(slotKey);
  };
}

/**
 * 发起槽位级 AI 重写草稿请求：
 * 生命周期挂在模块级 store 中，关掉弹窗不会中断请求；
 * 完成后自动暂存草稿（若弹窗已关，还会通知调用方或提示用户回头点开继续应用）。
 */
export function startSlotRewriteDraft(
  slotKey: string,
  rawTag: string,
  directorModeId: string,
  run: (signal: AbortSignal) => Promise<ImageTagContent>,
  onBackgroundDone?: (draft: PendingRewriteDraft) => void,
): Promise<void> {
  const existing = inFlight.get(slotKey);
  if (existing) return existing.promise;

  const controller = new AbortController();
  const clearInFlight = (): void => {
    if (inFlight.get(slotKey)?.controller === controller) {
      inFlight.delete(slotKey);
    }
  };

  let runPromise: Promise<ImageTagContent>;
  try {
    runPromise = run(controller.signal);
  } catch (err) {
    runPromise = Promise.reject(err);
  }

  const promise = runPromise
    .then(content => {
      // 必须在 notify 之前先移除在途状态：订阅方（如 PromptEditor）在 done 回调里会立刻读取
      // isSlotRewriting(slotKey) 重绘界面，若拖到 .finally() 才删会导致弹窗永远卡在「正在重写」态。
      clearInFlight();
      if (controller.signal.aborted) {
        bump();
        return;
      }
      const saved: PendingRewriteDraft = {
        rawTag,
        content,
        directorModeId,
        savedAt: Date.now(),
      };
      drafts.set(slotKey, saved);
      bump();
      const hasActiveSubscribers = (listeners.get(slotKey)?.size ?? 0) > 0;
      notify(slotKey, { kind: 'done', draft: saved });
      if (!hasActiveSubscribers) {
        onBackgroundDone?.(saved);
      }
    })
    .catch(err => {
      clearInFlight();
      bump();
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        notify(slotKey, { kind: 'cancelled' });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      notify(slotKey, { kind: 'error', message });
      if (!(listeners.get(slotKey)?.size ?? 0)) {
        toastr.error(message, '柏宝绘');
      }
    })
    .finally(() => {
      clearInFlight();
      bump();
    });

  inFlight.set(slotKey, { rawTag, directorModeId, controller, promise });
  bump();
  return promise;
}

/** 用户显式点击「取消重写」时才真正中止在途请求。 */
export function cancelSlotRewriteDraft(slotKey: string): void {
  const cur = inFlight.get(slotKey);
  if (!cur) return;
  inFlight.delete(slotKey);
  cur.controller.abort();
  bump();
  notify(slotKey, { kind: 'cancelled' });
}

/** 切聊天或全量卸载时清空全部在途与暂存草稿。 */
export function clearAllRewriteDrafts(): void {
  for (const item of inFlight.values()) {
    item.controller.abort();
  }
  inFlight.clear();
  drafts.clear();
  bump();
}
