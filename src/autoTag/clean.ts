/**
 * 正文清洗工具(与柏宝书 timeTag.ts 的 stripCustomTags 完全同口径,改动需双端同步)。
 * 名单来自共享存储(settings.excludes.customStripTags),输入时已由 sanitizeTagName 消毒,
 * 这里只负责按标签名生成「整块删除」正则并执行。
 */

const RE_THINK_BLOCK = /<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi;
const RE_STATUS_PLACEHOLDER = /<StatusPlaceHolderImpl\b[^>]*\/?>/gi;
const RE_START = /<bbs_start\b[^>]*>([\s\S]*?)<\/bbs_start>/gi;
const RE_END = /<bbs_end\b[^>]*>([\s\S]*?)<\/bbs_end>/gi;

/**
 * 按标签名用「就近开标签栈匹配」定位全部需要剔除的区间（同时支持 `<tag>…</tag>` 与 `[tag]…[/tag]`）。
 *
 * 为什么不能直接用 `/\[tag\][\s\S]*?\[\/tag\]/gi` 这类非贪婪整块正则：
 * 当楼层前部（如顶栏、正文提纲、行内示例）出现一个落单开标签（例如 `` `[小冰块]`工作日志 ``），
 * 而楼底又存在真正的配对块（`[小冰块]…[/小冰块]`）时，正则会从前部的落单开标签一路匹配到
 * 楼底的闭合标签，把中间整篇正文连同 `<bbs_start>`/`<bbs_end>` 一起吞掉，导致所有生图 tag
 * 被挤回楼层最顶部。
 *
 * 改用栈匹配（同 `st/imageTagRegex.ts` 的 `stripImageTags`）：
 * - 每个闭合标签只与距离它最近的未配对开标签成对删除整块；
 * - 扫描结束后仍未闭合的落单开标签、以及无开标签匹配的落单闭合/自闭合标签，只删标签本身，
 *   绝不跨越正文向后吞噬；
 * - 边界沿用前瞻 `(?=[\s/>])` / `(?=[\s/\]=])`，兼容中文标签名且不误伤前缀兄弟标签（如 `[备注]` 不吃 `[备注2]`）。
 */
function pairedTagRanges(source: string, tag: string, bracket: 'angle' | 'square'): RemovalRange[] {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRe =
    bracket === 'angle'
      ? new RegExp(`<(\\/?)${escaped}(?=[\\s/>])[^>]*?(\\/?)>`, 'gi')
      : new RegExp(`\\[(\\/?)${escaped}(?=[\\s/\\]=])[^\\]]*?(\\/?)\\]`, 'gi');

  const ranges: RemovalRange[] = [];
  const openStack: Array<{ start: number; end: number }> = [];

  for (let match = tokenRe.exec(source); match; match = tokenRe.exec(source)) {
    const start = match.index;
    const end = start + match[0].length;
    const isClose = match[1] === '/';
    const isSelfClose = !isClose && match[2] === '/';
    if (isSelfClose) {
      ranges.push({ start, end });
    } else if (isClose) {
      const open = openStack.pop();
      ranges.push({ start: open ? open.start : start, end });
    } else {
      openStack.push({ start, end });
    }
  }
  for (const open of openStack) ranges.push(open);
  return mergeRanges(ranges);
}

function customTagRanges(source: string, tags: string[]): RemovalRange[] {
  const ranges: RemovalRange[] = [];
  for (const tag of tags) {
    if (!tag) continue;
    ranges.push(...pairedTagRanges(source, tag, 'angle'));
    ranges.push(...pairedTagRanges(source, tag, 'square'));
  }
  return mergeRanges(ranges);
}

function replaceRanges(source: string, ranges: RemovalRange[], replacement: string): string {
  if (!ranges.length) return source;
  let out = '';
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    out += source.slice(cursor, range.start) + replacement;
    cursor = range.end;
  }
  return out + source.slice(cursor);
}

/** 删掉用户在设置里配置的自定义标签(整块:标签 + 内部内容)。空名单则原样返回。 */
function replaceCustomTags(s: string, tags: string[], replacement: string): string {
  if (!tags.length) return s;
  return replaceRanges(s, customTagRanges(s, tags), replacement);
}

