import { h, render } from 'vue';

import PromptEditor from '@/floor/PromptEditor.vue';
import { rewriteSlotTagDraft } from '@/autoTag/runner';
import {
  clearAutoGenerateSlot,
  markForAutoGenerate,
  notifyAutoGenerateReady,
  type AutoGenerateOverrides,
} from '@/floor/autoGenerate';
import { slotKey } from '@/floor/genState';
import { hydrateMessage } from '@/floor/hydrate';
import {
  cancelSlotRewriteDraft,
  clearPendingRewriteDraft,
  getInFlightRewriteDirectorMode,
  getPendingRewriteDraft,
  isSlotRewriting,
  startSlotRewriteDraft,
  subscribeSlotRewrite,
} from '@/floor/promptRewriteStore';
import { confirmDialog } from '@/components/confirm';
import { getContext } from '@/st/context';
import {
  parseImageTagContent,
  parseImageTags,
  replaceImageTagAt,
  serializeImageTag,
  type ImageTagContent,
} from '@/st/imageTagRegex';
import { applyMessageText, type ApplyMessageResult } from '@/st/messageEdit';
import type { NaiPlan } from '@/state/settings';

/**
 * 命令式打开「编辑提示词」弹窗(供楼层卡片调用)。
 *
 * 挂载位置与 components/confirm.ts、floor/lightbox.ts 同款:插件 host 的 shadow root ——
 * 那里有 dist/index.css 与 --bbi-* 主题变量,挂 document.body 会裸奔无样式。
 * 特意**不**挂进卡片自己的 shadow root:弹窗是 fixed 全屏层,而卡片活在 .mes_text 内部,
 * 那里的层叠上下文与 overflow 会把它裁掉(灯箱同理,见 lightbox.ts)。
 *
 * 【提示词的真源是正文】
 * tag 原文存在 message.mes 里,不在 extra、不在 store。所以「编辑提示词」本质是一次
 * 正文写回:序列化新 tag → 原位替换第 seq 条 → applyMessageText(身份 CAS)→
 * 重水合。新 tag 换出新 promptHash,老图自动落进 stale 桶(卡片已有「旧提示词」角标
 * 与提示行),故「应用」不需要任何额外落地逻辑。
 */

// 与 index.ts 的 HOST_ID 一致
const HOST_ID = 'bbi-app-host';

/** 楼层坐标快照。弹窗活得比卡片长,这些一律开窗时取值,回调里绝不读 props。 */
export interface PromptEditorAt {
  chatId: string;
  messageId: number;
  swipeId: number;
  seq: number;
  /** 开窗时的 tag 原文:写回前用它确认 seq 还指向同一条 tag。 */
  rawTag: string;
}

export interface PromptEditorOptions {
  at: PromptEditorAt;
  /** 解析出的原始内容(弹窗的初值与「有没有真的改」的基准)。 */
  content: ImageTagContent;
  /** 当前提示词下已有几张图。 */
  historyCount: number;
  /** 后端是否已配置好。 */
  configured: boolean;
  /** 这条 tag 不能用当前方案出图的原因(见 generate.ts 的 tagBlockReason);空 = 可以。 */
  blockedReason?: string;
  /** 当前展示历史图的种子（有值时弹窗提供「锁定原图种子」单次微调勾选）。 */
  currentSeed?: number | null;
}

/** 同一时刻只允许一个编辑弹窗,重复调用先关旧的。 */
let closeCurrent: (() => void) | null = null;

/** 离场动画时长,与 base.css 的 .bbi-modal-enter/leave-active(0.15s)对齐。 */
const LEAVE_MS = 160;

/** 补水合的延时,与 hydrate.ts 的 LATE_HYDRATION_DELAY 同一口径。 */
const LATE_HYDRATION_MS = 100;

/** 写回未成功时给用户的说法(exhaustive:新增 ApplyMessageResult 分支时这里会编译报错)。 */
function failureReason(result: Exclude<ApplyMessageResult, 'saved'>): string {
  switch (result) {
    case 'chat-changed':
      return '聊天已切换,提示词未保存';
    case 'floor-changed':
      return '楼层已变化,提示词未保存';
    case 'swipe-changed':
      return '已切换到别的 swipe,提示词未保存';
    case 'build-failed':
      return '正文里的这条 tag 已被改动,请关闭弹窗后重新编辑';
    case 'unavailable':
      return 'SillyTavern 上下文不可用,提示词未保存';
  }
}

