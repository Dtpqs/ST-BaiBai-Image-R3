import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSlotTaskNote } from '@/autoTag/slotPlan';
import {
  inspectFloorModules,
  loadClearFloorPrefs,
  pruneStoreForClearedModules,
  saveClearFloorPrefs,
  stripSelectedFloorTags,
} from '@/floor/clearFloor';
import { pickBestVisibleFloor } from '@/floor/floorLocator';
import type { BbiImageStore } from '@/floor/storage';
import { normalizeAppearanceSettings } from '@/state/settings';

const STORY_TAG = '<bbi_image>1girl, moonlight, balcony<size>portrait</size></bbi_image>';
const BONUS_TAG =
  '<bbi_image>1girl, polaroid photo, winter coat<size>portrait</size><bonus>{"presetId":"p1","title":"冬日恋歌","category":"editorial"}</bonus></bbi_image>';
const PROP_TAG =
  '<bbi_image>silver pocket watch, still life<size>square</size><prop>{"layout":"ticket","material":"kraft","edge":"clean","stampStyle":"none","title":"旧怀表","lines":[]}</prop></bbi_image>';
const LEGACY_PROP_PLACEHOLDER = '<bbi_prop>{"prop":"旧信笺","scene":"桌面特写"}</bbi_prop>';

function makeStore(): BbiImageStore {
  return {
    '0': {
      hash_story: [
        {
          generationId: 'g1',
          path: '/user/images/柏宝绘_测试/bbi_story_1.jpg',
          prompt: STORY_TAG,
          seed: 1,
          status: 'ready',
          createdAt: 100,
          slotSeq: 0,
        },
        {
          generationId: 'g2',
          path: '/user/images/柏宝绘_测试/bbi_story_fav.jpg',
          prompt: STORY_TAG,
          seed: 2,
          status: 'ready',
          createdAt: 101,
          slotSeq: 0,
        },
      ],
      hash_bonus: [
        {
          generationId: 'g3',
          path: '/user/images/柏宝绘_测试/bbi_bonus_1.jpg',
          prompt: BONUS_TAG,
          seed: 3,
          status: 'ready',
          createdAt: 102,
          slotSeq: 1,
        },
      ],
      hash_prop: [
        {
          generationId: 'g4',
          path: '/user/images/柏宝绘_测试/bbi_prop_1.jpg',
          prompt: PROP_TAG,
          seed: 4,
          status: 'ready',
          createdAt: 103,
          slotSeq: 2,
        },
      ],
    },
    '1': {
      other_swipe: [
        {
          generationId: 'g9',
          path: '/user/images/柏宝绘_测试/bbi_other_swipe.jpg',
          prompt: STORY_TAG,
          seed: 9,
          status: 'ready',
          createdAt: 109,
          slotSeq: 0,
        },
      ],
    },
  };
}

