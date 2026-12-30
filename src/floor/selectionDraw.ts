import { h, render } from 'vue';
import { commitSelectionTagsToFloor, generateSelectionTagDrafts } from '@/autoTag/runner';
import SelectionDrawModal from '@/floor/SelectionDrawModal.vue';
import { backendStatus } from '@/generate';
import { parkSelectionPreview, clearSelectionPreview, resumeSelectionPreview, selectionPreviewPending } from '@/state/selectionPreview';
import { ensureSelectDrawSettings, isCurrentChatExcluded, settings } from '@/state/settings';
import { getContext, isAiStoryMessage, type STMessage } from '@/st/context';
import type { ImageTagContent } from '@/st/imageTagRegex';

/**
 * 划线生图与即时 AI 修改模块（非侵入式悬浮小胶囊 + 手机原生菜单 & 书摘插件双重避让）。
 *
 * 三方位置布局（绝不撞手机原生「复制/分享」弹窗，也绝不撞 `Mshiyuan/book-excerpt`）：
 * 1. 手机系统自带划词菜单固定弹在选区**正上方**（`firstRect.top` 上方）；
 * 2. `book-excerpt`（`#be-float-bar`）固定弹在选区**末行正下方居中**（`lastRect.bottom + 6`）；
 * 3. 因此柏宝绘「划线生图」按钮默认锚定在**划线结束落点旁边 / 下方侧翼**：
 *    - 落点右侧有余量时，直接贴在划线落点句尾右侧（`lastRect.right + 10`）；
 *    - 落点已靠近屏幕右边缘（常见于整行划满）时，落在末行下方与书摘按钮**左右并排**（书摘右侧/左侧）或落点右下方，
 *      永远不往选区正上方挤，彻底避开手机原生功能菜单！
 */

const HOST_ID = 'bbi-app-host';
const FLOAT_ID = 'bbi-select-draw-bar';
const FLOAT_STYLE_ID = 'bbi-select-draw-style';

export interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function rectsOverlap(a: BoxRect, b: BoxRect, pad = 6): boolean {
  return !(
    a.right + pad <= b.left ||
    a.left - pad >= b.right ||
    a.bottom + pad <= b.top ||
    a.top - pad >= b.bottom
  );
}

/**
 * 计算划线悬浮按钮的无冲突坐标（纯函数，兼顾避让手机系统上方原生菜单与下方 `book-excerpt` 浮条）。
 */