/**
 * 写回正文。返回 true 表示已落盘。
 *
 * 失败一律 toast 并返回 false,**弹窗不关** —— 用户可能刚打了几十个 tag,
 * 因为切了个 swipe 就把草稿吞掉是不可接受的。
 */
async function writeBack(
  at: PromptEditorAt,
  content: ImageTagContent,
  regenerate: boolean,
  overrides?: AutoGenerateOverrides,
): Promise<boolean> {
  const context = getContext();
  if (!context) {
    toastr.error('SillyTavern 上下文不可用', '柏宝绘');
    return false;
  }
  const message = context.chat?.[at.messageId];
  if (!message) {
    toastr.error('楼层已不存在,提示词未保存', '柏宝绘');
    return false;
  }

  const nextTag = serializeImageTag(content);

  // 未改动正文 tag 原文但点了「应用并重新生成」（如仅临时切换导演模式 / 画师串 / 锁种子 / 调参）：
  // 无需空写正文，但同样执行聊天 / swipe / 槽位原文 CAS 核验，确认槽位未漂移后再登记一次性覆写标记唤醒出图！
  if (regenerate && nextTag === at.rawTag) {
    if (context.getCurrentChatId() !== at.chatId) {
      toastr.warning(failureReason('chat-changed'), '柏宝绘');
      return false;
    }
    if ((message.swipe_id ?? 0) !== at.swipeId) {
      toastr.warning(failureReason('swipe-changed'), '柏宝绘');
      return false;
    }
    if (parseImageTags(message.mes ?? '')[at.seq] !== at.rawTag) {
      toastr.warning(failureReason('build-failed'), '柏宝绘');
      return false;
    }
    markForAutoGenerate(at.chatId, at.messageId, at.swipeId, at.seq, 'force', overrides);
    notifyAutoGenerateReady();
    return true;
  }

  // 标记必须挂在写回**之前**:写回即触发重水合或由 autoGenerateTick 立即唤醒卡片消费标记。
  // force 模式无条件开跑 —— 用户点的就是「重新生成」,即便这条提示词以前出过图。
  if (regenerate) {
    markForAutoGenerate(at.chatId, at.messageId, at.swipeId, at.seq, 'force', overrides);
  }

  let result: Awaited<ReturnType<typeof applyMessageText>>;
  try {
    result = await applyMessageText(
      at.messageId,
      currentText => {
        // 弹窗可能开着好几分钟。身份 CAS 只认聊天/楼层/swipe,**刻意不比对正文内容**
        // (那是与别的改正文插件共存的关键),所以「tag 数变了 / 这条 tag 被别人改了」
        // 拦不住,只能在这里按原文自己核对:seq 指的还是不是同一条。
        if (parseImageTags(currentText)[at.seq] !== at.rawTag) return null;
        return replaceImageTagAt(currentText, at.seq, nextTag);
      },
      at.chatId,
      at.swipeId,
      message,
    );
  } catch (error) {
    // 撤销标记:只取回自己这一枚,不能用 clearAutoGenerateForFloor(会连累同楼兄弟槽位)
    if (regenerate) {
      clearAutoGenerateSlot(at.chatId, at.messageId, at.swipeId, at.seq);
    }
    toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
    return false;
  }

  if (result !== 'saved') {
    if (regenerate) {
      clearAutoGenerateSlot(at.chatId, at.messageId, at.swipeId, at.seq);
    }
    toastr.warning(failureReason(result), '柏宝绘');
    return false;
  }

  // applyMessageText 内部会触发 MESSAGE_EDITED / MESSAGE_UPDATED,楼层通常已自行重水合;
  // 但 ST 编辑框开着时它走 settleActiveEditor 分支(**不发 MESSAGE_UPDATED**),没人来水合,
  // 故这里自己补。补两次的理由同 hydrate.ts 的 scheduleHydration:别的 ST 监听器可能在这之后
  // 才替换 .mes_text,晚班那次若锚点没变只是一次廉价 props patch(零重建、零重复消费标记)。
  hydrateMessage(at.messageId, context);
  // 必须在 hydrateMessage 把新 props.tag patch 进卡片之后再唤醒，防止旧卡片拿着旧 tag 抢跑消费标记
  if (regenerate) notifyAutoGenerateReady();
  setTimeout(() => {
    const later = getContext();
    if (!later || later.getCurrentChatId() !== at.chatId) return;
    hydrateMessage(at.messageId, later);
    if (regenerate) notifyAutoGenerateReady();
  }, LATE_HYDRATION_MS);
  return true;
}

