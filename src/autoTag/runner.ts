import { reactive } from 'vue';
import { requestCompletion, requestViaMainApi } from '@/api/client';
import {
  buildSameRoundBonusInstruction,
  buildSeparateBonusMessages,
  extractBonusCastFromEntries,
  listAllBonusPresets,
  parseBonusCards,
  recordBonusDrawnIds,
  rollBonusPresets,
  shouldTriggerAutoBonus,
  type BonusCastMember,
  type BonusCategory,
  type BonusManualDrawPick,
  type BonusPreset,
  type ParsedBonusCard,
} from '@/autoTag/bonusPresets';
import { readBookMemory } from '@/autoTag/bookMemory';
import {
  applyPositionedCharRefs,
  entriesAtPosition,
  resolveCharAnchors,
  type PositionedCharOp,
} from '@/autoTag/charAnchors';
import { prepareTargetText, resolveSafeInsertLine } from '@/autoTag/clean';
import { fetchCharCard, fetchWorldInfo } from '@/autoTag/context';
import { ensureComicPanelPositiveAnchor } from '@/autoTag/comicStoryboard';
import { isValidDirectorModeId, listDirectorModeOptions } from '@/autoTag/directorModes';
import { beginGeneration, clearGeneration, consumeGeneration } from '@/autoTag/generationGate';
import {
  buildSeparatePropMediaMessages,
  sanitizePropMediaPrompt,
  type FloorPropTask,
  type PropCardMeta,
  type PropPlaceholderBrief,
} from '@/autoTag/immersiveDirector';
import { autoTagProfile, buildAutoTagMessages, isNaiComicDirectorActive, type AutoTagProfile } from '@/autoTag/prompt';
import { shouldRollPropCard } from '@/autoTag/propPromptInjector';
import { rebaseImagePositions, type RebaseReport } from '@/autoTag/rebase';
import {
  BBI_IMAGE_EXTRA_KEY,
  buildSelectionTaskNote,
  injectSelectionTagsPreservingExisting,
  locateSelectedSegment,
  shiftImageStoreSlotsForInsertion,
} from '@/autoTag/selectionPlan';
import { buildDetachedBonusRewriteNote, buildSlotTaskNote } from '@/autoTag/slotPlan';
import { enqueueBonusDropGenerations } from '@/floor/bonusDropRunner';
import { listDropPresetIdsNearFloor } from '@/floor/bonusDropStore';
import {
  BBI_CHAR_EXTRA_KEY,
  CHAR_TAG_FIELDS,
  charTagsBeforeFloor,
  createCharTagNewOp,
  createCharTagSetOp,
  emptyCharFields,
  lockedCharTagNames,
  makeCharTagFloorDelta,
  readCharTagFloorDelta,
  recomputeCharTags,
  type CharTagAutoOp,
  type CharTagEntry,
  type CharTagField,
} from '@/state/charTags';
import {
  injectImageTags,
  parseComicPlan,
  parseFallbackPropCardFromRaw,
  parseImagePlan,
  parsePropMediaFromRaw,
  type FallbackPropCardItem,
  type ImageInsertion,
  type ImagePlan,
  type PropMediaItem,
} from '@/autoTag/protocol';
import { bakeAppearance, comicAppearance, type ComicLayout } from '@/backends/mossLayout';
import { templateSupportsNegative } from '@/backends/comfyTemplates';
import { getWorkflowPlaceholders } from '@/backends/comfyui';
import {
  clearAutoGenerateForFloor,
  clearAutoGenerateSlot,
  consumeAutoGenerate,
  markForAutoGenerate,
} from '@/floor/autoGenerate';
import {
  ensureBonusCastOrUserFallback,
  pickBonusCastPerPreset,
  resolveBonusChatKey,
  resolveEffectiveBonusCast,
} from '@/floor/bonusCastMemory';
import { beginPropPlan, clearAllPropPlans, endPropPlan } from '@/floor/propPlanState';
import { applyMessageText, type ApplyMessageResult } from '@/st/messageEdit';
import { getContext, isAiStoryMessage, type STMessage } from '@/st/context';
import {
  extractBonusImageTags,
  hasStoryImageTagTrace,
  IMAGE_TAG_FIND_REGEX,
  imageTagKind,
  parseImageTagContent,
  parseImageTags,
  parsePropPlaceholders,
  replaceImageTagAt,
  serializeImageTag,
  stripImageTags,
  stripPropPlaceholderTags,
  type ImageTagContent,
} from '@/st/imageTagRegex';
import { hydrateMessage } from '@/floor/hydrate';
import { remapBonusEntriesSlotSeqs, type BbiImageStore } from '@/floor/storage';
import {
  activeBonusNaiPlan,
  activeComfyPreset,
  activePropCardNaiPlan,
  DEFAULT_JAILBREAK_PROMPT,
  effectivePropCardMode,
  effectivePropCardStylePool,
  effectivePropCardTiming,
  ensureBonusSettings,
  ensureDirectorPresets,
  ensureSelectDrawSettings,
  getBonusGenChannel,
  getTagGenChannel,
  isCurrentChatExcluded,
  settings,
} from '@/state/settings';

const processed = new Set<string>();
const running = new Map<string, AbortController>();
export interface ActiveAutoTagTask {
  id: string;
  floor: number;
  kind: 'tag' | 'bonus';
}
const activeTasks = reactive(new Map<string, ActiveAutoTagTask>());
let bonusTaskSeq = 0;

/** 列出当前在途的副 API 规划任务（正文写 tag / 盲盒抽签写词），供队列状态浮条展示。 */
export function listActiveAutoTagTasks(): ActiveAutoTagTask[] {
  return [...activeTasks.values()];
}
let bound = false;
const scheduled = new Set<ReturnType<typeof setTimeout>>();
const DIAGNOSTIC_PREFIX = '[BBI][AutoTagDebug]';

function diagnostic(event: string, payload: unknown = null): void {
  const seen = new WeakSet<object>();
  let detail: string;
  try {
    const json = JSON.stringify(payload, (_key, value: unknown) => {
      if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
      if (typeof value === 'bigint') return String(value);
      if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
      if (value && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
      }
      return value;
    });
    detail = json ?? String(payload);
  } catch (error) {
    detail = JSON.stringify({ stringifyError: error instanceof Error ? error.message : String(error) });
  }
  console.info(`${DIAGNOSTIC_PREFIX} ${event} ${detail}`);
}

/**
 * 放弃本次运行并交代原因:诊断日志照旧记全量,**手动路径必须同时给 toast**。
 *
 * 手动点击是显式意图,静默 return 在用户那里就等于「按钮点了没反应」——查不出、
 * 也没法反馈。自动路径保持安静(每层楼都弹一次没人受得了),它的去向看诊断日志。
 */
function abort(
  floor: number,
  reason: string,
  manual: boolean | undefined,
  hint: string,
  payload: Record<string, unknown> = {},
): void {
  diagnostic('runForFloor:skip', { floor, reason, ...payload });
  if (manual) toastr.warning(hint, '柏宝绘');
}

function activeSwipeId(message: STMessage): number | null {
  if (!Array.isArray(message.swipes)) return null;
  return typeof message.swipe_id === 'number' ? message.swipe_id : 0;
}

function textHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

interface RunOptions {
  /** 手动触发(楼层按钮):绕过 autoTag.enabled 与 processed 去重;空结果也给出反馈。 */
  manual?: boolean;
  /** 重新生成:先把已有 tag 从正文剔除再分析/注入;旧图片保留在卡片历史里。 */
  replace?: boolean;
  /**
   * 单槽位提示词重写(卡片「AI 重写提示词」):只替换该 seq 的 tag,其余 tag 与图片一字不动。
   * **画面不变**——写回按 seq 原位替换,模型返回的 position 压根不参与写回,措辞口径见
   * slotPlan.buildSlotTaskNote。分析基底同样剔除全部旧 tag,但强制输出恰好 1 张,
   * 且忽略本次 AI 的 changes(首次全量分析已为整楼建过档)。
   */
  slot?: { seq: number; instruction?: string; directorModeId?: string };
}

/** 放弃写入的用户可读原因。文本变化已不在其中——那是正常情况,会 rebase 后照常写入。 */
const ABANDON_REASON: Partial<Record<ApplyMessageResult, string>> = {
  'chat-changed': '已切换聊天，本次没有写入生图 tag',
  'floor-changed': '该楼层已被删除或替换，本次没有写入生图 tag',
  'swipe-changed': '已切换 swipe，本次没有写入生图 tag',
  'build-failed': '楼层正文已被大幅改写或已存在生图 tag，本次没有写入',
  unavailable: '当前聊天不可写入，本次没有写入生图 tag',
};

/** 重定位结果的一行摘要;全部原位命中时返回空串(无需记日志)。 */
function describeRebase(report: RebaseReport): string {
  if (!report.remapped && !report.drifted) return '';
  const parts = [`原位 ${report.anchored}`];
  if (report.remapped) parts.push(`跟随改写句 ${report.remapped}`);
  if (report.drifted) parts.push(`顺延到上一段 ${report.drifted}`);
  return parts.join(' · ');
}

/** 把 AI 报告的 changes 转成当前楼层操作;真正写回在正文 CAS 成功时一次完成。 */
function planChangeOps(plan: ImagePlan): PositionedCharOp[] {
  const ops: PositionedCharOp[] = [];
  for (const change of plan.changes) {
    let op: CharTagAutoOp | null = null;
    if (change.field === 'new') {
      // value 可能是结构化字段的 JSON 串(protocol.ts 拼),也可能是整串 tag 文本
      let fields: Partial<Record<CharTagField, string>> | null = null;
      let value = '';
      if (change.value.startsWith('{')) {
        try {
          const parsed = JSON.parse(change.value) as Record<string, unknown>;
          const picked: Partial<Record<CharTagField, string>> = {};
          for (const field of CHAR_TAG_FIELDS) {
            const value = parsed[field];
            if (typeof value === 'string' && value.trim()) picked[field] = value.trim();
          }
          if (Object.keys(picked).length) fields = picked;
        } catch {
          /* 非 JSON → 当整串处理 */
        }
      }
      if (!fields && change.value) value = change.value;
      op = createCharTagNewOp(
        {
          name: change.name,
          fields: { ...emptyCharFields(), ...(fields ?? {}) },
          raw: value,
          nl: change.nl ?? '',
          source: 'ai',
          desc: '',
        },
        change.reason,
      );
    } else if (change.field === 'nl') {
      op = createCharTagSetOp(change.name, 'nl', change.value || change.nl || '', change.reason);
    } else {
      op = createCharTagSetOp(change.name, change.field, change.value, change.reason);
    }
    if (op) ops.push({ op, sourceLine: change.sourceLine });
  }
  return ops.sort((left, right) => left.sourceLine - right.sourceLine);
}

/**
 * 漫画分镜里带 name 的人物:按库把固定外貌补进 caption。MOSS 靠逐字复用同一串词认人,
 * 交给 AI 抄写迟早会漂;库里查不到的名字原样留着,收进 unknown 交给调用方告警。
 */
function bakeComicAppearance(layout: ComicLayout, entries: CharTagEntry[], unknown: Set<string>): void {
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  for (const item of layout.items) {
    if (item.label !== 'character' || !item.name) continue;
    const entry = byName.get(item.name);
    if (entry) item.caption = bakeAppearance(item.caption, comicAppearance(entry));
    else unknown.add(item.name);
  }
}

/** 将副 API 产出的实体媒介配图条目完成角色外貌锚定与 Q 版泄漏净化（绝不套用漫画强制分格锚点）。 */
function finalizePropMediaContent(
  item: PropMediaItem,
  prop: PropCardMeta,
  entries: CharTagEntry[],
  effectiveOps: PositionedCharOp[],
  sourceLine: number,
  profile: AutoTagProfile,
  lockedNames: ReadonlySet<string>,
  unknownNames: Set<string>,
): ImageTagContent {
  const tagRes = applyPositionedCharRefs(item.tag, entries, effectiveOps, sourceLine, 'tag', lockedNames);
  for (const n of tagRes.unknown) unknownNames.add(n);
  const rawTag = tagRes.text || item.tag;
  const finalTag = sanitizePropMediaPrompt(rawTag, prop, item.characters.length > 0) || rawTag;

  const finalNl =
    profile.nl && item.nl
      ? (() => {
          const nlRes = applyPositionedCharRefs(item.nl, entries, effectiveOps, sourceLine, 'nl', lockedNames);
          for (const n of nlRes.unknown) unknownNames.add(n);
          return nlRes.text;
        })()
      : '';

  const finalChars = item.characters.map(ch => {
    const cTag = applyPositionedCharRefs(ch.tag, entries, effectiveOps, sourceLine, 'tag', lockedNames);
    for (const n of cTag.unknown) unknownNames.add(n);
    const cNl =
      profile.nl && ch.nl
        ? (() => {
            const r = applyPositionedCharRefs(ch.nl, entries, effectiveOps, sourceLine, 'nl', lockedNames);
            for (const n of r.unknown) unknownNames.add(n);
            return r.text;
          })()
        : '';
    return { name: ch.name, tag: cTag.text, nl: cNl };
  });

  return {
    tag: finalTag,
    nl: finalNl,
    negative: item.negative ?? '',
    characters: finalChars,
    size: profile.lockedSize ?? item.size,
    prop,
  };
}

