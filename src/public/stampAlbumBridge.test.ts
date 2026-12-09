import { beforeEach, describe, expect, it, vi } from 'vitest';

const openBonusDrawModalMock = vi.fn();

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

vi.stubGlobal('window', new EventTarget());

const {
  WINTER_SNOW_BONUS_BRIDGE_VERSION,
  WINTER_SNOW_BONUS_GENERATED_EVENT,
  WINTER_SNOW_BONUS_LIBRARY_CHANGED_EVENT,
  WINTER_SNOW_BONUS_READY_EVENT,
  isStampAlbumConnected,
  notifyBonusImageGenerated,
  openRegisteredStampAlbum,
  registerWinterSnowBonusBridge,
  resetStampAlbumBridgeForTest,
  stampAlbumState,
} = await import('@/public/stampAlbumBridge');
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
  openBonusDrawModalMock.mockReset();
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
});