export function stripCustomTags(s: string, tags: string[]): string {
  return replaceCustomTags(s, tags, '');
}

/** 定位柏宝书托管的尾部旁注块区间(bbs_items/bbs_vars,开/闭标签独占行配对，同 stripManagedBlock 口径)。 */
function managedBlockRanges(source: string, tag: string): RemovalRange[] {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRe = new RegExp(`^[ \\t]*<(\\/?)${escaped}(?:\\b[^>]*)?>[ \\t]*$`, 'gim');
  const ranges: RemovalRange[] = [];
  const openStack: Array<{ start: number; end: number }> = [];

  for (let match = tokenRe.exec(source); match; match = tokenRe.exec(source)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[1] === '/') {
      const open = openStack.pop();
      if (open) ranges.push({ start: open.start, end });
    } else {
      openStack.push({ start, end });
    }
  }
  for (const open of openStack) ranges.push(open);
  return mergeRanges(ranges);
}

/** 删柏宝书托管的尾部旁注块(bbs_items/bbs_vars,开/闭标签独占行配对)。 */
function stripManagedBlock(s: string, tag: string): string {
  return replaceRanges(s, managedBlockRanges(s, tag), '');
}

function stripManagedTags(s: string): string {
  return stripManagedBlock(stripManagedBlock(s, 'bbs_items'), 'bbs_vars');
}

