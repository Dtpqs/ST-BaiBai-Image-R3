import { unzipSync } from 'fflate';
import {
  ensureComicPanelPositiveAnchor,
  hasExplicitComicPanelAnchor,
  stripChibiOnlyNegatives,
  stripComicConflictNegatives,
} from '@/autoTag/comicStoryboard';
import {
  appendNoHumansNegativeShield,
  detectNoHumansShieldMode,
  extractLeadingNoHumansPrompt,
  hasPositiveInSceneTextIntent,
  stripFacePortraitTagsFromArtist,
  stripInSceneTextConflictNegatives,
  stripNoTextFromPositiveTags,
  type NoHumansShieldMode,
} from '@/autoTag/immersiveDirector';
import { randomUuid } from '@/randomUuid';

import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { ComfyImageResult } from '@/backends/comfyui';
import { resolveNaiSubscriptionUrl, parseNaiSubscriptionPayload } from '@/backends/naiAnlas';
import { normalizeCharCenter, snapCenterToGrid } from '@/backends/naiPromptTools';
import {
  parseRetryAfter,
  runNaiWithRetry,
  type NaiRetryInfo,
} from '@/backends/naiRateLimit';
import {
  clampRefStrength,
  clampRefUnit,
  normalizePreciseRefType,
  type NaiPreciseRefType,
} from '@/backends/refLibraryStore';
import { parseSize, pickSize, type Orientation } from '@/backends/size';
import { clampVibeStrength, loadVibeData } from '@/backends/vibeStore';
import type { GenerationArtist, GenerationMeta, GenerationParams, GenerationVibe } from '@/generationMeta';
import type {
  NaiArtistPreset,
  NaiRunConfig,
  NaiVibe,
  NaiVibeData,
  NaiVibeEncodings,
} from '@/state/settings';

/**
 * NovelAI 生图后端(浏览器直连,协议与官方 image.novelai.net 一致)。
 * url 可指向任意兼容站:官方/镜像/第三方转发,端点自动补 /ai 前缀。
 *
 * 参考 st-chatu8 的实现口径:
 * - 生图 POST {base}/ai/generate-image,body {input, model, action:'generate', parameters}。
 * - 响应是 zip(stream: 'msgpack'),解出第一张图。
 * - NAI3 的 vibe 直接发参考原图;NAI4/4.5 必须先经 /ai/encode-vibe 编码,
 *   生成时以 reference_image_multiple_cached(uuid + 编码数据) 形式叠加。
 * - .naiv4vibe 文件格式与官方互通(encodings 按模型 key 分组)。
 */

export class NaiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /**
     * 对方 Retry-After 换算出的毫秒数(没给则 null)。
     * 由 naiRateLimit 的重试器当退避下界用 —— 这是「该等多久」最权威的一手信息,
     * 扔掉它就只能凭指数退避瞎猜。
     */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'NaiError';
  }
}

/* ============ 常量表(与 st-chatu8 / NAI 官方前端同口径) ============ */

