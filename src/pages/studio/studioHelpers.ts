/**
 * 绘台业务辅助：图片落盘归档（柏宝绘_绘台）、一键设角色公式照封面、
 * 一键回填原楼层槽位（直通同槽版本对比）、图片转 base64 以及副 API 轻量写词润色。
 */

import { zipSync } from 'fflate';
import type { BonusTagMeta } from '@/autoTag/bonusPresets';
import { requestCompletion } from '@/api/client';
import {
  extractStudioRecipeFromBlob,
  looksLikeA1111Parameters,
  mapSourceToNaiModel,
  parsePngTextChunksFromBytes,
  type ExtractedStudioCharacter,
} from '@/backends/imageMetadata';
import { readJpegExif, readWebpContainerChunks } from '@/backends/jpegExif';
import { naiDefaultQualityTags } from '@/backends/nai';
import { utf8ToBase64 } from '@/base64';
import { hydrateMessage } from '@/floor/hydrate';
import { normalizeImagePath } from '@/floor/missingImages';
import {
  generationId,
  promptHash,
  readStore,
  saveImageResult,
  sidecarFileName,
  sidecarPathFor,
  type BbiImageSidecar,
} from '@/floor/storage';
import { uploadBase64File } from '@/floor/upload';
import type { GenerationMeta } from '@/generationMeta';
import { getContext } from '@/st/context';
import {
  parseImageTagContent,
  parseImageTags,
  serializeImageTag,
  type ImageTagContent,
} from '@/st/imageTagRegex';
import { CHAR_PORTRAIT_FOLDER, deleteUserImage, uploadUserImage } from '@/st/images';
import { charPortraitKey } from '@/pages/characters/charPortrait';
import {
  setCharPortrait,
  setFavoriteImage,
  settings,
  type NaiBoundParams,
} from '@/state/settings';
import type { StudioFloorAnchor } from '@/state/studioBridge';

export const STUDIO_GALLERY_FOLDER = '柏宝绘_绘台';
export const STUDIO_GALLERY_PREFIX = '柏宝绘_绘台_';
export const STUDIO_UNCLASSIFIED_LABEL = '未分类';

/** 清洗绘台图库分类名（去除首尾空白与非法路径字符；「未分类」归一为空串）。 */
export function sanitizeStudioCategory(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
    .slice(0, 32)
    .trim();
  if (!cleaned || cleaned === STUDIO_UNCLASSIFIED_LABEL) return '';
  return cleaned;
}

/** 分类名 → ST 图库目录名（空分类自动落入「柏宝绘_绘台」即未分类，100% 兼容历史绘台图）。 */
export function studioFolderForCategory(category?: string): string {
  const clean = sanitizeStudioCategory(category ?? '');
  return clean ? `${STUDIO_GALLERY_PREFIX}${clean}` : STUDIO_GALLERY_FOLDER;
}

/** 判断一个 ST 图片目录是否属于绘台图库（含默认未分类与所有自定义分类）。 */
export function isStudioGalleryFolder(folder: string): boolean {
  return folder === STUDIO_GALLERY_FOLDER || folder.startsWith(STUDIO_GALLERY_PREFIX);
}

/** 由绘台图库目录名还原可读分类名。 */
export function studioCategoryFromFolder(folder: string): string {
  if (folder === STUDIO_GALLERY_FOLDER) return STUDIO_UNCLASSIFIED_LABEL;
  if (folder.startsWith(STUDIO_GALLERY_PREFIX)) {
    return folder.slice(STUDIO_GALLERY_PREFIX.length) || STUDIO_UNCLASSIFIED_LABEL;
  }
  return folder;
}

/**
 * 计算绘台存图用的「完全同词」短哈希：
 * - 相同画面提示词 + 角色槽 + 负面词 → 相同 8 位短哈希，写入文件名 `bbi_studio_<hash>-<genId>`；
 * - 图库打开时零网络请求，仅凭文件名即可秒级折叠同词图片。
 */
export function studioPromptHash(promptTag?: string): string {
  const clean = (promptTag ?? '').trim();
  if (!clean) return '';
  return promptHash(clean);
}

/** 从绘台图片文件名解析同词哈希；老图或无词修图返回 null（不参与同词合并）。 */
export function parseStudioPromptHashFromFile(file: string): string | null {
  const m = file.match(/^bbi_studio_([0-9a-z]+)-g[0-9a-z]+\.[a-z0-9]+$/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * 计算等比居中裁切（cover）的源图像区域：
 * - 当原图与目标画幅长宽比误差 ≤ 4% 时铺满整图，不裁边；
 * - 当方向相反或比例差距较大时，按目标比例居中裁切（底图与遮罩复用完全一致的源矩形，100% 像素级对齐，绝不压扁人物）。
 */
export function computeCoverCropRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { sx: number; sy: number; sw: number; sh: number; cropped: boolean } {
  if (!srcW || !srcH || !dstW || !dstH) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH, cropped: false };
  }
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  if (Math.abs(srcRatio - dstRatio) / Math.max(srcRatio, dstRatio) <= 0.04) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH, cropped: false };
  }
  if (srcRatio > dstRatio) {
    const sw = Math.max(1, Math.round(srcH * dstRatio));
    const sx = Math.max(0, Math.round((srcW - sw) / 2));
    return { sx, sy: 0, sw, sh: srcH, cropped: true };
  }
  const sh = Math.max(1, Math.round(srcW / dstRatio));
  const sy = Math.max(0, Math.round((srcH - sh) / 2));
  return { sx: 0, sy, sw: srcW, sh, cropped: true };
}

/**
 * 对 RGBA 遮罩像素数组按 NovelAI 8×8 潜空间网格做二值量化（纯函数可单测）：
 * - 每个 8×8 格内只要存在任意涂抹像素（红通道或亮度 > threshold），整格 8×8 置纯白 (255,255,255,255)；
 * - 否则整格置纯黑 (0,0,0,255)，严格对齐 VAE 1/8 潜空间块，杜绝细笔画被吞或抗锯齿灰边渗色。
 */
export function quantizeMaskRgbaTo8x8Grid(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  threshold = 64,
): void {
  if (!width || !height) return;
  for (let by = 0; by < height; by += 8) {
    const yEnd = Math.min(height, by + 8);
    for (let bx = 0; bx < width; bx += 8) {
      const xEnd = Math.min(width, bx + 8);
      let hit = false;
      for (let y = by; y < yEnd && !hit; y += 1) {
        const rowOff = y * width;
        for (let x = bx; x < xEnd; x += 1) {
          const idx = (rowOff + x) * 4;
          if (rgba[idx + 3] > 16 && rgba[idx] > threshold) {
            hit = true;
            break;
          }
        }
      }
      const val = hit ? 255 : 0;
      for (let y = by; y < yEnd; y += 1) {
        const rowOff = y * width;
        for (let x = bx; x < xEnd; x += 1) {
          const idx = (rowOff + x) * 4;
          rgba[idx] = val;
          rgba[idx + 1] = val;
          rgba[idx + 2] = val;
          rgba[idx + 3] = 255;
        }
      }
    }
  }
}

/**
 * 对单通道遮罩 (0~255) 生成「内实外柔」羽化 Alpha（跨所有浏览器/WebView 100% 一致）：
 * - 原始 mask===0 的外部未遮罩区严格保持 0（100% 比特级保留原底图）；
 * - 遮罩最外沿 1~2px 柔和抗锯齿过渡消除硬接缝，距边界 ≥2px 的内部区域（哪怕是 8×8 小涂抹）严格保持 255 满值，绝不透出旧图残影。
 */
export function buildFeatheredInpaintAlpha(
  binaryMaskLuma: Uint8Array,
  width: number,
  height: number,
  radius = 2,
): Uint8Array {
  const len = width * height;
  if (!len || radius <= 0) return new Uint8Array(binaryMaskLuma);
  const src = new Float32Array(len);
  const dst = new Float32Array(len);
  for (let i = 0; i < len; i += 1) src[i] = binaryMaskLuma[i];

  const win = radius * 2 + 1;
  for (let pass = 0; pass < 2; pass += 1) {
    // 水平滑窗
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const xx = Math.max(0, Math.min(width - 1, k));
        sum += src[row + xx];
      }
      for (let x = 0; x < width; x += 1) {
        dst[row + x] = sum / win;
        const removeIdx = Math.max(0, x - radius);
        const addIdx = Math.min(width - 1, x + radius + 1);
        sum += src[row + addIdx] - src[row + removeIdx];
      }
    }
    // 垂直滑窗
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const yy = Math.max(0, Math.min(height - 1, k));
        sum += dst[yy * width + x];
      }
      for (let y = 0; y < height; y += 1) {
        src[y * width + x] = sum / win;
        const removeIdx = Math.max(0, y - radius);
        const addIdx = Math.min(height - 1, y + radius + 1);
        sum += dst[addIdx * width + x] - dst[removeIdx * width + x];
      }
    }
  }

  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    if (binaryMaskLuma[i] === 0) {
      out[i] = 0;
    } else {
      // 放大中心增益使内部迅速饱和至 255，仅留最外圈 1~2px 柔和羽化带
      out[i] = Math.max(0, Math.min(255, Math.round(src[i] * 1.55)));
    }
  }
  return out;
}

const PNG_BASE64_MAGIC = 'iVBORw0KGgo';

/** 通过 PNG 文件头魔数（89 50 4E 47 0D 0A 1A 0A）判断纯 base64 是否已是标准 PNG。 */
export function isPngBase64(base64: string): boolean {
  return base64.trim().startsWith(PNG_BASE64_MAGIC);
}

/**
 * 确保发送给 NAI img2img / infill / augment / upscale 的图片字节为标准 PNG：
 * - 若输入字节魔数已是 PNG，原样零重绘返回；
 * - 若为 JPG / WebP 等其他格式，在浏览器 Canvas 按原尺寸 1:1 转为无损 PNG 返回（防严格校验接口报 400/422）。
 */
