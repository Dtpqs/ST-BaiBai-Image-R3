import { deflateSync, gzipSync, zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildComicRandomDirectorNote,
  detectRecentComicGeometryIds,
  ensureComicPanelPositiveAnchor,
  stripComicConflictNegatives,
} from '@/autoTag/comicStoryboard';
import {
  decodeStealthFromRgbaColumns,
  extractCandidateFromRawMetadata,
  mapSourceToNaiModel,
  parseImageMetadataFromBytes,
  readStealthFromDrawable,
} from '@/backends/imageMetadata';
import { injectJpegUserComment, readJpegExif, readWebpContainerChunks } from '@/backends/jpegExif';
import { buildNaiParameters, naiDefaultUndesired } from '@/backends/nai';
import { buildExifMetadataPayload } from '@/floor/storage';
import {
  activateQuickRerollPlan,
  activeNaiPlan,
  activeQuickRerollPlan,
  effectiveNai,
  ensureDirectorPresets,
  ensureQuickRerollPlans,
  newNaiArtist,
  newQuickRerollPlan,
  selectNaiArtist,
  setActiveDirectorMode,
  settings,
} from '@/state/settings';

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // 测试解析不依赖 CRC 强拦，置 0 即可
  view.setUint32(8 + data.byteLength, 0, false);
  return out;
}

function buildTestPngWithTextChunks(textEntries: Record<string, string>, compressedKey?: string): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = makePngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
  const chunks: Uint8Array[] = [sig, ihdr];
  const encoder = new TextEncoder();

  for (const [key, val] of Object.entries(textEntries)) {
    const kBytes = encoder.encode(key);
    const vBytes = encoder.encode(val);
    if (key === compressedKey) {
      const z = zlibSync(vBytes);
      const body = new Uint8Array(kBytes.length + 2 + z.length);
      body.set(kBytes, 0);
      body[kBytes.length] = 0;
      body[kBytes.length + 1] = 0;
      body.set(z, kBytes.length + 2);
      chunks.push(makePngChunk('zTXt', body));
    } else {
      const body = new Uint8Array(kBytes.length + 1 + vBytes.length);
      body.set(kBytes, 0);
      body[kBytes.length] = 0;
      body.set(vBytes, kBytes.length + 1);
      chunks.push(makePngChunk('tEXt', body));
    }
  }
  chunks.push(makePngChunk('IEND', new Uint8Array(0)));
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return merged;
}

