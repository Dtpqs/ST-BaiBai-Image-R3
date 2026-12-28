import { describe, expect, it } from 'vitest';
import {
  browseToManageFilter,
  buildGalleryDeleteConfirmText,
  classifyTagKind,
  isManageFilterActive,
  matchesBrowseFilter,
  matchesManageFilter,
} from '@/pages/gallery/galleryKinds';
import {
  extractWinterSnowPayload,
  hasLegacyWinterSnowFields,
  mergeWinterSnowIntoRaw,
  stripWinterSnowFromBase,
} from '@/state/winterSnowStore';
import { settings } from '@/state/settings';

describe('galleryKinds classification & filter rules', () => {
  it('classifies story, bonus, and prop tags cleanly', () => {
    expect(classifyTagKind('<bbi_image>1girl, window light</bbi_image>')).toBe('story');
    expect(
      classifyTagKind(
        '<bbi_image>1girl<bonus>{"id":"p1","title":"冬日剧照","category":"daily"}</bonus></bbi_image>',
      ),
    ).toBe('bonus');
    expect(
      classifyTagKind(
        '<bbi_image>no humans<prop>{"layout":"excerpt","material":"parchment","title":"书信"}</prop></bbi_image>',
      ),
    ).toBe('prop');
  });

  it('maps browse single-select to management multi-select with favorite protection', () => {
    expect(browseToManageFilter('all')).toEqual({
      story: true,
      bonus: true,
      prop: true,
      favoriteMode: 'exclude',
    });
    expect(browseToManageFilter('prop')).toEqual({
      story: false,
      bonus: false,
      prop: true,
      favoriteMode: 'exclude',
    });
    expect(browseToManageFilter('favorite')).toEqual({
      story: true,
      bonus: true,
      prop: true,
      favoriteMode: 'only',
    });
  });

  it('handles overlapping favorite + prop/bonus items deterministically', () => {
    const excludeFavPropOnly = browseToManageFilter('prop');
    expect(matchesManageFilter('prop', false, excludeFavPropOnly)).toBe(true);
    expect(matchesManageFilter('prop', true, excludeFavPropOnly)).toBe(false);
    expect(matchesManageFilter('story', false, excludeFavPropOnly)).toBe(false);

    const onlyFav = browseToManageFilter('favorite');
    expect(matchesManageFilter('prop', true, onlyFav)).toBe(true);
    expect(matchesManageFilter('prop', false, onlyFav)).toBe(false);

    expect(matchesBrowseFilter('prop', true, 'favorite')).toBe(true);
    expect(matchesBrowseFilter('prop', true, 'prop')).toBe(true);
    expect(matchesBrowseFilter('prop', true, 'bonus')).toBe(false);
    expect(isManageFilterActive({ story: true, bonus: true, prop: true, favoriteMode: 'all' })).toBe(false);
    expect(isManageFilterActive(excludeFavPropOnly)).toBe(true);
  });

  it('formats detailed protection warnings for both batch and single deletion', () => {
    const batchText = buildGalleryDeleteConfirmText({
      count: 6,
      favoriteCount: 2,
      bonusCount: 1,
      propCount: 1,
      protectedSkipped: { bonus: 2, prop: 1 },
    });
    expect(batchText).toContain('2 张存量特典盲盒');
    expect(batchText).toContain('1 张存量剧情道具卡');
    expect(batchText).toContain('已收藏图片：2 张');
    expect(batchText).toContain('特典盲盒：1 张');
    expect(batchText).toContain('剧情道具卡：1 张');

    const singleText = buildGalleryDeleteConfirmText({
      count: 1,
      favoriteCount: 1,
      bonusCount: 0,
      propCount: 1,
      single: true,
    });
    expect(singleText).toContain('这张图片属于受保护内容');
    expect(singleText).toContain('已收藏图片（删除后将同步移出图库收藏）');
    expect(singleText).toContain('剧情道具卡');
  });
});

describe('winterSnowStore imageKinds isolation', () => {
  it('stores imageKinds in winterSnow payload and strips it from base settings.json', () => {
    const s = JSON.parse(JSON.stringify(settings)) as typeof settings;
    s.imageKinds = {
      'user/images/柏宝绘_测试/a.png': 'bonus',
      'user/images/柏宝绘_测试/b.png': 'prop',
    };
    const payload = extractWinterSnowPayload(s, 123);
    expect(payload.imageKinds).toEqual(s.imageKinds);

    const slim = stripWinterSnowFromBase(s);
    expect(slim.imageKinds).toBeUndefined();
    expect(hasLegacyWinterSnowFields(slim)).toBe(false);
    expect(hasLegacyWinterSnowFields({ imageKinds: s.imageKinds })).toBe(true);

    const restored = mergeWinterSnowIntoRaw(slim, payload);
    expect(restored.imageKinds).toEqual(s.imageKinds);
  });
});