function clampToStoryBody(
  mes: string,
  tags: string[],
  preserveImageTags: boolean,
  noiseReplacement = '',
): string {
  const customTags = preserveImageTags
    ? tags.filter(tag => tag.toLowerCase() !== 'bbi_image')
    : tags;
  let s = String(mes ?? '')
    .replace(RE_THINK_BLOCK, noiseReplacement)
    .replace(RE_STATUS_PLACEHOLDER, noiseReplacement)
    .replace(/<!--[\s\S]+?-->/g, noiseReplacement)
    .replace(/<horae[\s\S]*?>[\s\S]*?<\/horae[\s\S]*?>/gi, noiseReplacement);
  s = replaceCustomTags(s, customTags, noiseReplacement);
  s = replaceRanges(s, pairedTagRanges(s, 'bbi_prop', 'angle'), noiseReplacement);
  s = stripManagedTags(s);

  const startRe = /<bbs_start\b/gi;
  let lastStart = -1;
  for (let match = startRe.exec(s); match; match = startRe.exec(s)) lastStart = match.index;
  if (lastStart >= 0) s = s.slice(lastStart);
  const endMatch = s.match(/<\/bbs_end>/i);
  if (endMatch?.index !== undefined) s = s.slice(0, endMatch.index + endMatch[0].length);

  return s
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 历史楼层与柏宝书 cleanBody 同口径；本插件的 bbi_image 必须保留供角色外貌续接。 */
export function cleanHistoryText(mes: string, tags: string[]): string {
  return clampToStoryBody(mes, tags, true)
    .replace(RE_START, (_, value) => `(起始时间:${String(value).trim()})`)
    .replace(RE_END, (_, value) => `(结束时间:${String(value).trim()})`);
}

interface RemovalRange {
  start: number;
  end: number;
}

interface SourceLineRange {
  index: number;
  start: number;
  end: number;
}

export interface TargetSegment {
  /** 发给模型的短位置 ID。 */
  id: string;
  /** 对应原始正文的物理行号(0-based，仅插件内部使用)。 */
  sourceLine: number;
  /** 删除噪声后的该行叙事文本。 */
  text: string;
}

export interface PreparedTargetText {
  /** 带段尾位置 ID 的目标正文。 */
  promptText: string;
  /** 位置 ID 到原始物理行的稳定映射。 */
  segments: TargetSegment[];
}

function rangesForRegex(source: string, pattern: RegExp): RemovalRange[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  return [...source.matchAll(regex)]
    .filter(match => match.index !== undefined && match[0].length > 0)
    .map(match => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
}

function mergeRanges(ranges: RemovalRange[]): RemovalRange[] {
  const sorted = ranges
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: RemovalRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (!last || range.start > last.end) merged.push({ ...range });
    else last.end = Math.max(last.end, range.end);
  }
  return merged;
}

function maskedSource(source: string, ranges: RemovalRange[]): string {
  if (!ranges.length) return source;
  const chars = source.split('');
  for (const range of mergeRanges(ranges)) {
    for (let index = range.start; index < range.end; index += 1) {
      if (chars[index] !== '\r' && chars[index] !== '\n') chars[index] = ' ';
    }
  }
  return chars.join('');
}

function sourceLineRanges(source: string): SourceLineRange[] {
  const lines: SourceLineRange[] = [];
  const newline = /\r\n|\n|\r/g;
  let start = 0;
  let index = 0;
  for (let match = newline.exec(source); match; match = newline.exec(source)) {
    lines.push({ index, start, end: match.index });
    start = match.index + match[0].length;
    index += 1;
  }
  lines.push({ index, start, end: source.length });
  return lines;
}

function retainedLineText(source: string, line: SourceLineRange, ranges: RemovalRange[]): string {
  const pieces: string[] = [];
  let cursor = line.start;
  for (const range of ranges) {
    if (range.end <= line.start) continue;
    if (range.start >= line.end) break;
    if (range.start > cursor) pieces.push(source.slice(cursor, Math.min(range.start, line.end)));
    cursor = Math.max(cursor, range.end);
    if (cursor >= line.end) break;
  }
  if (cursor < line.end) pieces.push(source.slice(cursor, line.end));
  return pieces.join(' ').replace(/[ \t]+/g, ' ').trim();
}

function targetRemovalRanges(source: string, tags: string[]): RemovalRange[] {
  // 第 1 阶段：先剥离基础噪声（思维链 / 状态栏占位 / HTML 注释 / horae）并原地遮蔽为等长空格。
  // 必须先遮蔽再匹配自定义剔除标签，否则思维链里格式自查写到的孤立开标签（如 `<branches>`、`[小冰块]`）
  // 会跨出 </Think> 与楼底真正的闭合标签配对，把中间整篇正文连同 <bbs_start>/<bbs_end> 一并吞掉。
  const baseNoise: RemovalRange[] = [
    ...rangesForRegex(source, RE_THINK_BLOCK),
    ...rangesForRegex(source, RE_STATUS_PLACEHOLDER),
    ...rangesForRegex(source, /<!--[\s\S]+?-->/g),
    ...rangesForRegex(source, /<horae[\s\S]*?>[\s\S]*?<\/horae[\s\S]*?>/gi),
  ];
  const maskedAfterBase = maskedSource(source, baseNoise);

  // 第 2 阶段：在已遮蔽基础噪声的文本上，按「就近开标签栈匹配」剥离自定义标签、实体媒介占位块与柏宝书托管块。
  const tagNoise: RemovalRange[] = [
    ...customTagRanges(maskedAfterBase, tags),
    ...pairedTagRanges(maskedAfterBase, 'bbi_prop', 'angle'),
    ...managedBlockRanges(maskedAfterBase, 'bbs_items'),
    ...managedBlockRanges(maskedAfterBase, 'bbs_vars'),
  ];
  const noise = mergeRanges([...baseNoise, ...tagNoise]);

  const masked = maskedSource(source, noise);
  const crop: RemovalRange[] = [];
  const startRe = /<bbs_start\b/gi;
  let lastStart = -1;
  for (let match = startRe.exec(masked); match; match = startRe.exec(masked)) lastStart = match.index;
  if (lastStart >= 0) crop.push({ start: 0, end: lastStart });

  const bodyStart = Math.max(0, lastStart);
  const endMatch = masked.slice(bodyStart).match(/<\/bbs_end>/i);
  const bodyEnd = endMatch?.index === undefined
    ? source.length
    : bodyStart + endMatch.index + endMatch[0].length;
  if (bodyEnd < source.length) crop.push({ start: bodyEnd, end: source.length });

  // Match BaiBai Book's order: crop to the story time range before removing time tags.
  // A format example before the story must not pair with the real closing tag and swallow the prose.
  const timeTags: RemovalRange[] = [];
  const body = masked.slice(bodyStart, bodyEnd);
  for (const tag of ['bbs_start', 'bbs_end']) {
    for (const range of pairedTagRanges(body, tag, 'angle')) {
      timeTags.push({
        start: bodyStart + range.start,
        end: bodyStart + range.end,
      });
    }
  }
  return mergeRanges([...noise, ...crop, ...timeTags]);
}

/**
 * 识别「纯结构标记行」（不应分配 `⟦Pn⟧` 位置编号、绝不应成为生图 tag 插点的行）：
 * - 闭合方括号标签行（如 `[/notes]`、`[/status]`）；
 * - 在正文中存在对应闭合标签的成对开方括号标签行（如 `[notes]`）；
 * - 不含内部叙事文字的纯 XML/HTML 标签行（如 `<StatusPlaceHolderImpl/>`、`<details>`、`</details>`、`</div>`）；
 * - 纯分隔线（如 `---`、`***`、`───`）。
 */
function collectClosedBracketTags(source: string): Set<string> {
  const closed = new Set<string>();
  const re = /\[\/([^\s/\]=]+)\]/g;
  for (let match = re.exec(source); match; match = re.exec(source)) {
    closed.add(match[1].toLowerCase());
  }
  return closed;
}

