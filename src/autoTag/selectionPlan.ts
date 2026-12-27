import type { TargetSegment } from '@/autoTag/clean';
import { prepareTargetText, resolveSafeInsertLine } from '@/autoTag/clean';
import type { ImageInsertion } from '@/autoTag/protocol';
import { BBI_IMAGE_EXTRA_KEY, type BbiImageEntry, type BbiImageStore } from '@/floor/storage';
import {
  formatPromptText,
  IMAGE_TAG_FIND_REGEX,
  parseImageTagContent,
  parseImageTags,
  serializeImageTag,
  type ImageTagContent,
} from '@/st/imageTagRegex';

const MAX_SUMMARY = 160;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function normalizeMatchText(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * 在当前楼层清洗后的叙事段落列表中，定位用户划选文本最匹配的结尾段落 ID 与物理行。
 *
 * 匹配策略（多级回退，保证不论单句划选、跨段划选还是带标点空白差异都能稳稳命中）：
 * 1. 单段精确包含：整段选区完整落在某个 segment 内；
 * 2. 跨段拼接包含：选区横跨相邻多个 segment（如划了两段对话），取选区覆盖到的**最后一个** segment，
 *    使生成的图片自然插在所选剧情刚落定之后；
 * 3. 首尾锚点子串匹配：宿主 Markdown / 正则渲染导致个别字符微调时，按选区末尾与开头片段定位；
 * 4. 兜底回退最后一段，永不抛空。
 */
export function locateSelectedSegment(
  segments: TargetSegment[],
  selectedText: string,
): { targetSegment: TargetSegment; coveredIds: string[] } | null {
  if (!segments.length) return null;
  const cleanSel = normalizeMatchText(selectedText);
  if (!cleanSel) {
    const last = segments[segments.length - 1];
    return { targetSegment: last, coveredIds: [last.id] };
  }

  const normSegs = segments.map(seg => normalizeMatchText(seg.text));

  // 1. 单段直接包含
  for (let i = 0; i < normSegs.length; i += 1) {
    if (normSegs[i] && normSegs[i].includes(cleanSel)) {
      return { targetSegment: segments[i], coveredIds: [segments[i].id] };
    }
  }

  // 2. 跨多段连续包含：拼成总串并记录每段起止区间
  const spans: Array<{ index: number; start: number; end: number }> = [];
  let joined = '';
  for (let i = 0; i < normSegs.length; i += 1) {
    const start = joined.length;
    joined += normSegs[i];
    spans.push({ index: i, start, end: joined.length });
  }
  const hitStart = joined.indexOf(cleanSel);
  if (hitStart >= 0) {
    const hitEnd = hitStart + cleanSel.length;
    const covered = spans
      .filter(span => span.end > hitStart && span.start < hitEnd)
      .map(span => segments[span.index]);
    if (covered.length) {
      return {
        targetSegment: covered[covered.length - 1],
        coveredIds: covered.map(s => s.id),
      };
    }
  }

  // 3. 选区尾部 / 头部锚点模糊定位（应对 DOM 渲染与 markdown 源码之间的符号差异）
  const tailProbe = cleanSel.slice(-Math.min(18, cleanSel.length));
  const headProbe = cleanSel.slice(0, Math.min(18, cleanSel.length));
  let headIdx = -1;
  let tailIdx = -1;
  for (let i = 0; i < normSegs.length; i += 1) {
    if (headIdx < 0 && headProbe && normSegs[i].includes(headProbe)) headIdx = i;
    if (tailProbe && normSegs[i].includes(tailProbe)) tailIdx = i;
  }
  if (tailIdx >= 0) {
    const from = headIdx >= 0 && headIdx <= tailIdx ? headIdx : tailIdx;
    const covered = segments.slice(from, tailIdx + 1);
    return {
      targetSegment: segments[tailIdx],
      coveredIds: covered.map(s => s.id),
    };
  }
  if (headIdx >= 0) {
    return {
      targetSegment: segments[headIdx],
      coveredIds: [segments[headIdx].id],
    };
  }

  const fallback = segments[segments.length - 1];
  return { targetSegment: fallback, coveredIds: [fallback.id] };
}

export interface SelectionTaskNoteOptions {
  /** 用户划选的原文片段。 */
  selectedText: string;
  /** 定位到的落点位置 ID（如 "P3"）。 */
  targetPosition: string;
  /** 选区覆盖到的全部位置 ID（如 ["P2", "P3"]）。 */
  coveredIds: string[];
  /** 请求生成的张数（1～4）。 */
  imageCount: number;
  /** 本楼原有的生图 tag 原文（供模型参考上下文，避免撞车，但绝不改动它们）。 */
  rawSource: string;
  /** 可选：用户在弹窗中输入的自然语言修改要求 / 导演指定说明。 */
  userInstruction?: string;
  /** 可选：正在弹窗中基于已有草稿做二次 AI 修改时，传入当前草稿列表当锚点。 */
  currentDrafts?: ImageTagContent[];
}

/**
 * 构造「划线精准生图 / 划线 AI 修改」的任务备注（挂在 buildAutoTagMessages 的 taskNote）。
 *
 * 模型依然能读到整楼正文、最近上下文、角色固定外貌库、世界书与当前激活的导演模式，
 * 因此服装时间线、角色外貌锚定与导演镜头规则全部完整生效；
 * 同时通过最高优先级任务约束，把选段范围精准锁死在用户划选的那段文字上。
 */
export function buildSelectionTaskNote(opts: SelectionTaskNoteOptions): string {
  const count = Math.min(4, Math.max(1, Math.floor(opts.imageCount) || 1));
  const rangeLabel =
    opts.coveredIds.length > 1
      ? `${opts.coveredIds[0]}～${opts.coveredIds[opts.coveredIds.length - 1]}`
      : opts.targetPosition;

  const lines: string[] = [
    `【本次任务：划线精准生图（指定输出恰好 ${count} 张）】`,
    '用户在目标正文中专门划选了下面这段文字，要求**只围绕这段划选内容**生成画面提示词：',
    '"""',
    opts.selectedText.trim(),
    '"""',
    '',
    '执行硬规则：',
    `1. 画面范围锁定：目标正文的其余段落仅用于提供场景、光影、服装状态与人物关系上下文，**绝不要**去画划选片段之外的其它段落事件。`,
    `2. 张数与位置：images 数组必须**恰好返回 ${count} 项**，每项的 position 统一填写 "${opts.targetPosition}"（对应划选片段所在的 ${rangeLabel}）。`,
  ];

  if (count > 1) {
    lines.push(
      `3. 多张差异化分镜：这 ${count} 张图同属这段划选情节，必须拆解为不同瞬间、不同景别或不同机位角度（例如第一人称特写 vs 局部动作细节 vs 反应镜头），严禁输出构图与角度雷同的重复画面。`,
    );
  } else {
    lines.push('3. 聚焦核心瞬间：精准提炼这段划选文字里最具张力或画面感的那个瞬间，严格遵循当前导演模式规范补全镜头、光影与细节。');
  }

  if (opts.currentDrafts && opts.currentDrafts.length > 0) {
    lines.push('', '当前已生成的提示词草稿（请在此基础上按下方修改要求调整优化）：');
    opts.currentDrafts.forEach((draft, idx) => {
      const formatted = formatPromptText(draft).trim();
      lines.push(`--- 草稿第 ${idx + 1} 张 (size: ${draft.size}) ---`, formatted || '（空）');
    });
  }

  const instruction = (opts.userInstruction ?? '').trim();
  if (instruction) {
    lines.push(
      '',
      '【用户的明确修改 / 画面指定要求（最高优先级，必须严格落实到输出的 tag 与 nl 中）】：',
      instruction,
    );
  }

  const existingTags = parseImageTags(opts.rawSource ?? '');
  if (existingTags.length > 0) {
    const summaries = existingTags.map((raw, idx) => {
      const text = formatPromptText(parseImageTagContent(raw)).replace(/\s*\n+\s*/g, ' / ').trim();
      return `- 本楼已有第 ${idx + 1} 张：${text ? truncate(text, MAX_SUMMARY) : '（无提示词）'}`;
    });
    lines.push(
      '',
      '本楼其它位置已有的插图（仅作上下文参考，本次输出只负责上面的划选片段，不要改动已有插图）：',
      ...summaries,
    );
  }

  return lines.join('\n');
}

interface RawLine {
  text: string;
  eol: string;
  start: number;
  end: number;
}

function splitRawLines(source: string): RawLine[] {
  const lines: RawLine[] = [];
  const newline = /\r\n|\n|\r/g;
  let start = 0;
  for (let match = newline.exec(source); match; match = newline.exec(source)) {
    lines.push({
      text: source.slice(start, match.index),
      eol: match[0],
      start,
      end: match.index,
    });
    start = match.index + match[0].length;
  }
  lines.push({ text: source.slice(start), eol: '', start, end: source.length });
  return lines;
}

export interface InjectedSelectionResult {
  /** 插入新 <bbi_image> 后的完整楼层文本。 */
  nextText: string;
  /** 本次插入点之前已有的 <bbi_image> 数量（用于把其后旧槽位的历史 slotSeq 顺移）。 */
  insertSeqStart: number;
  /** 本次新插入的各张卡片在最终全文中的 0-based 槽位序号列表。 */
  insertedSeqs: number[];
}

/**
 * 将划线生成的 1～N 条 `<bbi_image>` 精准插入到**保留原有全部 `<bbi_image>`** 的真实楼层正文中，
 * 不会抹掉或破坏同楼已有的生图标签！
 *
 * 定位与顺位细节：
 * - 用 `prepareTargetText(currentText, [...customStripTags, 'bbi_image'])` 直接在含已有 tag 的原文上提取叙事行，
 *   得到的 `sourceLine` 天然就是 `currentText` 里的真实物理行号；
 * - 若该段落紧接着下方已经有早先插过的独立 `<bbi_image>` 行，新插入的 tag 会顺着排在同段既有 `<bbi_image>` 行之后，
 *   阅读顺序最自然；
 * - 同时精确算出 `insertSeqStart`（插入点之前的既有 tag 个数），供调用方顺移后续槽位的 `slotSeq` 历史指针，
 *   确保本楼下方原有的已出图卡片不掉图！
 */
export function injectSelectionTagsPreservingExisting(
  currentText: string,
  selectedText: string,
  contents: ImageTagContent[],
  stripTags: string[],
): InjectedSelectionResult | null {
  if (!contents.length) return null;
  const prepared = prepareTargetText(currentText, [...stripTags, 'bbi_image']);
  const lines = splitRawLines(currentText);
  if (!lines.length) return null;

  const located = locateSelectedSegment(prepared.segments, selectedText);
  let targetLine = located ? located.targetSegment.sourceLine : lines.length - 1;
  targetLine = Math.min(lines.length - 1, Math.max(0, targetLine));
  targetLine = resolveSafeInsertLine(currentText, targetLine);

  // 如果目标叙事行紧跟的下一行本身已经是独占一行的 <bbi_image>，顺延到同段既有 tag 块末尾再插
  while (
    targetLine + 1 < lines.length &&
    /^\s*<bbi_image>[\s\S]+?<\/bbi_image>\s*$/i.test(lines[targetLine + 1].text)
  ) {
    targetLine += 1;
  }

  // 计算插入位置（即 targetLine 行尾）之前共有多少个完整 <bbi_image>
  const prefixSlice = currentText.slice(0, lines[targetLine].end);
  const beforeMatches = prefixSlice.match(IMAGE_TAG_FIND_REGEX);
  const insertSeqStart = beforeMatches ? beforeMatches.length : 0;

  const serializedTags = contents.map(item => serializeImageTag(item));
  const fallbackEol = lines.find(l => l.eol)?.eol || '\n';

  let nextText = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    nextText += line.text;
    if (i === targetLine) {
      const eol = line.eol || fallbackEol;
      for (const rawTag of serializedTags) {
        nextText += `${eol}${rawTag}`;
      }
    }
    nextText += line.eol;
  }

  const insertedSeqs = serializedTags.map((_, offset) => insertSeqStart + offset);
  return {
    nextText,
    insertSeqStart,
    insertedSeqs,
  };
}

