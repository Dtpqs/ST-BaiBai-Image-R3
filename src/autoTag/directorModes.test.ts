import { describe, expect, it } from 'vitest';
import {
  assembleDirectorSpec,
  BUILTIN_DIRECTOR_MODE_IDS,
  builtinDirectorFullSpec,
  directorPresetsDefaults,
  directorThinkingSupplement,
  listDirectorModeOptions,
  NAI_BASE_SKELETON,
  newDirectorCustomMode,
  parseDirectorPresetsBackup,
  resolveDirectorModeSpec,
  serializeDirectorPresetsBackup,
  STYLE_MODE_INJECTORS,
} from '@/autoTag/directorModes';
import { buildMomoSampleImage } from '@/autoTag/momoDirector';
import { buildAutoTagMessages, expandNlSections } from '@/autoTag/prompt';
import {
  activateNaiPlan,
  activeNaiPlan,
  DEFAULT_NAI_V5_SPEC,
  ensureDirectorPresets,
  newNaiArtist,
  newNaiPlan,
  selectNaiArtist,
  setActiveDirectorMode,
  settings,
} from '@/state/settings';
import type { STContext } from '@/st/context';

function mockContext(): STContext {
  return {
    chat: [
      { name: 'User', is_user: true, is_system: false, mes: '上一层' },
      { name: 'Char', is_user: false, is_system: false, mes: '他靠近一步，低头看着她的眼睛。' },
    ],
    chatMetadata: {},
    name1: 'User',
    name2: 'Char',
    getCurrentChatId: () => 'chat-director-test',
    getRequestHeaders: () => ({}),
    saveMetadataDebounced: () => undefined,
    saveChat: async () => undefined,
    eventSource: { on: () => undefined },
    eventTypes: {
      USER_MESSAGE_RENDERED: 'user',
      CHARACTER_MESSAGE_RENDERED: 'character',
      MESSAGE_SENT: 'sent',
      GENERATION_STARTED: 'started',
      GENERATION_ENDED: 'ended',
      CHAT_CHANGED: 'changed',
      MESSAGE_EDITED: 'edited',
      MESSAGE_UPDATED: 'updated',
      MESSAGE_SWIPED: 'swiped',
      MESSAGE_DELETED: 'deleted',
    },
  };
}

