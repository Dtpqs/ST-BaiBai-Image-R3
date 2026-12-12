import { beforeEach, describe, expect, it, vi } from 'vitest';

const uploadMock = vi.fn();

vi.mock('@/st/images', () => ({
  ARTIST_PREVIEW_FOLDER: '柏宝绘_画师串',
  uploadUserImage: (...args: unknown[]) => uploadMock(...args),
}));

vi.mock('@/st/context', () => ({
  getContext: () => ({ chat: [], name2: '测试角色', extensionSettings: {} }),
}));

import {
  applyArtistBackupImport,
  buildArtistBackupZip,
  parseArtistBackupZip,
} from '@/backends/artistBackup';
import {
  canToggleTagOnArtist,
  collectAllArtistTags,
  deleteArtistTagEverywhere,
  matchArtist,
  renameOrMergeArtistTag,
  splitArtistTagInput,
} from '@/backends/naiArtistLib';
import {
  applyQuickVibeGroupToPlan,
  clearAllVibesInPlan,
  clearQuickVibeGroupFromPlan,
  effectiveNai,
  isFavoriteImage,
  newNaiArtist,
  newNaiPlan,
  newNaiQuickVibeGroup,
  removeFavoriteImages,
  selectNaiArtist,
  settings,
  toggleFavoriteImage,
  type NaiArtistPreset,
  type NaiVibe,
} from '@/state/settings';
import { PLUGIN_VERSION } from '@/version';

function makeVibe(id: string, name: string, strength: number, fingerprint = `fp_${id}`): NaiVibe {
  return {
    id,
    name,
    dataPath: `/user/files/${id}.json`,
    thumbnailPath: '',
    modelKeys: ['v4-5full'],
    hasImage: true,
    fingerprint,
    strength,
    group: '',
  };
}

