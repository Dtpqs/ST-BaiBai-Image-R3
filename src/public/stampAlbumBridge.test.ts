import { beforeEach, describe, expect, it, vi } from 'vitest';

const openBonusDrawModalMock = vi.fn();
const sendToStudioMock = vi.fn();
const deleteImageFileOnlyMock = vi.fn();
const saveImageResultMock = vi.fn();
const hydrateMessageMock = vi.fn();

const mockContext: {
  name2: string;
  getCurrentChatId: () => string;
  chat: Array<{
    name?: string;
    is_user?: boolean;
    is_system?: boolean;
    mes?: string;
    extra?: Record<string, unknown>;
  }>;
} = {
  name2: '雪鸮',
  getCurrentChatId: () => 'chat-winter-009',
  chat: [
    { name: '你', is_user: true, mes: '你好' },
    {
      name: '雪鸮',
      is_user: false,
      mes: '窗外下雪了',
      extra: {
        bbiImage: {
          '0': {
            abc123: [
              {
                generationId: 'g1',
                path: '/user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png',
                prompt:
                  '<bbi_image><bonus>{"presetId":"winter_love_song","title":"冬日恋歌","category":"editorial","cast":["雪鸮"],"note":"雪落肩头"}</bonus>1girl, snow</bbi_image>',
                seed: 42,
                status: 'ready',
                createdAt: 1700000001000,
                slotSeq: 0,
              },
              {
                generationId: 'g2',
                path: '/user/images/柏宝绘_雪鸮/bbi_a_0_normal-g2.png',
                prompt: '<bbi_image>1girl, indoor</bbi_image>',
                seed: 7,
                status: 'ready',
                createdAt: 1700000002000,
                slotSeq: 1,
              },
            ],
          },
        },
      },
    },
  ],
};

vi.mock('@/st/context', () => ({
  getContext: () => mockContext,
}));

vi.mock('@/floor/bonusDraw', () => ({
  openBonusDrawModal: (...args: unknown[]) => openBonusDrawModalMock(...args),
}));

vi.mock('@/state/studioBridge', () => ({
  sendToStudio: (...args: unknown[]) => sendToStudioMock(...args),
}));

vi.mock('@/floor/storage', async importOriginal => {
  const actual = await importOriginal<typeof import('@/floor/storage')>();
  return {
    ...actual,
    deleteImageFileOnly: (...args: unknown[]) => deleteImageFileOnlyMock(...args),
    saveImageResult: (...args: unknown[]) => saveImageResultMock(...args),
  };
});

vi.mock('@/floor/hydrate', () => ({
  hydrateMessage: (...args: unknown[]) => hydrateMessageMock(...args),
}));

vi.stubGlobal('window', new EventTarget());

const {
  WINTER_SNOW_BONUS_BRIDGE_VERSION,
  WINTER_SNOW_BONUS_GENERATED_EVENT,
  WINTER_SNOW_BONUS_IMAGES_DELETED_EVENT,
  WINTER_SNOW_BONUS_LIBRARY_CHANGED_EVENT,
  WINTER_SNOW_BONUS_READY_EVENT,
  isStampAlbumConnected,
  notifyBonusImageGenerated,
  notifyBonusImagesDeleted,
  openRegisteredStampAlbum,
  registerWinterSnowBonusBridge,
  resetStampAlbumBridgeForTest,
  stampAlbumState,
} = await import('@/public/stampAlbumBridge');
const { markImageMissing, resetMissingImages } = await import('@/floor/missingImages');
const { writeStudioImageBackToFloor } = await import('@/pages/studio/studioHelpers');
const { ensureBonusSettings } = await import('@/state/settings');

function bridge() {
  return (
    globalThis as typeof globalThis & {
      STBaiBaiWinterSnowBonus?: import('@/public/stampAlbumBridge').STBaiBaiWinterSnowBonusBridge;
    }
  ).STBaiBaiWinterSnowBonus!;
}

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetStampAlbumBridgeForTest();
  resetMissingImages();
  openBonusDrawModalMock.mockReset();
  sendToStudioMock.mockReset();
  deleteImageFileOnlyMock.mockReset();
  saveImageResultMock.mockReset();
  hydrateMessageMock.mockReset();
});

