import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  BONUS_DEDUPE_MODES,
  bonusSettingsDefaults,
  clearRecentBonusHistory,
  getBonusDedupeProgress,
  mergeStampAlbumIntoBonusDrawn,
  recordBonusDrawnIds,
  resetBonusDrawnProgress,
  rollBonusPresets,
  serializeBonusBackup,
  setBonusPresetEnabled,
  listAllBonusPresets,
} from '@/autoTag/bonusPresets';
import {
  materializeRandomArtistPlan,
  pickRandomNaiArtist,
  resetRandomArtistHistoryForTest,
  resolvePlanForGeneration,
  resolveTemporaryNaiPlan,
} from '@/backends/naiOverride';
import {
  bumpCharPortrait,
  charPortraitCoverFileName,
  charPortraitSrc,
} from '@/pages/characters/charPortrait';
import { getPage, PAGES } from '@/pages/registry';
import {
  ensureDirectorPresets,
  ensureQuickVibeGroups,
  isRandomNaiArtistId,
  naiArtistFor,
  newNaiArtist,
  newNaiPlan,
  newNaiQuickVibeGroup,
  RANDOM_NAI_ARTIST_ID,
  selectNaiArtist,
  settings,
} from '@/state/settings';

describe('冬雪版 v0.1.1：撤绘台占位、公式照缓存修复与全场景随机画师串', () => {
  const origArtists = [...settings.nai.artistPresets];
  const origVibes = [...settings.nai.vibes];
  const origQuickVibes = [...ensureQuickVibeGroups()];
  const origMode = ensureDirectorPresets().activeModeId;

  beforeEach(() => {
    resetRandomArtistHistoryForTest();
  });

  afterEach(() => {
    settings.nai.artistPresets = [...origArtists];
    settings.nai.vibes = [...origVibes];
    settings.nai.quickVibeGroups = [...origQuickVibes];
    ensureDirectorPresets().activeModeId = origMode;
    resetRandomArtistHistoryForTest();
  });

  it('v0.2.0 正式绘台页签已注册，且未知路由仍安全回退至首页', () => {
    expect(PAGES.some(p => p.id === 'studio')).toBe(true);
    expect(getPage('studio').id).toBe('studio');
    expect(getPage('nonexistent_route').id).toBe(PAGES[0].id);
  });

  it('公式照封面路径归一化对齐版本号，且换封面文件名随时间戳独立变化', () => {
    const rawUploaded = '/user/images/柏宝绘_角色定妆/cp_abc123.jpg';
    const storedNormalized = 'user/images/柏宝绘_角色定妆/cp_abc123.jpg';

    bumpCharPortrait(rawUploaded);
    const resolved = charPortraitSrc(storedNormalized);
    expect(resolved).toMatch(/^\/user\/images\/柏宝绘_角色定妆\/cp_abc123\.jpg\?v=\d+$/);

    const f1 = charPortraitCoverFileName('global:小雪', 1700000001000);
    const f2 = charPortraitCoverFileName('global:小雪', 1700000002000);
    expect(f1).not.toBe(f2);
    expect(f1.startsWith('cp_')).toBe(true);
  });

  it('selectNaiArtist 选中随机画师串时保留方案原参数与导演模式，naiArtistFor 返回 null', () => {
    const plan = newNaiPlan('随机测试');
    plan.steps = 33;
    plan.scale = 6.2;
    plan.naturalLanguage = true;
    ensureDirectorPresets().activeModeId = 'default';

    selectNaiArtist(plan, RANDOM_NAI_ARTIST_ID);
    expect(plan.artistId).toBe(RANDOM_NAI_ARTIST_ID);
    expect(isRandomNaiArtistId(plan.artistId)).toBe(true);
    expect(naiArtistFor(plan)).toBeNull();
    expect(plan.steps).toBe(33);
    expect(plan.scale).toBe(6.2);
    expect(plan.naturalLanguage).toBe(true);
    expect(ensureDirectorPresets().activeModeId).toBe('default');
  });

  it('pickRandomNaiArtist 启用轻量连续避重，连抽两次不撞同一条', () => {
    const a = newNaiArtist('自定义串A');
    const b = newNaiArtist('自定义串B');
    settings.nai.artistPresets = [a, b];

    const first = pickRandomNaiArtist({ rng: () => 0 });
    expect(first).not.toBeNull();
    const second = pickRandomNaiArtist({ rng: () => 0 });
    expect(second).not.toBeNull();
    expect(second!.id).not.toBe(first!.id);
  });

  it('随机抽到绑了 NAI 4.5 的原串时：沿用原串参数与 Vibe、自动关发送自然语言、保留方案种子且不改原方案', () => {
    const v1 = {
      id: 'vibe_test_1',
      name: 'V1',
      dataPath: '',
      thumbnailPath: '',
      modelKeys: ['v4-5full'],
      hasImage: false,
      fingerprint: 'fp1',
      strength: 0.6,
      group: '',
    };
    settings.nai.vibes = [v1];
    const qg = newNaiQuickVibeGroup('柔光组');
    qg.items = [{ vibeId: v1.id, strength: 0.45 }];
    settings.nai.quickVibeGroups = [qg];

    const art45 = newNaiArtist('4.5厚涂串');
    art45.prompt = 'artist:test45';
    art45.quality = 'best quality';
    art45.negative = 'worst quality';
    art45.boundParams = {
      model: 'nai-diffusion-4-5-full',
      sampler: 'k_euler',
      steps: 26,
      scale: 4.8,
      cfgRescale: 0.15,
      noiseSchedule: 'native',
      seed: 99999,
      varietyBoost: true,
      portraitSize: '832×1216',
      landscapeSize: '1216×832',
    };
    art45.boundQuickVibeGroupId = qg.id;
    art45.boundDirectorMode = 'comic';
    settings.nai.artistPresets = [art45];

    const plan = newNaiPlan('主方案');
    plan.model = 'nai-diffusion-5-full';
    plan.artistId = RANDOM_NAI_ARTIST_ID;
    plan.steps = 28;
    plan.seed = 12345;
    plan.naturalLanguage = true;
    plan.orientationLock = 'landscape';
    ensureDirectorPresets().activeModeId = 'default';

    // rng 指向列表最后一个元素即 art45
    const { plan: resolved, artist } = materializeRandomArtistPlan(plan, { rng: () => 0.999999 });
    expect(artist?.id).toBe(art45.id);
    expect(resolved.artistId).toBe(art45.id);
    expect(resolved.model).toBe('nai-diffusion-4-5-full');
    expect(resolved.steps).toBe(26);
    expect(resolved.scale).toBe(4.8);
    expect(resolved.vibeIds).toEqual([v1.id]);
    expect(resolved.vibeStrengths?.[v1.id]).toBe(0.45);
    // 种子、画幅锁保持基准方案，不被原串覆盖；4.5 自动关闭发送自然语言
    expect(resolved.seed).toBe(12345);
    expect(resolved.orientationLock).toBe('landscape');
    expect(resolved.naturalLanguage).toBe(false);
    // 原方案与顶栏导演模式纹丝不动
    expect(plan.artistId).toBe(RANDOM_NAI_ARTIST_ID);
    expect(plan.model).toBe('nai-diffusion-5-full');
    expect(plan.naturalLanguage).toBe(true);
    expect(ensureDirectorPresets().activeModeId).toBe('default');
  });

  it('随机抽到 V5 原串或未绑参数的原串时：V5 跟随方案自然语言开关，非随机 4.5 方案保持用户自身设置', () => {
    const artV5 = newNaiArtist('V5清透串');
    artV5.prompt = 'artist:testv5';
    artV5.boundParams = {
      model: 'nai-diffusion-5-full',
      sampler: 'k_euler_ancestral',
      steps: 24,
      scale: 5.5,
      cfgRescale: 0.1,
      noiseSchedule: 'karras',
      seed: 0,
      varietyBoost: false,
      portraitSize: '832×1216',
      landscapeSize: '1216×832',
    };
    settings.nai.artistPresets = [artV5];

    const planV5On = newNaiPlan('随机V5开NL');
    planV5On.artistId = RANDOM_NAI_ARTIST_ID;
    planV5On.naturalLanguage = true;
    const outOn = materializeRandomArtistPlan(planV5On, { rng: () => 0.999999 });
    expect(outOn.plan.model).toBe('nai-diffusion-5-full');
    expect(outOn.plan.naturalLanguage).toBe(true);

    const planV5Off = newNaiPlan('随机V5关NL');
    planV5Off.artistId = RANDOM_NAI_ARTIST_ID;
    planV5Off.naturalLanguage = false;
    resetRandomArtistHistoryForTest();
    const outOff = materializeRandomArtistPlan(planV5Off, { rng: () => 0.999999 });
    expect(outOff.plan.naturalLanguage).toBe(false);

    // 非随机的 4.5 固定方案：绝不被误改 naturalLanguage
    const fixed45 = newNaiPlan('固定4.5方案');
    fixed45.model = 'nai-diffusion-4-5-full';
    fixed45.artistId = '';
    fixed45.naturalLanguage = true;
    const passThrough = resolvePlanForGeneration(fixed45);
    expect(passThrough).toBe(fixed45);
    expect(passThrough.naturalLanguage).toBe(true);

    // 临时换串入口支持 artist:__random__
    const temp = resolveTemporaryNaiPlan(`artist:${RANDOM_NAI_ARTIST_ID}`, planV5On);
    expect(temp.plan).toBeDefined();
    expect(temp.plan?.artistId).not.toBe(RANDOM_NAI_ARTIST_ID);
    expect(temp.label).toContain('随机画师串');
  });

  describe('盲盒随机保底机制（全局库不重复 / 角色库不重复 / 近期轻量避重）', () => {
    function makeSmallPoolBonusCfg() {
      clearRecentBonusHistory();
      const cfg = bonusSettingsDefaults();
      // 仅保留 3 条启用以便精确验证整轮抽空与自动重洗
      const all = listAllBonusPresets(cfg);
      all.forEach((p, idx) => {
        setBonusPresetEnabled(cfg, p, idx < 3);
      });
      return { cfg, activeIds: all.slice(0, 3).map(p => p.id) };
    }

    it('选项顺序严格为 全局库不重复 / 角色库不重复 / 近期轻量避重', () => {
      expect(BONUS_DEDUPE_MODES.map(m => m.value)).toEqual(['global', 'character', 'recent']);
      expect(BONUS_DEDUPE_MODES.map(m => m.label)).toEqual([
        '全局库不重复',
        '角色库不重复',
        '近期轻量避重',
      ]);
    });

    it('全局库不重复：整轮抽完绝不重复，抽满后下一次自动重洗，且备份不泄露个人进度', () => {
      const { cfg, activeIds } = makeSmallPoolBonusCfg();
      cfg.dedupeMode = 'global';

      const seen = new Set<string>();
      for (let i = 0; i < 3; i++) {
        const [picked] = rollBonusPresets(cfg, 1, { characterName: '角色A', rng: () => 0 });
        expect(picked).toBeDefined();
        expect(seen.has(picked.id)).toBe(false);
        seen.add(picked.id);
      }
      expect(seen.size).toBe(3);
      expect(getBonusDedupeProgress(cfg, '角色A')).toMatchObject({ drawn: 3, total: 3 });

      // 满轮后再抽一次：自动清空本轮袋并开启新一轮，进度回到 1/3
      const [nextRound] = rollBonusPresets(cfg, 1, { characterName: '角色B', rng: () => 0 });
      expect(activeIds).toContain(nextRound.id);
      expect(getBonusDedupeProgress(cfg, '角色B')).toMatchObject({ drawn: 1, total: 3 });

      // 词库备份 JSON 绝不包含个人抽签进度字段
      const backupJson = serializeBonusBackup(cfg);
      expect(backupJson).not.toContain('drawnGlobalIds');
      expect(backupJson).not.toContain('drawnByCharacter');
      expect(backupJson).not.toContain('dedupeMode');
    });

    it('角色库不重复：不同角色进度隔离，且手动指定开盒同样统一录入全局与角色袋', () => {
      const { cfg, activeIds } = makeSmallPoolBonusCfg();
      cfg.dedupeMode = 'character';

      // 手动指定给角色 A 开了前两条
      recordBonusDrawnIds(cfg, [activeIds[0], activeIds[1]], '小雪');
      expect(getBonusDedupeProgress(cfg, '小雪')).toMatchObject({ drawn: 2, total: 3, charKey: '小雪' });
      // 角色 B 仍为 0/3，不受角色 A 影响
      expect(getBonusDedupeProgress(cfg, '阿明')).toMatchObject({ drawn: 0, total: 3, charKey: '阿明' });
      // 全局袋也同步录入了 2 条
      expect(cfg.drawnGlobalIds).toEqual([activeIds[0], activeIds[1]]);

      // 给角色 A 随机抽 1 张，必须精准保底出第 3 条
      const [lastForA] = rollBonusPresets(cfg, 1, { characterName: '小雪', rng: () => 0 });
      expect(lastForA.id).toBe(activeIds[2]);
      expect(getBonusDedupeProgress(cfg, '小雪')).toMatchObject({ drawn: 3, total: 3 });

      // 重置角色 A 不影响全局袋或角色 B
      resetBonusDrawnProgress(cfg, 'character', '小雪');
      expect(getBonusDedupeProgress(cfg, '小雪')).toMatchObject({ drawn: 0, total: 3 });
      expect(cfg.drawnGlobalIds.length).toBe(3);
    });

    it('mergeStampAlbumIntoBonusDrawn 可只读同步集邮册全局与分角色历史记录，并过滤无效项', () => {
      const { cfg, activeIds } = makeSmallPoolBonusCfg();
      const fakeAlbum = {
        v: 1,
        updatedAt: Date.now(),
        slots: {
          [activeIds[0]]: {
            presetId: activeIds[0],
            images: [{ character: '小雪' }, { character: 'SillyTavern System' }],
          },
          [activeIds[1]]: {
            presetId: activeIds[1],
            images: [{ character: '阿明' }],
          },
          [activeIds[2]]: {
            presetId: activeIds[2],
            images: [], // 空图槽未解锁，不录入
          },
        },
      };
      const res = mergeStampAlbumIntoBonusDrawn(cfg, fakeAlbum);
      expect(res).toEqual({ addedGlobal: 2, addedCharEntries: 2 });
      expect(cfg.drawnGlobalIds).toEqual([activeIds[0], activeIds[1]]);
      expect(cfg.drawnByCharacter['小雪']).toEqual([activeIds[0]]);
      expect(cfg.drawnByCharacter['阿明']).toEqual([activeIds[1]]);
      expect(cfg.drawnByCharacter['SillyTavern System']).toBeUndefined();

      // 幂等重复同步不重复计数
      expect(mergeStampAlbumIntoBonusDrawn(cfg, fakeAlbum)).toEqual({ addedGlobal: 0, addedCharEntries: 0 });
    });
  });
});