export async function ensurePngImageBase64(
  srcDataUrlOrBase64: string,
): Promise<{ base64: string; dataUrl: string }> {
  const raw = srcDataUrlOrBase64.trim();
  if (!raw) return { base64: '', dataUrl: '' };
  const dataUrl = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
  const parts = dataUrlToParts(dataUrl);
  if (isPngBase64(parts.base64) || typeof document === 'undefined' || typeof Image === 'undefined') {
    return { base64: parts.base64, dataUrl };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('读取图片失败，无法转换为 PNG'));
    el.src = dataUrl;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return { base64: parts.base64, dataUrl };

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { base64: parts.base64, dataUrl };
  ctx.drawImage(img, 0, 0, w, h);
  const out = canvas.toDataURL('image/png');
  canvas.width = 1;
  canvas.height = 1;
  return { base64: dataUrlToParts(out).base64, dataUrl: out };
}

/**
 * 框选重绘（Focused Inpainting）角色坐标换算：将整图归一化坐标映射到局部裁剪发送框 `[0, 1] × [0, 1]`，
 * 超出选框的坐标钳制到边界（与官方 Web / Plana `centerInSendBox` 同公式）。
 */
export function mapCharCenterToFocusedCrop(
  center: { x: number; y: number } | null | undefined,
  fullW: number,
  fullH: number,
  plan: Pick<FocusedInpaintPlan, 'px' | 'py' | 'pw' | 'ph'>,
): { x: number; y: number } | null {
  if (!center) return null;
  if (fullW <= 0 || fullH <= 0 || plan.pw <= 0 || plan.ph <= 0) {
    return { x: center.x, y: center.y };
  }
  const clamp = (v: number) => Math.max(0, Math.min(1, Math.round(v * 1000) / 1000));
  return {
    x: clamp((center.x * fullW - plan.px) / plan.pw),
    y: clamp((center.y * fullH - plan.py) / plan.ph),
  };
}

/**
 * 将底图或黑白遮罩精确重采样至目标 `targetW × targetH`（NovelAI 官方要求 64 倍数，且 mask 须与目标画幅 1:1 对齐）：
 * - `mode === 'image'`：高质量等比 cover 对齐（不压扁变形），尺寸一致且已是标准 PNG 时原样返回免重编码；JPG/WebP 自动转标准 PNG；
 * - `mode === 'mask'`：与底图共享同一源裁切矩形 + 8×8 潜空间网格量化（纯黑 #000000 / 纯白 #FFFFFF）。
 */
export async function resizeImageToTarget(
  srcDataUrlOrBase64: string,
  targetW: number,
  targetH: number,
  mode: 'image' | 'mask',
): Promise<{ base64: string; dataUrl: string }> {
  const raw = srcDataUrlOrBase64.trim();
  if (!raw) return { base64: '', dataUrl: '' };
  const dataUrl = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { base64: dataUrlToParts(dataUrl).base64, dataUrl };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(mode === 'mask' ? '读取遮罩失败' : '读取底图失败'));
    el.src = dataUrl;
  });

  const w = Math.max(64, Math.round(targetW));
  const h = Math.max(64, Math.round(targetH));
  const origParts = dataUrlToParts(dataUrl);
  if (mode === 'image' && img.naturalWidth === w && img.naturalHeight === h && isPngBase64(origParts.base64)) {
    return { base64: origParts.base64, dataUrl };
  }

  const crop = computeCoverCropRect(img.naturalWidth || w, img.naturalHeight || h, w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { base64: dataUrlToParts(dataUrl).base64, dataUrl };

  if (mode === 'mask') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
    const frame = ctx.getImageData(0, 0, w, h);
    quantizeMaskRgbaTo8x8Grid(frame.data, w, h, 48);
    ctx.putImageData(frame, 0, 0);
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
  }

  const out = canvas.toDataURL('image/png');
  canvas.width = 1;
  canvas.height = 1;
  return { base64: dataUrlToParts(out).base64, dataUrl: out };
}

export async function resizeBase64ToTarget(
  srcDataUrlOrBase64: string,
  targetW: number,
  targetH: number,
  mode: 'image' | 'mask',
): Promise<string> {
  const res = await resizeImageToTarget(srcDataUrlOrBase64, targetW, targetH, mode);
  return res.base64;
}

/**
 * 客户端局部重绘无损羽化混回（对齐官方 Web 与 Plana `compositeInpaint`）：
 * - 遮罩外像素 100% 严格保留对齐后的底图原像素（不受服务端 VAE 重编码色偏/糊化影响）；
 * - 遮罩内按 3px 柔和羽化边缘将生成图平滑融合回底图，消除硬接缝。
 */
export async function compositeInpaintToBase(
  alignedBaseDataUrl: string,
  generatedDataUrl: string,
  alignedMaskDataUrl: string,
  targetW: number,
  targetH: number,
): Promise<string> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    !alignedBaseDataUrl ||
    !generatedDataUrl ||
    !alignedMaskDataUrl
  ) {
    return generatedDataUrl;
  }
  const loadEl = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('合成重绘图像失败'));
      el.src = src.startsWith('data:') ? src : `data:image/png;base64,${src}`;
    });

  try {
    const [baseImg, genImg, maskImg] = await Promise.all([
      loadEl(alignedBaseDataUrl),
      loadEl(generatedDataUrl),
      loadEl(alignedMaskDataUrl),
    ]);
    const w = Math.max(64, Math.round(targetW));
    const h = Math.max(64, Math.round(targetH));

    const cBase = document.createElement('canvas');
    cBase.width = w;
    cBase.height = h;
    const ctxBase = cBase.getContext('2d');

    const cGen = document.createElement('canvas');
    cGen.width = w;
    cGen.height = h;
    const ctxGen = cGen.getContext('2d');

    const cMask = document.createElement('canvas');
    cMask.width = w;
    cMask.height = h;
    const ctxMask = cMask.getContext('2d');

    if (!ctxBase || !ctxGen || !ctxMask) return generatedDataUrl;

    ctxBase.drawImage(baseImg, 0, 0, w, h);
    ctxGen.drawImage(genImg, 0, 0, w, h);
    ctxMask.drawImage(maskImg, 0, 0, w, h);

    const baseData = ctxBase.getImageData(0, 0, w, h);
    const genData = ctxGen.getImageData(0, 0, w, h).data;
    const maskRgba = ctxMask.getImageData(0, 0, w, h).data;

    const len = w * h;
    const luma = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      luma[i] = maskRgba[i * 4] > 127 ? 255 : 0;
    }
    const feathered = buildFeatheredInpaintAlpha(luma, w, h, 3);
    const out = baseData.data;
    for (let i = 0; i < len; i += 1) {
      const a = feathered[i];
      if (a === 0) continue;
      const off = i * 4;
      if (a === 255) {
        out[off] = genData[off];
        out[off + 1] = genData[off + 1];
        out[off + 2] = genData[off + 2];
        out[off + 3] = genData[off + 3];
      } else {
        const inv = 255 - a;
        out[off] = Math.round((out[off] * inv + genData[off] * a) / 255);
        out[off + 1] = Math.round((out[off + 1] * inv + genData[off + 1] * a) / 255);
        out[off + 2] = Math.round((out[off + 2] * inv + genData[off + 2] * a) / 255);
        out[off + 3] = 255;
      }
    }
    ctxBase.putImageData(baseData, 0, 0);
    const finalUrl = cBase.toDataURL('image/png');
    cBase.width = 1;
    cBase.height = 1;
    cGen.width = 1;
    cGen.height = 1;
    cMask.width = 1;
    cMask.height = 1;
    return finalUrl;
  } catch {
    return generatedDataUrl;
  }
}

/* ==================== 框选聚焦重绘（Focused Inpainting：免大图扣点 + 原图高清无损回贴） ==================== */

/** 归一化框选重绘矩形（相对于底图 0..1 坐标）。 */
export interface InpaintCropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FocusedInpaintPlan {
  /** 原图上的整数裁剪像素框 */
  px: number;
  py: number;
  pw: number;
  ph: number;
  /** 实际发送给 NovelAI 的 64 对齐尺寸（恒 ≤ 1,048,576 像素，免大图扣点） */
  sendW: number;
  sendH: number;
  /** 对齐目标比例后的归一化框 */
  normBox: InpaintCropBox;
}

export const NAI_FREE_INPAINT_MAX_PIXELS = 1024 * 1024; // 1,048,576

/**
 * 为任意框选长宽比匹配最贴近的 64 倍数且总像素 ≤ 1,048,576 的发送分辨率（对齐官方 Focused Inpainting 免大图扣点规则）。
 */
export function pickFocusedInpaintTargetSize(aspectRatio: number): { sendW: number; sendH: number } {
  const r = Number.isFinite(aspectRatio) && aspectRatio > 0 ? Math.max(0.35, Math.min(2.85, aspectRatio)) : 1;
  let bestW = 1024;
  let bestH = 1024;
  let bestScore = Infinity;

  for (let w = 512; w <= 1600; w += 64) {
    for (let h = 512; h <= 1600; h += 64) {
      const px = w * h;
      if (px > NAI_FREE_INPAINT_MAX_PIXELS || px < 786_432) continue;
      const ratioDiff = Math.abs(Math.log(w / h / r));
      // 比例贴合优先，同等比例下取最接近 104 万像素上限的高清档位
      const pxBonus = (px / NAI_FREE_INPAINT_MAX_PIXELS) * 0.025;
      const score = ratioDiff - pxBonus;
      if (score < bestScore) {
        bestScore = score;
        bestW = w;
        bestH = h;
      }
    }
  }
  return { sendW: bestW, sendH: bestH };
}

