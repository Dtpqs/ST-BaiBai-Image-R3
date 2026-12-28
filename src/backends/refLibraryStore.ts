/**
 * 统一「参考大库」之精准参考（Precise Reference）与图生图底图存储。
 *
 * 与 `vibeStore.ts` 保持同一存储架构：
 * - 轻量索引（id / 名称 / 类型 / 分组 / 默认强度 / 路径）落入冬雪版独立文件仓 `winterSnowStore`；
 * - 大图本体 JSON 与小缩略图优先落入 ST `user/files/`，失败时自动回退浏览器 IndexedDB，绝不膨胀 `settings.json`。
 * - 同时提供官方要求的精准参考黑边填充（Padding）纯工具函数：自动等比缩放居中填充至
 *   `1024×1536`（竖）/ `1536×1024`（横）/ `1472×1472`（方）。
 */

import { utf8ToBase64 } from '@/base64';
import { deleteUploadedFile, uploadBase64File } from '@/floor/upload';
import { randomUuid } from '@/randomUuid';

export type NaiRefAssetKind = 'precise' | 'img2img';

/**
 * NAI 官方精准参考类型：
 * - `character`: 角色参考（V4.5 / V5）
 * - `style`: 画风参考（V4.5 / V5）
 * - `character&style`: 角色+画风参考（V4.5 / V5）
 * - `costume`: 服装参考（V5 独占）
 */
export type NaiPreciseRefType = 'character' | 'style' | 'character&style' | 'costume';

export const NAI_PRECISE_REF_TYPES: { value: NaiPreciseRefType; label: string; shortLabel: string; v5Only?: boolean }[] = [
  { value: 'character', label: '角色参考', shortLabel: '角色' },
  { value: 'style', label: '画风参考', shortLabel: '画风' },
  { value: 'character&style', label: '角色+画风', shortLabel: '角色+画风' },
  { value: 'costume', label: '服装参考 (V5)', shortLabel: '服装', v5Only: true },
];

export interface NaiRefAsset {
  id: string;
  name: string;
  kind: NaiRefAssetKind;
  /** 分组名（空串 = 未分组） */
  group: string;
  /** ST user/files 下的 JSON 数据路径，或 `idb:` 开头的本地回退键 */
  dataPath: string;
  /** ST user/files 下的小缩略图路径；本地回退时为空 */
  thumbnailPath: string;
  width: number;
  height: number;
  /** 精准参考默认类型（kind==='precise' 生效） */
  refType: NaiPreciseRefType;
  /** 精准参考默认强度 (0~1) */
  strength: number;
  /** V4.5 精准参考默认忠实度 Fidelity (0~1) */
  fidelity: number;
  /** V5 精准参考默认「偏好同服装」开关 */
  preferSameOutfit: boolean;
  /** 可选关联的角色名（便于和角色管理页联动） */
  linkedCharName?: string;
  createdAt: number;
}

export interface NaiRefAssetData {
  /** 原图纯 base64（不含 data: 前缀） */
  image: string;
  /** 缩略图 dataURL */
  thumbnail: string;
  /** 图片 MIME（如 image/png / image/jpeg） */
  mime: string;
}

/** 方案或绘台上挂载的一条精准参考引用。 */
export interface NaiPreciseRefBinding {
  /** 参考大库中的资产 id；若是临时直连角色公式照，则以 `char:` 前缀标识 */
  refId: string;
  refType: NaiPreciseRefType;
  strength: number;
  fidelity: number;
  preferSameOutfit: boolean;
}

const FETCH_TIMEOUT_MS = 20_000;
const LOCAL_DB_NAME = 'baibai_image_ref_library';
const LOCAL_DB_VERSION = 1;
const LOCAL_STORE_NAME = 'refs';
const LOCAL_PATH_PREFIX = 'idb:';

let localDbPromise: Promise<IDBDatabase> | null = null;

function openLocalDb(): Promise<IDBDatabase> {
  if (localDbPromise) return localDbPromise;
  localDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE_NAME)) {
        db.createObjectStore(LOCAL_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打开参考库本地存储失败'));
    request.onblocked = () => reject(new Error('参考库本地存储被其他页面占用'));
  });
  return localDbPromise;
}