export function computeNonConflictingFloatPos(params: {
  firstRect: BoxRect;
  lastRect: BoxRect;
  btnWidth: number;
  btnHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  obstacleRects?: BoxRect[];
}): { left: number; top: number } {
  const {
    firstRect,
    lastRect,
    btnWidth,
    btnHeight,
    viewportWidth,
    viewportHeight,
    obstacleRects = [],
  } = params;
  const margin = 8;
  const gap = 8;
  // 预留移动端右侧拖选水滴手柄余量（约 10px）
  const endSideGap = 10;

  const clampLeft = (x: number) =>
    Math.min(Math.max(margin, x), Math.max(margin, viewportWidth - btnWidth - margin));
  const clampTop = (y: number) =>
    Math.min(Math.max(margin, y), Math.max(margin, viewportHeight - btnHeight - margin));

  const makeBox = (left: number, top: number): BoxRect => ({
    left,
    top,
    right: left + btnWidth,
    bottom: top + btnHeight,
    width: btnWidth,
    height: btnHeight,
  });

  // 虚拟禁区：选区首行正上方区域（手机浏览器原生「复制/分享/全选」菜单固定弹在 firstRect.top 上方约 8～56px 处，严禁占用）
  const mobileNativeMenuZone: BoxRect | null =
    firstRect.top > 24
      ? {
          left: Math.max(0, firstRect.left - 24),
          top: Math.max(0, firstRect.top - 60),
          right: Math.min(viewportWidth, Math.max(firstRect.right, lastRect.right) + 24),
          bottom: firstRect.top - 6,
          width: Math.max(80, firstRect.width + 48),
          height: Math.min(54, firstRect.top - 6),
        }
      : null;

  const hitsObstacle = (box: BoxRect) => {
    if (obstacleRects.some(obs => rectsOverlap(box, obs, 6))) return true;
    if (mobileNativeMenuZone && rectsOverlap(box, mobileNativeMenuZone, 2)) return true;
    return false;
  };

  // 同行右侧对齐：顶边不高于 lastRect.top，避免单行划选时向上冒头碰到上方的手机原生菜单
  const inlineEndTop = clampTop(Math.max(lastRect.top, lastRect.top + (lastRect.height - btnHeight) / 2));
  // 略微下沉对齐末行底边偏下，移动端水滴手柄在句尾正下方时也不会挡手
  const belowTop = lastRect.bottom + 6;
  const rightAlignedLastX = clampLeft(lastRect.right - btnWidth);
  const leftAlignedLastX = clampLeft(lastRect.left);

  const candidates: Array<{ left: number; top: number }> = [];

  // 优先级 1：直接贴在划线落点（lastRect）右侧旁边（同行句尾空白处，最符合直觉且零遮挡）
  if (lastRect.right + endSideGap + btnWidth <= viewportWidth - margin) {
    candidates.push({ left: lastRect.right + endSideGap, top: inlineEndTop });
  }

  // 优先级 2：若已检测到书摘浮条（#be-float-bar，通常在末行下方居中），紧挨着书摘浮条右侧或左侧水平并排！
  for (const obs of obstacleRects) {
    const obsRight = obs.right + gap;
    if (obsRight + btnWidth <= viewportWidth - margin) {
      candidates.push({ left: obsRight, top: clampTop(obs.top + (obs.height - btnHeight) / 2) });
    }
    const obsLeft = obs.left - btnWidth - gap;
    if (obsLeft >= margin) {
      candidates.push({ left: obsLeft, top: clampTop(obs.top + (obs.height - btnHeight) / 2) });
    }
  }

  // 优先级 3：划线落点正下方靠右（书摘居中时，靠右天然在落点旁且不撞书摘；即使书摘尚未挂载也预留了中间位置）
  if (belowTop + btnHeight <= viewportHeight - margin) {
    candidates.push({ left: rightAlignedLastX, top: belowTop });
    candidates.push({ left: leftAlignedLastX, top: belowTop });
  }

  // 优先级 4：若单行短选区靠右、左侧有充足空白，也可贴在划线起点左侧旁边
  if (lastRect.left - endSideGap - btnWidth >= margin) {
    candidates.push({ left: lastRect.left - endSideGap - btnWidth, top: inlineEndTop });
  }

  // 优先级 5：若下方书摘过宽导致同行排不下，排在书摘浮条正下方靠右（依然避开选区上方的手机原生菜单）
  for (const obs of obstacleRects) {
    if (obs.bottom + gap + btnHeight <= viewportHeight - margin) {
      candidates.push({ left: rightAlignedLastX, top: obs.bottom + gap });
    }
  }

  for (const cand of candidates) {
    const box = makeBox(cand.left, cand.top);
    if (!hitsObstacle(box)) {
      return cand;
    }
  }

  // 终极兜底（例如正好划在屏幕最底端最后一行，下方完全没空间）：放在落点左/右侧错开原生菜单
  const fallbackTop =
    belowTop + btnHeight <= viewportHeight - margin
      ? belowTop
      : clampTop(Math.max(margin, lastRect.top - btnHeight - 62));
  return {
    left: rightAlignedLastX,
    top: fallbackTop,
  };
}

interface CapturedSelection {
  floor: number;
  text: string;
  firstRect: BoxRect;
  lastRect: BoxRect;
}

let bound = false;
let floatBar: HTMLDivElement | null = null;
let floatBusy = false;
let activeSnapshot: CapturedSelection | null = null;
let selectionTimer: ReturnType<typeof setTimeout> | null = null;
let recheckTimers: Array<ReturnType<typeof setTimeout>> = [];
let closeActiveModal: (() => void) | null = null;

