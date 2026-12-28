import { unzipSync } from 'fflate';
import { reactive } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  looksLikeA1111Parameters,
  parseImageMetadataFromBytes,
} from '@/backends/imageMetadata';
import { injectJpegUserComment } from '@/backends/jpegExif';
import { promptHash } from '@/floor/storage';
import {
  classifyContainerMetadataForClean,
  cleanAlphaStealthBits,
  deduplicateCleanFilename,
  findFloorContextByImagePath,
  isFloorAnchorValidForCurrentChat,
  packCleanedImagesToZip,
  writeStudioImageBackToFloor,
} from '@/pages/studio/studioHelpers';
import {
  sanitizeStudioSnapshotForStorage,
  type StudioSessionSnapshot,
} from '@/pages/studio/studioSessionStore';
import { PROP_CARD_STYLE_POOL_OPTIONS } from '@/state/settings';

const mockGetContext = vi.fn();

vi.mock('@/st/context', () => ({
  getContext: () => mockGetContext(),
}));

describe('绘台跨对话 floorAnchor 串台防线与「清除数据」Alpha 隐写剥离引擎', () => {
  afterEach(() => {
    mockGetContext.mockReset();
  });

  it('floorAnchor 严格绑定 chatId + 槽位哈希：同对话放行，切去 B 对话 / 主页 / 旧无 chatId 快照全部拦截', async () => {
    const tagA = '<bbi_image>1girl, sunlit classroom<size>portrait</size></bbi_image>';
    const hashA = promptHash(tagA);
    const tagB = '<bbi_image>1boy, rainy street<size>landscape</size></bbi_image>';

    const chatAMsg = {
      mes: `A 对话第 3 楼正文\n${tagA}`,
      swipe_id: 0,
      extra: {
        bbiImage: {
          0: {
            [hashA]: [
              {
                path: 'user/images/CharA/bbi_a_01.png',
                slotSeq: 0,
                seed: 778899,
                prompt: tagA,
              },
            ],
          },
        },
      },
    };
    const chatBMsg = {
      mes: `B 对话第 3 楼正文\n${tagB}`,
      swipe_id: 0,
    };

    // 1. 在外部主页（无活跃聊天）打开 A 对话图片：不关联任何回填锚点
    mockGetContext.mockReturnValue({
      chat: [],
      getCurrentChatId: () => '',
    });
    expect(findFloorContextByImagePath('user/images/CharA/bbi_a_01.png')).toBeNull();
    expect(
      isFloorAnchorValidForCurrentChat({ chatId: 'chat_A', floor: 0, slot: 0, promptHash: hashA }),
    ).toBe(false);

    // 2. 在 A 对话内反查成功，且自动携带 chatId='chat_A' 与 promptHash
    mockGetContext.mockReturnValue({
      chat: [chatAMsg],
      getCurrentChatId: () => 'chat_A',
    });
    const matched = findFloorContextByImagePath('user/images/CharA/bbi_a_01.png');
    expect(matched).not.toBeNull();
    expect(matched!.anchor.chatId).toBe('chat_A');
    expect(matched!.anchor.promptHash).toBe(hashA);
    expect(isFloorAnchorValidForCurrentChat(matched!.anchor)).toBe(true);

    // 3. 切换到 B 对话后打开已锁定绘台：即使 B 对话同样有第 0 楼第 0 槽，跨对话锚点彻底失效且阻止回填
    mockGetContext.mockReturnValue({
      chat: [chatBMsg],
      getCurrentChatId: () => 'chat_B',
    });
    expect(isFloorAnchorValidForCurrentChat(matched!.anchor)).toBe(false);
    await expect(
      writeStudioImageBackToFloor(matched!.anchor, 'data:image/png;base64,AAAA', 123),
    ).rejects.toThrow(/其他对话|阻止跨对话回填/);

    // 4. 老版本锁定快照残留的缺 chatId 孤儿锚点：即使在 A 对话也一律拒绝防误写
    mockGetContext.mockReturnValue({
      chat: [chatAMsg],
      getCurrentChatId: () => 'chat_A',
    });
    expect(
      isFloorAnchorValidForCurrentChat({ floor: 0, slot: 0, promptHash: hashA }),
    ).toBe(false);

    // 5. 同对话内该楼层槽位已被改写导致 promptHash 失配：同样拒绝
    expect(
      isFloorAnchorValidForCurrentChat({
        chatId: 'chat_A',
        floor: 0,
        slot: 0,
        promptHash: 'different_hash',
      }),
    ).toBe(false);
  });

  it('cleanAlphaStealthBits：实底 NAI 隐写图全部 Alpha 归 255；真透明去背图保留透明通道并摧毁 LSB 隐写位', () => {
    // 场景 A：NAI 官方实底 PNG，Alpha 通道藏着 254/255 交替的 stealth_pngcomp 隐写比特
    const opaqueRgba = new Uint8ClampedArray([
      120, 80, 60, 254,
      121, 81, 61, 255,
      122, 82, 62, 254,
      123, 83, 63, 253,
    ]);
    const resA = cleanAlphaStealthBits(opaqueRgba);
    expect(resA.hadRealTransparency).toBe(false);
    expect(resA.scrubbedPixels).toBe(3);
    expect([opaqueRgba[3], opaqueRgba[7], opaqueRgba[11], opaqueRgba[15]]).toEqual([255, 255, 255, 255]);
    // RGB 颜色值 100% 零损伤
    expect([opaqueRgba[0], opaqueRgba[1], opaqueRgba[2]]).toEqual([120, 80, 60]);

    // 场景 B：含真实透明背景的 PNG（0=纯透明，127/128=半透明抗锯齿边缘，254=近似不透明隐写位）
    const transRgba = new Uint8ClampedArray([
      0, 0, 0, 0,
      200, 150, 100, 127,
      210, 160, 110, 128,
      220, 170, 120, 254,
      230, 180, 130, 255,
    ]);
    const resB = cleanAlphaStealthBits(transRgba);
    expect(resB.hadRealTransparency).toBe(true);
    expect(resB.scrubbedPixels).toBe(2);
    expect([transRgba[3], transRgba[7], transRgba[11], transRgba[15], transRgba[19]]).toEqual([
      0, 126, 128, 255, 255,
    ]);
  });

  it('批量清除打包：deduplicateCleanFilename 防重名覆盖 + packCleanedImagesToZip 产出可完整解压回读的 ZIP', async () => {
    const used = new Set<string>();
    expect(deduplicateCleanFilename('card_clean.png', used)).toBe('card_clean.png');
    expect(deduplicateCleanFilename('CARD_CLEAN.PNG', used)).toBe('CARD_CLEAN_2.PNG');
    expect(deduplicateCleanFilename('card_clean.png', used)).toBe('card_clean_3.png');

    const payload1 = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const payload2 = new Uint8Array([137, 80, 78, 71, 5, 6, 7, 8, 9]);
    const payload3 = new Uint8Array([255, 216, 255, 224, 10, 11]);

    const packed = packCleanedImagesToZip([
      { filename: 'mori_clean.png', bytes: payload1 },
      { filename: 'mori_clean.png', bytes: payload2 },
      { filename: 'scene_clean.jpg', bytes: payload3 },
    ]);

    expect(packed.fileCount).toBe(3);
    expect(packed.filenames).toEqual(['mori_clean.png', 'mori_clean_2.png', 'scene_clean.jpg']);
    expect(packed.blob.type).toBe('application/zip');

    const zipBytes = new Uint8Array(await packed.blob.arrayBuffer());
    const extracted = unzipSync(zipBytes);
    expect(Object.keys(extracted).sort()).toEqual([
      'mori_clean.png',
      'mori_clean_2.png',
      'scene_clean.jpg',
    ]);
    expect(Array.from(extracted['mori_clean.png'])).toEqual(Array.from(payload1));
    expect(Array.from(extracted['mori_clean_2.png'])).toEqual(Array.from(payload2));
    expect(Array.from(extracted['scene_clean.jpg'])).toEqual(Array.from(payload3));
  });

  it('元数据分级检测：普通手机/电脑 JPG 截图 EXIF 绝不误报为“生图提示词与参数”，真实 AI 生图 JPG/A1111 精准检出', () => {
    const bareJpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46,
      0xff, 0xda, 0x00, 0x02, 0x00,
      0xff, 0xd9,
    ]);

    // 1. 手机截图常见的普通 UserComment（如 oplus_8388608 / Screenshot / 相机设备 JSON）
    for (const screenshotNote of [
      'oplus_8388608',
      'Screenshot_20261227_201500',
      'Exif_JPEG_420',
      '{"algo":"hdr","device":"phone","colorSpace":"Display P3"}',
    ]) {
      const jpg = injectJpegUserComment(bareJpeg, screenshotNote);
      const parsed = parseImageMetadataFromBytes(jpg, 'shot.jpg', 'image/jpeg');
      expect(parsed.hasPrompt).toBe(false);
      expect(parsed.prompt).toBe('');

      const classified = classifyContainerMetadataForClean({
        bytes: jpg,
        originalFormat: 'JPG',
        recipe: parsed,
      });
      expect(classified.hasMetadata).toBe(false);
      expect(classified.hasGenericInfo).toBe(true);
      expect(classified.summary).toContain('未检出生图提示词与参数');
      expect(classified.summary).not.toContain('含生图提示词');
    }

    // 2. 没有任何 EXIF 文本的干净 JPG
    const cleanClassified = classifyContainerMetadataForClean({
      bytes: bareJpeg,
      originalFormat: 'JPG',
      recipe: parseImageMetadataFromBytes(bareJpeg, 'plain.jpg', 'image/jpeg'),
    });
    expect(cleanClassified.hasMetadata).toBe(false);
    expect(cleanClassified.hasGenericInfo).toBe(false);

    // 3. 真实的 A1111 WebUI 生图 JPG：精准识别
    const a1111Text =
      '1girl, winter snow, masterpiece\nNegative prompt: lowres, bad anatomy\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 123456, Size: 832x1216';
    expect(looksLikeA1111Parameters(a1111Text)).toBe(true);
    expect(looksLikeA1111Parameters('Screenshot 2026-12-27')).toBe(false);

    const a1111Jpg = injectJpegUserComment(bareJpeg, a1111Text);
    const parsedAi = parseImageMetadataFromBytes(a1111Jpg, 'webui.jpg', 'image/jpeg');
    expect(parsedAi.hasPrompt).toBe(true);
    expect(parsedAi.prompt).toBe('1girl, winter snow, masterpiece');
    expect(parsedAi.negative).toBe('lowres, bad anatomy');

    const aiClassified = classifyContainerMetadataForClean({
      bytes: a1111Jpg,
      originalFormat: 'JPG',
      recipe: parsedAi,
    });
    expect(aiClassified.hasMetadata).toBe(true);
    expect(aiClassified.summary).toContain('检测到生图元数据');
    expect(aiClassified.summary).toContain('含生图提示词与参数');

    // 4. 柏宝绘自带 EXIF JSON 快照 JPG：精准识别
    const bbiExifJpg = injectJpegUserComment(
      bareJpeg,
      JSON.stringify({
        format: 'bbi-exif-meta',
        model: 'nai-diffusion-5-full',
        positive: '1girl, cozy cafe',
        negative: 'lowres',
        seed: 998877,
      }),
    );
    const parsedBbi = parseImageMetadataFromBytes(bbiExifJpg, 'bbi.jpg', 'image/jpeg');
    expect(parsedBbi.hasPrompt).toBe(true);
    const bbiClassified = classifyContainerMetadataForClean({
      bytes: bbiExifJpg,
      originalFormat: 'JPG',
      recipe: parsedBbi,
    });
    expect(bbiClassified.hasMetadata).toBe(true);
    expect(bbiClassified.summary).toContain('含生图提示词与参数');
  });

  it('道具卡风格池选项文案不公开具体套数数字（10 套 / 40 套）', () => {
    for (const opt of PROP_CARD_STYLE_POOL_OPTIONS) {
      expect(opt.label).not.toMatch(/\d+\s*套/);
    }
  });

  it('sanitizeStudioSnapshotForStorage 剥离 Vue 响应式 Proxy，确保 IndexedDB structuredClone 持久化不抛 DataCloneError', () => {
    const rawSnap = {
      v: 1,
      savedAt: 1798456000000,
      mode: 'txt2img',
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
      seedVal: 42,
      batchCount: 1,
      selectedArtistId: '',
      selectedArtistName: '',
      randomArtistMode: false,
      promptSections: reactive([{ isMain: true, label: '主提示词', text: '1girl, snow', collapsed: false }]),
      nlText: '',
      negativeOverride: '',
      showAdvancedText: false,
      characters: reactive([{ name: '雪见', tag: '1girl', nl: '', uc: '', center: { x: 0.5, y: 0.5 } }]),
      preciseRefs: reactive([]),
      refsOpen: false,
      paramsOpen: false,
      baseImageSrc: 'data:image/png;base64,BASE_SAME',
      baseImageWidth: 832,
      baseImageHeight: 1216,
      img2imgStrength: 0.65,
      img2imgNoise: 0,
      enhanceScale: 1.5,
      infillStrength: 0.8,
      infillAddOriginal: true,
      maskDataUrl: '',
      hasMaskStroke: false,
      inpaintCropBox: null,
      augmentType: 'lineart',
      augmentPrompt: '',
      augmentEmotion: 'neutral',
      augmentDefry: 0,
      floorAnchor: reactive({ chatId: 'chat_1', floor: 2, slot: 0, promptHash: 'abc123' }),
      linkedCharName: '雪见',
      results: [
        {
          id: 'res_1',
          url: 'data:image/png;base64,HUGE_IMAGE_DATA',
          seed: 778899,
          mode: 'txt2img',
          beforeSrc: 'data:image/png;base64,UNRELATED_BEFORE',
          promptTag: '1girl, snow',
          studioSections: reactive([{ label: '主提示词', text: '1girl, snow', collapsed: false }]),
          savedCategory: '柏宝绘_雪见',
          savedPath: 'user/images/柏宝绘_雪见/res_1.png',
          favorited: true,
          meta: reactive({
            backend: 'nai',
            model: 'nai-diffusion-5-full',
            positive: '1girl, snow',
            negative: 'lowres',
            width: 832,
            height: 1216,
            steps: 28,
            scale: 5,
            sampler: 'k_euler_ancestral',
            seed: 778899,
            characters: [{ prompt: '1girl', negative: '' }],
          }),
          createdAt: 1798456000000,
        },
      ],
      activeResultId: 'res_1',
    } as unknown as StudioSessionSnapshot;

    // 确认未脱壳时 Vue Proxy 会触发 DataCloneError
    expect(() => structuredClone(rawSnap)).toThrow();

    const sanitized = sanitizeStudioSnapshotForStorage(rawSnap);
    expect(() => structuredClone(sanitized)).not.toThrow();
    expect(sanitized.results).toHaveLength(1);
    expect(sanitized.results[0].url).toBe('/user/images/柏宝绘_雪见/res_1.png');
    expect(sanitized.results[0].beforeSrc).toBeUndefined();
    expect(sanitized.results[0].meta?.positive).toBe('1girl, snow');
    expect(sanitized.results[0].studioSections?.[0]?.text).toBe('1girl, snow');
    expect(sanitized.floorAnchor?.chatId).toBe('chat_1');
  });
});