async function writeLocalData(key: string, data: NaiRefAssetData): Promise<string> {
  const db = await openLocalDb();
  const plain = JSON.parse(JSON.stringify(data)) as NaiRefAssetData;
  await new Promise<void>((resolve, reject) => {
    const req = db.transaction(LOCAL_STORE_NAME, 'readwrite').objectStore(LOCAL_STORE_NAME).put(plain, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('写入参考库本地存储失败'));
  });
  return `${LOCAL_PATH_PREFIX}${key}`;
}

async function readLocalData(path: string): Promise<NaiRefAssetData> {
  const db = await openLocalDb();
  const key = path.slice(LOCAL_PATH_PREFIX.length);
  return new Promise((resolve, reject) => {
    const req = db.transaction(LOCAL_STORE_NAME, 'readonly').objectStore(LOCAL_STORE_NAME).get(key);
    req.onsuccess = () => {
      const data = req.result as NaiRefAssetData | undefined;
      if (data) resolve(data);
      else reject(new Error('参考图本地数据不存在'));
    };
    req.onerror = () => reject(req.error ?? new Error('读取参考库本地存储失败'));
  });
}

async function deleteLocalData(path: string): Promise<void> {
  const db = await openLocalDb();
  const key = path.slice(LOCAL_PATH_PREFIX.length);
  await new Promise<void>((resolve, reject) => {
    const req = db.transaction(LOCAL_STORE_NAME, 'readwrite').objectStore(LOCAL_STORE_NAME).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('删除参考库本地数据失败'));
  });
}

function safeFileKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
}

function dataUrlBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma === -1 ? dataUrl : dataUrl.slice(comma + 1);
}

export const PRECISE_REF_MAX_STRENGTH = 5;

export function clampRefUnit(raw: unknown, def: number): number {
  const v = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 100) / 100 : def;
}

/** 精准参考强度：官方 V5 支持 0 ~ 5 区间。 */
export function clampRefStrength(raw: unknown, def = 0.6): number {
  const v = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(v)
    ? Math.round(Math.min(PRECISE_REF_MAX_STRENGTH, Math.max(0, v)) * 100) / 100
    : def;
}

export function normalizePreciseRefType(raw: unknown): NaiPreciseRefType {
  if (raw === 'character' || raw === 'style' || raw === 'character&style' || raw === 'costume') {
    return raw;
  }
  return 'character';
}

export async function saveRefAssetFiles(
  data: NaiRefAssetData,
  key = '',
): Promise<{ dataPath: string; thumbnailPath: string }> {
  const safeKey = safeFileKey(key) || randomUuid();
  try {
    const json = JSON.stringify(data);
    const dataPath = await uploadBase64File(`bbi-ref-${safeKey}.json`, utf8ToBase64(json));
    let thumbnailPath = '';
    if (data.thumbnail) {
      try {
        const format = data.thumbnail.match(/^data:image\/([^;,]+)/i)?.[1]?.toLowerCase();
        const ext = format === 'jpeg' ? 'jpg' : format || 'jpg';
        thumbnailPath = await uploadBase64File(`bbi-ref-thumb-${safeKey}.${ext}`, dataUrlBase64(data.thumbnail));
      } catch (err) {
        await deleteUploadedFile(dataPath).catch(() => {});
        throw err;
      }
    }
    return { dataPath, thumbnailPath };
  } catch (error) {
    console.warn('[柏宝绘] 参考图写入 ST 文件存储失败，回退浏览器 IndexedDB:', error);
    return { dataPath: await writeLocalData(safeKey, data), thumbnailPath: '' };
  }
}

