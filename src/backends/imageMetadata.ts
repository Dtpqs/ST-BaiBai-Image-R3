import { gunzipSync, unzlibSync } from 'fflate';
import { readJpegExif, readWebpContainerChunks } from '@/backends/jpegExif';
import { NAI_NOISE_SCHEDULES, NAI_SAMPLERS } from '@/backends/nai';
import { normalizeCharCenter, type CharPositionCenter } from '@/backends/naiPromptTools';
import type { NaiBoundParams, NaiModel } from '@/state/settings';

/**
 * 纯浏览器端原图二进制元数据解析引擎（支持 PNG 文本块/隐写、JPEG/WebP EXIF/XMP 与 fflate 同步解压）。
 *
 * 支持：
 * 1. PNG `tEXt` / `zTXt` / `iTXt` 块（`Comment`, `Description`, `Source`, `Software`, `parameters`）；
 * 2. NovelAI V4 / V4.5 / V5 Alpha 通道 LSB 隐写（`stealth_pngcomp` / `stealth_pnginfo`），
 *    采用「从左边缘按需分列读取像素」+ 处理完立即释放 ImageBitmap / 1×1 清画布策略，严防手机 WebView 爆内存强退；
 * 3. WebP RIFF `EXIF` / `XMP` 块 + 无损透明通道隐写；
 * 4. JPEG APP1 `EXIF` (`UserComment` / `ImageDescription`) + `XMP`（含本插件「压缩后保留生图元数据」导出的 JPG）；
 * 5. A1111 / WebUI / ComfyUI `parameters` 文本兼容解析。
 *
 * 口径严格遵守约定：
 * - 按官方原格式提取正向 `base_caption`/`prompt` 与负向 `uc`/`negative_prompt`，不做主观乱切；
 * - 无法识别的模型或采样参数直接跳过不填；
 * - 提取出的 `boundParams.seed` 恒为 `0`（不锁死随机种子），原图真实种子单独放入 `sourceSeed` 仅供展示留存。
 */

const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 36_000_000;

const latin1Decoder = new TextDecoder('iso-8859-1');
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const VALID_SAMPLERS = new Set(NAI_SAMPLERS.map(s => s.value));
const VALID_NOISE_SCHEDULES = new Set(NAI_NOISE_SCHEDULES.map(n => n.value));

export interface ExtractedStudioCharacter {
  prompt: string;
  uc: string;
  center: CharPositionCenter | null;
}

export interface ExtractedArtistCandidate {
  /** 默认名称：优先取原图内记录的画师串名（如本插件 EXIF 快照），否则取原文件名去后缀 */
  defaultName: string;
  /** 官方正向提示词（NAI base_caption / prompt / A1111 正向） */
  prompt: string;
  /** 正面质量词（仅当元数据明确单独记录时填入，否则留空不乱切） */
  quality: string;
  /** 负面提示词（uc / negative_prompt） */
  negative: string;
  /** 原图参考种子（纯文本留存，不参与生图） */
  sourceSeed: string;
  /** 可识别的采样与画幅参数（无法识别的项跳过；全部无法识别则为 undefined；seed 恒为 0） */
  boundParams?: Partial<NaiBoundParams>;
  /** 原图内提取到的 V4/V4.5/V5 多角色提示与坐标/UC（供绘台拖图反推整套配方） */
  characters?: ExtractedStudioCharacter[];
  /** 原图尺寸（如有） */
  width?: number;
  height?: number;
  /** 简要解析来源说明（如 "PNG Comment" / "Alpha 隐写" / "JPG EXIF"） */
  sourceLabel: string;
  /** 是否成功提取到提示词 */
  hasPrompt: boolean;
  /** 警告或未识别原因 */
  warning: string;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return !!val && typeof val === 'object' && !Array.isArray(val);
}

function asText(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'bigint') return String(val);
  return '';
}

function stripFileExt(filename: string): string {
  return filename.replace(/\.[^./\\]+$/, '').trim();
}