describe('Winter Snow v0.0.5 — Metadata Extraction, JPEG EXIF Privacy & Isolated Comic Mode', () => {
  it('parses NAI V4.5/V5 PNG Comment & Source verbatim, keeps boundParams.seed = 0 and records sourceSeed separately', () => {
    const commentJson = JSON.stringify({
      steps: 28,
      sampler: 'k_euler_ancestral',
      scale: 5.5,
      cfg_rescale: 0.18,
      noise_schedule: 'karras',
      seed: 3141592653,
      width: 832,
      height: 1216,
      v4_prompt: {
        caption: {
          base_caption: '0.8::artist:aaa::, 1.1::artist:bbb::, masterpiece, 1girl, rooftop',
          char_captions: [{ char_caption: 'girl, silver hair, red eyes' }],
        },
      },
      v4_negative_prompt: {
        caption: {
          base_caption: 'lowres, bad hands, worst quality',
        },
      },
    });
    const pngBytes = buildTestPngWithTextChunks(
      {
        Comment: commentJson,
        Source: 'NovelAI Diffusion V5 Full',
      },
      'Comment',
    );

    const parsed = parseImageMetadataFromBytes(pngBytes, 'illusion_sample.png', 'image/png');
    expect(parsed.hasPrompt).toBe(true);
    expect(parsed.defaultName).toBe('illusion_sample');
    // 官方原格式提取 base_caption，不混入 char_captions，不擅自乱删用户词
    expect(parsed.prompt).toBe('0.8::artist:aaa::, 1.1::artist:bbb::, masterpiece, 1girl, rooftop');
    expect(parsed.negative).toBe('lowres, bad hands, worst quality');
    // 种子独立展示留存，生图绑定参数种子恒为 0（随机不锁死）
    expect(parsed.sourceSeed).toBe('3141592653');
    expect(parsed.boundParams?.seed).toBe(0);
    expect(parsed.boundParams?.model).toBe('nai-diffusion-5-full');
    expect(parsed.boundParams?.steps).toBe(28);
    expect(parsed.boundParams?.scale).toBe(5.5);
    expect(parsed.boundParams?.portraitSize).toBe('832×1216');
    expect(parsed.boundParams?.landscapeSize).toBe('1216×832');
  });

  it('skips unrecognized model/sampler fields cleanly without fabricating values', () => {
    expect(mapSourceToNaiModel('Stable Diffusion XL Unknown')).toBeUndefined();
    const res = extractCandidateFromRawMetadata(
      {
        Comment: JSON.stringify({
          prompt: 'artist:test_only',
          sampler: 'unknown_custom_sampler',
          steps: 999, // 超出合理上限跳过
          seed: 778899,
        }),
        Source: 'Unknown Custom Engine',
      },
      'my_card.png',
      'PNG',
    );
    expect(res.prompt).toBe('artist:test_only');
    expect(res.sourceSeed).toBe('778899');
    expect(res.boundParams).toBeUndefined();
  });

  it('injects and round-trips UTF-16BE UserComment EXIF in JPEG & WebP RIFF EXIF chunks', () => {
    // 构造最小合法 JPEG: FFD8 + APP0 + SOS + FFD9
    const bareJpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46,
      0xff, 0xda, 0x00, 0x02, 0x00,
      0xff, 0xd9,
    ]);

    const metaPayload = buildExifMetadataPayload(new Uint8Array(0), 'jpg', 888666, {
      backend: 'nai',
      model: 'nai-diffusion-4-5-full',
      width: 1216,
      height: 832,
      positive: 'artist:winter_snow, 1girl',
      negative: 'lowres, bad anatomy',
      artist: { id: 'art_1', name: '冬雪特调串', prompt: 'artist:winter_snow, 0.7::artist:frost::' },
      vibes: [],
      params: { sampler: 'k_euler_ancestral', steps: 26, cfg: 6, quality: 'very aesthetic' },
    });

    const withExif = injectJpegUserComment(bareJpeg, metaPayload);
    const readBack = readJpegExif(withExif);
    expect(readBack.userComment).toBe(metaPayload);

    const candidate = parseImageMetadataFromBytes(withExif, 'saved_compressed.jpg', 'image/jpeg');
    expect(candidate.defaultName).toBe('冬雪特调串');
    expect(candidate.prompt).toBe('artist:winter_snow, 0.7::artist:frost::');
    expect(candidate.quality).toBe('very aesthetic');
    expect(candidate.negative).toBe('lowres, bad anatomy');
    expect(candidate.sourceSeed).toBe('888666');
    expect(candidate.boundParams?.seed).toBe(0);
    expect(candidate.boundParams?.model).toBe('nai-diffusion-4-5-full');
    expect(candidate.boundParams?.landscapeSize).toBe('1216×832');

    // 将同一份 EXIF APP1 内容装进 WebP RIFF EXIF chunk 验证 WebP 读取
    const exifBody = withExif.subarray(14, withExif.length - 7); // 含 Exif\0\0 + TIFF
    const riffLen = 4 + 8 + exifBody.byteLength + (exifBody.byteLength & 1);
    const webp = new Uint8Array(8 + riffLen);
    const wView = new DataView(webp.buffer);
    webp.set(new TextEncoder().encode('RIFF'), 0);
    wView.setUint32(4, riffLen, true);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    webp.set(new TextEncoder().encode('EXIF'), 12);
    wView.setUint32(16, exifBody.byteLength, true);
    webp.set(exifBody, 20);

    const webpExif = readWebpContainerChunks(webp);
    expect(webpExif.userComment).toBe(metaPayload);
  });

  it('strictly isolates Comic Storyboard negative filtering & positive anchors from Default and Momo modes', () => {
    const savedModel = activeNaiPlan().model;
    try {
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const nai = effectiveNai();

      // 1) 默认模式 / 嬷嬷专用下（comicDirectorMode 未开启且无漫画锚点）：官方负面词里的 multiple views、screentone 等 100% 原样保留！
      const normalParams = buildNaiParameters(nai, {
        prompt: '1girl, classroom, sunset, medium shot',
        nl: 'A girl stands by the window.',
        seed: 42,
      });
      expect(normalParams.negative_prompt).toBe(naiDefaultUndesired('nai-diffusion-5-full'));
      expect(String(normalParams.negative_prompt)).toContain('multiple views');
      expect(String(normalParams.negative_prompt)).toContain('screentone');
      const normalV4Pos = (normalParams.v4_prompt as any).caption.base_caption as string;
      expect(normalV4Pos).not.toContain('1.15::comic');

      // 2) 漫画分镜模式下：自动剔除反分格负面词与网点限制词；仅当副 API 漏写 comic 时才补温和兜底 comic, multiple views
      const comicParams = buildNaiParameters(nai, {
        prompt: '1girl, indoors, window light, medium shot, close-up',
        nl: 'A dynamic multi-panel manga spread.',
        seed: 42,
        comicDirectorMode: true,
      });
      const comicNeg = String(comicParams.negative_prompt);
      expect(comicNeg).not.toContain('multiple views');
      expect(comicNeg).not.toContain('screentone');
      expect(comicNeg).not.toContain('halftone');
      expect(comicNeg).toContain('lowres');
      expect(comicNeg).toContain('bad hands');

      const comicV4Pos = (comicParams.v4_prompt as any).caption.base_caption as string;
      expect(comicV4Pos).toContain('comic, multiple views, 1girl, indoors');
      expect(comicV4Pos).not.toContain('split screen');
      expect(comicV4Pos).not.toContain('1.15::comic');

      // 3) 副 API 已写出自然自由分格词时，100% 原样放行不篡改，且仅在正向含 chibi 时按需剥离负面 chibi
      const freeComicParams = buildNaiParameters(
        {
          ...nai,
          artist: {
            id: 'art_t',
            name: 'test',
            prompt: 'artist:demo',
            quality: '',
            negative: 'lowres, chibi, multiple panels, manga, bad hands',
          },
        },
        {
          prompt: '1girl, comic, multiple panels, diagonal split, chibi, chibi inset',
          nl: 'An angled manga spread with a corner chibi inset.',
          characters: [{ name: '小雪', tag: 'girl, long silver hair, chibi', nl: '' }],
          seed: 42,
          comicDirectorMode: true,
        },
      );
      expect((freeComicParams.v4_prompt as any).caption.base_caption).toContain(
        '1girl, comic, multiple panels, diagonal split, chibi, chibi inset',
      );
      expect(String(freeComicParams.negative_prompt)).toBe('lowres, bad hands');
    } finally {
      activeNaiPlan().model = savedModel;
    }
  });

  it('strips custom comic-blocking negative tags and avoids repeating last floor comic geometry', () => {
    const customNeg =
      'lowres, multiple views, multiple panels, manga, Split Screen, 4koma, 2koma, comic, grid, collage, character sheet, ref sheet, bad anatomy';
    expect(stripComicConflictNegatives(customNeg)).toBe('lowres, bad anatomy');

    // 漏写 comic 才兜底补温和 comic, multiple views；已写 comic 原样放行不强塞 split screen 或 1.15::
    expect(ensureComicPanelPositiveAnchor('2girls, rooftop')).toBe(
      'comic, multiple views, 2girls, rooftop',
    );
    expect(
      ensureComicPanelPositiveAnchor('2girls, comic, multiple panels, diagonal split'),
    ).toBe('2girls, comic, multiple panels, diagonal split');

    // 跨楼层避重检测：直接从历史楼层原始 message.mes 解析上一楼用过的斜切版式并下达换新指令
    const prevFloorMes =
      '剧情段落\n<bbi_image>1girl, comic, multiple panels, diagonal split<nl>A horizontal spread with angled diagonal divider.</nl><size>landscape</size></bbi_image>';
    const detected = detectRecentComicGeometryIds([prevFloorMes]);
    expect(detected).toContain('diagonal_slash');

    const note = buildComicRandomDirectorNote([prevFloorMes], () => 0.3);
    expect(note).toContain('跨楼层避重');
    expect(note).toContain('锐角斜切多格叙事');
  });

  it('decodes NAI stealth_pngcomp payload from simulated alpha channel LSB column-first bits', () => {
    const secretObj = {
      Comment: JSON.stringify({ prompt: 'artist:stealth_master, 0.6::artist:moon::', uc: 'blurry', seed: 12345 }),
      Source: 'NovelAI Diffusion V5 Curated',
    };
    const compressed = gzipSync(new TextEncoder().encode(JSON.stringify(secretObj)));
    const magicBytes = new TextEncoder().encode('stealth_pngcomp');
    const bitLen = compressed.byteLength * 8;
    const lenBytes = new Uint8Array([
      (bitLen >>> 24) & 0xff,
      (bitLen >>> 16) & 0xff,
      (bitLen >>> 8) & 0xff,
      bitLen & 0xff,
    ]);
    const stream = new Uint8Array(magicBytes.length + 4 + compressed.length);
    stream.set(magicBytes, 0);
    stream.set(lenBytes, magicBytes.length);
    stream.set(compressed, magicBytes.length + 4);

    // 按 NAI 列优先 (x = floor(p / height), y = p % height) 写入模拟 64x64 RGBA 画布的 Alpha 通道最低位
    const width = 64;
    const height = 64;
    const fullRgba = new Uint8Array(width * height * 4).fill(255);
    const totalBits = stream.byteLength * 8;
    for (let p = 0; p < totalBits; p++) {
      const byteVal = stream[p >>> 3];
      const bit = (byteVal >>> (7 - (p & 7))) & 1;
      const x = Math.floor(p / height);
      const y = p % height;
      const alphaIdx = (y * width + x) * 4 + 3;
      fullRgba[alphaIdx] = (fullRgba[alphaIdx] & 0xfe) | bit;
    }

    const decodedStealth = decodeStealthFromRgbaColumns(
      colCount => {
        const sub = new Uint8Array(colCount * height * 4);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < colCount; x++) {
            const srcIdx = (y * width + x) * 4;
            const dstIdx = (y * colCount + x) * 4;
            sub.set(fullRgba.subarray(srcIdx, srcIdx + 4), dstIdx);
          }
        }
        return { pixels: sub, columns: colCount };
      },
      width,
      height,
    );

    expect(decodedStealth).not.toBeNull();
    const candidate = extractCandidateFromRawMetadata(decodedStealth!, 'webp_stealth.webp', 'WebP Alpha 隐写');
    expect(candidate.prompt).toBe('artist:stealth_master, 0.6::artist:moon::');
    expect(candidate.negative).toBe('blurry');
    expect(candidate.sourceSeed).toBe('12345');
    expect(candidate.boundParams?.model).toBe('nai-diffusion-5-curated');
    expect(candidate.boundParams?.seed).toBe(0);

    expect(deflateSync(new Uint8Array([1, 2, 3])).byteLength).toBeGreaterThan(0);
    const safeNull = readStealthFromDrawable({
      source: {} as CanvasImageSource,
      width: 64,
      height: 64,
      close: () => undefined,
    });
    expect(safeNull).toBeNull();
  });

  it('isolates Quick Reroll plans from main plan & director mode, and auto-strips negative chibi for chibi artist presets', () => {
    const savedArtists = [...settings.nai.artistPresets];
    const savedQuickPlans = [...ensureQuickRerollPlans()];
    const savedActiveQr = settings.nai.activeQuickRerollPlanId;
    const savedMode = ensureDirectorPresets().activeModeId;
    try {
      setActiveDirectorMode('default');
      const chibiArtist = newNaiArtist('Q版画师串');
      chibiArtist.prompt = 'artist:cute_demo, chibi';
      chibiArtist.negative = 'lowres, chibi, super deformed, bad hands';
      chibiArtist.boundDirectorMode = 'comic';
      settings.nai.artistPresets.push(chibiArtist);

      const qr = newQuickRerollPlan('快捷Q版重Roll', activeNaiPlan());
      ensureQuickRerollPlans().push(qr);
      activateQuickRerollPlan(qr.id);

      // 快捷重Roll方案选画师串时 syncDirectorMode=false，不干扰主方案与顶栏导演模式
      selectNaiArtist(qr, chibiArtist.id, { syncDirectorMode: false });
      expect(activeQuickRerollPlan()?.id).toBe(qr.id);
      expect(ensureDirectorPresets().activeModeId).toBe('default');
      expect(activeNaiPlan().artistId).not.toBe(chibiArtist.id);

      // 快捷重Roll方案使用含 chibi 的画师串出图（非漫画模式），自动按需剥离负面 chibi / super deformed
      const params = buildNaiParameters(effectiveNai(qr), {
        prompt: '1girl, classroom, smiling',
        nl: 'A girl smiles in class.',
        seed: 99,
      });
      expect(String(params.negative_prompt)).toBe('lowres, bad hands');

      // 停用快捷重Roll后返回 null（正文卡片隐藏循环K按钮），方案列表仍完整保留
      activateQuickRerollPlan('');
      expect(activeQuickRerollPlan()).toBeNull();
      expect(ensureQuickRerollPlans().some(p => p.id === qr.id)).toBe(true);
    } finally {
      settings.nai.artistPresets = savedArtists;
      settings.nai.quickRerollPlans = savedQuickPlans;
      settings.nai.activeQuickRerollPlanId = savedActiveQr;
      setActiveDirectorMode(savedMode);
    }
  });
});
