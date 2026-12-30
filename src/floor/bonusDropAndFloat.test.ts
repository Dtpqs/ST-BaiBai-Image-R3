import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeBonusSettings } from '@/autoTag/bonusPresets';
import { buildDetachedBonusRewriteNote } from '@/autoTag/slotPlan';
import {
  clearAutoGenerateFlags,
  consumeAutoGenerate,
  hasPendingAutoGenerateForFloor,
  markForAutoGenerate,
} from '@/floor/autoGenerate';
import { waitForFloorPriorityEnqueue } from '@/floor/bonusDropRunner';
import {
  addBonusDrop,
  appendVersionToDrop,
  buildDropCompareEntries,
  currentChatBonusDrops,
  normalizeBonusInbox,
  openAllUnopenedBonusDrops,
  reloadBonusDropsForCurrentChat,
  resolveDropVersions,
  unopenedBonusDrops,
  type BonusDropItem,
} from '@/floor/bonusDropStore';
import { beginPropPlan, clearAllPropPlans, endPropPlan } from '@/floor/propPlanState';
import { pickBestVisibleFloor } from '@/floor/floorLocator';
import {
  clampFloatingPos,
  computeQuickPanelPosition,
  resolveSnapAfterDrag,
} from '@/floor/floatingLayout';
import {
  BUILTIN_APPEARANCE_THEMES,
  QUEUE_BAR_IDLE_MODES,
} from '@/state/appearanceThemes';
import { normalizeAppearanceSettings } from '@/state/settings';

function makeDrop(idx: number, opened: boolean): BonusDropItem {
  return {
    id: `drop_${idx}`,
    chatId: 'chat_1',
    floor: idx,
    swipeId: 0,
    path: `user/images/柏宝绘_测试/bbi_drop_${idx}.jpg`,
    rawPath: `/user/images/柏宝绘_测试/bbi_drop_${idx}.jpg`,
    tag: `<bbi_image>1girl, scene_${idx}<size>portrait</size><bonus>{"presetId":"p_${idx}","title":"特典${idx}","category":"editorial"}</bonus></bbi_image>`,
    bonus: { presetId: `p_${idx}`, title: `特典${idx}`, category: 'editorial' },
    seed: idx,
    createdAt: 1000 + idx,
    opened,
    character: '测试',
  };
}