export async function loadRefAssetData(asset: Pick<NaiRefAsset, 'dataPath' | 'name'>): Promise<NaiRefAssetData> {
  if (!asset.dataPath) throw new Error(`参考图「${asset.name}」缺少数据文件`);
  if (asset.dataPath.startsWith(LOCAL_PATH_PREFIX)) return readLocalData(asset.dataPath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(asset.dataPath, { cache: 'no-store', signal: controller.signal });
    if (!resp.ok) throw new Error(`读取参考图「${asset.name}」失败 (${resp.status})`);
    const raw = (await resp.json()) as Partial<NaiRefAssetData>;
    return {
      image: typeof raw.image === 'string' ? raw.image : '',
      thumbnail: typeof raw.thumbnail === 'string' ? raw.thumbnail : '',
      mime: typeof raw.mime === 'string' ? raw.mime : 'image/png',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteRefAssetFiles(asset: Pick<NaiRefAsset, 'dataPath' | 'thumbnailPath'>): Promise<void> {
  if (asset.dataPath.startsWith(LOCAL_PATH_PREFIX)) {
    await deleteLocalData(asset.dataPath).catch(() => {});
    return;
  }
  if (asset.dataPath) await deleteUploadedFile(asset.dataPath).catch(() => {});
  if (asset.thumbnailPath) await deleteUploadedFile(asset.thumbnailPath).catch(() => {});
}

/* ==================== 官方精准参考画布尺寸选择与模型分流预处理 ==================== */

/**
 * NAI V5 精准参考官方 97 档约 1MP 分辨率桶表 (宽, 高)，与官方 Web / Plana 严格对齐。
 */
export const NAI_V5_PRECISE_REF_BUCKETS: ReadonlyArray<readonly [number, number]> = [
  [256, 4096], [256, 4032], [256, 3968], [256, 3904], [256, 3840], [256, 3776], [256, 3712],
  [256, 3648], [256, 3584], [256, 3520], [256, 3456], [256, 3392], [256, 3328],
  [320, 3264], [320, 3200], [320, 3136], [320, 3072], [320, 3008], [320, 2944], [320, 2880],
  [320, 2816], [320, 2752],
  [384, 2688], [384, 2624], [384, 2560], [384, 2496], [384, 2432], [384, 2368],
  [448, 2304], [448, 2240], [448, 2176], [448, 2112],
  [512, 2048], [512, 1984], [512, 1920], [512, 1856],
  [576, 1792], [576, 1728], [576, 1664],
  [640, 1600], [640, 1536],
  [704, 1472], [704, 1408],
  [768, 1344], [768, 1280],
  [832, 1216], [896, 1152], [960, 1088],
  [1024, 1024],
  [1088, 960], [1152, 896], [1216, 832],
  [1280, 768], [1344, 768],
  [1408, 704], [1472, 704],
  [1536, 640], [1600, 640],
  [1664, 576], [1728, 576], [1792, 576],
  [1856, 512], [1920, 512], [1984, 512], [2048, 512],
  [2112, 448], [2176, 448], [2240, 448], [2304, 448],
  [2368, 384], [2432, 384], [2496, 384], [2560, 384], [2624, 384], [2688, 384],
  [2752, 320], [2816, 320], [2880, 320], [2944, 320], [3008, 320], [3072, 320], [3136, 320],
  [3200, 320], [3264, 320],
  [3328, 256], [3392, 256], [3456, 256], [3520, 256], [3584, 256], [3648, 256], [3712, 256],
  [3776, 256], [3840, 256], [3904, 256], [3968, 256], [4032, 256], [4096, 256],
];

/** V5 精确参考选桶：按对数宽高比距离最小匹配官方 97 档约 1MP 桶表。 */
export function pickV5PreciseRefBucket(width: number, height: number): { width: number; height: number } {
  if (!width || !height) return { width: 1024, height: 1024 };
  const targetLog = Math.log(Math.max(width, 1) / Math.max(height, 1));
  let best = NAI_V5_PRECISE_REF_BUCKETS[0];
  let bestDiff = Infinity;
  for (const bucket of NAI_V5_PRECISE_REF_BUCKETS) {
    const diff = Math.abs(targetLog - Math.log(bucket[0] / bucket[1]));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = bucket;
    }
  }
  return { width: best[0], height: best[1] };
}

export interface V5PreciseRefLayout {
  bucketW: number;
  bucketH: number;
  resizeW: number;
  resizeH: number;
  left: number;
  top: number;
  /** 源图宽高是否已严格命中目标桶（命中且本身已是 PNG 时可跳过重绘零损直出） */
  exactMatch: boolean;
}

/**
 * V5 精准参考 Cover 居中裁切几何计算（对齐官方 Web / Plana `floor(x + 0.5)` 取整与整数居中偏移）。
 */
export function computeV5PreciseRefLayout(width: number, height: number): V5PreciseRefLayout {
  const w = Math.max(1, Math.round(width || 1024));
  const h = Math.max(1, Math.round(height || 1024));
  const bucket = pickV5PreciseRefBucket(w, h);
  const bw = bucket.width;
  const bh = bucket.height;
  if (w === bw && h === bh) {
    return {
      bucketW: bw,
      bucketH: bh,
      resizeW: bw,
      resizeH: bh,
      left: 0,
      top: 0,
      exactMatch: true,
    };
  }
  const scale = Math.max(bw / w, bh / h);
  const resizeW = Math.max(Math.floor(w * scale + 0.5), bw);
  const resizeH = Math.max(Math.floor(h * scale + 0.5), bh);
  const left = Math.floor((resizeW - bw) / 2);
  const top = Math.floor((resizeH - bh) / 2);
  return {
    bucketW: bw,
    bucketH: bh,
    resizeW,
    resizeH,
    left,
    top,
    exactMatch: false,
  };
}

/**
 * 按原图宽高比选择 NovelAI 精准参考目标画布尺寸：
 * - 传入 V5 模型（`nai-diffusion-5*`）：走官方 97 档约 1MP 分桶表；
 * - 未传模型或 V4.5 模型：走 V4.5 规范（偏竖 1024×1536 / 偏横 1536×1024 / 方形 1472×1472）。
 */
export function pickPreciseRefCanvasSize(
  width: number,
  height: number,
  model?: string,
): { width: number; height: number } {
  if (model && /^nai-diffusion-5/i.test(model)) {
    return pickV5PreciseRefBucket(width, height);
  }
  if (!width || !height) return { width: 1472, height: 1472 };
  const ratio = width / height;
  if (ratio < 0.85) return { width: 1024, height: 1536 };
  if (ratio > 1.18) return { width: 1536, height: 1024 };
  return { width: 1472, height: 1472 };
}

/**
 * 在浏览器端按目标模型将任意图片 URL / dataURL 预处理为官方精准参考 PNG base64（不含 data: 前缀）：
 * - NAI V5：按 97 档约 1MP 桶表无黑边 Cover 居中裁切（不填黑底、完整保留透明通道）；若源图已是 PNG 且尺寸恰好命中目标桶，直接零损直出不重绘；
 * - NAI V4.5（及默认缺省）：等比 contain 缩放并黑边居中填充至 1024×1536 / 1536×1024 / 1472×1472。
 * 在纯 Node 单测环境下若无 document，直接原样剥离前缀返回。
 */
export async function preparePreciseRefBase64(
  imageSrc: string,
  modelOrOpts?: string | { model?: string },
): Promise<string> {
  const src = imageSrc.trim();
  if (!src) throw new Error('参考图片不能为空');
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return dataUrlBase64(src);
  }
  const model = typeof modelOrOpts === 'string' ? modelOrOpts : (modelOrOpts?.model ?? '');
  const useV5Bucket = /^nai-diffusion-5/i.test(model);

  const isRelUserPath = /^user\//i.test(src);
  const normalizedSrc =
    src.startsWith('data:') || src.startsWith('http') || src.startsWith('/') || src.startsWith('blob:')
      ? src
      : isRelUserPath
        ? `/${src.split('/').map(seg => {
            try {
              return encodeURIComponent(decodeURIComponent(seg));
            } catch {
              return encodeURIComponent(seg);
            }
          }).join('/')}`
        : `data:image/png;base64,${src}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('加载精准参考图片失败'));
    el.src = normalizedSrc;
  });

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  if (useV5Bucket) {
    const layout = computeV5PreciseRefLayout(srcW, srcH);
    const rawB64 = dataUrlBase64(normalizedSrc);
    // 源图恰好命中 V5 桶尺寸且入参字节魔数确认已是标准 PNG（iVBORw0KGgo）时直接免重绘零损发出
    if (layout.exactMatch && rawB64.startsWith('iVBORw0KGgo')) {
      return rawB64;
    }

    const canvas = document.createElement('canvas');
    canvas.width = layout.bucketW;
    canvas.height = layout.bucketH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 Canvas 2D');

    ctx.clearRect(0, 0, layout.bucketW, layout.bucketH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, -layout.left, -layout.top, layout.resizeW, layout.resizeH);

    const outDataUrl = canvas.toDataURL('image/png');
    canvas.width = 1;
    canvas.height = 1;
    return dataUrlBase64(outDataUrl);
  }

  const target = pickPreciseRefCanvasSize(srcW, srcH);

  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D');

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, target.width, target.height);

  const scale = Math.min(target.width / srcW, target.height / srcH);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  const offsetX = Math.round((target.width - drawW) / 2);
  const offsetY = Math.round((target.height - drawH) / 2);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

  const outDataUrl = canvas.toDataURL('image/png');
  // 主动清画布释放移动端 WebView 内存
  canvas.width = 1;
  canvas.height = 1;
  return dataUrlBase64(outDataUrl);
}
