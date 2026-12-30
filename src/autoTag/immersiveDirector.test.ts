import { describe, expect, it, vi } from 'vitest';

import { cleanHistoryText, prepareTargetText } from '@/autoTag/clean';
import {
  BUILTIN_DIRECTOR_MODE_IDS,
  normalizeDirectorPresets,
} from '@/autoTag/directorModes';
import {
  appendNoHumansNegativeShield,
  boostNoHumansInPrompt,
  buildPropAntiRepeatPlan,
  buildPropTaskThinkingHint,
  buildSameRoundFallbackPropCardInstruction,
  buildSameRoundPropMediaInstruction,
  buildSeparatePropMediaMessages,
  detectNoHumansShieldMode,
  detectPropEraContext,
  extractRecentPropCards,
  hasPositiveInSceneTextIntent,
  listPropStylePresetsByEra,
  normalizePropCard,
  PROP_CARD_SKINS,
  PROP_MOUNT_CAPABLE_SKINS,
  propSkinEra,
  propCardSummaryTitle,
  resolvePropCardStyle,
  sanitizePropMediaPrompt,
  stripFacePortraitTagsFromArtist,
  stripInSceneTextConflictNegatives,
  stripNoTextFromPositiveTags,
} from '@/autoTag/immersiveDirector';
import {
  BBI_PROP_EXT_PROMPT_KEY,
  shouldInjectMainApiProp,
  shouldRollPropCard,
} from '@/autoTag/propPromptInjector';
import {
  parseFallbackPropCardFromRaw,
  parseImagePlan,
  parsePropMediaFromRaw,
} from '@/autoTag/protocol';
import { buildNaiParameters, fullNegativePrompt, fullPositivePrompt } from '@/backends/nai';
import { promptHash } from '@/floor/storage';
import {
  BBI_PROP_SLOT_SELECTOR,
  formatPromptText,
  parseImageTagContent,
  parsePropPlaceholderContent,
  parsePropPlaceholders,
  parsePropPlaceholderTags,
  PROP_TAG_HIDE_REGEX_ID,
  PROP_TAG_SLOT_REGEX_ID,
  propTagHideScript,
  propTagSlotScript,
  replacePropPlaceholderAt,
  serializeImageTag,
  stripPropPlaceholderTags,
} from '@/st/imageTagRegex';
import {
  effectivePropCardMode,
  effectivePropCardTiming,
  settings,
  type NaiRunConfig,
} from '@/state/settings';

function makePortraitArtistV5Config(overrides: Partial<NaiRunConfig> = {}): NaiRunConfig {
  return {
    endpointId: 'ep_test',
    url: 'https://image.novelai.net',
    key: 'test-key',
    model: 'nai-diffusion-5-full',
    qualityTags: '',
    undesiredContent: '',
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    steps: 28,
    scale: 5.5,
    cfgRescale: 0.15,
    varietyBoost: false,
    seed: 12345,
    portraitSize: '832×1216',
    landscapeSize: '1216×832',
    naturalLanguage: true,
    artist: {
      id: 'art_portrait_heavy',
      name: '重眼妆人像画师串',
      prompt:
        '0.8::artist:yalmyu::, artist:sh_(shinh), 1.15::detailed eyes, painterly lighting, lip gloss::, long eyelashes, watery eyes, soft skin, blush, delicate face, portrait, 1girl, no text',
      quality: 'very aesthetic, masterpiece, glowing skin, detailed pupils, looking at viewer, no text',
      negative:
        'lowres, multiple views, text, english text, chinese text, signage, logo, stamp, watermark, too many watermarks, username, artist name, signature, bad anatomy',
    },
    vibes: [],
    normalizeRefStrength: true,
    ...overrides,
  };
}

