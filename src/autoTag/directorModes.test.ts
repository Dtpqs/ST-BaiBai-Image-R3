import { describe, expect, it } from 'vitest';
import {
  assembleDirectorSpec,
  builtinDirectorFullSpec,
  directorPresetsDefaults,
  listDirectorModeOptions,
  NAI_BASE_SKELETON,
  newDirectorCustomMode,
  parseDirectorPresetsBackup,
  resolveDirectorModeSpec,
  serializeDirectorPresetsBackup,
  STYLE_MODE_INJECTORS,
} from '@/autoTag/directorModes';
import { buildAutoTagMessages } from '@/autoTag/prompt';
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

    // 漫画分镜 V6 核心规则：弹性 2～4 格、双端 chibi 注入、禁 split screen / multiple views、零色彩与画风词干扰
    expect(comic).toContain('Flexible 2–4 Panel Progression');
    expect(comic).toContain('Chibi Inner-Drama / Contrast Cut');
    expect(comic).toContain('chibi, chibi inset, thought bubble');
    expect(comic).toContain('do NOT write split screen, multiple views, or 4koma');
    expect(comic).toContain('comic, multiple panels, diagonal split');
    expect(comic).toContain('warm colors, cold colors, muted colors, warm mood, yellow tint, or sepia');

    // 嬷嬷专用 V3 核心规则：默认 Mode A 第一人称 POV、单主角 + 画外匿名局部 tag、多图三维强制去重、不回避 NSFW + SFW 衣着完整、零色彩词干扰
    expect(momo).toContain('[Momo Gaze — Direct Tag Construction & Multi-Image Diversity Rules]');
    expect(momo).toContain('DEFAULT to Mode A (First-Person POV)');
    expect(momo).toContain('depth of field, blurry background, bokeh');
    expect(momo).toContain('pov, pov hands (or pov crotch in NSFW)');
    expect(momo).toContain('put ONLY the favored character (1 item) in characters[]');
    expect(momo).toContain('HARD Multi-Image De-Duplication Rule');
    expect(momo).toContain('Never dodge NSFW');
    expect(momo).toContain('Clothed SFW fidelity');
    expect(momo).toContain('strictly forbid warm colors, cold colors, muted colors, warm mood, yellow tint, sepia');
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
      expect(comicText).toContain('do NOT write split screen, multiple views, or 4koma');
      expect(comicText).toContain('【当前导演模式补充｜漫画分镜（最高优先级覆盖）】');
      expect(comicText).not.toContain('{{#nl}}');

      // 2. 切到嬷嬷专用
      setActiveDirectorMode('momo');
      const momoMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoText = momoMsgs.map(m => m.content).join('\n');
      expect(momoText).toContain('[Momo Gaze — Direct Tag Construction & Multi-Image Diversity Rules]');
      expect(momoText).toContain('HARD Multi-Image De-Duplication Rule');
      expect(momoText).toContain('【当前导演模式补充｜嬷嬷专用（最高优先级覆盖）】');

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
    expect(opts.map(o => o.label)).toEqual(['默认', '漫画分镜', '嬷嬷专用', '黑白漫画实验']);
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
});