function ensureFloatStyle(): void {
  if (document.getElementById(FLOAT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FLOAT_STYLE_ID;
  style.textContent = `
    #${FLOAT_ID} {
      position: fixed;
      z-index: 9998;
      display: none;
      align-items: center;
      gap: 5px;
      height: 30px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(28, 36, 44, 0.92);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      color: #f7f9fb;
      font-family: 'MiSans','HarmonyOS Sans SC','PingFang SC','Microsoft YaHei',system-ui,sans-serif;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
      cursor: pointer;
      user-select: none;
      -webkit-user-select: none;
      transition: transform 0.14s ease, opacity 0.14s ease, background 0.14s ease;
    }
    #${FLOAT_ID}.is-visible {
      display: inline-flex;
    }
    #${FLOAT_ID}:hover {
      background: rgba(42, 54, 68, 0.96);
      transform: translateY(-1px);
    }
    #${FLOAT_ID}[data-busy="1"] {
      opacity: 0.85;
      cursor: wait;
    }
    #${FLOAT_ID} .bbi-sd-dot {
      width: 13px;
      height: 13px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #f4b961;
    }
    #${FLOAT_ID} .bbi-sd-spin {
      width: 12px;
      height: 12px;
      border: 2px solid rgba(255,255,255,0.3);
      border-top-color: #f4b961;
      border-radius: 50%;
      animation: bbi-sd-rot 0.7s linear infinite;
    }
    @keyframes bbi-sd-rot {
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(style);
}

function ensureFloatBar(): HTMLDivElement {
  ensureFloatStyle();
  if (floatBar && floatBar.isConnected) return floatBar;
  const existing = document.getElementById(FLOAT_ID) as HTMLDivElement | null;
  if (existing) {
    floatBar = existing;
    return existing;
  }
  const el = document.createElement('div');
  el.id = FLOAT_ID;
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.title = '柏宝绘 · 为划选片段生成插图';
  renderFloatBarContent(el, false);

  // 在手机端，点按自定义 DOM 按钮仍可能短暂关闭选区再触发 click，因此额外绑定 touchend 直达激活，防止手机点击落空
  el.addEventListener('pointerdown', event => {
    event.preventDefault();
  });
  el.addEventListener('mousedown', event => {
    event.preventDefault();
  });
  el.addEventListener('touchstart', event => {
    event.stopPropagation();
  }, { passive: true });
  el.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    void onFloatButtonActivate();
  });
  el.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void onFloatButtonActivate();
    }
  });

  document.body.appendChild(el);
  floatBar = el;
  return el;
}

function renderFloatBarContent(el: HTMLElement, busy: boolean): void {
  el.dataset.busy = busy ? '1' : '';
  if (busy) {
    el.innerHTML = `<span class="bbi-sd-spin"></span><span>构思 Tag 中…</span>`;
  } else {
    el.innerHTML = `<span class="bbi-sd-dot"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-1 1.4-2.2-.6-1.3.2-2.3 1.6-2.3h1.5a4 4 0 0 0 4-4C20.5 7.3 16.7 3.5 12 3.5z"/><circle cx="8" cy="9.5" r="1.1"/><circle cx="12" cy="7.5" r="1.1"/><circle cx="16" cy="9.5" r="1.1"/></svg></span><span>划线生图</span>`;
  }
}

function clearRecheckTimers(): void {
  for (const t of recheckTimers) clearTimeout(t);
  recheckTimers = [];
}

function hideFloatBar(): void {
  clearRecheckTimers();
  if (floatBusy) return;
  activeSnapshot = null;
  if (floatBar) {
    floatBar.classList.remove('is-visible');
  }
}

function toBoxRect(r: DOMRect): BoxRect {
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

/**
 * 探测页面上当前可见的第三方划线悬浮条（特别是 Mshiyuan/book-excerpt 的 `#be-float-bar`）。
 */
function detectObstacleRects(): BoxRect[] {
  const obstacles: BoxRect[] = [];
  const beBar = document.getElementById('be-float-bar');
  if (beBar) {
    const style = window.getComputedStyle(beBar);
    if (
      (beBar.classList.contains('show') || style.display !== 'none') &&
      style.visibility !== 'hidden' &&
      Number.parseFloat(style.opacity || '1') > 0.05
    ) {
      const rect = beBar.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        obstacles.push(toBoxRect(rect));
      }
    }
  }
  return obstacles;
}

function positionFloatBar(snapshot: CapturedSelection): void {
  const bar = ensureFloatBar();
  bar.classList.add('is-visible');
  const measured = bar.getBoundingClientRect();
  const btnWidth = measured.width > 10 ? measured.width : 88;
  const btnHeight = measured.height > 10 ? measured.height : 30;
  const pos = computeNonConflictingFloatPos({
    firstRect: snapshot.firstRect,
    lastRect: snapshot.lastRect,
    btnWidth,
    btnHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    obstacleRects: detectObstacleRects(),
  });
  bar.style.left = `${Math.round(pos.left)}px`;
  bar.style.top = `${Math.round(pos.top)}px`;
}

function readValidSelection(): CapturedSelection | null {
  if (!settings.enabled) return null;
  const sd = ensureSelectDrawSettings();
  if (!sd.enabled) return null;
  if (isCurrentChatExcluded()) return null;

  // 编辑框或弹窗内部输入选中文字时绝不弹划线生图
  const activeEl = document.activeElement;
  if (
    activeEl instanceof HTMLInputElement ||
    activeEl instanceof HTMLTextAreaElement ||
    (activeEl instanceof HTMLElement && activeEl.isContentEditable)
  ) {
    return null;
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (text.length < 2) return null;

  const range = sel.getRangeAt(0);
  const startContainer =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const endContainer =
    range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;
  if (!startContainer || !endContainer) return null;

  // 必须完整落在同一层 #chat .mes .mes_text 的剧情正文内，且不在柏宝绘卡片锚点里
  const startMesText = startContainer.closest('#chat .mes .mes_text');
  const endMesText = endContainer.closest('#chat .mes .mes_text');
  if (!startMesText || startMesText !== endMesText) return null;
  if (startContainer.closest('div[data-bbi-slot]') || endContainer.closest('div[data-bbi-slot]')) {
    return null;
  }

  const mesEl = startMesText.closest('.mes');
  const floor = Number(mesEl?.getAttribute('mesid'));
  const ctx = getContext();
  const message = Number.isInteger(floor) ? ctx?.chat?.[floor] : undefined;
  if (!isAiStoryMessage(message)) return null;

  const clientRects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
  const bounding = range.getBoundingClientRect();
  if (bounding.width === 0 && bounding.height === 0 && !clientRects.length) return null;

  const firstRect = toBoxRect(clientRects[0] ?? bounding);
  const lastRect = toBoxRect(clientRects[clientRects.length - 1] ?? bounding);

  return {
    floor,
    text,
    firstRect,
    lastRect,
  };
}

function scheduleSelectionCheck(delayMs: number): void {
  if (selectionTimer) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    if (floatBusy) return;
    const captured = readValidSelection();
    if (!captured) {
      hideFloatBar();
      return;
    }
    activeSnapshot = captured;
    positionFloatBar(captured);
    // book-excerpt 的 selectionchange 延时是 120ms、touchend 是 120ms，
    // 这里在 60ms 与 150ms 各复检一次障碍物矩形，确保书摘晚一步弹出时立刻自动避让！
    clearRecheckTimers();
    for (const ms of [60, 150]) {
      recheckTimers.push(
        setTimeout(() => {
          if (activeSnapshot && floatBar?.classList.contains('is-visible')) {
            positionFloatBar(activeSnapshot);
          }
        }, ms),
      );
    }
  }, delayMs);
}