describe('registerWinterSnowBonusBridge', () => {
  it('mounts frozen global bridge and emits ready event', () => {
    const readySpy = vi.fn();
    window.addEventListener(WINTER_SNOW_BONUS_READY_EVENT, readySpy);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    registerWinterSnowBonusBridge();

    expect(bridge()).toBeDefined();
    expect(bridge().bridgeVersion).toBe(WINTER_SNOW_BONUS_BRIDGE_VERSION);
    expect(bridge().edition).toBe('winter-snow');
    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(() => {
      (bridge() as unknown as Record<string, unknown>).edition = 'other';
    }).toThrow();
  });

  it('exposes deep-cloned bonus library snapshot (categories & presets)', () => {
    const snap = bridge().getBonusLibrary();
    expect(snap.categories.length).toBeGreaterThanOrEqual(4);
    expect(snap.presets.length).toBeGreaterThanOrEqual(32);

    const firstPresetName = snap.presets[0].name;
    snap.presets[0].name = '篡改测试';
    expect(bridge().getBonusLibrary().presets[0].name).toBe(firstPresetName);
  });

  it('scans only bonus entries from current chat memory without network', () => {
    const entries = bridge().getCurrentChatBonusEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      path: 'user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png',
      character: '雪鸮',
      floor: 1,
      swipeId: 0,
      seed: 42,
      bonus: {
        presetId: 'winter_love_song',
        title: '冬日恋歌',
        category: 'editorial',
      },
    });
  });

  it('plan A: returns false when album is disconnected, true and notifies when registered', () => {
    expect(isStampAlbumConnected()).toBe(false);
    expect(stampAlbumState.connected).toBe(false);

    const generatedWindowSpy = vi.fn();
    window.addEventListener(WINTER_SNOW_BONUS_GENERATED_EVENT, generatedWindowSpy);

    const handledBefore = notifyBonusImageGenerated({
      rawPath: '/user/images/柏宝绘_雪鸮/bbi_1.png',
      character: '雪鸮',
      chatId: 'chat-winter-009',
      floor: 1,
      swipeId: 0,
      bonus: { presetId: 'winter_love_song', title: '冬日恋歌', category: 'editorial' },
      prompt: '<bbi_image><bonus>{"presetId":"winter_love_song","title":"冬日恋歌","category":"editorial"}</bonus>snow</bbi_image>',
      seed: 100,
      createdAt: 1700000003000,
      autoCollect: true,
    });
    expect(handledBefore).toBe(false);
    expect(generatedWindowSpy).toHaveBeenCalledTimes(1);

    const openSpy = vi.fn();
    const onGenSpy = vi.fn();
    let unlocked = 3;
    const unregister = bridge().registerAlbum({
      id: 'st-bonus-stamp-album',
      name: '特典集邮册',
      version: '0.1.0',
      open: openSpy,
      onBonusGenerated: event => {
        onGenSpy(event);
        unlocked += 1;
      },
      getBadgeSummary: () => ({ unlockedCount: unlocked, totalCount: 32, totalImages: unlocked }),
    });

    expect(isStampAlbumConnected()).toBe(true);
    expect(stampAlbumState.connected).toBe(true);
    expect(stampAlbumState.name).toBe('特典集邮册');
    expect(stampAlbumState.badge).toEqual({ unlockedCount: 3, totalCount: 32, totalImages: 3 });

    expect(openRegisteredStampAlbum({ character: '雪鸮' })).toBe(true);
    expect(openSpy).toHaveBeenCalledWith({ character: '雪鸮' });

    const handledAfter = notifyBonusImageGenerated({
      rawPath: '/user/images/柏宝绘_雪鸮/bbi_2.png',
      character: '雪鸮',
      chatId: 'chat-winter-009',
      floor: 1,
      swipeId: 0,
      bonus: { presetId: 'retro_romance', title: '复古浪漫', category: 'editorial' },
      prompt: '<bbi_image><bonus>{"presetId":"retro_romance","title":"复古浪漫","category":"editorial"}</bonus>film</bbi_image>',
      seed: 200,
      createdAt: 1700000004000,
      autoCollect: true,
    });
    expect(handledAfter).toBe(true);
    expect(onGenSpy).toHaveBeenCalledTimes(1);
    expect(stampAlbumState.badge?.unlockedCount).toBe(4);

    unregister();
    expect(isStampAlbumConnected()).toBe(false);
    expect(stampAlbumState.connected).toBe(false);
    expect(stampAlbumState.badge).toBeNull();
  });

  it('coalesces bonus library mutations and notifies subscribers', async () => {
    const subSpy = vi.fn();
    const winSpy = vi.fn();
    const off = bridge().subscribeLibraryChange(subSpy);
    window.addEventListener(WINTER_SNOW_BONUS_LIBRARY_CHANGED_EVENT, winSpy);

    const cfg = ensureBonusSettings();
    cfg.customPresets.push({
      id: 'custom_stamp_test',
      name: '测试邮票词条',
      category: 'editorial',
      restyleOutfit: false,
      orientation: 'auto',
      enabled: true,
      prompt: 'vintage stamp',
      builtin: false,
    });
    await settle();

    expect(subSpy).toHaveBeenCalledTimes(1);
    expect(winSpy).toHaveBeenCalledTimes(1);
    const snap = subSpy.mock.calls[0][0] as import('@/public/stampAlbumBridge').PublicBonusLibrarySnapshot;
    expect(snap.presets.some(p => p.id === 'custom_stamp_test')).toBe(true);

    off();
    cfg.customPresets = cfg.customPresets.filter(p => p.id !== 'custom_stamp_test');
    await settle();
  });

  it('opens bonus draw modal on latest AI floor with preselected presetId', () => {
    const ok = bridge().openBonusDraw({ presetId: 'winter_love_song' });
    expect(ok).toBe(true);
    expect(openBonusDrawModalMock).toHaveBeenCalledWith(1, { initialPresetId: 'winter_love_song' });
  });

  it('skips missing 404 bonus images in current chat scan and notifies album safely on deletion', () => {
    // 1) 未安装集邮册时调用删除通知绝不报错
    const winDelSpy = vi.fn();
    window.addEventListener(WINTER_SNOW_BONUS_IMAGES_DELETED_EVENT, winDelSpy);
    expect(() =>
      notifyBonusImagesDeleted([
        '/user/images/%E6%9F%8F%E5%AE%9D%E7%BB%98_%E9%9B%AA%E9%B8%AE/bbi_a_0_abc-g1.png',
        'user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png',
      ]),
    ).not.toThrow();
    expect(winDelSpy).toHaveBeenCalledTimes(1);

    // 2) 安装集邮册后能实时收到归一化去重后的删除列表并刷新角标
    const onDelSpy = vi.fn();
    const subDelSpy = vi.fn();
    let unlocked = 2;
    const offSub = bridge().subscribeImagesDeleted(subDelSpy);
    const unregister = bridge().registerAlbum({
      id: 'st-bonus-stamp-album',
      name: '特典集邮册',
      open: () => {},
      onImagesDeleted: event => {
        onDelSpy(event);
        unlocked = Math.max(0, unlocked - event.paths.length);
      },
      getBadgeSummary: () => ({ unlockedCount: unlocked, totalCount: 32 }),
    });

    notifyBonusImagesDeleted(['/user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png']);
    expect(onDelSpy).toHaveBeenCalledTimes(1);
    expect(onDelSpy.mock.calls[0][0].paths).toEqual(['user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png']);
    expect(subDelSpy).toHaveBeenCalledTimes(1);
    expect(stampAlbumState.badge?.unlockedCount).toBe(1);

    offSub();
    unregister();

    // 3) 图库删图标记 missing 后，当前聊天扫描自动跳过破指针
    expect(bridge().getCurrentChatBonusEntries()).toHaveLength(1);
    markImageMissing('/user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png');
    expect(bridge().getCurrentChatBonusEntries()).toHaveLength(0);
  });

  it('hands off album images to Studio and deletes user/images files cleanly via bridge', async () => {
    // 1) 非当前聊天图片 -> gallery 模式并携带中文编码 URL 与角色名
    const okGallery = bridge().openInStudio({
      path: 'user/images/柏宝绘_雪鸮/bbi_other-x1.png',
      character: '雪鸮',
    });
    expect(okGallery).toBe(true);
    expect(sendToStudioMock).toHaveBeenCalledTimes(1);
    expect(sendToStudioMock.mock.calls[0][0]).toMatchObject({
      mode: 'img2img',
      sourceHint: 'gallery',
      imageKey: 'user/images/柏宝绘_雪鸮/bbi_other-x1.png',
      baseImageUrl: '/user/images/%E6%9F%8F%E5%AE%9D%E7%BB%98_%E9%9B%AA%E9%B8%AE/bbi_other-x1.png',
      linkedCharName: '雪鸮',
    });

    // 2) deleteImageFile：user/images/ 删除磁盘文件并标记 missing；user/files/ 历史图不删原文件
    deleteImageFileOnlyMock.mockResolvedValue(undefined);
    const delUserImg = await bridge().deleteImageFile('/user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png');
    expect(delUserImg).toEqual({
      deletedFile: true,
      normalizedPath: 'user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png',
    });
    expect(deleteImageFileOnlyMock).toHaveBeenCalledWith('user/images/柏宝绘_雪鸮/bbi_a_0_abc-g1.png');
    expect(bridge().getCurrentChatBonusEntries()).toHaveLength(0);

    deleteImageFileOnlyMock.mockClear();
    const delLegacy = await bridge().deleteImageFile('user/files/old_history.png');
    expect(delLegacy).toEqual({
      deletedFile: false,
      normalizedPath: 'user/files/old_history.png',
    });
    expect(deleteImageFileOnlyMock).not.toHaveBeenCalled();
  });

  it('notifies connected album immediately when Studio backfills a bonus floor slot (and ignores normal story slots)', async () => {
    const bonusTag =
      '<bbi_image><bonus>{"presetId":"winter_love_song","title":"冬日恋歌","category":"editorial"}</bonus>1girl, snow</bbi_image>';
    const storyTag = '<bbi_image>1girl, indoor</bbi_image>';
    const prevMes = mockContext.chat[1].mes;
    mockContext.chat[1].mes = `窗外下雪了\n${bonusTag}\n${storyTag}`;

    const onGenSpy = vi.fn();
    const unregister = bridge().registerAlbum({
      id: 'st-bonus-stamp-album',
      name: '特典集邮册',
      open: () => {},
      onBonusGenerated: onGenSpy,
    });

    try {
      // 1) 回填盲盒槽位（slot 0）-> 立即实时推给集邮册
      saveImageResultMock.mockResolvedValueOnce({
        path: '/user/images/柏宝绘_雪鸮/bbi_backfill_bonus.png',
        createdAt: 1700000999000,
      });
      const bonusPath = await writeStudioImageBackToFloor(
        { chatId: mockContext.getCurrentChatId(), floor: 1, slot: 0, swipe: 0 },
        'data:image/png;base64,AAAA',
        777,
      );
      expect(bonusPath).toBe('/user/images/柏宝绘_雪鸮/bbi_backfill_bonus.png');
      expect(onGenSpy).toHaveBeenCalledTimes(1);
      expect(onGenSpy.mock.calls[0][0]).toMatchObject({
        path: 'user/images/柏宝绘_雪鸮/bbi_backfill_bonus.png',
        character: '雪鸮',
        floor: 1,
        seed: 777,
        bonus: { presetId: 'winter_love_song', title: '冬日恋歌' },
      });

      // 2) 回填普通正文槽位（slot 1）-> 绝不触发集邮册收录
      saveImageResultMock.mockResolvedValueOnce({
        path: '/user/images/柏宝绘_雪鸮/bbi_backfill_story.png',
        createdAt: 1700000999500,
      });
      await writeStudioImageBackToFloor(
        { chatId: mockContext.getCurrentChatId(), floor: 1, slot: 1, swipe: 0 },
        'data:image/png;base64,BBBB',
        888,
      );
      expect(onGenSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
      mockContext.chat[1].mes = prevMes;
    }
  });
});