describe('柏宝绘·二创冬雪版 v0.0.4 新增功能核验', () => {
  beforeEach(() => {
    uploadMock.mockReset();
    settings.nai.artistPresets = [];
    settings.nai.artistTags = [];
    settings.nai.quickVibeGroups = [];
    settings.nai.vibes = [];
    settings.nai.plans = [newNaiPlan('默认方案')];
    settings.nai.activePlanId = settings.nai.plans[0].id;
    settings.favoriteImages = [];
  });

  it('版本号保持独立 0.0.x 递增序列 (>= 0.0.4)', () => {
    expect(PLUGIN_VERSION).toMatch(/^0\.0\.(?:[4-9]|[1-9]\d+)|^0\.[1-9]\./);
  });

  it('画师串标签：匹配搜索、最多2个限制、同名并入去重、同步删除', () => {
    const a1: NaiArtistPreset = {
      ...newNaiArtist('清透水彩'),
      prompt: 'artist:ask',
      tags: ['厚涂', '冷调'],
    };
    const a2: NaiArtistPreset = {
      ...newNaiArtist('日系赛璐璐'),
      prompt: 'artist:mika',
      tags: ['赛璐璐', '厚涂'],
    };
    const presets = [a1, a2];

    // 按名称、标签、内容搜索以及按标签过滤
    expect(matchArtist(a1, '冷调')).toBe(true);
    expect(matchArtist(a1, 'ask')).toBe(true);
    expect(matchArtist(a1, '', '厚涂')).toBe(true);
    expect(matchArtist(a1, '', '赛璐璐')).toBe(false);

    // 最多2个标签上限校验
    expect(canToggleTagOnArtist(a1, '新标签')).toBe(false);
    expect(canToggleTagOnArtist(a1, '厚涂')).toBe(true);

    // 重命名遇到已存在同名标签时自动并入且串内去重
    let globalTags = collectAllArtistTags(['厚涂', '冷调', '赛璐璐'], presets);
    globalTags = renameOrMergeArtistTag(globalTags, presets, '赛璐璐', '厚涂');
    expect(globalTags).toEqual(['厚涂', '冷调']);
    expect(a2.tags).toEqual(['厚涂']); // 原本 ['赛璐璐', '厚涂'] 并入后自动去重为 1 个

    // 删除标签同步删除串内标签
    const delRes = deleteArtistTagEverywhere(globalTags, presets, '厚涂');
    expect(delRes.affectedCount).toBe(2);
    expect(delRes.nextGlobal).toEqual(['冷调']);
    expect(a1.tags).toEqual(['冷调']);
    expect(a2.tags).toBeUndefined();

    // 全角与半角逗号分隔批量输入标签测试
    expect(splitArtistTagInput(' 厚涂,冷调，赛璐璐, ，厚涂 ')).toEqual(['厚涂', '冷调', '赛璐璐']);
  });

  it('快捷 Vibe 组与方案内单张独立强度：未设值抓库内原值，修改不影响库，画师串切换自动联动', () => {
    const v1 = makeVibe('v1', '角色风', 0.6);
    const v2 = makeVibe('v2', '光影风', 0.4);
    settings.nai.vibes = [v1, v2];

    const plan = settings.nai.plans[0];
    plan.vibeIds = ['v1', 'v2'];

    // 未单独设置数值时自动抓取库内数值
    expect(effectiveNai(plan).vibes.map(v => v.strength)).toEqual([0.6, 0.4]);

    // 单独调节方案内 v1 强度，不影响库内 v1.strength
    plan.vibeStrengths = { v1: 0.85 };
    expect(effectiveNai(plan).vibes.map(v => v.strength)).toEqual([0.85, 0.4]);
    expect(v1.strength).toBe(0.6);

    // 建立快捷 Vibe 组并绑定到画师串，切换画师串时自动套用组与独立数值
    const qg = newNaiQuickVibeGroup('专属光影组');
    qg.items = [{ vibeId: 'v2', strength: 0.25 }, { vibeId: 'v1' }]; // v1 未设独立值 -> 跟库 0.6
    settings.nai.quickVibeGroups = [qg];

    const artist = newNaiArtist('绑定组画师');
    artist.boundQuickVibeGroupId = qg.id;
    settings.nai.artistPresets.push(artist);

    plan.vibeIds = [];
    plan.vibeStrengths = {};
    selectNaiArtist(plan, artist.id);

    expect(plan.vibeIds).toEqual(['v2', 'v1']);
    expect(effectiveNai(plan).vibes.map(v => ({ id: v.id, s: v.strength }))).toEqual([
      { id: 'v1', s: 0.6 },
      { id: 'v2', s: 0.25 },
    ]);
    // Vibe 库原值分毫不改
    expect(v2.strength).toBe(0.4);

    // 取消该快捷 Vibe 组：仅移除本组成员勾选与独立覆盖，保留组外 Vibe
    const v3 = makeVibe('v3', '背景风', 0.5);
    settings.nai.vibes.push(v3);
    plan.vibeIds.push('v3');
    plan.vibeStrengths = { ...plan.vibeStrengths, v3: 0.7 };

    clearQuickVibeGroupFromPlan(plan, qg);
    expect(plan.vibeIds).toEqual(['v3']);
    expect(plan.vibeStrengths).toEqual({ v3: 0.7 });

    // 快捷 Vibe 全关：一次性清掉当前方案全部已勾选 Vibe
    applyQuickVibeGroupToPlan(plan, qg);
    plan.vibeIds.push('v3');
    clearAllVibesInPlan(plan);
    expect(plan.vibeIds).toEqual([]);
  });

  it('画师串 ZIP 备份：支持打包预览图、标签、快捷 Vibe 组引用及重名策略导入', async () => {
    const v1 = makeVibe('v1', '氛围A', 0.5, 'fp_shared_a');
    settings.nai.vibes = [v1];

    const qg = newNaiQuickVibeGroup('测试组');
    qg.items = [{ vibeId: 'v1', strength: 0.33 }];

    const preset: NaiArtistPreset = {
      ...newNaiArtist('冬雪厚涂'),
      prompt: 'artist:snow',
      quality: 'masterpiece',
      negative: 'lowres',
      tags: ['冬雪', '厚涂'],
      boundQuickVibeGroupId: qg.id,
      previewPath: '/user/images/柏宝绘_画师串/art_1.jpg',
    };

    // Mock 抓取预览图二进制
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => fakeJpg.buffer,
      }),
    );
    uploadMock.mockImplementation(async (_folder: string, filename: string) => {
      return `/user/images/柏宝绘_画师串/${filename}.jpg`;
    });

    const zipBytes = await buildArtistBackupZip([preset], [qg], [v1]);
    expect(zipBytes.byteLength).toBeGreaterThan(50);

    // 模拟在另一台已有同名「冬雪厚涂」的设备上导入
    const targetPresets: NaiArtistPreset[] = [
      { ...newNaiArtist('冬雪厚涂'), prompt: 'old_prompt' },
    ];
    const parsed = parseArtistBackupZip(zipBytes, targetPresets);
    expect(parsed.duplicateNames).toEqual(['冬雪厚涂']);
    expect(parsed.previews.size).toBe(1);

    // 测试策略 1：跳过同名
    const globalTags: string[] = [];
    const targetGroups = [] as typeof settings.nai.quickVibeGroups;
    const skipSummary = await applyArtistBackupImport(
      parsed,
      'skip',
      targetPresets,
      globalTags,
      targetGroups!,
      [v1],
    );
    expect(skipSummary.skipped).toBe(1);
    expect(targetPresets[0].prompt).toBe('old_prompt');

    // 测试策略 2：覆盖同名并还原预览图与快捷 Vibe 组引用
    const overwriteSummary = await applyArtistBackupImport(
      parsed,
      'overwrite',
      targetPresets,
      globalTags,
      targetGroups!,
      [v1],
    );
    expect(overwriteSummary.overwritten).toBe(1);
    expect(overwriteSummary.previewUploaded).toBe(1);
    expect(targetPresets[0].prompt).toBe('artist:snow');
    expect(targetPresets[0].tags).toEqual(['冬雪', '厚涂']);
    expect(globalTags).toEqual(['冬雪', '厚涂']);
    expect(targetGroups).toHaveLength(1);
    expect(targetPresets[0].boundQuickVibeGroupId).toBe(targetGroups![0].id);

    // 测试策略 3：全量覆盖 + 勾选索引（清空原列表，仅导入勾选项）
    targetPresets.push({
      ...newNaiArtist('本地原有待清条目'),
      prompt: 'keep_nothing',
    });
    const replaceSummary = await applyArtistBackupImport(
      parsed,
      'overwrite',
      targetPresets,
      globalTags,
      targetGroups!,
      [v1],
      undefined,
      { mode: 'replace', selectedIndices: new Set([0]) },
    );
    expect(replaceSummary.imported).toBe(1);
    expect(targetPresets).toHaveLength(1);
    expect(targetPresets[0].name).toBe('冬雪厚涂');

    vi.unstubAllGlobals();
  });

  it('图库收藏索引：归一化路径匹配、切换收藏与批量移除', () => {
    const rawPath = '/user/images/柏宝绘_角色甲/bbi_123-g1.jpg';
    const encodedPath = `/user/images/${encodeURIComponent('柏宝绘_角色甲')}/bbi_123-g1.jpg`;

    expect(isFavoriteImage(rawPath)).toBe(false);
    expect(toggleFavoriteImage(encodedPath)).toBe(true);
    // 编码路径与原始路径共享同一条归一化索引
    expect(isFavoriteImage(rawPath)).toBe(true);
    expect(settings.favoriteImages).toEqual(['user/images/柏宝绘_角色甲/bbi_123-g1.jpg']);

    expect(removeFavoriteImages([rawPath])).toBe(1);
    expect(isFavoriteImage(encodedPath)).toBe(false);
  });
});