/**
 * 根据原图尺寸与用户归一化选框计算精确的裁剪与发送计划：
 * - 自动微调像素框比例与 `sendW : sendH` 一致，确保送审与贴回 0 拉伸变形；
 * - 严格钳制在原图 `[0, srcW] × [0, srcH]` 边界内，且 `sendW * sendH ≤ 1,048,576`。
 */
export function resolveFocusedInpaintPlan(
  srcW: number,
  srcH: number,
  box: InpaintCropBox,
): FocusedInpaintPlan {
  const W = Math.max(64, Math.round(srcW || 832));
  const H = Math.max(64, Math.round(srcH || 1216));

  const bx = Math.max(0, Math.min(0.95, Number(box.x) || 0));
  const by = Math.max(0, Math.min(0.95, Number(box.y) || 0));
  const bw = Math.max(0.08, Math.min(1 - bx, Number(box.w) || 0.5));
  const bh = Math.max(0.08, Math.min(1 - by, Number(box.h) || 0.5));

  const rawW = Math.max(64, Math.min(W, Math.round(bw * W)));
  const rawH = Math.max(64, Math.min(H, Math.round(bh * H)));
  const cx = bx * W + rawW / 2;
  const cy = by * H + rawH / 2;

  const { sendW, sendH } = pickFocusedInpaintTargetSize(rawW / rawH);
  const targetRatio = sendW / sendH;

  // 优先外扩对齐目标比例（不裁掉用户已涂抹的边缘），撞到原图整边上限时再按原图边界内缩对齐
  let pw = rawW;
  let ph = rawH;
  if (pw / ph < targetRatio) {
    pw = Math.round(ph * targetRatio);
    if (pw > W) {
      pw = W;
      ph = Math.max(64, Math.min(H, Math.round(pw / targetRatio)));
    }
  } else {
    ph = Math.round(pw / targetRatio);
    if (ph > H) {
      ph = H;
      pw = Math.max(64, Math.min(W, Math.round(ph * targetRatio)));
    }
  }
  pw = Math.max(64, Math.min(W, pw));
  ph = Math.max(64, Math.min(H, ph));

  const px = Math.max(0, Math.min(W - pw, Math.round(cx - pw / 2)));
  const py = Math.max(0, Math.min(H - ph, Math.round(cy - ph / 2)));

  return {
    px,
    py,
    pw,
    ph,
    sendW,
    sendH,
    normBox: {
      x: px / W,
      y: py / H,
      w: pw / W,
      h: ph / H,
    },
  };
}

/**
 * 由当前已涂抹遮罩自动推导带周边上下文留白的聚焦选框（纯函数可单测）：
 * - 若尚未涂抹，返回居中的 56% 默认选框；
 * - 若已涂抹（例如只涂了眼睛或手），自动外扩约 2.2 倍上下文（不小于短边 38%），让 AI 看清周围发色与光影。
 */
export function suggestInpaintCropBoxFromMaskRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  maskW: number,
  maskH: number,
  srcW = maskW,
  srcH = maskH,
): InpaintCropBox {
  if (!maskW || !maskH) {
    return { x: 0.22, y: 0.22, w: 0.56, h: 0.56 };
  }
  let minX = maskW;
  let minY = maskH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < maskH; y += 1) {
    const row = y * maskW;
    for (let x = 0; x < maskW; x += 1) {
      const off = (row + x) * 4;
      if (rgba[off + 3] > 20 && rgba[off] > 48) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return resolveFocusedInpaintPlan(srcW, srcH, { x: 0.22, y: 0.22, w: 0.56, h: 0.56 }).normBox;
  }

  const strokeW = maxX - minX + 1;
  const strokeH = maxY - minY + 1;
  const minContext = Math.min(maskW, maskH) * 0.38;
  const boxW = Math.min(maskW, Math.max(minContext, strokeW * 2.2));
  const boxH = Math.min(maskH, Math.max(minContext, strokeH * 2.2));
  const cx = (minX + maxX + 1) / 2;
  const cy = (minY + maxY + 1) / 2;
  const x0 = Math.max(0, Math.min(maskW - boxW, cx - boxW / 2));
  const y0 = Math.max(0, Math.min(maskH - boxH, cy - boxH / 2));

  return resolveFocusedInpaintPlan(srcW, srcH, {
    x: x0 / maskW,
    y: y0 / maskH,
    w: boxW / maskW,
    h: boxH / maskH,
  }).normBox;
}

/**
 * 裁剪框选重绘所需的局部底图与局部 8×8 网格量化二值遮罩（放大/缩放到 `sendW × sendH` ≤ 1MP）。
 */
export async function prepareFocusedInpaintCrop(
  baseSrcDataUrlOrBase64: string,
  maskSrcDataUrlOrBase64: string,
  plan: FocusedInpaintPlan,
): Promise<{
  base64: string;
  dataUrl: string;
  maskBase64: string;
  maskDataUrl: string;
  hasMaskInCrop: boolean;
}> {
  const baseRaw = baseSrcDataUrlOrBase64.trim();
  const maskRaw = maskSrcDataUrlOrBase64.trim();
  if (!baseRaw || !maskRaw) {
    return { base64: '', dataUrl: '', maskBase64: '', maskDataUrl: '', hasMaskInCrop: false };
  }
  const baseUrl = baseRaw.startsWith('data:') ? baseRaw : `data:image/png;base64,${baseRaw}`;
  const maskUrl = maskRaw.startsWith('data:') ? maskRaw : `data:image/png;base64,${maskRaw}`;
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return {
      base64: dataUrlToParts(baseUrl).base64,
      dataUrl: baseUrl,
      maskBase64: dataUrlToParts(maskUrl).base64,
      maskDataUrl: maskUrl,
      hasMaskInCrop: true,
    };
  }

  const loadEl = (src: string, errMsg: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(errMsg));
      el.src = src;
    });

  const [baseImg, maskImg] = await Promise.all([
    loadEl(baseUrl, '读取底图失败'),
    loadEl(maskUrl, '读取遮罩失败'),
  ]);

  const bW = baseImg.naturalWidth || plan.px + plan.pw;
  const bH = baseImg.naturalHeight || plan.py + plan.ph;
  const mW = maskImg.naturalWidth || bW;
  const mH = maskImg.naturalHeight || bH;

  // 1. 裁剪原图局部块至 sendW × sendH
  const cImg = document.createElement('canvas');
  cImg.width = plan.sendW;
  cImg.height = plan.sendH;
  const ctxImg = cImg.getContext('2d');
  if (!ctxImg) {
    return { base64: '', dataUrl: '', maskBase64: '', maskDataUrl: '', hasMaskInCrop: false };
  }
  ctxImg.imageSmoothingEnabled = true;
  ctxImg.imageSmoothingQuality = 'high';
  ctxImg.drawImage(baseImg, plan.px, plan.py, plan.pw, plan.ph, 0, 0, plan.sendW, plan.sendH);
  const cropImgUrl = cImg.toDataURL('image/png');
  cImg.width = 1;
  cImg.height = 1;

  // 2. 裁剪遮罩对应局部块至 sendW × sendH 并做 8×8 潜空间二值量化
  const cMask = document.createElement('canvas');
  cMask.width = plan.sendW;
  cMask.height = plan.sendH;
  const ctxMask = cMask.getContext('2d');
  if (!ctxMask) {
    return {
      base64: dataUrlToParts(cropImgUrl).base64,
      dataUrl: cropImgUrl,
      maskBase64: '',
      maskDataUrl: '',
      hasMaskInCrop: false,
    };
  }
  ctxMask.fillStyle = '#000000';
  ctxMask.fillRect(0, 0, plan.sendW, plan.sendH);
  ctxMask.imageSmoothingEnabled = true;
  const mx = (plan.px / Math.max(1, bW)) * mW;
  const my = (plan.py / Math.max(1, bH)) * mH;
  const mw = (plan.pw / Math.max(1, bW)) * mW;
  const mh = (plan.ph / Math.max(1, bH)) * mH;
  ctxMask.drawImage(maskImg, mx, my, mw, mh, 0, 0, plan.sendW, plan.sendH);

  const frame = ctxMask.getImageData(0, 0, plan.sendW, plan.sendH);
  quantizeMaskRgbaTo8x8Grid(frame.data, plan.sendW, plan.sendH, 48);
  let hasMaskInCrop = false;
  for (let i = 0; i < frame.data.length; i += 4) {
    if (frame.data[i] > 128) {
      hasMaskInCrop = true;
      break;
    }
  }
  ctxMask.putImageData(frame, 0, 0);
  const cropMaskUrl = cMask.toDataURL('image/png');
  cMask.width = 1;
  cMask.height = 1;

  return {
    base64: dataUrlToParts(cropImgUrl).base64,
    dataUrl: cropImgUrl,
    maskBase64: dataUrlToParts(cropMaskUrl).base64,
    maskDataUrl: cropMaskUrl,
    hasMaskInCrop,
  };
}

/**
 * 将框选重绘生成的局部高清结果等比缩回并羽化无损贴回**原始全分辨率大图**：
 * - 框外与遮罩外 100% 保持原大图原始像素（如 1664×2432 超分大图毫发无损）；
 * - 若涂抹笔触紧贴选框内边缘（非整图外边缘），自动施加 6px 边界渐隐防方框接缝。
 */