export const NAI_SAMPLERS: { value: string; label: string }[] = [
  { value: 'k_euler', label: 'Euler' },
  { value: 'k_euler_ancestral', label: 'Euler Ancestral' },
  { value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral' },
  { value: 'k_dpmpp_2m', label: 'DPM++ 2M' },
  { value: 'k_dpmpp_2m_sde', label: 'DPM++ 2M SDE' },
  { value: 'k_dpmpp_sde', label: 'DPM++ SDE' },
  { value: 'ddim_v3', label: 'DDIM V3' },
];

export const NAI_NOISE_SCHEDULES: { value: string; label: string }[] = [
  { value: 'karras', label: 'Karras(推荐)' },
  { value: 'native', label: 'Native' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'polyexponential', label: 'Polyexponential' },
];

/** 各模型官方质量词，拼到正向提示词末尾;用户在面板改过则用其覆盖值。 */
const QUALITY_TAGS: Record<string, string> = {
  'nai-diffusion-5-full': 'very aesthetic, masterpiece, no text',
  'nai-diffusion-5-full-medium': 'very aesthetic, masterpiece, no text',
  'nai-diffusion-5-curated': 'very aesthetic, masterpiece, no text',
  'nai-diffusion-4-5-full': 'location, very aesthetic, masterpiece, no text',
  'nai-diffusion-4-5-curated': 'location, masterpiece, no text, -0.8::feet::, rating:general',
  'nai-diffusion-4-full': 'no text, best quality, very aesthetic, absurdres',
  'nai-diffusion-4-curated-preview': 'rating:general, best quality, very aesthetic, absurdres',
  'nai-diffusion-3': 'best quality, amazing quality, very aesthetic, absurdres',
};

/**
 * 各模型官方 Heavy 负面词，作为无需用户选择的通用默认;用户改过则用其覆盖值。
 * 5-full 在官方基线后额外串一条插件精选的通用负面层:只排画质/解剖/水印等**缺陷**,
 * 不含题材、风格、身材、画师偏好——那些会跟用户的正向词和画师串长期打架。
 * 5-full-medium 的负面词由官方固定为 Heavy 预设(见 naiFixedSettings),不串插件层。
 * 其余模型维持官方基线不动。
 */
const DEFAULT_UNDESIRED_CONTENT: Record<string, string> = {
  'nai-diffusion-5-full':
    'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, text, watermark, signature, username, artist name, bad anatomy, bad hands, bad feet, extra digits, fewer digits, extra fingers, fused fingers, extra limbs, missing limbs, long neck, blurry, poorly drawn, unfinished, plastic skin, waxy skin, oversaturated, washed out',
  'nai-diffusion-5-full-medium':
    'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
  'nai-diffusion-5-curated':
    'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
  'nai-diffusion-3':
    'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]',
  'nai-diffusion-4-full':
    'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page',
  'nai-diffusion-4-curated-preview':
    'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, logo, dated, signature, multiple views, gigantic breasts, white blank page, blank page',
  'nai-diffusion-4-5-curated':
    'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
  'nai-diffusion-4-5-full':
    'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
};

/**
 * 某模型的官方质量词 / 官方 Heavy 负面词。面板拿它做「未自定义」时的显示内容
 * 与「恢复默认」的目标,故必须导出:否则用户看不到实际生效的词(改动前的老问题)。
 */
export function naiDefaultQualityTags(model: string): string {
  return QUALITY_TAGS[model] ?? '';
}

export function naiDefaultUndesired(model: string): string {
  return DEFAULT_UNDESIRED_CONTENT[model] ?? '';
}

/** variety boost 的 magic 常数(st-chatu8 同口径):按像素量相对参考分辨率缩放。 */
const REFERENCE_PIXEL_COUNT = 1011712;
const SIGMA_MAGIC_NUMBER = 19;
const SIGMA_MAGIC_NUMBER_V4_5 = 58;

export function isNai5(model: string): boolean {
  return model.includes('nai-diffusion-5');
}

/**
 * 官方锁死的采样参数(官方前端模型能力表里的 fixedSettings)。目前只有 V5 Full 的
 * Medium 档(官方叫「Medium Effort」):更快、更省 Anlas,代价是步数、采样器、负面词
 * 都由官方定死、不支持 CFG Rescale。官方前端对它直接隐藏这几项、发请求时强行改写,
 * 用户自填的负面词与角色负面词一律清空——这里照抄同一口径,不赌服务端收不收自定义值。
 * 其余模型 → null。
 */
export interface NaiFixedSettings {
  steps: number;
  sampler: string;
}

export function naiFixedSettings(model: string): NaiFixedSettings | null {
  return model.includes('nai-diffusion-5-full-medium') ? { steps: 14, sampler: 'k_euler_ancestral' } : null;
}

/**
 * V5 不支持 Vibe Transfer(官方未开放)。早先按「V5 也有 v5full 编码键」当成支持,
 * 结果 V5 用户照样被引导去上传编码、出图时把编码发过去。vibeModelKey 的 v5 键留着只为
 * 读写官方 .naiv4vibe 文件时不丢数据,不代表能用。
 */
export function naiSupportsVibes(model: string): boolean {
  return isNai3(model) || isNai4Family(model);
}

/**
 * V4.5 / V5 支持官方精准参考（Precise Reference / Director Reference）；
 * 官方能力表中 `nai-diffusion-5-full-medium`（Medium Effort）不支持精准参考，发送会触发 400。
 */
export function naiSupportsPreciseRef(model: string): boolean {
  if (model.includes('nai-diffusion-5-full-medium')) return false;
  return isNai45(model) || isNai5(model);
}

/** 局部重绘是否支持调节重绘强度（官方能力表：V5 Full Medium 恒锁定 1.0，其余 V4/4.5/V5 支持）。 */
export function naiSupportsInpaintStrength(model: string): boolean {
  return !model.includes('nai-diffusion-5-full-medium');
}

/** 仅 V5 支持官方服装参考（Outfit / costume）与「偏好同服装」开关。 */
export function naiSupportsOutfitRef(model: string): boolean {
  return isNai5(model);
}

/**
 * 局部重绘（action: 'infill'）需使用对应模型的 `-inpainting` 变体：
 * - `nai-diffusion-5-full` → `nai-diffusion-5-full-inpainting`
 * - `nai-diffusion-5-full-medium` → `nai-diffusion-5-full-medium-inpainting`
 * - `nai-diffusion-5-curated` → 官方暂无独立 V5 Curated 重绘模型，按官方网页端一致回退至 `nai-diffusion-4-5-curated-inpainting`
 */
export function naiInpaintModel(model: string): string {
  const m = model.trim();
  if (!m || m.endsWith('-inpainting')) return m;
  if (m === 'nai-diffusion-5-curated') return 'nai-diffusion-4-5-curated-inpainting';
  return `${m}-inpainting`;
}

const NAI_V5_SAMPLERS = new Set([
  'k_euler_ancestral',
  'k_euler',
  'k_dpmpp_2s_ancestral',
  'k_dpmpp_2m_sde',
  'k_dpmpp_2m',
  'k_dpmpp_sde',
]);

export function naiSamplers(model: string): { value: string; label: string }[] {
  return isNai5(model) ? NAI_SAMPLERS.filter(sampler => NAI_V5_SAMPLERS.has(sampler.value)) : NAI_SAMPLERS;
}

export function isNai45(model: string): boolean {
  return model.includes('nai-diffusion-4-5');
}

/**
 * 该模型是否走「Base Prompt + 原生 Character Prompts + 自然语言」这套协议。
 *
 * 边界是 4.5 而不是整个 v4 系:自然语言是 4.5 才引入的,原版 NAI4
 * (nai-diffusion-4-full / 4-curated-preview)只吃 tag。给它发英文 nl 句子
 * 属于未验证行为,故保持原样走单串 tag 规范。
 *
 * ⚠ 不要改回 isNai5:char_captions 所在的字段本来就叫 v4_prompt,这套结构是 V4 时代的
 * 协议,V5 只是继承。曾经按 isNai5 卡过,导致 4.5 明明支持却一条角色提示都发不出去。
 */
export function naiSupportsCharacterPrompts(model: string): boolean {
  return isNai45(model) || isNai5(model);
}

export function isNai4Family(model: string): boolean {
  return model.includes('nai-diffusion-4');
}

function isNai3(model: string): boolean {
  return model === 'nai-diffusion-3';
}

/**
 * skip_cfg_above_sigma（Variety+ 多样性增强）：
 * - 关 → null；
 * - NAI V5：对齐官方 Web / Plana 恒发固定值 58；
 * - NAI 4 / 4.5：按像素量相对参考分辨率缩放。
 */
export function skipCfgAboveSigma(width: number, height: number, model: string, varietyBoost: boolean): number | null {
  if (!varietyBoost) return null;
  if (isNai5(model)) return SIGMA_MAGIC_NUMBER_V4_5;
  const magic = isNai45(model) ? SIGMA_MAGIC_NUMBER_V4_5 : SIGMA_MAGIC_NUMBER;
  return Math.pow((width * height) / REFERENCE_PIXEL_COUNT, 0.5) * magic;
}

const TRANSPARENT_BG_INTENT_RE = /\btransparent\s+background\b/i;

/** 检测主正向词或任一角色正向词是否包含 `transparent background`（V5 官方透明背景直出触发词）。 */
export function hasTransparentBackgroundIntent(
  basePrompt: string,
  characters: ReadonlyArray<Pick<ImageCharacterPrompt, 'tag' | 'nl'>> = [],
): boolean {
  if (TRANSPARENT_BG_INTENT_RE.test(basePrompt)) return true;
  return characters.some(
    ch => TRANSPARENT_BG_INTENT_RE.test(ch.tag ?? '') || TRANSPARENT_BG_INTENT_RE.test(ch.nl ?? ''),
  );
}

/* ============ 地址与基础工具 ============ */

/**
 * 拼端点:base 去掉尾斜杠后补 /ai/<path>;base 本身已是完整端点
 * (以 /ai/<path> 或 /<path> 结尾)时原样使用,方便第三方站给整段 URL。
 */
export function naiEndpoint(url: string, path: string): string {
  const base = url.trim().replace(/\/+$/, '');
  if (!base) throw new NaiError('请先填写 NAI 接口地址');
  const seg = path.replace(/^\/+/, '');
  if (base.endsWith(`/ai/${seg}`) || base.endsWith(`/${seg}`)) return base;
  return `${base}/ai/${seg}`;
}

export interface NaiSize {
  width: number;
  height: number;
}

/** 解析「832×1216 / 832x1216」;默认要求宽高为 64 的倍数、256–2048；Enhance 放大重绘开启 allowEnhanceSize 时放宽至 32 倍数与官方 3145728 总像素上限（如官方特判 832×1216 的 1.5× = 1248×1824）。 */
export function parseResolution(text: string, allowEnhanceSize = false): NaiSize {
  const size = parseSize(text);
  if (!size) throw new NaiError(`分辨率格式无效:${text || '(空)'};应如 832×1216`);
  const { width, height } = size;
  const grid = allowEnhanceSize ? 32 : 64;
  if (width % grid !== 0 || height % grid !== 0) {
    throw new NaiError(`分辨率 ${width}×${height} 不是 ${grid} 的倍数`);
  }
  const maxEdge = allowEnhanceSize ? 3072 : 2048;
  if (width < 256 || height < 256 || width > maxEdge || height > maxEdge) {
    throw new NaiError(`分辨率 ${width}×${height} 超出 NAI 允许范围(256–${maxEdge})`);
  }
  if (allowEnhanceSize && width * height > 3_145_728) {
    throw new NaiError(`分辨率 ${width}×${height} 超出 NAI 放大重绘总像素上限(3,145,728)`);
  }
  return { width, height };
}

/** NAI 种子是 32 位无符号整数(与 ComfyUI 的 2^53 不同,不能复用 randomSeed)。 */
export function naiRandomSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ============ payload 构造(纯函数,可测) ============ */

/** 已经过官方黑边填充预处理、可直接发往 NAI 的单条精准参考。 */
export interface NaiResolvedPreciseRef {
  /** 纯 PNG base64（不含 data: 前缀） */
  imageBase64: string;
  refType: NaiPreciseRefType;
  /** 强度 0~1 */
  strength: number;
  /** V4.5 忠实度 Fidelity 0~1 */
  fidelity?: number;
  /** V5 偏好同服装开关 */
  preferSameOutfit?: boolean;
  /** 便于日志/告警识别的名称 */
  name?: string;
}

/** 图生图参数（action: 'img2img'，含官方 Enhance 放大重绘）。 */
export interface NaiImg2ImgOptions {
  /** 底图纯 base64（不含 data: 前缀） */
  image: string;
  /** 变化强度 0.01~0.99 */
  strength: number;
  /** 额外噪声 0~0.99 */
  noise: number;
  /** V5 官方 Max ✨ 放大重绘标记（为 true 时发送原图尺寸 + upscaled_enhance: true，由服务端放大到像素上限并精修） */
  upscaledEnhance?: boolean;
  /** 为 true 时允许 Enhance 放大后的 32 倍数 / 大尺寸分辨率通过本地校验 */
  allowEnhanceSize?: boolean;
  extraNoiseSeed?: number;
}

/** 局部重绘参数（action: 'infill'，对齐官方 Web 与 Plana 协议）。 */
export interface NaiInfillOptions {
  /** 原图纯 base64 */
  image: string;
  /** 黑白遮罩 PNG 纯 base64（白色 = 重绘区域，黑色 = 保留区域，8×8 网格对齐） */
  mask: string;
  /** 重绘强度 0.01~1.0（写入 inpaintImg2ImgStrength，且 < 1 时附带嵌套 img2img 块） */
  strength: number;
  /** 可选兼容字段：重绘模式下固定向官方发送 noise: 0，防止图生图噪声污染遮罩区 */
  noise?: number;
  /** 服务端是否直叠遮罩外原图（开启客户端羽化混回 clientComposite 时自动设为 false 防接缝） */
  addOriginalImage?: boolean;
  /** 为 true 时服务端发 add_original_image: false，由前端按羽化遮罩无损混回原图（官方 Web / Plana 同款） */
  clientComposite?: boolean;
  extraNoiseSeed?: number;
}

export interface NaiGenerateValues {
  /** 正向 tag(不含质量词)。 */
  prompt: string;
  nl?: string;
  characters?: ImageCharacterPrompt[];
  /** 种子;缺省随机。 */
  seed?: number;
  /** 画幅方向;缺省竖屏(与改动前的固定默认一致)。 */
  size?: Orientation;
  /** 可选直接覆盖像素宽高（64 的倍数，256–2048；绘台自定义尺寸与图生图沿用原图时使用）。 */
  width?: number;
  height?: number;
  /**
   * 是否为「漫画分镜」模式生图：
   * 仅当显式为 true 或 prompt 带有漫画模式专属分格锚点时生效，其他模式严格为 false 零干扰。
   */
  comicDirectorMode?: boolean;
  /** 是否开启「剧情实体媒介卡」叠加开关（用于按需放行 NAI V5 实景文字）。 */
  propCardOverlayEnabled?: boolean;
  /** 本槽位是否附带实体媒介卡 `<prop>`（切换模式重绘时同样按需放行 V5 实景文字，且漫画分镜不强制劈格）。 */
  hasPropCard?: boolean;
  /**
   * 是否为画集特典盲盒出图：
   * 为 true 时绝不触发漫画分镜正向兜底注入，仅按盲盒自身正向词按需放行多格/Q 版负面压制词。
   */
  isBonus?: boolean;
  /** 可选额外叠加的负面提示词（如全身公式照防裁切），缺省为空不影响正文。 */
  extraNegative?: string;
  /** 可选直接替换基础负面提示词（绘台自定义覆盖负面时使用；留空则沿用画师串/官方默认）。 */
  negativeOverride?: string;
  /** 可选跳过自动拼接画师串与质量词（旧字段保留向后兼容）。 */
  rawPromptMode?: boolean;
  /**
   * 绘台「所见即所得」模式：
   * - 正面词直接采用绘台分区合并结果（不再暗地重复拼接方案画师串）；
   * - 若正面词尚未包含质量词则按官方默认幂等补齐末尾质量词（已含则不重补），并正常追加自然语言 `nl`；
   * - 负面词未显式填写时直接回落模型官方默认负面词（不继承后台方案残留画师串的负面词）。
   */
  studioDirectMode?: boolean;
  /** 精准参考数组（NAI 4.5 / V5）；V5 局部重绘时自动按官方限制忽略。 */
  preciseRefs?: NaiResolvedPreciseRef[];
  /** 图生图配置（与 infill 互斥）。 */
  img2img?: NaiImg2ImgOptions;
  /** 局部重绘配置（与 img2img 互斥）。 */
  infill?: NaiInfillOptions;
}

/**
 * 内置画师串配方:只读,**不进 settings**,改它们 = 改这里的常量、发版即生效。
 *
 * 为什么不做成「首次启动播种进 settings」:写进 settings 那一刻默认值就冻在
 * 每个用户的设备上(还随 extension_settings 跨设备同步),以后再改只能靠
 * 「与旧种子逐字节比对」的指纹迁移,每改一次背一份旧种子。内置在代码里,
 * 默认值永远跟着版本走,已安装用户的 settings 一个字节不用动。
 *
 * 口径:
 * - id 用 bi_ 前缀(用户条目恒为 art_*),永不与用户库相撞;
 * - 只读:面板不给改名/删除,要自定义走「复制」建成用户条目再改;
 * - quality/negative 随条目一起生效;留空的字段按模型回落官方词(见 NaiArtistPreset);
 * - 新用户的默认方案选中第一条(见 settings.ts 的 naiDefaults);老用户的
 *   方案各自存着 artistId,不受这里影响;
 * - 要下线某条内置配方,至少留一个版本再删:正选中它的用户会走既有
 *   「id 悬空 → 清成不使用」逻辑,画风静默变掉,需慎重。
 */
export const BUILTIN_NAI_ARTISTS: readonly NaiArtistPreset[] = [
  {
    id: 'bi_default',
    name: '默认画师串',
    prompt:
      '0.8::nnmbpx::,0.8::artist:yalmyu::,0.1::smilesmile1312,::,  artist:sh_(shinh), 0.4::chen bin::,0.4::dayama::,healthyman,bacheally,',
    quality: '',
    negative: '',
  },
];

/** 该 id 是否是内置配方(面板据此只读化;用户条目 id 恒为 art_*,不可能撞上)。 */
export function isBuiltinNaiArtist(id: string): boolean {
  return BUILTIN_NAI_ARTISTS.some(a => a.id === id);
}

type JsonObject = Record<string, unknown>;

/** 当前生效的画师串快照（id / 名字 / 正文）。未选或正文全空白 → null。
 *  拼装（naiArtistPrompt）与随图记录（generateNaiImage 的 usage）都走这里，保证
 *  「真发出去的画师串」与「记下来的画师串」永远同源。
 *  引用已由 effectiveNai 解开(nai.artist),本文件不碰 settings —— settings.ts 已 import
 *  本模块的 naiDefaultUndesired,反向加值依赖会成运行时环(TDZ 隐患)。 */
export function naiArtistUsage(nai: NaiRunConfig): GenerationArtist | null {
  const preset = nai.artist;
  const prompt = preset?.prompt.trim() ?? '';
  // 全空白的 preset 必须归 null:'   ' 是 truthy,下游 filter(Boolean) 兜不住它
  if (!preset || !prompt) return null;
  return { id: preset.id, name: preset.name, prompt };
}

/** 当前生效的画师串:选中条目的正文;未选 / 指向已删条目 / 内容全空白 → 空串。 */
export function naiArtistPrompt(nai: NaiRunConfig): string {
  return naiArtistUsage(nai)?.prompt ?? '';
}

/**
 * 正面质量词:当前画师串的值 → 模型官方词。正/负面分别判断,
 * 空串或纯空白只让对应字段回落,不影响另一字段。方案旧字段不再参与。
 */
export function naiQualityTags(nai: NaiRunConfig): string {
  return nai.artist?.quality.trim() || naiDefaultQualityTags(nai.model);
}

/** 负面提示词:当前画师串的值 → 模型官方负面词(同 naiQualityTags)。
 *  官方锁死参数的模型(naiFixedSettings)不收自定义,恒为官方词。 */
export function naiUndesiredContent(nai: NaiRunConfig): string {
  if (naiFixedSettings(nai.model)) return naiDefaultUndesired(nai.model);
  return nai.artist?.negative.trim() || naiDefaultUndesired(nai.model);
}

/**
 * 正向完整 prompt:画师串在最前,画面 tag 居中,质量词在最后。
 * - 画师串 = 方案引用的条目(未选则无)。放最前是因为它决定整幅画的画风基调,
 *   NAI 对靠前 tag 的权重更高;
 * - 质量词 = 当前画师串里的值,留空则按模型取官方词(见 naiQualityTags)。
 *
 * ⚠ 本函数在 buildNaiParameters(v4_prompt 的来源)与 generateNaiImage 的顶层 input
 * 字段处各调一次,两处必须同源。拼装改动一律留在本函数内部——在某个调用点单独加料会让
 * NAI3(读 input)与 NAI4/4.5(读 v4_prompt)拿到不同的提示词,且只在 NAI3 上暴露。
 */
export function fullPositivePrompt(
  nai: NaiRunConfig,
  prompt: string,
  nl = '',
  comicMode = false,
  allowInSceneText = false,
  noHumansShield: NoHumansShieldMode = 'none',
): string {
  const rawArtist = naiArtistPrompt(nai);
  const rawQuality = naiQualityTags(nai);
  let artist = allowInSceneText ? stripNoTextFromPositiveTags(rawArtist) : rawArtist;
  let quality = allowInSceneText ? stripNoTextFromPositiveTags(rawQuality) : rawQuality;
  if (noHumansShield !== 'none') {
    artist = stripFacePortraitTagsFromArtist(artist);
    quality = stripFacePortraitTagsFromArtist(quality);
  }
  // 仅当显式为漫画分镜模式时才注入 comic 分格词；若是嬷系 CG 微距浮窗（1.15::multiple views::）则保留原正向词不强塞 comic
  let effectivePrompt = comicMode ? ensureComicPanelPositiveAnchor(prompt) : prompt.trim();
  let leadNoHumans = '';
  if (noHumansShield !== 'none') {
    const extracted = extractLeadingNoHumansPrompt(effectivePrompt);
    leadNoHumans = extracted.lead;
    effectivePrompt = extracted.rest;
  }
  // 纯静物/空镜时把 1.4::no humans:: 置顶到画师串之前抢占第一注意力，彻底压住重修脸人像画师串长脸
  const tags = [leadNoHumans, artist, effectivePrompt, quality].filter(Boolean).join(', ');
  return nai.naturalLanguage !== false && naiSupportsCharacterPrompts(nai.model) && nl.trim() ? `${tags}. ${nl.trim()}` : tags;
}

function characterCaption(character: ImageCharacterPrompt, sendNl = true): string {
  // Character Prompts identify one subject: library count tags (1girl/1boy) become girl/boy here.
  const tag = character.tag
    .split(',')
    .map(part => {
      const value = part.trim();
      if (/^\d+\s*girls?$/i.test(value)) return 'girl';
      if (/^\d+\s*boys?$/i.test(value)) return 'boy';
      return value;
    })
    .filter(Boolean)
    .join(', ');
  return sendNl && character.nl.trim() ? `${tag}. ${character.nl.trim()}` : tag;
}

/**
 * 负面完整 prompt = 当前画师串的值 → 模型官方负面词(见 naiUndesiredContent)。
 * 漫画分镜模式下剥离反多格/反漫画排版的冲突词；当本图正向词或画师串含 `chibi` 时按需剥离负面 `chibi`。
 */
export function fullNegativePrompt(
  nai: NaiRunConfig,
  comicMode = false,
  stripChibi = false,
  extraNegative = '',
  allowInSceneText = false,
  noHumansShield: NoHumansShieldMode = 'none',
): string {
  const base = naiUndesiredContent(nai);
  let resolved = comicMode
    ? stripComicConflictNegatives(base, { stripChibi })
    : stripChibi
      ? stripChibiOnlyNegatives(base)
      : base;
  if (allowInSceneText) {
    resolved = stripInSceneTextConflictNegatives(resolved);
  }
  if (noHumansShield !== 'none') {
    resolved = appendNoHumansNegativeShield(resolved, noHumansShield);
  }
  const extra = extraNegative.trim();
  if (!extra) return resolved;
  return resolved ? `${resolved}, ${extra}` : extra;
}

const BONUS_MULTIVIEW_INTENT_RE =
  /\b(?:multiple\s+views|multiple\s+panels|comic\s+(?:panels?|strip|page|layout)|manga\s+(?:panels?|page|strip)|[234]koma|photo\s+(?:booth|strip)|collage|scrapbook|grid|split\s+screen|overlapping\s+panels|layered\s+panels|borderless\s+panels|diagonal\s+split)\b/i;

function hasBonusMultiViewIntent(values: NaiGenerateValues): boolean {
  return (
    BONUS_MULTIVIEW_INTENT_RE.test(values.prompt) ||
    BONUS_MULTIVIEW_INTENT_RE.test(values.nl ?? '')
  );
}

function isEffectiveComicValues(values: NaiGenerateValues): boolean {
  if (values.isBonus) return false;
  if (values.comicDirectorMode) return true;
  const low = values.prompt.toLowerCase();
  if (low.includes('1.15::comic') || low.includes('1.2::comic')) return true;
  // 仅当提示词明确包含 comic + 分格词时才算漫画卡片；嬷系 CG 微距浮窗（multiple views + zoom layer，无 comic）绝不误触发 comic 锚点注入
  return /\bcomic\b/.test(low) && hasExplicitComicPanelAnchor(values.prompt);
}

function hasPositiveChibi(values: NaiGenerateValues, nai?: NaiRunConfig): boolean {
  if (nai && /\bchibi\b/i.test(naiArtistPrompt(nai))) return true;
  if (/\bchibi\b/i.test(values.prompt) || /\bchibi\b/i.test(values.nl ?? '')) return true;
  return (values.characters ?? []).some(
    ch => /\bchibi\b/i.test(ch.tag) || /\bchibi\b/i.test(ch.nl),
  );
}

function needsMultiViewNegativeStrip(values: NaiGenerateValues): boolean {
  if (values.isBonus) return hasBonusMultiViewIntent(values);
  return isEffectiveComicValues(values) || hasExplicitComicPanelAnchor(values.prompt);
}

function needsChibiNegativeStrip(
  values: NaiGenerateValues,
  nai: NaiRunConfig,
  stripMultiNeg: boolean,
): boolean {
  const artistHasChibi = /\bchibi\b/i.test(naiArtistPrompt(nai));
  if (artistHasChibi) return true;
  if (values.isBonus) return hasPositiveChibi(values, nai);
  return stripMultiNeg && hasPositiveChibi(values, nai);
}

function needsInSceneTextUnlock(values: NaiGenerateValues): boolean {
  if (values.isBonus) return false;
  return hasPositiveInSceneTextIntent(values.prompt, values.nl ?? '', {
    allowBroad: Boolean(values.propCardOverlayEnabled || values.hasPropCard),
  });
}

function resolveNoHumansShield(values: NaiGenerateValues): NoHumansShieldMode {
  if (values.isBonus || values.studioDirectMode || values.rawPromptMode) return 'none';
  return detectNoHumansShieldMode(
    values.prompt,
    values.nl ?? '',
    values.characters ?? [],
    Boolean(values.hasPropCard),
  );
}

const EXISTING_QUALITY_HINT_RE =
  /\b(?:masterpiece|very\s+aesthetic|best\s+quality|amazing\s+quality|absurdres)\b/i;

/**
 * 绘台「所见即所得」正向组装：
 * - 不叠加后台方案画师串（用户在主体区看到的画师串就是全部）；
 * - 若全文尚未包含质量标签，按模型官方格式在末尾补齐官方默认质量词；若已包含（如本地原图或画师串自带质量词）则绝不重复拼接；
 * - 正常按模型能力追加英文自然语言 `nl`。
 */
export function studioDirectPositivePrompt(
  nai: NaiRunConfig,
  prompt: string,
  nl = '',
  allowInSceneText = false,
): string {
  const cleanPrompt = prompt.trim().replace(/^[,，\s]+|[,，\s]+$/g, '').trim();
  const rawQuality = naiDefaultQualityTags(nai.model).trim();
  const defaultQuality = allowInSceneText ? stripNoTextFromPositiveTags(rawQuality) : rawQuality;
  const hasQualityAlready = EXISTING_QUALITY_HINT_RE.test(cleanPrompt);
  const tags =
    !hasQualityAlready && defaultQuality
      ? [cleanPrompt, defaultQuality].filter(Boolean).join(', ')
      : cleanPrompt;
  return nai.naturalLanguage !== false && naiSupportsCharacterPrompts(nai.model) && nl.trim()
    ? `${tags}. ${nl.trim()}`
    : tags;
}

/**
 * 绘台「所见即所得」负面组装：未填自定义负面时直接回落模型官方默认负面，不暗箱混入旧方案画师串负面。
 */
function studioDirectNegativePrompt(
  nai: NaiRunConfig,
  stripMultiNeg: boolean,
  stripChibiNeg: boolean,
  negativeOverride?: string,
  extraNegative = '',
  allowInSceneText = false,
): string {
  const fixed = naiFixedSettings(nai.model);
  if (!fixed && typeof negativeOverride === 'string' && negativeOverride.trim()) {
    return negativeOverride.trim();
  }
  const base = naiDefaultUndesired(nai.model);
  let resolved = stripMultiNeg
    ? stripComicConflictNegatives(base, { stripChibi: stripChibiNeg })
    : stripChibiNeg
      ? stripChibiOnlyNegatives(base)
      : base;
  if (allowInSceneText) {
    resolved = stripInSceneTextConflictNegatives(resolved);
  }
  const extra = extraNegative.trim();
  if (!extra) return resolved;
  return resolved ? `${resolved}, ${extra}` : extra;
}

/**
 * 构造 parameters。v4 系模型带 v4_prompt/v4_negative_prompt 结构;NAI3 不带。
 * vibe 不在此叠加(见 applyVibes),保持「一次生成 = build + applyVibes」两步。
 */
export function buildNaiParameters(nai: NaiRunConfig, values: NaiGenerateValues): JsonObject {
  // 画幅优先用显式宽高（绘台/图生图），否则按方向取方案配置、回落竖屏默认
  const orientation = values.size ?? 'portrait';
  const allowEnhance = !!values.img2img?.allowEnhanceSize || !!values.img2img?.upscaledEnhance;
  const { width, height } =
    typeof values.width === 'number' && typeof values.height === 'number' && values.width > 0 && values.height > 0
      ? parseResolution(`${Math.round(values.width)}×${Math.round(values.height)}`, allowEnhance)
      : parseResolution(pickSize(nai, orientation) || '832×1216');
  // 显式传入 > 面板固定种子 > 随机
  const seed = values.seed ?? (nai.seed > 0 ? nai.seed : naiRandomSeed());
  const comicMode = isEffectiveComicValues(values);
  const stripMultiNeg = needsMultiViewNegativeStrip(values);
  const stripChibiNeg = needsChibiNegativeStrip(values, nai, stripMultiNeg);
  const allowInSceneText = needsInSceneTextUnlock(values);
  const noHumansShield = resolveNoHumansShield(values);
  const prompt = values.rawPromptMode
    ? values.prompt.trim()
    : values.studioDirectMode
      ? studioDirectPositivePrompt(nai, values.prompt, values.nl, allowInSceneText)
      : fullPositivePrompt(nai, values.prompt, values.nl, comicMode, allowInSceneText, noHumansShield);
  const fixed = naiFixedSettings(nai.model);
  const negative = values.studioDirectMode
    ? studioDirectNegativePrompt(
        nai,
        stripMultiNeg,
        stripChibiNeg,
        values.negativeOverride,
        values.extraNegative ?? '',
        allowInSceneText,
      )
    : !fixed && typeof values.negativeOverride === 'string' && values.negativeOverride.trim()
      ? values.negativeOverride.trim()
      : fullNegativePrompt(
          nai,
          stripMultiNeg,
          stripChibiNeg,
          values.extraNegative ?? '',
          allowInSceneText,
          noHumansShield,
        );
  const skipCfg = skipCfgAboveSigma(width, height, nai.model, nai.varietyBoost);
  const sampler =
    fixed?.sampler ?? (isNai5(nai.model) && !NAI_V5_SAMPLERS.has(nai.sampler) ? 'k_euler_ancestral' : nai.sampler);
  // 最终发送模型（V5 Curated 重绘会回退到 4.5 Curated Inpainting，坐标是否支持自由浮点须看实际发送模型）
  const sendModel = values.infill ? naiInpaintModel(nai.model) : nai.model;
  const freeformCoords = isNai5(sendModel);

  const normalizedChars = naiSupportsCharacterPrompts(nai.model) ? (values.characters ?? []) : [];
  const rawCenters = normalizedChars.map(ch => normalizeCharCenter(ch.center));
  const sentCenters = rawCenters.map(c => (c ? (freeformCoords ? c : snapCenterToGrid(c)) : null));
  const useCoords = rawCenters.some(c => c !== null);

  const params: JsonObject = {
    params_version: isNai5(nai.model) ? 4 : 3,
    width,
    height,
    scale: nai.scale,
    sampler,
    steps: fixed?.steps ?? nai.steps,
    n_samples: 1,
    // 提示词已由本地固定默认拼好；协议字段保持官方前端口径。
    ucPreset: 3,
    qualityToggle: true,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    legacy: false,
    legacy_uc: false,
    add_original_image: values.infill
      ? values.infill.clientComposite
        ? false
        : values.infill.addOriginalImage !== false
      : true,
    // 官方能力表：V5 Full Medium 不发送 cfg_rescale 字段（省略而非发 0）
    ...(fixed ? {} : { cfg_rescale: nai.cfgRescale }),
    // V5 透明背景直出能力（按最终发送模型 sendModel 判：V5 Curated 重绘回退 4.5 时不发）
    ...(isNai5(sendModel)
      ? {
          straight_alpha: true,
          tag_hint_transparent_background: hasTransparentBackgroundIntent(prompt, normalizedChars),
        }
      : {}),
    // 官方能力表中 V5 的 noise_schedule 固定为 karras，不携带旧模型遗留值
    noise_schedule: isNai5(nai.model) ? 'karras' : nai.noiseSchedule,
    skip_cfg_above_sigma: skipCfg,
    legacy_v3_extend: false,
    inpaintImg2ImgStrength: 1,
    stream: 'msgpack',
    seed,
    negative_prompt: negative,
    reference_strength_multiple: [],
    normalize_reference_strength_multiple: nai.normalizeRefStrength,
    use_coords: useCoords,
  };

  if (isNai3(nai.model)) {
    // NAI3:vibe 直接发参考原图;SME/SMEA 暂不开放(固定关)
    params.sm = false;
    params.sm_dyn = false;
    params.reference_image_multiple = [];
    params.reference_information_extracted_multiple = [];
  } else {
    // NAI4/4.5/V5: v4 caption structure; Vibe uses a model-specific cached encoding.
    params.reference_image_multiple_cached = [];
    const charCaptions = normalizedChars.map((character, idx) => ({
      char_caption: characterCaption(character, nai.naturalLanguage !== false),
      centers: [sentCenters[idx] ?? { x: 0.5, y: 0.5 }],
    }));
    const charNegCaptions = normalizedChars.map((character, idx) => ({
      char_caption: fixed ? '' : (character.uc?.trim() ?? ''),
      centers: [sentCenters[idx] ?? { x: 0.5, y: 0.5 }],
    }));
    // 同步按官方格式填充 characterPrompts 供导出原图跨客户端（官方 Web / Plana）无损回放
    params.characterPrompts = normalizedChars.map((character, idx) => ({
      prompt: characterCaption(character, nai.naturalLanguage !== false),
      uc: fixed ? '' : (character.uc?.trim() ?? ''),
      center: rawCenters[idx] ?? { x: 0.5, y: 0.5 },
      enabled: true,
    }));
    params.v4_prompt = {
      caption: { base_caption: prompt, char_captions: charCaptions },
      use_coords: useCoords,
      use_order: true,
    };
    params.v4_negative_prompt = {
      caption: {
        base_caption: negative,
        char_captions: charNegCaptions,
      },
      use_coords: useCoords,
      use_order: true,
      legacy_uc: false,
    };
  }

  // 精准参考（Precise Reference）：仅 4.5 / V5，且 V5 局部重绘按官方限制跳过，V5 上限 16 张
  const canApplyPreciseRefs =
    naiSupportsPreciseRef(nai.model) && !(isNai5(nai.model) && !!values.infill);
  if (canApplyPreciseRefs && values.preciseRefs?.length) {
    const isV5Model = isNai5(nai.model);
    const maxRefs = isV5Model ? 16 : values.preciseRefs.length;
    const images: string[] = [];
    const descriptions: JsonObject[] = [];
    const strengths: number[] = [];
    const secondaryStrengths: number[] = [];
    const infoExtracted: number[] = [];

    for (const ref of values.preciseRefs) {
      if (images.length >= maxRefs) break;
      const b64 = ref.imageBase64.trim();
      if (!b64) continue;
      const refType = normalizePreciseRefType(ref.refType);
      if (refType === 'costume' && !naiSupportsOutfitRef(nai.model)) continue;

      let baseCaption: string = refType;
      let secondary = 0;
      if (isV5Model) {
        // 对齐官方 Web / Plana V5 精确参考 6 种枚举：
        // - character: 勾「偏好同服装」→ character_mainoutfit，否则 character
        // - character&style: 勾「偏好同服装」→ character&style，否则 character&style_anyoutfit
        // - style → style；costume → costume；secondary 固定 0
        if (refType === 'character') {
          baseCaption = ref.preferSameOutfit ? 'character_mainoutfit' : 'character';
        } else if (refType === 'character&style') {
          baseCaption = ref.preferSameOutfit ? 'character&style' : 'character&style_anyoutfit';
        }
        secondary = 0;
      } else {
        // V4.5: 官方协议 secondary_strength_values = 1 - fidelity
        const fid = clampRefUnit(ref.fidelity, 1);
        secondary = Math.round((1 - fid) * 100) / 100;
      }

      images.push(b64);
      descriptions.push({
        caption: { base_caption: baseCaption, char_captions: [] },
        legacy_uc: false,
      });
      // V5 支持 0 ~ 5 强度区间，V4.5 上限为 0 ~ 1（超 1 会触发官方 400 校验错误）
      const clampedStrength = isV5Model
        ? clampRefStrength(ref.strength, 0.6)
        : clampRefUnit(ref.strength, 0.6);
      strengths.push(clampedStrength);
      secondaryStrengths.push(secondary);
      infoExtracted.push(1);
    }

    if (images.length > 0) {
      params.director_reference_images = images;
      params.director_reference_descriptions = descriptions;
      params.director_reference_strength_values = strengths;
      params.director_reference_secondary_strength_values = secondaryStrengths;
      params.director_reference_information_extracted = infoExtracted;
    }
  }

  // 图生图 / 局部重绘专用字段（严格对齐官方 Web 与 Plana 协议）
  if (values.infill) {
    const effStrength = naiSupportsInpaintStrength(nai.model)
      ? Math.min(1, Math.max(0.01, values.infill.strength))
      : 1;
    params.image = values.infill.image.trim();
    params.mask = values.infill.mask.trim();
    params.strength = effStrength;
    params.inpaintImg2ImgStrength = effStrength;
    if (effStrength < 1) {
      params.img2img = {
        strength: effStrength,
        color_correct: true,
      };
    }
    // 官方局部重绘不注入图生图额外噪声，恒发 0 防遮罩区崩坏或被洗白
    params.noise = 0;
    params.extra_noise_seed = values.infill.extraNoiseSeed ?? seed;
  } else if (values.img2img) {
    params.image = values.img2img.image.trim();
    params.strength = Math.min(0.99, Math.max(0.01, values.img2img.strength));
    params.noise = Math.min(0.99, Math.max(0, values.img2img.noise));
    params.extra_noise_seed = values.img2img.extraNoiseSeed ?? seed;
    if (values.img2img.upscaledEnhance && isNai5(nai.model)) {
      params.upscaled_enhance = true;
    }
  }

  if (sampler === 'k_euler_ancestral') {
    params.deliberate_euler_ancestral_bug = false;
    params.prefer_brownian = true;
  }
  return params;
}

/** vibe 模型 key:encodings 分组的键(与官方 .naiv4vibe 一致)。5-full-medium 与官方同口径归 v5full。 */
export function vibeModelKey(model: string): string {
  if (model.includes('nai-diffusion-5-curated')) return 'v5curated';
  if (model.includes('nai-diffusion-5-full')) return 'v5full';
  if (model.includes('4-5-curated')) return 'v4-5curated';
  if (model.includes('4-5-full')) return 'v4-5full';
  if (model.includes('4-curated')) return 'v4curated';
  if (model.includes('4-full')) return 'v4full';
  if (model.includes('diffusion-3')) return 'v3';
  return 'v4-5full';
}

/** 一次 applyVibes 的结果。 */
export interface VibeApplication {
  /** 实际叠加进 parameters 的 vibe（含配置强度与实际发送强度）。 */
  applied: GenerationVibe[];
  /** 因缺当前模型编码 / 缺原图 / 模型不支持而跳过的 vibe 名（供 toastr）。 */
  skipped: string[];
}

/**
 * 把方案勾选的 vibe(nai.vibes,effectiveNai 已按 vibeIds 滤好)叠加进 parameters。
 * - NAI3:参考原图进 reference_image_multiple(配信息提取度 1 + 强度);
 * - NAI4/4.5:编码数据进 reference_image_multiple_cached(随机 cache key),强度并进
 *   reference_strength_multiple;强度总和超过 1 且开启归一化时按比例压回 1。
 * 返回实际叠加的 vibe(供随图记录)与被跳过的 vibe 名(调用方据以提示)。
 */
export function applyVibes(
  params: JsonObject,
  nai: NaiRunConfig,
  dataById: ReadonlyMap<string, NaiVibeData>,
): VibeApplication {
  const active = nai.vibes;
  if (!active.length) return { applied: [], skipped: [] };
  if (!naiSupportsVibes(nai.model)) return { applied: [], skipped: active.map(vibe => vibe.name) };
  const applied: GenerationVibe[] = [];
  const skipped: string[] = [];
  const strengths = params.reference_strength_multiple as number[];

  if (isNai3(nai.model)) {
    const images = params.reference_image_multiple as string[];
    const infos = params.reference_information_extracted_multiple as number[];
    for (const vibe of active) {
      const data = dataById.get(vibe.id);
      if (!data?.image) {
        skipped.push(vibe.name);
        continue;
      }
      images.push(data.image);
      infos.push(1);
      strengths.push(vibe.strength);
      applied.push(vibeUsage(vibe, vibe.strength));
    }
    return { applied, skipped };
  }

  const cached = params.reference_image_multiple_cached as { cache_secret_key: string; data: string }[];
  const modelKey = vibeModelKey(nai.model);
  const picked: NaiVibe[] = [];
  for (const vibe of active) {
    const enc = dataById.get(vibe.id)?.encodings[modelKey];
    if (!enc?.encoding) {
      skipped.push(vibe.name);
      continue;
    }
    cached.push({ cache_secret_key: randomUuid(), data: enc.encoding });
    picked.push(vibe);
  }
  // 归一化:总强度 > 1 时按比例压回 1(st-chatu8 同口径;4.5 开归一化时官方端也会自动处理)
  const total = picked.reduce((sum, vibe) => sum + vibe.strength, 0);
  const scale = nai.normalizeRefStrength && total > 1 ? 1 / total : 1;
  for (const vibe of picked) {
    const effective = vibe.strength * scale;
    strengths.push(effective);
    applied.push(vibeUsage(vibe, effective));
  }
  return { applied, skipped };
}

/** 造一条 vibe 使用记录：strength = 面板配置值，effectiveStrength = 实际发送值。 */
function vibeUsage(vibe: NaiVibe, effectiveStrength: number): GenerationVibe {
  return {
    id: vibe.id,
    name: vibe.name,
    group: vibe.group,
    strength: vibe.strength,
    effectiveStrength,
  };
}

/* ============ 网络请求 ============ */

async function naiHttpError(resp: Response, label: string): Promise<NaiError> {
  const text = (await resp.text().catch(() => '')).trim();
  let detail = text;
  try {
    const json = JSON.parse(text);
    if (typeof json?.message === 'string') detail = json.message;
  } catch {
    /* 非 JSON 错误体直接用原文 */
  }
  // Retry-After 一并带上:重试器拿它当退避下界(见 NaiError.retryAfterMs)
  const retryAfterMs = parseRetryAfter(resp.headers?.get('Retry-After'));
  switch (resp.status) {
    case 400:
      return new NaiError(`${label}:请求校验失败:${detail.slice(0, 300)}`, resp.status, retryAfterMs);
    case 401:
      return new NaiError(`${label}:API Key 错误或无效`, resp.status, retryAfterMs);
    case 402:
      return new NaiError(`${label}:需要有效订阅(402)`, resp.status, retryAfterMs);
    case 429:
      return new NaiError(
        `${label}:请求过于频繁(429),已自动退避重试;仍失败请调低「同时出图数」或稍后再试`,
        resp.status,
        retryAfterMs,
      );
    default:
      return new NaiError(`${label} (${resp.status}):${detail.slice(0, 300)}`, resp.status, retryAfterMs);
  }
}

/** 测试连接:优先 /user/subscription 验 key(不带 /ai/ 前缀);第三方站无此接口(404)时只验证地址可达。 */
export async function testNaiConnection(
  nai: Pick<NaiRunConfig, 'url' | 'key'>,
  signal?: AbortSignal,
): Promise<{ message: string }> {
  if (!nai.key.trim()) throw new NaiError('请先填写 API Key');
  const subUrl = resolveNaiSubscriptionUrl(nai.url) ?? naiEndpoint(nai.url, 'user/subscription');
  const resp = await fetch(subUrl, {
    headers: { Authorization: `Bearer ${nai.key.trim()}` },
    signal,
  });
  if (resp.status === 404) {
    return { message: '地址可达,但无订阅接口(第三方站);请以实际生图验证' };
  }
  if (!resp.ok) throw await naiHttpError(resp, '连接 NAI 失败');
  const raw = (await resp.json().catch(() => null)) as unknown;
  const parsed = parseNaiSubscriptionPayload(raw);
  if (parsed) {
    const anlasNote = parsed.totalAnlas > 0 || parsed.tier > 0 ? ` · ${parsed.totalAnlas} Anlas` : '';
    return {
      message: `连接正常:${parsed.tierName}${parsed.active === false ? '(订阅未激活)' : ''}${anlasNote}`,
    };
  }
  return { message: '连接正常' };
}

/** 解 NAI 返回的 zip 或直接返回的 PNG/WebP 字节（兼容 /ai/upscale、第三方反代及 bg-removal 多图包）。 */
export function extractAllNaiImages(buffer: ArrayBuffer): { base64: string; filename: string }[] {
  const bytes = new Uint8Array(buffer);
  // 1. 直接返回了单张 PNG / WebP / JPEG（未打 zip 包）
  if (bytes.length > 12) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return [{ base64: uint8ToBase64(bytes), filename: 'image_0.png' }];
    }
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return [{ base64: uint8ToBase64(bytes), filename: 'image_0.webp' }];
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return [{ base64: uint8ToBase64(bytes), filename: 'image_0.jpg' }];
    }
  }
  // 2. 标准 ZIP 包解压并按文件名升序排列
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new NaiError('响应不是有效的 zip 包(第三方站可能返回了其他格式)');
  }
  const imageNames = Object.keys(files)
    .filter(n => /\.(png|jpe?g|webp)$/i.test(n))
    .sort((a, b) => a.localeCompare(b));
  const keys = imageNames.length ? imageNames : Object.keys(files).sort((a, b) => a.localeCompare(b));
  if (!keys.length) throw new NaiError('zip 包内没有图片文件');
  return keys.map(name => ({ base64: uint8ToBase64(files[name]), filename: name }));
}