async function onFloatButtonActivate(): Promise<void> {
  // 只有显式开始新一轮选择操作才恢复旧预览，避免新任务覆盖未确认草稿。
  if (selectionPreviewPending()) {
    resumeSelectionPreview();
    return;
  }
  if (floatBusy || !activeSnapshot) return;
  const snapshot = { ...activeSnapshot };
  const ctx = getContext();
  const message = ctx?.chat?.[snapshot.floor];
  const chatId = ctx?.getCurrentChatId?.() ?? '';
  if (!ctx || !message || !chatId) {
    toastr.warning('当前聊天上下文不可用，请重试', '柏宝绘');
    return;
  }

  const swipeId = Array.isArray(message.swipes)
    ? typeof message.swipe_id === 'number'
      ? message.swipe_id
      : 0
    : null;
  const sd = ensureSelectDrawSettings();
  const count = Math.min(4, Math.max(1, Math.floor(Number(sd.imageCount)) || 1));

  // 分支 A：勾选了「生成 tag 后立即生图」 -> 不弹窗，生成 tag 后直接写入段落下方并走正常卡片自动生图
  if (sd.immediateGenerate) {
    floatBusy = true;
    if (floatBar) renderFloatBarContent(floatBar, true);
    try {
      const drafts = await generateSelectionTagDrafts({
        floor: snapshot.floor,
        selectedText: snapshot.text,
        imageCount: count,
      });
      window.getSelection()?.removeAllRanges();
      await commitSelectionTagsToFloor({
        chatId,
        floor: snapshot.floor,
        swipeId,
        expectedMessage: message,
        selectedText: snapshot.text,
        contents: drafts,
        triggerGenerate: true,
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        toastr.error(error instanceof Error ? error.message : String(error), '划线生图失败');
      }
    } finally {
      floatBusy = false;
      if (floatBar) renderFloatBarContent(floatBar, false);
      hideFloatBar();
    }
    return;
  }

  // 分支 B：未勾选「立即生图」 -> 打开预览与 AI 修改弹窗（0 生图消耗先看 Tag）
  window.getSelection()?.removeAllRanges();
  hideFloatBar();
  openSelectionDrawModal({
    chatId,
    floor: snapshot.floor,
    swipeId,
    expectedMessage: message,
    selectedText: snapshot.text,
    initialCount: count,
  });
}

function openSelectionDrawModal(params: {
  chatId: string;
  floor: number;
  swipeId: number | null;
  expectedMessage: STMessage;
  selectedText: string;
  initialCount: number;
}): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;
  // 恢复尚未确认的预览，避免新划选覆盖旧草稿。
  if (resumeSelectionPreview()) return;
  closeActiveModal?.();

  const container = document.createElement('div');
  root.appendChild(container);

  let drafts: ImageTagContent[] = [];
  let imageCount = params.initialCount;
  let generatingTags = false;
  let committing = false;
  let errorText = '';
  let closing = false;
  let closed = false;
  let abortController: AbortController | null = null;
  const previewLabel = () => generatingTags ? 'Tag 生成中…' : errorText ? 'Tag 请求失败，点击查看' : drafts.length ? 'Tag 草稿待查看' : '返回 Tag 预览';
  const resume = () => {
    if (closed) return;
    clearSelectionPreview(resume);
    closing = false;
    paint();
  };
  // 保留组件实例中的手改内容、修改要求和当前分镜，只隐藏遮罩。
  const minimize = () => {
    if (closed || committing) return;
    closing = true;
    parkSelectionPreview(resume, previewLabel());
    paint();
  };
  // 只有明确放弃、提交成功或打开另一预览时销毁任务。
  const close = () => {
    if (closed) return;
    if (closeActiveModal === close) closeActiveModal = null;
    clearSelectionPreview(resume);
    abortController?.abort();
    abortController = null;
    closed = true;
    render(null, container);
    container.remove();
  };
  closeActiveModal = close;

  const runGenerate = async (
    count: number,
    instruction = '',
    currentDrafts?: ImageTagContent[],
  ) => {
    if (generatingTags || committing || closing) return;
    imageCount = count;
    generatingTags = true;
    errorText = '';
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    paint();

    try {
      const nextDrafts = await generateSelectionTagDrafts({
        floor: params.floor,
        selectedText: params.selectedText,
        imageCount: count,
        instruction,
        currentDrafts: instruction ? currentDrafts : undefined,
        signal: controller.signal,
      });
      if (closed) return;
      drafts = nextDrafts;
    } catch (error) {
      if (closed) return;
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        errorText = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (abortController === controller) abortController = null;
      generatingTags = false;
      paint();
      if (!closed && closing) parkSelectionPreview(resume, previewLabel());
    }
  };

  const paint = () => {
    if (closed) return;
    const status = backendStatus();
    render(
      h(SelectionDrawModal, {
        floor: params.floor,
        selectedText: params.selectedText,
        drafts,
        imageCount,
        generatingTags,
        committing,
        configured: status.configured,
        errorText,
        closing,
        onRegenerate: payload => {
          void runGenerate(payload.count, payload.instruction, payload.currentDrafts);
        },
        onCancelGenerate: () => {
          abortController?.abort();
        },
        onCommit: payload => {
          if (committing || generatingTags || closing) return;
          committing = true;
          paint();
          void commitSelectionTagsToFloor({
            chatId: params.chatId,
            floor: params.floor,
            swipeId: params.swipeId,
            expectedMessage: params.expectedMessage,
            selectedText: params.selectedText,
            contents: payload.contents,
            triggerGenerate: payload.triggerGenerate,
          }).then(ok => {
            committing = false;
            if (ok) close();
            else paint();
          });
        },
        onMinimize: minimize,
        onClose: () => {
          if (!committing) close();
        },
      }),
      container,
    );
  };

  paint();
  // 打开弹窗后立即发起首次 Tag 生成（不消耗任何图片生成额度）
  void runGenerate(params.initialCount);
}