function isPureStructuralLine(text: string, closedBracketTags: ReadonlySet<string>): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^\[\/[^\[\]\r\n]+\]$/.test(trimmed)) return true;
  const openBracket = trimmed.match(/^\[([^\s/\]=]+)(?:[\s=][^\]]*)?\]$/);
  if (openBracket && closedBracketTags.has(openBracket[1].toLowerCase())) return true;
  if (/^(?:<\/?[a-zA-Z_][\w:-]*(?:\s+[^<>]*)?\/?>\s*)+$/.test(trimmed)) return true;
  if (/^[-*_—─═]{3,}$/.test(trimmed)) return true;
  return false;
}

/**
 * 统计单行对 HTML 块级容器嵌套深度的净变化，用于防止生图 tag 插进未闭合的
 * `<div>` / `<table>` / `display: flex` 内联卡片内部（把卡片挤成竖条或产生卡套卡）。
 */
const HTML_CONTAINER_TAG_RE =
  /<(\/?)(?:div|table|thead|tbody|tfoot|tr|td|th|section|article|aside|ul|ol|li)\b[^>]*?(\/?)>/gi;

function updateHtmlContainerDepth(rawLine: string, depth: number): number {
  let next = depth;
  HTML_CONTAINER_TAG_RE.lastIndex = 0;
  for (let match = HTML_CONTAINER_TAG_RE.exec(rawLine); match; match = HTML_CONTAINER_TAG_RE.exec(rawLine)) {
    const isClose = match[1] === '/';
    const isSelfClose = !isClose && match[2] === '/';
    if (isSelfClose) continue;
    if (isClose) next = Math.max(0, next - 1);
    else next += 1;
  }
  return next;
}

/**
 * 目标正文删除同款噪声和时间标签，并只给保留下来的非空叙事物理行追加段尾位置 ID。
 * 每个 ID 直接保存原始 sourceLine，不再要求模型复制原文，也不依赖清洗后文本反查。
 * 同时避开未闭合 HTML 块级容器（如内联卡片的 <div> / display:flex 行）内部插点；
 * 若整楼正文全包在单个外层容器内导致无安全插点，则自动回落不过滤。
 */
export function prepareTargetText(mes: string, tags: string[]): PreparedTargetText {
  const source = String(mes ?? '');
  const ranges = targetRemovalRanges(source, tags);
  const closedBracketTags = collectClosedBracketTags(source);
  const rawLines = sourceLineRanges(source);
  const allCandidates: Array<{ sourceLine: number; text: string; insideHtmlContainer: boolean }> = [];
  let htmlDepth = 0;

  for (const line of rawLines) {
    const rawText = source.slice(line.start, line.end);
    htmlDepth = updateHtmlContainerDepth(rawText, htmlDepth);
    const text = retainedLineText(source, line, ranges);
    if (isPureStructuralLine(text, closedBracketTags)) continue;
    allCandidates.push({
      sourceLine: line.index,
      text,
      insideHtmlContainer: htmlDepth > 0,
    });
  }

  const safeCandidates = allCandidates.filter(item => !item.insideHtmlContainer);
  const chosen = safeCandidates.length > 0 ? safeCandidates : allCandidates;
  const segments = chosen.map((segment, index) => ({
    id: `P${index + 1}`,
    sourceLine: segment.sourceLine,
    text: segment.text,
  }));
  return {
    promptText: segments.map(segment => `${segment.text} ⟦${segment.id}⟧`).join('\n\n'),
    segments,
  };
}

