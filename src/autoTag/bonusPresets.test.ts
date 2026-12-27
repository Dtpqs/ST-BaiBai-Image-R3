import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyBonusBackupImport,
  BONUS_CATEGORY_LABELS,
  BUILTIN_BONUS_PRESETS,
  MAX_BONUS_CATEGORIES,
  MAX_CUSTOM_BONUS_CATEGORIES,
  bonusSettingsDefaults,
  buildSameRoundBonusInstruction,
  buildSeparateBonusMessages,
  clearRecentBonusHistory,
  createCustomBonusCategory,
  deleteCustomBonusCategory,
  extractBonusCastFromEntries,
  getBonusCategoryLabel,
  hasIncomingCustomCategories,
  isBuiltinBonusEdited,
  isMultiPanelBonusPreset,
  listAllBonusCategories,
  listAllBonusPresets,
  listBonusBackupEntries,
  mergeCustomBonusCategory,
  moveBonusPresetsToCategory,
  normalizeBonusSettings,
  parseBonusBackup,
  parseBonusBackupLibrary,
  parseBonusCards,
  resetBonusLibraryToDefaults,
  rollBonusPresets,
  rollFluffyAnimalSpecies,
  serializeBonusBackup,
  setBonusPresetEnabled,
  shouldTriggerAutoBonus,
  stripLeakedDirectorComicTags,
  toggleBonusCategoryEnabled,
  writeBuiltinBonusOverride,
} from '@/autoTag/bonusPresets';
import {
  extractBonusImageTags,
  hasStoryImageTagTrace,
  isBonusImageTag,
  parseImageTagContent,
  serializeImageTag,
} from '@/st/imageTagRegex';
import {
  historyEntries,
  latestStaleEntry,
  promptHash,
  remapBonusEntriesSlotSeqs,
  type BbiImageStore,
} from '@/floor/storage';
import type { CharTagEntry } from '@/state/charTags';

