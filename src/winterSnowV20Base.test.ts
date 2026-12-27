import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildNaiAugmentBody,
  buildNaiParameters,
  buildNaiUpscaleV5Body,
  extractAllNaiImages,
  fitAugmentDimensions,
  isEnhanceMaxSupported,
  NAI_AUGMENT_TOOLS,
  naiInpaintModel,
  naiSupportsInpaintStrength,
  naiSupportsOutfitRef,
  naiSupportsPreciseRef,
  naiV5UpscalePrice,
  naiV5UpscaleTargetSize,
  resolveEnhanceDimensions,
  studioDirectPositivePrompt,
} from '@/backends/nai';
import {
  estimateNaiAnlas,
  parseNaiSubscriptionPayload,
  resolveNaiSubscriptionCandidates,
  resolveNaiSubscriptionUrl,
} from '@/backends/naiAnlas';
import {
  adjustNaiWeight,
  centerToGridLabel,
  gridIndexToCenter,
  gridLabelToCenter,
  joinPromptSections,
  snapCenterToGrid,
  tidyNaiPrompt,
} from '@/backends/naiPromptTools';
import {
  computeV5PreciseRefLayout,
  NAI_V5_PRECISE_REF_BUCKETS,
  pickPreciseRefCanvasSize,
  pickV5PreciseRefBucket,
} from '@/backends/refLibraryStore';
import { extractCandidateFromRawMetadata } from '@/backends/imageMetadata';
import { normalizeCharTagStore } from '@/state/charTags';
import {
  buildFeatheredInpaintAlpha,
  computeCoverCropRect,
  inspectImageForStudioImport,
  isPngBase64,
  isStudioGalleryFolder,
  mapCharCenterToFocusedCrop,
  NAI_FREE_INPAINT_MAX_PIXELS,
  parseStudioPromptHashFromFile,
  pickFocusedInpaintTargetSize,
  quantizeMaskRgbaTo8x8Grid,
  resolveFocusedInpaintPlan,
  sanitizeStudioCategory,
  STUDIO_GALLERY_FOLDER,
  STUDIO_UNCLASSIFIED_LABEL,
  studioCategoryFromFolder,
  studioFolderForCategory,
  studioPromptHash,
  suggestInpaintCropBoxFromMaskRgba,
} from '@/pages/studio/studioHelpers';
import {
  clearStudioWorkspaceSnapshot,
  getStudioMemorySnapshot,
  saveStudioWorkspaceSnapshot,
  type StudioSessionSnapshot,
} from '@/pages/studio/studioSessionStore';
import {
  extractWinterSnowPayload,
  mergeWinterSnowIntoRaw,
  stripWinterSnowFromBase,
} from '@/state/winterSnowStore';
import type { ImageSettings, NaiRunConfig } from '@/state/settings';

function makeNaiRun(model: NaiRunConfig['model'] = 'nai-diffusion-5-full'): NaiRunConfig {
  return {
    endpointId: 'nep_official',
    url: 'https://image.novelai.net',
    key: 'pst-test',
    model,
    artist: null,
    qualityTags: '',
    undesiredContent: '',
    sampler: 'k_euler_ancestral',
    steps: 28,
    scale: 5,
    cfgRescale: 0,
    noiseSchedule: 'karras',
    seed: 0,
    varietyBoost: false,
    normalizeRefStrength: true,
    vibes: [],
    portraitSize: '832×1216',
    landscapeSize: '1216×832',
    naturalLanguage: true,
  };
}