/** 不带位置标记的目标清洗结果，供调试/测试查看。 */
export function cleanTargetText(mes: string, tags: string[]): string {
  return prepareTargetText(mes, tags).segments.map(segment => segment.text).join('\n\n');
}

/**
 * 透传白名单标签：属于整楼正文外框、时间锚点、本插件自有标签或普通行内排版标签，
 * 允许 `<bbi_image>` 安全插入其内部段落下方，不视为“不可打断的前端美化组件块”。
 */
const PASSTHROUGH_ANGLE_TAGS: ReadonlySet<string> = new Set([
  // 整楼正文外框常见命名
  'content',
  'story',
  'main',
  'body',
  'text',
  'prose',
  'novel',
  'chapter',
  'scene',
  'narration',
  'narrative',
  'response',
  'output',
  'reply',
  'story_body',
  'main_text',
  'article',
  'section',
  '正文',
  '剧情',
  '故事',
  '内容',
  // 柏宝书与柏宝绘自身标签
  'bbs_start',
  'bbs_end',
  'bbi_image',
  'bbi_prop',
  'nl',
  'negative',
  'characters',
  'size',
  'prop',
  'bonus',
  'comic',
  'layout',
  // HTML 常见行内与正文排版标签
  'p',
  'span',
  'a',
  'b',
  'i',
  'u',
  's',
  'em',
  'strong',
  'mark',
  'small',
  'sub',
  'sup',
  'font',
  'ruby',
  'rt',
  'rp',
  'q',
  'cite',
  'abbr',
  'del',
  'ins',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'center',
  'big',
  'tt',
  'var',
  'kbd',
  'samp',
]);

const HTML_VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const PASSTHROUGH_BRACKET_TAGS: ReadonlySet<string> = new Set([
  'content',
  'story',
  'main',
  'body',
  'text',
  'prose',
  '正文',
  '剧情',
  '故事',
  '内容',
  'b',
  'i',
  'u',
  's',
  'color',
  'size',
  'url',
  'quote',
]);

interface ProtectedBlockSpan {
  openLine: number;
  closeLine: number;
}

function lineIndexAtOffset(lines: SourceLineRange[], offset: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const line = lines[mid];
    if (offset < line.start) hi = mid - 1;
    else if (offset > line.end) lo = mid + 1;
    else return mid;
  }
  return Math.max(0, Math.min(lines.length - 1, lo));
}

/**
 * 扫描正文中所有跨行闭合的「前端美化/功能组件块」区间：
 * - 成对非白名单尖括号标签（如 `<chat>...</chat>`、`<phone>...</phone>`、`<details>...</details>`、`<div>...</div>`、`<table>...</table>`）；
 * - 成对非白名单方括号块（如 `[chat]...[/chat]`、`[status]...[/status]`）；
 * - 成对 Markdown 代码围栏（```` ```...``` ````）。
 *
 * 严格使用就近开标签栈匹配，仅对真正闭合且跨行（`closeLine > openLine`）的块生效；
 * 落单开标签绝不误触发，`<think>` 与 HTML 注释内的伪标签先原地遮蔽不干扰配对。
 */