export async function compositeFocusedInpaintToBase(
  fullBaseDataUrl: string,
  generatedCropDataUrl: string,
  croppedMaskDataUrl: string,
  plan: FocusedInpaintPlan,
): Promise<string> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    !fullBaseDataUrl ||
    !generatedCropDataUrl ||
    !croppedMaskDataUrl
  ) {
    return generatedCropDataUrl;
  }
  const loadEl = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('回贴框选重绘图像失败'));
      el.src = src.startsWith('data:') ? src : `data:image/png;base64,${src}`;
    });

  try {
    const [baseImg, genImg, maskImg] = await Promise.all([
      loadEl(fullBaseDataUrl),
      loadEl(generatedCropDataUrl),
      loadEl(croppedMaskDataUrl),
    ]);
    const fullW = baseImg.naturalWidth || plan.px + plan.pw;
    const fullH = baseImg.naturalHeight || plan.py + plan.ph;
    const pw = Math.max(1, Math.min(fullW - plan.px, plan.pw));
    const ph = Math.max(1, Math.min(fullH - plan.py, plan.ph));

    const cFull = document.createElement('canvas');
    cFull.width = fullW;
    cFull.height = fullH;
    const ctxFull = cFull.getContext('2d');

    const cGen = document.createElement('canvas');
    cGen.width = pw;
    cGen.height = ph;
    const ctxGen = cGen.getContext('2d');

    const cMask = document.createElement('canvas');
    cMask.width = pw;
    cMask.height = ph;
    const ctxMask = cMask.getContext('2d');

    if (!ctxFull || !ctxGen || !ctxMask) return generatedCropDataUrl;

    ctxFull.drawImage(baseImg, 0, 0, fullW, fullH);
    ctxGen.imageSmoothingEnabled = true;
    ctxGen.imageSmoothingQuality = 'high';
    ctxGen.drawImage(genImg, 0, 0, pw, ph);
    ctxMask.imageSmoothingEnabled = true;
    ctxMask.drawImage(maskImg, 0, 0, pw, ph);

    const patchBase = ctxFull.getImageData(plan.px, plan.py, pw, ph);
    const genData = ctxGen.getImageData(0, 0, pw, ph).data;
    const maskRgba = ctxMask.getImageData(0, 0, pw, ph).data;

    const len = pw * ph;
    const luma = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      luma[i] = maskRgba[i * 4] > 127 ? 255 : 0;
    }
    const feathered = buildFeatheredInpaintAlpha(luma, pw, ph, 4);

    // 选框内部边界柔化保护（仅对非原图外边框的内侧边做 6px 渐隐，彻底杜绝涂到框边时留下直角硬印）
    const fadeBand = 6;
    const fadeLeft = plan.px > 0;
    const fadeTop = plan.py > 0;
    const fadeRight = plan.px + pw < fullW;
    const fadeBottom = plan.py + ph < fullH;

    const out = patchBase.data;
    for (let y = 0; y < ph; y += 1) {
      let edgeFactorY = 1;
      if (fadeTop && y < fadeBand) edgeFactorY = Math.min(edgeFactorY, (y + 1) / (fadeBand + 1));
      if (fadeBottom && ph - 1 - y < fadeBand) {
        edgeFactorY = Math.min(edgeFactorY, (ph - y) / (fadeBand + 1));
      }
      const rowOff = y * pw;
      for (let x = 0; x < pw; x += 1) {
        const idx = rowOff + x;
        let a = feathered[idx];
        if (a === 0) continue;
        let edgeFactor = edgeFactorY;
        if (fadeLeft && x < fadeBand) edgeFactor = Math.min(edgeFactor, (x + 1) / (fadeBand + 1));
        if (fadeRight && pw - 1 - x < fadeBand) {
          edgeFactor = Math.min(edgeFactor, (pw - x) / (fadeBand + 1));
        }
        if (edgeFactor < 1) {
          a = Math.round(a * edgeFactor);
          if (a === 0) continue;
        }
        const off = idx * 4;
        if (a === 255) {
          out[off] = genData[off];
          out[off + 1] = genData[off + 1];
          out[off + 2] = genData[off + 2];
          out[off + 3] = genData[off + 3];
        } else {
          const inv = 255 - a;
          out[off] = Math.round((out[off] * inv + genData[off] * a) / 255);
          out[off + 1] = Math.round((out[off + 1] * inv + genData[off + 1] * a) / 255);
          out[off + 2] = Math.round((out[off + 2] * inv + genData[off + 2] * a) / 255);
          out[off + 3] = 255;
        }
      }
    }

    ctxFull.putImageData(patchBase, plan.px, plan.py);
    const finalUrl = cFull.toDataURL('image/png');
    cFull.width = 1;
    cFull.height = 1;
    cGen.width = 1;
    cGen.height = 1;
    cMask.width = 1;
    cMask.height = 1;
    return finalUrl;
  } catch {
    return generatedCropDataUrl;
  }
}

/** 统一导入前置探测结果（本地文件 / 图库 / 灯箱 / 楼层卡片 / 角色公式照共用）。 */
export interface StudioImportInspection {
  /** 可直接展示在缩略图与写回底图/参考的图片 dataURL 或 URL */
  imageSrc: string;
  /** 可读名称（文件名或角色名） */
  name: string;
  width: number;
  height: number;
  /** 是否来自柏宝绘内部库（楼层 / 图库 / 绘台图库 / 角色管理）；本地文件上传为 false */
  isLibrarySource: boolean;
  /** 配方来源：none=无信息 | embedded=本地图片内嵌元数据 | sidecar=图库侧写 | floor=楼层记录 | character=角色外貌 */
  recipeOrigin: 'none' | 'embedded' | 'sidecar' | 'floor' | 'character';
  /** 简洁的人类可读探测摘要 */
  summary: string;
  hasRecipe: boolean;
  /** 库内图片分离出的画师串（含自带质量词），导入后填入主体区并自动折叠；本地图片恒为空串 */
  artistPrompt: string;
  /** 库内图片记录的画师串名称与 ID（若有） */
  artistName?: string;
  artistId?: string;
  /** 绘台存图保留的多分区快照（若有，二次导回绘台可无损还原全部分区） */
  studioSections?: { label: string; text: string; collapsed?: boolean }[];
  /** 库内图片为纯画面提示词（导入展开分区）；本地图片为完整正面提示词（导入单一主体区） */
  prompt: string;
  nl: string;
  negative: string;
  characters: Array<{
    name: string;
    tag: string;
    nl: string;
    uc: string;
    center: ExtractedStudioCharacter['center'];
  }>;
  sourceSeed: number | null;
  boundParams?: Partial<NaiBoundParams>;
  floorAnchor?: StudioFloorAnchor | null;
  linkedCharName?: string;
  /** 推荐高亮的默认用途（仅作视觉建议，所有用途随时可点） */
  recommendedAction: 'base' | 'ref' | 'recipe';
}

function extractMetaIntoRecipeParts(meta?: GenerationMeta): {
  artistPrompt: string;
  artistName?: string;
  artistId?: string;
  negative: string;
  width: number;
  height: number;
  boundParams?: Partial<NaiBoundParams>;
} {
  if (!meta) {
    return { artistPrompt: '', negative: '', width: 0, height: 0 };
  }
  const rawArtist = meta.artist?.prompt?.trim() ?? '';
  const snapQuality = meta.params?.quality?.trim() ?? '';
  const defaultQuality = meta.model ? naiDefaultQualityTags(meta.model).trim() : '';
  // 画师串自带的自定义质量词（异于模型官方默认时）跟随画师串正面合并
  const customQuality = snapQuality && snapQuality !== defaultQuality ? snapQuality : '';
  const artistPrompt = [rawArtist, customQuality].filter(Boolean).join(', ');

  const bp: Partial<NaiBoundParams> = {};
  const mappedModel = meta.model ? mapSourceToNaiModel('', meta.model) : undefined;
  if (mappedModel) bp.model = mappedModel;
  if (meta.params) {
    if (typeof meta.params.steps === 'number') bp.steps = meta.params.steps;
    if (typeof meta.params.cfg === 'number') bp.scale = meta.params.cfg;
    if (typeof meta.params.cfgRescale === 'number') bp.cfgRescale = meta.params.cfgRescale;
    if (typeof meta.params.sampler === 'string' && meta.params.sampler) bp.sampler = meta.params.sampler;
    if (typeof meta.params.noiseSchedule === 'string' && meta.params.noiseSchedule) {
      bp.noiseSchedule = meta.params.noiseSchedule;
    }
    if (typeof meta.params.varietyBoost === 'boolean') bp.varietyBoost = meta.params.varietyBoost;
  }
  return {
    artistPrompt,
    artistName: meta.artist?.name || undefined,
    artistId: meta.artist?.id || undefined,
    negative: (meta.negative ?? '').trim(),
    width: meta.width || 0,
    height: meta.height || 0,
    boundParams: Object.keys(bp).length ? bp : undefined,
  };
}