/** 解 NAI 返回的 zip,取第一张图转 base64。 */
export function unzipNaiImage(buffer: ArrayBuffer): { base64: string; filename: string } {
  return extractAllNaiImages(buffer)[0];
}

/** generateNaiImage 的完整产出：图片 + 随图记录的元信息。 */
export interface NaiImageOutput {
  result: ComfyImageResult;
  /** 不在 tag 文本里的那部分配方（画师串 / vibe / 采样参数 / 模型无关字段）。 */
  usage: Pick<GenerationMeta, 'positive' | 'negative' | 'width' | 'height' | 'artist' | 'vibes' | 'params'>;
}

/**
 * 生图。返回图片与本次实际使用的画师串/vibe/采样参数。
 *
 * 429/5xx/网络级失败会自动退避重试(backends/naiRateLimit.ts);配置类错误
 * (key 错、订阅过期、参数非法)立刻抛出,不做无谓重试。onRetry 用于把退避过程
 * 报给卡片显示 —— 否则用户看着「生成中…」一动不动几十秒,只会以为卡死了再点一次。
 */
export async function generateNaiImage(
  nai: NaiRunConfig,
  values: NaiGenerateValues,
  signal?: AbortSignal,
  opts: { onRetry?: (info: NaiRetryInfo) => void } = {},
): Promise<NaiImageOutput> {
  if (!nai.key.trim()) throw new NaiError('请先填写 NAI API Key');
  if (!values.prompt.trim()) throw new NaiError('正向提示词不能为空');

  // 画师串在发请求时解析一次，快照下来随图落盘：事后配方被删/改名也不丢。
  // 绘台「所见即所得」模式下不叠加后台方案画师串，此处不误记后台旧方案的画师串快照。
  const artist = values.studioDirectMode || values.rawPromptMode ? null : naiArtistUsage(nai);
  const params = buildNaiParameters(nai, values);
  // 官方局部重绘（action: 'infill'）不支持 Vibe Transfer，底层硬跳过防止误带
  const activeVibes = !values.infill && naiSupportsVibes(nai.model) ? nai.vibes : [];
  const loaded = new Map<string, NaiVibeData>();
  for (const vibe of activeVibes) {
    try {
      const data = await loadVibeData(vibe);
      loaded.set(
        vibe.id,
        isNai3(nai.model)
          ? data
          : {
              image: '',
              thumbnail: '',
              encodings: data.encodings,
            },
      );
    } catch (error) {
      console.warn(`[柏宝绘] 读取 vibe「${vibe.name}」失败:`, error);
    }
  }
  const { applied, skipped } = values.infill
    ? { applied: [], skipped: [] }
    : applyVibes(params, nai, loaded);
  if (skipped.length) {
    const reason = naiSupportsVibes(nai.model) ? '缺当前模型编码' : '当前模型不支持 Vibe Transfer';
    console.warn(`[柏宝绘] 以下 vibe 因${reason}被跳过:`, skipped);
    toastr.warning(`vibe「${skipped.join('、')}」${reason},已跳过`, '柏宝绘');
  }

  const comicMode = isEffectiveComicValues(values);
  const stripMultiNeg = needsMultiViewNegativeStrip(values);
  const stripChibiNeg = needsChibiNegativeStrip(values, nai, stripMultiNeg);
  const allowInSceneText = needsInSceneTextUnlock(values);
  const noHumansShield = resolveNoHumansShield(values);
  const finalPos = values.rawPromptMode
    ? values.prompt.trim()
    : values.studioDirectMode
      ? studioDirectPositivePrompt(nai, values.prompt, values.nl, allowInSceneText)
      : fullPositivePrompt(nai, values.prompt, values.nl, comicMode, allowInSceneText, noHumansShield);
  const fixed = naiFixedSettings(nai.model);
  const finalNeg = values.studioDirectMode
    ? studioDirectNegativePrompt(
        nai,
        stripMultiNeg,
        stripChibiNeg,
        values.negativeOverride,
        values.extraNegative ?? '',
        allowInSceneText,
      )
    : !fixed && typeof values.negativeOverride === 'string' && values.negativeOverride.trim()
      ? values.negativeOverride.trim()
      : fullNegativePrompt(
          nai,
          stripMultiNeg,
          stripChibiNeg,
          values.extraNegative ?? '',
          allowInSceneText,
          noHumansShield,
        );
  if (comicMode) {
    console.info('[柏宝绘][漫画分镜 Payload 核验]', {
      model: nai.model,
      positive: finalPos,
      negative: finalNeg,
      charactersCount: values.characters?.length ?? 0,
    });
  }

  const action = values.infill ? 'infill' : values.img2img ? 'img2img' : 'generate';
  const requestModel = values.infill ? naiInpaintModel(nai.model) : nai.model;
  const body = {
    input: finalPos,
    model: requestModel,
    action,
    parameters: params,
    use_new_shared_trial: true,
  };
  // 只把「发请求 + 解包」包进重试:上面拼参数、读 vibe 数据的活是一次性的,
  // 重跑它们既白费功夫,也会把 vibe 缺编码的 toastr 警告重复弹出来。
  const result = await runNaiWithRetry(
    async () => {
      const resp = await fetch(naiEndpoint(nai.url, 'generate-image'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${nai.key.trim()}`,
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!resp.ok) throw await naiHttpError(resp, 'NAI 生图失败');

      const { base64, filename } = unzipNaiImage(await resp.arrayBuffer());
      const format = filename.split('.').pop()?.toLowerCase() || 'png';
      return {
        url: `data:image/${format === 'jpg' ? 'jpeg' : format};base64,${base64}`,
        filename: `nai-${Date.now()}.${format}`,
        format,
        revoke() {},
      };
    },
    { signal, onRetry: opts.onRetry, gate: nai.endpointId },
  );

  return {
    result,
    usage: {
      // positive 即顶层 input / v4_prompt 里那份全文（含画师串与质量词）
      positive: finalPos,
      negative: finalNeg,
      width: params.width as number,
      height: params.height as number,
      artist,
      vibes: applied,
      params: naiParamsSnapshot(params, nai),
    },
  };
}

/** 采样参数快照：只收标量，不含提示词与 vibe 二进制。 */
function naiParamsSnapshot(params: JsonObject, nai: NaiRunConfig): GenerationParams {
  return {
    sampler: params.sampler as string,
    steps: params.steps as number,
    cfg: params.scale as number,
    cfgRescale: typeof params.cfg_rescale === 'number' ? params.cfg_rescale : 0,
    noiseSchedule: params.noise_schedule as string,
    quality: naiQualityTags(nai),
    varietyBoost: nai.varietyBoost,
    normalizeRefStrength: nai.normalizeRefStrength,
  };
}

/* ============ Director Tools (/ai/augment-image) ============ */

export type NaiAugmentReqType =
  | 'bg-removal'
  | 'lineart'
  | 'sketch'
  | 'declutter'
  | 'colorize'
  | 'emotion';

export const NAI_AUGMENT_TOOLS: {
  value: NaiAugmentReqType;
  label: string;
  desc: string;
  hasPrompt?: boolean;
  hasDefry?: boolean;
  isEmotion?: boolean;
}[] = [
  { value: 'bg-removal', label: '去背景', desc: '智能抠除背景并输出透明抠图与边缘融合图' },
  { value: 'lineart', label: '提线稿', desc: '提取干净黑白线稿' },
  { value: 'sketch', label: '转素描', desc: '转为手绘铅笔素描草图' },
  { value: 'declutter', label: '去杂乱', desc: '清理文字气泡、多余杂物与噪点' },
  { value: 'colorize', label: '线稿上色', desc: '按提示词为线稿或原图重新上色', hasPrompt: true, hasDefry: true },
  { value: 'emotion', label: '改表情', desc: '保持画面主体，切换人物神情', hasPrompt: true, hasDefry: true, isEmotion: true },
];

export const NAI_EMOTION_PRESETS: { value: string; label: string }[] = [
  { value: 'neutral', label: '平静' },
  { value: 'happy', label: '开心' },
  { value: 'sad', label: '难过' },
  { value: 'angry', label: '生气' },
  { value: 'scared', label: '害怕' },
  { value: 'surprised', label: '惊讶' },
  { value: 'tired', label: '疲惫' },
  { value: 'excited', label: '兴奋' },
  { value: 'nervous', label: '紧张' },
  { value: 'thinking', label: '思考' },
  { value: 'confused', label: '困惑' },
  { value: 'shy', label: '害羞' },
  { value: 'disgusted', label: '嫌弃' },
  { value: 'smug', label: '得意' },
  { value: 'bored', label: '无聊' },
  { value: 'laughing', label: '大笑' },
  { value: 'irritated', label: '烦躁' },
  { value: 'aroused', label: '动情' },
  { value: 'embarrassed', label: '窘迫' },
  { value: 'worried', label: '担忧' },
  { value: 'love', label: '爱意' },
  { value: 'determined', label: '坚定' },
  { value: 'hurt', label: '委屈' },
  { value: 'playful', label: '俏皮' },
];

export interface NaiAugmentRequest {
  reqType: NaiAugmentReqType;
  /** 源图纯 base64（不含 data: 前缀） */
  image: string;
  width: number;
  height: number;
  /** colorize 上色描述词或 emotion 额外词 */
  prompt?: string;
  /** emotion 预设情绪词（如 happy / shy） */
  emotion?: string;
  /** colorize / emotion 强度档位 0~5（默认 0） */
  defry?: number;
}

export const NAI_MAX_PIXELS = 1024 * 3072; // 3,145,728

/**
 * 将任意输入图尺寸钳制并对齐到 Director Tools (`/ai/augment-image`) 官方允许范围：
 * - 总像素不超 3,145,728，边长对齐到 64 倍数（最小 64），避免手机超清长截图触发 400。
 */
export function fitAugmentDimensions(width: number, height: number): { width: number; height: number } {
  let w = Math.max(64, Math.round(width || 832));
  let h = Math.max(64, Math.round(height || 1216));
  if (w * h > NAI_MAX_PIXELS) {
    const k = Math.sqrt(NAI_MAX_PIXELS / (w * h));
    w = Math.max(64, Math.floor((w * k) / 64) * 64);
    h = Math.max(64, Math.floor((h * k) / 64) * 64);
  } else {
    w = Math.max(64, Math.round(w / 64) * 64);
    h = Math.max(64, Math.round(h / 64) * 64);
  }
  return { width: w, height: h };
}

/** 构造 /ai/augment-image 请求体（纯函数可单测）。 */
export function buildNaiAugmentBody(req: NaiAugmentRequest): JsonObject {
  const { width, height } = fitAugmentDimensions(req.width, req.height);
  const body: JsonObject = {
    req_type: req.reqType,
    image: req.image.trim(),
    width,
    height,
  };
  if (req.reqType === 'colorize') {
    body.prompt = (req.prompt ?? '').trim();
    body.defry = Math.min(5, Math.max(0, Math.round(req.defry ?? 0)));
  } else if (req.reqType === 'emotion') {
    const emo = (req.emotion ?? 'neutral').trim() || 'neutral';
    const extra = (req.prompt ?? '').trim();
    body.prompt = extra ? `${emo};;${extra}` : `${emo};;`;
    body.defry = Math.min(5, Math.max(0, Math.round(req.defry ?? 0)));
  }
  return body;
}

/**
 * 调用 NovelAI Director Tools (`/ai/augment-image`)，返回解包后的全部图片列表
 * （`bg-removal` 官方会返回 3 阶段图：抠图遮罩/生成背景/最终合成透明成品，其余工具返回 1 张；统一全部保留且将最终成品置顶）。
 */
export async function augmentNaiImages(
  nai: Pick<NaiRunConfig, 'endpointId' | 'url' | 'key'>,
  req: NaiAugmentRequest,
  signal?: AbortSignal,
  opts: { onRetry?: (info: NaiRetryInfo) => void } = {},
): Promise<ComfyImageResult[]> {
  if (!nai.key.trim()) throw new NaiError('请先填写 NAI API Key');
  if (!req.image.trim()) throw new NaiError('请先选择要处理的图片');
  const body = buildNaiAugmentBody(req);
  return runNaiWithRetry(
    async () => {
      const resp = await fetch(naiEndpoint(nai.url, 'augment-image'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${nai.key.trim()}`,
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!resp.ok) throw await naiHttpError(resp, 'NAI 修图工具调用失败');
      const entries = extractAllNaiImages(await resp.arrayBuffer());
      // bg-removal zip 内最后一张是最终融合透明抠图（blend），倒序置顶让用户第一眼直接看到最终抠图成品，其余阶段图并入胶片条可查
      const ordered = req.reqType === 'bg-removal' && entries.length > 1 ? [...entries].reverse() : entries;
      const now = Date.now();
      return ordered.map((item, idx) => {
        const format = item.filename.split('.').pop()?.toLowerCase() || 'png';
        return {
          url: `data:image/${format === 'jpg' ? 'jpeg' : format};base64,${item.base64}`,
          filename: `nai-augment-${req.reqType}-${now}-${idx}.${format}`,
          format,
          revoke() {},
        };
      });
    },
    { signal, onRetry: opts.onRetry, gate: nai.endpointId },
  );
}

/** 单图兼容包装（取最终主成品）。 */
export async function augmentNaiImage(
  nai: Pick<NaiRunConfig, 'endpointId' | 'url' | 'key'>,
  req: NaiAugmentRequest,
  signal?: AbortSignal,
  opts: { onRetry?: (info: NaiRetryInfo) => void } = {},
): Promise<ComfyImageResult> {
  const list = await augmentNaiImages(nai, req, signal, opts);
  return list[0];
}

/* ============ 官方 V5 扩散超分 (/ai/upscale) 与 Enhance 放大重绘计算 ============ */

/**
 * V5 扩散超分按**源图像素**阶梯计费（1~4 点 Anlas）；超出 3,145,728 像素官方不受理，返回 null。
 */
export function naiV5UpscalePrice(width: number, height: number): number | null {
  const px = Math.round(width) * Math.round(height);
  if (!Number.isFinite(px) || px <= 0) return null;
  if (px <= 1_048_576) return 1;
  if (px <= 1_747_627) return 2;
  if (px <= 2_446_678) return 3;
  if (px <= NAI_MAX_PIXELS) return 4;
  return null;
}

/** V5 扩散超分输出尺寸：源边长先向下对齐到 16 的倍数再 ×2（输出本身不受 314 万像素上限限制）。 */
export function naiV5UpscaleTargetSize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.floor(Math.max(16, width) / 16) * 16 * 2,
    height: Math.floor(Math.max(16, height) / 16) * 16 * 2,
  };
}