function collectProtectedMarkupBlocks(source: string): ProtectedBlockSpan[] {
  const lines = sourceLineRanges(source);
  if (lines.length <= 1) return [];

  const blocks: ProtectedBlockSpan[] = [];

  // 先遮蔽 <think> 与 HTML 注释，避免思维链里的示例开标签与正文闭合标签错误配对
  const hiddenRanges: RemovalRange[] = [
    ...rangesForRegex(source, RE_THINK_BLOCK),
    ...rangesForRegex(source, /<!--[\s\S]+?-->/g),
  ];
  const scanSource = maskedSource(source, hiddenRanges);

  // 1. 扫描 Markdown 代码围栏 ``` ... ```
  let fenceOpenLine = -1;
  for (const line of lines) {
    const text = scanSource.slice(line.start, line.end);
    if (/^[ \t]*```/.test(text)) {
      if (fenceOpenLine < 0) {
        fenceOpenLine = line.index;
      } else {
        if (line.index > fenceOpenLine) {
          blocks.push({ openLine: fenceOpenLine, closeLine: line.index });
        }
        fenceOpenLine = -1;
      }
    }
  }

  // 2. 扫描成对尖括号美化块 <tag>...</tag>
  const angleStacks = new Map<string, number[]>();
  const angleRe = /<(\/?)([a-zA-Z\u4e00-\u9fff_][\w\u4e00-\u9fff:-]*)(?=[\s/>])[^>]*?(\/?)>/g;
  for (let m = angleRe.exec(scanSource); m; m = angleRe.exec(scanSource)) {
    const isClose = m[1] === '/';
    const name = m[2].toLowerCase();
    const isSelfClose = !isClose && m[3] === '/';
    if (isSelfClose || HTML_VOID_TAGS.has(name) || PASSTHROUGH_ANGLE_TAGS.has(name)) continue;

    const lineIdx = lineIndexAtOffset(lines, m.index);
    const stack = angleStacks.get(name);
    if (isClose) {
      if (stack && stack.length > 0) {
        const openLine = stack.pop()!;
        if (lineIdx > openLine) {
          blocks.push({ openLine, closeLine: lineIdx });
        }
      }
    } else if (stack) {
      stack.push(lineIdx);
    } else {
      angleStacks.set(name, [lineIdx]);
    }
  }

  // 3. 扫描成对方括号美化块 [tag]...[/tag]（仅当真正出现 [/tag] 闭合时才配对，绝不误伤普通 [标题] 行）
  const bracketStacks = new Map<string, number[]>();
  const bracketRe = /\[(\/?)([a-zA-Z\u4e00-\u9fff_][\w\u4e00-\u9fff:-]*)(?=[\s/\]=])[^\]]*?(\/?)\]/g;
  for (let m = bracketRe.exec(scanSource); m; m = bracketRe.exec(scanSource)) {
    const isClose = m[1] === '/';
    const name = m[2].toLowerCase();
    const isSelfClose = !isClose && m[3] === '/';
    if (isSelfClose || PASSTHROUGH_BRACKET_TAGS.has(name)) continue;

    const lineIdx = lineIndexAtOffset(lines, m.index);
    const stack = bracketStacks.get(name);
    if (isClose) {
      if (stack && stack.length > 0) {
        const openLine = stack.pop()!;
        if (lineIdx > openLine) {
          blocks.push({ openLine, closeLine: lineIdx });
        }
      }
    } else if (stack) {
      stack.push(lineIdx);
    } else {
      bracketStacks.set(name, [lineIdx]);
    }
  }

  return blocks;
}

/**
 * 计算对给定原文 `source` 而言的安全插入物理行号：
 * 若目标行 `sourceLine` 落在成对前端美化标签块（如 `<chat>...</chat>`、`<div>...</div>`、
 * `[chat]...[/chat]` 或代码块）内部，自动向外逃逸至最外层闭合标签所在行的行尾，
 * 避免 `<bbi_image>` 被前端美化正则吞噬、包裹或破坏聊天界面/卡片布局，同时完整保留
 * 模型对美化块内部剧情对话的可见性。
 */
export function resolveSafeInsertLine(source: string, sourceLine: number): number {
  const lines = sourceLineRanges(source);
  if (!lines.length) return 0;
  let cur = Math.max(0, Math.min(lines.length - 1, Math.floor(sourceLine)));
  const blocks = collectProtectedMarkupBlocks(source);
  if (!blocks.length) return cur;

  for (let guard = 0; guard <= blocks.length; guard += 1) {
    let escapedTo = cur;
    for (const block of blocks) {
      if (block.openLine <= cur && cur < block.closeLine && block.closeLine > escapedTo) {
        escapedTo = block.closeLine;
      }
    }
    if (escapedTo === cur) break;
    cur = escapedTo;
  }
  return cur;
}