async function fetchSidecarForImport(imagePath: string): Promise<Partial<BbiImageSidecar> | null> {
  const sidecarUrl = sidecarPathFor(imagePath);
  if (!sidecarUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const resp = await fetch(sidecarUrl, { cache: 'no-store', signal: controller.signal });
    if (!resp.ok) return null;
    const raw = (await resp.json()) as Partial<BbiImageSidecar>;
    return raw && (typeof raw.prompt === 'string' || Array.isArray(raw.studioSections)) ? raw : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 全站唯一「导入图片到绘台」前置探测入口：
 * - 库内图片（楼层 / 图库 / 灯箱 / 角色管理）：优先读取楼层 `entry + meta` 与图库侧写 `sidecar JSON`，
 *   天然分离 `artistPrompt`（主体·自动折叠）与 `prompt`（画面分区·自动展开），不再被 PNG 内嵌合并串截胡；
 * - 本地上传图片：无库侧写数据，读取图片内嵌元数据（PNG 文本块 / Alpha 隐写 / JPG EXIF / WebP），
 *   全部正面词统一归入 `prompt`（导入单一主体区展开）。
 */
export async function inspectImageForStudioImport(opts: {
  src?: string;
  blob?: Blob;
  imageKey?: string;
  name?: string;
  /** 是否为库内图片（楼层/图库/角色库导入为 true；本地上传文件为 false） */
  isLibrarySource?: boolean;
  recommendedAction?: 'base' | 'ref' | 'recipe';
  floorAnchor?: StudioFloorAnchor | null;
  linkedCharName?: string;
  explicitFloorRecipe?: {
    prompt: string;
    nl?: string;
    negative?: string;
    characters?: Array<{
      name: string;
      tag: string;
      nl?: string;
      uc?: string;
      center?: ExtractedStudioCharacter['center'];
    }>;
    seed?: number | null;
    meta?: GenerationMeta;
  };
  explicitCharacterRecipe?: {
    name: string;
    tag: string;
    nl?: string;
    uc?: string;
  };
}): Promise<StudioImportInspection> {
  const recommended = opts.recommendedAction ?? 'base';
  const isLibrary =
    opts.isLibrarySource === true ||
    !!opts.explicitFloorRecipe ||
    !!opts.explicitCharacterRecipe ||
    !!(opts.imageKey && !opts.blob);
  let imageSrc = opts.src?.trim() || '';
  let blob: Blob | null = opts.blob ?? null;
  let width = 0;
  let height = 0;

  if (blob && !imageSrc) {
    imageSrc = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(blob!);
    });
  }

  if (imageSrc && !blob) {
    try {
      const loaded = await loadImageAsBase64(imageSrc);
      imageSrc = loaded.dataUrl;
      width = loaded.width;
      height = loaded.height;
      const resp = await fetch(loaded.dataUrl);
      blob = await resp.blob();
    } catch {
      /* 仅保留原 URL 兜底 */
    }
  } else if (imageSrc) {
    try {
      const loaded = await loadImageAsBase64(imageSrc);
      width = loaded.width;
      height = loaded.height;
    } catch {
      /* ignore */
    }
  }

  const fallbackName =
    (opts.name ?? '').trim() ||
    decodeURIComponent((opts.imageKey || opts.src || '').split('/').pop() ?? '').replace(/\.[^.]+$/, '') ||
    '导入图片';

  // 1. 角色管理页公式照导入
  if (opts.explicitCharacterRecipe && opts.explicitCharacterRecipe.tag.trim()) {
    const c = opts.explicitCharacterRecipe;
    return {
      imageSrc,
      name: c.name || fallbackName,
      width,
      height,
      isLibrarySource: true,
      recipeOrigin: 'character',
      summary: `角色「${c.name}」公式照与外貌设定${c.uc?.trim() ? '（含角色 UC）' : ''}`,
      hasRecipe: true,
      artistPrompt: '',
      prompt: '',
      nl: '',
      negative: '',
      characters: [
        {
          name: c.name || '角色',
          tag: c.tag.trim(),
          nl: (c.nl ?? '').trim(),
          uc: (c.uc ?? '').trim(),
          center: null,
        },
      ],
      sourceSeed: null,
      floorAnchor: null,
      linkedCharName: c.name || opts.linkedCharName,
      recommendedAction: recommended,
    };
  }

  // 2. 库内图片优先通道：楼层直传 / 当前聊天反查 / 图库侧写 JSON（精准分离画师串与画面词）
  if (isLibrary) {
    const sidecarLookup = opts.imageKey || opts.src || '';
    const matchedFloor =
      !opts.explicitFloorRecipe && sidecarLookup ? findFloorContextByImagePath(sidecarLookup) : null;
    const sc = sidecarLookup ? await fetchSidecarForImport(sidecarLookup) : null;
    const rawAnchor = opts.floorAnchor ?? matchedFloor?.anchor ?? null;
    const resolvedAnchor = isFloorAnchorValidForCurrentChat(rawAnchor) ? rawAnchor : null;

    if (opts.explicitFloorRecipe && opts.explicitFloorRecipe.prompt.trim()) {
      const r = opts.explicitFloorRecipe;
      const metaParts = extractMetaIntoRecipeParts(r.meta ?? sc?.meta);
      const chars = (r.characters ?? []).map(c => ({
        name: c.name || '角色',
        tag: c.tag || '',
        nl: c.nl ?? '',
        uc: c.uc ?? '',
        center: c.center ?? null,
      }));
      const charNote = chars.length ? ` · ${chars.length} 位人物` : '';
      const artistNote = metaParts.artistPrompt ? ' · 含画师串' : '';
      const floorNote = resolvedAnchor ? `（第 ${resolvedAnchor.floor + 1} 楼可回填）` : '';
      return {
        imageSrc,
        name: fallbackName,
        width: metaParts.width || width,
        height: metaParts.height || height,
        isLibrarySource: true,
        recipeOrigin: 'floor',
        summary: `已识别库内原图信息${artistNote}${charNote}${floorNote}`,
        hasRecipe: true,
        artistPrompt: metaParts.artistPrompt,
        artistName: metaParts.artistName,
        artistId: metaParts.artistId,
        prompt: r.prompt.trim(),
        nl: (r.nl ?? '').trim(),
        negative: (r.negative ?? '').trim() || metaParts.negative,
        characters: chars,
        sourceSeed: typeof r.seed === 'number' && r.seed > 0 ? r.seed : null,
        boundParams: metaParts.boundParams,
        floorAnchor: resolvedAnchor,
        linkedCharName: opts.linkedCharName,
        recommendedAction: recommended,
      };
    }

    if (matchedFloor) {
      const metaParts = extractMetaIntoRecipeParts(matchedFloor.meta ?? sc?.meta);
      const chars = matchedFloor.parsed.characters.map(c => ({
        name: c.name || '角色',
        tag: c.tag || '',
        nl: c.nl || '',
        uc: c.uc ?? '',
        center: c.center ?? null,
      }));
      const charNote = chars.length ? ` · ${chars.length} 位人物` : '';
      const artistNote = metaParts.artistPrompt ? ' · 含画师串' : '';
      return {
        imageSrc,
        name: fallbackName,
        width: metaParts.width || width,
        height: metaParts.height || height,
        isLibrarySource: true,
        recipeOrigin: 'floor',
        summary: `已识别本聊天第 ${matchedFloor.anchor.floor + 1} 楼原图${artistNote}${charNote}`,
        hasRecipe: true,
        artistPrompt: metaParts.artistPrompt,
        artistName: metaParts.artistName,
        artistId: metaParts.artistId,
        prompt: matchedFloor.parsed.tag.trim(),
        nl: matchedFloor.parsed.nl.trim(),
        negative: matchedFloor.parsed.negative.trim() || metaParts.negative,
        characters: chars,
        sourceSeed: matchedFloor.seed && matchedFloor.seed > 0 ? matchedFloor.seed : null,
        boundParams: metaParts.boundParams,
        floorAnchor: resolvedAnchor,
        linkedCharName: opts.linkedCharName,
        recommendedAction: recommended,
      };
    }

    if (sc && (sc.prompt?.trim() || sc.studioSections?.length)) {
      const parsed = parseImageTagContent(sc.prompt ?? '');
      const metaParts = extractMetaIntoRecipeParts(sc.meta);
      const chars = parsed.characters.map(c => ({
        name: c.name || '角色',
        tag: c.tag || '',
        nl: c.nl || '',
        uc: c.uc ?? '',
        center: c.center ?? null,
      }));
      const sections = Array.isArray(sc.studioSections) && sc.studioSections.length
        ? sc.studioSections
        : undefined;
      const artistPrompt = sections
        ? (sections.length > 1 ? sections[0].text.trim() : metaParts.artistPrompt)
        : metaParts.artistPrompt;
      const scenePrompt = sections
        ? (sections.length > 1
            ? sections.slice(1).map(s => s.text.trim()).filter(Boolean).join(', ')
            : sections[0].text.trim())
        : parsed.tag.trim();

      if (artistPrompt || scenePrompt || chars.length || metaParts.negative || parsed.negative.trim()) {
        const artistNote = artistPrompt ? ' · 含画师串' : '';
        const charNote = chars.length ? ` · ${chars.length} 位人物` : '';
        return {
          imageSrc,
          name: fallbackName,
          width: metaParts.width || width,
          height: metaParts.height || height,
          isLibrarySource: true,
          recipeOrigin: 'sidecar',
          summary: `已读取图库记录${artistNote}${charNote}`,
          hasRecipe: true,
          artistPrompt,
          artistName: metaParts.artistName,
          artistId: metaParts.artistId,
          studioSections: sections,
          prompt: scenePrompt,
          nl: parsed.nl.trim(),
          negative: parsed.negative.trim() || metaParts.negative,
          characters: chars,
          sourceSeed: typeof sc.seed === 'number' && sc.seed > 0 ? sc.seed : null,
          boundParams: metaParts.boundParams,
          floorAnchor: resolvedAnchor,
          linkedCharName: opts.linkedCharName,
          recommendedAction: recommended,
        };
      }
    }
  }

  // 3. 本地上传图片（或无侧写的极早期库图兜底）：解析图片内嵌元数据，全部正面归入单一主体区
  if (blob) {
    try {
      const recipe = await extractStudioRecipeFromBlob(blob, fallbackName);
      if (recipe.hasPrompt) {
        const chars = (recipe.characters ?? []).map((c, idx) => ({
          name: `角色 ${idx + 1}`,
          tag: c.prompt,
          nl: '',
          uc: c.uc,
          center: c.center,
        }));
        const seedNum =
          recipe.sourceSeed && Number.isFinite(Number(recipe.sourceSeed))
            ? Number(recipe.sourceSeed)
            : null;
        const fullPos = [recipe.prompt, recipe.quality].map(s => s.trim()).filter(Boolean).join(', ');
        return {
          imageSrc,
          name: fallbackName,
          width: recipe.width || width,
          height: recipe.height || height,
          // 本地上传（或无库记录）统一走单一主体区，不乱切画师串
          isLibrarySource: false,
          recipeOrigin: 'embedded',
          summary: `已识别原图内嵌信息（${recipe.sourceLabel}${chars.length ? ` · ${chars.length} 位人物` : ''}）`,
          hasRecipe: true,
          artistPrompt: '',
          prompt: fullPos,
          nl: '',
          negative: recipe.negative,
          characters: chars,
          sourceSeed: seedNum,
          boundParams: recipe.boundParams,
          floorAnchor: isFloorAnchorValidForCurrentChat(opts.floorAnchor) ? opts.floorAnchor! : null,
          linkedCharName: opts.linkedCharName,
          recommendedAction: recommended,
        };
      }
    } catch {
      /* ignore */
    }
  }

  // 4. 纯图片（无内嵌元数据也无侧写）
  return {
    imageSrc,
    name: fallbackName,
    width,
    height,
    isLibrarySource: isLibrary,
    recipeOrigin: 'none',
    summary: '未检测到提示词或参数（纯图片）',
    hasRecipe: false,
    artistPrompt: '',
    prompt: '',
    nl: '',
    negative: '',
    characters: [],
    sourceSeed: null,
    floorAnchor: isFloorAnchorValidForCurrentChat(opts.floorAnchor) ? opts.floorAnchor! : null,
    linkedCharName: opts.linkedCharName,
    recommendedAction: recommended,
  };
}