/** V5 独立超分仅支持 `nai-diffusion-5-full` 与 `nai-diffusion-5-curated`。 */
export function resolveNaiV5UpscaleModel(currentModel?: string): 'nai-diffusion-5-full' | 'nai-diffusion-5-curated' {
  return currentModel === 'nai-diffusion-5-curated' ? 'nai-diffusion-5-curated' : 'nai-diffusion-5-full';
}

export interface NaiUpscaleV5Request {
  /** 源图纯 base64（不含 data: 前缀） */
  image: string;
  model?: string;
  /** 源图模糊度（官方默认 0） */
  declaredBlurSigma?: number;
}

export function buildNaiUpscaleV5Body(req: NaiUpscaleV5Request): JsonObject {
  return {
    image: req.image.trim(),
    model: resolveNaiV5UpscaleModel(req.model),
    declared_blur_sigma:
      typeof req.declaredBlurSigma === 'number' && Number.isFinite(req.declaredBlurSigma)
        ? Math.max(0, Math.min(10, req.declaredBlurSigma))
        : 0,
  };
}

/**
 * 调用 NovelAI 官方 V5 2× 扩散超分 (`/ai/upscale`)：
 * 不改画面五官与构图，纯清晰度 ×2 放大（常规图仅 1 Anlas）。
 */
