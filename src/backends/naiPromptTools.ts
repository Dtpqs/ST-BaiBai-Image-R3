/**
 * NovelAI 4.5 / V5 提示词微调、5×5 角色位置网格坐标与清洗纯函数工具。
 * 全部无副作用，供绘台与提示词编辑弹窗共用。
 */

export interface CharPositionCenter {
  x: number;
  y: number;
}

export const CHAR_POS_COLS = ['A', 'B', 'C', 'D', 'E'] as const;
export const CHAR_POS_ROWS = [1, 2, 3, 4, 5] as const;
export const CHAR_POS_STEPS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;

export type CharPosCol = (typeof CHAR_POS_COLS)[number];
export type CharPosRow = (typeof CHAR_POS_ROWS)[number];

/** 将 5×5 网格行列（0~4）转换为 NAI 官方 centers 归一化坐标。 */
export function gridIndexToCenter(colIdx: number, rowIdx: number): CharPositionCenter {
  const c = Math.max(0, Math.min(4, Math.round(colIdx)));
  const r = Math.max(0, Math.min(4, Math.round(rowIdx)));
  return { x: CHAR_POS_STEPS[c], y: CHAR_POS_STEPS[r] };
}

/** 将标签如 "C3" / "A1" 转为 centers 坐标；非法或 "AI" 返回 null。 */
export function gridLabelToCenter(label: string): CharPositionCenter | null {
  const m = label.trim().toUpperCase().match(/^([A-E])([1-5])$/);
  if (!m) return null;
  const colIdx = CHAR_POS_COLS.indexOf(m[1] as CharPosCol);
  const rowIdx = Number(m[2]) - 1;
  return gridIndexToCenter(colIdx, rowIdx);
}

/** 校验并归一化单个坐标点；无效返回 null。 */
export function normalizeCharCenter(raw: unknown): CharPositionCenter | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const x = typeof obj.x === 'number' ? obj.x : Number.NaN;
  const y = typeof obj.y === 'number' ? obj.y : Number.NaN;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    x: Math.round(Math.min(1, Math.max(0, x)) * 100) / 100,
    y: Math.round(Math.min(1, Math.max(0, y)) * 100) / 100,
  };
}

/** 将 centers 坐标吸附到最近的 5×5 网格索引与可读标签（如 C3）；null 返回 null。 */
export function centerToGridCell(
  center: CharPositionCenter | null | undefined,
): { colIdx: number; rowIdx: number; label: string } | null {
  if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return null;
  let colIdx = 0;
  let bestDx = Infinity;
  for (let i = 0; i < CHAR_POS_STEPS.length; i += 1) {
    const dx = Math.abs(center.x - CHAR_POS_STEPS[i]);
    if (dx < bestDx) {
      bestDx = dx;
      colIdx = i;
    }
  }
  let rowIdx = 0;
  let bestDy = Infinity;
  for (let i = 0; i < CHAR_POS_STEPS.length; i += 1) {
    const dy = Math.abs(center.y - CHAR_POS_STEPS[i]);
    if (dy < bestDy) {
      bestDy = dy;
      rowIdx = i;
    }
  }
  return {
    colIdx,
    rowIdx,
    label: `${CHAR_POS_COLS[colIdx]}${CHAR_POS_ROWS[rowIdx]}`,
  };
}

export function centerToGridLabel(center: CharPositionCenter | null | undefined): string {
  return centerToGridCell(center)?.label ?? 'AI';
}

/** 将自由坐标吸附到最近的 5×5 网格中心（供 V4.5 等不支持自由浮点坐标的模型发送前量化）。 */
export function snapCenterToGrid(
  center: CharPositionCenter | null | undefined,
): CharPositionCenter | null {
  const cell = centerToGridCell(center);
  return cell ? gridIndexToCenter(cell.colIdx, cell.rowIdx) : null;
}

/**
 * 将多个正面提示词分区（主体 + 分区 1..N）按行序合并为单条正向提示词：
 * - 自动剥离各分区首尾空白与首尾多余中英文逗号，避免出现 `a, , b`；
 * - 忽略空分区，保留每个分区内部原有的权重块与书写顺序。
 */
export function joinPromptSections(sections: readonly string[]): string {
  const parts: string[] = [];
  for (const raw of sections) {
    const cleaned = String(raw ?? '')
      .trim()
      .replace(/^[,，\s]+|[,，\s]+$/g, '')
      .trim();
    if (cleaned) parts.push(cleaned);
  }
  return parts.join(', ');
}

/* ==================== NAI 4.5 / V5 快捷权重语法条 ==================== */

export interface WeightAdjustResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

const MIN_WEIGHT = 0.1;
const MAX_WEIGHT = 3.0;
const WEIGHT_BLOCK_RE = /^(-?\d+(?:\.\d+)?)::([\s\S]*?)::$/;