export interface MatchedFloorContext {
  anchor: StudioFloorAnchor;
  parsed: ImageTagContent;
  seed: number | null;
  meta?: GenerationMeta;
}

/**
 * 校验绘台楼层回填锚点是否严格归属于「当前正在打开的聊天」且目标槽位仍然有效：
 * - 无有效当前聊天（如在外部主页）或锚点缺少/不匹配 `chatId`（包括切到 B 对话后恢复已锁定绘台）→ 一律返回 false；
 * - 目标楼层或槽位不存在、或提供了 `promptHash` 却与当前槽位对不上 → 一律返回 false，彻底杜绝跨对话误写！
 */
export function isFloorAnchorValidForCurrentChat(
  anchor: StudioFloorAnchor | null | undefined,
  explicitChatId?: string | null,
): boolean {
  if (!anchor) return false;
  const ctx = getContext();
  const currentChatId = (explicitChatId ?? ctx?.getCurrentChatId?.() ?? '').trim();
  const anchorChatId = (anchor.chatId ?? '').trim();
  if (!currentChatId || !anchorChatId || currentChatId !== anchorChatId) return false;
  const msg = ctx?.chat?.[anchor.floor];
  if (!msg) return false;
  const tags = parseImageTags(msg.mes ?? '');
  const tagText = tags[anchor.slot];
  if (!tagText) return false;
  if (anchor.promptHash && promptHash(tagText) !== anchor.promptHash) return false;
  return true;
}

/**
 * 在「当前正在打开的聊天」内存中反查某张剧情图对应的楼层坐标与原提示词（毫秒级、零网络开销）。
 * 若当前未打开聊天，或图片属于其他历史聊天/绘台图库，返回 null（绝不跨聊天强写，安全零误写）。
 */
export function findFloorContextByImagePath(imagePath: string): MatchedFloorContext | null {
  const target = normalizeImagePath(imagePath);
  if (!target) return null;
  const ctx = getContext();
  const currentChatId = String(ctx?.getCurrentChatId?.() ?? '').trim();
  const chat = ctx?.chat;
  if (!currentChatId || !Array.isArray(chat) || !chat.length) return null;

  for (let floor = chat.length - 1; floor >= 0; floor--) {
    const msg = chat[floor];
    const store = msg ? readStore(msg) : null;
    if (!store) continue;
    for (const [swipeKey, bucket] of Object.entries(store)) {
      if (!bucket || typeof bucket !== 'object') continue;
      for (const [hash, list] of Object.entries(bucket)) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (!entry?.path) continue;
          if (normalizeImagePath(entry.path) !== target) continue;

          const swipe = Number.parseInt(swipeKey, 10);
          const swipeNum = Number.isFinite(swipe) ? swipe : (msg.swipe_id ?? 0);
          const tags = parseImageTags(msg.mes ?? '');
          let slot = typeof entry.slotSeq === 'number' && entry.slotSeq >= 0 ? entry.slotSeq : -1;
          if (slot < 0 || slot >= tags.length) {
            slot = tags.findIndex(t => promptHash(t) === hash);
          }
          if (slot < 0) continue;

          const slotTag = tags[slot] || '';
          const rawPrompt = entry.prompt || slotTag;
          return {
            anchor: {
              chatId: currentChatId,
              floor,
              slot,
              swipe: swipeNum,
              promptHash: slotTag ? promptHash(slotTag) : undefined,
            },
            parsed: parseImageTagContent(rawPrompt),
            seed: typeof entry.seed === 'number' ? entry.seed : null,
            meta: entry.meta,
          };
        }
      }
    }
  }
  return null;
}

function dataUrlToParts(dataUrl: string): { base64: string; format: string } {
  const m = dataUrl.match(/^data:image\/([^;,]+);base64,(.*)$/i);
  if (m) {
    const rawFmt = m[1].toLowerCase();
    return { base64: m[2], format: rawFmt === 'jpeg' ? 'jpg' : rawFmt };
  }
  const comma = dataUrl.indexOf(',');
  return { base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl, format: 'png' };
}

/** 将 ST 相对图片路径（含中文或特殊符号）规范化为可直接 fetch 的 URL。 */
function normalizeFetchImageUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return s;
  if (/^(?:data:|blob:|https?:)/i.test(s)) return s;
  const [pathPart, queryPart] = s.split('?', 2);
  const segs = pathPart
    .replace(/^\/+/, '')
    .split('/')
    .map(seg => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    });
  return `/${segs.join('/')}${queryPart ? `?${queryPart}` : ''}`;
}

/** 将任意图片 URL / dataURL 读取为纯 base64 + 真实像素宽高（用于图生图/重绘/修图工具）。 */
export async function loadImageAsBase64(
  src: string,
): Promise<{ base64: string; dataUrl: string; width: number; height: number; format: string }> {
  let dataUrl = src.trim();
  if (!dataUrl.startsWith('data:')) {
    const fetchUrl = normalizeFetchImageUrl(dataUrl);
    const resp = await fetch(fetchUrl, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`读取图片失败 (${resp.status})`);
    const blob = await resp.blob();
    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取图片数据失败'));
      reader.readAsDataURL(blob);
    });
  }
  const { base64, format } = dataUrlToParts(dataUrl);
  const dim = await new Promise<{ width: number; height: number }>(resolve => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 832, height: img.naturalHeight || 1216 });
    img.onerror = () => resolve({ width: 832, height: 1216 });
    img.src = dataUrl;
  });
  return { base64, dataUrl, width: dim.width, height: dim.height, format };
}

/** 将绘台成品按所选分类归档到 `user/images/柏宝绘_绘台[_分类]/`，同步写入轻量侧写 JSON（图库灯箱可查提示词/种子/参数）。 */
export async function saveStudioImageToGallery(
  dataUrl: string,
  opts: {
    favorite?: boolean;
    category?: string;
    promptTag?: string;
    seed?: number | null;
    meta?: GenerationMeta;
    studioSections?: { label: string; text: string; collapsed?: boolean }[];
  } = {},
): Promise<string> {
  const { base64, format } = dataUrlToParts(dataUrl);
  const folder = studioFolderForCategory(opts.category);
  const categoryLabel = studioCategoryFromFolder(folder);
  const genId = generationId();
  const pHash = studioPromptHash(opts.promptTag);
  // 命名：有提示词用 `bbi_studio_<hash>-<genId>`（自动支持图库零请求同词折叠 + 时间排序 + 侧写映射），纯修图用 `bbi_studio-<genId>`
  const name = pHash ? `bbi_studio_${pHash}-${genId}` : `bbi_studio-${genId}`;
  const path = await uploadUserImage(folder, name, base64, format);
  if (opts.favorite) setFavoriteImage(path, true);

  const file = path.split('/').pop() ?? `${name}.${format}`;
  if (opts.promptTag?.trim() || opts.studioSections?.length) {
    const sidecar: BbiImageSidecar = {
      v: 2,
      character: `绘台 · ${categoryLabel}`,
      prompt: opts.promptTag ?? '',
      seed: typeof opts.seed === 'number' && opts.seed > 0 ? opts.seed : null,
      createdAt: Date.now(),
      ...(opts.meta ? { meta: opts.meta } : {}),
      ...(opts.studioSections?.length ? { studioSections: opts.studioSections } : {}),
    };
    void uploadBase64File(sidecarFileName(file), utf8ToBase64(JSON.stringify(sidecar))).catch(() => {
      /* 侧写失败静默降级，不影响图片已落盘 */
    });
  }
  return path;
}

/** 一键将绘台成品设为指定角色的公式照封面（带时间戳新文件名防缓存，并异步清理旧封面）。 */
export async function setStudioImageAsCharCover(
  dataUrl: string,
  charName: string,
  scope: 'global' | 'chat' | 'studio' = 'chat',
): Promise<string> {
  const ctx = getContext();
  const chatId = scope === 'chat' ? String(ctx?.getCurrentChatId?.() ?? '') : '';
  const key = charPortraitKey(scope, charName, chatId);
  if (!key) throw new Error('无法确定角色封面键，请先检查角色名');
  const { base64, format } = dataUrlToParts(dataUrl);
  const safe = charName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 40) || 'char';
  const filename = `cover_${safe}_${Date.now()}`;
  const path = await uploadUserImage(CHAR_PORTRAIT_FOLDER, filename, base64, format);
  const prev = settings.charPortraits?.[key] ?? '';
  setCharPortrait(key, path);
  if (prev && prev !== path) {
    void deleteUserImage(prev).catch(() => {});
  }
  return path;
}

export interface BonusFloorBackfillPayload {
  rawPath: string;
  character: string;
  chatId: string | null;
  floor: number;
  swipeId: number;
  bonus: BonusTagMeta;
  prompt: string;
  seed: number | null;
  createdAt: number;
  meta?: GenerationMeta;
}