/** 识别 PNG 二进制中的 tEXt / zTXt / iTXt 文本块（仅遍历头部与块头，跳过 IDAT 像素体零拷贝）。 */
export function parsePngTextChunksFromBytes(bytes: Uint8Array): {
  metadata: Record<string, string>;
  warnings: string[];
} {
  const metadata: Record<string, string> = {};
  const warnings: string[] = [];
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.byteLength < 8 || !sig.every((v, i) => bytes[i] === v)) {
    return { metadata, warnings: ['不是有效的 PNG 文件'] };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let totalText = 0;

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    if (length > 0x7fffffff || offset + 12 + length > bytes.byteLength) {
      warnings.push('PNG 数据块截断');
      break;
    }
    const type = latin1Decoder.decode(bytes.subarray(offset + 4, offset + 8));
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      totalText += length;
      if (totalText <= MAX_METADATA_BYTES) {
        const chunk = bytes.subarray(offset + 8, offset + 8 + length);
        try {
          const zero = chunk.indexOf(0);
          if (zero > 0) {
            const key = latin1Decoder.decode(chunk.subarray(0, zero));
            let value = '';
            if (type === 'tEXt') {
              value = utf8Decoder.decode(chunk.subarray(zero + 1));
            } else if (type === 'zTXt') {
              if (chunk[zero + 1] === 0) {
                const inflated = unzlibSync(chunk.subarray(zero + 2));
                value = utf8Decoder.decode(inflated);
              }
            } else {
              const compressed = chunk[zero + 1];
              const method = chunk[zero + 2];
              const langEnd = chunk.indexOf(0, zero + 3);
              const transEnd = langEnd >= 0 ? chunk.indexOf(0, langEnd + 1) : -1;
              if (transEnd >= 0 && (compressed === 0 || (compressed === 1 && method === 0))) {
                const payload = chunk.subarray(transEnd + 1);
                const rawBytes = compressed === 1 ? unzlibSync(payload) : payload;
                value = utf8Decoder.decode(rawBytes);
              }
            }
            if (key && !(key in metadata)) {
              metadata[key] = value;
            }
          }
        } catch (err) {
          warnings.push(`${type} 解压失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    offset += 12 + length;
    if (type === 'IEND') break;
  }

  return { metadata, warnings };
}

export interface DecodedDrawable {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

/** 解码图片用于隐写扫描或缩略图绘制（优先 createImageBitmap 禁用色彩空间转换保证隐写最低位不被篡改）。 */
export async function decodeImageForParse(blob: Blob): Promise<DecodedDrawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close();
          } catch {
            /* ignore */
          }
        },
      };
    } catch {
      /* 回退 HTMLImageElement */
    }
  }

  return await new Promise<DecodedDrawable>((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => {
          img.src = '';
        },
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('浏览器无法解码此图片'));
    };
    img.src = url;
  });
}

/**
 * 从 RGBA 像素数组（按宽度 `columns` × 高度 `height` 排列）解码 NovelAI Alpha LSB 隐写。
 * 抽成纯字节函数，既供 Canvas 分列读取调用，又可在纯 Node 单测中直接验证列优先位序解码！
 */
export function decodeStealthFromRgbaColumns(
  getPixelsForColumns: (colCount: number) => { pixels: Uint8ClampedArray | Uint8Array; columns: number },
  width: number,
  height: number,
): Record<string, unknown> | null {
  const total = width * height;
  if (!total || total > MAX_IMAGE_PIXELS) return null;
  const magicLength = 15;
  if (total < magicLength * 8 + 32) return null;

  let currentPixels: Uint8ClampedArray | Uint8Array | null = null;
  let columns = 0;

  const ensureCols = (need: number) => {
    if (need <= columns && currentPixels) return;
    const nextCount = Math.min(width, Math.max(need, Math.min(width, 64)));
    const fetched = getPixelsForColumns(nextCount);
    currentPixels = fetched.pixels;
    columns = fetched.columns;
  };

  const byteAt = (bitOffset: number): number => {
    if (bitOffset + 8 > total) throw new Error('隐写数据截断');
    const need = Math.floor((bitOffset + 7) / height) + 1;
    if (need > columns || !currentPixels) ensureCols(need);
    const data = currentPixels!;
    let value = 0;
    for (let bit = 0; bit < 8; bit++) {
      const p = bitOffset + bit;
      const x = Math.floor(p / height);
      const y = p % height;
      value = (value << 1) | (data[(y * columns + x) * 4 + 3] & 1);
    }
    return value;
  };

  try {
    const first = getPixelsForColumns(Math.min(width, 2));
    currentPixels = first.pixels;
    columns = first.columns;

    let magic = '';
    for (let i = 0; i < magicLength; i++) {
      magic += String.fromCharCode(byteAt(i * 8));
    }
    if (magic !== 'stealth_pngcomp' && magic !== 'stealth_pnginfo') return null;

    let offset = magicLength * 8;
    const bitLength =
      byteAt(offset) * 16777216 +
      byteAt(offset + 8) * 65536 +
      byteAt(offset + 16) * 256 +
      byteAt(offset + 24);
    offset += 32;
    if (!bitLength || bitLength % 8 !== 0 || bitLength > total - offset || bitLength / 8 > MAX_METADATA_BYTES) {
      return null;
    }

    ensureCols(Math.floor((offset + bitLength - 1) / height) + 1);
    let payload: Uint8Array = new Uint8Array(bitLength / 8);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = byteAt(offset + i * 8);
    }
    if (magic === 'stealth_pngcomp') {
      payload = gunzipSync(payload);
    }
    const parsed = JSON.parse(utf8Decoder.decode(payload)) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    currentPixels = null;
  }
}

/**
 * 读取 NovelAI Alpha 通道 LSB 隐写（`stealth_pngcomp` / `stealth_pnginfo`）。
 * 采用按列增量读取策略：先只画最左窄条验魔数与长度，非隐写图瞬间退出，绝不整图 getImageData 爆内存。
 */
export function readStealthFromDrawable(decoded: DecodedDrawable): Record<string, unknown> | null {
  if (typeof document === 'undefined') return null;
  const { width, height, source } = decoded;
  const total = width * height;
  if (!total || total > MAX_IMAGE_PIXELS) return null;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  try {
    return decodeStealthFromRgbaColumns(
      colCount => {
        const clamped = Math.min(width, Math.max(1, colCount));
        canvas.width = clamped;
        canvas.height = height;
        ctx.clearRect(0, 0, clamped, height);
        ctx.drawImage(source, 0, 0, clamped, height, 0, 0, clamped, height);
        return {
          pixels: ctx.getImageData(0, 0, clamped, height).data,
          columns: clamped,
        };
      },
      width,
      height,
    );
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

/** 将原图 Source / 模型字符串映射为 R3 支持的 NaiModel（无法识别返回 undefined，绝不瞎猜）。 */
export function mapSourceToNaiModel(sourceText: string, explicitModel = ''): NaiModel | undefined {
  const exact = explicitModel.trim().toLowerCase();
  if (
    exact === 'nai-diffusion-5-full' ||
    exact === 'nai-diffusion-5-full-medium' ||
    exact === 'nai-diffusion-5-curated' ||
    exact === 'nai-diffusion-4-5-full' ||
    exact === 'nai-diffusion-4-5-curated'
  ) {
    return exact;
  }

  const s = `${sourceText} ${explicitModel}`.toLowerCase();
  if (!s.trim()) return undefined;

  if (s.includes('v5') || s.includes('diffusion 5') || s.includes('nai-diffusion-5')) {
    if (s.includes('curated')) return 'nai-diffusion-5-curated';
    if (s.includes('medium')) return 'nai-diffusion-5-full-medium';
    return 'nai-diffusion-5-full';
  }
  if (s.includes('v4.5') || s.includes('4.5') || s.includes('4-5') || s.includes('4bde2a90') || s.includes('c02d4f98')) {
    if (s.includes('curated') || s.includes('c02d4f98')) return 'nai-diffusion-4-5-curated';
    return 'nai-diffusion-4-5-full';
  }
  return undefined;
}

/**
 * 判断纯文本字符串是否具备 A1111 / WebUI / ComfyUI 生图参数特征：
 * 严防手机/电脑普通截图的 EXIF 备注（如 `Screenshot`、`oplus_8388608`、`Exif_JPEG_420` 等）被误当成生图提示词。
 */
export function looksLikeA1111Parameters(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/(?:^|\r?\n)\s*Negative prompt\s*:/i.test(trimmed)) return true;
  const hasSteps = /(?:^|\r?\n|,)\s*Steps\s*:\s*\d+/i.test(trimmed);
  const hasSecondaryParam =
    /\b(?:Sampler|CFG scale|Seed|Size|Model|Model hash|Schedule type|Denoising strength|Clip skip|Version)\s*:/i.test(
      trimmed,
    );
  if (hasSteps && hasSecondaryParam) return true;
  let strongHits = 0;
  if (/\bCFG scale\s*:\s*[\d.]+/i.test(trimmed)) strongHits += 1;
  if (/\bSeed\s*:\s*\d+/i.test(trimmed)) strongHits += 1;
  if (/\bSampler\s*:\s*[^\r\n,]+/i.test(trimmed)) strongHits += 1;
  if (/\bModel hash\s*:\s*[0-9a-f]{6,}/i.test(trimmed)) strongHits += 1;
  if (/\bSize\s*:\s*\d+\s*[x×]\s*\d+/i.test(trimmed)) strongHits += 1;
  if (/\bDenoising strength\s*:\s*[\d.]+/i.test(trimmed)) strongHits += 1;
  if (/\bClip skip\s*:\s*\d+/i.test(trimmed)) strongHits += 1;
  return strongHits >= 2;
}

/** 解析 A1111 / WebUI / Comfy 常见的 `parameters` 多行文本。 */
export function parseA1111Parameters(raw: string): {
  prompt: string;
  negative: string;
  seed: string;
  steps?: number;
  cfg?: number;
  width?: number;
  height?: number;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const paramIdx = trimmed.search(/\nSteps:\s*\d+/i);
  const body = paramIdx >= 0 ? trimmed.slice(0, paramIdx) : trimmed;
  const tail = paramIdx >= 0 ? trimmed.slice(paramIdx + 1) : '';
  const negIdx = body.indexOf('\nNegative prompt:');
  const prompt = (negIdx >= 0 ? body.slice(0, negIdx) : body).trim();
  const negative = negIdx >= 0 ? body.slice(negIdx + '\nNegative prompt:'.length).trim() : '';

  let seed = '';
  let steps: number | undefined;
  let cfg: number | undefined;
  let width: number | undefined;
  let height: number | undefined;

  if (tail) {
    const seedMatch = tail.match(/\bSeed:\s*(\d+)/i);
    if (seedMatch) seed = seedMatch[1];
    const stepsMatch = tail.match(/\bSteps:\s*(\d+)/i);
    if (stepsMatch) steps = Number(stepsMatch[1]);
    const cfgMatch = tail.match(/\bCFG scale:\s*([\d.]+)/i);
    if (cfgMatch) cfg = Number(cfgMatch[1]);
    const sizeMatch = tail.match(/\bSize:\s*(\d+)\s*[x×]\s*(\d+)/i);
    if (sizeMatch) {
      width = Number(sizeMatch[1]);
      height = Number(sizeMatch[2]);
    }
  }

  return { prompt, negative, seed, steps, cfg, width, height };
}

function buildPartialBoundParams(raw: {
  model?: NaiModel;
  sampler?: string;
  steps?: unknown;
  scale?: unknown;
  cfgRescale?: unknown;
  noiseSchedule?: string;
  varietyBoost?: unknown;
  width?: unknown;
  height?: unknown;
}): Partial<NaiBoundParams> | undefined {
  const out: Partial<NaiBoundParams> = {};
  if (raw.model) out.model = raw.model;
  if (raw.sampler && VALID_SAMPLERS.has(raw.sampler)) out.sampler = raw.sampler;
  const steps = Number(raw.steps);
  if (Number.isFinite(steps) && steps >= 1 && steps <= 60) out.steps = Math.round(steps);
  const scale = Number(raw.scale);
  if (Number.isFinite(scale) && scale >= 0 && scale <= 30) out.scale = Math.round(scale * 100) / 100;
  const rescale = Number(raw.cfgRescale);
  if (raw.cfgRescale !== undefined && raw.cfgRescale !== '' && Number.isFinite(rescale) && rescale >= 0 && rescale <= 1) {
    out.cfgRescale = Math.round(rescale * 100) / 100;
  }
  if (raw.noiseSchedule && VALID_NOISE_SCHEDULES.has(raw.noiseSchedule)) {
    out.noiseSchedule = raw.noiseSchedule;
  }
  if (typeof raw.varietyBoost === 'boolean') {
    out.varietyBoost = raw.varietyBoost;
  }

  const w = Number(raw.width);
  const h = Number(raw.height);
  if (
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w >= 256 &&
    h >= 256 &&
    w <= 2048 &&
    h <= 2048 &&
    w % 64 === 0 &&
    h % 64 === 0
  ) {
    if (w < h) {
      out.portraitSize = `${w}×${h}`;
      out.landscapeSize = `${h}×${w}`;
    } else if (w > h) {
      out.landscapeSize = `${w}×${h}`;
      out.portraitSize = `${h}×${w}`;
    } else {
      out.portraitSize = `${w}×${h}`;
      out.landscapeSize = `${w}×${h}`;
    }
  }

  if (!Object.keys(out).length) return undefined;
  // 铁律：绝不把原图的单张种子锁进生图参数，固定为 0（随机），原图种子由 sourceSeed 独立展示留存
  out.seed = 0;
  return out;
}

/**
 * 将顶层元数据键值对象（来自 PNG 文本块、隐写 JSON 或 EXIF JSON/文本）归一映射为画师串候选。
 */
export function extractCandidateFromRawMetadata(
  meta: Record<string, unknown>,
  fileName: string,
  sourceLabel: string,
): ExtractedArtistCandidate {
  const fallbackName = stripFileExt(fileName) || '导入画师串';

  // 1. 若是柏宝绘自身「压缩后仍保留生图元数据」写入的结构化 JSON 快照
  if (meta.format === 'bbi-exif-meta' && isPlainObject(meta)) {
    const artistObj = isPlainObject(meta.artist) ? meta.artist : null;
    const artistPrompt = artistObj ? asText(artistObj.prompt) : '';
    const artistName = artistObj ? asText(artistObj.name) : '';
    const paramsObj = isPlainObject(meta.params) ? meta.params : {};
    const prompt = artistPrompt || asText(meta.positive);
    const quality = artistPrompt ? asText(paramsObj.quality) : '';
    const negative = asText(meta.negative);
    const sourceSeed = asText(meta.seed);
    const boundParams = buildPartialBoundParams({
      model: mapSourceToNaiModel('', asText(meta.model)),
      sampler: asText(paramsObj.sampler),
      steps: paramsObj.steps,
      scale: paramsObj.cfg,
      cfgRescale: paramsObj.cfgRescale,
      noiseSchedule: asText(paramsObj.noiseSchedule),
      varietyBoost: paramsObj.varietyBoost,
      width: meta.width,
      height: meta.height,
    });
    return {
      defaultName: artistName || fallbackName,
      prompt,
      quality,
      negative,
      sourceSeed,
      boundParams,
      sourceLabel,
      hasPrompt: !!(prompt || negative),
      warning: prompt || negative ? '' : '未发现可提取的提示词',
    };
  }

  // 2. NAI 官方标准格式（顶层 Comment JSON + Description / Source，或隐写直接解出的顶层含 Comment）
  let commentObj: Record<string, unknown> = {};
  if (typeof meta.Comment === 'string' && meta.Comment.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(meta.Comment) as unknown;
      if (isPlainObject(parsed)) commentObj = parsed;
    } catch {
      /* ignore */
    }
  } else if (isPlainObject(meta.Comment)) {
    commentObj = meta.Comment;
  } else if ('prompt' in meta || 'v4_prompt' in meta || 'uc' in meta) {
    commentObj = meta;
  }

  const v4Pos =
    isPlainObject(commentObj.v4_prompt) && isPlainObject(commentObj.v4_prompt.caption)
      ? commentObj.v4_prompt.caption
      : {};
  const v4Neg =
    isPlainObject(commentObj.v4_negative_prompt) && isPlainObject(commentObj.v4_negative_prompt.caption)
      ? commentObj.v4_negative_prompt.caption
      : {};

  // 按官方格式原样读取：优先 base_caption / prompt；meta.Description 仅在确认来自 AI 生图来源（含 Comment JSON 或 NAI/SD 标识）时采信，防普通截图备注误报
  const aiOriginHint = `${asText(meta.Software)} ${asText(meta.Source)} ${asText(meta.Title)}`;
  const allowDescriptionFallback =
    Object.keys(commentObj).length > 0 ||
    /novelai|stable\s*diffusion|ai\s*generated/i.test(aiOriginHint);
  let prompt = asText(
    v4Pos.base_caption ||
      commentObj.prompt ||
      (allowDescriptionFallback ? meta.Description : '') ||
      meta.prompt,
  );
  let negative = asText(commentObj.uc || commentObj.negative_prompt || v4Neg.base_caption || meta.negative_prompt);
  let sourceSeed = commentObj.seed !== undefined && commentObj.seed !== null ? asText(commentObj.seed) : '';

  let boundParams = buildPartialBoundParams({
    model: mapSourceToNaiModel(asText(meta.Source), asText(commentObj.model || meta.model)),
    sampler: asText(commentObj.sampler),
    steps: commentObj.steps,
    scale: commentObj.scale,
    cfgRescale: commentObj.cfg_rescale,
    noiseSchedule: asText(commentObj.noise_schedule),
    varietyBoost:
      commentObj.skip_cfg_above_sigma !== undefined && commentObj.skip_cfg_above_sigma !== null
        ? Boolean(commentObj.skip_cfg_above_sigma)
        : undefined,
    width: commentObj.width,
    height: commentObj.height,
  });

  // 3. 兼容 A1111 / WebUI / EXIF 纯文本 parameters（严格校验参数特征，避免普通设备备注误报）
  if (!prompt && typeof meta.parameters === 'string' && looksLikeA1111Parameters(meta.parameters)) {
    const a1111 = parseA1111Parameters(meta.parameters);
    if (a1111) {
      prompt = a1111.prompt;
      if (!negative) negative = a1111.negative;
      if (!sourceSeed) sourceSeed = a1111.seed;
      if (!boundParams) {
        boundParams = buildPartialBoundParams({
          steps: a1111.steps,
          scale: a1111.cfg,
          width: a1111.width,
          height: a1111.height,
        });
      }
    }
  }

  const useCoords =
    isPlainObject(commentObj.v4_prompt) && commentObj.v4_prompt.use_coords === true;
  const rawPosChars = Array.isArray(v4Pos.char_captions) ? v4Pos.char_captions : [];
  const rawNegChars = Array.isArray(v4Neg.char_captions) ? v4Neg.char_captions : [];
  const characters: ExtractedStudioCharacter[] = [];
  for (let i = 0; i < rawPosChars.length; i += 1) {
    const posItem = rawPosChars[i];
    if (!isPlainObject(posItem)) continue;
    const charPrompt = asText(posItem.char_caption);
    if (!charPrompt) continue;
    const negItem = isPlainObject(rawNegChars[i]) ? rawNegChars[i] : null;
    const charUc = negItem ? asText(negItem.char_caption) : '';
    let center: CharPositionCenter | null = null;
    if (useCoords && Array.isArray(posItem.centers) && posItem.centers.length > 0) {
      center = normalizeCharCenter(posItem.centers[0]);
    }
    characters.push({ prompt: charPrompt, uc: charUc, center });
  }

  const parsedWidth = Number(commentObj.width);
  const parsedHeight = Number(commentObj.height);

  const hasPrompt = !!(prompt || negative || characters.length);
  return {
    defaultName: fallbackName,
    prompt,
    quality: '',
    negative,
    sourceSeed,
    boundParams,
    ...(characters.length ? { characters } : {}),
    ...(Number.isFinite(parsedWidth) && parsedWidth > 0 ? { width: Math.round(parsedWidth) } : {}),
    ...(Number.isFinite(parsedHeight) && parsedHeight > 0 ? { height: Math.round(parsedHeight) } : {}),
    sourceLabel,
    hasPrompt,
    warning: hasPrompt ? '' : '未检测到内嵌提示词（可能已被社交软件压缩清除，可手动填写）',
  };
}

function parseExifStringIntoMeta(rawText: string): Record<string, unknown> {
  const t = rawText.trim();
  if (!t) return {};
  if (t.startsWith('{')) {
    try {
      const obj = JSON.parse(t) as unknown;
      if (isPlainObject(obj)) return obj;
    } catch {
      /* 按普通文本校验是否属于 A1111 参数 */
    }
  }
  if (looksLikeA1111Parameters(t)) {
    return { parameters: t };
  }
  return {};
}

/**
 * 解析单张图片二进制与可选已解码图像，提取画师串候选（不抛致命异常，损坏文件以 warning 返回）。
 */
export function parseImageMetadataFromBytes(
  bytes: Uint8Array,
  fileName: string,
  mimeType = '',
  getDecoded?: () => DecodedDrawable | null,
): ExtractedArtistCandidate {
  const lowerName = fileName.toLowerCase();
  const isPng =
    mimeType === 'image/png' ||
    lowerName.endsWith('.png') ||
    (bytes.byteLength >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71);
  const isJpeg =
    mimeType === 'image/jpeg' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff);
  const isWebp =
    mimeType === 'image/webp' ||
    lowerName.endsWith('.webp') ||
    (bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50);

  if (isPng) {
    const { metadata } = parsePngTextChunksFromBytes(bytes);
    if (metadata.Comment || metadata.Description || metadata.parameters) {
      const cand = extractCandidateFromRawMetadata(metadata, fileName, 'PNG 文本块');
      if (cand.hasPrompt) return cand;
    }
    const decoded = getDecoded?.() ?? null;
    if (decoded) {
      const stealth = readStealthFromDrawable(decoded);
      if (stealth) {
        return extractCandidateFromRawMetadata({ ...metadata, ...stealth }, fileName, 'Alpha 隐写');
      }
    }
    return extractCandidateFromRawMetadata({}, fileName, 'PNG');
  }

  if (isWebp) {
    const exif = readWebpContainerChunks(bytes);
    const rawStr = exif.userComment || exif.imageDescription || exif.xmpText;
    if (rawStr) {
      return extractCandidateFromRawMetadata(parseExifStringIntoMeta(rawStr), fileName, 'WebP EXIF/XMP');
    }
    const decoded = getDecoded?.() ?? null;
    if (decoded) {
      const stealth = readStealthFromDrawable(decoded);
      if (stealth) {
        return extractCandidateFromRawMetadata(stealth, fileName, 'WebP Alpha 隐写');
      }
    }
    return extractCandidateFromRawMetadata({}, fileName, 'WebP');
  }

  if (isJpeg) {
    const exif = readJpegExif(bytes);
    const rawStr = exif.userComment || exif.imageDescription || exif.xmpText;
    if (rawStr) {
      return extractCandidateFromRawMetadata(parseExifStringIntoMeta(rawStr), fileName, 'JPG EXIF');
    }
    return extractCandidateFromRawMetadata({}, fileName, 'JPG');
  }

  return {
    defaultName: stripFileExt(fileName) || '导入画师串',
    prompt: '',
    quality: '',
    negative: '',
    sourceSeed: '',
    sourceLabel: '未知格式',
    hasPrompt: false,
    warning: '仅支持从 PNG / WebP / JPG 原图中提取元数据',
  };
}

/** 用已解码的图像直接生成轻量 JPEG 缩略图 DataURL（复用同一次解码，省去二次解码耗时与内存）。 */
export function renderThumbnailFromDrawable(
  decoded: DecodedDrawable,
  maxEdge = 512,
  quality = 0.85,
): string {
  const { width, height, source } = decoded;
  if (!width || !height) return '';
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return '';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

/** 绘台便捷入口：从 File / Blob 完整解析原图整套配方（先零解码块读取，未命中自动 Alpha 隐写兜底）。 */
export async function extractStudioRecipeFromBlob(
  blob: Blob,
  fileName = 'image.png',
): Promise<ExtractedArtistCandidate> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const fast = parseImageMetadataFromBytes(bytes, fileName, blob.type);
  if (fast.hasPrompt) return fast;
  let decoded: DecodedDrawable | null = null;
  try {
    decoded = await decodeImageForParse(blob);
    return parseImageMetadataFromBytes(bytes, fileName, blob.type, () => decoded);
  } catch {
    return fast;
  } finally {
    decoded?.close();
  }
}
