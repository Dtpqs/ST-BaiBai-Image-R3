import { describe, expect, it } from 'vitest';
import {
  buildComicRandomDirectorNote,
  buildComicSampleImage,
  COMIC_TECHNIQUES,
  ensureComicPanelPositiveAnchor,
  hasExplicitComicPanelAnchor,
  stripComicConflictNegatives,
} from '@/autoTag/comicStoryboard';
import {
  applyDirectorPresetsImport,
  assembleDirectorSpec,
  BUILTIN_DIRECTOR_MODE_IDS,
  builtinDirectorFullSpec,
  builtinDirectorFullThinking,
  directorPresetsDefaults,
  directorThinkingSupplement,
  listDirectorBackupEntries,
  listDirectorModeOptions,
  listDirectorThinkingOptions,
  NAI_BASE_SKELETON,
  newDirectorCustomMode,
  newDirectorCustomThinking,
  parseDirectorPresetsBackup,
  resolveBoundThinkingIdForMode,
  resolveDirectorModeSpec,
  resolveDirectorThinkingForMode,
  serializeDirectorPresetsBackup,
  setThinkingBoundCustomModes,
  STYLE_MODE_INJECTORS,
} from '@/autoTag/directorModes';
import { buildMomoDirectorNote, buildMomoSampleImage } from '@/autoTag/momoDirector';
import { buildAutoTagMessages, expandNlSections } from '@/autoTag/prompt';
import {
  activateNaiPlan,
  activeNaiPlan,
  DEFAULT_NAI_V5_SPEC,
  DEFAULT_NAI_V5_THINKING,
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

  it('enforces director invariants: free asymmetric comic (no split screen/white border/speech bubble), chibi in random pool, and proportionate momo lighting', () => {
    const defSpec = builtinDirectorFullSpec('default');
    const comic = builtinDirectorFullSpec('comic');
    const momo = builtinDirectorFullSpec('momo');

    // 默认模式：彻底去除所有全局色调示范词（含 warm/cold/cool/muted colors 与 golden hour），色彩落回具体景物材质与画师串
    expect(defSpec).not.toContain('golden hour');
    expect(defSpec).not.toContain('cool slate and silver');
    expect(defSpec).toContain('do not add global color-mood or tint tags');
    expect(defSpec).toContain('leaving overall color grading to the user\'s Artist Preset');

    // 漫画分镜 V8.1 核心红线：自然自由分格（无硬框融合/斜切/破框/错落三横格），零 1.15 强加权，无 split screen / white border / panel layout，Q 版二选一（纯独立 Q 格 / 独立 Q 格+气泡 Q 双出），保留 sound effects
    expect(comic).toContain('Free Asymmetric 2–4 Panel Progression');
    expect(comic).toContain('diagonal split');
    expect(comic).toContain('overlapping panels');
    expect(comic).toContain('borderless panels, montage');
    expect(comic).toContain('Standalone Chibi Contrast');
    expect(comic).toContain('Pure Standalone Chibi Panel');
    expect(comic).toContain('Standalone Chibi Panel + Corner Thought-Bubble Chibi Combo');
    expect(comic).toContain('spoken exclamation mark');
    expect(comic).toContain('sound effects');
    expect(comic).toContain('flustered');
    expect(comic).not.toContain('1.15::comic');
    expect(comic).not.toContain('split screen');
    expect(comic).not.toContain('white border');
    expect(comic).not.toContain('panel layout');
    expect(comic).not.toContain('"speech bubble"');

    // 漫画随机池必须包含 chibi_contrast，3 套轮换示例无 speech bubble / thought bubble / white border / split screen，并含独立双端 chibi 示例
    expect(COMIC_TECHNIQUES.some(t => t.id === 'chibi_contrast')).toBe(true);
    const samples = [0, 0.4, 0.8].map(r =>
      JSON.stringify(
        buildComicSampleImage({ nlOn: true, hasLibrary: true, lockedSize: null, rng: () => r }),
      ),
    );
    for (const s of samples) {
      expect(s).not.toContain('1.15::comic');
      expect(s).not.toContain('split screen');
      expect(s).not.toContain('white border');
      expect(s).not.toContain('panel layout');
      expect(s).not.toContain('speech bubble');
      expect(s).not.toContain('thought bubble');
    }
    expect(samples.some(s => s.includes('standalone chibi panel') && s.includes(', chibi"'))).toBe(true);
    expect(samples.some(s => s.includes('borderless panels, montage'))).toBe(true);

    // 漏写兜底：已写 comic 原样放行，漏写才补温和 comic, multiple views
    expect(ensureComicPanelPositiveAnchor('2girls, comic, multiple panels, diagonal split')).toBe(
      '2girls, comic, multiple panels, diagonal split',
    );
    expect(ensureComicPanelPositiveAnchor('2girls, rooftop')).toBe('comic, multiple views, 2girls, rooftop');
    expect(hasExplicitComicPanelAnchor('2girls, comic, multiple panels, diagonal split')).toBe(true);
    expect(stripComicConflictNegatives('lowres, chibi, multiple panels, manga', { stripChibi: false })).toBe(
      'lowres, chibi',
    );
    expect(stripComicConflictNegatives('lowres, chibi, multiple panels, manga', { stripChibi: true })).toBe(
      'lowres',
    );

    // 嬷系三档核心规则：保留防避车 + 全性向词表（BG/BL/GL/pegging）+ 分层视角防反转 + 气质分流防画娘 + 适量配光，无 white border / 1.15::
    const momoC = builtinDirectorFullSpec('momo_c');
    const momoU = builtinDirectorFullSpec('momo_u');
    expect(momo).toContain('[Momo Gaze — Universal Sensual Gaze (Flexible Solo, Sex-Specific POV & Staggered Duo)]');
    expect(momo).toContain('depth of field, blurry background, bokeh');
    expect(momo).toContain('clenched teeth');
    expect(momo).toContain('upturned eyes');
    expect(momo).toContain('Upper-body vs Lower-body State Ledger');
    expect(momo).toContain('Explicit NSFW / Sex — Anti-Avoidance, All-Orientation Coverage & Anti-Inversion Rules');
    expect(momo).toContain('2boys, yaoi');
    expect(momo).toContain('2girls, yuri');
    expect(momo).toContain('pegging, strap-on');
    expect(momo).toContain('female pov');
    expect(momo).toContain('male pov');
    expect(momo).toContain('NEVER `pov crotch`');
    expect(momo).toContain('Proportionate Physical Lighting');
    expect(momo).not.toContain('white border');
    expect(momo).not.toContain('1.15::multiple views::');
    expect(momoC).toContain('[Momo-C Gaze — First-Person User-Camera Gazing at {{char}}');
    expect(momoC).toContain('Partial-Body Anchor Block');
    expect(momoC).toContain('Visible-Part Trait Fidelity');
    expect(momoC).not.toContain('cowboy shot, depth of field, blurry background, bokeh, bedroom, moonlight, lying on bed');
    expect(momoU).toContain('[Momo-U Gaze — First-Person {{char}}-Camera Gazing at {{user}}');
    expect(momoU).toContain('Partial-Body Anchor Block');
    expect(momoU).toContain('Visible-Part Trait Fidelity');

    const momoNote = buildMomoDirectorNote({
      variant: 'momo',
      charName: '沈清晏',
      userName: '主控',
      recentRawMessages: [],
      rng: () => 0.1,
    });
    expect(momoNote).toContain('适量配光');
    expect(momoNote).toContain('2boys, yaoi');
    expect(momoNote).toContain('pegging, strap-on');
    expect(momoNote).not.toContain('1.15::multiple views::');

    const comicNote = buildComicRandomDirectorNote([], () => 0.99);
    expect(comicNote).toContain('本轮随机视觉重心方向');
    expect(comicNote).not.toContain('speech bubble');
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
      expect(comicText).toContain('Director Mode: [Comic Storyboard / Free Asymmetric 2–4 Panel Progression]');
      expect(comicText).toContain('comic, multiple panels');
      expect(comicText).toContain('【当前导演模式补充｜漫画分镜（最高优先级覆盖单帧限制）】');
      expect(comicText).toContain('【漫画分镜 · 本轮动态导演抽签指令（仅本轮生效）】');
      expect(comicText).not.toContain('{{#nl}}');

      // 2. 切到嬷嬷通用 / 嬷C专用 / 嬷U专用
      setActiveDirectorMode('momo');
      const momoMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoText = momoMsgs.map(m => m.content).join('\n');
      expect(momoText).toContain('[Momo Gaze — Universal Sensual Gaze (Flexible Solo, Sex-Specific POV & Staggered Duo)]');
      expect(momoText).toContain('【当前导演模式补充｜嬷嬷通用（可单人可双人 · 磕 CP & 随心嬷）（最高优先级覆盖）】');
      expect(momoText).toContain('【嬷系审美凝视 · 本轮最高优先级镜头、分层视角与防避车全性向铁律】');
      expect(momoText).not.toContain('{{#nl}}');

      setActiveDirectorMode('momo_c');
      const momoCMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoCText = momoCMsgs.map(m => m.content).join('\n');
      expect(momoCText).toContain('【嬷C专用 = 焦点与正脸 100% 锁死核心角色「Char」】');
      expect(momoCText).toContain('female pov');
      expect(momoCText).toContain('无脸局部特征隔离块');
      expect(momoCText).toContain('分层视角防上下反转铁律');
      expect(momoCText).not.toContain('{{#nl}}');

      setActiveDirectorMode('momo_u');
      const momoUMsgs = await buildAutoTagMessages(mockContext(), 1, settings.autoTag, null);
      const momoUText = momoUMsgs.map(m => m.content).join('\n');
      expect(momoUText).toContain('【嬷U专用 = 焦点与正脸 100% 锁死主控「User」】');
      expect(momoUText).toContain('male pov');
      expect(momoUText).toContain('无脸局部特征隔离块');
      expect(momoUText).toContain('分层视角防上下反转铁律');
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

    // 导出备份与导入恢复往返一致（纯词库不携带个人 activeModeId）
    const exported = serializeDirectorPresetsBackup(config);
    expect(exported).toContain('"baibai-image-director-modes"');
    expect(JSON.parse(exported).directorPresets.activeModeId).toBeUndefined();
    const restored = parseDirectorPresetsBackup(exported);
    expect(restored.builtinOverrides.default).toContain('USER_TWEAKED_DEFAULT_TEXT');
    expect(restored.customModes).toHaveLength(1);
    expect(restored.customModes[0].name).toBe('黑白漫画实验');

    // 旧版备份 type 标识同样兼容导入
    const legacyExport = exported.replace('baibai-image-director-modes', 'baibai-image-director-presets');
    expect(parseDirectorPresetsBackup(legacyExport).customModes[0].name).toBe('黑白漫画实验');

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

  it('supports independent NAI thinking library: locked builtin bindings, custom thinking creation/binding, and backup round-trip', () => {
    const config = directorPresetsDefaults();
    const customModeA = newDirectorCustomMode('水彩漫画', 'SPEC_A');
    const customModeB = newDirectorCustomMode('冷调写实', 'SPEC_B');
    config.customModes.push(customModeA, customModeB);

    // 内置 5 套导演模式永远锁死绑定同名内置思维链，且支持仅改内容
    config.builtinThinkingOverrides.comic = 'CUSTOM_COMIC_THINKING_OVERRIDE';
    expect(resolveBoundThinkingIdForMode(config, 'comic')).toBe('comic');
    expect(resolveDirectorThinkingForMode(config, DEFAULT_NAI_V5_THINKING, 'comic')).toBe(
      'CUSTOM_COMIC_THINKING_OVERRIDE',
    );
    expect(resolveDirectorThinkingForMode(config, DEFAULT_NAI_V5_THINKING, 'default')).toBe(
      builtinDirectorFullThinking('default', DEFAULT_NAI_V5_THINKING),
    );

    // 新建自定义思维链并绑定给 customModeA；将 customModeB 绑定到内置 comic 思维链对照复用
    const customThink = newDirectorCustomThinking('水彩专属思考', 'WATERCOLOR_THINKING_BODY');
    config.customThinkings.push(customThink);
    setThinkingBoundCustomModes(config, customThink.id, [customModeA.id]);
    setThinkingBoundCustomModes(config, 'comic', [customModeB.id]);

    expect(resolveBoundThinkingIdForMode(config, customModeA.id)).toBe(customThink.id);
    expect(resolveDirectorThinkingForMode(config, DEFAULT_NAI_V5_THINKING, customModeA.id)).toBe(
      'WATERCOLOR_THINKING_BODY',
    );
    expect(resolveBoundThinkingIdForMode(config, customModeB.id)).toBe('comic');
    expect(resolveDirectorThinkingForMode(config, DEFAULT_NAI_V5_THINKING, customModeB.id)).toBe(
      'CUSTOM_COMIC_THINKING_OVERRIDE',
    );

    // 列出思维链应带锁死内置模式与自定义绑定关系
    const list = listDirectorThinkingOptions(config);
    expect(list.find(t => t.id === 'comic')?.lockedBuiltinModeId).toBe('comic');
    expect(list.find(t => t.id === 'comic')?.boundCustomModeIds).toEqual([customModeB.id]);
    expect(list.find(t => t.id === customThink.id)?.boundCustomModeIds).toEqual([customModeA.id]);

    // 导出与导入往返保留自定义思维链及绑定关系（且不导出个人 activeModeId）
    const rawBackup = serializeDirectorPresetsBackup(config);
    expect(JSON.parse(rawBackup).directorPresets.activeModeId).toBeUndefined();
    const restored = parseDirectorPresetsBackup(rawBackup);
    expect(restored.builtinThinkingOverrides.comic).toBe('CUSTOM_COMIC_THINKING_OVERRIDE');
    expect(restored.customThinkings).toHaveLength(1);
    expect(restored.customModeThinkingBindings[customModeA.id]).toBe(customThink.id);
    expect(restored.customModeThinkingBindings[customModeB.id]).toBe('comic');

    // 增量合并 + 存副本 + 勾选：保护本地 activeModeId，同名建副本并自动重映射自定义思维链绑定
    const local = directorPresetsDefaults();
    local.activeModeId = 'momo';
    const localSameMode = newDirectorCustomMode(customModeA.name, 'LOCAL_OLD_SPEC');
    const localSameThink = newDirectorCustomThinking(customThink.name, 'LOCAL_OLD_THINK');
    const localKeep = newDirectorCustomMode('本地独有模式', 'LOCAL_KEEP_SPEC');
    local.customModes.push(localSameMode, localKeep);
    local.customThinkings.push(localSameThink);

    const backupEntries = listDirectorBackupEntries(restored, local);
    expect(backupEntries.find(e => e.key === `cm:${customModeA.id}`)?.conflict).toBe(true);

    const mergedCopy = applyDirectorPresetsImport(local, restored, {
      mode: 'merge',
      duplicateStrategy: 'copy',
      selectedKeys: new Set([`cm:${customModeA.id}`, `ct:${customThink.id}`]),
    });
    expect(mergedCopy.next.activeModeId).toBe('momo');
    expect(mergedCopy.next.customModes.map(m => m.name)).toEqual([
      customModeA.name,
      '本地独有模式',
      `${customModeA.name} 副本`,
    ]);
    const copiedMode = mergedCopy.next.customModes.find(m => m.name === `${customModeA.name} 副本`)!;
    const copiedThink = mergedCopy.next.customThinkings.find(t => t.name === `${customThink.name} 副本`)!;
    expect(copiedMode).toBeTruthy();
    expect(copiedThink).toBeTruthy();
    expect(mergedCopy.next.customModeThinkingBindings[copiedMode.id]).toBe(copiedThink.id);

    // 全量覆盖 + 仅勾选 1 个自定义模式：清空旧自定义、仍保护内置 activeModeId 不被冲掉
    const replaced = applyDirectorPresetsImport(local, restored, {
      mode: 'replace',
      selectedKeys: new Set([`cm:${customModeB.id}`]),
    });
    expect(replaced.next.activeModeId).toBe('momo');
    expect(replaced.next.customModes.map(m => m.name)).toEqual([customModeB.name]);
    expect(replaced.next.customThinkings).toHaveLength(0);
  });
});