export async function upscaleNaiV5Image(
  nai: Pick<NaiRunConfig, 'endpointId' | 'url' | 'key'>,
  req: NaiUpscaleV5Request,
  signal?: AbortSignal,
  opts: { onRetry?: (info: NaiRetryInfo) => void } = {},
): Promise<ComfyImageResult> {
  if (!nai.key.trim()) throw new NaiError('请先填写 NAI API Key');
  if (!req.image.trim()) throw new NaiError('请先选择要超分放大的图片');
  const body = buildNaiUpscaleV5Body(req);
  return runNaiWithRetry(
    async () => {
      const resp = await fetch(naiEndpoint(nai.url, 'upscale'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/zip',
          Authorization: `Bearer ${nai.key.trim()}`,
        },
        body: JSON.stringify(body),
        signal,
      });
      if (resp.status === 404) {
        throw new NaiError('当前接口地址未转发 /ai/upscale 超分端点（404），请切换官号直连或使用图生图「放大增强」', 404);
      }
      if (!resp.ok) throw await naiHttpError(resp, 'NAI 2× 超分失败');
      const { base64, filename } = unzipNaiImage(await resp.arrayBuffer());
      const format = filename.split('.').pop()?.toLowerCase() || 'png';
      return {
        url: `data:image/${format === 'jpg' ? 'jpeg' : format};base64,${base64}`,
        filename: `nai-upscale2x-${Date.now()}.${format}`,
        format,
        revoke() {},
      };
    },
    { signal, onRetry: opts.onRetry, gate: nai.endpointId },
  );
}