type BonusFloorBackfillHook = (payload: BonusFloorBackfillPayload) => void;
const bonusFloorBackfillHooks = new Set<BonusFloorBackfillHook>();

/** 注册盲盒楼层回填实时通知钩子（供盲盒联动桥监听，零循环依赖）。 */
export function addBonusFloorBackfillListener(listener: BonusFloorBackfillHook): () => void {
  bonusFloorBackfillHooks.add(listener);
  return () => {
    bonusFloorBackfillHooks.delete(listener);
  };
}

/** 一键将绘台精修成品回填为来源楼层槽位的新版本（强制同聊天 chatId 校验，绝不跨对话误写）。 */
export async function writeStudioImageBackToFloor(
  anchor: StudioFloorAnchor,
  dataUrl: string,
  seed: number | null,
  meta?: GenerationMeta,
): Promise<string> {
  const ctx = getContext();
  const currentChatId = String(ctx?.getCurrentChatId?.() ?? '').trim();
  const anchorChatId = String(anchor.chatId ?? '').trim();
  if (!currentChatId || !anchorChatId || currentChatId !== anchorChatId) {
    throw new Error('该关联楼层属于其他对话，已阻止跨对话回填');
  }
  const msg = ctx?.chat?.[anchor.floor];
  if (!ctx || !msg) throw new Error(`未找到第 ${anchor.floor + 1} 楼消息，可能已切换聊天`);
  const tags = parseImageTags(msg.mes ?? '');
  const tagText = tags[anchor.slot];
  if (!tagText) throw new Error(`第 ${anchor.floor + 1} 楼已不存在原图片槽位`);
  if (anchor.promptHash && promptHash(tagText) !== anchor.promptHash) {
    throw new Error(`第 ${anchor.floor + 1} 楼原图片槽位已变更，已阻止错位回填`);
  }

  const swipeId = typeof anchor.swipe === 'number' ? anchor.swipe : (msg.swipe_id ?? 0);
  const { format } = dataUrlToParts(dataUrl);
  // 绘台 results 为 Vue 响应式数组，item.meta 带 Proxy 包装；写进 message.extra 与派发给集邮册前
  // 必须先深拷贝脱壳为纯对象，否则酒馆 swipe() / 集邮册桥调用 structuredClone 会抛 DataCloneError
  const plainMeta: GenerationMeta | undefined = meta
    ? (JSON.parse(JSON.stringify(meta)) as GenerationMeta)
    : undefined;
  const saved = await saveImageResult(
    anchor.floor,
    swipeId,
    anchor.slot,
    tagText || serializeImageTag({ tag: 'studio', nl: '', negative: '', characters: [], size: 'portrait' }),
    seed ?? 0,
    {
      url: dataUrl,
      filename: `studio-floor-${Date.now()}.${format}`,
      format,
      revoke() {},
    },
    plainMeta,
  );
  hydrateMessage(anchor.floor, ctx);

  // 若回填目标是盲盒槽位（含 <bonus> 元数据），立即实时通知集邮册同步收入同款
  const parsed = parseImageTagContent(tagText);
  if (parsed.bonus && bonusFloorBackfillHooks.size > 0) {
    const rawChar = (msg.name || ctx.name2 || '').trim();
    const character =
      rawChar && rawChar.toLowerCase() !== 'sillytavern system' ? rawChar : '未命名角色';
    const payload: BonusFloorBackfillPayload = {
      rawPath: saved.path,
      character,
      chatId: ctx.getCurrentChatId?.() ?? null,
      floor: anchor.floor,
      swipeId,
      bonus: parsed.bonus,
      prompt: tagText,
      seed: typeof seed === 'number' ? seed : null,
      createdAt: saved.createdAt || Date.now(),
      ...(plainMeta ? { meta: plainMeta } : {}),
    };
    for (const hook of bonusFloorBackfillHooks) {
      try {
        hook(payload);
      } catch (error) {
        console.warn('[柏宝绘] 盲盒回填通知集邮册钩子异常', error);
      }
    }
  }

  return saved.path;
}

/** 调用现有副 API 渠道把一句中文灵感快速润色为 NAI Base + Characters 提示词。 */
export async function polishStudioPromptWithAi(
  idea: string,
  charNames: string[],
  signal?: AbortSignal,
): Promise<{ prompt: string; nl: string }> {
  const channelId = settings.assignments?.tagGen ?? '';
  const channel =
    settings.channels.find(c => c.id === channelId) ??
    settings.channels.find(c => c.url.trim() && c.key.trim() && c.model.trim());
  if (!channel || !channel.url.trim() || !channel.key.trim() || !channel.model.trim()) {
    throw new Error('请先在「设置 → 自动提示词」配好副 API 渠道');
  }
  const sys = [
    '你是 NovelAI V4.5 / V5 专业画师提示词助手。',
    '将用户的中文画面想法转为精准的英文 Danbooru tag 串（逗号分隔，含人数、构图、景别、光影、环境、氛围，不含画师名和质量词）以及一句简短英文自然语言描述。',
    '只输出严格 JSON：{"prompt":"...","nl":"..."}，不要输出多余解释。',
  ].join('\n');
  const userText = charNames.length
    ? `出场角色：${charNames.join('、')}\n画面想法：${idea.trim()}`
    : `画面想法：${idea.trim()}`;

  const raw = await requestCompletion(
    channel,
    [
      { role: 'system', content: sys },
      { role: 'user', content: userText },
    ],
    { signal },
  );
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const obj = JSON.parse(match[0]) as { prompt?: unknown; nl?: unknown };
      const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
      const nl = typeof obj.nl === 'string' ? obj.nl.trim() : '';
      if (prompt) return { prompt, nl };
    } catch {
      /* fallback below */
    }
  }
  return { prompt: raw.replace(/```[\s\S]*?```/g, '').trim(), nl: '' };
}

/* ==================== 绘台「清除数据」（纯本地清除图片元数据与 Alpha 隐写并按所选格式导出） ==================== */

export type StudioCleanExportFormat = 'png' | 'jpg' | 'webp';

export interface StudioCleanInspection {
  imageSrc: string;
  name: string;
  width: number;
  height: number;
  originalBytes: number;
  originalFormat: string;
  /** 是否检测到 AI 生图元数据（生图提示词 / 参数 / 角色 / 工作流 / Alpha 隐写）；普通截图 EXIF 不算在内 */
  hasMetadata: boolean;
  /** 是否存在普通图片信息（如设备/截屏 EXIF、非 AI 文本块），清洗导出时同样会一并剥离 */
  hasGenericInfo: boolean;
  details: string[];
  summary: string;
}

/**
 * 彻底清除 NAI Alpha 通道 LSB 隐写位（`stealth_pngcomp` / `stealth_pnginfo`）的纯像素处理函数：
 * - 若全图属于实底图（最小 Alpha ≥ 250，无真实半透明区域）：将所有像素 Alpha 统一归整为 255，100% 抹除隐写；
 * - 若原图含真实透明背景（如去背景 PNG，存在 Alpha < 250）：保留真实透明通道，同时将近似不透明区（≥254）归 255、
 *   半透明像素 Alpha 最低位清零（`a & 0xfe`），既不破坏透明边缘又彻底破坏隐写比特流。
 */
export function cleanAlphaStealthBits(rgba: Uint8ClampedArray | Uint8Array): {
  hadRealTransparency: boolean;
  scrubbedPixels: number;
} {
  let minAlpha = 255;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < minAlpha) {
      minAlpha = rgba[i];
      if (minAlpha < 250) break;
    }
  }
  const hadRealTransparency = minAlpha < 250;
  let scrubbedPixels = 0;

  if (!hadRealTransparency) {
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] !== 255) {
        rgba[i] = 255;
        scrubbedPixels += 1;
      }
    }
    return { hadRealTransparency: false, scrubbedPixels };
  }

  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    if (a >= 254 && a !== 255) {
      rgba[i] = 255;
      scrubbedPixels += 1;
    } else if (a > 0 && a < 254 && (a & 1) === 1) {
      rgba[i] = a & 0xfe;
      scrubbedPixels += 1;
    }
  }
  return { hadRealTransparency: true, scrubbedPixels };
}

function inferImageFormatFromBytes(bytes: Uint8Array, mime = ''): string {
  if (bytes.byteLength >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
    return 'PNG';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPG';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'WebP';
  }
  const m = mime.match(/image\/([a-z0-9+.-]+)/i);
  return m ? m[1].replace('jpeg', 'jpg').toUpperCase() : '图片';
}

/**
 * 按字节内容分级识别容器里的 AI 生图元数据与普通图片信息（纯函数，便于单测验证）：
 * - 精准区分 AI 生图元数据（NAI / A1111 / ComfyUI / 柏宝绘 EXIF / Alpha 隐写）与普通截屏/相机 EXIF 备注；
 * - 杜绝普通 JPG/PNG 截图被误报为“含生图提示词与参数”。
 */