/**
 * 从正文里重读第 seq 条 tag,算出重写落盘后弹窗该换成什么(纯函数,便于单测)。
 *
 * 返回 null = 什么都别动:正文读不到、seq 已不存在、或原文压根没变。不猜、不兜底——
 * 正文是提示词的唯一真源(见文件头),读不出就该保留用户眼前的东西。
 *
 * **rawTag 与 content 必须一起换**:只换 content(回填了输入框)不换 rawTag,用户接着点
 * 「应用」会撞上「这条 tag 已被改动」,而改动它的正是我们自己触发的这次重写。
 */
export function nextEditorState(
  text: string | undefined,
  seq: number,
  currentRawTag: string,
): { rawTag: string; content: ImageTagContent } | null {
  if (typeof text !== 'string') return null;
  const nextRaw = parseImageTags(text)[seq];
  if (nextRaw === undefined || nextRaw === currentRawTag) return null;
  return { rawTag: nextRaw, content: parseImageTagContent(nextRaw) };
}

export function openPromptEditor(options: PromptEditorOptions): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;
  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);
  let busy = false;
  /** 草稿是否已改动:由组件 emit('dirty') 推上来。 */
  let dirty = false;
  /** 已请求关闭:置上后重渲染一次让组件播离场动画,LEAVE_MS 后真卸载。 */
  let closing = false;
  /** 正在问「放弃修改?」:ConfirmDialog 自己不处理 Esc,而本弹窗的捕获监听还活着,
   *  不挡住的话连按 Esc 会叠出好几个确认框。 */
  let asking = false;
  const planKey = slotKey(options.at.chatId, options.at.messageId, options.at.swipeId, options.at.seq);
  const content: ImageTagContent = options.content;
  const rawTag = options.at.rawTag;

  // 若本槽位有上次后台跑完但尚未应用的暂存草稿，开窗时自动无缝恢复！
  const existingDraft = getPendingRewriteDraft(planKey, rawTag);
  let draftSeq = existingDraft ? 1 : 0;
  let rewrittenDraft: { seq: number; content: ImageTagContent } | null = existingDraft
    ? { seq: draftSeq, content: existingDraft.content }
    : null;
  let restoredDraft = Boolean(existingDraft);
  let rewritten = false;
  const initialDirectorModeId = existingDraft?.directorModeId || getInFlightRewriteDirectorMode(planKey);
  let closed = false;

  // 订阅后台重写进度：弹窗开着时跑完直接回填，关窗只退订绝不中止后台请求
  const unsubscribe = subscribeSlotRewrite(planKey, event => {
    if (closed) return;
    if (event.kind === 'done') {
      if (event.draft.rawTag === rawTag) {
        rewrittenDraft = { seq: ++draftSeq, content: event.draft.content };
        rewritten = true;
        restoredDraft = false;
      }
      paint();
    } else if (event.kind === 'error') {
      toastr.error(event.message, '柏宝绘');
      paint();
    } else if (event.kind === 'cancelled') {
      paint();
    }
  });

  const close = () => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    unsubscribe();
    // 刻意不中止在途重写：主动关窗去看正文时后台继续跑完并自动暂存草稿，绝不白花额度
    closing = true;
    paint();
    setTimeout(() => {
      closed = true;
      render(null, container);
      container.remove();
    }, LEAVE_MS);
  };
  closeCurrent = close;

  const startRewrite = (
    instruction = '',
    directorModeId = '',
    currentDraft?: ImageTagContent,
  ): void => {
    if (busy || closing || isSlotRewriting(planKey)) return;
    rewritten = false;
    restoredDraft = false;
    void startSlotRewriteDraft(
      planKey,
      rawTag,
      directorModeId,
      signal =>
        rewriteSlotTagDraft(
          options.at.messageId,
          options.at.seq,
          instruction,
          directorModeId,
          signal,
          currentDraft,
        ),
      () => {
        toastr.info('AI 重写草稿已完成并暂存，点开「编辑提示词」即可查看与应用', '柏宝绘');
      },
    );
    paint();
  };

  const cancelRewrite = (): void => {
    cancelSlotRewriteDraft(planKey);
    paint();
  };

  /**
   * 「AI 重写」按钮：直接以当前弹窗草稿（含刚添加的角色与改动）为基准生成新草稿，
   * 不再弹出互相矛盾的「手改会被顶掉」警告框，也不自动落盘或消耗生图额度。
   */
  const rewrite = (
    instruction = '',
    directorModeId = '',
    currentDraft?: ImageTagContent,
  ): void => {
    if (busy || asking || closing || isSlotRewriting(planKey)) return;
    startRewrite(instruction, directorModeId, currentDraft);
  };

  /** 关窗请求:
   *  - 若正在 AI 重写：主动点 × / 取消直接关闭弹窗，后台继续跑完并暂存，不打断也不烦人；
   *  - 若草稿改过且有未保存改动（非后台暂存自动保存态）：问一句确认，选放弃则清暂存。 */
  const requestClose = () => {
    if (busy || asking || closing) return;
    if (isSlotRewriting(planKey)) {
      close();
      return;
    }
    if (!dirty) {
      close();
      return;
    }
    asking = true;
    void confirmDialog({
      title: '关闭编辑弹窗',
      text: getPendingRewriteDraft(planKey, rawTag)
        ? '当前输入框里有尚未应用的提示词改动。若直接放弃将清空本次重写草稿。'
        : '提示词的改动还没有应用，关闭后会丢失。',
      confirmText: '放弃并关闭',
      cancelText: '继续编辑',
      tone: 'danger',
    }).then(ok => {
      asking = false;
      if (ok) {
        clearPendingRewriteDraft(planKey);
        close();
      }
    });
  };

  /**
   * 重渲染(props patch,组件实例与草稿都留着 —— 写回失败时用户不丢输入)。
   *
   * **不用 ref 拿组件实例**:命令式 render 没有父组件,`ref` 的 owner 为 null,
   * 挂载时 Vue 因 parentComponent 护栏静默跳过、卸载时无护栏直接抛
   * "Cannot read properties of null (reading 'refs')",且 ref 从未生效
   * → 拿不到实例 → 关不掉弹窗。状态一律走 props/emit。
   */
  const paint = () => {
    // 迟到的重绘一律丢弃(见 closed 的注释):容器已脱档,但 ModalMask 会 Teleport 出去,
    // 渲染进去等于把关掉的弹窗又贴回屏幕,且再也关不掉。
    if (closed) return;
    render(
      h(PromptEditor, {
        content,
        rewrittenDraft,
        initialDirectorModeId,
        restoredDraft,
        historyCount: options.historyCount,
        configured: options.configured,
        blockedReason: options.blockedReason ?? '',
        currentSeed: options.currentSeed ?? null,
        busy,
        rewriting: isSlotRewriting(planKey),
        rewritten,
        closing,
        onDirty: (value: boolean) => {
          dirty = value;
        },
        onRewrite: rewrite,
        onCancelRewrite: cancelRewrite,
        onDiscardDraft: () => {
          clearPendingRewriteDraft(planKey);
          rewritten = false;
          restoredDraft = false;
          paint();
        },
        onApply: (
          value: ImageTagContent,
          regenerate: boolean,
          applyOpts?: { lockSeed?: boolean; naiPlanOverride?: NaiPlan; directorModeOverride?: string },
        ) => {
          if (busy || closing) return;
          busy = true;
          paint();
          const seedOverride =
            regenerate && applyOpts?.lockSeed && typeof options.currentSeed === 'number'
              ? options.currentSeed
              : undefined;
          const directorModeOverride =
            regenerate && applyOpts?.directorModeOverride?.trim()
              ? applyOpts.directorModeOverride.trim()
              : undefined;
          const overrides: AutoGenerateOverrides | undefined =
            regenerate && (seedOverride !== undefined || applyOpts?.naiPlanOverride || directorModeOverride)
              ? {
                  ...(seedOverride !== undefined ? { seed: seedOverride } : {}),
                  ...(applyOpts?.naiPlanOverride ? { naiPlan: applyOpts.naiPlanOverride } : {}),
                  ...(directorModeOverride ? { directorModeId: directorModeOverride } : {}),
                }
              : undefined;
          void writeBack({ ...options.at, rawTag }, value, regenerate, overrides).then(ok => {
            busy = false;
            if (ok) {
              clearPendingRewriteDraft(planKey);
              close();
            } else {
              paint();
            }
          });
        },
        onClose: requestClose,
      }),
      container,
    );
  };
  paint();
}