describe('画集特典盲盒词库与协议（v0.0.7-R5）', () => {
  beforeEach(() => {
    clearRecentBonusHistory();
  });

  it('内置 32 套精美词库覆盖画报/趣味日常/AU/私密限定四大类、含重庆森林港风画报与冬日恋歌多格连拍，严守 NAI 红线', () => {
    expect(BUILTIN_BONUS_PRESETS.length).toBe(32);
    const ids = new Set(BUILTIN_BONUS_PRESETS.map(p => p.id));
    expect(ids.size).toBe(32);
    expect(BONUS_CATEGORY_LABELS.daily).toBe('趣味日常');

    const byCat = {
      editorial: BUILTIN_BONUS_PRESETS.filter(p => p.category === 'editorial'),
      daily: BUILTIN_BONUS_PRESETS.filter(p => p.category === 'daily'),
      au: BUILTIN_BONUS_PRESETS.filter(p => p.category === 'au'),
      nsfw: BUILTIN_BONUS_PRESETS.filter(p => p.category === 'nsfw'),
    };
    expect(byCat.editorial.length).toBe(8);
    expect(byCat.daily.length).toBe(9);
    expect(byCat.au.length).toBe(8);
    expect(byCat.nsfw.length).toBe(7);

    // 关键名称与画幅精修断言
    const purikura = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_purikura_4cut');
    expect(purikura?.orientation).toBe('landscape');
    const cinema = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_cinema_still');
    expect(cinema?.name).toBe('重庆森林·港风画报');
    expect(cinema?.orientation).toBe('auto');
    const winter = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_winter_love_song');
    expect(winter?.name).toBe('冬日恋歌·多格连拍');
    expect(winter?.orientation).toBe('portrait');
    const claw = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_claw_machine_battle');
    expect(claw?.name).toBe('日常烟火·抓娃娃大战');
    expect(claw?.prompt).not.toMatch(/baseball cap|bucket hat|棒球帽|渔夫帽|针织冷帽/i);
    const fluffy = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_fluffy_animal');
    expect(fluffy?.name).toBe('毛绒变身·超级毛茸茸');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_magazine_cover')?.name).toBe('前卫时尚·杂志封面');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_scrapbook')?.name).toBe('极繁主义·杂志剪贴簿');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_runway_backstage')?.name).toBe('复古秀场·后台抓拍');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_cyber_poster')?.name).toBe('赛博霓虹·映画海报');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_chibi_merch_wall')?.name).toBe('Q版谷美·周边展示');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_convenience_store_night')?.name).toBe('日常烟火·深夜便利店');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_rainy_transparent_umbrella')?.name).toBe('日常烟火·雨天透明伞');
    expect(BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_lazy_morning_pajamas')?.name).toBe('日常烟火·居家懒洋洋');

    const childhood = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_little_kid_oversized');
    expect(childhood?.name).toBe('童年时光机 · 小小的我们');
    expect(childhood?.prompt).not.toContain('oversized adult');
    const retro = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_retro_romance');
    expect(retro?.name).toBe('复古浪漫 · 旧梦画报');
    expect(retro?.name).not.toContain('大正');
    expect(retro?.prompt).not.toContain('大正');
    const rainyCar = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_nsfw_rainy_car');
    expect(rainyCar?.category).toBe('nsfw');
    expect(rainyCar?.name).toBe('雨夜车厢 · 雾气暗涌');

    // 其余 30 套按构图自动（仅四连拍横幅 + 冬日恋歌竖幅固定）
    const autoCount = BUILTIN_BONUS_PRESETS.filter(p => p.orientation === 'auto').length;
    expect(autoCount).toBe(30);

    for (const preset of BUILTIN_BONUS_PRESETS) {
      expect(preset.prompt.length).toBeGreaterThan(80);
      expect(preset.prompt.toLowerCase()).not.toContain('warm colors');
      expect(preset.prompt.toLowerCase()).not.toContain('split screen');
      expect(preset.prompt.toLowerCase()).not.toContain('white border');
      expect(preset.prompt).not.toMatch(/https?:\/\//i);
    }
  });

  it('毛绒变身·超级毛茸茸通过前端随机动物抽签避重，连抽多轮绝不锁死同一对物种', () => {
    const first = rollFluffyAnimalSpecies(2);
    const second = rollFluffyAnimalSpecies(2);
    const third = rollFluffyAnimalSpecies(2);
    const combined = [...first, ...second, ...third];
    expect(combined).toHaveLength(6);
    expect(new Set(combined).size).toBe(6);

    const fluffyPreset = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_fluffy_animal')!;
    const msgs = buildSeparateBonusMessages({
      presets: [fluffyPreset],
      cast: [
        { name: '角色甲', appearanceTag: '1boy, black hair', outfitTag: '', fandomTag: '', nl: '' },
        { name: '角色乙', appearanceTag: '1boy, black hair', outfitTag: '', fandomTag: '', nl: '' },
      ],
      nlOn: false,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const userPrompt = msgs[msgs.length - 1]?.content ?? '';
    expect(userPrompt).toContain('本轮随机动物抽签');
    expect(userPrompt).toContain('角色甲 → ');
    expect(userPrompt).toContain('角色乙 → ');
  });

  it('白金礼盒 3D 盒盖侧边显式锚定 top:0 / left:0，避免受 button 默认 text-align:center 跑偏', () => {
    const css = readFileSync(new URL('../styles/bonusBoxSkins.css', import.meta.url), 'utf8');
    const stylesTs = readFileSync(new URL('../floor/cardStyles.ts', import.meta.url), 'utf8');
    expect(stylesTs).toContain('bonusBoxSkins.css');
    expect(css).toMatch(/\.bbi-bbx-lface\s*\{[^}]*top:\s*0;[^}]*left:\s*0;/s);
  });

  it('防回归：Safari/样式未就绪时 fxCanvas 绝不通过 ResizeObserver 自我撑高至 33554432px', () => {
    const vueSrc = readFileSync(new URL('../floor/BonusDeckCard.vue', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../floor/card.css', import.meta.url), 'utf8');
    const hydrateSrc = readFileSync(new URL('../floor/hydrate.ts', import.meta.url), 'utf8');
    // 1. 宿主与特效画布具备内联绝对定位兜底
    expect(vueSrc).toContain('style="position: relative;"');
    expect(vueSrc).toMatch(/class="bbi-bbx-fx"[\s\S]*?style="position:\s*absolute;/);
    // 2. resizeFxCanvas 测量宿主 rootRef 而非 canvas 自身，并带硬上限与 absolute 守卫
    expect(vueSrc).toContain('host.getBoundingClientRect()');
    expect(vueSrc).not.toContain('canvas.getBoundingClientRect()');
    expect(vueSrc).toContain('FX_MAX_LOGICAL_H');
    expect(vueSrc).toContain("position !== 'absolute'");
    // 3. card.css 展开 inset 简写，hydrate 具备 adoptedStyleSheets 失败自动回退 <style> 兜底
    expect(css).not.toMatch(/\.bbi-bbx-fx\s*\{[^}]*\binset:/s);
    expect(hydrateSrc).toContain('data-bbi-card-style');
  });

  it('连续三次单楼抽 2 张时自带冷却与本楼避重，绝不出现 AB/AC/AD 反复撞车', () => {
    const cfg = bonusSettingsDefaults();
    const exclude = new Set<string>();
    const r1 = rollBonusPresets(cfg, 2, { excludeIds: exclude });
    r1.forEach(p => exclude.add(p.id));
    const r2 = rollBonusPresets(cfg, 2, { excludeIds: exclude });
    r2.forEach(p => exclude.add(p.id));
    const r3 = rollBonusPresets(cfg, 2, { excludeIds: exclude });

    const allSix = [...r1, ...r2, ...r3].map(p => p.id);
    expect(allSix).toHaveLength(6);
    expect(new Set(allSix).size).toBe(6);

    // 禁用某条后不再进入抽签池
    const firstId = BUILTIN_BONUS_PRESETS[0].id;
    cfg.builtinOverrides[firstId] = { enabled: false };
    const rolledAll = rollBonusPresets(cfg, 3, { category: 'editorial' });
    expect(rolledAll.every(p => p.id !== firstId)).toBe(true);

    // 私密限定 (NSFW) 默认不进全池随机，但显式指定 category:'nsfw' 时可直接抽取
    for (let i = 0; i < 12; i++) {
      const drawn = rollBonusPresets(cfg, 3, { category: 'all', remember: false });
      expect(drawn.every(p => p.category !== 'nsfw')).toBe(true);
    }
    const nsfwDrawn = rollBonusPresets(cfg, 3, { category: 'nsfw' });
    expect(nsfwDrawn).toHaveLength(3);
    expect(nsfwDrawn.every(p => p.category === 'nsfw')).toBe(true);
  });

  it('触发模式严格区分关闭 / 常驻 / 随机概率', () => {
    expect(shouldTriggerAutoBonus({ ...bonusSettingsDefaults(), mode: 'off' }, () => 0)).toBe(false);
    expect(shouldTriggerAutoBonus({ ...bonusSettingsDefaults(), mode: 'always' }, () => 0.99)).toBe(true);
    expect(shouldTriggerAutoBonus({ ...bonusSettingsDefaults(), mode: 'random', probability: 30 }, () => 0.2)).toBe(
      true,
    );
    expect(shouldTriggerAutoBonus({ ...bonusSettingsDefaults(), mode: 'random', probability: 30 }, () => 0.5)).toBe(
      false,
    );
  });

  it('从角色库提取参演阵容时分离核心外貌与原常服，便于 AU 题材换装', () => {
    const entries: CharTagEntry[] = [
      {
        name: '林雾',
        fields: {
          fandom: '',
          sex: '1boy',
          hair: 'short black hair',
          eyes: 'silver eyes',
          skin: 'fair skin',
          body: 'tall',
          extra: 'silver glasses',
          outfit: 'black trench coat',
        },
        raw: '',
        nl: 'A tall man with short black hair and silver eyes.',
        source: 'manual',
        desc: '',
        history: [],
      },
    ];
    const cast = extractBonusCastFromEntries(entries, ['林雾']);
    expect(cast).toHaveLength(1);
    expect(cast[0].appearanceTag).toContain('short black hair');
    expect(cast[0].appearanceTag).toContain('silver glasses');
    expect(cast[0].appearanceTag).not.toContain('black trench coat');
    expect(cast[0].outfitTag).toBe('black trench coat');
  });

  it('固定横幅/竖幅特典（如四连拍横幅、冬日恋歌竖幅）在解析时受保护，且防 LLM 重复填同一 presetId', () => {
    const purikura = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_purikura_4cut')!;
    const winter = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_winter_love_song')!;
    const rolled = [purikura, winter];

    const sameRoundText = buildSameRoundBonusInstruction(rolled, { nlOn: true, naiCharPrompts: true });
    expect(sameRoundText).toContain('拍立得四连拍');
    expect(sameRoundText).toContain('冬日恋歌');
    expect(sameRoundText).not.toContain('抓娃娃机大战');

    const sepMsgs = buildSeparateBonusMessages({
      presets: rolled,
      cast: [
        {
          name: '林雾',
          appearanceTag: '1boy, short black hair, silver eyes',
          outfitTag: 'suit',
          fandomTag: '',
          nl: '',
        },
      ],
      storyExcerpt: '雪落满屋檐。',
      useStoryMood: true,
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    expect(sepMsgs.length).toBeGreaterThanOrEqual(2);

    // 宽容模式：同轮副 API 漏写 bonus 时返回空数组而不抛错
    expect(parseBonusCards('{"images":[]}', rolled, { strict: false })).toEqual([]);

    // 即使副 API 误把两张都填成第一个 presetId 且乱填 portrait，仍会自动纠偏为对应不同特典和正确画幅
    const rawResp = JSON.stringify({
      bonus: [
        {
          presetId: purikura.id,
          title: purikura.name,
          note: '四格笑脸刚好拼满整张相纸。',
          size: 'portrait',
          tag: '1boy, ((horizontal photo booth four-cut strip))',
          characters: [{ name: '林雾', tag: 'boy, short black hair, silver eyes', nl: '' }],
        },
        {
          presetId: purikura.id,
          title: '重复误写',
          note: '雪地上画下的心很快又落了新雪。',
          size: 'landscape',
          tag: '1boy, ((winter love song vertical three-panel story))',
          characters: [{ name: '林雾', tag: 'boy, short black hair, wool beret, scarf', nl: '' }],
        },
      ],
    });
    const cards = parseBonusCards(rawResp, rolled, { strict: true, nlOn: true });
    expect(cards).toHaveLength(2);
    expect(cards[0].bonus.presetId).toBe('bn_purikura_4cut');
    expect(cards[0].size).toBe('landscape');
    expect(cards[1].bonus.presetId).toBe('bn_winter_love_song');
    expect(cards[1].bonus.title).toBe('冬日恋歌·多格连拍');
    expect(cards[1].size).toBe('portrait');
  });

  it('<bonus> 子标签在 serializeImageTag / parseImageTagContent 往返无损且不影响普通 tag', () => {
    const plain = serializeImageTag({
      tag: '1girl, solo',
      nl: '',
      negative: '',
      characters: [],
      size: 'portrait',
    });
    expect(plain).not.toContain('<bonus>');
    expect(parseImageTagContent(plain).bonus).toBeUndefined();

    const withBonus = serializeImageTag({
      tag: '1girl, ((chibi haunted house comedy adventure))',
      nl: 'Cute chibi adventure.',
      negative: '',
      characters: [{ name: '测试角色', tag: 'girl, chibi', nl: '' }],
      size: 'landscape',
      bonus: {
        presetId: 'bn_chibi_haunted_house',
        title: 'Q 版鬼屋大冒险',
        category: 'daily',
        note: '吓成波浪嘴也要拉紧袖口。',
        cast: ['测试角色'],
      },
    });
    expect(withBonus).toContain('<bonus>');
    const parsed = parseImageTagContent(withBonus);
    expect(parsed.tag).toBe('1girl, ((chibi haunted house comedy adventure))');
    expect(parsed.bonus?.title).toBe('Q 版鬼屋大冒险');
    expect(parsed.bonus?.note).toBe('吓成波浪嘴也要拉紧袖口。');
    expect(parsed.bonus?.cast).toEqual(['测试角色']);
  });

  it('画集特典纯词库备份：导出不含个人偏好设置，支持增量合并/全量覆盖/同名策略/勾选与老备份兼容', () => {
    const sharedCfg = normalizeBonusSettings({
      mode: 'always',
      probability: 90,
      countPerFloor: 3,
      apiMode: 'separate_round',
      allowNsfwInRandom: true,
      boxTheme: 'orrery',
      boxSfx: false,
      customPresets: [
        {
          id: 'bn_custom_snow',
          name: '雪夜温泉小剧场',
          category: 'daily',
          restyleOutfit: true,
          orientation: 'auto',
          enabled: true,
          prompt: '((snowy outdoor hot spring)), gentle steam rising, relaxed smile, crisp winter night sky.',
        },
        {
          id: 'bn_custom_tea',
          name: '午后书店茶歇',
          category: 'daily',
          restyleOutfit: true,
          orientation: 'auto',
          enabled: true,
          prompt: '((cozy afternoon bookshop tea break)), sunlight through window, warm tea steam, relaxed smile.',
        },
      ],
    });
    expect(listAllBonusPresets(sharedCfg).some(p => p.id === 'bn_custom_snow')).toBe(true);

    // 导出纯词库，严禁携带个人开关/皮肤/概率等设置
    const json = serializeBonusBackup(sharedCfg);
    const rawObj = JSON.parse(json) as Record<string, unknown>;
    expect(rawObj.library).toBeTruthy();
    expect(rawObj.settings).toBeUndefined();

    // 兼容旧 parseBonusBackup 签名
    const compat = parseBonusBackup(json, 'ch_keep');
    expect(compat.channelId).toBe('ch_keep');
    expect(compat.customPresets).toHaveLength(2);

    // 兼容老版 v1 带 settings 壳的 JSON：只提取词条，不覆盖本地个人设置
    const legacyV1 = JSON.stringify({
      version: 1,
      exportedAt: '2026-12-05T00:00:00.000Z',
      settings: {
        mode: 'always',
        allowNsfwInRandom: true,
        boxTheme: 'gacha',
        boxSfx: false,
        builtinOverrides: {},
        customPresets: sharedCfg.customPresets,
      },
    });
    const parsedLib = parseBonusBackupLibrary(legacyV1);
    const localCfg = normalizeBonusSettings({
      mode: 'off',
      probability: 20,
      countPerFloor: 1,
      allowNsfwInRandom: false,
      boxTheme: 'cube',
      boxSfx: true,
      channelId: 'my_chan',
      customPresets: [
        {
          id: 'bn_local_1',
          name: '雪夜温泉小剧场',
          category: 'daily',
          restyleOutfit: true,
          orientation: 'auto',
          enabled: true,
          prompt: 'LOCAL_OLD_PROMPT',
        },
        {
          id: 'bn_local_keep',
          name: '本地独有特典',
          category: 'au',
          restyleOutfit: true,
          orientation: 'auto',
          enabled: true,
          prompt: 'LOCAL_KEEP_PROMPT',
        },
      ],
    });

    const entries = listBonusBackupEntries(parsedLib, localCfg);
    expect(entries.find(e => e.name === '雪夜温泉小剧场')?.conflict).toBe(true);
    expect(entries.find(e => e.name === '午后书店茶歇')?.conflict).toBe(false);

    // 1. 增量合并 + 存副本 + 勾选全部：保留本地独有与全部个人设置，同名自动建副本
    const mergedCopy = applyBonusBackupImport(localCfg, parsedLib, {
      mode: 'merge',
      duplicateStrategy: 'copy',
      selectedIds: new Set(['bn_custom_snow', 'bn_custom_tea']),
    });
    expect(mergedCopy.next.mode).toBe('off');
    expect(mergedCopy.next.allowNsfwInRandom).toBe(false);
    expect(mergedCopy.next.boxTheme).toBe('cube');
    expect(mergedCopy.next.boxSfx).toBe(true);
    expect(mergedCopy.next.channelId).toBe('my_chan');
    expect(mergedCopy.next.customPresets.map(p => p.name)).toEqual([
      '雪夜温泉小剧场',
      '本地独有特典',
      '雪夜温泉小剧场 副本',
      '午后书店茶歇',
    ]);
    expect(mergedCopy.summary).toMatchObject({ added: 2, overwritten: 0, skipped: 0 });

    // 2. 增量合并 + 跳过同名 + 仅勾选 1 项
    const mergedSkip = applyBonusBackupImport(localCfg, parsedLib, {
      mode: 'merge',
      duplicateStrategy: 'skip',
      selectedIds: new Set(['bn_custom_snow']),
    });
    expect(mergedSkip.summary).toMatchObject({ added: 0, overwritten: 0, skipped: 1 });
    expect(mergedSkip.next.customPresets.find(p => p.name === '雪夜温泉小剧场')?.prompt).toBe('LOCAL_OLD_PROMPT');

    // 3. 全量覆盖 + 仅勾选 1 项：清空旧自定义、保留全部个人设置不动
    const replaced = applyBonusBackupImport(localCfg, parsedLib, {
      mode: 'replace',
      selectedIds: new Set(['bn_custom_tea']),
    });
    expect(replaced.next.mode).toBe('off');
    expect(replaced.next.boxTheme).toBe('cube');
    expect(replaced.next.channelId).toBe('my_chan');
    expect(replaced.next.customPresets.map(p => p.name)).toEqual(['午后书店茶歇']);
  });

  it('先开盲盒再生正文图时：区分盲盒与正文 tag、顺移盲盒 slotSeq 且严格隔离正文与盲盒 stale 旧图', () => {
    const bonusTag = serializeImageTag({
      tag: '1girl, ((1990s Hong Kong cinema poster aesthetic))',
      nl: '',
      negative: '',
      characters: [],
      size: 'portrait',
      bonus: {
        presetId: 'bn_cinema_still',
        title: '重庆森林·港风画报',
        category: 'editorial',
        note: '霓虹雨夜里擦肩的胶片瞬间。',
        cast: ['林雾'],
      },
    });
    const storyTag = serializeImageTag({
      tag: '1girl, walking in the rain',
      nl: '',
      negative: '',
      characters: [],
      size: 'portrait',
    });

    const onlyBonusMes = `第一段正文。\n\n第二段正文。\n\n${bonusTag}`;
    expect(isBonusImageTag(bonusTag)).toBe(true);
    expect(isBonusImageTag(storyTag)).toBe(false);
    // 仅有盲盒时，不误判为“已有正文生图 tag”
    expect(hasStoryImageTagTrace(onlyBonusMes)).toBe(false);
    expect(extractBonusImageTags(onlyBonusMes)).toEqual([bonusTag]);

    // 既有正文图又有盲盒，或含孤立残骸时，准确识别存在正文 tag / 残骸
    expect(hasStoryImageTagTrace(`第一段\n${storyTag}\n\n${bonusTag}`)).toBe(true);
    expect(hasStoryImageTagTrace(`第一段\n</bbi_image>\n\n${bonusTag}`)).toBe(true);

    // 先开盲盒时盲盒图落在 seq=0
    const bonusHash = promptHash(bonusTag);
    const storyHash = promptHash(storyTag);
    const initialStore: BbiImageStore = {
      '0': {
        [bonusHash]: [
          {
            generationId: 'g_bonus_1',
            path: '/user/images/柏宝绘_测试/bbi_bonus.jpg',
            prompt: bonusTag,
            seed: 123,
            status: 'ready',
            createdAt: 1000,
            slotSeq: 0,
          },
        ],
      },
    };

    // 即使在顺移前，普通正文图占了 seq=0，也绝不会把盲盒图错认成正文 stale 旧图
    expect(latestStaleEntry(initialStore, 0, storyHash, 0, { isBonus: false })).toBeNull();
    // 盲盒即使还没完成顺移、挪到了 seq=2，也能靠 isBonus 兜底读回自己的历史图
    expect(historyEntries(initialStore, 0, bonusHash, 2, { isBonus: true })).toHaveLength(1);

    // 正文插入 2 张图后，盲盒顺移到 seq=2，remapBonusEntriesSlotSeqs 精确迁移 slotSeq
    const remapped = remapBonusEntriesSlotSeqs(initialStore, 0, [bonusTag], 2);
    expect(remapped).not.toBe(initialStore);
    expect(historyEntries(remapped, 0, bonusHash, 2, { isBonus: true })[0]?.slotSeq).toBe(2);
    expect(historyEntries(remapped, 0, bonusHash, 0, { isBonus: false })).toHaveLength(0);
  });

  it('自定义细化分类：内置4类置顶不可删、含内置严格上限30个、支持合并与安全删除迁移', () => {
    const cfg = bonusSettingsDefaults();
    const initialCats = listAllBonusCategories(cfg);
    expect(initialCats.map(c => c.id)).toEqual(['editorial', 'daily', 'au', 'nsfw']);
    expect(initialCats.every(c => c.builtin)).toBe(true);

    // 内置不可删、不可合并
    expect(() => deleteCustomBonusCategory(cfg, 'editorial')).toThrow();
    expect(() => mergeCustomBonusCategory(cfg, 'daily', 'au')).toThrow();

    // 最多建 26 个自定义分类（总计 30）
    const createdIds: string[] = [];
    for (let i = 1; i <= MAX_CUSTOM_BONUS_CATEGORIES; i++) {
      const c = createCustomBonusCategory(cfg, {
        name: `自定义${i}`,
        baseCategory: 'au',
        isNsfw: i === MAX_CUSTOM_BONUS_CATEGORIES,
      });
      createdIds.push(c.id);
    }
    expect(listAllBonusCategories(cfg)).toHaveLength(MAX_BONUS_CATEGORIES);
    // 第 27 个自定义分类（第 31 个总分类）必须被拦下
    expect(() => createCustomBonusCategory(cfg, { name: '超限分类' })).toThrow();
    // 同名（含内置名）必须被拦下
    expect(() => createCustomBonusCategory(cfg, { name: '画报媒介' })).toThrow();

    // 放词条进自定义分类，测试合并与删分类迁回基础大类
    cfg.customPresets.push(
      {
        id: 'bn_c_1',
        name: '古风1',
        category: createdIds[0],
        restyleOutfit: true,
        orientation: 'auto',
        enabled: true,
        prompt: 'hanfu 1',
      },
      {
        id: 'bn_c_2',
        name: '古风2',
        category: createdIds[1],
        restyleOutfit: true,
        orientation: 'auto',
        enabled: true,
        prompt: 'hanfu 2',
      },
    );
    const moved = mergeCustomBonusCategory(cfg, createdIds[0], createdIds[1]);
    expect(moved).toBe(1);
    expect(cfg.customPresets.every(p => p.category === createdIds[1])).toBe(true);

    const delRes = deleteCustomBonusCategory(cfg, createdIds[1], 'move_to_base');
    expect(delRes.moved).toBe(2);
    expect(cfg.customPresets.every(p => p.category === 'au')).toBe(true);
    expect(listAllBonusCategories(cfg)).toHaveLength(MAX_BONUS_CATEGORIES - 2);
  });

  it('分类总开关：暂停整类不丢单条勾选记忆、NSFW自定义分类受总开关保护且正确序列化卡片分类名', () => {
    const cfg = bonusSettingsDefaults();
    const gufeng = createCustomBonusCategory(cfg, { name: '古风合集', baseCategory: 'au', isNsfw: false });
    const spice = createCustomBonusCategory(cfg, { name: '私密车包', baseCategory: 'nsfw', isNsfw: true });

    cfg.customPresets.push(
      {
        id: 'bn_gf_1',
        name: '竹林抚琴',
        category: gufeng.id,
        restyleOutfit: true,
        orientation: 'auto',
        enabled: true,
        prompt: 'bamboo forest guqin',
      },
      {
        id: 'bn_gf_2',
        name: '雪中红梅',
        category: gufeng.id,
        restyleOutfit: true,
        orientation: 'auto',
        enabled: false,
        prompt: 'plum blossom snow',
      },
      {
        id: 'bn_sp_1',
        name: '暗夜红酒',
        category: spice.id,
        restyleOutfit: true,
        orientation: 'auto',
        enabled: true,
        prompt: 'nsfw red wine velvet',
      },
    );

    // 暂停内置 3 个日常大类，仅留古风合集开启，且 allowNsfwInRandom=false
    toggleBonusCategoryEnabled(cfg, 'editorial', false);
    toggleBonusCategoryEnabled(cfg, 'daily', false);
    toggleBonusCategoryEnabled(cfg, 'au', false);

    // 全池抽签应只抽到古风合集中 enabled=true 的竹林抚琴，绝不混入私密车包或暂停类
    const rolled = rollBonusPresets(cfg, 1, { category: 'all', remember: false });
    expect(rolled[0]?.id).toBe('bn_gf_1');

    // 暂停古风合集再重新打开，单条的 enabled 状态（true / false）完整保留
    toggleBonusCategoryEnabled(cfg, gufeng.id, false);
    expect(cfg.customPresets.find(p => p.id === 'bn_gf_1')?.enabled).toBe(true);
    expect(cfg.customPresets.find(p => p.id === 'bn_gf_2')?.enabled).toBe(false);
    toggleBonusCategoryEnabled(cfg, gufeng.id, true);
    expect(cfg.customPresets.find(p => p.id === 'bn_gf_1')?.enabled).toBe(true);
    expect(cfg.customPresets.find(p => p.id === 'bn_gf_2')?.enabled).toBe(false);

    // 卡片解析与 <bonus> 序列化保留自定义分类 ID 与 categoryLabel
    const cards = parseBonusCards(
      JSON.stringify({ bonus: [{ presetId: 'bn_gf_1', title: '竹林抚琴', tag: '1girl, hanfu', size: 'portrait' }] }),
      [cfg.customPresets[0]],
      { strict: true, cfg },
    );
    expect(cards[0]?.bonus.category).toBe(gufeng.id);
    expect(cards[0]?.bonus.categoryLabel).toBe('古风合集');
    const serialized = serializeImageTag({
      tag: cards[0].tag,
      nl: '',
      negative: '',
      characters: [],
      size: 'portrait',
      bonus: cards[0].bonus,
    });
    const reparsed = parseImageTagContent(serialized);
    expect(reparsed.bonus?.category).toBe(gufeng.id);
    expect(reparsed.bonus?.categoryLabel).toBe('古风合集');
    expect(getBonusCategoryLabel(bonusSettingsDefaults(), gufeng.id, reparsed.bonus?.categoryLabel)).toBe('古风合集');
  });

  it('导入防爆收口阀：默认归入单一分类、快捷归回四大基础类、保留原分类同名合并且不超30上限', () => {
    // 构造一个包含 3 个自定义分类的他人分享包
    const authorCfg = bonusSettingsDefaults();
    const c1 = createCustomBonusCategory(authorCfg, { name: '太太自用A', baseCategory: 'editorial' });
    const c2 = createCustomBonusCategory(authorCfg, { name: '太太自用B', baseCategory: 'au' });
    const c3 = createCustomBonusCategory(authorCfg, { name: '太太自用C', baseCategory: 'nsfw', isNsfw: true });
    authorCfg.customPresets.push(
      { id: 'bn_a1', name: '词条A', category: c1.id, restyleOutfit: false, orientation: 'auto', enabled: true, prompt: 'prompt A' },
      { id: 'bn_a2', name: '词条B', category: c2.id, restyleOutfit: true, orientation: 'auto', enabled: true, prompt: 'prompt B' },
      { id: 'bn_a3', name: '词条C', category: c3.id, restyleOutfit: true, orientation: 'auto', enabled: true, prompt: 'prompt C' },
    );
    const json = serializeBonusBackup(authorCfg);
    const incoming = parseBonusBackupLibrary(json);
    expect(hasIncomingCustomCategories(incoming)).toBe(true);
    expect(incoming.customCategories).toHaveLength(3);

    // 策略 1（默认推荐）：收口归入单一新分类 -> 对方 3 个细类全部只占本地 1 个分类位
    const local1 = bonusSettingsDefaults();
    const resSingle = applyBonusBackupImport(local1, incoming, {
      categoryStrategy: 'single',
      newCategoryName: '某某太太合集',
      newCategoryBase: 'daily',
    });
    expect(resSingle.next.customCategories).toHaveLength(1);
    expect(resSingle.next.customCategories[0].name).toBe('某某太太合集');
    const singleCatId = resSingle.next.customCategories[0].id;
    expect(resSingle.next.customPresets.every(p => p.category === singleCatId)).toBe(true);

    // 策略 2：归回四大基础类 -> 不新建任何自定义分类，全部按 baseCategory 精准归位
    const local2 = bonusSettingsDefaults();
    const resBase = applyBonusBackupImport(local2, incoming, { categoryStrategy: 'base' });
    expect(resBase.next.customCategories).toHaveLength(0);
    expect(resBase.next.customPresets.map(p => p.category)).toEqual(['editorial', 'au', 'nsfw']);

    // 策略 3：保留原分类，但本地已占满除 1 个外的所有自定义名额（只剩 1 个空位）-> 最多再建 1 个，超出的 2 个自动回落四大基础类
    const local3 = bonusSettingsDefaults();
    for (let i = 1; i <= MAX_CUSTOM_BONUS_CATEGORIES - 1; i++) {
      createCustomBonusCategory(local3, { name: `本地${i}`, baseCategory: 'daily' });
    }
    const resKeep = applyBonusBackupImport(local3, incoming, { categoryStrategy: 'keep' });
    expect(listAllBonusCategories(resKeep.next)).toHaveLength(MAX_BONUS_CATEGORIES);
    expect(resKeep.summary.createdCategories).toEqual(['太太自用A']);
    expect(resKeep.summary.overflowToBaseCount).toBe(2);
    // 批量移动测试
    moveBonusPresetsToCategory(resKeep.next, new Set(resKeep.next.customPresets.map(p => p.id)), 'editorial');
    expect(resKeep.next.customPresets.every(p => p.category === 'editorial')).toBe(true);
  });

  it('内置词条仅关闭再打开不误判「已改」；还原初始清空自定义词库与分类但保留个人设置', () => {
    const cfg = normalizeBonusSettings({
      mode: 'random',
      probability: 60,
      countPerFloor: 2,
      allowNsfwInRandom: true,
      boxTheme: 'orrery',
      boxSfx: false,
    });
    const first = BUILTIN_BONUS_PRESETS[0];

    // 仅关闭内置词条：不视为「已改」
    setBonusPresetEnabled(cfg, first, false);
    expect(isBuiltinBonusEdited(cfg, first.id)).toBe(false);
    expect(cfg.builtinOverrides[first.id]).toEqual({ enabled: false });

    // 再重新打开：覆盖键彻底清理干净，绝不残留 { enabled: true }
    setBonusPresetEnabled(cfg, first, true);
    expect(cfg.builtinOverrides[first.id]).toBeUndefined();
    expect(isBuiltinBonusEdited(cfg, first.id)).toBe(false);

    // 真正修改提示词后才标记为「已改」；改回原样自动恢复为「内置」
    writeBuiltinBonusOverride(cfg, first.id, { prompt: 'CUSTOM_EDITED_PROMPT' });
    expect(isBuiltinBonusEdited(cfg, first.id)).toBe(true);
    writeBuiltinBonusOverride(cfg, first.id, { prompt: first.prompt });
    expect(isBuiltinBonusEdited(cfg, first.id)).toBe(false);
    expect(cfg.builtinOverrides[first.id]).toBeUndefined();

    // 空自定义分类指定随机抽签返回空数组，不偷偷串到其他分类
    const emptyCat = createCustomBonusCategory(cfg, { name: '空分类', baseCategory: 'daily' });
    expect(rollBonusPresets(cfg, 1, { category: emptyCat.id, remember: false })).toEqual([]);

    // 写入自定义词条、内置修改与分类暂停后执行「还原初始」
    cfg.customPresets.push({
      id: 'bn_c_reset',
      name: '待清空自定义',
      category: emptyCat.id,
      restyleOutfit: true,
      orientation: 'auto',
      enabled: true,
      prompt: 'test',
    });
    writeBuiltinBonusOverride(cfg, first.id, { name: '临时改名' });
    toggleBonusCategoryEnabled(cfg, 'au', false);

    resetBonusLibraryToDefaults(cfg);
    expect(cfg.customPresets).toEqual([]);
    expect(cfg.customCategories).toEqual([]);
    expect(cfg.builtinOverrides).toEqual({});
    expect(cfg.disabledCategories).toEqual([]);
    expect(listAllBonusPresets(cfg)).toHaveLength(BUILTIN_BONUS_PRESETS.length);
    // 个人设置原封不动
    expect(cfg.mode).toBe('random');
    expect(cfg.probability).toBe(60);
    expect(cfg.countPerFloor).toBe(2);
    expect(cfg.allowNsfwInRandom).toBe(true);
    expect(cfg.boxTheme).toBe('orrery');
    expect(cfg.boxSfx).toBe(false);
  });

  it('同轮漫画分镜导演模式隔离：单幅盲盒自动洗掉泄露分格词，多格盲盒原样放行，指令先保正文分镜再隔离盲盒', () => {
    // 1. 内置 32 套中仅剪贴簿/四连拍/冬日恋歌多格为多格拼贴类，其余 29 套单幅均不误判
    const multiIds = BUILTIN_BONUS_PRESETS.filter(p => isMultiPanelBonusPreset(p)).map(p => p.id);
    expect(multiIds).toEqual(['bn_scrapbook', 'bn_purikura_4cut', 'bn_winter_love_song']);

    // 2. stripLeakedDirectorComicTags 精准剔除漫画分格词、保留画集构图与氛围词
    expect(
      stripLeakedDirectorComicTags(
        '1.15::comic::, multiple panels, asymmetrical layout, ((neon rain cinema)), wong kar-wai lighting, 1girl, transparent umbrella',
      ),
    ).toBe('((neon rain cinema)), wong kar-wai lighting, 1girl, transparent umbrella');

    // 3. 同轮同时抽中「重庆森林（单幅）」+「拍立得四连拍（多格）」：单幅洗净，多格原样保留
    const cinema = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_cinema_still')!;
    const purikura = BUILTIN_BONUS_PRESETS.find(p => p.id === 'bn_purikura_4cut')!;
    const raw = JSON.stringify({
      images: [{ position: 'P1', tag: 'comic, multiple panels, diagonal split, 1girl', size: 'portrait' }],
      bonus: [
        {
          presetId: cinema.id,
          title: cinema.name,
          note: '霓虹雨夜定格',
          size: 'landscape',
          tag: 'comic, multiple panels, diagonal split, ((cinematic hong kong neon night)), 1girl, film grain',
        },
        {
          presetId: purikura.id,
          title: purikura.name,
          note: '四格拍贴留念',
          size: 'landscape',
          tag: '4koma, photo strip, multiple views, 2girls, cute sticker frame',
        },
      ],
    });
    const parsed = parseBonusCards(raw, [cinema, purikura], {
      strict: false,
      stripLeakedComicTags: true,
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0].tag).toBe('((cinematic hong kong neon night)), 1girl, film grain');
    expect(parsed[1].tag).toBe('4koma, photo strip, multiple views, 2girls, cute sticker frame');

    // 4. 同轮指令先锁定正文 100% 遵守当前导演模式，再提醒单幅 bonus 禁止带入分格词
    const instr = buildSameRoundBonusInstruction([cinema], {
      nlOn: true,
      naiCharPrompts: true,
      comicDirectorActive: true,
    });
    expect(instr).toContain('正文 "images" 必须 100% 严格遵守上方全部主系统指令与当前导演模式');
    expect(instr).toContain('作用域隔离提醒');
  });

  it('每次生成特典张数同步正文机制：支持任意正整数输入、非法值回落 1、不超词库上限且解析层硬截断', () => {
    expect(normalizeBonusSettings({ countPerFloor: 5 }).countPerFloor).toBe(5);
    expect(normalizeBonusSettings({ countPerFloor: 12 }).countPerFloor).toBe(12);
    expect(normalizeBonusSettings({ countPerFloor: 4.9 }).countPerFloor).toBe(4);
    expect(normalizeBonusSettings({ countPerFloor: 0 }).countPerFloor).toBe(1);
    expect(normalizeBonusSettings({ countPerFloor: -3 }).countPerFloor).toBe(1);
    expect(normalizeBonusSettings({ countPerFloor: Number.NaN }).countPerFloor).toBe(1);

    const cfg = normalizeBonusSettings({ countPerFloor: 5, allowNsfwInRandom: false });
    const five = rollBonusPresets(cfg, cfg.countPerFloor, { remember: false });
    expect(five).toHaveLength(5);
    expect(new Set(five.map(p => p.id)).size).toBe(5);

    // 填写数量超过当前可用词库总数时，安全收口为所有非 NSFW 启用款式且不重复
    const nonNsfwCount = BUILTIN_BONUS_PRESETS.filter(p => p.category !== 'nsfw').length;
    const capped = rollBonusPresets(cfg, 999, { remember: false });
    expect(capped).toHaveLength(nonNsfwCount);
    expect(new Set(capped.map(p => p.id)).size).toBe(nonNsfwCount);

    // 解析层按抽中套数硬截断：AI 多返回 7 张时只保留 5 张
    const raw = JSON.stringify({
      bonus: Array.from({ length: 7 }, (_, i) => ({
        presetId: five[i]?.id ?? `extra_${i}`,
        title: five[i]?.name ?? `额外 ${i}`,
        note: `第${i + 1}张画册题记`,
        size: 'portrait',
        tag: `1girl, solo, bonus artwork ${i + 1}`,
      })),
    });
    const parsed = parseBonusCards(raw, five, { strict: true });
    expect(parsed).toHaveLength(5);
    expect(parsed.map(c => c.bonus.presetId)).toEqual(five.map(p => p.id));
  });

  it('R4.15 严格出镜白名单：同轮指令与单独轮消息均硬性约束只允许白名单角色出镜，绝不拉无关 NPC', () => {
    const preset = BUILTIN_BONUS_PRESETS[0];
    const cast = [
      { name: '主角甲', appearanceTag: '1boy, black hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '主控乙', appearanceTag: '1girl, brown eyes', outfitTag: '', fandomTag: '', nl: '' },
    ];
    const sameRound = buildSameRoundBonusInstruction([preset], {
      nlOn: true,
      naiCharPrompts: true,
      cast,
    });
    expect(sameRound).toContain('【本轮特典严格出镜白名单（共 2 位）】');
    expect(sameRound).toContain('「主角甲」、「主控乙」');
    expect(sameRound).toContain('严禁从上方【角色固定外貌库】或本楼正文中把名单之外的任何配角');

    const sepMsgs = buildSeparateBonusMessages({
      presets: [preset],
      cast: [{ name: '星辰', appearanceTag: '', outfitTag: '', fandomTag: '', nl: '' }],
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const userMsg = sepMsgs[sepMsgs.length - 1]?.content ?? '';
    expect(userMsg).toContain('【本轮特典唯一允许出镜人物（严格白名单，共 1 位）】');
    expect(userMsg).toContain('严禁把角色库里未列入此名单的其他角色');
    expect(userMsg).toContain('星辰');

    // AI 智能选人模式（strictCastWhitelist: false）允许副 API 从角色库结合剧情自然挑人，不强塞大合照
    const aiSepMsgs = buildSeparateBonusMessages({
      presets: [preset],
      cast,
      strictCastWhitelist: false,
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const aiUserMsg = aiSepMsgs[aiSepMsgs.length - 1]?.content ?? '';
    expect(aiUserMsg).toContain('【可选参演角色档案（已从柏宝绘角色库同步）】');
    expect(aiUserMsg).toContain('挑选最契合本轮特典题材的 1～3 位核心角色出镜');

    // 设置归一化：castMode 默认 auto，manualCastPick 默认 all
    expect(normalizeBonusSettings({}).castMode).toBe('auto');
    expect(normalizeBonusSettings({}).manualCastPick).toBe('all');
    expect(normalizeBonusSettings({ castMode: 'manual', manualCastPick: 'random_1_2' })).toMatchObject({
      castMode: 'manual',
      manualCastPick: 'random_1_2',
    });
  });

  it('多人必出动态示例与逐张独立分配：4 人全员同框示例列齐 4 人，2 张随机各 2 人逐张指定不同角色，并校验防偷懒漏人', () => {
    const presets = [BUILTIN_BONUS_PRESETS[0], BUILTIN_BONUS_PRESETS[1]];
    const fourCast = [
      { name: '角色A', appearanceTag: '1girl, black hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色B', appearanceTag: '1boy, silver hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色C', appearanceTag: '1girl, blonde hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色D', appearanceTag: '1boy, brown hair', outfitTag: '', fandomTag: '', nl: '' },
    ];

    // 1. 4 人全员同框：系统示例 JSON 中每张的 characters 必须实打实包含 4 人，且规则锁死全员必出
    const allMsgs = buildSeparateBonusMessages({
      presets,
      cast: fourCast,
      perPresetCast: [fourCast, fourCast],
      strictCastWhitelist: true,
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const sysAll = allMsgs[0]?.content ?? '';
    const userAll = allMsgs[allMsgs.length - 1]?.content ?? '';
    expect(sysAll).toContain('"name":"角色A"');
    expect(sysAll).toContain('"name":"角色B"');
    expect(sysAll).toContain('"name":"角色C"');
    expect(sysAll).toContain('"name":"角色D"');
    expect(sysAll).toContain('4people');
    expect(userAll).toContain('全员必出同框铁律');
    expect(userAll).toContain('严禁偷懒只画 1 人');

    // 2. 逐张分派不同人物：第 1 张 [A, B]，第 2 张 [C, D]
    const splitMsgs = buildSeparateBonusMessages({
      presets,
      cast: fourCast,
      perPresetCast: [
        [fourCast[0], fourCast[1]],
        [fourCast[2], fourCast[3]],
      ],
      strictCastWhitelist: true,
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const sysSplit = splitMsgs[0]?.content ?? '';
    const userSplit = splitMsgs[splitMsgs.length - 1]?.content ?? '';
    const sampleMatch = sysSplit.match(/\{\"bonus\":\[[\s\S]*\]\}/);
    expect(sampleMatch).toBeTruthy();
    const parsedSample = JSON.parse(sampleMatch![0]) as { bonus: Array<{ characters: Array<{ name: string }> }> };
    expect(parsedSample.bonus[0].characters.map(c => c.name)).toEqual(['角色A', '角色B']);
    expect(parsedSample.bonus[1].characters.map(c => c.name)).toEqual(['角色C', '角色D']);
    expect(userSplit).toContain('逐张严格出镜铁律');
    expect(userSplit).toContain('「角色A」、「角色B」');
    expect(userSplit).toContain('「角色C」、「角色D」');

    // 3. 同轮并出：AI 智能选人模式补齐第 5 条独立选人规则，不受正文导演模式单人锁死约束
    const aiSameRound = buildSameRoundBonusInstruction(presets, {
      nlOn: true,
      naiCharPrompts: true,
      castMode: 'auto',
    });
    expect(aiSameRound).toContain('本轮特典 AI 智能选人规则');
    expect(aiSameRound).toContain('不受正文导演模式的单人/视角锁死约束');

    // 4. 解析层漏人校验：指定 2 人必出但副 API 只返回 1 人时，enforceMinCharacters=true 抛错触发重试，false 宽容落盘
    const lazyRaw = JSON.stringify({
      bonus: [
        {
          presetId: presets[0].id,
          title: presets[0].name,
          note: '雪夜窗前的留白瞬间',
          size: 'portrait',
          tag: '1girl, solo, studio portrait',
          characters: [{ name: '角色A', tag: 'girl, black hair' }],
        },
        {
          presetId: presets[1].id,
          title: presets[1].name,
          note: '纸页间的温柔剪影',
          size: 'portrait',
          tag: '2people, scrapbook',
          characters: [
            { name: '角色C', tag: 'girl, blonde hair' },
            { name: '角色D', tag: 'boy, brown hair' },
          ],
        },
      ],
    });
    expect(() =>
      parseBonusCards(lazyRaw, presets, {
        strict: true,
        perPresetCastNames: [
          ['角色A', '角色B'],
          ['角色C', '角色D'],
        ],
        enforceMinCharacters: true,
      }),
    ).toThrow(/指定 2 位角色同框/);

    const fallbackCards = parseBonusCards(lazyRaw, presets, {
      strict: true,
      perPresetCastNames: [
        ['角色A', '角色B'],
        ['角色C', '角色D'],
      ],
      enforceMinCharacters: false,
    });
    expect(fallbackCards).toHaveLength(2);
  });

  it('勾选范围内 AI 自由挑选（所选随机出镜 aiPickFromWhitelist）：严禁越界且按张轮换示范，不强迫全员同框', () => {
    const presets = [BUILTIN_BONUS_PRESETS[0], BUILTIN_BONUS_PRESETS[1]];
    const sixCast = [
      { name: '角色A', appearanceTag: '1girl, black hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色B', appearanceTag: '1boy, silver hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色C', appearanceTag: '1girl, blonde hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色D', appearanceTag: '1boy, brown hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色E', appearanceTag: '1girl, red hair', outfitTag: '', fandomTag: '', nl: '' },
      { name: '角色F', appearanceTag: '1boy, blue hair', outfitTag: '', fandomTag: '', nl: '' },
    ];

    // 1. 单独轮 / 手动开盒「所选随机出镜」
    const sepAiPick = buildSeparateBonusMessages({
      presets,
      cast: sixCast,
      perPresetCast: [sixCast, sixCast],
      strictCastWhitelist: true,
      aiPickFromWhitelist: true,
      nlOn: true,
      naiCharPrompts: true,
      lockedSize: null,
    });
    const sysText = sepAiPick[0]?.content ?? '';
    const userText = sepAiPick[sepAiPick.length - 1]?.content ?? '';
    expect(userText).toContain('勾选范围内 AI 自由挑选');
    expect(userText).toContain('严禁把角色库里未列入此名单或已取消勾选的角色');
    expect(userText).toContain('每张盲盒请独立根据该张特典的提示词题材与本楼剧情氛围');
    expect(userText).not.toContain('全员必出同框铁律');
    // 示例 JSON 两张错开轮换示范，不再强塞 6 人也不再每张锁死首位单人
    const sampleMatch = sysText.match(/\{\"bonus\":\[[\s\S]*\]\}/);
    expect(sampleMatch).toBeTruthy();
    const parsedSample = JSON.parse(sampleMatch![0]) as { bonus: Array<{ characters: Array<{ name: string }> }> };
    expect(parsedSample.bonus[0].characters.map(c => c.name)).toEqual(['角色A', '角色B']);
    expect(parsedSample.bonus[1].characters.map(c => c.name)).toEqual(['角色C']);

    // 2. 同轮并出：全局 AI 智能选人取消不想出镜人物后的过滤白名单
    const sameRoundFiltered = buildSameRoundBonusInstruction(presets, {
      nlOn: true,
      naiCharPrompts: true,
      cast: sixCast.slice(0, 3),
      aiPickFromWhitelist: true,
      castMode: 'auto',
    });
    expect(sameRoundFiltered).toContain('本轮特典严格允许出镜范围（共 3 位 · 勾选范围内 AI 自由挑选）');
    expect(sameRoundFiltered).toContain('「角色A」、「角色B」、「角色C」');
    expect(sameRoundFiltered).toContain('不受正文导演模式的单人/视角锁死约束');
    expect(sameRoundFiltered).not.toContain('角色D');
  });
});
