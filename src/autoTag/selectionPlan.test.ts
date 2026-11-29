import { describe, expect, it } from 'vitest';
import { prepareTargetText } from '@/autoTag/clean';
import {
  buildSelectionTaskNote,
  injectSelectionTagsPreservingExisting,
  locateSelectedSegment,
  shiftImageStoreSlotsForInsertion,
} from '@/autoTag/selectionPlan';
import { computeNonConflictingFloatPos, rectsOverlap, type BoxRect } from '@/floor/selectionDraw';
import type { BbiImageStore } from '@/floor/storage';
import { normalizeSelectDraw, selectDrawDefaults } from '@/state/settings';
import { parseImageTags } from '@/st/imageTagRegex';
import { resolveRemoteManifestUrl } from '@/update';

describe('selection-based image generation & book-excerpt collision avoidance', () => {
  it('locates single-paragraph and cross-paragraph selections accurately', () => {
    const mes = [
      '第一段：夜雨敲打着窗棂，屋里的烛火轻轻摇晃。',
      '',
      '第二段：沈清晏抬手解开领口第一颗扣子，目光沉沉地落在她脸上。',
      '',
      '第三段：她下意识往后退了半步，手腕却被温热的掌心稳稳扣住。',
    ].join('\n');

    const prepared = prepareTargetText(mes, []);
    expect(prepared.segments).toHaveLength(3);

    // 1. 单段内精准划选
    const single = locateSelectedSegment(prepared.segments, '解开领口第一颗扣子');
    expect(single?.targetSegment.id).toBe('P2');
    expect(single?.coveredIds).toEqual(['P2']);

    // 2. 跨段划选 -> 锚定在选区覆盖的末尾段落 P3
    const multi = locateSelectedSegment(
      prepared.segments,
      '目光沉沉地落在她脸上。\n第三段：她下意识往后退了半步',
    );
    expect(multi?.targetSegment.id).toBe('P3');
    expect(multi?.coveredIds).toEqual(['P2', 'P3']);
  });

  it('injects new selection tags right after the selected paragraph while preserving existing <bbi_image> tags and shifting slotSeq', () => {
    const existingFloorText = [
      '第一段剧情文字。',
      '<bbi_image>1girl, window, rain<size>portrait</size></bbi_image>',
      '第二段需要划线加图的重点情节，他低头吻在她的锁骨上。',
      '第三段收尾剧情文字。',
      '<bbi_image>2people, room, night<size>landscape</size></bbi_image>',
    ].join('\n');

    const injected = injectSelectionTagsPreservingExisting(
      existingFloorText,
      '他低头吻在她的锁骨上',
      [
        {
          tag: '1girl, pov, close-up, neck kiss',
          nl: 'First-person POV close-up.',
          negative: '',
          characters: [{ name: '小雪', tag: 'girl, blush, looking at viewer', nl: '' }],
          size: 'portrait',
        },
        {
          tag: '1girl, close-up, hand focus, wrist grab',
          nl: 'Tight focus on locked wrists.',
          negative: '',
          characters: [],
          size: 'landscape',
        },
      ],
      [],
    );

    expect(injected).not.toBeNull();
    // 原本已有第 0 张（第一段后）和第 1 张（第三段后），在第二段后插入 2 张新卡片：
    // 新插入的槽位序号应为 [1, 2]，原先在第三段后的卡片变成第 3 张（index 3）
    expect(injected!.insertSeqStart).toBe(1);
    expect(injected!.insertedSeqs).toEqual([1, 2]);

    const allTags = parseImageTags(injected!.nextText);
    expect(allTags).toHaveLength(4);
    expect(allTags[0]).toContain('1girl, window, rain');
    expect(allTags[1]).toContain('1girl, pov, close-up, neck kiss');
    expect(allTags[2]).toContain('1girl, close-up, hand focus, wrist grab');
    expect(allTags[3]).toContain('2people, room, night');

    // 验证历史图存储的 slotSeq 同步向后顺移 +2（第 0 张不动，原第 1 张顺移到 slotSeq = 3）
    const oldStore: BbiImageStore = {
      '0': {
        hash_first: [
          {
            generationId: 'g1',
            path: '/user/images/first.jpg',
            prompt: allTags[0],
            seed: 1,
            status: 'ready',
            createdAt: 100,
            slotSeq: 0,
          },
        ],
        hash_last: [
          {
            generationId: 'g2',
            path: '/user/images/last.jpg',
            prompt: allTags[3],
            seed: 2,
            status: 'ready',
            createdAt: 200,
            slotSeq: 1,
          },
        ],
      },
    };

    const shifted = shiftImageStoreSlotsForInsertion(oldStore, 0, injected!.insertSeqStart, 2);
    expect(shifted?.['0'].hash_first[0].slotSeq).toBe(0);
    expect(shifted?.['0'].hash_last[0].slotSeq).toBe(3);
  });

  it('builds selection task note with user modification instructions and draft anchors', () => {
    const note = buildSelectionTaskNote({
      selectedText: '他捏住她的下巴抬起头',
      targetPosition: 'P2',
      coveredIds: ['P2'],
      imageCount: 2,
      rawSource: '<bbi_image>1boy, indoor<size>portrait</size></bbi_image>',
      userInstruction: '第一张必须是第一人称俯视 POV，第二张特写手腕和下巴接触点',
      currentDrafts: [
        {
          tag: '1girl, pov, grabbing chin',
          nl: '',
          negative: '',
          characters: [],
          size: 'portrait',
        },
      ],
    });

    expect(note).toContain('指定输出恰好 2 张');
    expect(note).toContain('他捏住她的下巴抬起头');
    expect(note).toContain('第一张必须是第一人称俯视 POV');
    expect(note).toContain('草稿第 1 张');
    expect(note).toContain('本楼已有第 1 张');
  });

  it('places button next to selection endpoint while avoiding BOTH mobile top native menu and book-excerpt below', () => {
    // 场景 1：划线落点右侧有空白 -> 直接贴在落点句尾右侧旁边，既不在正上方（手机原生菜单区），也不撞下方书摘
    const selRect: BoxRect = {
      left: 32,
      top: 300,
      right: 220,
      bottom: 326,
      width: 188,
      height: 26,
    };
    const mobileNativeTopMenu: BoxRect = {
      left: 40,
      top: 246,
      right: 260,
      bottom: 296,
      width: 220,
      height: 50,
    };
    const bookExcerptBelow: BoxRect = {
      left: 76,
      top: 332,
      right: 176,
      bottom: 368,
      width: 100,
      height: 36,
    };

    const inlinePos = computeNonConflictingFloatPos({
      firstRect: selRect,
      lastRect: selRect,
      btnWidth: 92,
      btnHeight: 30,
      viewportWidth: 390,
      viewportHeight: 844,
      obstacleRects: [bookExcerptBelow],
    });
    const inlineBox: BoxRect = {
      left: inlinePos.left,
      top: inlinePos.top,
      right: inlinePos.left + 92,
      bottom: inlinePos.top + 30,
      width: 92,
      height: 30,
    };
    // 紧挨在落点右侧（lastRect.right + 10）
    expect(inlinePos.left).toBe(230);
    expect(rectsOverlap(inlineBox, mobileNativeTopMenu, 2)).toBe(false);
    expect(rectsOverlap(inlineBox, bookExcerptBelow, 4)).toBe(false);

    // 场景 2：手机窄屏整行划满（lastRect.right 贴近右边缘，右侧放不下） -> 落到下方与书摘并排在落点旁，绝不跳去上方盖住手机原生菜单
    const fullWidthSel: BoxRect = {
      left: 16,
      top: 300,
      right: 374,
      bottom: 326,
      width: 358,
      height: 26,
    };
    const mobileMenuFull: BoxRect = {
      left: 20,
      top: 246,
      right: 370,
      bottom: 296,
      width: 350,
      height: 50,
    };
    const bookExcerptCentered: BoxRect = {
      left: 145,
      top: 332,
      right: 245,
      bottom: 368,
      width: 100,
      height: 36,
    };
    const narrowPos = computeNonConflictingFloatPos({
      firstRect: fullWidthSel,
      lastRect: fullWidthSel,
      btnWidth: 92,
      btnHeight: 30,
      viewportWidth: 390,
      viewportHeight: 844,
      obstacleRects: [bookExcerptCentered],
    });
    const narrowBox: BoxRect = {
      left: narrowPos.left,
      top: narrowPos.top,
      right: narrowPos.left + 92,
      bottom: narrowPos.top + 30,
      width: 92,
      height: 30,
    };
    expect(rectsOverlap(narrowBox, mobileMenuFull, 2)).toBe(false);
    expect(rectsOverlap(narrowBox, bookExcerptCentered, 4)).toBe(false);
  });

  it('defaults selectDraw.contextScope to follow_global and normalizes all 3 scopes', () => {
    expect(selectDrawDefaults().showOrb).toBe(false);
    expect(normalizeSelectDraw({ showOrb: true }).showOrb).toBe(true);
    expect(normalizeSelectDraw({ showOrb: false }).showOrb).toBe(false);
    expect(selectDrawDefaults().contextScope).toBe('follow_global');
    expect(normalizeSelectDraw({}).contextScope).toBe('follow_global');
    expect(normalizeSelectDraw({ contextScope: 'current_floor' }).contextScope).toBe('current_floor');
    expect(normalizeSelectDraw({ contextScope: 'selection_only' }).contextScope).toBe('selection_only');
    expect(normalizeSelectDraw({ contextScope: 'invalid' }).contextScope).toBe('follow_global');
  });

  it('skips upstream baibai-git manifest check while supporting user GitHub fork manifest checks', () => {
    expect(resolveRemoteManifestUrl('https://github.com/baibai-git/ST-BaiBai-Image')).toBe('');
    expect(resolveRemoteManifestUrl('https://github.com/my-account/ST-BaiBai-Image-Director')).toBe(
      'https://raw.githubusercontent.com/my-account/ST-BaiBai-Image-Director/main/manifest.json',
    );
  });
});