/**
 * 原位把正文中指定的 `<bbi_prop>` 占位替换为 `<bbi_image>…<prop>…</prop></bbi_image>`，
 * 并精确算出每张新落位卡片在全文 `<bbi_image>` 序列中的最终 0-based `seq`（便于顺移旧图历史）。
 */
function replacePropPlaceholdersPreservingOrder(
  currentText: string,
  replacements: ReadonlyArray<{ propIndex: number; serializedTag: string }>,
): { nextText: string; insertedSeqs: number[] } | null {
  if (!replacements.length) return null;
  const propSpans: Array<{ start: number; end: number }> = [];
  const propRe = /<bbi_prop>[\s\S]+?<\/bbi_prop>/gi;
  for (let m = propRe.exec(currentText); m; m = propRe.exec(currentText)) {
    propSpans.push({ start: m.index, end: m.index + m[0].length });
  }
  if (!propSpans.length) return null;

  const imageStarts: number[] = [];
  const imgRe = /<bbi_image>[\s\S]+?<\/bbi_image>/gi;
  for (let m = imgRe.exec(currentText); m; m = imgRe.exec(currentText)) {
    imageStarts.push(m.index);
  }

  const byIndex = new Map<number, string>();
  for (const r of replacements) {
    if (Number.isInteger(r.propIndex) && r.propIndex >= 0 && r.propIndex < propSpans.length) {
      byIndex.set(r.propIndex, r.serializedTag);
    }
  }
  const ordered = [...byIndex.entries()].sort((a, b) => a[0] - b[0]);
  if (!ordered.length) return null;

  let nextText = '';
  let cursor = 0;
  const insertedSeqs: number[] = [];
  ordered.forEach(([propIndex, serializedTag], idx) => {
    const span = propSpans[propIndex];
    const beforeExisting = imageStarts.filter(pos => pos < span.start).length;
    insertedSeqs.push(beforeExisting + idx);
    nextText += currentText.slice(cursor, span.start) + serializedTag;
    cursor = span.end;
  });
  nextText += currentText.slice(cursor);
  return { nextText, insertedSeqs };
}

/** 独立轮次兜底补位：在保留楼层全部既有 `<bbi_image>` 的前提下，于指定段落行尾插入实体媒介卡。 */
function injectFallbackPropPreservingExisting(
  currentText: string,
  sourceLine: number,
  serializedTag: string,
): { nextText: string; insertSeq: number } {
  const lines: Array<{ text: string; eol: string; end: number }> = [];
  const nlRe = /\r\n|\n|\r/g;
  let start = 0;
  for (let m = nlRe.exec(currentText); m; m = nlRe.exec(currentText)) {
    lines.push({ text: currentText.slice(start, m.index), eol: m[0], end: m.index });
    start = m.index + m[0].length;
  }
  lines.push({ text: currentText.slice(start), eol: '', end: currentText.length });

  let targetLine = Math.min(lines.length - 1, Math.max(0, sourceLine));
  targetLine = resolveSafeInsertLine(currentText, targetLine);
  while (
    targetLine + 1 < lines.length &&
    /^\s*<bbi_image>[\s\S]+?<\/bbi_image>\s*$/i.test(lines[targetLine + 1].text)
  ) {
    targetLine += 1;
  }
  const prefix = currentText.slice(0, lines[targetLine].end);
  const insertSeq = (prefix.match(IMAGE_TAG_FIND_REGEX) ?? []).length;
  const eol = lines[targetLine].eol || lines.find(l => l.eol)?.eol || '\n';
  const nextText = `${prefix}${eol}${serializedTag}${currentText.slice(lines[targetLine].end)}`;
  return { nextText, insertSeq };
}

function activeComfySupportsNegative(): boolean {
  if (settings.defaultBackend !== 'comfyui') return false;
  const preset = activeComfyPreset();
  if (preset.mode === 'simple') return templateSupportsNegative(preset.simple.template);
  if (!preset.workflow.trim()) return false;
  try {
    return getWorkflowPlaceholders(preset.workflow).includes('negative_prompt');
  } catch {
    return false;
  }
}