describe('冬雪版 v0.2.0 阶段 1 · NAI 协议与底座单测', () => {
  it('权重语法条支持加减权重、归 1 还原、转换旧括号与整理去重', () => {
    const r1 = adjustNaiWeight('1girl, silver hair, blue eyes', 7, 18, 0.1);
    expect(r1.text).toBe('1girl, 1.1::silver hair::, blue eyes');

    const r2 = adjustNaiWeight(r1.text, r1.selectionStart, r1.selectionEnd, 0.1);
    expect(r2.text).toBe('1girl, 1.2::silver hair::, blue eyes');

    const r3 = adjustNaiWeight(r2.text, r2.selectionStart, r2.selectionEnd, -0.2);
    expect(r3.text).toBe('1girl, silver hair, blue eyes');

    // 光标位于词内无选区也能自动识别整词
    const r4 = adjustNaiWeight('1girl, {long hair}, smile', 11, 11, 0.1);
    expect(r4.text).toBe('1girl, 1.15::long hair::, smile');

    expect(tidyNaiPrompt('1girl， 1.2::silver hair, long hair:: , 1girl ,  blue eyes,')).toBe(
      '1girl, 1.2::silver hair, long hair::, blue eyes',
    );
  });

  it('5×5 角色位置网格与 centers 坐标双向换算准确', () => {
    expect(gridIndexToCenter(0, 0)).toEqual({ x: 0.1, y: 0.1 });
    expect(gridIndexToCenter(2, 2)).toEqual({ x: 0.5, y: 0.5 });
    expect(gridLabelToCenter('E5')).toEqual({ x: 0.9, y: 0.9 });
    expect(gridLabelToCenter('AI')).toBeNull();
    expect(centerToGridLabel({ x: 0.3, y: 0.7 })).toBe('B4');
    expect(centerToGridLabel(null)).toBe('AI');
  });

  it('官号订阅 URL 正确去掉 /ai/ 前缀并准确汇总 Anlas 与估算消耗', () => {
    expect(resolveNaiSubscriptionUrl('https://image.novelai.net/ai/generate-image')).toBe(
      'https://image.novelai.net/user/subscription',
    );
    expect(resolveNaiSubscriptionUrl('https://api.novelai.net')).toBe(
      'https://image.novelai.net/user/subscription',
    );
    expect(resolveNaiSubscriptionUrl('https://proxy.example.com/nai/ai/generate-image')).toBe(
      'https://proxy.example.com/nai/user/subscription',
    );
    // 自定义反代 + 官方 pst- Token：反代优先，官号兜底；非 pst- 绝不向官方发送
    expect(resolveNaiSubscriptionCandidates('https://proxy.example.com/nai', 'pst-abc123')).toContain(
      'https://image.novelai.net/user/subscription',
    );
    expect(resolveNaiSubscriptionCandidates('https://proxy.example.com/nai', 'sk-thirdparty')).not.toContain(
      'https://image.novelai.net/user/subscription',
    );

    const sub = parseNaiSubscriptionPayload({
      tier: 3,
      active: true,
      expiresAt: 1800000000,
      trainingStepsLeft: { fixedTrainingStepsLeft: 9500, purchasedTrainingSteps: 1200 },
      usage: { percent: 94.5, purchasedPercent: 10, isNegative: false, timeUntilNextPercent: 360 },
    });
    expect(sub?.tierName).toBe('Opus');
    expect(sub?.totalAnlas).toBe(10700);
    expect(sub?.expiresAtMs).toBe(1800000000000);
    expect(sub?.v5Percent).toBe(94.5);
    expect(sub?.v5PurchasedPercent).toBe(10);
    expect(sub?.v5TimeUntilNextSec).toBe(360);
    expect(parseNaiSubscriptionPayload({ ok: true })).toBeNull();

    // Opus 小图免费，开精准参考每张 +5 点
    const free = estimateNaiAnlas({
      model: 'nai-diffusion-5-full',
      width: 832,
      height: 1216,
      steps: 28,
      isOpus: true,
      preciseRefCount: 0,
    });
    expect(free.opusFree).toBe(true);
    expect(free.total).toBe(0);

    const withRef = estimateNaiAnlas({
      model: 'nai-diffusion-5-full',
      width: 832,
      height: 1216,
      steps: 28,
      isOpus: true,
      preciseRefCount: 2,
      batchCount: 2,
    });
    expect(withRef.opusFree).toBe(false);
    expect(withRef.total).toBe(20);
  });

  it('NAI buildNaiParameters 正确注入角色 UC、5×5 坐标与全类型精准参考', () => {
    expect(naiSupportsPreciseRef('nai-diffusion-5-full')).toBe(true);
    expect(naiSupportsPreciseRef('nai-diffusion-5-full-medium')).toBe(false);
    expect(naiSupportsPreciseRef('nai-diffusion-4-5-full')).toBe(true);
    expect(naiSupportsInpaintStrength('nai-diffusion-5-full')).toBe(true);
    expect(naiSupportsInpaintStrength('nai-diffusion-5-full-medium')).toBe(false);
    expect(naiSupportsOutfitRef('nai-diffusion-5-full')).toBe(true);
    expect(naiSupportsOutfitRef('nai-diffusion-4-5-full')).toBe(false);
    expect(naiInpaintModel('nai-diffusion-5-full')).toBe('nai-diffusion-5-full-inpainting');
    expect(naiInpaintModel('nai-diffusion-5-full-medium')).toBe('nai-diffusion-5-full-medium-inpainting');
    expect(naiInpaintModel('nai-diffusion-5-curated')).toBe('nai-diffusion-4-5-curated-inpainting');

    const paramsV5 = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl, 1boy, cafe',
      characters: [
        { name: 'A', tag: '1girl, black hair', nl: '', uc: 'glasses, hat', center: { x: 0.3, y: 0.5 } },
        { name: 'B', tag: '1boy, silver hair', nl: '', uc: 'beard', center: { x: 0.7, y: 0.5 } },
      ],
      preciseRefs: [
        { imageBase64: 'A1', refType: 'character', strength: 3.5, preferSameOutfit: false },
        { imageBase64: 'A2', refType: 'character', strength: 3.5, preferSameOutfit: true },
        { imageBase64: 'S1', refType: 'style', strength: 2.0 },
        { imageBase64: 'B1', refType: 'character&style', strength: 2.5, preferSameOutfit: true },
        { imageBase64: 'B2', refType: 'character&style', strength: 2.5, preferSameOutfit: false },
        { imageBase64: 'C1', refType: 'costume', strength: 5.0 },
      ],
    });
    expect(paramsV5.use_coords).toBe(true);
    const v4Pos = paramsV5.v4_prompt as { use_coords: boolean; caption: { char_captions: Array<{ centers: unknown[] }> } };
    const v4Neg = paramsV5.v4_negative_prompt as { caption: { char_captions: Array<{ char_caption: string; centers: unknown[] }> } };
    expect(v4Pos.use_coords).toBe(true);
    expect(v4Pos.caption.char_captions[0].centers).toEqual([{ x: 0.3, y: 0.5 }]);
    expect(v4Neg.caption.char_captions[0].char_caption).toBe('glasses, hat');
    expect(v4Neg.caption.char_captions[1].char_caption).toBe('beard');
    expect(paramsV5.director_reference_images).toEqual(['A1', 'A2', 'S1', 'B1', 'B2', 'C1']);
    expect(paramsV5.director_reference_strength_values).toEqual([3.5, 3.5, 2, 2.5, 2.5, 5]);
    expect(
      (paramsV5.director_reference_descriptions as Array<{ caption: { base_caption: string } }>).map(
        d => d.caption.base_caption,
      ),
    ).toEqual([
      'character',
      'character_mainoutfit',
      'style',
      'character&style',
      'character&style_anyoutfit',
      'costume',
    ]);
    expect(paramsV5.director_reference_secondary_strength_values).toEqual([0, 0, 0, 0, 0, 0]);

    // V5 精准参考超过官方 16 张上限时安全截断，防 400/422
    const paramsV5Cap = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl',
      preciseRefs: Array.from({ length: 20 }, (_, i) => ({
        imageBase64: `IMG_${i}`,
        refType: 'style' as const,
        strength: 1,
      })),
    });
    expect((paramsV5Cap.director_reference_images as string[]).length).toBe(16);

    // V5 Medium 官方锁定负面词：角色 UC 必须自动清空
    const paramsMed = buildNaiParameters(makeNaiRun('nai-diffusion-5-full-medium'), {
      prompt: '1girl',
      characters: [{ name: 'A', tag: '1girl', nl: '', uc: 'hat' }],
    });
    const medNeg = paramsMed.v4_negative_prompt as { caption: { char_captions: Array<{ char_caption: string }> } };
    expect(medNeg.caption.char_captions[0].char_caption).toBe('');

    // V4.5 忠实度反向映射 + 强度自动钳制到 0~1 上限 + 跳过 V5 独占 costume
    const paramsV45 = buildNaiParameters(makeNaiRun('nai-diffusion-4-5-full'), {
      prompt: '1girl',
      preciseRefs: [
        { imageBase64: 'CCC', refType: 'character&style', strength: 3.2, fidelity: 0.7 },
        { imageBase64: 'DDD', refType: 'costume', strength: 0.6 },
      ],
    });
    expect(paramsV45.director_reference_images).toEqual(['CCC']);
    expect(paramsV45.director_reference_strength_values).toEqual([1]);
    expect(paramsV45.director_reference_secondary_strength_values).toEqual([0.3]);

    // V5 局部重绘对齐官方 Web 与 Plana：跳过精准参考，写入 inpaintImg2ImgStrength、嵌套 img2img 块，且强制 noise: 0 防遮罩崩坏
    const paramsInfill = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl',
      infill: {
        image: 'IMG',
        mask: 'MSK',
        strength: 0.75,
        noise: 0.4,
        clientComposite: true,
      },
      preciseRefs: [{ imageBase64: 'AAA', refType: 'character', strength: 0.8 }],
    });
    expect(paramsInfill.image).toBe('IMG');
    expect(paramsInfill.mask).toBe('MSK');
    expect(paramsInfill.strength).toBe(0.75);
    expect(paramsInfill.inpaintImg2ImgStrength).toBe(0.75);
    expect(paramsInfill.img2img).toEqual({ strength: 0.75, color_correct: true });
    expect(paramsInfill.noise).toBe(0);
    expect(paramsInfill.add_original_image).toBe(false);
    expect(paramsInfill.director_reference_images).toBeUndefined();

    // 满强度 1.0 局部重绘省略嵌套 img2img 块；V5 Medium 重绘强度恒锁定为 1
    const paramsInfillFull = buildNaiParameters(makeNaiRun('nai-diffusion-5-full-medium'), {
      prompt: '1girl',
      infill: { image: 'IMG', mask: 'MSK', strength: 0.5 },
    });
    expect(paramsInfillFull.inpaintImg2ImgStrength).toBe(1);
    expect(paramsInfillFull.img2img).toBeUndefined();

    // V5 模型自动清洗旧模型的非 karras 噪声表
    const v5LegacySched = makeNaiRun('nai-diffusion-5-full');
    v5LegacySched.noiseSchedule = 'exponential';
    expect(buildNaiParameters(v5LegacySched, { prompt: '1girl' }).noise_schedule).toBe('karras');

    // 普通图生图对齐官方 Web / Plana：顶层不发冗余 color_correct（仅 infill 强度 <1 的嵌套 img2img 块带 color_correct）
    const paramsImg2Img = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl',
      img2img: { image: 'BASE', strength: 0.6, noise: 0.05 },
    });
    expect(paramsImg2Img.image).toBe('BASE');
    expect('color_correct' in paramsImg2Img).toBe(false);
    expect(paramsImg2Img.noise).toBe(0.05);

    // V5 透明背景直出：按实际发送模型 sendModel 判断（V5 Curated 重绘回退 4.5 Curated 时不发）
    const paramsV5Trans = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl, solo, transparent background',
    });
    expect(paramsV5Trans.straight_alpha).toBe(true);
    expect(paramsV5Trans.tag_hint_transparent_background).toBe(true);

    const paramsV5CharTrans = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl, solo',
      characters: [{ name: 'A', tag: 'girl, transparent background', nl: '' }],
    });
    expect(paramsV5CharTrans.tag_hint_transparent_background).toBe(true);

    const paramsV5CuratedInfill = buildNaiParameters(makeNaiRun('nai-diffusion-5-curated'), {
      prompt: '1girl, transparent background',
      infill: { image: 'IMG', mask: 'MSK', strength: 0.8 },
    });
    expect('straight_alpha' in paramsV5CuratedInfill).toBe(false);
    expect('tag_hint_transparent_background' in paramsV5CuratedInfill).toBe(false);

    const paramsV45Plain = buildNaiParameters(makeNaiRun('nai-diffusion-4-5-full'), {
      prompt: '1girl, transparent background',
    });
    expect('straight_alpha' in paramsV45Plain).toBe(false);

    // 框选重绘角色坐标换算进局部发送框 + PNG 魔数识别
    expect(
      mapCharCenterToFocusedCrop(
        { x: 0.7, y: 0.5 },
        1000,
        1000,
        { px: 500, py: 200, pw: 500, ph: 600 },
      ),
    ).toEqual({ x: 0.4, y: 0.5 });
    expect(
      mapCharCenterToFocusedCrop(
        { x: 0.1, y: 0.95 },
        1000,
        1000,
        { px: 500, py: 200, pw: 500, ph: 600 },
      ),
    ).toEqual({ x: 0, y: 1 });
    expect(isPngBase64('iVBORw0KGgoAAAANSUhEUg==')).toBe(true);
    expect(isPngBase64('/9j/4AAQSkZJRgABAQAAAQ==')).toBe(false);
    expect(isPngBase64('UklGRiIAAABXRUJQVlA4')).toBe(false);
  });

  it('绘台多分区合并、所见即所得拼词、8×8 遮罩量化与库图/本地图分流探测准确', async () => {
    expect(joinPromptSections([' 0.8::artist:a::, ', '', ' ，1girl, smile， ', 'snow'])).toBe(
      '0.8::artist:a::, 1girl, smile, snow',
    );
    expect(snapCenterToGrid({ x: 0.28, y: 0.72 })).toEqual({ x: 0.3, y: 0.7 });

    const run = makeNaiRun('nai-diffusion-5-full');
    run.artist = { id: 'a1', name: '残留画师串', prompt: 'artist:should_not_leak', quality: '', negative: 'bad_leak' };
    // 所见即所得：不泄漏后台方案画师串，缺质量词自动补官方质量词，已含质量词绝不重复补
    expect(studioDirectPositivePrompt(run, '0.8::my_artist::, 1girl, cafe', 'Warm light')).toBe(
      '0.8::my_artist::, 1girl, cafe, very aesthetic, masterpiece, no text. Warm light',
    );
    expect(
      studioDirectPositivePrompt(run, '1girl, cafe, very aesthetic, masterpiece, no text'),
    ).toBe('1girl, cafe, very aesthetic, masterpiece, no text');

    const directParams = buildNaiParameters(run, {
      prompt: '0.8::my_artist::, 1girl',
      studioDirectMode: true,
    });
    expect((directParams.v4_prompt as { caption: { base_caption: string } }).caption.base_caption).not.toContain(
      'should_not_leak',
    );
    expect(directParams.negative_prompt).not.toContain('bad_leak');

    // 8×8 网格量化：单点涂抹自动激活整块 8×8 白色潜空间格，未涂抹格保持纯黑
    const rgba = new Uint8ClampedArray(16 * 8 * 4);
    // 在左格 (3, 4) 画一个红点，右格全空
    const dotIdx = (4 * 16 + 3) * 4;
    rgba[dotIdx] = 255;
    rgba[dotIdx + 3] = 255;
    quantizeMaskRgbaTo8x8Grid(rgba, 16, 8);
    expect(rgba[0]).toBe(255); // (0,0) 属左 8×8 格 -> 整格白
    expect(rgba[(7 * 16 + 7) * 4]).toBe(255); // (7,7) 属左 8×8 格 -> 白
    expect(rgba[(0 * 16 + 8) * 4]).toBe(0); // (8,0) 属右 8×8 格 -> 纯黑

    // 羽化遮罩：遮罩外部严格保持 alpha = 0，内部边缘平滑羽化
    const binMask = new Uint8Array(16 * 16);
    for (let y = 4; y < 12; y += 1) {
      for (let x = 4; x < 12; x += 1) binMask[y * 16 + x] = 255;
    }
    const feathered = buildFeatheredInpaintAlpha(binMask, 16, 16, 2);
    expect(feathered[0]).toBe(0); // 遮罩外 100% 为 0
    expect(feathered[4 * 16 + 4]).toBeGreaterThan(0);
    expect(feathered[4 * 16 + 4]).toBeLessThan(255); // 遮罩内边缘柔和过渡
    expect(feathered[8 * 16 + 8]).toBe(255); // 遮罩中心满值

    // 库内图片导入探测：精准分离画师串（主体）与画面提示词（分区）及采样参数
    const libIns = await inspectImageForStudioImport({
      src: 'data:image/png;base64,AAA',
      name: '剧情原图',
      isLibrarySource: true,
      explicitFloorRecipe: {
        prompt: '1girl, snowy window',
        nl: 'Soft warm glow',
        characters: [{ name: '棉角色', tag: '1girl, black hair', uc: 'hat' }],
        seed: 8888,
        meta: {
          backend: 'nai',
          model: 'nai-diffusion-5-full',
          width: 832,
          height: 1216,
          positive: '0.8::artist:foo::, 1girl, snowy window, very aesthetic, masterpiece, no text',
          negative: 'lowres, custom_neg',
          artist: { id: 'art_1', name: '冬日画风', prompt: '0.8::artist:foo::' },
          vibes: [],
          params: { steps: 25, cfg: 5.5, sampler: 'k_euler_ancestral', quality: 'very aesthetic, masterpiece, no text' },
        },
      },
    });
    expect(libIns.isLibrarySource).toBe(true);
    expect(libIns.artistPrompt).toBe('0.8::artist:foo::');
    expect(libIns.artistName).toBe('冬日画风');
    expect(libIns.prompt).toBe('1girl, snowy window');
    expect(libIns.negative).toBe('lowres, custom_neg');
    expect(libIns.boundParams?.steps).toBe(25);
    expect(libIns.boundParams?.scale).toBe(5.5);
  });

  it('Director Tools 请求体与官方精准参考按模型分流（V4.5 黑边画布 vs V5 97 档 1MP Cover 分桶）', () => {
    // V4.5 / 默认缺省：维持原 1024×1536 / 1536×1024 / 1472×1472
    expect(pickPreciseRefCanvasSize(832, 1216)).toEqual({ width: 1024, height: 1536 });
    expect(pickPreciseRefCanvasSize(1216, 832, 'nai-diffusion-4-5-full')).toEqual({ width: 1536, height: 1024 });
    expect(pickPreciseRefCanvasSize(1024, 1024, 'nai-diffusion-4-5-curated')).toEqual({ width: 1472, height: 1472 });

    // V5：官方 97 档约 1MP 桶表 + Cover 居中裁切精确几何（对齐官方 Web / Plana）
    expect(NAI_V5_PRECISE_REF_BUCKETS.length).toBe(97);
    expect(NAI_V5_PRECISE_REF_BUCKETS.every(([w, h]) => w % 64 === 0 && h % 64 === 0)).toBe(true);
    expect(pickPreciseRefCanvasSize(832, 1216, 'nai-diffusion-5-full')).toEqual({ width: 832, height: 1216 });
    expect(pickPreciseRefCanvasSize(1024, 1024, 'nai-diffusion-5-curated')).toEqual({ width: 1024, height: 1024 });
    expect(pickV5PreciseRefBucket(1920, 1080)).toEqual({ width: 1344, height: 768 });
    expect(pickV5PreciseRefBucket(100, 3000)).toEqual({ width: 256, height: 4096 });
    expect(pickV5PreciseRefBucket(3000, 100)).toEqual({ width: 4096, height: 256 });

    expect(computeV5PreciseRefLayout(832, 1216)).toEqual({
      bucketW: 832,
      bucketH: 1216,
      resizeW: 832,
      resizeH: 1216,
      left: 0,
      top: 0,
      exactMatch: true,
    });
    expect(computeV5PreciseRefLayout(1920, 1080)).toEqual({
      bucketW: 1344,
      bucketH: 768,
      resizeW: 1365,
      resizeH: 768,
      left: 10,
      top: 0,
      exactMatch: false,
    });

    expect(
      buildNaiAugmentBody({
        reqType: 'emotion',
        image: 'BASE64',
        width: 832,
        height: 1216,
        emotion: 'shy',
        prompt: 'blush',
        defry: 2,
      }),
    ).toEqual({
      req_type: 'emotion',
      image: 'BASE64',
      width: 832,
      height: 1216,
      prompt: 'shy;;blush',
      defry: 2,
    });
  });

  it('原图元数据提取保留多角色、角色 UC 与坐标，且角色库/独立文件仓正确保留新字段', () => {
    const candidate = extractCandidateFromRawMetadata(
      {
        Comment: JSON.stringify({
          width: 832,
          height: 1216,
          seed: 424242,
          v4_prompt: {
            use_coords: true,
            caption: {
              base_caption: '2girls, cafe',
              char_captions: [
                { char_caption: 'girl, black hair', centers: [{ x: 0.3, y: 0.5 }] },
              ],
            },
          },
          v4_negative_prompt: {
            caption: {
              base_caption: 'lowres',
              char_captions: [
                { char_caption: 'glasses', centers: [{ x: 0.3, y: 0.5 }] },
              ],
            },
          },
        }),
      },
      'sample.png',
      'PNG 文本块',
    );
    expect(candidate.characters).toEqual([
      { prompt: 'girl, black hair', uc: 'glasses', center: { x: 0.3, y: 0.5 } },
    ]);
    expect(candidate.sourceSeed).toBe('424242');

    const entries = normalizeCharTagStore({
      entries: [{ name: '测试角色', raw: '1girl, red eyes', uc: 'hat, glasses' }],
    });
    expect(entries[0]?.uc).toBe('hat, glasses');

    const mockSettings = {
      nai: {
        plans: [
          {
            id: 'p1',
            preciseRefs: [{ refId: 'ref_1', refType: 'style', strength: 0.7, fidelity: 1, preferSameOutfit: false }],
          },
        ],
        refAssets: [
          {
            id: 'ref_1',
            name: '水彩画风',
            kind: 'precise',
            group: '画风',
            dataPath: '/user/files/bbi-ref-1.json',
            thumbnailPath: '',
            width: 832,
            height: 1216,
            refType: 'style',
            strength: 2.5,
            fidelity: 1,
            preferSameOutfit: false,
            createdAt: 1,
          },
        ],
      },
      studioChars: [{ name: '绘台OC', fields: {}, raw: '1girl, silver hair', nl: '', uc: 'hat', source: 'manual', desc: '', history: [] }],
      cardCharArchive: {
        '测试角色卡': [{ name: '卡内主角', fields: {}, raw: '1boy, black hair', nl: '', source: 'manual', desc: '', history: [] }],
      },
      studioEndpointId: 'nep_official',
      studioGalleryCategories: ['圣诞壁纸', '角色立绘'],
      studioActiveCategory: '圣诞壁纸',
      studioSessionLocked: false,
      autoTag: { directorPresets: {}, selectDraw: {}, bonus: {} },
      storage: { keepJpegExif: false },
      appearance: {},
    } as unknown as ImageSettings;

    const payload = extractWinterSnowPayload(mockSettings, 100);
    expect(payload.refAssets?.length).toBe(1);
    expect(payload.planPreciseRefs?.p1?.length).toBe(1);
    expect(payload.studioChars?.length).toBe(1);
    expect(payload.cardCharArchive?.['测试角色卡']?.length).toBe(1);
    expect(payload.studioEndpointId).toBe('nep_official');
    expect(payload.studioGalleryCategories).toEqual(['圣诞壁纸', '角色立绘']);
    expect(payload.studioActiveCategory).toBe('圣诞壁纸');
    expect(payload.studioSessionLocked).toBe(false);

    const stripped = stripWinterSnowFromBase(mockSettings);
    expect((stripped.nai as Record<string, unknown>).refAssets).toBeUndefined();
    expect(((stripped.nai as { plans: Array<Record<string, unknown>> }).plans[0]).preciseRefs).toBeUndefined();
    expect(stripped.studioChars).toBeUndefined();
    expect(stripped.cardCharArchive).toBeUndefined();
    expect(stripped.studioEndpointId).toBeUndefined();
    expect(stripped.studioGalleryCategories).toBeUndefined();
    expect(stripped.studioActiveCategory).toBeUndefined();
    expect(stripped.studioSessionLocked).toBeUndefined();

    const merged = mergeWinterSnowIntoRaw(stripped, payload);
    expect(((merged.nai as { refAssets: unknown[] }).refAssets).length).toBe(1);
    expect(((merged.nai as { plans: Array<{ preciseRefs: unknown[] }> }).plans[0]).preciseRefs.length).toBe(1);
    expect((merged.studioChars as unknown[]).length).toBe(1);
    expect(((merged.cardCharArchive as Record<string, unknown[]>)['测试角色卡']).length).toBe(1);
    expect(merged.studioEndpointId).toBe('nep_official');
    expect(merged.studioGalleryCategories).toEqual(['圣诞壁纸', '角色立绘']);
    expect(merged.studioActiveCategory).toBe('圣诞壁纸');
    expect(merged.studioSessionLocked).toBe(false);
  });

  it('绘台图库分类目录映射与名称清洗正确，未选自动归入未分类', () => {
    expect(sanitizeStudioCategory('')).toBe('');
    expect(sanitizeStudioCategory('未分类')).toBe('');
    expect(sanitizeStudioCategory('  圣诞/壁纸:*  ')).toBe('圣诞壁纸');

    expect(studioFolderForCategory('')).toBe(STUDIO_GALLERY_FOLDER);
    expect(studioFolderForCategory('未分类')).toBe(STUDIO_GALLERY_FOLDER);
    expect(studioFolderForCategory('圣诞壁纸')).toBe('柏宝绘_绘台_圣诞壁纸');

    expect(isStudioGalleryFolder('柏宝绘_绘台')).toBe(true);
    expect(isStudioGalleryFolder('柏宝绘_绘台_圣诞壁纸')).toBe(true);
    expect(isStudioGalleryFolder('柏宝绘_小猫咪')).toBe(false);

    expect(studioCategoryFromFolder('柏宝绘_绘台')).toBe(STUDIO_UNCLASSIFIED_LABEL);
    expect(studioCategoryFromFolder('柏宝绘_绘台_圣诞壁纸')).toBe('圣诞壁纸');

    // 同词哈希：完全一致同哈希，一字之差不同哈希，老图/无词修图不误合并
    const h1 = studioPromptHash('<bbi_image>1girl, snowy night</bbi_image>');
    const h2 = studioPromptHash('<bbi_image>1girl, snowy night</bbi_image>');
    const h3 = studioPromptHash('<bbi_image>1girl, sunny day</bbi_image>');
    expect(h1).toBeTruthy();
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(parseStudioPromptHashFromFile(`bbi_studio_${h1}-g1abc2345xy.png`)).toBe(h1.toLowerCase());
    expect(parseStudioPromptHashFromFile('bbi_studio-g1abc2345xy.png')).toBeNull();
    expect(parseStudioPromptHashFromFile('studio_1766000000_abcd.png')).toBeNull();

    // 等比居中裁切防压扁：同比例不裁，反向比例居中裁剪且底图/遮罩同源坐标
    expect(computeCoverCropRect(832, 1216, 832, 1216)).toEqual({ sx: 0, sy: 0, sw: 832, sh: 1216, cropped: false });
    const v2h = computeCoverCropRect(832, 1216, 1216, 832);
    expect(v2h.cropped).toBe(true);
    expect(v2h.sw).toBe(832);
    expect(v2h.sh).toBeLessThan(1216);
    expect(v2h.sy).toBeGreaterThan(0);
    const h2v = computeCoverCropRect(1216, 832, 832, 1216);
    expect(h2v.cropped).toBe(true);
    expect(h2v.sh).toBe(832);
    expect(h2v.sw).toBeLessThan(1216);
    expect(h2v.sx).toBeGreaterThan(0);
  });

  it('官方 V5 2× 扩散超分计费、Enhance 放大增强协议、修图尺寸钳制解包与绘台锁定记忆准确', async () => {
    // 1. V5 扩散超分阶梯计费与输出尺寸
    expect(naiV5UpscalePrice(832, 1216)).toBe(1);
    expect(naiV5UpscalePrice(1024, 1536)).toBe(2);
    expect(naiV5UpscalePrice(1216, 1856)).toBe(3);
    expect(naiV5UpscalePrice(1536, 2048)).toBe(4);
    expect(naiV5UpscalePrice(1664, 2432)).toBeNull(); // 超出 3,145,728 像素上限不再受理
    expect(naiV5UpscaleTargetSize(832, 1216)).toEqual({ width: 1664, height: 2432 });
    expect(naiV5UpscaleTargetSize(837, 1221)).toEqual({ width: 1664, height: 2432 });

    expect(buildNaiUpscaleV5Body({ image: ' RAW_B64 ', model: 'nai-diffusion-5-curated' })).toEqual({
      image: 'RAW_B64',
      model: 'nai-diffusion-5-curated',
      declared_blur_sigma: 0,
    });
    expect(buildNaiUpscaleV5Body({ image: 'RAW_B64', model: 'nai-diffusion-4-5-full' })).toEqual({
      image: 'RAW_B64',
      model: 'nai-diffusion-5-full',
      declared_blur_sigma: 0,
    });

    // 2. Director Tools 超清长截图自动钳制到 ≤ 314 万像素且 64 对齐 + 兼容裸 PNG 与多图 ZIP
    const clamped = fitAugmentDimensions(2400, 4200);
    expect(clamped.width % 64).toBe(0);
    expect(clamped.height % 64).toBe(0);
    expect(clamped.width * clamped.height).toBeLessThanOrEqual(1024 * 3072);

    const rawPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
    const extractedRaw = extractAllNaiImages(rawPng.buffer);
    expect(extractedRaw).toHaveLength(1);
    expect(extractedRaw[0]?.filename).toBe('image_0.png');

    const multiZip = zipSync({
      'image_2.png': new Uint8Array([3]),
      'image_0.png': new Uint8Array([1]),
      'image_1.png': new Uint8Array([2]),
    });
    const extractedZip = extractAllNaiImages(multiZip.buffer as ArrayBuffer);
    expect(extractedZip.map(e => e.filename)).toEqual(['image_0.png', 'image_1.png', 'image_2.png']);

    // 3. 图生图 Enhance 放大增强：832×1216 的 1.5× 直发 1248×1824；V5 Max ✨ 发原尺寸 + upscaled_enhance: true
    expect(isEnhanceMaxSupported(832, 1216, 'nai-diffusion-5-full')).toBe(true);
    expect(isEnhanceMaxSupported(832, 1216, 'nai-diffusion-4-5-full')).toBe(false);
    expect(isEnhanceMaxSupported(1600, 1600, 'nai-diffusion-5-full')).toBe(false); // >= 251 万像素禁用 Max

    expect(NAI_AUGMENT_TOOLS.map(t => t.value)).toEqual([
      'bg-removal',
      'lineart',
      'sketch',
      'declutter',
      'colorize',
      'emotion',
    ]);
    expect(resolveEnhanceDimensions(832, 1216, 'upscale-2x', 'nai-diffusion-5-full')).toEqual({
      sendW: 832,
      sendH: 1216,
      targetW: 1664,
      targetH: 2432,
      upscaledEnhance: false,
    });

    const enh15 = resolveEnhanceDimensions(832, 1216, '1.5x', 'nai-diffusion-5-full');
    expect(enh15).toEqual({
      sendW: 1248,
      sendH: 1824,
      targetW: 1248,
      targetH: 1824,
      upscaledEnhance: false,
    });

    const enhMax = resolveEnhanceDimensions(832, 1216, 'max', 'nai-diffusion-5-full');
    expect(enhMax.sendW).toBe(832);
    expect(enhMax.sendH).toBe(1216);
    expect(enhMax.upscaledEnhance).toBe(true);
    expect(enhMax.targetW * enhMax.targetH).toBeLessThanOrEqual(1024 * 3072);

    const params15 = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl',
      width: 1248,
      height: 1824,
      img2img: {
        image: 'BASE',
        strength: 0.5,
        noise: 0,
        allowEnhanceSize: true,
      },
    });
    expect(params15.width).toBe(1248);
    expect(params15.height).toBe(1824);
    expect(params15.upscaled_enhance).toBeUndefined();

    const paramsMax = buildNaiParameters(makeNaiRun('nai-diffusion-5-full'), {
      prompt: '1girl',
      width: 832,
      height: 1216,
      img2img: {
        image: 'BASE',
        strength: 0.5,
        noise: 0,
        upscaledEnhance: true,
        allowEnhanceSize: true,
      },
    });
    expect(paramsMax.width).toBe(832);
    expect(paramsMax.height).toBe(1216);
    expect(paramsMax.upscaled_enhance).toBe(true);

    // 4. 绘台工作区锁定内存快照同步存取与清空
    await clearStudioWorkspaceSnapshot();
    expect(getStudioMemorySnapshot()).toBeNull();
    const dummySnap = {
      v: 1,
      savedAt: 123,
      mode: 'infill',
      customModel: 'nai-diffusion-5-full',
      activeSizeTier: 'normal',
      widthVal: 832,
      heightVal: 1216,
      stepsVal: 28,
      scaleVal: 5,
      cfgRescaleVal: 0,
      samplerVal: 'k_euler_ancestral',
      noiseScheduleVal: 'karras',
      seedLocked: false,
      seedVal: 0,
      batchCount: 1,
      selectedArtistId: '',
      selectedArtistName: '',
      randomArtistMode: false,
      promptSections: [{ isMain: true, label: '主体', text: '1girl, snow', collapsed: false }],
      nlText: '',
      negativeOverride: '',
      showAdvancedText: false,
      characters: [],
      preciseRefs: [],
      refsOpen: false,
      paramsOpen: false,
      baseImageSrc: 'data:image/png;base64,AAA',
      baseImageWidth: 832,
      baseImageHeight: 1216,
      img2imgStrength: 0.5,
      img2imgNoise: 0,
      enhanceScale: 'none',
      infillStrength: 1,
      infillAddOriginal: true,
      maskDataUrl: 'data:image/png;base64,BBB',
      hasMaskStroke: true,
      augmentType: 'bg-removal',
      augmentPrompt: '',
      augmentEmotion: 'happy',
      augmentDefry: 0,
      floorAnchor: null,
      linkedCharName: '',
      results: [],
      activeResultId: null,
    } satisfies StudioSessionSnapshot;
    await saveStudioWorkspaceSnapshot(dummySnap);
    expect(getStudioMemorySnapshot()?.mode).toBe('infill');
    expect(getStudioMemorySnapshot()?.promptSections[0]?.text).toBe('1girl, snow');
    await clearStudioWorkspaceSnapshot();
    expect(getStudioMemorySnapshot()).toBeNull();

    // 5. 框选聚焦重绘（Focused Inpainting）：任意框选比例均对齐 64 倍数且恒 ≤ 1,048,576 免费档像素，无拉伸且包住涂抹区
    for (const ratio of [1, 832 / 1216, 1216 / 832, 0.55, 1.8]) {
      const sz = pickFocusedInpaintTargetSize(ratio);
      expect(sz.sendW % 64).toBe(0);
      expect(sz.sendH % 64).toBe(0);
      expect(sz.sendW * sz.sendH).toBeLessThanOrEqual(NAI_FREE_INPAINT_MAX_PIXELS);
    }
    expect(pickFocusedInpaintTargetSize(1)).toEqual({ sendW: 1024, sendH: 1024 });

    // 2× 超分大图 (1664×2432) 上框选脸部局部：送审尺寸严格不超大图扣点线，且裁剪像素框与送审宽高比一致零变形
    const planOnBig = resolveFocusedInpaintPlan(1664, 2432, { x: 0.28, y: 0.12, w: 0.42, h: 0.3 });
    expect(planOnBig.sendW * planOnBig.sendH).toBeLessThanOrEqual(NAI_FREE_INPAINT_MAX_PIXELS);
    expect(planOnBig.px).toBeGreaterThanOrEqual(0);
    expect(planOnBig.py).toBeGreaterThanOrEqual(0);
    expect(planOnBig.px + planOnBig.pw).toBeLessThanOrEqual(1664);
    expect(planOnBig.py + planOnBig.ph).toBeLessThanOrEqual(2432);
    expect(Math.abs(planOnBig.pw / planOnBig.ph - planOnBig.sendW / planOnBig.sendH)).toBeLessThan(0.01);

    // 按已涂抹遮罩自动推导带上下文留白的选框：完整覆盖涂抹点并留足周边参考
    const maskSample = new Uint8ClampedArray(100 * 150 * 4);
    for (let y = 30; y <= 40; y += 1) {
      for (let x = 45; x <= 55; x += 1) {
        const off = (y * 100 + x) * 4;
        maskSample[off] = 255;
        maskSample[off + 3] = 255;
      }
    }
    const autoBox = suggestInpaintCropBoxFromMaskRgba(maskSample, 100, 150, 1664, 2432);
    expect(autoBox.x).toBeLessThanOrEqual(0.45);
    expect(autoBox.x + autoBox.w).toBeGreaterThanOrEqual(0.56);
    expect(autoBox.y).toBeLessThanOrEqual(0.2);
    expect(autoBox.y + autoBox.h).toBeGreaterThanOrEqual(0.28);
  });
});