/** 图生图放大档位：关闭 / 1.5×重绘 / 2×重绘 / Max ✨重绘 / 2×纯超分（官方 V5 /ai/upscale）。 */
export type NaiEnhanceScale = 'none' | '1.5x' | '2x' | 'max' | 'upscale-2x';

/** 官方 Magnitude 5 档预设（一键联动强度与噪声，仍可手动滑块微调）。 */
export const NAI_ENHANCE_MAGNITUDES: readonly {
  level: number;
  strength: number;
  noise: number;
}[] = [
  { level: 1, strength: 0.2, noise: 0 },
  { level: 2, strength: 0.4, noise: 0 },
  { level: 3, strength: 0.5, noise: 0 },
  { level: 4, strength: 0.6, noise: 0 },
  { level: 5, strength: 0.7, noise: 0.1 },
];

const ENHANCE_MAX_SOURCE_LIMIT = 2_516_582.4; // 0.8 * 3,145,728

function isStdPortraitOrLandscape(w: number, h: number): boolean {
  return (w === 832 && h === 1216) || (w === 1216 && h === 832);
}

/** 官方 Max ✨ 档目标尺寸计算（对齐官方前端 `RO()` 与 Plana `enhanceMaxTargetSize`）。 */
export function computeEnhanceMaxTargetSize(srcW: number, srcH: number): { width: number; height: number } {
  const tw = Math.floor(srcW / 16) * 16 * 2;
  const th = Math.floor(srcH / 16) * 16 * 2;
  if (tw <= 0 || th <= 0) return { width: 832, height: 1216 };
  const k = Math.min(1, Math.sqrt(NAI_MAX_PIXELS / (tw * th)));
  let outW = 32 * Math.round((tw * k) / 32);
  let outH = 32 * Math.round((th * k) / 32);
  if (outW * outH > NAI_MAX_PIXELS) {
    outW = 32 * Math.floor((tw * k) / 32);
    outH = 32 * Math.floor((th * k) / 32);
  }
  return { width: Math.max(64, outW), height: Math.max(64, outH) };
}