/**
 * 供「快捷与状态合体挂件」直接调用的划线生图入口：
 * 1) 有未确认的划线草稿时直接一键恢复预览弹窗；
 * 2) 当前正文正好有有效划选文字时立即发起划线生图；
 * 3) 两者都没有时给出温和引导提示。
 */
export function triggerSelectionDrawFromQuickMenu(): 'resumed' | 'started' | 'empty' {
  if (selectionPreviewPending()) {
    resumeSelectionPreview();
    return 'resumed';
  }
  const captured = readValidSelection();
  if (captured) {
    activeSnapshot = captured;
    void onFloatButtonActivate();
    return 'started';
  }
  toastr.info(
    '在 AI 剧情正文里划选一段文字即可直接划线生图；有待确认的划线草稿时，点这里可一键恢复查看。',
    '划线生图',
  );
  return 'empty';
}

/**
 * 绑定聊天楼层划线生图监听（幂等）。
 */
export function bindSelectionDraw(): void {
  if (bound) return;
  bound = true;

  document.addEventListener('mouseup', event => {
    if (floatBar && event.target instanceof Node && floatBar.contains(event.target)) return;
    scheduleSelectionCheck(35);
  });

  document.addEventListener(
    'touchend',
    event => {
      if (floatBar && event.target instanceof Node && floatBar.contains(event.target)) return;
      scheduleSelectionCheck(130);
    },
    { passive: true },
  );

  document.addEventListener('selectionchange', () => {
    scheduleSelectionCheck(125);
  });

  document.addEventListener(
    'scroll',
    () => {
      if (!activeSnapshot || !floatBar?.classList.contains('is-visible')) return;
      const refreshed = readValidSelection();
      if (!refreshed) hideFloatBar();
      else {
        activeSnapshot = refreshed;
        positionFloatBar(refreshed);
      }
    },
    { capture: true, passive: true },
  );

  window.addEventListener('resize', () => {
    if (activeSnapshot && floatBar?.classList.contains('is-visible')) {
      const refreshed = readValidSelection();
      if (!refreshed) hideFloatBar();
      else {
        activeSnapshot = refreshed;
        positionFloatBar(refreshed);
      }
    }
  });
}