describe('director modes & modular prompt pipeline', () => {
  it('assembles Base_Skeleton + Default Injector identically to original DEFAULT_NAI_V5_SPEC', () => {
    const assembled = assembleDirectorSpec(STYLE_MODE_INJECTORS.default, NAI_BASE_SKELETON);
    expect(assembled).toBe(DEFAULT_NAI_V5_SPEC);
    expect(builtinDirectorFullSpec('default')).toBe(DEFAULT_NAI_V5_SPEC);
  });

  it('enforces zero global color-mood pollution and V6/V3 mode rules in Comic & Momo builtin specs', () => {
    const comic = builtinDirectorFullSpec('comic');
    const momo = builtinDirectorFullSpec('momo');

    // 漫画分镜 V7 核心规则：弹性 2～4 格、强制高权重分格硬锚点、7 种切镜语法、双端 chibi 注入、零色彩与画风词干扰
    expect(comic).toContain('Flexible 2–4 Panel Progression');
    expect(comic).toContain('1.15::comic, multiple views, split screen::, panel layout, white border');
    expect(comic).toContain('Sensory & Object Montage');
    expect(comic).toContain('Border-Breaking Pop-out');
    expect(comic).toContain('chibi, chibi inset, thought bubble');
    expect(comic).toContain('`warm colors`, `cold colors`, `muted colors`, `warm mood`, `yellow tint`, or `sepia`');

    // 嬷系三档核心规则：嬷嬷通用(单双人自由) / 嬷C专用(U第一视角看C) / 嬷U专用(C第一视角看U)、性别专属POV、局部身体特征防污染隔离块、NSFW体位防反转、解禁微表情、零色彩词干扰
    const momoC = builtinDirectorFullSpec('momo_c');
    const momoU = builtinDirectorFullSpec('momo_u');
    expect(momo).toContain('[Momo Gaze — Universal Sensual Gaze (Flexible Solo, Sex-Specific POV & Staggered Duo)]');
    expect(momo).toContain('depth of field, blurry background, bokeh');
    expect(momo).toContain('upturned eyes');
    expect(momo).toContain('Upper-body vs Lower-body State Ledger');
    expect(momo).toContain('Explicit NSFW / Sex — Anti-Inversion & Anatomical Isolation Rules');
    expect(momo).toContain('female pov');
    expect(momo).toContain('male pov');
    expect(momo).toContain('NEVER write `pov crotch`');
    expect(momo).toContain('strictly FORBID `warm colors`, `cold colors`, `muted colors`, `warm mood`, `yellow tint`, `sepia`');
    expect(momoC).toContain('[Momo-C Gaze — First-Person User-Camera Gazing at {{char}}');
    expect(momoC).toContain('Partial-Body Anchor Block');
    expect(momoC).toContain('Visible-Part Trait Fidelity');
    expect(momoU).toContain('[Momo-U Gaze — First-Person {{char}}-Camera Gazing at {{user}}');
    expect(momoU).toContain('Partial-Body Anchor Block');
    expect(momoU).toContain('Visible-Part Trait Fidelity');
  });

  it('dynamically injects active director mode into NAI autoTag messages and expands {{#nl}} sections', async () => {
    const savedBackend = settings.defaultBackend;
    const savedModel = activeNaiPlan().model;
    const savedPresets = JSON.parse(JSON.stringify(ensureDirectorPresets()));

    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      settings.autoTag.directorPresets = directorPresetsDefaults();

      // 1. 切到漫画分镜
      setActiveDirectorMode('comic');
      const comicMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const comicText = comicMsgs.map(m => m.content).join('\n');
      expect(comicText).toContain('Director Mode: [Comic Storyboard / Flexible 2–4 Panel Progression]');
      expect(comicText).toContain('1.15::comic, multiple views, split screen::');
      expect(comicText).toContain('【当前导演模式补充｜漫画分镜（最高优先级覆盖单帧限制）】');
      expect(comicText).toContain('【漫画分镜 · 本轮动态导演抽签指令（仅本轮生效，严格执行）】');
      expect(comicText).not.toContain('{{#nl}}');

      // 2. 切到嬷嬷通用 / 嬷C专用 / 嬷U专用
      setActiveDirectorMode('momo');
      const momoMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoText = momoMsgs.map(m => m.content).join('\n');
      expect(momoText).toContain('[Momo Gaze — Universal Sensual Gaze (Flexible Solo, Sex-Specific POV & Staggered Duo)]');
      expect(momoText).toContain('【当前导演模式补充｜嬷嬷通用（可单人可双人 · 磕 CP & 随心嬷）（最高优先级覆盖）】');
      expect(momoText).toContain('【嬷系审美凝视 · 本轮最高优先级镜头、性别专属POV与局部特征防污染铁律】');
      expect(momoText).not.toContain('{{#nl}}');

      setActiveDirectorMode('momo_c');
      const momoCMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoCText = momoCMsgs.map(m => m.content).join('\n');
      expect(momoCText).toContain('【嬷C专用 = 主控「User」以第一人称眼睛凝视角色】');
      expect(momoCText).toContain('female pov');
      expect(momoCText).toContain('无脸局部特征隔离块');
      expect(momoCText).toContain('防男向体位词反转铁律');
      expect(momoCText).not.toContain('{{#nl}}');

      setActiveDirectorMode('momo_u');
      const momoUMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoUText = momoUMsgs.map(m => m.content).join('\n');
      expect(momoUText).toContain('【嬷U专用 = 角色以第一人称眼睛凝视主控「User」】');
      expect(momoUText).toContain('male pov');
      expect(momoUText).toContain('无脸局部特征隔离块');
      expect(momoUText).toContain('防男向体位词反转铁律');
      expect(momoUText).not.toContain('{{#nl}}');

      // 3. 添加自定义模式并切换生效
      const custom = newDirectorCustomMode('去暖调对照组', `${NAI_BASE_SKELETON}\n\nVisual completion:\nCUSTOM_NO_WARM_MOOD_CONTROL_MARKER`);
      ensureDirectorPresets().customModes.push(custom);
      setActiveDirectorMode(custom.id);
      const customMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const customText = customMsgs.map(m => m.content).join('\n');
      expect(customText).toContain('CUSTOM_NO_WARM_MOOD_CONTROL_MARKER');
      // 自定义模式不强塞漫画或嬷嬷思维链补丁
      expect(customText).not.toContain('【当前导演模式补充｜');
    } finally {
      settings.defaultBackend = savedBackend;
      activeNaiPlan().model = savedModel;
      settings.autoTag.directorPresets = savedPresets;
    }
  });

  it('supports editing full text on builtin modes, restoring default, and backup export/import (both new & legacy type tags)', () => {
    const config = directorPresetsDefaults();
    config.builtinOverrides.default = `${NAI_BASE_SKELETON}\n\nVisual completion:\nUSER_TWEAKED_DEFAULT_TEXT`;
    const custom = newDirectorCustomMode('黑白漫画实验', `${NAI_BASE_SKELETON}\n\nVisual completion:\nMONOCHROME_MANGA`);
    config.customModes.push(custom);
    config.activeModeId = custom.id;

    expect(resolveDirectorModeSpec(config, 'default')).toContain('USER_TWEAKED_DEFAULT_TEXT');
    const opts = listDirectorModeOptions(config);
    expect(opts.map(o => o.label)).toEqual(['默认', '漫画分镜', '嬷嬷通用', '嬷C专用', '嬷U专用', '黑白漫画实验']);
    expect(opts[0].isCustomEdited).toBe(true);
    expect(opts[1].isCustomEdited).toBe(false);

    // 导出备份与导入恢复往返一致
    const exported = serializeDirectorPresetsBackup(config);
    expect(exported).toContain('"baibai-image-director-modes"');
    const restored = parseDirectorPresetsBackup(exported);
    expect(restored.activeModeId).toBe(custom.id);
    expect(restored.builtinOverrides.default).toContain('USER_TWEAKED_DEFAULT_TEXT');
    expect(restored.customModes).toHaveLength(1);
    expect(restored.customModes[0].name).toBe('黑白漫画实验');

    // 旧版备份 type 标识同样兼容导入
    const legacyExport = exported.replace('baibai-image-director-modes', 'baibai-image-director-presets');
    expect(parseDirectorPresetsBackup(legacyExport).activeModeId).toBe(custom.id);

    // 清空覆盖即恢复出厂原版全文
    restored.builtinOverrides.default = '';
    expect(resolveDirectorModeSpec(restored, 'default')).toBe(DEFAULT_NAI_V5_SPEC);
  });

  it('automatically switches active director mode when selecting an artist preset or plan with boundDirectorMode', () => {
    const savedPresets = JSON.parse(JSON.stringify(ensureDirectorPresets()));
    const savedArtists = [...settings.nai.artistPresets];
    const savedPlans = [...settings.nai.plans];
    const savedActivePlanId = settings.nai.activePlanId;

    try {
      settings.autoTag.directorPresets = directorPresetsDefaults();
      expect(ensureDirectorPresets().activeModeId).toBe('default');

      const momoArtist = newNaiArtist('女向氛围画师');
      momoArtist.boundDirectorMode = 'momo';
      const comicArtist = newNaiArtist('条漫分镜画师');
      comicArtist.boundDirectorMode = 'comic';
      const unboundArtist = newNaiArtist('普通画师');
      settings.nai.artistPresets.push(momoArtist, comicArtist, unboundArtist);

      const planA = newNaiPlan('方案A');
      const planB = newNaiPlan('方案B');
      settings.nai.plans = [planA, planB];
      settings.nai.activePlanId = planA.id;

      // 选中绑定了 [嬷嬷专用] 的画师串 → 顶栏导演模式自动切到 momo
      selectNaiArtist(planA, momoArtist.id);
      expect(ensureDirectorPresets().activeModeId).toBe('momo');

      // 选中未绑定模式的画师串 → 保持当前模式不乱跳
      selectNaiArtist(planA, unboundArtist.id);
      expect(ensureDirectorPresets().activeModeId).toBe('momo');

      // 方案B 绑定漫画画师，切换到方案B时也自动联动切到 comic
      selectNaiArtist(planB, comicArtist.id);
      setActiveDirectorMode('default');
      activateNaiPlan(planB.id);
      expect(ensureDirectorPresets().activeModeId).toBe('comic');
    } finally {
      settings.autoTag.directorPresets = savedPresets;
      settings.nai.artistPresets = savedArtists;
      settings.nai.plans = savedPlans;
      settings.nai.activePlanId = savedActivePlanId;
    }
  });

  it('expands {{#nl}} / {{^nl}} cleanly across all 5 builtin director modes & isolates partial-body character blocks in momo_c/momo_u samples', () => {
    const dp = directorPresetsDefaults();
    for (const modeId of BUILTIN_DIRECTOR_MODE_IDS) {
      for (const nlOn of [true, false]) {
        const specExpanded = expandNlSections(builtinDirectorFullSpec(modeId), nlOn);
        const supExpanded = expandNlSections(directorThinkingSupplement(dp, modeId), nlOn);
        expect(specExpanded, `${modeId} spec nl=${nlOn}`).not.toMatch(/\{\{[#^/]nl\}\}/);
        expect(supExpanded, `${modeId} supplement nl=${nlOn}`).not.toMatch(/\{\{[#^/]nl\}\}/);
      }
    }

    // 接触态示例必须同时包含 characters[0] 主焦点角色 + characters[1] 带性别/无脸/局部特征的观察者隔离块，且使用 female pov / male pov
    const cTouch = buildMomoSampleImage({
      variant: 'momo_c',
      userName: '主控',
      charName: '沈清晏',
      nlOn: true,
      hasLibrary: true,
      lockedSize: null,
      rng: () => 0,
    });
    expect(String(cTouch.tag)).toContain('female pov');
    expect(String(cTouch.tag)).not.toContain('pov crotch');
    const cChars = cTouch.characters as Array<{ name: string; tag: string; nl?: string }>;
    expect(cChars).toHaveLength(2);
    expect(cChars[0].name).toBe('沈清晏');
    expect(cChars[1].name).toBe('主控');
    expect(cChars[1].tag).toContain('girl');
    expect(cChars[1].tag).toContain('faceless female');
    expect(cChars[1].tag).toContain('head out of frame');

    const uTouch = buildMomoSampleImage({
      variant: 'momo_u',
      userName: '主控',
      charName: '沈清晏',
      nlOn: false,
      hasLibrary: true,
      lockedSize: 'portrait',
      rng: () => 0,
    });
    expect(String(uTouch.tag)).toContain('male pov');
    expect(String(uTouch.tag)).not.toContain('pov crotch');
    expect(uTouch.nl).toBeUndefined();
    const uChars = uTouch.characters as Array<{ name: string; tag: string; nl?: string }>;
    expect(uChars).toHaveLength(2);
    expect(uChars[0].name).toBe('主控');
    expect(uChars[1].name).toBe('沈清晏');
    expect(uChars[1].tag).toContain('boy');
    expect(uChars[1].tag).toContain('faceless male');
    expect(uChars[1].tag).toContain('head out of frame');
    expect(uChars[1].tag).toContain('tattoo on hand');
  });
});