/**
 * 计算图生图 Enhance 放大增强的展示目标尺寸与实际发送尺寸：
 * - `max`（仅 V5 且源图 < 251 万像素可用）：发送**源图 64 对齐尺寸** + `upscaled_enhance: true`，由服务端放大至 `targetW × targetH`；
 * - `1.5x` / `2x`：发送放大后的 `targetW × targetH`（`832×1216` 的 `1.5×` 官方特判直发 `1248×1824`，其余对齐 64 并兜底不超总像素上限）。
 */
export function resolveEnhanceDimensions(
  srcW: number,
  srcH: number,
  scale: NaiEnhanceScale,
  model: string,
): {
  sendW: number;
  sendH: number;
  targetW: number;
  targetH: number;
  upscaledEnhance: boolean;
} {
  const baseW = Math.max(64, Math.round((srcW || 832) / 64) * 64);
  const baseH = Math.max(64, Math.round((srcH || 1216) / 64) * 64);
  if (scale === 'none') {
    return { sendW: baseW, sendH: baseH, targetW: baseW, targetH: baseH, upscaledEnhance: false };
  }
  if (scale === 'upscale-2x') {
    const target = naiV5UpscaleTargetSize(srcW || baseW, srcH || baseH);
    return {
      sendW: Math.max(16, Math.round(srcW || baseW)),
      sendH: Math.max(16, Math.round(srcH || baseH)),
      targetW: target.width,
      targetH: target.height,
      upscaledEnhance: false,
    };
  }
  if (scale === 'max' && isNai5(model) && baseW * baseH < ENHANCE_MAX_SOURCE_LIMIT) {
    const maxTarget = computeEnhanceMaxTargetSize(baseW, baseH);
    return {
      sendW: baseW,
      sendH: baseH,
      targetW: maxTarget.width,
      targetH: maxTarget.height,
      upscaledEnhance: true,
    };
  }
  const factor = scale === '2x' ? 2 : 1.5;
  let tw = Math.floor(srcW * factor);
  let th = Math.floor(srcH * factor);
  if (!((tw % 64 === 0 && th % 64 === 0) || (factor === 1.5 && isStdPortraitOrLandscape(srcW, srcH)))) {
    tw = Math.max(64, Math.round(tw / 64) * 64);
    th = Math.max(64, Math.round(th / 64) * 64);
  }
  if (tw * th > NAI_MAX_PIXELS) {
    const k = Math.sqrt(NAI_MAX_PIXELS / (tw * th));
    tw = Math.max(64, Math.floor((tw * k) / 64) * 64);
    th = Math.max(64, Math.floor((th * k) / 64) * 64);
  }
  return { sendW: tw, sendH: th, targetW: tw, targetH: th, upscaledEnhance: false };
}