describe('R2/R3/R4 悬浮球三页签、禁止贴边、楼层视口精准跟读与盲盒掉落版本对比', () => {
  it('clampFloatingPos 强制避开顶栏与底部输入框，禁止贴边时自动迁出全显', () => {
    const topClamped = clampFloatingPos({ dock: 'none', x: 100, y: 4 }, 64, 64, 1280, 800, true);
    expect(topClamped.y).toBe(50);

    const botClamped = clampFloatingPos({ dock: 'none', x: 100, y: 780 }, 64, 64, 1280, 800, true);
    expect(botClamped.y).toBe(800 - 64 - 72);

    const undocked = clampFloatingPos({ dock: 'right', x: 0, y: 200 }, 64, 64, 1280, 800, false);
    expect(undocked.dock).toBe('none');
    expect(undocked.x).toBe(1280 - 64 - 10);
  });

  it('resolveSnapAfterDrag 允许贴边时靠边吸附，禁止贴边时永不吸附', () => {
    const snapped = resolveSnapAfterDrag(18, 220, 64, 64, 1280, 800, true);
    expect(snapped.dock).toBe('left');

    const forbidden = resolveSnapAfterDrag(18, 220, 64, 64, 1280, 800, false);
    expect(forbidden.dock).toBe('none');
    expect(forbidden.x).toBe(18);
  });

  it('computeQuickPanelPosition 在手机窄屏自动居中、宽屏贴靠不溢出且上下避让挂件', () => {
    const mob = computeQuickPanelPosition(
      { left: 320, top: 60, right: 382, bottom: 120, width: 62, height: 60 },
      390,
      844,
    );
    expect(mob.left).toBe(Math.round((390 - mob.width) / 2));
    expect(mob.left).toBeGreaterThanOrEqual(10);
    expect(mob.left + mob.width).toBeLessThanOrEqual(380);
    expect(mob.opensUp).toBe(false);
    expect(mob.top).toBeGreaterThanOrEqual(130);

    const deskUp = computeQuickPanelPosition(
      { left: 1200, top: 680, right: 1264, bottom: 740, width: 64, height: 60 },
      1280,
      800,
    );
    expect(deskUp.opensUp).toBe(true);
    expect(deskUp.left + deskUp.width).toBeLessThanOrEqual(1270);
    expect(deskUp.top + deskUp.maxHeight).toBeLessThanOrEqual(670);
  });

  it('pickBestVisibleFloor 按 #chat 真实可见边界精准识别旧楼层，不被底部输入框外的最新楼抢占', () => {
    // 模拟 #chat 可视区域为 y=50..680，底部输入框在 y=680..800：
    // 第 1 楼正好在屏幕中央（y=120..520），第 9 楼藏在输入框下面（y=700..1100）
    const pickedOld = pickBestVisibleFloor(
      [1, 3, 5, 9],
      [
        { floor: 1, top: 120, bottom: 520 },
        { floor: 3, top: 530, bottom: 690 },
        { floor: 9, top: 700, bottom: 1100 },
      ],
      680,
      50,
    );
    expect(pickedOld).toBe(1);

    // 超长旧楼完整占满整个可视区时直接命中该楼
    const pickedLong = pickBestVisibleFloor(
      [1, 3, 5],
      [
        { floor: 1, top: -900, bottom: -100 },
        { floor: 3, top: 10, bottom: 1400 },
        { floor: 5, top: 1420, bottom: 1800 },
      ],
      680,
      50,
    );
    expect(pickedLong).toBe(3);
  });

  it('方案 A 收件箱：未拆永不设上限（25 份全部保留），新楼掉落自动顶替旧楼已拆，同楼已拆完整保留不顶替', () => {
    const mixed: BonusDropItem[] = [
      ...Array.from({ length: 25 }, (_, i) => makeDrop(i + 1, false)),
      makeDrop(901, true),
      makeDrop(902, true),
    ];
    const inbox = normalizeBonusInbox(mixed);
    expect(inbox).toHaveLength(25);
    expect(inbox.every(i => !i.opened)).toBe(true);
    const allOpened = [makeDrop(1, true), makeDrop(2, true), makeDrop(3, true)];
    expect(normalizeBonusInbox(allOpened)).toHaveLength(3);

    // 同一楼层（第 5 楼）提前拆了第 1 张，后续第 2 张进来时不顶掉第 1 张，同时顶掉旧楼（第 3 楼）已拆项
    const f5Opened: BonusDropItem = { ...makeDrop(101, true), floor: 5, createdAt: 2001 };
    const f5NewUnopened: BonusDropItem = { ...makeDrop(102, false), floor: 5, createdAt: 2002 };
    const f3OldOpened: BonusDropItem = { ...makeDrop(100, true), floor: 3, createdAt: 1990 };
    const sameFloorInbox = normalizeBonusInbox([f5NewUnopened, f5Opened, f3OldOpened]);
    expect(sameFloorInbox.map(i => i.id)).toEqual(['drop_102', 'drop_101']);

    // 模拟真实同楼提前拆第 1 张 -> 同楼第 2 张进袋 -> 再次开盒聚焦第 2 张且保留同楼两张 -> 新楼第 6 楼到来顶掉第 5 楼
    const origWin = (globalThis as Record<string, unknown>).window;
    const chatMetadata: Record<string, unknown> = {};
    (globalThis as Record<string, unknown>).window = {
      SillyTavern: {
        getContext: () => ({
          getCurrentChatId: () => 'chat_same_floor_test',
          chatMetadata,
          saveMetadataDebounced: () => {},
        }),
      },
    };
    try {
      reloadBonusDropsForCurrentChat();
      addBonusDrop({
        id: 'f5_a',
        chatId: 'chat_same_floor_test',
        floor: 5,
        swipeId: 0,
        rawPath: '/user/images/柏宝绘_测试/f5_a.jpg',
        tag: makeDrop(1, false).tag,
        bonus: makeDrop(1, false).bonus,
        seed: 1,
        createdAt: 3001,
        character: '测试',
      });
      // 提前拆开第 1 张
      const firstOpen = openAllUnopenedBonusDrops();
      expect(firstOpen.map(i => i.id)).toEqual(['f5_a']);
      expect(unopenedBonusDrops.value).toHaveLength(0);

      // 同楼第 2 张画好进袋：第 1 张不被顶替，未拆计数仅算第 2 张
      addBonusDrop({
        id: 'f5_b',
        chatId: 'chat_same_floor_test',
        floor: 5,
        swipeId: 0,
        rawPath: '/user/images/柏宝绘_测试/f5_b.jpg',
        tag: makeDrop(2, false).tag,
        bonus: makeDrop(2, false).bonus,
        seed: 2,
        createdAt: 3002,
        character: '测试',
      });
      expect(unopenedBonusDrops.value.map(i => i.id)).toEqual(['f5_b']);
      expect(currentChatBonusDrops.value.map(i => i.id)).toEqual(['f5_b', 'f5_a']);

      // 再拆一次：只返回刚新拆的 f5_b（供舞台聚焦新图），同时同楼 f5_b 与 f5_a 全部保留
      const secondOpen = openAllUnopenedBonusDrops();
      expect(secondOpen.map(i => i.id)).toEqual(['f5_b']);
      expect(currentChatBonusDrops.value.map(i => i.id)).toEqual(['f5_b', 'f5_a']);
      expect(currentChatBonusDrops.value.every(i => i.opened)).toBe(true);

      // 推进到第 6 楼出新掉落：第 5 楼旧已拆自动退场
      addBonusDrop({
        id: 'f6_a',
        chatId: 'chat_same_floor_test',
        floor: 6,
        swipeId: 0,
        rawPath: '/user/images/柏宝绘_测试/f6_a.jpg',
        tag: makeDrop(3, false).tag,
        bonus: makeDrop(3, false).bonus,
        seed: 3,
        createdAt: 3003,
        character: '测试',
      });
      expect(currentChatBonusDrops.value.map(i => i.id)).toEqual(['f6_a']);
    } finally {
      if (origWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = origWin;
    }
  });

  it('掉落特典版本历史：改词重绘追加新版本不覆盖旧图，buildDropCompareEntries 准确区分当前词与旧词', () => {
    const base = makeDrop(1, true);
    expect(resolveDropVersions(base)).toHaveLength(1);

    const newTag =
      '<bbi_image>1girl, snowfall, moonlight<size>portrait</size><bonus>{"presetId":"p_1","title":"特典1","category":"editorial"}</bonus></bbi_image>';
    const updated = appendVersionToDrop(
      base,
      {
        generationId: 'ver_2',
        rawPath: '/user/images/柏宝绘_测试/bbi_drop_1_v2.jpg',
        prompt: newTag,
        seed: 2026,
        createdAt: 2000,
      },
      { tag: newTag },
    );

    const versions = resolveDropVersions(updated);
    expect(versions).toHaveLength(2);
    expect(updated.activeGenId).toBe('ver_2');
    expect(updated.path).toBe('user/images/柏宝绘_测试/bbi_drop_1_v2.jpg');

    const compareEntries = buildDropCompareEntries(updated);
    expect(compareEntries).toHaveLength(2);
    // 最新版本在前且标记为当前词，老版本标记为旧词供并排对比与恢复
    expect(compareEntries[0].entry.generationId).toBe('ver_2');
    expect(compareEntries[0].isCurrentVersion).toBe(true);
    expect(compareEntries[1].isCurrentVersion).toBe(false);
  });

  it('buildDetachedBonusRewriteNote 守护特典主题、落实修改指令且绝不退化为正文导演模式', () => {
    const origTag =
      '<bbi_image>1girl, winter coat, polaroid<size>portrait</size><bonus>{"presetId":"bn_winter","title":"冬日恋歌","category":"editorial"}</bonus></bbi_image>';
    const note = buildDetachedBonusRewriteNote({
      origTag,
      userInstruction: '改成仰角微风吹起长发',
      bonusThemePrompt: '胶片拍立得颗粒感、暖黄街灯',
    });
    expect(note).toContain('画集特典盲盒「冬日恋歌」');
    expect(note).toContain('胶片拍立得颗粒感、暖黄街灯');
    expect(note).toContain('改成仰角微风吹起长发');
    expect(note).toContain('不要退化成普通正文插图');
    expect(note).toContain('images 数组必须恰好返回 1 项');
  });

  it('默认配置与选项文案：盲盒默认文后、挂件默认开启且仅出图显示、极简名称均对齐预期', () => {
    expect(normalizeBonusSettings(undefined).displayMode).toBe('floor');
    expect(normalizeBonusSettings({ displayMode: 'drop' }).displayMode).toBe('drop');
    const defaultAppear = normalizeAppearanceSettings(undefined);
    expect(defaultAppear.queueBarEnabled).toBe(true);
    expect(defaultAppear.queueBarIdleMode).toBe('auto_hide');
    expect(defaultAppear.queueBarAutoDock).toBe(true);
    expect(normalizeAppearanceSettings({ queueBarAutoDock: false }).queueBarAutoDock).toBe(false);
    expect(QUEUE_BAR_IDLE_MODES.map(m => m.label)).toEqual(['仅出图时显示', '常驻完整功能']);
    expect(BUILTIN_APPEARANCE_THEMES.find(t => t.id === 'default')?.name).toBe('极简');
  });

  it('R4/R5 源码结构防回归：主面板底栏、文后|掉落快切、极简纯图标贴边、40px小礼盒左上角数字、贴身拆盒相框', () => {
    const settingsSrc = readFileSync(resolve(process.cwd(), 'src/pages/settings/index.vue'), 'utf8');
    expect(settingsSrc).toContain('title="悬浮球与划线功能"');
    expect(settingsSrc).not.toContain('title="划线生图与修改"');
    expect(settingsSrc).toContain('挂件内容与显示方式');
    expect(settingsSrc).toContain('主悬浮球');
    expect(settingsSrc).toContain('快捷挂件');
    expect(settingsSrc).toContain('划线生图');
    expect(settingsSrc).toContain('盲盒生成位置');
    expect(settingsSrc).not.toContain('盲盒展示形态');

    const qbarSrc = readFileSync(resolve(process.cwd(), 'src/components/QueueFloatBar.vue'), 'utf8');
    expect(qbarSrc).toContain('class="bbi-qbar-anchor"');
    expect(qbarSrc).toContain('bbi-qbar-gift-orb');
    expect(qbarSrc).toContain('width: 40px;');
    expect(qbarSrc).toContain('left: -4px;');
    expect(qbarSrc).toContain('translateX(62%)');
    expect(qbarSrc).toContain('width: 34px;');
    expect(qbarSrc).not.toContain('bbi-qbar-idle-label');
    expect(qbarSrc).toContain('点击开启盲盒');
    expect(qbarSrc).not.toContain('3D 盲盒');
    expect(qbarSrc).toContain('生成本楼 tag');
    expect(qbarSrc).toContain('若已有则会重新生成（旧图在图库内）');
    expect(qbarSrc).toContain('setBonusDisplayMode');
    expect(qbarSrc).toContain('<span>主面板</span>');
    expect(qbarSrc).toContain('manualFloorLocked');
    expect(qbarSrc).toContain('attachScrollFollow');
    expect(qbarSrc).toContain('stampAlbumState.connected');
    expect(qbarSrc).toContain('openRegisteredStampAlbum');

    const stageSrc = readFileSync(resolve(process.cwd(), 'src/floor/BonusDropStageModal.vue'), 'utf8');
    expect(stageSrc).toContain('openAllUnopenedBonusDrops');
    expect(stageSrc).toContain('rewriteBonusDropTagDraft');
    expect(stageSrc).toContain('openDetachedSlotCompare');
    expect(stageSrc).toContain('width: fit-content;');
    expect(stageSrc).toContain('class="bbi-figure__actions"');
    expect(stageSrc).toContain('class="bbi-figure__pager"');
    expect(stageSrc).not.toContain('bbi-bds-toolbar');
    expect(stageSrc).not.toContain('清理已拆');

    const bridgeSrc = readFileSync(resolve(process.cwd(), 'src/public/stampAlbumBridge.ts'), 'utf8');
    expect(bridgeSrc).toContain('listCurrentChatDropEntries');
  });

  it('R8 掉落盲盒礼让顺序：同楼正文图与剧情道具卡先水合入队，掉落盲盒压轴入队', async () => {
    clearAutoGenerateFlags();
    clearAllPropPlans();

    const timeline: string[] = [];
    beginPropPlan('chat_order', 5, 0);
    markForAutoGenerate('chat_order', 5, 0, 0);
    markForAutoGenerate('chat_order', 5, 0, 1);
    expect(hasPendingAutoGenerateForFloor('chat_order', 5, 0)).toBe(true);

    const dropWait = waitForFloorPriorityEnqueue('chat_order', 5, 0, {
      maxPropWaitMs: 2000,
      maxFlagWaitMs: 2000,
      settleDelayMs: 20,
    }).then(() => {
      timeline.push('dropEnqueued');
    });

    await new Promise(r => setTimeout(r, 60));
    expect(timeline).toEqual([]);

    endPropPlan('chat_order', 5, 0);
    timeline.push('propPlanDone');
    await new Promise(r => setTimeout(r, 40));
    expect(timeline).toEqual(['propPlanDone']);

    consumeAutoGenerate('chat_order', 5, 0, 0);
    expect(hasPendingAutoGenerateForFloor('chat_order', 5, 0)).toBe(true);
    consumeAutoGenerate('chat_order', 5, 0, 1);
    expect(hasPendingAutoGenerateForFloor('chat_order', 5, 0)).toBe(false);
    timeline.push('floorCardsEnqueued');

    await dropWait;
    expect(timeline).toEqual(['propPlanDone', 'floorCardsEnqueued', 'dropEnqueued']);
  });
});
