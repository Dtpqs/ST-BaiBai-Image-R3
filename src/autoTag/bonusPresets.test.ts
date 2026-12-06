import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyBonusBackupImport,
  BONUS_CATEGORY_LABELS,
  BUILTIN_BONUS_PRESETS,
  bonusSettingsDefaults,
  buildSameRoundBonusInstruction,
  buildSeparateBonusMessages,
  clearRecentBonusHistory,
  extractBonusCastFromEntries,
  listAllBonusPresets,
  listBonusBackupEntries,
  normalizeBonusSettings,
  parseBonusBackup,
  parseBonusBackupLibrary,
  parseBonusCards,
  rollBonusPresets,
  rollFluffyAnimalSpecies,
  serializeBonusBackup,
  shouldTriggerAutoBonus,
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
    const css = readFileSync(new URL('../floor/card.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bbi-bbx-lface\s*\{[^}]*top:\s*0;[^}]*left:\s*0;/s);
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
    expect(mergedCopy.summary).toEqual({ added: 2, overwritten: 0, skipped: 0 });

    // 2. 增量合并 + 跳过同名 + 仅勾选 1 项
    const mergedSkip = applyBonusBackupImport(localCfg, parsedLib, {
      mode: 'merge',
      duplicateStrategy: 'skip',
      selectedIds: new Set(['bn_custom_snow']),
    });
    expect(mergedSkip.summary).toEqual({ added: 0, overwritten: 0, skipped: 1 });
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
});