export function classifyContainerMetadataForClean(opts: {
  bytes: Uint8Array;
  originalFormat: string;
  recipe?: {
    hasPrompt: boolean;
    sourceLabel?: string;
    characters?: unknown[];
  } | null;
}): {
  hasMetadata: boolean;
  hasGenericInfo: boolean;
  details: string[];
  summary: string;
} {
  const { bytes, originalFormat, recipe } = opts;
  const aiDetails: string[] = [];
  const genericDetails: string[] = [];

  const isJsonObjectText = (val: string | undefined): boolean => {
    const t = String(val ?? '').trim();
    if (!t.startsWith('{') || !t.endsWith('}')) return false;
    try {
      const parsed = JSON.parse(t) as unknown;
      return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    } catch {
      return false;
    }
  };

  const isAiJsonText = (val: string | undefined): boolean => {
    const t = String(val ?? '').trim();
    if (!t.startsWith('{') || !t.endsWith('}')) return false;
    try {
      const parsed = JSON.parse(t) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      const obj = parsed as Record<string, unknown>;
      return (
        obj.format === 'bbi-exif-meta' ||
        'prompt' in obj ||
        'v4_prompt' in obj ||
        'uc' in obj ||
        'negative_prompt' in obj ||
        'steps' in obj ||
        'sampler' in obj ||
        'seed' in obj ||
        'nodes' in obj
      );
    } catch {
      return false;
    }
  };

  if (originalFormat === 'PNG') {
    const pngChunks = parsePngTextChunksFromBytes(bytes);
    const entries = Object.entries(pngChunks.metadata);
    const aiKeys: string[] = [];
    const genericKeys: string[] = [];
    const aiToolText = `${pngChunks.metadata.Software ?? ''} ${pngChunks.metadata.Source ?? ''} ${pngChunks.metadata.Title ?? ''}`;
    const isAiSoftware = /novelai|stable\s*diffusion|comfyui|automatic1111|forge|invokeai|midjourney|ai\s*generated/i.test(
      aiToolText,
    );

    for (const [k, v] of entries) {
      const lower = k.toLowerCase();
      if (lower === 'parameters' && looksLikeA1111Parameters(v)) {
        aiKeys.push(k);
      } else if ((lower === 'prompt' || lower === 'workflow') && isJsonObjectText(v)) {
        aiKeys.push(k);
      } else if (lower === 'comment' && isAiJsonText(v)) {
        aiKeys.push(k);
      } else if (
        (lower === 'software' || lower === 'source' || lower === 'description' || lower === 'title') &&
        isAiSoftware
      ) {
        aiKeys.push(k);
      } else if (lower === 'generation_data' || lower === 'sd-metadata' || lower === 'invokeai_metadata') {
        aiKeys.push(k);
      } else {
        genericKeys.push(k);
      }
    }

    if (aiKeys.length) {
      aiDetails.push(`PNG 生图块（${aiKeys.slice(0, 4).join(' / ')}${aiKeys.length > 4 ? ' 等' : ''}）`);
    } else if (genericKeys.length) {
      genericDetails.push(`普通 PNG 信息（${genericKeys.slice(0, 3).join(' / ')}${genericKeys.length > 3 ? ' 等' : ''}）`);
    }
  } else if (originalFormat === 'JPG') {
    const exif = readJpegExif(bytes);
    const hasExifText = Boolean(exif && (exif.userComment || exif.imageDescription || exif.xmpText));
    if (hasExifText && !recipe?.hasPrompt) {
      genericDetails.push('普通 JPG EXIF / 截图信息');
    }
  } else if (originalFormat === 'WebP') {
    const webp = readWebpContainerChunks(bytes);
    const hasExifText = Boolean(webp && (webp.userComment || webp.imageDescription || webp.xmpText));
    if (hasExifText && !recipe?.hasPrompt) {
      genericDetails.push('普通 WebP EXIF / XMP 信息');
    }
  }

  if (recipe?.hasPrompt) {
    if (
      recipe.sourceLabel &&
      !aiDetails.some(
        d => d.includes(recipe.sourceLabel!) || (recipe.sourceLabel === 'PNG 文本块' && d.startsWith('PNG 生图块')),
      )
    ) {
      aiDetails.push(recipe.sourceLabel);
    }
    aiDetails.push(
      recipe.characters?.length
        ? `含生图提示词与 ${recipe.characters.length} 位角色信息`
        : '含生图提示词与参数',
    );
  }

  const hasMetadata = aiDetails.length > 0;
  const hasGenericInfo = !hasMetadata && genericDetails.length > 0;
  const details = hasMetadata ? aiDetails : genericDetails;
  const summary = hasMetadata
    ? `检测到生图元数据：${aiDetails.join(' · ')}`
    : hasGenericInfo
      ? `未检出生图提示词与参数（含${genericDetails.join('、')}，保存时将一并清净）`
      : '未检出生图元数据（保存时仍将重绘清净并剥离潜在隐写位）';

  return { hasMetadata, hasGenericInfo, details, summary };
}

/** 探测待清除图片的像素尺寸、原始体积及可识别的元数据条目（精准区分 AI 生图元数据与普通截图 EXIF）。 */
export async function inspectImageForMetadataClean(opts: {
  src?: string;
  blob?: Blob;
  name?: string;
}): Promise<StudioCleanInspection> {
  let blob = opts.blob ?? null;
  let imageSrc = (opts.src ?? '').trim();

  if (blob && !imageSrc) {
    imageSrc = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(blob!);
    });
  } else if (imageSrc && !blob) {
    if (imageSrc.startsWith('data:')) {
      const resp = await fetch(imageSrc);
      blob = await resp.blob();
    } else {
      const fetchUrl = normalizeFetchImageUrl(imageSrc);
      const resp = await fetch(fetchUrl, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`读取图片失败 (${resp.status})`);
      blob = await resp.blob();
      imageSrc = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取图片数据失败'));
        reader.readAsDataURL(blob!);
      });
    }
  }

  if (!blob || !imageSrc) {
    throw new Error('未能读取到有效图片');
  }

  const dim = await new Promise<{ width: number; height: number }>(resolve => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = imageSrc;
  });

  const cleanName =
    (opts.name ?? '').trim() ||
    decodeURIComponent((opts.src ?? '').split('/').pop() ?? '').replace(/\.[^.]+$/, '') ||
    'image';

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const originalFormat = inferImageFormatFromBytes(bytes, blob.type);

  let recipe: { hasPrompt: boolean; sourceLabel?: string; characters?: unknown[] } | null = null;
  try {
    recipe = await extractStudioRecipeFromBlob(blob, cleanName);
  } catch {
    recipe = null;
  }

  const classified = classifyContainerMetadataForClean({
    bytes,
    originalFormat,
    recipe,
  });

  return {
    imageSrc,
    name: cleanName,
    width: dim.width,
    height: dim.height,
    originalBytes: bytes.byteLength,
    originalFormat,
    hasMetadata: classified.hasMetadata,
    hasGenericInfo: classified.hasGenericInfo,
    details: classified.details,
    summary: classified.summary,
  };
}

/**
 * 纯本地浏览器重绘清除全部元数据（PNG 文本块 / EXIF / XMP / Alpha LSB 隐写）并按目标格式导出干净 Blob。
 */
export async function stripImageMetadataToBlob(
  imageSrc: string,
  opts: {
    format: StudioCleanExportFormat;
    quality?: number;
    name?: string;
  },
): Promise<{
  blob: Blob;
  filename: string;
  width: number;
  height: number;
  scrubbedStealthPixels: number;
}> {
  const src = imageSrc.trim();
  if (!src) throw new Error('请先选择待清除数据的图片');

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      el.crossOrigin = 'anonymous';
    }
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('加载图片失败，无法清除元数据'));
    el.src = src.startsWith('data:') || src.startsWith('blob:') ? src : normalizeFetchImageUrl(src);
  });

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('无法识别图片像素尺寸');

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas 图像处理');

  const format = opts.format;
  const quality = Math.max(0.5, Math.min(1, opts.quality ?? 0.95));

  if (format === 'jpg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);

  let scrubbedStealthPixels = 0;
  if (format === 'png' || format === 'webp') {
    const frame = ctx.getImageData(0, 0, w, h);
    const res = cleanAlphaStealthBits(frame.data);
    scrubbedStealthPixels = res.scrubbedPixels;
    if (res.scrubbedPixels > 0) {
      ctx.putImageData(frame, 0, 0);
    }
  }

  const mime =
    format === 'jpg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      b => {
        if (b) resolve(b);
        else reject(new Error(`浏览器不支持导出 ${format.toUpperCase()} 格式`));
      },
      mime,
      format === 'png' ? undefined : quality,
    );
  });

  canvas.width = 1;
  canvas.height = 1;

  const baseName = (opts.name ?? 'image')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .replace(/\.[^.]+$/, '')
    .slice(0, 64) || 'image';
  const ext = format === 'jpg' ? 'jpg' : format === 'webp' ? 'webp' : 'png';
  const filename = `${baseName}_clean.${ext}`;

  return { blob, filename, width: w, height: h, scrubbedStealthPixels };
}

/** 批量导出时为重名图片自动追加 `_2` / `_3` 后缀，确保打包 ZIP 中每张图零覆盖。 */
export function deduplicateCleanFilename(filename: string, usedNames: Set<string>): string {
  const safe = filename.trim() || 'image_clean.png';
  const key = safe.toLowerCase();
  if (!usedNames.has(key)) {
    usedNames.add(key);
    return safe;
  }
  const dot = safe.lastIndexOf('.');
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  let idx = 2;
  while (usedNames.has(`${stem}_${idx}${ext}`.toLowerCase())) {
    idx += 1;
  }
  const unique = `${stem}_${idx}${ext}`;
  usedNames.add(unique.toLowerCase());
  return unique;
}

/**
 * 将多张已完成元数据清洗的图片按 STORE(0 级无损快速)模式纯本地打包为单个 ZIP，
 * 避免浏览器批量弹出多文件下载被拦截，同时自动解决同名文件冲突。
 */
export function packCleanedImagesToZip(
  items: ReadonlyArray<{ filename: string; bytes: Uint8Array }>,
): { blob: Blob; fileCount: number; filenames: string[] } {
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
  const used = new Set<string>();
  const filenames: string[] = [];

  for (const item of items) {
    if (!item.bytes?.byteLength) continue;
    const uniqueName = deduplicateCleanFilename(item.filename, used);
    entries[uniqueName] = [item.bytes, { level: 0 }];
    filenames.push(uniqueName);
  }

  if (!filenames.length) {
    throw new Error('没有可打包的已清洗图片');
  }

  const zipped = zipSync(entries);
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return {
    blob: new Blob([copy], { type: 'application/zip' }),
    fileCount: filenames.length,
    filenames,
  };
}