describe('楼层一键清除模块、悬浮定位与本次体验版防回归', () => {
  it('inspectFloorModules 准确统计正文/盲盒/道具卡与存量占位卡及收藏状态', () => {
    const mes = `第一段正文。\n\n${STORY_TAG}\n\n第二段正文。\n${BONUS_TAG}\n${PROP_TAG}\n${LEGACY_PROP_PLACEHOLDER}`;
    const favs = new Set(['user/images/柏宝绘_测试/bbi_story_fav.jpg']);
    const summary = inspectFloorModules(mes, makeStore(), 0, p => favs.has(p));

    expect(summary.storyTagCount).toBe(1);
    expect(summary.bonusTagCount).toBe(1);
    expect(summary.propTagCount).toBe(2);
    expect(summary.totalTagCount).toBe(4);
    expect(summary.storyImages).toHaveLength(2);
    expect(summary.storyImages.filter(i => i.favorited)).toHaveLength(1);
    expect(summary.bonusImages).toHaveLength(1);
    expect(summary.propImages).toHaveLength(1);
    expect(summary.hasAnything).toBe(true);
  });

  it('stripSelectedFloorTags 按类部分清除不伤正文与第三方卡片，并正确计算剩余 slotSeq 重映射', () => {
    const mes = `<context>这是第三方美化外框里的正文。</context>\n${STORY_TAG}\n中间段落。\n${BONUS_TAG}\n${PROP_TAG}`;

    // 只清正文图，保留盲盒与道具卡
    const partial = stripSelectedFloorTags(mes, { story: true, bonus: false, prop: false });
    expect(partial.removedTagCount).toBe(1);
    expect(partial.removedSeqs).toEqual([0]);
    expect(partial.remainingTagCount).toBe(2);
    expect(partial.seqRemap.get(1)).toBe(0);
    expect(partial.seqRemap.get(2)).toBe(1);
    expect(partial.text).toContain('<context>这是第三方美化外框里的正文。</context>');
    expect(partial.text).toContain('中间段落。');
    expect(partial.text).not.toContain('moonlight, balcony');
    expect(partial.text).toContain('冬日恋歌');
    expect(partial.text).toContain('旧怀表');

    // extra.bbiImage 同步裁剪正文条目并顺移盲盒/道具 slotSeq，绝不动其他 swipe
    const pruned = pruneStoreForClearedModules(
      makeStore(),
      0,
      { story: true, bonus: false, prop: false },
      partial.seqKindsBefore,
      partial.seqRemap,
    );
    expect(pruned.removedEntries).toBe(2);
    expect(pruned.candidateFilePaths).toEqual([
      'user/images/柏宝绘_测试/bbi_story_1.jpg',
      'user/images/柏宝绘_测试/bbi_story_fav.jpg',
    ]);
    expect(pruned.nextStore['0']?.hash_story).toBeUndefined();
    expect(pruned.nextStore['0']?.hash_bonus?.[0]?.slotSeq).toBe(0);
    expect(pruned.nextStore['0']?.hash_prop?.[0]?.slotSeq).toBe(1);
    expect(pruned.nextStore['1']?.other_swipe).toHaveLength(1);
  });

  it('stripSelectedFloorTags 全清后同时清空当前 swipe 桶且正文完整保留', () => {
    const mes = `第一段。\n\n${STORY_TAG}\n${BONUS_TAG}\n${LEGACY_PROP_PLACEHOLDER}`;
    const full = stripSelectedFloorTags(mes, { story: true, bonus: true, prop: true });
    expect(full.removedTagCount).toBe(3);
    expect(full.text).toBe('第一段。');

    const pruned = pruneStoreForClearedModules(
      makeStore(),
      0,
      { story: true, bonus: true, prop: true },
      full.seqKindsBefore,
      full.seqRemap,
    );
    expect(pruned.nextStore['0']).toBeUndefined();
    expect(pruned.nextStore['1']?.other_swipe).toHaveLength(1);
    expect(pruned.candidateFilePaths).toHaveLength(4);
  });

  it('loadClearFloorPrefs 默认不勾选删图且默认跳过已收藏，saveClearFloorPrefs 可持久化记忆', () => {
    const mem = new Map<string, string>();
    const prevLS = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    try {
      expect(loadClearFloorPrefs()).toEqual({ deleteFiles: false, skipFavorites: true });
      saveClearFloorPrefs({ deleteFiles: true, skipFavorites: true });
      expect(loadClearFloorPrefs()).toEqual({ deleteFiles: true, skipFavorites: true });
      saveClearFloorPrefs({ deleteFiles: true, skipFavorites: false });
      expect(loadClearFloorPrefs()).toEqual({ deleteFiles: true, skipFavorites: false });
    } finally {
      (globalThis as Record<string, unknown>).localStorage = prevLS;
    }
  });

  it('pickBestVisibleFloor 优先定位当前视口占比最大的 AI 剧情楼并兜底最新楼', () => {
    expect(
      pickBestVisibleFloor(
        [1, 3, 5, 7],
        [
          { floor: 1, top: -500, bottom: -100 },
          { floor: 3, top: -50, bottom: 520 },
          { floor: 5, top: 530, bottom: 900 },
        ],
        800,
      ),
    ).toBe(3);

    // 全部在视口外时兜底最新 AI 剧情楼
    expect(
      pickBestVisibleFloor(
        [1, 3, 5],
        [{ floor: 1, top: -900, bottom: -600 }],
        800,
      ),
    ).toBe(5);
  });

  it('盲盒与剧情道具卡在 buildSlotTaskNote 中强制忽略任何临时导演模式切换，保持原主题守护', () => {
    const bonusNote = buildSlotTaskNote(
      `正文内容\n${BONUS_TAG}`,
      0,
      160,
      '换成特写光影',
      '漫画分镜',
      undefined,
      'polaroid vintage winter theme',
    );
    expect(bonusNote).toContain('画集特典盲盒「冬日恋歌」');
    expect(bonusNote).toContain('polaroid vintage winter theme');
    expect(bonusNote).not.toContain('本次已临时切换导演模式');

    const propNote = buildSlotTaskNote(`正文内容\n${PROP_TAG}`, 0, 160, '换暖光桌面', '嬷嬷专用');
    expect(propNote).toContain('剧情道具卡');
    expect(propNote).not.toContain('本次已临时切换导演模式');
  });

  it('normalizeAppearanceSettings 默认启用常驻快捷+状态合体模式并兼容旧配置', () => {
    expect(normalizeAppearanceSettings(undefined).queueBarIdleMode).toBe('auto_hide');
    expect(normalizeAppearanceSettings({ queueBarEnabled: true }).queueBarIdleMode).toBe('auto_hide');
    expect(normalizeAppearanceSettings({ queueBarIdleMode: 'quick' }).queueBarIdleMode).toBe('quick');
  });

  it('防回归源码守护：runner 参数快照、PromptEditor 禁用特殊槽位导演模式、编辑栏按钮保持不变', () => {
    const runnerSrc = readFileSync(resolve(process.cwd(), 'src/autoTag/runner.ts'), 'utf8');
    expect(runnerSrc).toContain(': { ...settings.autoTag };');
    expect(runnerSrc).toContain('const lockDirectorMode = isBonusSlot || isPropSlot;');

    const editorSrc = readFileSync(resolve(process.cwd(), 'src/floor/PromptEditor.vue'), 'utf8');
    expect(editorSrc).toContain('isSpecialModeLockedSlot');
    expect(editorSrc).toContain('supportsDirectorModes.value && !isSpecialModeLockedSlot.value');

    const actionSrc = readFileSync(resolve(process.cwd(), 'src/floor/actionButton.ts'), 'utf8');
    expect(actionSrc).not.toContain('openClearFloorModal');

    // 防无 swipes 单分支楼层误报 swipe-changed
    const clearSrc = readFileSync(resolve(process.cwd(), 'src/floor/clearFloor.ts'), 'utf8');
    expect(clearSrc).toContain('const expectedSwipeId = Array.isArray(message.swipes) ? swipeId : null;');
  });
});