async function runForFloor(floor: number, opts: RunOptions = {}): Promise<void> {
  const context = getContext();
  diagnostic('runForFloor:enter', {
    floor,
    manual: Boolean(opts.manual),
    replace: Boolean(opts.replace),
    slotSeq: opts.slot?.seq ?? null,
    chatId: context?.getCurrentChatId?.() ?? '',
    extensionEnabled: settings.enabled,
    autoTagEnabled: settings.autoTag.enabled,
  });
  if (!context) {
    abort(floor, 'missing-context', opts.manual, 'SillyTavern 还没就绪，请稍后重试');
    return;
  }
  if (!settings.enabled) {
    abort(floor, 'extension-disabled', opts.manual, '柏宝绘已停用，请先在插件设置里开启');
    return;
  }
  if (!opts.manual && !settings.autoTag.enabled) {
    diagnostic('runForFloor:skip', { floor, reason: 'auto-tag-disabled' });
    return;
  }
  // 排除角色闸门(与柏宝书同名单):该角色名所在聊天的自动 tag 全流程停用,
  // 手动按钮也在 actionButton 层撤掉,这里做兜底(手动触发时给反馈)。
  if (isCurrentChatExcluded()) {
    abort(floor, 'chat-excluded', opts.manual, '该角色已被排除，不生成生图 tag');
    return;
  }
  const message = context.chat[floor];
  const messageDiagnostic = message
    ? {
        isUser: message.is_user,
        isSystem: message.is_system,
        textLength: typeof message.mes === 'string' ? message.mes.length : -1,
        extraType: message.extra?.type ?? null,
      }
    : null;
  // 与楼层按钮同一个谓词(st/context.ts):被 /hide 隐藏的普通楼算剧情楼,照样能跑
  if (!isAiStoryMessage(message)) {
    abort(floor, 'not-ai-story-message', opts.manual, '这一楼不是可插图的剧情楼层（用户楼 / ST 系统楼）', {
      message: messageDiagnostic,
    });
    return;
  }
  const rawSource = message.mes;
  const slot = opts.slot;
  // 单槽重写的目标:开跑时快照第 seq 条 tag 的原文,写回前用它确认 seq 指的还是同一条
  // (同提示词编辑弹窗的纪律)。正文这会儿已经没这条 tag = 期间被删/换 swipe,直接放弃。
  const slotRawTag = slot ? parseImageTags(rawSource)[slot.seq] : undefined;
  if (slot && slotRawTag === undefined) {
    abort(
      floor,
      'slot-missing',
      true,
      `第 ${slot.seq + 1} 张图片的提示词已不存在（可能已换 swipe 或被编辑），本次没有重写`,
    );
    return;
  }
  // 漫画只提供整楼重新生成:当前方案是漫画,或要重写的这条本身是漫画 tag,都没有按槽位
  // 重写的协议(卡片上也不给入口,这里兜底)。
  if (
    slot &&
    slotRawTag !== undefined &&
    (autoTagProfile().comic || imageTagKind(parseImageTagContent(slotRawTag)) === 'comic')
  ) {
    abort(floor, 'slot-comic', true, '漫画只支持整楼重新生成，不能单独重写某一页');
    return;
  }
  // 探测口径与按钮层同源(imageTagRegex.hasStoryImageTagTrace):
  // 只看「正文生图 tag」或损坏残骸，忽略楼底已有的画集特典盲盒 tag；
  // 这样先开盲盒再生正文图时不会误判为已有正文图而拦截跳过。
  // 单槽重写以「本楼已有 tag」为前提,不受此闸门拦截。
  if (hasStoryImageTagTrace(rawSource) && !opts.replace && !slot) {
    abort(
      floor,
      'already-has-image-tag',
      opts.manual,
      '本楼已有生图 tag，没有确认重新生成，本次未改动',
    );
    if (!opts.manual) console.debug(`[柏宝绘] 第 ${floor} 楼已经含有 bbi_image tag，跳过自动分析`);
    return;
  }
  // 始终基于剔除全部旧 tag（含已有盲盒 tag）后的纯净正文分析，避免盲盒 tag 干扰段落定位；
  // 写回时会把楼层原本已有的盲盒原样保留并拼回楼底。
  const source = stripImageTags(rawSource);
  if (!source.trim()) {
    abort(floor, 'empty-source', opts.manual, '本楼正文是空的（或只剩生图 tag），没有可分析的内容');
    return;
  }
  const preparedTarget = prepareTargetText(source, settings.excludes.customStripTags);
  if (!preparedTarget.segments.length) {
    abort(
      floor,
      'no-target-segments',
      opts.manual,
      '本楼正文清洗后没剩下叙事内容（可能被「剔除标签」名单或思维链/注释规则全删了），没有可分析的段落',
      { sourceLength: source.length },
    );
    return;
  }

  const chatId = context.getCurrentChatId?.() ?? '';
  if (!chatId) {
    abort(floor, 'missing-chat-id', opts.manual, '当前没有打开的聊天，本次没有生成生图 tag');
    return;
  }
  const swipeId = activeSwipeId(message);
  const identity = `${chatId}\u0000${floor}\u0000${swipeId ?? 'none'}\u0000${textHash(source)}`;
  // 手动是显式意图:即使同一正文自动流程已处理过(比如结论是无需插图)也照跑,
  // 但仍写入 processed,防止自动流程随后对同一正文重复请求。
  if (!opts.manual && processed.has(identity)) {
    diagnostic('runForFloor:skip', { floor, reason: 'already-processed', chatId, swipeId, identity });
    return;
  }
  processed.add(identity);
  diagnostic('runForFloor:start', {
    floor,
    chatId,
    swipeId,
    identity,
    sourceLength: source.length,
    segmentCount: preparedTarget.segments.length,
  });

  const runKey = `${chatId}\u0000${floor}`;
  running.get(runKey)?.abort();
  const controller = new AbortController();
  running.set(runKey, controller);
  activeTasks.set(runKey, { id: runKey, floor, kind: 'tag' });
  const markSwipeId = message.swipe_id ?? 0;
  let startedPropPlan = false;

  try {
    const memory = readBookMemory(floor, context.chat[floor]?.mes ?? '', context.name1);
    // 单槽重写:库文本要包含本楼已落档的增量(首次全量分析建的档),否则 AI 会把
    // 已建档角色当新人重写。charTagsBeforeFloor(floor + 1) 正好含本楼(swipe 匹配时生效)。
    const entriesBefore = slot ? charTagsBeforeFloor(floor + 1) : charTagsBeforeFloor(floor);
    // 锁定名(全局库 ⊖ 本聊天基线):AI 的 changes 对这些名字一律无效,库文本里带 [locked] 标记
    const lockedNames = lockedCharTagNames();
    // 纯本地渲染:建档由主请求在同一次输出里完成(changes 的 field="new")
    const anchors = resolveCharAnchors(entriesBefore, lockedNames);
    // 单槽重写:协议强制「恰好 1 张」,并把该槽位当前提示词与其余槽位摘要带给模型
    // (锚住同一个画面、别抢别人的画面)。min/max 要同时覆盖 build 的规则文案与下面的
    // parse 校验,只改一处会自相矛盾。
    // 单槽重写支持临时切换导演模式（仅本次请求与随后的单次出图生效，绝不改动全局导演模式）
    const baseDirectorPresets = ensureDirectorPresets();
    const requestedDirectorModeId = slot?.directorModeId?.trim() || '';
    const slotDirectorModeId =
      requestedDirectorModeId && isValidDirectorModeId(baseDirectorPresets, requestedDirectorModeId)
        ? requestedDirectorModeId
        : '';
    // 开跑即浅拷贝快照 settings.autoTag，确保写协议与返回验收共享同一份 minImages/maxImages；
    // 用户等待生成途中修改张数仅影响下一楼，不再误拦截当前正在跑的轮次。
    const promptOptions = slot
      ? {
          ...settings.autoTag,
          minImages: 1,
          maxImages: 1,
          ...(slotDirectorModeId
            ? { directorPresets: { ...baseDirectorPresets, activeModeId: slotDirectorModeId } }
            : {}),
        }
      : { ...settings.autoTag };
    // 协议形态开跑时快照一次:写协议、验收与收尾同一份,用户中途拨开关也不会前后不一
    const profile = autoTagProfile();
    const comicDirectorSnapshot = slotDirectorModeId
      ? profile.naiCharPrompts && slotDirectorModeId === 'comic'
      : isNaiComicDirectorActive();

    // 剧情道具卡判定（全导演模式通用，仅跳过 ComfyUI 整楼漫画方案与单槽重写，对主线正文严格零注入）：
    // 1) 若历史楼层留有存量 <bbi_prop> 占位卡，仍向下兼容原地配图；
    // 2) 开启「每楼必出」或「随机出现」(前端 CSPRNG 50%) 命中时，由写 tag API 同轮或独立轮次生成道具卡。
    const parsedPlaceholders = !slot && !profile.comic ? parsePropPlaceholders(rawSource) : [];
    const validPlaceholders: PropPlaceholderBrief[] = [];
    parsedPlaceholders.forEach((entry, index) => {
      if (entry) validPlaceholders.push({ index, prop: entry.prop, scene: entry.scene });
    });
    const propMode = effectivePropCardMode();
    const propTiming = effectivePropCardTiming();
    const needsFallbackProp =
      !slot &&
      !profile.comic &&
      validPlaceholders.length === 0 &&
      shouldRollPropCard(propMode);
    const floorPropTask: FloorPropTask | null =
      !slot && !profile.comic
        ? validPlaceholders.length > 0
          ? { kind: 'pair_placeholders', placeholders: validPlaceholders }
          : needsFallbackProp
            ? { kind: 'fallback_create' }
            : null
        : null;
    const sameRoundProp = Boolean(floorPropTask && propTiming !== 'separate');
    const separateRoundProp = Boolean(floorPropTask && propTiming === 'separate');

    if (sameRoundProp && validPlaceholders.length > 0) {
      beginPropPlan(chatId, floor, markSwipeId);
      startedPropPlan = true;
    }

    // 画集特典盲盒自动判定（仅非单槽重写路径）：前端先按设定张数抽签，自动避开近期已抽与近 2 楼已出现的特典，防重不卡顿
    const bonusCfg = ensureBonusSettings();
    const triggerAutoBonus = !slot && shouldTriggerAutoBonus(bonusCfg);
    const recentBonusIds = new Set<string>();
    for (let f = floor; f >= Math.max(0, floor - 2); f -= 1) {
      const m = context.chat[f];
      if (!m?.mes) continue;
      for (const t of parseImageTags(m.mes)) {
        const bid = parseImageTagContent(t).bonus?.presetId;
        if (bid) recentBonusIds.add(bid);
      }
    }
    for (const dropBid of listDropPresetIdsNearFloor(floor, 2)) {
      recentBonusIds.add(dropBid);
    }
    const activeBonusChar = context.name2;
    const rolledAutoBonus: BonusPreset[] = triggerAutoBonus
      ? rollBonusPresets(bonusCfg, bonusCfg.countPerFloor, {
          excludeIds: recentBonusIds,
          characterName: activeBonusChar,
        })
      : [];
    const sameRoundBonus =
      triggerAutoBonus && rolledAutoBonus.length > 0 && bonusCfg.apiMode === 'same_round' && !profile.comic;
    const separateRoundBonus = triggerAutoBonus && rolledAutoBonus.length > 0 && !sameRoundBonus;

    const slotDirectorModeLabel = slotDirectorModeId
      ? (listDirectorModeOptions(baseDirectorPresets).find(opt => opt.id === slotDirectorModeId)?.label ?? slotDirectorModeId)
      : '';
    const baseTaskNote = slot
      ? buildSlotTaskNote(rawSource, slot.seq, undefined, slot.instruction ?? '', slotDirectorModeLabel)
      : '';
    const bonusChatKey = resolveBonusChatKey(context);
    // 自动同轮并出：严格优先遵循全局设置（bonusCfg.castMode / manualCastPick / 全局角色池），绝不受手动开盒设置影响。
    // - 手动勾选模式：按出镜方式逐张独立抽签精确必出（新聊天首楼尚未建档时自动将 {{char}} 与 {{user}} 均列入主角默认池）；
    // - AI 智能选人模式：若用户在设置页过滤/取消过不想出镜的角色（fromMemory=true），则严格限定在勾选范围内由 AI 自由挑选；未动过名单时放行全库 AI 自由选人。
    const sameRoundLibraryCast = sameRoundBonus ? extractBonusCastFromEntries(entriesBefore) : [];
    const sameRoundGlobalResolved = sameRoundBonus
      ? resolveEffectiveBonusCast({
          chatKey: bonusChatKey,
          libraryCast: sameRoundLibraryCast,
          charName: context.name2,
          userName: context.name1,
          defaultSelectAll: bonusCfg.castMode === 'auto',
          includeUnarchivedLead: bonusCfg.castMode === 'manual',
        })
      : null;
    const sameRoundAiFilteredWhitelist = Boolean(
      sameRoundBonus && bonusCfg.castMode === 'auto' && sameRoundGlobalResolved?.fromMemory,
    );
    const sameRoundPerPresetCast: BonusCastMember[][] =
      sameRoundBonus && sameRoundGlobalResolved
        ? bonusCfg.castMode === 'manual'
          ? pickBonusCastPerPreset(
              sameRoundGlobalResolved.cast,
              rolledAutoBonus.length,
              bonusCfg.manualCastPick,
              { chatKey: bonusChatKey },
            )
          : sameRoundAiFilteredWhitelist
            ? rolledAutoBonus.map(() => [...sameRoundGlobalResolved.cast])
            : []
        : [];
    const sameRoundTaskNote = sameRoundBonus
      ? buildSameRoundBonusInstruction(rolledAutoBonus, {
          nlOn: profile.nl,
          naiCharPrompts: profile.naiCharPrompts,
          cfg: bonusCfg,
          perPresetCast: sameRoundPerPresetCast.length ? sameRoundPerPresetCast : undefined,
          aiPickFromWhitelist: sameRoundAiFilteredWhitelist,
          castMode: bonusCfg.castMode,
          comicDirectorActive: comicDirectorSnapshot,
        })
      : '';
    const combinedTaskNote = [baseTaskNote, sameRoundTaskNote].filter(Boolean).join('\n\n');

    const messages = await buildAutoTagMessages(
      context,
      floor,
      promptOptions,
      memory,
      preparedTarget,
      anchors.text,
      combinedTaskNote,
      profile,
      sameRoundProp ? floorPropTask : null,
    );
    const channel = getTagGenChannel();
    // 失败重试:请求异常与「返回无法解析/校验不通过」都视为可重试的异常(后者常见于模型没遵守协议);
    // 中止信号立即收手,不消耗重试。parseImagePlan 对坏输出抛错,「无画面」则是正常返回空数组。
    // 解析/校验放进 validate 回调:不过则请求历史如实记为失败(而非「HTTP 拿到文本」的绿色成功),
    // 错误原样抛回这里走重试——显示与行为同口径。
    const retries = Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0));
    let plan: ImagePlan | null = null;
    let sameRoundBonusCards: ParsedBonusCard[] = [];
    let sameRoundPropMedia: PropMediaItem[] = [];
    let sameRoundFallbackProp: FallbackPropCardItem | null = null;
    let lastError = '';
    for (let attempt = 0; attempt <= retries && !plan; attempt++) {
      if (controller.signal.aborted) {
        processed.delete(identity);
        return;
      }
      try {
        // parsed 用对象壳装着:validate 闭包写入,await 之后读取——请求成功 + 验收通过才非空。
        // (直接 let 会被 TS 收窄成 null:闭包内的赋值控制流分析看不见。)
        const parsed: {
          plan: ImagePlan | null;
          bonusCards: ParsedBonusCard[];
          propMedia: PropMediaItem[];
          fallbackProp: FallbackPropCardItem | null;
        } = { plan: null, bonusCards: [], propMedia: [], fallbackProp: null };
        const validate = (raw: string) => {
          // 漫画不受张数上下限约束(页数由 AI 按内容定),只要求至少一页
          const candidate = profile.comic
            ? parseComicPlan(raw, preparedTarget.segments)
            : parseImagePlan(
                raw,
                preparedTarget.segments,
                promptOptions.minImages,
                promptOptions.maxImages,
              );
          // 单槽重写忽略本次 changes,不校验建档 nl —— 校验它会为一份会被丢弃的
          // changes 白白消耗重试次数。NAI 关了自然语言时协议不要 nl,也就不验。
          if (
            !slot &&
            profile.naiCharPrompts &&
            profile.nl &&
            candidate.changes.some(change => change.field === 'new' && !change.nl?.trim())
          ) {
            throw new Error('NAI 4.5/V5 建档必须附带 nl 外貌描述');
          }
          parsed.plan = candidate;
          if (sameRoundBonus) {
            // 宽容解析同轮特典：即使副 API 偶发漏写 bonus，也绝不连累正文 images；
            // 若本轮正文处于漫画分镜导演模式，对非多格类盲盒自动洗掉副 API 惯性带入的漫画分格词（绝不触碰正文 images）。
            parsed.bonusCards = parseBonusCards(raw, rolledAutoBonus, {
              strict: false,
              lockedSize: profile.lockedSize,
              nlOn: profile.nl,
              perPresetCastNames:
                sameRoundPerPresetCast.length && !sameRoundAiFilteredWhitelist
                  ? sameRoundPerPresetCast.map(list => list.map(c => c.name))
                  : undefined,
              cfg: bonusCfg,
              stripLeakedComicTags: comicDirectorSnapshot,
            });
          }
          if (sameRoundProp && floorPropTask) {
            if (floorPropTask.kind === 'pair_placeholders') {
              parsed.propMedia = parsePropMediaFromRaw(raw, floorPropTask.placeholders.length, {
                strict: false,
                lockedSize: profile.lockedSize,
                nlOn: profile.nl,
              });
            } else {
              parsed.fallbackProp = parseFallbackPropCardFromRaw(raw, preparedTarget.segments, {
                strict: false,
                lockedSize: profile.lockedSize,
                nlOn: profile.nl,
              });
            }
          }
        };
        // 有重试时给 source 带上第几次,历史里两条记录一眼看出是重试关系
        const source = slot
          ? `重写提示词(第 ${floor} 楼 · 第 ${slot.seq + 1} 张${retries > 0 ? ` · 第 ${attempt + 1} 次` : ''})`
          : retries > 0
            ? `自动 tag(第 ${floor} 楼 · 第 ${attempt + 1} 次)`
            : `自动 tag(第 ${floor} 楼)`;
        if (channel) {
          await requestCompletion(channel, messages, {
            signal: controller.signal,
            source,
            validate,
          });
        } else {
          await requestViaMainApi(messages, {
            signal: controller.signal,
            source,
            validate,
          });
        }
        if (controller.signal.aborted) {
          processed.delete(identity);
          return;
        }
        plan = parsed.plan;
        sameRoundBonusCards = parsed.bonusCards;
        sameRoundPropMedia = parsed.propMedia;
        sameRoundFallbackProp = parsed.fallbackProp;
      } catch (error) {
        if (controller.signal.aborted) {
          processed.delete(identity);
          return;
        }
        lastError = error instanceof Error ? error.message : String(error);
        console.warn(`[柏宝绘] 第 ${floor} 楼第 ${attempt + 1}/${retries + 1} 次生成 tag 失败`, error);
      }
    }
    if (!plan) {
      // 重试耗尽:允许同一正文在后续重新渲染后再试
      processed.delete(identity);
      toastr.error(
        `${lastError}${retries > 0 ? `(已自动重试 ${retries} 次)` : ''}`,
        '柏宝绘自动 tag 失败',
      );
      return;
    }

    // 单槽重写不落 changes:首次全量分析已为整楼建过档,这里再应用一次只会产生
    // 重复的建档/变更记录;库文本已含本楼增量(见上面 entriesBefore),AI 照抄即可。
    const planOps = slot ? [] : planChangeOps(plan);
    // 锁定角色(全局库)不接受 AI changes:丢弃,不写入楼层、不参与 @替换。
    // 重放侧 applyCharTagOps 也会按锁定名再拦一次(旧消息里可能已存这类 ops)。
    const effectiveOps = lockedNames.size
      ? planOps.filter(item => !lockedNames.has(item.op.name))
      : planOps;
    const floorOps = effectiveOps.map(item => item.op);
    const previousDelta = readCharTagFloorDelta(message);

    // @占位符按正文位置替换：变化前图片用旧档，变化位置及之后用新档。
    const unknownNames = new Set<string>();
    for (const image of plan.images) {
      // 协议只要 tag 时,模型照写的 nl 一律丢掉(ComfyUI 关自然语言同一口径):
      // 留着它就会照常发送,开关等于没关。渠道锁了方向则统一改记锁定值——出图本就按锁走,
      // 这里只是让 tag 里记的方向与实际画幅一致。
      if (!profile.nl) {
        image.nl = '';
        for (const character of image.characters) character.nl = '';
      }
      if (profile.lockedSize) image.size = profile.lockedSize;
      if (image.layout) {
        bakeComicAppearance(
          image.layout,
          entriesAtPosition(anchors.entries, effectiveOps, image.sourceLine, lockedNames),
          unknownNames,
        );
        continue;
      }
      const tagRes = applyPositionedCharRefs(
        image.tag,
        anchors.entries,
        effectiveOps,
        image.sourceLine,
        'tag',
        lockedNames,
      );
      if (tagRes.text) image.tag = tagRes.text;
      // 仅当本次生成运行于 [漫画分镜] 模式且非实体媒介卡时，兜底确保 Base.tag 具备分格锚点（实体卡按自身提示词自由决定单幅或多格）
      if (comicDirectorSnapshot && !image.prop) {
        image.tag = ensureComicPanelPositiveAnchor(image.tag);
      }
      if (image.nl) {
        const nlRes = applyPositionedCharRefs(
          image.nl,
          anchors.entries,
          effectiveOps,
          image.sourceLine,
          'nl',
          lockedNames,
        );
        image.nl = nlRes.text;
        for (const n of nlRes.unknown) unknownNames.add(n);
      }
      for (const character of image.characters) {
        const charTag = applyPositionedCharRefs(
          character.tag,
          anchors.entries,
          effectiveOps,
          image.sourceLine,
          'tag',
          lockedNames,
        );
        character.tag = charTag.text;
        for (const n of charTag.unknown) unknownNames.add(n);
        if (character.nl) {
          const charNl = applyPositionedCharRefs(
            character.nl,
            anchors.entries,
            effectiveOps,
            image.sourceLine,
            'nl',
            lockedNames,
          );
          character.nl = charNl.text;
          for (const n of charNl.unknown) unknownNames.add(n);
        }
      }
      for (const n of tagRes.unknown) unknownNames.add(n);
    }

    // 处理同轮实体媒介卡（原地占位配图 或 顶层兜底补位），保留主 API 原样卡面且绝不混入漫画强制分格
    const sameRoundPropReplacements: Array<{ propIndex: number; serializedTag: string }> = [];
    if (sameRoundProp && floorPropTask?.kind === 'pair_placeholders' && sameRoundPropMedia.length) {
      const pairCount = Math.min(floorPropTask.placeholders.length, sameRoundPropMedia.length);
      for (let i = 0; i < pairCount; i++) {
        const targetPlaceholder = floorPropTask.placeholders[i];
        const content = finalizePropMediaContent(
          sameRoundPropMedia[i],
          targetPlaceholder.prop,
          anchors.entries,
          effectiveOps,
          preparedTarget.segments[preparedTarget.segments.length - 1]?.sourceLine ?? 0,
          profile,
          lockedNames,
          unknownNames,
        );
        sameRoundPropReplacements.push({
          propIndex: targetPlaceholder.index,
          serializedTag: serializeImageTag(content),
        });
      }
    }

    let sameRoundFallbackInsertion: ImageInsertion | null = null;
    if (sameRoundProp && floorPropTask?.kind === 'fallback_create' && sameRoundFallbackProp) {
      const content = finalizePropMediaContent(
        sameRoundFallbackProp,
        sameRoundFallbackProp.prop,
        anchors.entries,
        effectiveOps,
        sameRoundFallbackProp.sourceLine,
        profile,
        lockedNames,
        unknownNames,
      );
      sameRoundFallbackInsertion = {
        position: sameRoundFallbackProp.position,
        sourceLine: sameRoundFallbackProp.sourceLine,
        tag: content.tag,
        nl: content.nl,
        negative: content.negative,
        characters: content.characters,
        size: content.size,
        prop: content.prop,
      };
    }

    if (unknownNames.size) {
      // 模型认为这是角色、却没给它建档 —— 该角色在图里将完全没有外貌。
      // 这是漏建档唯一的确定性信号,藏进控制台等于没有,必须让用户看见。
      const names = [...unknownNames].join('、');
      console.warn('[柏宝绘] AI 引用了库里没有的角色占位符,已剥除:', names);
      toastr.warning(`角色「${names}」没有建档，本次画面中缺少其外貌`, '柏宝绘');
    }

    // 单槽重写没给出新提示词:保留原提示词与原图,不替换(空 images 不是错误)。
    if (slot && !plan.images.length) {
      toastr.info('模型没有给出新的提示词，本张保持原样', '柏宝绘');
      return;
    }
    const sameRoundPropCount =
      sameRoundPropReplacements.length + (sameRoundFallbackInsertion ? 1 : 0);
    // 没有图片、没有实体卡、没有特典、没有角色变化、也没有旧楼层变化要清理时,保持原来的无写入早退。
    const totalNewCards = plan.images.length + sameRoundPropCount + sameRoundBonusCards.length;
    if (!totalNewCards && !floorOps.length && !previousDelta) {
      if (opts.manual) toastr.info('模型认为本楼没有值得插图的画面', '柏宝绘');
      else console.debug(`[柏宝绘] 第 ${floor} 楼无需插图`);
      if (separateRoundProp) {
        void requestFloorPropMedia(floor, { fallbackCreate: needsFallbackProp, auto: !opts.manual });
      }
      if (separateRoundBonus) {
        void requestFloorBonus(floor, { presets: rolledAutoBonus, auto: true });
      }
      return;
    }

    const bonusDropMode = bonusCfg.displayMode === 'drop';
    const floorBonusCardsToWrite = bonusDropMode ? [] : sameRoundBonusCards;

    // 悬浮掉落模式下若本楼仅产出同轮盲盒且无正文/角色变更，无需空改正文，直接后台无头出图落袋
    if (
      !slot &&
      bonusDropMode &&
      sameRoundBonusCards.length > 0 &&
      plan.images.length === 0 &&
      sameRoundPropCount === 0 &&
      !floorOps.length &&
      !previousDelta
    ) {
      toastr.success(`已在第 ${floor} 楼生成 ${sameRoundBonusCards.length} 张画集特典`, '柏宝绘');
      if (separateRoundProp) {
        void requestFloorPropMedia(floor, { fallbackCreate: needsFallbackProp, auto: !opts.manual });
      }
      void enqueueBonusDropGenerations({
        chatId,
        floor,
        swipeId: markSwipeId,
        cards: sameRoundBonusCards,
        auto: true,
        deferAfterFloorAutoGen: separateRoundProp,
      });
      return;
    }

    // 触发 MESSAGE_EDITED / MESSAGE_UPDATED,卡片水合挂载时消费标记并自动开始生成
    // (见 floor/autoGenerate.ts);写回失败则撤销标记。
    // 单槽重写是用户在卡片上的显式意图(同提示词编辑弹窗的「应用并重新生成」),
    // 不受 autoTag.autoGenerate 开关约束,一律 force 出图。
    const floorNewCardCount = plan.images.length + sameRoundPropCount + floorBonusCardsToWrite.length;
    const marked = floorNewCardCount > 0 && (settings.autoTag.autoGenerate || !!slot);
    const markedSeqs: number[] = [];
    const applyAutoMarkSeqs = (storyAndPropCount: number, preservedBonusCount: number) => {
      if (!marked) return;
      for (const prev of markedSeqs) {
        clearAutoGenerateSlot(chatId, floor, markSwipeId, prev);
      }
      markedSeqs.length = 0;
      if (slot) {
        markForAutoGenerate(
          chatId,
          floor,
          markSwipeId,
          slot.seq,
          'force',
          slotDirectorModeId ? { directorModeId: slotDirectorModeId } : undefined,
        );
        markedSeqs.push(slot.seq);
        return;
      }
      // 新正文图 + 原地合体的实体媒介卡排在 0..storyAndPropCount-1，保留的旧盲盒排在中间不打标，
      // 本轮同轮新出的楼底特典排在最后（悬浮掉落模式下不写入正文，走后台无头出图落袋）
      for (let seq = 0; seq < storyAndPropCount; seq++) {
        markForAutoGenerate(chatId, floor, markSwipeId, seq);
        markedSeqs.push(seq);
      }
      const newBonusStart = storyAndPropCount + preservedBonusCount;
      for (let i = 0; i < floorBonusCardsToWrite.length; i++) {
        const seq = newBonusStart + i;
        markForAutoGenerate(chatId, floor, markSwipeId, seq);
        markedSeqs.push(seq);
      }
    };
    const initialStoryAndPropCount = plan.images.length + sameRoundPropCount;
    const initialPreservedCount = slot ? 0 : extractBonusImageTags(message.mes ?? '').length;
    applyAutoMarkSeqs(initialStoryAndPropCount, initialPreservedCount);

    // 正文在 buildNext 里基于「落盘那一刻的真实正文」现算:分析期间别的插件对正文的修改
    // (翻译/润色/追加状态栏/改写句子)与用户已开启的画集特典盲盒全部保留,
    // 正文 tag 按叙事行重新定位后照常注入,原地实体媒介占位就地合体,原有盲盒稳稳拼回楼底并同步顺移其图片 slotSeq。
    let rebaseNote = '';
    let preservedBonusTagsSnapshot: string[] = [];
    let finalStoryAndPropCount = initialStoryAndPropCount;
    const result = await applyMessageText(
      floor,
      currentText => {
        // 单槽重写:只替换第 seq 条 tag,正文与其它 tag 一字不动,也不需要位置重定位。
        // 模型返回的 position 在这里刻意不参与——画面钉死在原位,它只负责重写内容。
        // 开跑时快照的原文对不上 = 期间被用户/别的流程改过,放弃覆盖(同提示词编辑弹窗)。
        if (slot) {
          if (parseImageTags(currentText)[slot.seq] !== slotRawTag) return null;
          return replaceImageTagAt(currentText, slot.seq, serializeImageTag(plan.images[0]));
        }
        // 请求期间用户/别的插件已经贴过正文 tag:再注入就是重复,交回 build-failed 走放弃分支
        // （仅检测正文 tag，楼底已有的画集特典盲盒不拦截正文生成）
        if (!opts.replace && hasStoryImageTagTrace(currentText)) return null;

        // 完整捞出本楼所有已有的画集特典盲盒，确保无论是先开盒再生正文还是重生成正文，绝不误删盲盒
        const preservedBonusTags = extractBonusImageTags(currentText);
        preservedBonusTagsSnapshot = preservedBonusTags;

        const base = stripImageTags(currentText);
        let nextText = base;
        const storyImagesToInject = sameRoundFallbackInsertion
          ? [...plan.images, sameRoundFallbackInsertion]
          : plan.images;
        if (storyImagesToInject.length) {
          const rebased = rebaseImagePositions(
            base,
            preparedTarget.segments,
            storyImagesToInject,
            settings.excludes.customStripTags,
          );
          if (!rebased) return null;
          rebaseNote = describeRebase(rebased.report);
          nextText = injectImageTags(base, rebased.images);
        }
        if (sameRoundPropReplacements.length) {
          const merged = replacePropPlaceholdersPreservingOrder(nextText, sameRoundPropReplacements);
          if (merged) nextText = merged.nextText;
        }
        finalStoryAndPropCount = parseImageTags(nextText).length;
        if (
          finalStoryAndPropCount !== initialStoryAndPropCount ||
          preservedBonusTags.length !== initialPreservedCount
        ) {
          applyAutoMarkSeqs(finalStoryAndPropCount, preservedBonusTags.length);
        }

        const allBonusTags = [
          ...preservedBonusTags,
          ...floorBonusCardsToWrite.map(card => serializeImageTag(card)),
        ];
        if (allBonusTags.length) {
          nextText = `${nextText.trimEnd()}\n\n${allBonusTags.join('\n')}`;
        }
        return nextText;
      },
      chatId,
      swipeId,
      message,
      // 单槽不写 extra；全量路径原子写回角色增量 + 原有盲盒顺移后的图片 slotSeq
      slot
        ? undefined
        : currentMsg => {
            const updates: Array<{ key: string; value: unknown }> = [
              {
                key: BBI_CHAR_EXTRA_KEY,
                value: makeCharTagFloorDelta(floorOps, swipeId ?? 0),
              },
            ];
            if (preservedBonusTagsSnapshot.length > 0) {
              const curStore = (currentMsg.extra?.[BBI_IMAGE_EXTRA_KEY] ?? null) as BbiImageStore | null;
              const remapped = remapBonusEntriesSlotSeqs(
                curStore,
                markSwipeId,
                preservedBonusTagsSnapshot,
                finalStoryAndPropCount,
              );
              if (remapped && remapped !== curStore) {
                updates.push({ key: BBI_IMAGE_EXTRA_KEY, value: remapped });
              }
            }
            return updates;
          },
    );
    if (result === 'saved') {
      if (slot) {
        toastr.success(`已重写第 ${slot.seq + 1} 张的提示词，正在按新提示词出图`, '柏宝绘');
        return;
      }
      recomputeCharTags();
      if (rebaseNote) console.info(`[柏宝绘] 第 ${floor} 楼 tag 位置重定位:${rebaseNote}`);
      if (plan.images.length || sameRoundPropCount || sameRoundBonusCards.length) {
        const propSuffix = sameRoundPropCount ? ` + ${sameRoundPropCount} 张剧情道具卡` : '';
        const bonusSuffix = sameRoundBonusCards.length ? ` + ${sameRoundBonusCards.length} 张画集特典` : '';
        const summary = profile.comic
          ? `已在第 ${floor} 楼插入 ${plan.images.length} 页漫画分镜${bonusSuffix}`
          : plan.images.length > 0
            ? `已在第 ${floor} 楼插入 ${plan.images.length} 个生图 tag${propSuffix}${bonusSuffix}`
            : sameRoundPropCount > 0
              ? `已在第 ${floor} 楼完成 ${sameRoundPropCount} 张剧情道具卡配图${bonusSuffix}`
              : `已在第 ${floor} 楼插入 ${sameRoundBonusCards.length} 张画集特典`;
        toastr.success(summary, '柏宝绘');
      } else if (opts.manual) {
        toastr.info('模型认为本楼没有值得插图的画面', '柏宝绘');
      } else {
        console.debug(`[柏宝绘] 第 ${floor} 楼无需插图`);
      }
      // 若本楼有独立轮次道具卡，先启动它的 propPlan 占标，让掉落盲盒礼让正文图与道具卡排在后面压轴出图
      if (separateRoundProp) {
        void requestFloorPropMedia(floor, { fallbackCreate: needsFallbackProp, auto: !opts.manual });
      }
      if (bonusDropMode && sameRoundBonusCards.length > 0) {
        void enqueueBonusDropGenerations({
          chatId,
          floor,
          swipeId: markSwipeId,
          cards: sameRoundBonusCards,
          auto: true,
          deferAfterFloorAutoGen: marked || separateRoundProp,
        });
      }
      if (separateRoundBonus) {
        void requestFloorBonus(floor, { presets: rolledAutoBonus, auto: true });
      }
      return;
    }
    // 精确只撤销本次挂上的标记，不连累同楼已存在的盲盒待消费标记
    if (marked) {
      for (const seq of markedSeqs) {
        clearAutoGenerateSlot(chatId, floor, markSwipeId, seq);
      }
      markedSeqs.length = 0;
    }
    console.info(`[柏宝绘] 第 ${floor} 楼放弃写入生图 tag：${result}`);
    // 单槽重写的放弃原因与全量不同:正文其它部分改没改不重要,关键是这一条 tag 被改过
    if (slot && result === 'build-failed') {
      toastr.warning('这张图的提示词在生成期间已被改动，本次没有覆盖它', '柏宝绘');
    } else {
      toastr.warning(ABANDON_REASON[result] ?? '本次没有写入生图 tag', '柏宝绘');
    }
  } catch (error) {
    // 请求失败或被切换聊天取消时允许同一正文在后续重新渲染后重试。
    processed.delete(identity);
    // 异常发生在挂标记之后时(如保存失败回滚),撤销本楼标记,不留残留。
    // 单槽只撤自己那一枚:clearAutoGenerateForFloor 会连累同楼其它槽位的待消费标记。
    if (slot) clearAutoGenerateSlot(chatId, floor, swipeId ?? 0, slot.seq);
    else clearAutoGenerateForFloor(chatId, floor);
    if (controller.signal.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[柏宝绘] 第 ${floor} 楼自动生成 tag 失败`, error);
    toastr.error(message, '柏宝绘自动 tag 失败');
  } finally {
    if (startedPropPlan) {
      endPropPlan(chatId, floor, markSwipeId);
    }
    if (running.get(runKey) === controller) {
      running.delete(runKey);
      activeTasks.delete(runKey);
    }
  }
}

function cancelAll(): void {
  diagnostic('cancelAll', { scheduled: scheduled.size, running: running.size });
  clearGeneration();
  clearAllPropPlans();
  for (const timer of scheduled) clearTimeout(timer);
  scheduled.clear();
  for (const controller of running.values()) controller.abort();
  running.clear();
  for (const [k, task] of [...activeTasks.entries()]) {
    if (task.kind === 'tag') activeTasks.delete(k);
  }
}

function scheduleForGeneratedFloor(floor: number, chatId: string): void {
  diagnostic('schedule', { floor, chatId });
  const timer = setTimeout(() => {
    scheduled.delete(timer);
    const currentChatId = getContext()?.getCurrentChatId?.() ?? '';
    diagnostic('schedule:fire', { floor, chatId, currentChatId, sameChat: currentChatId === chatId });
    if (currentChatId !== chatId) return;
    void runForFloor(floor);
  }, 0);
  scheduled.add(timer);
}

/**
 * 楼层按钮的手动入口。replace=true 用于「已有 tag 重新生成」:
 * 剔除旧 tag → 分析 → 写回新 tag(旧 tag 随写回消失,旧图留在卡片历史)。
 */
export async function requestFloorTags(floor: number, opts: { replace?: boolean } = {}): Promise<void> {
  await runForFloor(floor, { manual: true, replace: opts.replace });
}

/**
 * 「AI 重写提示词」的手动入口:只重写并替换第 seq 条 tag(0-based)。
 *
 * 入口在提示词编辑弹窗里(floor/promptEditor.ts)——手改与 AI 改是同一件事的两种手段。
 * 调用方把本函数交给 floor/tagPlanState.ts 的 runTagPlan 托管:请求的生命周期归那个
 * store,**关掉弹窗不中断重写**。
 *
 * 画的仍是原来那个瞬间:写回按 seq 原位替换,模型返回的 position 不参与,措辞口径见
 * slotPlan.buildSlotTaskNote(把该槽位当前提示词喂回去当锚点)。
 * 分析基底剔除全部旧 tag(AI 不该把 tag 当正文),强制输出 1 张;本楼其它 tag 与图片
 * 一字不动,旧图留在该槽位历史里。本次 AI 输出的 changes 一律忽略(首次全量分析时已建档)。
 */
export async function requestSlotTag(
  floor: number,
  seq: number,
  instruction = '',
  directorModeId = '',
): Promise<void> {
  await runForFloor(floor, {
    manual: true,
    slot: { seq, instruction, ...(directorModeId ? { directorModeId } : {}) },
  });
}

/**
 * 提示词编辑弹窗专用的单槽「AI 重写草稿」（0 写正文、0 生图额度消耗）：
 * 仅向副 API / 主 API 请求生成该槽位的新提示词草稿并完成角色外貌锚定，
 * 不直接改写正文、不自动出图 —— 返回草稿填回弹窗供用户审阅修改，点「应用 / 应用并重新生成」才真正落盘出图。
 */
export async function rewriteSlotTagDraft(
  floor: number,
  seq: number,
  instruction = '',
  directorModeId = '',
  signal?: AbortSignal,
  currentDraft?: ImageTagContent,
): Promise<ImageTagContent> {
  const context = getContext();
  if (!context) throw new Error('SillyTavern 还没就绪，请稍后重试');
  if (!settings.enabled) throw new Error('柏宝绘已停用，请先在插件设置里开启');

  const message = context.chat?.[floor];
  if (!isAiStoryMessage(message)) {
    throw new Error('这一楼不是可插图的剧情楼层');
  }
  const rawSource = message.mes ?? '';
  const tags = parseImageTags(rawSource);
  const slotRawTag = tags[seq];
  if (slotRawTag === undefined) {
    throw new Error('正文里的这条生图 tag 已不存在');
  }
  const origParsed = parseImageTagContent(slotRawTag);

  const cleanBase = stripImageTags(rawSource);
  if (!cleanBase.trim()) throw new Error('本楼正文为空，没有可分析的内容');
  const preparedTarget = prepareTargetText(cleanBase, settings.excludes.customStripTags);
  if (!preparedTarget.segments.length) throw new Error('本楼正文清洗后没有可分析的叙事段落');

  const memory = readBookMemory(floor, rawSource, context.name1);
  const entriesBefore = charTagsBeforeFloor(floor + 1);
  const lockedNames = lockedCharTagNames();
  const anchors = resolveCharAnchors(entriesBefore, lockedNames);

  const isBonusSlot = Boolean(origParsed.bonus);
  const isPropSlot = Boolean(origParsed.prop);
  const lockDirectorMode = isBonusSlot || isPropSlot;

  const baseDirectorPresets = ensureDirectorPresets();
  const requestedModeId = lockDirectorMode ? '' : directorModeId.trim();
  const effectiveModeId =
    requestedModeId && isValidDirectorModeId(baseDirectorPresets, requestedModeId)
      ? requestedModeId
      : '';
  const switchedModeLabel = effectiveModeId
    ? (listDirectorModeOptions(baseDirectorPresets).find(opt => opt.id === effectiveModeId)?.label ?? effectiveModeId)
    : '';

  const bonusPresetPrompt =
    isBonusSlot && origParsed.bonus?.presetId
      ? (listAllBonusPresets(ensureBonusSettings()).find(p => p.id === origParsed.bonus!.presetId)?.prompt ?? '')
      : '';

  // 画集特典盲盒与剧情道具卡彻底禁用临时导演模式切换，且严格隔离全局「漫画分镜」模式，
  // 防止将特典或道具卡改写成普通正文插图或多格漫画。
  const isolatedDirectorModeId = lockDirectorMode
    ? baseDirectorPresets.activeModeId === 'comic'
      ? 'default'
      : ''
    : effectiveModeId;

  const promptOptions = {
    ...settings.autoTag,
    minImages: 1,
    maxImages: 1,
    ...(isolatedDirectorModeId
      ? { directorPresets: { ...baseDirectorPresets, activeModeId: isolatedDirectorModeId } }
      : {}),
  };
  const profile = autoTagProfile();
  const effectiveIsComicDirector = lockDirectorMode
    ? false
    : effectiveModeId
      ? profile.naiCharPrompts && effectiveModeId === 'comic'
      : isNaiComicDirectorActive();

  const taskNote = buildSlotTaskNote(
    rawSource,
    seq,
    undefined,
    instruction,
    switchedModeLabel,
    currentDraft,
    bonusPresetPrompt,
  );
  const messages = await buildAutoTagMessages(
    context,
    floor,
    promptOptions,
    memory,
    preparedTarget,
    anchors.text,
    taskNote,
    profile,
  );

  const channel = getTagGenChannel();
  const retries = Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0));
  let plan: ImagePlan | null = null;
  let lastError = '';

  for (let attempt = 0; attempt <= retries && !plan; attempt += 1) {
    if (signal?.aborted) throw new DOMException('已取消重写', 'AbortError');
    try {
      const parsed: { plan: ImagePlan | null } = { plan: null };
      const validate = (raw: string) => {
        parsed.plan = parseImagePlan(raw, preparedTarget.segments, 1, 1);
      };
      const source = `重写第 ${floor} 楼第 ${seq + 1} 张提示词草稿${retries > 0 ? ` · 第 ${attempt + 1} 次` : ''}`;
      if (channel) {
        await requestCompletion(channel, messages, { signal, source, validate });
      } else {
        await requestViaMainApi(messages, { signal, source, validate });
      }
      if (signal?.aborted) throw new DOMException('已取消重写', 'AbortError');
      plan = parsed.plan;
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        throw new DOMException('已取消重写', 'AbortError');
      }
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  if (!plan || !plan.images.length) {
    throw new Error(lastError || 'AI 未返回新的提示词，请重试');
  }

  const image = plan.images[0];
  if (!profile.nl) {
    image.nl = '';
    for (const ch of image.characters) ch.nl = '';
  }
  if (profile.lockedSize) image.size = profile.lockedSize;

  const tagRes = applyPositionedCharRefs(image.tag, anchors.entries, [], image.sourceLine, 'tag', lockedNames);
  const rawTagOut = tagRes.text || image.tag;
  const finalTag = effectiveIsComicDirector && !image.prop ? ensureComicPanelPositiveAnchor(rawTagOut) : rawTagOut;
  const finalNl = image.nl
    ? applyPositionedCharRefs(image.nl, anchors.entries, [], image.sourceLine, 'nl', lockedNames).text
    : '';
  const finalChars = image.characters.map(character => ({
    name: character.name,
    tag: applyPositionedCharRefs(character.tag, anchors.entries, [], image.sourceLine, 'tag', lockedNames).text,
    nl: character.nl
      ? applyPositionedCharRefs(character.nl, anchors.entries, [], image.sourceLine, 'nl', lockedNames).text
      : '',
  }));

  const resolvedProp = image.prop ?? origParsed.prop ?? null;
  return {
    tag: finalTag,
    nl: finalNl,
    negative: image.negative ?? '',
    characters: finalChars,
    size: image.size,
    ...(origParsed.bonus ? { bonus: origParsed.bonus } : {}),
    ...(resolvedProp ? { prop: resolvedProp } : {}),
  };
}

/**
 * 悬浮掉落模式专用：对脱离楼层正文的画集特典执行 AI 重写草稿。
 * - 读取来源楼层正文上下文、角色外貌锚点库与对应特典预设的原始风格指引；
 * - 严格隔离全局「漫画分镜」导演模式，不依赖楼层正文内的 <bonus> 槽位序号；
 * - 返回草稿供 PromptEditor 审阅与应用，不修改正文。
 */
export async function rewriteBonusDropTagDraft(params: {
  floor: number;
  origTag: string;
  instruction?: string;
  signal?: AbortSignal;
  currentDraft?: ImageTagContent;
}): Promise<ImageTagContent> {
  const context = getContext();
  if (!context) throw new Error('SillyTavern 还没就绪，请稍后重试');
  if (!settings.enabled) throw new Error('柏宝绘已停用，请先在插件设置里开启');

  const origParsed = parseImageTagContent(params.origTag);
  if (!origParsed.bonus) {
    throw new Error('该条目不是有效的画集特典记录');
  }

  const chat = context.chat ?? [];
  let refFloor = Number.isInteger(params.floor) && params.floor >= 0 && params.floor < chat.length
    ? params.floor
    : -1;
  if (refFloor < 0 || !isAiStoryMessage(chat[refFloor])) {
    for (let i = chat.length - 1; i >= 0; i -= 1) {
      if (isAiStoryMessage(chat[i])) {
        refFloor = i;
        break;
      }
    }
  }

  const rawSource = refFloor >= 0 ? (chat[refFloor]?.mes ?? '') : '';
  const cleanBase = stripImageTags(rawSource).trim();
  const basePrepared = prepareTargetText(
    cleanBase || origParsed.bonus.title,
    settings.excludes.customStripTags,
  );
  const safeTarget = basePrepared.segments.length
    ? basePrepared
    : prepareTargetText(origParsed.bonus.title, []);

  const memory = refFloor >= 0 ? readBookMemory(refFloor, rawSource, context.name1) : null;
  const entriesBefore = charTagsBeforeFloor(refFloor >= 0 ? refFloor + 1 : chat.length);
  const lockedNames = lockedCharTagNames();
  const anchors = resolveCharAnchors(entriesBefore, lockedNames);

  const baseDirectorPresets = ensureDirectorPresets();
  const bonusPresetPrompt = origParsed.bonus.presetId
    ? (listAllBonusPresets(ensureBonusSettings()).find(p => p.id === origParsed.bonus!.presetId)?.prompt ?? '')
    : '';
  // 盲盒掉落重写严格隔离漫画分镜，绝不套用正文导演模式
  const isolatedDirectorModeId = baseDirectorPresets.activeModeId === 'comic' ? 'default' : '';

  const promptOptions = {
    ...settings.autoTag,
    minImages: 1,
    maxImages: 1,
    ...(isolatedDirectorModeId
      ? { directorPresets: { ...baseDirectorPresets, activeModeId: isolatedDirectorModeId } }
      : {}),
  };
  const profile = autoTagProfile(activeBonusNaiPlan());
  const taskNote = buildDetachedBonusRewriteNote({
    origTag: params.origTag,
    userInstruction: params.instruction,
    currentDraft: params.currentDraft,
    bonusThemePrompt: bonusPresetPrompt,
  });
  const messages = await buildAutoTagMessages(
    context,
    Math.max(0, refFloor),
    promptOptions,
    memory,
    safeTarget,
    anchors.text,
    taskNote,
    profile,
  );

  const channel = getBonusGenChannel() ?? getTagGenChannel();
  const retries = Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0));
  let plan: ImagePlan | null = null;
  let lastError = '';

  for (let attempt = 0; attempt <= retries && !plan; attempt += 1) {
    if (params.signal?.aborted) throw new DOMException('已取消重写', 'AbortError');
    try {
      const parsed: { plan: ImagePlan | null } = { plan: null };
      const validate = (raw: string) => {
        parsed.plan = parseImagePlan(raw, safeTarget.segments, 1, 1);
      };
      const source = `重写画集特典「${origParsed.bonus.title}」提示词${retries > 0 ? ` · 第 ${attempt + 1} 次` : ''}`;
      if (channel) {
        await requestCompletion(channel, messages, { signal: params.signal, source, validate });
      } else {
        await requestViaMainApi(messages, { signal: params.signal, source, validate });
      }
      if (params.signal?.aborted) throw new DOMException('已取消重写', 'AbortError');
      plan = parsed.plan;
    } catch (error) {
      if (params.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        throw new DOMException('已取消重写', 'AbortError');
      }
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  if (!plan || !plan.images.length) {
    throw new Error(lastError || 'AI 未返回新的提示词，请重试');
  }

  const image = plan.images[0];
  if (!profile.nl) {
    image.nl = '';
    for (const ch of image.characters) ch.nl = '';
  }
  if (profile.lockedSize) image.size = profile.lockedSize;

  const tagRes = applyPositionedCharRefs(image.tag, anchors.entries, [], image.sourceLine, 'tag', lockedNames);
  const finalTag = tagRes.text || image.tag;
  const finalNl = image.nl
    ? applyPositionedCharRefs(image.nl, anchors.entries, [], image.sourceLine, 'nl', lockedNames).text
    : '';
  const finalChars = image.characters.map(character => ({
    name: character.name,
    tag: applyPositionedCharRefs(character.tag, anchors.entries, [], image.sourceLine, 'tag', lockedNames).text,
    nl: character.nl
      ? applyPositionedCharRefs(character.nl, anchors.entries, [], image.sourceLine, 'nl', lockedNames).text
      : '',
  }));

  return {
    tag: finalTag,
    nl: finalNl,
    negative: image.negative ?? '',
    characters: finalChars,
    size: image.size,
    bonus: origParsed.bonus,
  };
}

export interface SelectionPlanRequest {
  floor: number;
  selectedText: string;
  imageCount: number;
  instruction?: string;
  currentDrafts?: ImageTagContent[];
  signal?: AbortSignal;
}

/**
 * 划线生图的第一步（0 生图额度消耗）：
 * 仅向副 API / 主 API 请求针对划选片段的提示词草稿，并完成角色固定外貌锚定替换，
 * 不写回楼层正文、不触发图片后端生图。供弹窗预览与反复 AI 修改，也可供「立即生图」直连落盘。
 */
export async function generateSelectionTagDrafts(
  req: SelectionPlanRequest,
): Promise<ImageTagContent[]> {
  const context = getContext();
  if (!context) throw new Error('SillyTavern 还没就绪，请稍后重试');
  if (!settings.enabled) throw new Error('柏宝绘已停用，请先在插件设置里开启');
  if (isCurrentChatExcluded()) throw new Error('该角色已被排除，不生成生图 tag');

  const message = context.chat?.[req.floor];
  if (!isAiStoryMessage(message)) {
    throw new Error('这一楼不是可插图的剧情楼层（仅支持 AI 剧情楼划线生图）');
  }

  const profile = autoTagProfile();
  const comicDirectorSnapshot = isNaiComicDirectorActive();
  if (profile.comic) {
    throw new Error('当前 ComfyUI 整楼漫画方案不支持局部划线生图，请切换为插画方案或 NovelAI 后端');
  }

  const rawSource = message.mes ?? '';
  const cleanBase = stripImageTags(rawSource);
  if (!cleanBase.trim()) {
    throw new Error('本楼正文为空，没有可分析的内容');
  }

  const preparedTarget = prepareTargetText(cleanBase, settings.excludes.customStripTags);
  if (!preparedTarget.segments.length) {
    throw new Error('本楼正文清洗后没有可分析的叙事段落');
  }

  const located = locateSelectedSegment(preparedTarget.segments, req.selectedText);
  if (!located) {
    throw new Error('无法在正文中定位划选内容');
  }

  const count = Math.min(4, Math.max(1, Math.floor(Number(req.imageCount)) || 1));
  const sdConfig = ensureSelectDrawSettings();
  const scope = sdConfig.contextScope || 'follow_global';

  // 按用户在「划线生图与修改」中选择的上下文范围决定携带多少正文：
  // - follow_global: 携带全局设置的最近 AI 楼数 + 本楼完整正文（默认）
  // - current_floor: 不带前序楼层（contextMessages = 1），仅发本楼完整正文
  // - selection_only: 不带前序楼层，且目标正文仅保留用户划选的那段文字
  const effectiveTarget =
    scope === 'selection_only'
      ? {
          promptText: `${req.selectedText.trim()} ⟦P1⟧`,
          segments: [
            {
              id: 'P1',
              sourceLine: located.targetSegment.sourceLine,
              text: req.selectedText.trim(),
            },
          ],
        }
      : preparedTarget;
  const effectiveTargetPosition = scope === 'selection_only' ? 'P1' : located.targetSegment.id;
  const effectiveCoveredIds = scope === 'selection_only' ? ['P1'] : located.coveredIds;
  const effectiveContextMessages =
    scope === 'follow_global' ? settings.autoTag.contextMessages : 1;

  const memory = readBookMemory(
    req.floor,
    scope === 'selection_only' ? req.selectedText : rawSource,
    context.name1,
  );
  // 包含本楼已有建档（若有），避免把本楼已建档角色误判为未建档
  const entriesBefore = charTagsBeforeFloor(req.floor + 1);
  const lockedNames = lockedCharTagNames();
  const anchors = resolveCharAnchors(entriesBefore, lockedNames);

  const promptOptions = {
    ...settings.autoTag,
    contextMessages: effectiveContextMessages,
    minImages: count,
    maxImages: count,
  };
  const taskNote = buildSelectionTaskNote({
    selectedText: req.selectedText,
    targetPosition: effectiveTargetPosition,
    coveredIds: effectiveCoveredIds,
    imageCount: count,
    rawSource: scope === 'selection_only' ? '' : rawSource,
    userInstruction: req.instruction,
    currentDrafts: req.currentDrafts,
  });

  const messages = await buildAutoTagMessages(
    context,
    req.floor,
    promptOptions,
    memory,
    effectiveTarget,
    anchors.text,
    taskNote,
    profile,
  );

  const channel = getTagGenChannel();
  const retries = Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0));
  let plan: ImagePlan | null = null;
  let lastError = '';

  for (let attempt = 0; attempt <= retries && !plan; attempt += 1) {
    if (req.signal?.aborted) throw new DOMException('已取消生成', 'AbortError');
    try {
      const parsed: { plan: ImagePlan | null } = { plan: null };
      const validate = (raw: string) => {
        const candidate = parseImagePlan(raw, effectiveTarget.segments, count, count);
        parsed.plan = candidate;
      };
      const source = `划线生图 tag(第 ${req.floor} 楼 · ${count} 张${retries > 0 ? ` · 第 ${attempt + 1} 次` : ''})`;
      if (channel) {
        await requestCompletion(channel, messages, {
          signal: req.signal,
          source,
          validate,
        });
      } else {
        await requestViaMainApi(messages, {
          signal: req.signal,
          source,
          validate,
        });
      }
      if (req.signal?.aborted) throw new DOMException('已取消生成', 'AbortError');
      plan = parsed.plan;
    } catch (error) {
      if (req.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        throw new DOMException('已取消生成', 'AbortError');
      }
      lastError = error instanceof Error ? error.message : String(error);
      console.warn(`[柏宝绘] 第 ${req.floor} 楼划线生图第 ${attempt + 1}/${retries + 1} 次失败`, error);
    }
  }

  if (!plan || !plan.images.length) {
    throw new Error(lastError || 'AI 未返回有效的生图 tag');
  }

  const planOps = planChangeOps(plan);
  const effectiveOps = lockedNames.size
    ? planOps.filter(item => !lockedNames.has(item.op.name))
    : planOps;

  const out: ImageTagContent[] = [];
  for (const image of plan.images) {
    if (!profile.nl) {
      image.nl = '';
      for (const ch of image.characters) ch.nl = '';
    }
    if (profile.lockedSize) image.size = profile.lockedSize;

    const tagRes = applyPositionedCharRefs(
      image.tag,
      anchors.entries,
      effectiveOps,
      image.sourceLine,
      'tag',
      lockedNames,
    );
    const rawFinalTag = tagRes.text || image.tag;
    const finalTag =
      comicDirectorSnapshot && !image.prop
        ? ensureComicPanelPositiveAnchor(rawFinalTag)
        : rawFinalTag;
    const finalNl = image.nl
      ? applyPositionedCharRefs(
          image.nl,
          anchors.entries,
          effectiveOps,
          image.sourceLine,
          'nl',
          lockedNames,
        ).text
      : '';
    const finalChars = image.characters.map(character => ({
      name: character.name,
      tag: applyPositionedCharRefs(
        character.tag,
        anchors.entries,
        effectiveOps,
        image.sourceLine,
        'tag',
        lockedNames,
      ).text,
      nl: character.nl
        ? applyPositionedCharRefs(
            character.nl,
            anchors.entries,
            effectiveOps,
            image.sourceLine,
            'nl',
            lockedNames,
          ).text
        : '',
    }));

    out.push({
      tag: finalTag,
      nl: finalNl,
      negative: image.negative,
      characters: finalChars,
      size: image.size,
    });
  }

  return out;
}

export interface CommitSelectionOptions {
  chatId: string;
  floor: number;
  swipeId: number | null;
  expectedMessage?: STMessage;
  selectedText: string;
  contents: ImageTagContent[];
  /** true = 落盘后立即触发这些新卡片自动出图；false = 仅插入 tag 卡片（0 额度消耗，之后可在卡片手动点生成）。 */
  triggerGenerate: boolean;
}

/**
 * 划线生图的第二步：把确认好的 1～N 张 `<bbi_image>` 插入划选段落下方，
 * 完整保留本楼原有全部 `<bbi_image>` 并顺移后续卡片的 `slotSeq` 历史指针，使旧图零丢失。
 */
export async function commitSelectionTagsToFloor(opts: CommitSelectionOptions): Promise<boolean> {
  const context = getContext();
  if (!context) {
    toastr.error('SillyTavern 上下文不可用', '柏宝绘');
    return false;
  }
  const message = context.chat?.[opts.floor];
  if (!message) {
    toastr.warning('目标楼层已不存在，生图 tag 未写入', '柏宝绘');
    return false;
  }
  const validContents = opts.contents.filter(c => c.tag.trim().length > 0);
  if (!validContents.length) {
    toastr.warning('没有可写入的有效生图 tag', '柏宝绘');
    return false;
  }

  const markSwipeId = message.swipe_id ?? 0;
  const snapshotHolder: { value: ReturnType<typeof injectSelectionTagsPreservingExisting> } = {
    value: null,
  };

  // 先基于当前文本预演计算插入槽位，若需立即出图则在水合前挂好 force 标记
  const preview = injectSelectionTagsPreservingExisting(
    message.mes ?? '',
    opts.selectedText,
    validContents,
    settings.excludes.customStripTags,
  );
  if (!preview) {
    toastr.warning('无法定位划选段落在正文中的位置，未写入生图 tag', '柏宝绘');
    return false;
  }

  if (opts.triggerGenerate) {
    for (const seq of preview.insertedSeqs) {
      markForAutoGenerate(opts.chatId, opts.floor, markSwipeId, seq, 'force');
    }
  }

  const currentStore = (message.extra?.[BBI_IMAGE_EXTRA_KEY] ?? null) as BbiImageStore | null;
  const shiftedStore = shiftImageStoreSlotsForInsertion(
    currentStore,
    markSwipeId,
    preview.insertSeqStart,
    validContents.length,
  );

  let result: ApplyMessageResult;
  try {
    result = await applyMessageText(
      opts.floor,
      currentText => {
        snapshotHolder.value = injectSelectionTagsPreservingExisting(
          currentText,
          opts.selectedText,
          validContents,
          settings.excludes.customStripTags,
        );
        return snapshotHolder.value ? snapshotHolder.value.nextText : null;
      },
      opts.chatId,
      opts.swipeId,
      opts.expectedMessage ?? message,
      shiftedStore !== undefined && shiftedStore !== currentStore
        ? { key: BBI_IMAGE_EXTRA_KEY, value: shiftedStore }
        : undefined,
    );
  } catch (error) {
    if (opts.triggerGenerate) {
      for (const seq of preview.insertedSeqs) {
        consumeAutoGenerate(opts.chatId, opts.floor, markSwipeId, seq);
      }
    }
    toastr.error(error instanceof Error ? error.message : String(error), '柏宝绘');
    return false;
  }

  if (result !== 'saved') {
    if (opts.triggerGenerate) {
      for (const seq of preview.insertedSeqs) {
        consumeAutoGenerate(opts.chatId, opts.floor, markSwipeId, seq);
      }
    }
    toastr.warning(ABANDON_REASON[result] ?? '本次没有写入生图 tag', '柏宝绘');
    return false;
  }

  // 若 CAS 落盘瞬间的插入点相比预演发生了偏移，补齐实际 seq 的自动出图标记
  if (opts.triggerGenerate && snapshotHolder.value) {
    const actualSeqs = new Set<number>(snapshotHolder.value.insertedSeqs);
    for (const preSeq of preview.insertedSeqs) {
      if (!actualSeqs.has(preSeq)) {
        consumeAutoGenerate(opts.chatId, opts.floor, markSwipeId, preSeq);
      }
    }
    for (const actSeq of actualSeqs) {
      markForAutoGenerate(opts.chatId, opts.floor, markSwipeId, actSeq, 'force');
    }
  }

  hydrateMessage(opts.floor, context);
  setTimeout(() => {
    const later = getContext();
    if (!later || later.getCurrentChatId?.() !== opts.chatId) return;
    hydrateMessage(opts.floor, later);
  }, 100);

  toastr.success(
    opts.triggerGenerate
      ? `已在划选段落插入 ${validContents.length} 张生图卡片并开始生图`
      : `已在划选段落插入 ${validContents.length} 个生图 tag（可在卡片上随时点生成）`,
    '柏宝绘 · 划线生图',
  );
  return true;
}

/** 中止某楼在途的 tag 请求(全量分析与单槽重写共用同一把「每楼一把」的锁)。 */
export function cancelFloorTags(floor: number): void {
  const chatId = getContext()?.getCurrentChatId?.() ?? '';
  running.get(`${chatId}\u0000${floor}`)?.abort();
}

export interface BonusRequestOptions {
  /** 指定要生成的特典样式列表；未传时按 count + category 前端真随机抽签。 */
  presets?: BonusPreset[];
  count?: number;
  category?: BonusCategory | 'all';
  /** 手动开盒弹窗勾选/增删后的人物阵容；未传时表示自动触发，严格按全局设置选人。 */
  castMembers?: BonusCastMember[];
  /** 手动开盒弹窗选择的出镜方式（全部 / 所选随机出镜 ai_pick / 随机 1～2 / 1 / 2 人）；仅手动开盒生效，绝不影响全局设置。 */
  castPickMode?: BonusManualDrawPick;
  /** 是否携带本楼精简剧情氛围（默认 true）。 */
  useStoryMood?: boolean;
  /** 可选覆盖渠道 ID；未传则走设置的特典专用渠道（空则回落生图副 API / 主 API）。 */
  channelId?: string;
  /** true = 自动单独轮触发（保持安静提示）；false/缺省 = 手动开盒（立即强制出图并清晰反馈）。 */
  auto?: boolean;
}

/**
 * 独立生成「画集特典盲盒」并追加到指定楼层末尾。
 * 供两处复用：① 单独一轮自动特典（分两批，不给笨副 API 加压）；② 楼层手动开盒弹窗。
 */
export async function requestFloorBonus(
  floor: number,
  opts: BonusRequestOptions = {},
): Promise<boolean> {
  const context = getContext();
  const message = context?.chat?.[floor];
  const chatId = context?.getCurrentChatId?.() ?? '';
  if (!context || !message || !chatId) {
    if (!opts.auto) toastr.warning('找不到当前楼层，无法生成画集特典', '画集特典');
    return false;
  }
  const bonusCfg = ensureBonusSettings();
  const floorExistingBonusIds = new Set<string>();
  for (const t of parseImageTags(message.mes ?? '')) {
    const bid = parseImageTagContent(t).bonus?.presetId;
    if (bid) floorExistingBonusIds.add(bid);
  }
  const activeBonusChar = context.name2;
  const presets = opts.presets?.length
    ? opts.presets
    : rollBonusPresets(bonusCfg, opts.count ?? bonusCfg.countPerFloor, {
        category: opts.category ?? 'all',
        excludeIds: floorExistingBonusIds,
        characterName: activeBonusChar,
      });
  if (!presets.length) {
    if (!opts.auto) toastr.warning('当前盲盒词库为空，请先在设置中启用至少一套特典样式', '画集特典');
    return false;
  }
  // 手动指定样式开盒同样统一录入全局与当前角色已抽记录（随机抽签分支已在 rollBonusPresets 内录入）
  if (opts.presets?.length) {
    recordBonusDrawnIds(
      bonusCfg,
      presets.map(p => p.id),
      activeBonusChar,
    );
  }

  const swipeId = activeSwipeId(message);
  const rawMes = message.mes ?? '';
  const cleanedStory = stripImageTags(rawMes).trim();
  const entries = charTagsBeforeFloor(floor + 1);
  const libraryCast = extractBonusCastFromEntries(entries);
  const bonusChatKey = resolveBonusChatKey(context);
  // 自动触发（opts.auto === true 或未传 castMembers）严格只读全局设置；
  // 手动开盒（opts.castMembers !== undefined 且非 auto）严格按手动弹窗选定的名单与出镜方式执行，绝不读/写全局设置。
  const hasExplicitManualCast = !opts.auto && opts.castMembers !== undefined;
  const globalResolved = hasExplicitManualCast
    ? null
    : resolveEffectiveBonusCast({
        chatKey: bonusChatKey,
        libraryCast,
        charName: context.name2,
        userName: context.name1,
        defaultSelectAll: bonusCfg.castMode === 'auto',
      });
  const globalAutoFiltered = Boolean(
    !hasExplicitManualCast && bonusCfg.castMode === 'auto' && globalResolved?.fromMemory,
  );
  const effectivePickMode: BonusManualDrawPick = hasExplicitManualCast
    ? (opts.castPickMode ?? 'all')
    : bonusCfg.castMode === 'manual'
      ? bonusCfg.manualCastPick
      : 'ai_pick';
  const strictCastWhitelist =
    hasExplicitManualCast || bonusCfg.castMode === 'manual' || globalAutoFiltered;
  const aiPickFromWhitelist = strictCastWhitelist && effectivePickMode === 'ai_pick';
  const basePool: BonusCastMember[] = hasExplicitManualCast
    ? ensureBonusCastOrUserFallback(opts.castMembers!, libraryCast, context.name1).cast
    : bonusCfg.castMode === 'manual' || globalAutoFiltered
      ? globalResolved!.cast
      : libraryCast;
  const perPresetCast: BonusCastMember[][] | undefined = strictCastWhitelist
    ? effectivePickMode === 'ai_pick'
      ? presets.map(() => [...basePool])
      : pickBonusCastPerPreset(basePool, presets.length, effectivePickMode, { chatKey: bonusChatKey })
    : undefined;
  const cast: BonusCastMember[] = perPresetCast
    ? Array.from(
        new Map(perPresetCast.flat().map(member => [member.name, member])).values(),
      )
    : basePool;

  // 协议形态对齐「画集特典盲盒专用方案」（启用时按盲盒方案的模型与画幅锁写词，未启用则自动回落主出图方案）
  const profile = autoTagProfile(activeBonusNaiPlan());
  const jailbreak = (settings.autoTag.prompts?.jailbreak ?? '').trim() || DEFAULT_JAILBREAK_PROMPT;
  const messages = buildSeparateBonusMessages({
    presets,
    cast,
    perPresetCast,
    storyExcerpt: cleanedStory,
    useStoryMood: opts.useStoryMood ?? true,
    strictCastWhitelist,
    aiPickFromWhitelist,
    nlOn: profile.nl,
    naiCharPrompts: profile.naiCharPrompts,
    lockedSize: profile.lockedSize,
    jailbreak,
    cfg: bonusCfg,
  });

  const channel = opts.channelId
    ? (settings.channels.find(c => c.id === opts.channelId) ?? getBonusGenChannel())
    : getBonusGenChannel();

  const retries = Math.min(2, Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0)));
  let cards: ParsedBonusCard[] | null = null;
  let lastErr = '';
  const bonusTaskId = `bonus:${chatId}:${floor}:${++bonusTaskSeq}`;
  activeTasks.set(bonusTaskId, { id: bonusTaskId, floor, kind: 'bonus' });
  try {
    for (let attempt = 0; attempt <= retries && !cards; attempt++) {
      try {
        const box: { cards: ParsedBonusCard[] | null } = { cards: null };
        const validate = (raw: string) => {
          box.cards = parseBonusCards(raw, presets, {
            strict: true,
            lockedSize: profile.lockedSize,
            nlOn: profile.nl,
            perPresetCastNames:
              perPresetCast && !aiPickFromWhitelist
                ? perPresetCast.map(list => list.map(c => c.name))
                : undefined,
            castNames: strictCastWhitelist && !aiPickFromWhitelist ? cast.map(c => c.name) : undefined,
            enforceMinCharacters: Boolean(
              strictCastWhitelist && !aiPickFromWhitelist && profile.naiCharPrompts && attempt < retries,
            ),
            cfg: bonusCfg,
          });
        };
        const source = `画集特典(第 ${floor} 楼 · ${presets.map(p => p.name).join('/')}${attempt > 0 ? ` · 重试 ${attempt}` : ''})`;
        if (channel) {
          await requestCompletion(channel, messages, { source, validate });
        } else {
          await requestViaMainApi(messages, { source, validate });
        }
        cards = box.cards;
      } catch (error) {
        lastErr = error instanceof Error ? error.message : String(error);
        console.warn(`[柏宝绘] 第 ${floor} 楼画集特典生成失败 (attempt ${attempt + 1})`, error);
      }
    }
  } finally {
    activeTasks.delete(bonusTaskId);
  }

  if (!cards?.length) {
    if (!opts.auto) toastr.error(lastErr || '画集特典生成失败', '画集特典');
    return false;
  }

  const markSwipeId = message.swipe_id ?? 0;
  // 悬浮挂件掉落模式：不向正文插入 <bonus> 标签，保留原本提示并走后台无头出图直接入袋
  if (bonusCfg.displayMode === 'drop') {
    const names = cards.map(c => `「${c.bonus.title}」`).join('、');
    toastr.success(`已为第 ${floor} 楼开启 ${cards.length} 张画集特典：${names}`, '画集特典');
    void enqueueBonusDropGenerations({
      chatId,
      floor,
      swipeId: markSwipeId,
      cards,
      auto: !!opts.auto,
      deferAfterFloorAutoGen: !!opts.auto,
    });
    return true;
  }

  let appendedStartSeq = -1;
  const serialized = cards.map(card => serializeImageTag(card)).join('\n');
  const shouldAutoGen = !opts.auto || settings.autoTag.autoGenerate;

  const result = await applyMessageText(
    floor,
    currentText => {
      appendedStartSeq = parseImageTags(currentText).length;
      if (shouldAutoGen) {
        for (let i = 0; i < cards!.length; i++) {
          markForAutoGenerate(chatId, floor, markSwipeId, appendedStartSeq + i, opts.auto ? undefined : 'force');
        }
      }
      return `${currentText.trimEnd()}\n\n${serialized}`;
    },
    chatId,
    swipeId,
    message,
  );

  if (result === 'saved') {
    const names = cards.map(c => `「${c.bonus.title}」`).join('、');
    toastr.success(`已为第 ${floor} 楼开启 ${cards.length} 张画集特典：${names}`, '画集特典');
    hydrateMessage(floor, context);
    return true;
  }

  if (shouldAutoGen && appendedStartSeq >= 0) {
    for (let i = 0; i < cards.length; i++) {
      consumeAutoGenerate(chatId, floor, markSwipeId, appendedStartSeq + i);
    }
  }
  if (!opts.auto) {
    toastr.warning(ABANDON_REASON[result] ?? '画集特典未能写入本楼', '画集特典');
  }
  return false;
}

export interface FloorPropMediaOptions {
  /** 指定只为第 propIndex 张 `<bbi_prop>` 占位卡配图；不传则一次性配完本楼全部占位卡。 */
  propIndex?: number;
  /** 本楼没有 `<bbi_prop>` 占位卡时，是否由独立副 API 补造 1 张实体媒介卡并插在对应段落后。 */
  fallbackCreate?: boolean;
  /** true = 占位卡按钮手动点击（无论自动出图开关是否打开，均立即出图并给清晰反馈）。 */
  manual?: boolean;
  /** true = 后台独立轮次自动触发（静默处理失败，避免打断阅读）。 */
  auto?: boolean;
}

/**
 * 独立轮次为指定楼层的实体媒介卡配图并原地合体（供「独立轮次」模式与占位卡手动点击共用）：
 * - 完整保留同楼全部已有 `<bbi_image>`（含正文图与画集特典），精确顺移其 `slotSeq` 历史指针，绝不掉图；
 * - 独立请求与正文导演模式零耦合，不会把漫画 Q 版或嬷系锁脸串进实体媒介卡。
 */
export async function requestFloorPropMedia(
  floor: number,
  opts: FloorPropMediaOptions = {},
): Promise<boolean> {
  const context = getContext();
  const message = context?.chat?.[floor];
  const chatId = context?.getCurrentChatId?.() ?? '';
  if (!context || !message || !chatId || !settings.enabled) {
    if (opts.manual) toastr.warning('找不到当前楼层，无法为剧情道具卡配图', '柏宝绘');
    return false;
  }

  const profile = autoTagProfile(activePropCardNaiPlan());
  if (profile.comic) {
    if (opts.manual) toastr.warning('ComfyUI 整楼漫画方案暂不支持剧情道具卡配图', '柏宝绘');
    return false;
  }

  const rawMes = message.mes ?? '';
  const allPlaceholders = parsePropPlaceholders(rawMes);
  const targets: PropPlaceholderBrief[] = [];
  if (opts.propIndex !== undefined) {
    const picked = allPlaceholders[opts.propIndex];
    if (picked) targets.push({ index: opts.propIndex, prop: picked.prop, scene: picked.scene });
  } else {
    allPlaceholders.forEach((entry, index) => {
      if (entry) targets.push({ index, prop: entry.prop, scene: entry.scene });
    });
  }

  const cleanNoImages = stripImageTags(rawMes);
  const preparedTarget = prepareTargetText(cleanNoImages, settings.excludes.customStripTags);
  let task: FloorPropTask | null = null;
  if (targets.length > 0) {
    task = { kind: 'pair_placeholders', placeholders: targets };
  } else if (opts.fallbackCreate && preparedTarget.segments.length > 0) {
    task = { kind: 'fallback_create' };
  }
  if (!task) {
    if (opts.manual) toastr.info('当前楼层没有待配图的剧情道具占位卡', '柏宝绘');
    return false;
  }

  const swipeId = activeSwipeId(message);
  const markSwipeId = message.swipe_id ?? 0;
  const entries = charTagsBeforeFloor(floor + 1);
  const lockedNames = lockedCharTagNames();
  const anchors = resolveCharAnchors(entries, lockedNames);
  const jailbreak = (settings.autoTag.prompts?.jailbreak ?? '').trim() || DEFAULT_JAILBREAK_PROMPT;
  const storyExcerpt =
    task.kind === 'pair_placeholders'
      ? stripPropPlaceholderTags(cleanNoImages).trim()
      : preparedTarget.promptText;
  const propStylePool = effectivePropCardStylePool();
  const recentPropRaw: string[] = [];
  const worldEraTexts: string[] = [];
  if (task.kind === 'fallback_create') {
    for (let f = floor - 1; f >= 0 && recentPropRaw.length < 10; f -= 1) {
      const m = context.chat[f];
      if (isAiStoryMessage(m) && m.mes) recentPropRaw.push(m.mes);
    }
    if (propStylePool === 'auto') {
      const card = fetchCharCard(context);
      if (card) worldEraTexts.push(card);
      const wi = await fetchWorldInfo(context.chat, [floor], context.name1, context.name2).catch(() => '');
      if (wi) worldEraTexts.push(wi);
    }
  }
  const messages = buildSeparatePropMediaMessages({
    jailbreak,
    storyExcerpt,
    libraryText: anchors.text ?? '',
    task,
    nlOn: profile.nl,
    naiCharPrompts: profile.naiCharPrompts,
    lockedSize: profile.lockedSize,
    negativeOn: activeComfySupportsNegative(),
    recentRawMessages: recentPropRaw,
    stylePool: propStylePool,
    worldTexts: worldEraTexts,
  });

  const channel = getTagGenChannel();
  const retries = Math.min(2, Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0)));
  const taskId = `prop:${chatId}:${floor}:${++bonusTaskSeq}`;
  activeTasks.set(taskId, { id: taskId, floor, kind: 'tag' });
  beginPropPlan(chatId, floor, markSwipeId);

  let pairedItems: PropMediaItem[] = [];
  let fallbackItem: FallbackPropCardItem | null = null;
  let lastErr = '';

  try {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const box: { items: PropMediaItem[]; fallback: FallbackPropCardItem | null } = {
          items: [],
          fallback: null,
        };
        const validate = (raw: string) => {
          if (task!.kind === 'pair_placeholders') {
            box.items = parsePropMediaFromRaw(raw, task!.placeholders.length, {
              strict: true,
              lockedSize: profile.lockedSize,
              nlOn: profile.nl,
            });
          } else {
            box.fallback = parseFallbackPropCardFromRaw(raw, preparedTarget.segments, {
              strict: true,
              lockedSize: profile.lockedSize,
              nlOn: profile.nl,
            });
          }
        };
        const source = `剧情道具卡配图(第 ${floor} 楼${attempt > 0 ? ` · 重试 ${attempt}` : ''})`;
        if (channel) {
          await requestCompletion(channel, messages, { source, validate });
        } else {
          await requestViaMainApi(messages, { source, validate });
        }
        pairedItems = box.items;
        fallbackItem = box.fallback;
        break;
      } catch (error) {
        lastErr = error instanceof Error ? error.message : String(error);
        console.warn(`[柏宝绘] 第 ${floor} 楼剧情道具卡配图失败 (attempt ${attempt + 1})`, error);
      }
    }
  } finally {
    endPropPlan(chatId, floor, markSwipeId);
    activeTasks.delete(taskId);
  }

  const unknownNames = new Set<string>();
  const shouldAutoGen = Boolean(opts.manual || settings.autoTag.autoGenerate);
  const insertedSeqsSnapshot: number[] = [];

  if (task.kind === 'pair_placeholders') {
    if (!pairedItems.length) {
      if (opts.manual) toastr.error(lastErr || '剧情道具卡配图失败，请重试', '柏宝绘');
      return false;
    }
    const pairCount = Math.min(task.placeholders.length, pairedItems.length);
    const replacements: Array<{ propIndex: number; serializedTag: string }> = [];
    const lastSegLine = preparedTarget.segments[preparedTarget.segments.length - 1]?.sourceLine ?? 0;
    for (let i = 0; i < pairCount; i++) {
      const targetPlaceholder = task.placeholders[i];
      const content = finalizePropMediaContent(
        pairedItems[i],
        targetPlaceholder.prop,
        anchors.entries,
        [],
        lastSegLine,
        profile,
        lockedNames,
        unknownNames,
      );
      replacements.push({
        propIndex: targetPlaceholder.index,
        serializedTag: serializeImageTag(content),
      });
    }

    const result = await applyMessageText(
      floor,
      currentText => {
        const merged = replacePropPlaceholdersPreservingOrder(currentText, replacements);
        if (!merged) return null;
        insertedSeqsSnapshot.length = 0;
        insertedSeqsSnapshot.push(...merged.insertedSeqs);
        if (shouldAutoGen) {
          for (const seq of merged.insertedSeqs) {
            markForAutoGenerate(chatId, floor, markSwipeId, seq, opts.manual ? 'force' : undefined);
          }
        }
        return merged.nextText;
      },
      chatId,
      swipeId,
      message,
      currentMsg => {
        if (!insertedSeqsSnapshot.length) return [];
        let curStore = (currentMsg.extra?.[BBI_IMAGE_EXTRA_KEY] ?? null) as BbiImageStore | null;
        const origStore = curStore;
        for (const seq of insertedSeqsSnapshot) {
          curStore = shiftImageStoreSlotsForInsertion(curStore, markSwipeId, seq, 1) ?? curStore;
        }
        if (curStore && curStore !== origStore) {
          return [{ key: BBI_IMAGE_EXTRA_KEY, value: curStore }];
        }
        return [];
      },
    );

    if (result === 'saved') {
      hydrateMessage(floor, context);
      toastr.success(`已为第 ${floor} 楼 ${replacements.length} 张剧情道具卡配图`, '柏宝绘');
      return true;
    }
    if (shouldAutoGen) {
      for (const seq of insertedSeqsSnapshot) {
        consumeAutoGenerate(chatId, floor, markSwipeId, seq);
      }
    }
    if (opts.manual) toastr.warning(ABANDON_REASON[result] ?? '剧情道具卡未能写回本楼', '柏宝绘');
    return false;
  }

  // fallback_create 独立轮次路径：插入 1 张完整剧情道具卡并顺移后续槽位历史
  if (!fallbackItem) {
    if (opts.manual) toastr.error(lastErr || '剧情道具卡生成失败', '柏宝绘');
    return false;
  }
  const content = finalizePropMediaContent(
    fallbackItem,
    fallbackItem.prop,
    anchors.entries,
    [],
    fallbackItem.sourceLine,
    profile,
    lockedNames,
    unknownNames,
  );
  const serializedTag = serializeImageTag(content);
  const fallbackInsertion: ImageInsertion = {
    position: fallbackItem.position,
    sourceLine: fallbackItem.sourceLine,
    tag: content.tag,
    nl: content.nl,
    negative: content.negative,
    characters: content.characters,
    size: content.size,
    prop: content.prop,
  };

  let insertedSeq = -1;
  const result = await applyMessageText(
    floor,
    currentText => {
      const rebased = rebaseImagePositions(
        currentText,
        preparedTarget.segments,
        [fallbackInsertion],
        [...settings.excludes.customStripTags, 'bbi_image'],
      );
      const targetLine = rebased?.images[0]?.sourceLine ?? fallbackItem!.sourceLine;
      const injected = injectFallbackPropPreservingExisting(currentText, targetLine, serializedTag);
      insertedSeq = injected.insertSeq;
      if (shouldAutoGen) {
        markForAutoGenerate(chatId, floor, markSwipeId, insertedSeq, opts.manual ? 'force' : undefined);
      }
      return injected.nextText;
    },
    chatId,
    swipeId,
    message,
    currentMsg => {
      if (insertedSeq < 0) return [];
      const curStore = (currentMsg.extra?.[BBI_IMAGE_EXTRA_KEY] ?? null) as BbiImageStore | null;
      const shifted = shiftImageStoreSlotsForInsertion(curStore, markSwipeId, insertedSeq, 1);
      if (shifted && shifted !== curStore) {
        return [{ key: BBI_IMAGE_EXTRA_KEY, value: shifted }];
      }
      return [];
    },
  );

  if (result === 'saved') {
    hydrateMessage(floor, context);
    toastr.success(`已在第 ${floor} 楼叠加 1 张剧情道具卡`, '柏宝绘');
    return true;
  }
  if (shouldAutoGen && insertedSeq >= 0) {
    consumeAutoGenerate(chatId, floor, markSwipeId, insertedSeq);
  }
  return false;
}

/** Only pair automatic tagging with the final render of a real ST generation. */
export function bindAutoTagging(): void {
  if (bound) {
    diagnostic('bind:skip', { reason: 'already-bound' });
    return;
  }
  const context = getContext();
  const events = context?.eventTypes;
  if (!context?.eventSource || !events?.GENERATION_STARTED || !events.CHARACTER_MESSAGE_RENDERED) {
    diagnostic('bind:skip', {
      reason: 'missing-events',
      hasContext: Boolean(context),
      hasEventSource: Boolean(context?.eventSource),
      generationStarted: events?.GENERATION_STARTED ?? null,
      characterRendered: events?.CHARACTER_MESSAGE_RENDERED ?? null,
    });
    return;
  }
  bound = true;

  diagnostic('bind', {
    generationStarted: events.GENERATION_STARTED,
    characterRendered: events.CHARACTER_MESSAGE_RENDERED,
    generationEnded: events.GENERATION_ENDED ?? null,
    generationStopped: events.GENERATION_STOPPED ?? null,
    chatChanged: events.CHAT_CHANGED,
  });
  context.eventSource.on(
    events.GENERATION_STARTED,
    (type: unknown, options: unknown, dryRun: unknown) => {
      const chatId = getContext()?.getCurrentChatId?.() ?? '';
      const eligible = Boolean(
        chatId && !dryRun && typeof type === 'string' && type !== 'quiet' && type !== 'impersonate',
      );
      diagnostic('GENERATION_STARTED', { chatId, type, dryRun, eligible, options });
      beginGeneration(chatId, type, dryRun);
    },
  );
  context.eventSource.on(events.CHARACTER_MESSAGE_RENDERED, (messageId: unknown, type: unknown) => {
    const chatId = getContext()?.getCurrentChatId?.() ?? '';
    const matched = consumeGeneration(chatId, type);
    diagnostic('CHARACTER_MESSAGE_RENDERED', { chatId, messageId, type, matched });
    if (!matched) return;
    const floor = typeof messageId === 'number' ? messageId : Number(messageId);
    if (!Number.isInteger(floor) || floor < 0) {
      diagnostic('render:skip', { chatId, messageId, type, reason: 'invalid-floor' });
      return;
    }
    // Do not block ST finalization, and pin the deferred run to the originating chat.
    scheduleForGeneratedFloor(floor, chatId);
  });
  if (events.GENERATION_ENDED) {
    context.eventSource.on(events.GENERATION_ENDED, (...args: unknown[]) => {
      // ST may emit this before the final CHARACTER_MESSAGE_RENDERED; that render consumes the gate.
      diagnostic('GENERATION_ENDED', { args, action: 'keep-pending-until-final-render' });
    });
  }
  if (events.GENERATION_STOPPED) {
    context.eventSource.on(events.GENERATION_STOPPED, (...args: unknown[]) => {
      diagnostic('GENERATION_STOPPED', { args });
      clearGeneration();
    });
  }
  context.eventSource.on(events.CHAT_CHANGED, (...args: unknown[]) => {
    diagnostic('CHAT_CHANGED', { args, currentChatId: getContext()?.getCurrentChatId?.() ?? '' });
    cancelAll();
  });
}