export function isEnhanceMaxSupported(srcW: number, srcH: number, model: string): boolean {
  const px = srcW * srcH;
  return px > 0 && px < ENHANCE_MAX_SOURCE_LIMIT && isNai5(model);
}

/* ============ vibe 编码与 .naiv4vibe 互通 ============ */

/** 官方 .naiv4vibe 里 encoding 的固定内层 key(与 st-chatu8 同)。 */
export const VIBE_ENCODING_KEY = 'b36a8472fe418d9f80d6bb1c54e3a6e62c62936aa7bf31dae2bcf7e929f6430f';

/**
 * 调 /ai/encode-vibe 把参考图编码成 vibe 数据(base64)。
 * NAI4/4.5 的 vibe 必须经此编码;NAI3 不需要(直接发原图)。
 *
 * 与生图同样带退避重试:这也是一次真实的 NAI 请求,吃 429 时不该只是弹个红条了事。
 * (并发槽由调用方取,见 pages/backend/panels/NaiPanel.vue —— 与卡片同一条纪律,同一个接入点闸门。)
 */
export async function encodeVibeImage(
  nai: Pick<NaiRunConfig, 'endpointId' | 'url' | 'key'>,
  imageBase64: string,
  model: string,
  infoExtracted = 1,
  signal?: AbortSignal,
  opts: { onRetry?: (info: NaiRetryInfo) => void } = {},
): Promise<string> {
  if (!nai.key.trim()) throw new NaiError('请先填写 NAI API Key');
  return runNaiWithRetry(
    async () => {
      const resp = await fetch(naiEndpoint(nai.url, 'encode-vibe'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${nai.key.trim()}`,
        },
        body: JSON.stringify({ image: imageBase64, information_extracted: infoExtracted, model }),
        signal,
      });
      if (!resp.ok) throw await naiHttpError(resp, 'vibe 编码失败');
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.length < 100) {
        throw new NaiError(`vibe 编码数据异常(仅 ${bytes.length} 字节),接口可能返回了错误响应`);
      }
      return uint8ToBase64(bytes);
    },
    { signal, onRetry: opts.onRetry, gate: nai.endpointId },
  );
}

export interface ImportedVibe {
  name: string;
  image: string;
  thumbnail: string;
  encodings: NaiVibeEncodings;
  strength: number;
}

/** 解析 .naiv4vibe 文件文本(JSON)为 vibe 条目(不含 id,由调用方补)。 */
export function parseNaiv4vibe(text: string): ImportedVibe {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new NaiError('不是有效的 .naiv4vibe 文件(JSON 解析失败)');
  }
  if (json?.identifier !== 'novelai-vibe-transfer') {
    throw new NaiError('不是 NovelAI vibe 文件(缺少 novelai-vibe-transfer 标识)');
  }
  const encodings: NaiVibeEncodings = {};
  for (const [modelKey, group] of Object.entries(json.encodings ?? {})) {
    const first = Object.values(group as Record<string, any>)[0];
    if (typeof first?.encoding === 'string' && first.encoding) {
      encodings[modelKey] = {
        encoding: first.encoding,
        infoExtracted:
          typeof first.params?.information_extracted === 'number'
            ? first.params.information_extracted
            : 1,
      };
    }
  }
  if (!Object.keys(encodings).length) throw new NaiError('vibe 文件里没有可用的编码数据');
  return {
    name: typeof json.name === 'string' && json.name ? json.name : '导入的 Vibe',
    image: typeof json.image === 'string' ? json.image : '',
    thumbnail: typeof json.thumbnail === 'string' ? json.thumbnail : '',
    encodings,
    strength: clampVibeStrength(json.importInfo?.strength),
  };
}

/** 导出为官方兼容的 .naiv4vibe JSON(全部已编码模型一并带上)。 */
export async function buildNaiv4vibe(vibe: NaiVibe, data: NaiVibeData): Promise<string> {
  const encodings: Record<string, unknown> = {};
  for (const [modelKey, enc] of Object.entries(data.encodings)) {
    encodings[modelKey] = {
      [VIBE_ENCODING_KEY]: {
        encoding: enc.encoding,
        params: { information_extracted: enc.infoExtracted },
      },
    };
  }
  const id = data.image ? await sha256Hex(data.image) : randomUuid();
  return JSON.stringify({
    identifier: 'novelai-vibe-transfer',
    version: 1,
    type: 'image',
    image: data.image,
    id,
    encodings,
    name: vibe.name,
    thumbnail: data.thumbnail,
    createdAt: Date.now(),
    importInfo: {
      model: Object.keys(data.encodings)[0] ?? '',
      information_extracted: 1,
      strength: vibe.strength,
    },
  });
}