function formatWeightNumber(w: number): string {
  const clamped = Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, Math.round(w * 100) / 100));
  return String(clamped);
}

/**
 * 扩展无选区光标到当前逗号分隔的单个词条（自动跳过外围空白）。
 * 若本来有选区，仅做首尾空白修剪；如果选区刚好落在 `w::...::` 内层文本上，自动扩展到完整权重块。
 */
function resolveTargetRange(
  text: string,
  selStart: number,
  selEnd: number,
): { start: number; end: number } | null {
  const len = text.length;
  let start = Math.max(0, Math.min(len, Math.min(selStart, selEnd)));
  let end = Math.max(0, Math.min(len, Math.max(selStart, selEnd)));

  if (start === end) {
    // 找光标所在逗号/换行分段的完整 token
    let left = start;
    while (left > 0 && text[left - 1] !== ',' && text[left - 1] !== '，' && text[left - 1] !== '\n') {
      left -= 1;
    }
    let right = end;
    while (right < len && text[right] !== ',' && text[right] !== '，' && text[right] !== '\n') {
      right += 1;
    }
    start = left;
    end = right;
  }

  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  if (start >= end) return null;

  // 若选中的正好是 `1.2::foo::` 的内部 `foo`，自动吸附到整个 `1.2::foo::`
  if (text.slice(end, end + 2) === '::') {
    const before = text.slice(0, start);
    const m = before.match(/(-?\d+(?:\.\d+)?)::$/);
    if (m) {
      start -= m[0].length;
      end += 2;
    }
  }
  return { start, end };
}

/**
 * 对当前选中（或光标所在）的提示词片段应用 NAI 4.5 / V5 权重增减（`w::tag::`）。
 * - 权重回到 `1`（误差 < 0.005）时自动剥离 `1::...::` 还原为纯词条；
 * - 支持将旧式 `{tag}` / `[tag]` 直接转换为现代权重语法再增减。
 */
export function adjustNaiWeight(
  text: string,
  selStart: number,
  selEnd: number,
  delta: number,
): WeightAdjustResult {
  const range = resolveTargetRange(text, selStart, selEnd);
  if (!range) {
    return { text, selectionStart: selStart, selectionEnd: selEnd };
  }

  const rawSegment = text.slice(range.start, range.end);
  let inner = rawSegment;
  let currentWeight = 1;

  const blockMatch = rawSegment.match(WEIGHT_BLOCK_RE);
  if (blockMatch) {
    const parsed = Number.parseFloat(blockMatch[1]);
    if (Number.isFinite(parsed)) {
      currentWeight = parsed;
      inner = blockMatch[2].trim();
    }
  } else {
    // 兼容旧式单层/多层 `{tag}` 或 `[tag]`
    let curly = 0;
    let square = 0;
    let candidate = rawSegment;
    while (candidate.startsWith('{') && candidate.endsWith('}') && candidate.length > 2) {
      curly += 1;
      candidate = candidate.slice(1, -1);
    }
    while (curly === 0 && candidate.startsWith('[') && candidate.endsWith(']') && candidate.length > 2) {
      square += 1;
      candidate = candidate.slice(1, -1);
    }
    if (curly > 0) {
      currentWeight = Math.round(Math.pow(1.05, curly) * 100) / 100;
      inner = candidate.trim();
    } else if (square > 0) {
      currentWeight = Math.round(Math.pow(0.95, square) * 100) / 100;
      inner = candidate.trim();
    }
  }

  if (!inner) {
    return { text, selectionStart: selStart, selectionEnd: selEnd };
  }

  const nextWeight = Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, Math.round((currentWeight + delta) * 100) / 100));
  const replacement = Math.abs(nextWeight - 1) < 0.005 ? inner : `${formatWeightNumber(nextWeight)}::${inner}::`;
  const nextText = text.slice(0, range.start) + replacement + text.slice(range.end);
  return {
    text: nextText,
    selectionStart: range.start,
    selectionEnd: range.start + replacement.length,
  };
}

/**
 * 整理 NAI 提示词：统一中文逗号、清理首尾/连续逗号与多余空格、按大小写不敏感去重，
 * 同时保留 `w::a, b::` 内部逗号不被误拆。
 */
export function tidyNaiPrompt(text: string): string {
  const normalized = text.replace(/，/g, ',').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  const tokens: string[] = [];
  let buf = '';
  let inWeightBlock = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === ':' && normalized[i + 1] === ':') {
      buf += '::';
      i += 1;
      inWeightBlock = !inWeightBlock;
      continue;
    }
    if ((ch === ',' || ch === '\n') && !inWeightBlock) {
      const cleaned = buf.replace(/\s+/g, ' ').trim();
      if (cleaned) tokens.push(cleaned);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.replace(/\s+/g, ' ').trim();
  if (tail) tokens.push(tail);

  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const tok of tokens) {
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(tok);
  }
  return deduped.join(', ');
}