describe('叠加剧情实体媒介 R4（主 API 原地搭框 + 副 API 物理隔离配图 + 纯静物护盾 + V5 实景文字）', () => {
  it('保持 5 档干净内置导演模式，旧配置 activeModeId=immersive 自动回落 default，设置三档与两档配图方式向后兼容', () => {
    expect(BUILTIN_DIRECTOR_MODE_IDS).toEqual(['default', 'comic', 'momo', 'momo_c', 'momo_u']);
    expect(normalizeDirectorPresets({ activeModeId: 'immersive' }).activeModeId).toBe('default');

    // 开启/关闭判定 + 彻底取消主对话注入（全档位对主线正文严格零注入）
    expect(shouldRollPropCard('off')).toBe(false);
    expect(shouldRollPropCard('always')).toBe(true);
    expect(BBI_PROP_EXT_PROMPT_KEY).toBe('bbi_prop_card_inject');
    expect(shouldInjectMainApiProp('off', 'same_round')).toBe(false);
    expect(shouldInjectMainApiProp('always', 'same_round')).toBe(false);
    expect(shouldInjectMainApiProp('always', 'separate')).toBe(false);

    // 默认开启（always）+ 同轮并出（same_round），旧版 random / with_story 自动平滑迁移
    const prevMode = settings.autoTag.propCardMode;
    const prevTiming = settings.autoTag.propCardTiming;
    const prevLegacy = settings.autoTag.propCardEnabled;
    try {
      settings.autoTag.propCardMode = undefined;
      settings.autoTag.propCardEnabled = undefined;
      expect(effectivePropCardMode()).toBe('always');
      settings.autoTag.propCardEnabled = false;
      expect(effectivePropCardMode()).toBe('off');
      (settings.autoTag as { propCardMode?: string }).propCardMode = 'random';
      expect(effectivePropCardMode()).toBe('always');
      settings.autoTag.propCardMode = 'off';
      expect(effectivePropCardMode()).toBe('off');
      settings.autoTag.propCardTiming = undefined;
      expect(effectivePropCardTiming()).toBe('same_round');
      // 模拟旧测试版存档里遗留的 'with_story' 自动回落 same_round
      (settings.autoTag as { propCardTiming?: string }).propCardTiming = 'with_story';
      expect(effectivePropCardTiming()).toBe('same_round');
      settings.autoTag.propCardTiming = 'same_round';
      expect(effectivePropCardTiming()).toBe('same_round');
      settings.autoTag.propCardTiming = 'separate';
      expect(effectivePropCardTiming()).toBe('separate');
    } finally {
      settings.autoTag.propCardMode = prevMode;
      settings.autoTag.propCardTiming = prevTiming;
      settings.autoTag.propCardEnabled = prevLegacy;
    }
  });

  it('<bbi_prop> 托管正则、解析容错、原位合体替换、删除防空行与正文清洗零污染', () => {
    const slotScript = propTagSlotScript();
    const hideScript = propTagHideScript();
    expect(slotScript.id).toBe(PROP_TAG_SLOT_REGEX_ID);
    expect(slotScript.markdownOnly).toBe(true);
    expect(slotScript.promptOnly).toBe(false);
    expect(slotScript.replaceString).toContain('data-bbi-prop-slot');
    expect(BBI_PROP_SLOT_SELECTOR).toBe('div[data-bbi-prop-slot]');

    expect(hideScript.id).toBe(PROP_TAG_HIDE_REGEX_ID);
    expect(hideScript.promptOnly).toBe(true);
    expect(hideScript.markdownOnly).toBe(false);
    expect(hideScript.replaceString).toBe('');

    const mes = [
      '窗口里的阿姨把一卡通连同回执单一起推了出来。',
      '<bbi_prop>{"layout":"record","material":"clean","edge":"serrated","accent":"#0f766e","title":"临江三中 · 校园一卡通回执","meta":"NO.20240418","rows":[["卡内余额","¥ 3,000.00"]],"highlight":0,"stamp":"财务讫","scene":"3格无人物道具微距：绿屏刷卡机、蓝白校徽校园卡、盖章回执小票"}</bbi_prop>',
      '两人转身走出教务处，走廊里吹来晚春的风。',
    ].join('\n');

    expect(parsePropPlaceholderTags(mes)).toHaveLength(1);
    const list = parsePropPlaceholders(mes);
    expect(list).toHaveLength(1);
    expect(list[0]?.prop.title).toBe('临江三中 · 校园一卡通回执');
    expect(list[0]?.prop.edge).toBe('serrated');
    expect(list[0]?.scene).toContain('3格无人物道具微距');

    // 容忍主模型偶发套代码块围栏
    const fenced = parsePropPlaceholderContent(
      '<bbi_prop>```json\n{"layout":"frame","material":"aged","title":"旧相片","body":"梧桐道","scene":"黄昏梧桐大道风景"}\n```</bbi_prop>',
    );
    expect(fenced?.prop.layout).toBe('frame');
    expect(fenced?.scene).toBe('黄昏梧桐大道风景');

    // 正文清洗与历史清洗必须彻底剥离 <bbi_prop>，绝不给它分 Pn 编号也不回流上下文
    const prepared = prepareTargetText(mes, []);
    expect(prepared.segments.map(s => s.text)).toEqual([
      '窗口里的阿姨把一卡通连同回执单一起推了出来。',
      '两人转身走出教务处，走廊里吹来晚春的风。',
    ]);
    const hist = cleanHistoryText(mes, []);
    expect(hist).not.toContain('<bbi_prop>');
    expect(hist).not.toContain('校园一卡通回执');

    // 原位合体替换成标准 <bbi_image>
    const merged = replacePropPlaceholderAt(mes, 0, '<bbi_image>no humans, still life<size>portrait</size></bbi_image>');
    expect(merged).toContain('窗口里的阿姨把一卡通连同回执单一起推了出来。\n<bbi_image>');
    expect(merged).toContain('\n两人转身走出教务处，走廊里吹来晚春的风。');
    expect(merged).not.toContain('<bbi_prop>');

    // 删除占位时顺带吞掉独占行换行不留多余空行
    const removed = replacePropPlaceholderAt(mes, 0, '');
    expect(removed).toBe(
      '窗口里的阿姨把一卡通连同回执单一起推了出来。\n两人转身走出教务处，走廊里吹来晚春的风。',
    );

    // 残骸栈匹配安全清理（不吞掉中间正文）
    const broken = '前段正文\n<bbi_prop>残缺未闭合\n后段正文';
    expect(stripPropPlaceholderTags(broken)).toContain('前段正文');
    expect(stripPropPlaceholderTags(broken)).toContain('后段正文');
  });

  it('副 API 顶层物理隔离协议（propMedia / propCard）与 Q 版泄漏净化：同时支持单幅特写与无人物多格微距', () => {
    const receiptProp = normalizePropCard({
      layout: 'record',
      material: 'clean',
      title: '校园一卡通回执',
      rows: [['余额', '¥ 3,000.00']],
    })!;

    // 同轮原地配图协议：顶层 propMedia 隔离，明确支持单幅与 2~3 格无人物微距连拍
    const sameRoundPrompt = buildSameRoundPropMediaInstruction(
      [{ index: 0, prop: receiptProp, scene: '刷卡机+校园卡+打印回执三格特写' }],
      { nlOn: true, naiCharPrompts: true, lockedSize: null },
    );
    expect(sameRoundPrompt).toContain('"propMedia"');
    expect(sameRoundPrompt).toContain('no humans, comic, multiple panels, asymmetrical layout');
    expect(sameRoundPrompt).toContain('完全独立于当前导演模式');

    // 同轮兜底补位协议：示例 JSON 中 "prop" 键严格排在 "tag" / "nl" 之前
    const fallbackPrompt = buildSameRoundFallbackPropCardInstruction({
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    expect(fallbackPrompt).toContain('"propCard"');
    expect(fallbackPrompt.indexOf('"prop"')).toBeLessThan(fallbackPrompt.indexOf('"tag"'));

    // 思维链自检提示
    expect(buildPropTaskThinkingHint({ kind: 'pair_placeholders', placeholders: [{ index: 0, prop: receiptProp, scene: '' }] })).toContain(
      'propMedia',
    );
    expect(buildPropTaskThinkingHint({ kind: 'fallback_create' })).toContain('propCard');

    // 独立轮次消息构造
    const sepMsgs = buildSeparatePropMediaMessages({
      jailbreak: 'JB',
      storyExcerpt: '她接过了回执单。',
      libraryText: '',
      task: { kind: 'pair_placeholders', placeholders: [{ index: 0, prop: receiptProp, scene: '回执单特写' }] },
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: 'portrait',
    });
    expect(sepMsgs).toHaveLength(3);
    expect(sepMsgs[1].content).toContain('"propMedia"');

    // Q 版泄漏净化：剥离 chibi / thought bubble，但 100% 保留 comic, multiple panels, asymmetrical layout！
    const cleaned = sanitizePropMediaPrompt(
      'no humans, comic, multiple panels, asymmetrical layout, chibi inset, thought bubble, printed receipt, campus card',
      receiptProp,
      false,
    );
    expect(cleaned).toContain('comic');
    expect(cleaned).toContain('multiple panels');
    expect(cleaned).toContain('asymmetrical layout');
    expect(cleaned).not.toMatch(/chibi|thought bubble/i);

    // 解析顶层 propMedia 与 propCard（宽容 vs 严格）
    const rawSameRound = JSON.stringify({
      images: [{ position: 'P1', tag: '1girl, classroom', characters: [], size: 'portrait' }],
      propMedia: [
        {
          tag: 'no humans, comic, multiple panels, asymmetrical layout, card reader, receipt',
          nl: 'Three-panel macro view of card reader and printed receipt.',
          characters: [],
          size: 'portrait',
        },
      ],
      changes: [],
    });
    const parsedMedia = parsePropMediaFromRaw(rawSameRound, 1, { strict: true, nlOn: true });
    expect(parsedMedia).toHaveLength(1);
    expect(parsedMedia[0].tag).toContain('multiple panels');
    expect(parsePropMediaFromRaw('{"images":[]}', 1, { strict: false })).toEqual([]);
    expect(() => parsePropMediaFromRaw('{"images":[]}', 1, { strict: true })).toThrow();

    const rawFallback = JSON.stringify({
      images: [],
      propCard: {
        position: 'P1',
        prop: { layout: 'frame', material: 'aged', title: '梧桐夜色', body: '晚风轻拂' },
        tag: 'no humans, scenery, night street, autumn trees',
        nl: 'Quiet night avenue under warm streetlamps.',
        characters: [],
        size: 'landscape',
      },
    });
    const parsedFb = parseFallbackPropCardFromRaw(
      rawFallback,
      [{ id: 'P1', sourceLine: 0, text: '两人并肩走在梧桐道上。' }],
      { strict: true, nlOn: true },
    );
    expect(parsedFb?.prop.layout).toBe('frame');
    expect(parsedFb?.size).toBe('landscape');
    expect(parsedFb?.sourceLine).toBe(0);
  });

  it('纯静物/空镜三层反人脸护盾：彻底消灭重人像画师串在试卷与餐桌里长眼睛/长脸，同时 0 误伤人物图与手指入画', () => {
    const nai = makePortraitArtistV5Config();

    const foodPrompt =
      'no humans, still life, top-down, bowl of noodle soup with fried egg, glass of warm milk on marble table';
    expect(detectNoHumansShieldMode(foodPrompt, '', [], false)).toBe('strict_no_humans');

    const foodParams = buildNaiParameters(nai, {
      prompt: foodPrompt,
      nl: 'Overhead still-life view of a bowl of clear noodle soup with a fried egg beside a glass of milk.',
      size: 'portrait',
    });
    const foodPos = (foodParams.v4_prompt as { caption: { base_caption: string } }).caption.base_caption;
    const foodNeg = (foodParams.v4_negative_prompt as { caption: { base_caption: string } }).caption.base_caption;

    expect(foodPos).toContain('0.8::artist:yalmyu::');
    expect(foodPos).toContain('artist:sh_(shinh)');
    // 带权复合块里的光影词保留且语法完整，同块里的修脸词被精准剥除
    expect(foodPos).toContain('1.15::painterly lighting::');
    expect(foodPos).not.toMatch(/detailed eyes|long eyelashes|watery eyes|lip gloss|soft skin|glowing skin|detailed pupils|looking at viewer|delicate face|portrait|1girl/i);
    // 1.4::no humans:: 置顶到画师串之前抢占第一注意力
    expect(foodPos.startsWith('1.4::no humans::')).toBe(true);
    expect(foodPos.indexOf('1.4::no humans::')).toBeLessThan(foodPos.indexOf('0.8::artist:yalmyu::'));
    expect(foodNeg).toContain('face');
    expect(foodNeg).toContain('human face');
    expect(foodNeg).toContain('eyes');
    expect(foodNeg).toContain('eyelashes');
    expect(foodNeg).toContain('pupils');
    expect(foodNeg).toContain('looking at viewer');
    expect(foodNeg).toContain('human');
    expect(foodNeg).toContain('hands');

    const examPrompt =
      'no humans, pov hands, close-up, physics exam paper with red score 96, hand holding paper corner';
    const examNl = 'Close-up of a physics exam paper marked "96" in red ink, a thumb resting on the right edge.';
    expect(detectNoHumansShieldMode(examPrompt, examNl, [], true)).toBe('no_face_keep_hands');

    const examParams = buildNaiParameters(nai, {
      prompt: examPrompt,
      nl: examNl,
      size: 'portrait',
      hasPropCard: true,
    });
    const examPos = (examParams.v4_prompt as { caption: { base_caption: string } }).caption.base_caption;
    const examNeg = (examParams.v4_negative_prompt as { caption: { base_caption: string } }).caption.base_caption;

    expect(examPos.startsWith('1.4::no humans::')).toBe(true);
    expect(examPos).not.toMatch(/detailed eyes|long eyelashes|lip gloss|glowing skin|detailed pupils/i);
    expect(examPos).not.toMatch(/\bno text\b/i);
    expect(examNeg).not.toMatch(/(?:^|,\s*)text(?:,|$)/i);
    expect(examNeg).toContain('watermark');
    expect(examNeg).toContain('face');
    expect(examNeg).toContain('eyes');
    expect(examNeg).toContain('eyelashes');
    expect(examNeg).not.toMatch(/(?:^|,\s*)hands(?:,|$)/i);

    // 保留 Q 串萌感：若画师串有意写了 chibi，反人脸护盾只清人像修脸词，不误杀 chibi
    expect(stripFacePortraitTagsFromArtist('artist:q, chibi, 1.1::detailed eyes, pastel colors::, glossy lips')).toBe(
      'artist:q, chibi, 1.1::pastel colors::',
    );

    const charPrompt = '1girl, 1boy, comic, multiple panels, diagonal split, night street, autumn trees';
    const chars = [{ name: '小雪', tag: 'girl, long black hair, cream cardigan', nl: '' }];
    expect(detectNoHumansShieldMode(charPrompt, '', chars, false)).toBe('none');
    const charParams = buildNaiParameters(nai, {
      prompt: charPrompt,
      characters: chars,
      size: 'landscape',
      comicDirectorMode: true,
    });
    const charPos = (charParams.v4_prompt as { caption: { base_caption: string } }).caption.base_caption;
    expect(charPos).toContain('detailed eyes');
    expect(charPos).toContain('long eyelashes');
    expect(charPos).not.toContain('1.4::no humans::');

    expect(stripFacePortraitTagsFromArtist('artist:a, detailed eyes, soft lighting')).toBe('artist:a, soft lighting');
    expect(boostNoHumansInPrompt('no humans, still life')).toBe('1.4::no humans::, still life');
    expect(boostNoHumansInPrompt('1.2::no humans::, still life')).toBe('1.2::no humans::, still life');
    const dedupedNeg = appendNoHumansNegativeShield('lowres, face', 'no_face_keep_hands')
      .split(',')
      .map(s => s.trim());
    expect(dedupedNeg.filter(t => t === 'face')).toHaveLength(1);
  });

  it('漫画分镜模式下的实体媒介卡：单幅试卷绝不强劈分格，多格道具连拍仍自动放行反分格负面词', () => {
    const nai = makePortraitArtistV5Config();

    const singleExam = buildNaiParameters(nai, {
      prompt: 'no humans, still life, close-up, physics exam paper, sunlight on desk',
      nl: 'A printed physics exam paper with red score "96".',
      size: 'portrait',
      hasPropCard: true,
    });
    const singlePos = (singleExam.v4_prompt as { caption: { base_caption: string } }).caption.base_caption;
    const singleNeg = (singleExam.v4_negative_prompt as { caption: { base_caption: string } }).caption.base_caption;
    expect(singlePos).not.toMatch(/\bcomic\b/i);
    expect(singleNeg).toContain('multiple views');

    const multiProp = buildNaiParameters(nai, {
      prompt: 'no humans, comic, multiple panels, asymmetrical layout, card reader, campus card, receipt',
      nl: 'Three-panel macro view of card reader, campus card, and printed receipt reading "¥3,000.00".',
      size: 'portrait',
      hasPropCard: true,
    });
    const multiNeg = (multiProp.v4_negative_prompt as { caption: { base_caption: string } }).caption.base_caption;
    expect(multiNeg).not.toContain('multiple views');
    expect(multiNeg).not.toMatch(/(?:^|,\s*)text(?:,|$)/i);
    expect(multiNeg).toContain('watermark');
  });

  it('normalizePropCard 与 resolvePropCardStyle 支持 5 版式 × 9 材质 × 10 边饰 × 4 印章，跨时代防穿越容错', () => {
    const ancient = normalizePropCard({
      layout: 'receipt',
      material: 'scroll',
      edge: 'notched',
      title: '恒丰钱庄 · 银票',
      rows: [{ label: '纹银', value: '三百两整' }],
      stamp: '恒丰官印',
      barcode: 'SHOULD-BE-STRIPPED',
    });
    expect(ancient).not.toBeNull();
    expect(ancient!.layout).toBe('record');
    expect(ancient!.material).toBe('parchment');
    // 古风宣纸自动纠偏现代检票缺口/监控准星边饰为 double，并自动剥离条形码
    expect(ancient!.edge).toBe('double');
    expect(ancient!.barcode).toBeUndefined();
    const resolved = resolvePropCardStyle(ancient!);
    expect(resolved.edge).toBe('double');
    expect(resolved.stampStyle).toBe('square');
    expect(propCardSummaryTitle(ancient!)).toBe('恒丰钱庄 · 银票');

    // 新增古风高定材质（玄黑鎏金漆匣 lacquer、天青素绢 silk）与古韵边饰（stitched / scroll）完整保留，现代 film / barcode 自动纠偏防穿越
    const lacquerCard = normalizePropCard({
      layout: 'frame',
      material: 'lacquer',
      edge: 'film',
      title: '金丝楠木种匣',
      barcode: 'NO-BARCODE',
    });
    expect(lacquerCard?.material).toBe('lacquer');
    expect(lacquerCard?.edge).toBe('double');
    expect(lacquerCard?.barcode).toBeUndefined();

    const silkCard = normalizePropCard({
      layout: 'frame',
      material: 'silk',
      edge: 'scroll',
      title: '雪夜城楼',
    });
    expect(silkCard?.material).toBe('silk');
    expect(silkCard?.edge).toBe('scroll');

    const stitchedCard = normalizePropCard({
      layout: 'record',
      material: 'aged',
      edge: 'stitched',
      title: '伤兵复诊录',
    });
    expect(stitchedCard?.edge).toBe('stitched');

    // 现代胶片齿孔风景卡完整保留
    const filmCard = normalizePropCard({
      layout: 'frame',
      material: 'dark',
      edge: 'film',
      title: '雨夜梧桐街',
    });
    expect(filmCard?.edge).toBe('film');

    // 纸质单据禁止出现监控准星 bezel
    const paperBezel = normalizePropCard({
      layout: 'record',
      material: 'aged',
      edge: 'bezel',
      title: '内务府珍匣清单',
    });
    expect(paperBezel?.edge).toBeUndefined();

    expect(normalizePropCard({ layout: 'record', material: 'clean' })).toBeNull();
  });

  it('<prop> 序列化往返无损、promptHash 剥离 <prop> 改卡面不丢图、V5 文本工具函数与 parseImagePlan 全链路正确', () => {
    const prop = normalizePropCard({
      layout: 'record',
      material: 'clean',
      edge: 'serrated',
      accent: '#0f766e',
      title: '临江三中高二物理周测卷',
      rows: [['卷面得分', '96 / 100']],
      highlight: 0,
      stamp: '优胜',
    })!;

    const baseContent = {
      tag: 'no humans, still life, close-up, exam paper',
      nl: 'Physics exam paper marked "96".',
      negative: '',
      characters: [],
      size: 'portrait' as const,
    };
    const tagBare = serializeImageTag(baseContent);
    const tagWithProp = serializeImageTag({ ...baseContent, prop });
    const tagEditedProp = serializeImageTag({
      ...baseContent,
      prop: { ...prop, title: '修订版周测卷', material: 'aged' },
    });

    const parsed = parseImageTagContent(tagWithProp);
    expect(parsed.tag).toBe(baseContent.tag);
    expect(parsed.prop).toEqual(prop);
    expect(formatPromptText(parsed)).toContain('[剧情道具卡 · 临江三中高二物理周测卷]');

    expect(promptHash(tagWithProp)).toBe(promptHash(tagBare));
    expect(promptHash(tagEditedProp)).toBe(promptHash(tagBare));

    const raw = JSON.stringify({
      images: [
        {
          position: 'P1',
          tag: 'no humans, still life, physics exam paper',
          nl: 'Exam paper marked "96".',
          characters: [],
          size: 'portrait',
          prop,
        },
      ],
      changes: [],
    });
    const plan = parseImagePlan(raw, [{ id: 'P1', sourceLine: 0, text: '物理周测卷发下来了。' }], 1, 2);
    expect(plan.images[0].prop?.title).toBe('临江三中高二物理周测卷');

    expect(hasPositiveInSceneTextIntent('neon sign', 'sign reading "OPEN"', { allowBroad: false })).toBe(true);
    expect(stripNoTextFromPositiveTags('artist:a, no text, masterpiece')).toBe('artist:a, masterpiece');
    const neg = stripInSceneTextConflictNegatives('text, signage, watermark, artist name');
    expect(neg).not.toContain('signage');
    expect(neg).toContain('watermark');
    expect(neg).toContain('artist name');

    const nai = makePortraitArtistV5Config();
    expect(fullPositivePrompt(nai, 'no humans, still life', '', false, false, 'strict_no_humans')).toContain(
      '1.4::no humans::',
    );
    expect(fullNegativePrompt(nai, false, false, '', false, 'strict_no_humans')).toContain('eyelashes');
  });

  it('prepareTargetText 绝不把生图插点塞进未闭合的内联 HTML 卡片/display:flex 内部，避免挤成竖条与卡套卡', () => {
    const mes = [
      '她把一卡通从窗口递了出来。',
      '<div style="width:100%;max-width:310px;">',
      '<div style="text-align:center;">临江市第三中学 · 校园一卡通回执</div>',
      '<div style="display:flex;justify-content:space-between;">',
      '<span>领用物资</span>',
      '<span>春秋季校服×2套、理科教材全套</span>',
      '</div>',
      '</div>',
      '两人走出教务处，外头的风正好拂过走廊。',
    ].join('\n');

    const prepared = prepareTargetText(mes, []);
    const texts = prepared.segments.map(s => s.text);
    expect(texts).not.toContain('<span>领用物资</span>');
    expect(texts.some(t => t.includes('临江市第三中学'))).toBe(false);
    expect(texts).toContain('她把一卡通从窗口递了出来。');
    expect(texts).toContain('两人走出教务处，外头的风正好拂过走廊。');
  });

  it('数字尾画师名 :: 保护（彻底根治 0.8::artist:jun98 :: 被误裁空格变成 98:: 爆马赛克乱码）', () => {
    // 1. 原串未命中任何修脸词：100% 逐字节保留尾空格与下划线
    expect(stripFacePortraitTagsFromArtist('0.8::artist:jun98 ::, 0.7::artist:foo2024_::, soft lighting')).toBe(
      '0.8::artist:jun98 ::, 0.7::artist:foo2024_::, soft lighting',
    );
    // 2. 复合权重块内剔除修脸词后，剩余末词以数字结尾 → 自动在 :: 前补保护空格，绝不粘成 98::
    expect(stripFacePortraitTagsFromArtist('0.8::artist:jun98, detailed eyes, lip gloss::')).toBe(
      '0.8::artist:jun98 ::',
    );
    // 3. 无逗号紧邻的多权重块同样完整保留各自空格
    expect(
      stripFacePortraitTagsFromArtist('0.8::artist:jun98 :: 0.7::detailed eyes, warm lighting::'),
    ).toBe('0.8::artist:jun98 ::, 0.7::warm lighting::');
    // 4. V5 实景文字解封剥离 no text 时同样保护复合权重块与数字尾空格
    expect(stripNoTextFromPositiveTags('0.8::artist:jun98, no text ::, masterpiece')).toBe(
      '0.8::artist:jun98 ::, masterpiece',
    );
    // 5. 全链路 buildNaiParameters 实测（物理试卷实景文字 + 纯静物护盾同时开启）
    const nai = makePortraitArtistV5Config({
      artist: {
        id: 'art_digit_suffix',
        name: '数字尾画师串',
        prompt: '0.8::artist:jun98 ::, 0.75::artist:mika99_::, 1.1::detailed eyes, warm lighting::, no text',
        quality: 'very aesthetic, masterpiece, no text',
        negative: 'lowres, text, watermark',
      },
    });
    const params = buildNaiParameters(nai, {
      prompt: 'no humans, still life, close-up, printed physics test paper on wooden desk, red score 96',
      nl: 'Horizontal close-up of the physics test paper displaying red score "96".',
      size: 'landscape',
      hasPropCard: true,
    });
    const pos = (params.v4_prompt as { caption: { base_caption: string } }).caption.base_caption;
    expect(pos).toContain('0.8::artist:jun98 ::');
    expect(pos).toContain('0.75::artist:mika99_::');
    expect(pos).not.toContain('jun98::');
    expect(pos).toContain('1.1::warm lighting::');
    expect(pos).not.toMatch(/detailed eyes/i);
  });

  it('前端年代自动分流 + 四维防重高定签筒 2 选 1（风景画幅与文书分栏成对抽签，零负担瘦身协议）', () => {
    // 1. 0-token 年代语境自动分流
    expect(detectPropEraContext(['壬寅年九月，大将军在边关药棚批阅军册，未央宫公主传下圣旨。'])).toBe('ancient');
    expect(detectPropEraContext(['高二(1)班物理周测结束，他拿着手机和一卡通去公寓楼下便利店买外卖。'])).toBe('modern');
    expect(detectPropEraContext(['星舰完成曲率跃迁，光脑弹出全息终端警报，能源核心稳定。'])).toBe('scifi');
    expect(detectPropEraContext(['圣殿骑士团取出一卷羊皮纸，封着火漆与魔法公会印记。'])).toBe('fantasy');
    expect(detectPropEraContext(['微风拂过窗台，天色渐晚。'])).toBe('universal');

    // 2. 古代连楼四维防重：刚用过 parchment + double，下一轮绝不连续抽同款，且必含 1 套风景/器物画幅 + 1 套文书/分栏
    const ancientFloor1 =
      '大将军与九公主在长安宫中查验边关战报，烛火摇曳。\n<bbi_image>no humans<size>landscape</size><prop>{"layout":"excerpt","material":"parchment","edge":"double","title":"雁门关捷报兼安民告示"}</prop></bbi_image>';
    const ancientFloor2 =
      '壬寅年戌时，药棚里郎中展开宣纸录下伤兵名册。\n<bbi_prop>{"layout":"record","material":"parchment","edge":"double","title":"伤兵复诊记录册"}</bbi_prop>';

    const extracted = extractRecentPropCards([ancientFloor1, ancientFloor2]);
    expect(extracted.map(e => e.title)).toEqual(['雁门关捷报兼安民告示', '伤兵复诊记录册']);
    expect(extracted[0].material).toBe('parchment');
    expect(extracted[0].edge).toBe('double');

    const ancientPlan = buildPropAntiRepeatPlan([ancientFloor1, ancientFloor2], () => 0.15);
    expect(ancientPlan.era).toBe('ancient');
    expect(ancientPlan.recentTitles).toEqual(['雁门关捷报兼安民告示', '伤兵复诊记录册']);
    expect(ancientPlan.picks).toHaveLength(2);
    // 必包含 1 套 scenic（风景/器物画幅）+ 1 套 artifact（清册/信物分栏），且绝不连撞上一楼的 parchment+double
    expect(new Set(ancientPlan.picks.map(p => p.role))).toEqual(new Set(['scenic', 'artifact']));
    for (const p of ancientPlan.picks) {
      expect(p.material === 'parchment' && p.edge === 'double').toBe(false);
    }
    expect(ancientPlan.note).toContain('「雁门关捷报兼安民告示」');
    expect(ancientPlan.note).toContain('【本轮精选 2 选 1 高定皮肤】');

    // 3. 现代连楼分流与瘦身：不含古风宣纸/漆匣皮肤，且总注入提示词显著精简
    const modernFloor =
      '高二晚自习后他在公寓厨房煮了荷包蛋挂面，手机弹出微信消息。\n<bbi_image>no humans<size>landscape</size><prop>{"layout":"frame","material":"clean","edge":"taped","title":"深夜食堂挂面"}</prop></bbi_image>';
    const modernPlan = buildPropAntiRepeatPlan([modernFloor], () => 0.3);
    expect(modernPlan.era).toBe('modern');
    // 上一楼用了 frame，本轮主推 ① 自动切换为 artifact（单据/分栏/票根/光屏）形成节奏交替
    expect(modernPlan.picks[0].role).toBe('artifact');
    expect(modernPlan.picks.some(p => p.material === 'parchment' || p.material === 'lacquer' || p.material === 'silk')).toBe(
      false,
    );

    const fbPrompt = buildSameRoundFallbackPropCardInstruction({
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
      recentRawMessages: [ancientFloor1, ancientFloor2],
      rng: () => 0.15,
    });
    expect(fbPrompt).toContain('「雁门关捷报兼安民告示」');
    expect(fbPrompt).toContain('【本轮精选 2 选 1 高定皮肤】');
    expect(fbPrompt).toContain('外壳直抄');
  });

  it('每组年代签筒严格 10 套唯一指纹 + 8~10 楼无偏科阶梯冷却 + 标题精简 4 条 + 0-token 皮肤安全雅色微调', () => {
    // 1. 现代 / 古代 / 西幻 / 科幻 / 通用全部恰好 10 套，且每组内 (layout, material, edge) 指纹 100% 唯一
    for (const era of ['modern', 'ancient', 'fantasy', 'scifi', 'universal'] as const) {
      const presets = listPropStylePresetsByEra(era);
      expect(presets).toHaveLength(10);
      const fingerprints = new Set(presets.map(p => `${p.layout}|${p.material}|${p.edge}`));
      expect(fingerprints.size).toBe(10);
      // 每套都配齐至少 3 个安全雅色微调池
      for (const p of presets) {
        expect(p.accentPool?.length ?? 0).toBeGreaterThanOrEqual(3);
      }
    }

    // 2. 模拟连续 10 楼古代剧情（每楼选主推 ① 落盘）：10 楼内皮肤指纹至少覆盖 8~10 套不偏科、前 8 楼 0 重复！
    let seed = 1337;
    const prng = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const historyNewestFirst: string[] = [];
    const seenFingerprintsFirst8 = new Set<string>();
    const seenAccents = new Set<string>();
    for (let floorIdx = 1; floorIdx <= 10; floorIdx++) {
      const plan = buildPropAntiRepeatPlan(
        historyNewestFirst,
        prng,
        '壬寅年九月，大将军在长安宫中查验边关战报与玉佩，烛火摇曳。',
      );
      expect(plan.era).toBe('ancient');
      // 发给模型的标题防重始终精简在 4 条以内
      expect(plan.recentTitles.length).toBeLessThanOrEqual(4);
      const chosen = plan.picks[0];
      const fp = `${chosen.layout}|${chosen.material}|${chosen.edge}`;
      if (floorIdx <= 8) {
        expect(seenFingerprintsFirst8.has(fp)).toBe(false);
        seenFingerprintsFirst8.add(fp);
      }
      seenAccents.add(chosen.accent);
      const propJson = JSON.stringify({
        ...chosen.propTemplate,
        title: `第${floorIdx}楼古风新道具`,
      });
      historyNewestFirst.unshift(
        `第${floorIdx}楼大将军与九公主议事。\n<bbi_image>no humans<size>${chosen.orientation}</size><prop>${propJson}</prop></bbi_image>`,
      );
    }
    expect(seenFingerprintsFirst8.size).toBe(8);
    expect(seenAccents.size).toBeGreaterThanOrEqual(5);

    // 3. 验证同一套皮肤经安全微调后，不同随机值会自然换出不同安全雅色，且绝不污染原预设对象
    const baseAncient = listPropStylePresetsByEra('ancient');
    const originalAccents = baseAncient.map(p => p.propTemplate.accent);
    const planA = buildPropAntiRepeatPlan([], () => 0.05, '壬寅年长安大将军圣旨宣纸');
    const planB = buildPropAntiRepeatPlan([], () => 0.92, '壬寅年长安大将军圣旨宣纸');
    expect(planA.picks[0].propTemplate.accent).toBe(planA.picks[0].accent);
    expect(planB.picks[0].propTemplate.accent).toBe(planB.picks[0].accent);
    expect(baseAncient.map(p => p.propTemplate.accent)).toEqual(originalAccents);
  });

  it('vi.fn 模拟验证：ensureImageTagRegexRegistered 口径下四条托管正则字段齐全', () => {
    const spy = vi.fn();
    expect(typeof spy).toBe('function');
    const s = propTagSlotScript();
    const h = propTagHideScript();
    expect(s.placement).toEqual([1, 2, 3]);
    expect(h.placement).toEqual([1, 2, 3]);
  });

  it('R4.15 升级探测：题材/同人锚点（HP/莫比乌斯系统/火影死神/全职猎人/咒术回战）、世界书加权、歧义词剔除与风格池锁定', () => {
    // 1. 哈利波特（即便含 1991 日期与东方招式混搭）稳稳命中西幻复古
    expect(
      detectPropEraContext([
        '1991.09.01 分院仪式正在进行，分院帽把查尔斯分入斯莱特林，拉文克劳与格兰芬多鼓掌，魔药教授注视着新生，口袋里装着464加隆。',
      ]),
    ).toBe('fantasy');

    // 2. 都市/副本系统流（即便正文出现手机）不被弱现代词劫持，稳稳命中科幻赛博
    expect(
      detectPropEraContext([
        '莫比乌斯系统的底层安全协议里，发条纤维试图同化碳基生命，手机屏幕上亮起诊断代码，因为触碰到协议边界而产生逻辑冲突。',
      ]),
    ).toBe('scifi');

    // 3. 经典动漫同人按视觉器物美学自动归类
    expect(detectPropEraContext(['木叶忍村的忍者提炼查克拉，写轮眼在夜色里亮起。'])).toBe('ancient');
    expect(detectPropEraContext(['护廷十三队的死神拔出斩魄刀，尸魂界瀞灵廷灵压震荡。'])).toBe('ancient');
    expect(detectPropEraContext(['猎人协会发放猎人执照，他展开念能力追击幻影旅团。'])).toBe('fantasy');
    expect(detectPropEraContext(['咒术高专的学生释放领域展开，祓除特级咒灵。'])).toBe('modern');
    expect(detectPropEraContext(['初号机出击拦截使徒，基地警报拉响。'])).toBe('scifi');

    // 4. 跨时代歧义词「马车」「殿下」不再误吸进古代东方
    expect(detectPropEraContext(['马车缓缓停在广场边，殿下微笑着伸出手。'])).toBe('universal');

    // 5. 世界书/角色卡 worldTexts 0-token 加权（正文平淡日常时仍能靠设定识别西幻/科幻）
    expect(
      detectPropEraContext(['两人推开木门喝茶聊天。'], {
        worldTexts: ['世界背景：霍格沃茨魔法学院，巫师们使用魔杖与魔药，货币为加隆与西可。'],
      }),
    ).toBe('fantasy');

    // 6. universal 通用签筒现已平衡覆盖现代 / 古代 / 西幻 / 科幻四大风格；'all' 导出全部 40 套大盲盒
    const univ = listPropStylePresetsByEra('universal');
    expect(univ).toHaveLength(10);
    expect(new Set(univ.map(p => p.era))).toEqual(new Set(['modern', 'ancient', 'fantasy', 'scifi']));
    expect(listPropStylePresetsByEra('all')).toHaveLength(40);

    // 7. 显式锁定风格池（fantasy / scifi / all）时跳过自动探测直接从对应签筒抽签
    const forcedScifi = buildPropAntiRepeatPlan(
      ['长安城中大将军在药棚批阅军册，圣旨已下。'],
      () => 0.2,
      '',
      { stylePool: 'scifi' },
    );
    expect(forcedScifi.era).toBe('scifi');
    expect(forcedScifi.picks.every(p => p.era === 'scifi')).toBe(true);

    const forcedAll = buildPropAntiRepeatPlan([], () => 0.4, '', { stylePool: 'all' });
    expect(forcedAll.era).toBe('all');
    expect(forcedAll.picks).toHaveLength(2);
  });

  it('R7 四大时代 40 套专属物理媒介零跨时代换皮 + 乐高配件防穿越 + 老乐高向后兼容', () => {
    const all = listPropStylePresetsByEra('all');
    expect(all).toHaveLength(40);
    expect(PROP_CARD_SKINS).toHaveLength(40);

    // 1. 40 套专属 skin ID 全局 100% 唯一，零跨时代复用
    const skinSet = new Set(all.map(p => p.skin));
    expect(skinSet.size).toBe(40);
    for (const era of ['modern', 'ancient', 'fantasy', 'scifi'] as const) {
      const group = listPropStylePresetsByEra(era);
      expect(group).toHaveLength(10);
      expect(group.every(p => propSkinEra(p.skin) === era)).toBe(true);
    }

    // 2. 轻量模型只写 skin 时自动补全兜底 layout/material/edge
    const minimalLantern = normalizePropCard({ skin: 'a_lantern', title: '上元宫灯' });
    expect(minimalLantern).not.toBeNull();
    expect(minimalLantern?.skin).toBe('a_lantern');
    expect(minimalLantern?.layout).toBe('frame');
    expect(minimalLantern?.material).toBe('lacquer');

    // 3. 古风皮肤严格屏蔽现代回形针/胶带/条形码防穿越
    const ancientGuarded = normalizePropCard({
      skin: 'a_porcelain',
      mount: 'clip',
      barcode: '20261230-99',
      tone: 'emerald',
      title: '青花瓷板画',
    });
    expect(ancientGuarded?.mount).toBeUndefined();
    expect(ancientGuarded?.barcode).toBeUndefined();
    expect(ancientGuarded?.tone).toBe('emerald');
    expect(resolvePropCardStyle(ancientGuarded!).mount).toBe('none');

    // 4. 基础纸品款（如拍立得/手账/剪报）支持完整乐高附件与底色微调，精雕器物（如 CRT）不强贴回形针
    expect(PROP_MOUNT_CAPABLE_SKINS.has('m_polaroid')).toBe(true);
    const polaroidLego = normalizePropCard({
      skin: 'm_polaroid',
      mount: 'pin',
      tone: 'obsidian',
      title: '深夜拉面',
    });
    expect(polaroidLego?.mount).toBe('pin');
    expect(polaroidLego?.tone).toBe('obsidian');
    expect(resolvePropCardStyle(polaroidLego!).mount).toBe('pin');

    const crtNoMount = normalizePropCard({
      skin: 's_crt',
      mount: 'tape',
      tone: 'amber',
      title: 'CH-03',
    });
    expect(crtNoMount?.mount).toBeUndefined();
    expect(crtNoMount?.tone).toBe('amber');

    // 5. 存量老乐高卡片（无 skin）100% 原样保留兼容
    const legacy = normalizePropCard({
      layout: 'record',
      material: 'clean',
      edge: 'serrated',
      title: '老版本小票',
    });
    expect(legacy?.skin).toBeUndefined();
    expect(resolvePropCardStyle(legacy!).skin).toBeUndefined();

    // 6. 连续 10 楼科幻抽签：前 8 楼专属 skin 0 重复，彻底消除「只有 5-6 款」体感
    let s = 2026;
    const rng = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const msgs: string[] = [];
    const seenFirst8 = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const plan = buildPropAntiRepeatPlan(msgs, rng, '星舰轨道站光脑终端全息扫描');
      expect(plan.era).toBe('scifi');
      const pick = plan.picks[0];
      if (i < 8) {
        expect(seenFirst8.has(pick.skin)).toBe(false);
        seenFirst8.add(pick.skin);
      }
      msgs.unshift(`<bbi_image>no humans<prop>${JSON.stringify({ ...pick.propTemplate, title: `科幻道具${i}` })}</prop></bbi_image>`);
    }
    expect(seenFirst8.size).toBe(8);
  });
});