/**
 * 当在已有生图卡片的楼层中间新插入了 `delta` 张生图 tag（插入起始槽位为 `fromSeq`）时，
 * 不可变地把当前 `swipeId` 下所有原本 `slotSeq >= fromSeq` 的历史图片条目顺移 `+delta`。
 *
 * 为什么必须做这一步：
 * `floor/hydrate.ts` 按 DOM 中 `<bbi_image>` 的出现顺序（0, 1, 2...）配对 `seq`，
 * 而 `floor/storage.ts` 按 `entry.slotSeq === seq` 查找卡片历史图。
 * 若在一段文字中间插入新 tag 而不顺移下方旧卡片的 `slotSeq`，下方旧卡片序号 +1 后会找不到自己的图！
 * 顺移后，无论是插在楼首、楼中还是楼尾，本楼原有的所有图片与翻页历史都 100% 完好如初。
 */
export function shiftImageStoreSlotsForInsertion(
  store: BbiImageStore | null | undefined,
  swipeId: number,
  fromSeq: number,
  delta: number,
): BbiImageStore | undefined {
  if (!store || delta <= 0) return store ?? undefined;
  const swipeKey = String(swipeId);
  const swipeBucket = store[swipeKey];
  if (!swipeBucket) return store;

  let changed = false;
  const nextBucket: Record<string, BbiImageEntry[]> = {};
  for (const [hash, list] of Object.entries(swipeBucket)) {
    if (!Array.isArray(list)) {
      nextBucket[hash] = list;
      continue;
    }
    const nextList = list.map(entry => {
      const seq = entry.slotSeq ?? 0;
      if (seq >= fromSeq) {
        changed = true;
        return { ...entry, slotSeq: seq + delta };
      }
      return entry;
    });
    nextBucket[hash] = nextList;
  }

  if (!changed) return store;
  return {
    ...store,
    [swipeKey]: nextBucket,
  };
}

export { BBI_IMAGE_EXTRA_KEY };
export type { ImageInsertion };
