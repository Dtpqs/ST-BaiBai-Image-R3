import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WINTER_SNOW_BACKUP_FILE,
  WINTER_SNOW_BACKUP_URL,
  WINTER_SNOW_STORE_FILE,
  WINTER_SNOW_STORE_URL,
  hasLegacyWinterSnowFields,
} from '@/state/winterSnowStore';

const mocks = vi.hoisted(() => ({
  context: null as Record<string, any> | null,
}));

vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
}));

interface MockServerState {
  files: Map<string, string>;
  uploadCalls: Array<{ name: string; content: string }>;
  failUpload: boolean;
}

function createServerFetchMock(state: MockServerState) {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/files/upload') {
      if (state.failUpload) {
        return new Response('server error', { status: 500 });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
      const decoded = Buffer.from(body.data, 'base64').toString('utf8');
      state.files.set(`/user/files/${body.name}`, decoded);
      state.uploadCalls.push({ name: body.name, content: decoded });
      return new Response(JSON.stringify({ path: `/user/files/${body.name}` }), { status: 200 });
    }
    const baseUrl = url.split('?')[0];
    if (state.files.has(baseUrl)) {
      return new Response(state.files.get(baseUrl)!, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

function makeRichLegacyBaibaiImage() {
  return {
    enabled: true,
    defaultBackend: 'nai',
    nai: {
      endpoints: [{ id: 'nep_official', name: '官方', url: 'https://image.novelai.net', key: 'test-key-keep' }],
      artistPresets: [
        {
          id: 'ap_1',
          name: '冬雪水彩',
          prompt: 'watercolor, soft',
          quality: '',
          negative: '',
          tags: ['日系', '水彩'],
          previewPath: '/user/images/柏宝绘_画师串/ap_1.jpg',
          boundDirectorMode: 'comic',
          boundQuickVibeGroupId: 'qvg_1',
          sourceSeed: '123456',
        },
      ],
      artistTags: ['日系', '水彩'],
      quickVibeGroups: [{ id: 'qvg_1', name: '常用氛围', items: [] }],
      vibes: [],
      plans: [
        {
          id: 'plan_1',
          name: '主方案',
          endpointId: 'nep_official',
          model: 'nai-diffusion-4-5-full',
          artistId: 'ap_1',
          vibeIds: [],
          vibeStrengths: { v1: 0.45 },
        },
      ],
      activePlanId: 'plan_1',
      quickRerollPlans: [
        {
          id: 'qr_1',
          name: '重Roll快换',
          endpointId: 'nep_official',
          model: 'nai-diffusion-4-5-full',
          artistId: 'ap_1',
          vibeIds: [],
        },
      ],
      activeQuickRerollPlanId: 'qr_1',
      bonusPlans: [
        {
          id: 'bnplan_1',
          name: '盲盒省点方案',
          endpointId: 'nep_official',
          model: 'nai-diffusion-4-5-full',
          artistId: 'ap_1',
          vibeIds: [],
        },
      ],
      activeBonusPlanId: 'bnplan_1',
      propCardPlans: [
        {
          id: 'ppplan_1',
          name: '道具卡静物方案',
          endpointId: 'nep_official',
          model: 'nai-diffusion-5-full-medium',
          artistId: 'ap_1',
          vibeIds: [],
        },
      ],
      activePropCardPlanId: 'ppplan_1',
    },
    autoTag: {
      enabled: true,
      propCardStylePool: 'fantasy',
      directorPresets: {
        activeModeId: 'comic',
        customModes: [{ id: 'dm_1', name: '自建导演', spec: 'custom spec' }],
      },
      selectDraw: { showOrb: true, contextScope: 'current_floor' },
      bonus: {
        triggerMode: 'always',
        countPerFloor: 2,
        customCategories: [{ id: 'cat_1', name: '私藏画报' }],
        customPresets: [
          {
            id: 'bn_c1',
            name: '雪夜橱窗',
            category: 'cat_1',
            prompt: 'snowy window portrait',
            enabled: true,
          },
        ],
      },
    },
    storage: { saveAsJpeg: true, keepJpegExif: true },
    favoriteImages: ['/user/images/柏宝绘_测试/fav1.jpg'],
    charPortraits: { 小雪: '/user/images/柏宝绘_角色定妆/p1.jpg' },
    charPortraitHistory: {
      小雪: {
        upper: [{ id: 't1', path: '/user/images/柏宝绘_角色定妆/p1.jpg', seed: 42, artistLabel: '冬雪', createdAt: 1000 }],
      },
    },
    appearance: {
      queueBarEnabled: true,
      queueBarPosition: 'bottom-right',
      queueThemeId: 'ink-fan',
      foldBarThemeId: 'ink-fan',
      bonusCustomPackId: '',
      customPacks: [
        {
          id: 'cp_1',
          name: '自制挂件',
          slot: 'queue',
          html: '<div class="box">{{state}}</div>',
          css: '.box { color: #fff; }',
          createdAt: 1000,
        },
      ],
    },
  };
}

describe('冬雪版独立文件仓 (winterSnowStore)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('首次升级自动把冬雪版重字段迁入 user/files 独立文件，并对 settings.json 中的 baibai_image 瘦身', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
    vi.stubGlobal('fetch', createServerFetchMock(server));
    const saveSettingsDebounced = vi.fn();
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced,
    };

    const {
      hydrateSettings,
      settings,
      activeQuickRerollPlan,
      activeBonusNaiPlan,
      activePropCardNaiPlan,
      effectivePropCardStylePool,
      ensureBonusSettings,
      ensureAppearanceSettings,
    } = await import('@/state/settings');
    await hydrateSettings();

    // 1. 服务端独立文件已落盘
    expect(server.files.has(WINTER_SNOW_STORE_URL)).toBe(true);
    const persistedWs = JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!);
    expect(persistedWs.bonus.customPresets).toHaveLength(1);
    expect(persistedWs.quickRerollPlans).toHaveLength(1);
    expect(persistedWs.activeQuickRerollPlanId).toBe('qr_1');
    expect(persistedWs.bonusPlans).toHaveLength(1);
    expect(persistedWs.activeBonusPlanId).toBe('bnplan_1');
    expect(persistedWs.propCardPlans).toHaveLength(1);
    expect(persistedWs.activePropCardPlanId).toBe('ppplan_1');
    expect(persistedWs.propCardStylePool).toBe('fantasy');
    expect(persistedWs.artistExts.ap_1.tags).toEqual(['日系', '水彩']);
    expect(persistedWs.favoriteImages).toEqual(['user/images/柏宝绘_测试/fav1.jpg']);

    // 2. settings.json 里的 baibai_image 已瘦身剥离冬雪版重字段，同时保留原版基础配置
    const slimBase = mocks.context.extensionSettings.baibai_image;
    expect(hasLegacyWinterSnowFields(slimBase)).toBe(false);
    expect(slimBase.nai.endpoints[0].key).toBe('test-key-keep');
    expect(slimBase.nai.artistPresets[0].prompt).toBe('watercolor, soft');
    expect(slimBase.nai.artistPresets[0].previewPath).toBe('/user/images/柏宝绘_画师串/ap_1.jpg');
    expect(slimBase.autoTag.bonus).toBeUndefined();
    expect(slimBase.autoTag.propCardStylePool).toBeUndefined();
    expect(slimBase.nai.bonusPlans).toBeUndefined();
    expect(slimBase.nai.propCardPlans).toBeUndefined();
    expect(slimBase.favoriteImages).toBeUndefined();

    // 3. 内存里完整数据 100% 在线
    expect(activeQuickRerollPlan()?.id).toBe('qr_1');
    expect(activeBonusNaiPlan()?.id).toBe('bnplan_1');
    expect(activePropCardNaiPlan()?.id).toBe('ppplan_1');
    expect(effectivePropCardStylePool()).toBe('fantasy');
    expect(ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
    expect(ensureAppearanceSettings().customPacks).toHaveLength(1);
    expect(settings.favoriteImages).toEqual(['user/images/柏宝绘_测试/fav1.jpg']);
    expect(settings.nai.artistPresets[0].tags).toEqual(['日系', '水彩']);
  });

  it('切开原版把 baibai_image 洗白后再切回冬雪版，全部冬雪版数据从独立文件仓 100% 无损恢复', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
    vi.stubGlobal('fetch', createServerFetchMock(server));
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };

    // 第一次在冬雪版启动并完成迁移落盘
    const first = await import('@/state/settings');
    await first.hydrateSettings();
    expect(server.files.has(WINTER_SNOW_STORE_URL)).toBe(true);

    // 模拟用户误开一次原版柏宝绘：原版把 baibai_image 洗回只剩原版认识的精简字段（盲盒/快捷重Roll/标签/收藏全没了）
    const washedByOriginal = {
      enabled: true,
      defaultBackend: 'nai',
      nai: {
        endpoints: [{ id: 'nep_official', name: '官方', url: 'https://image.novelai.net', key: 'test-key-keep' }],
        artistPresets: [{ id: 'ap_1', name: '冬雪水彩', prompt: 'watercolor, soft', quality: '', negative: '' }],
        vibes: [],
        plans: [{ id: 'plan_1', name: '主方案', endpointId: 'nep_official', model: 'nai-diffusion-4-5-full', artistId: 'ap_1', vibeIds: [] }],
        activePlanId: 'plan_1',
      },
      autoTag: { enabled: true },
      storage: { saveAsJpeg: true },
    };

    // 模拟刷新酒馆切回冬雪版
    vi.resetModules();
    mocks.context = {
      extensionSettings: { baibai_image: washedByOriginal },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };

    const second = await import('@/state/settings');
    await second.hydrateSettings();

    expect(second.activeQuickRerollPlan()?.id).toBe('qr_1');
    expect(second.ensureBonusSettings().customPresets).toHaveLength(1);
    expect(second.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
    expect(second.ensureDirectorPresets().customModes[0].name).toBe('自建导演');
    expect(second.ensureAppearanceSettings().customPacks[0].name).toBe('自制挂件');
    expect(second.settings.nai.artistPresets[0].tags).toEqual(['日系', '水彩']);
    expect(second.settings.nai.artistPresets[0].previewPath).toBe('/user/images/柏宝绘_画师串/ap_1.jpg');
    expect(second.settings.nai.artistPresets[0].boundDirectorMode).toBe('comic');
    expect(second.settings.nai.artistPresets[0].sourceSeed).toBe('123456');
    expect(second.settings.favoriteImages).toEqual(['user/images/柏宝绘_测试/fav1.jpg']);
    expect(second.settings.charPortraits['小雪']).toBe('user/images/柏宝绘_角色定妆/p1.jpg');
    expect(second.settings.storage.keepJpegExif).toBe(true);
  });

  it('修改盲盒、收藏或美化配置时只防抖写独立小文件并生成滚动备份，绝不触发 saveSettingsDebounced 重写整份 settings.json', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
    vi.stubGlobal('fetch', createServerFetchMock(server));
    const saveSettingsDebounced = vi.fn();
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced,
    };

    const mod = await import('@/state/settings');
    await mod.hydrateSettings();
    saveSettingsDebounced.mockClear();
    server.uploadCalls.length = 0;

    // 仅修改冬雪版专属数据：新增收藏与盲盒词条
    mod.setFavoriteImage('/user/images/柏宝绘_测试/fav2.jpg', true);
    mod.ensureBonusSettings().customPresets.push({
      id: 'bn_c2',
      name: '冬日热可可',
      category: 'daily',
      prompt: 'warm cocoa mug',
      restyleOutfit: true,
      orientation: 'auto',
      enabled: true,
    });

    await vi.advanceTimersByTimeAsync(500);

    // 绝不重写 settings.json！
    expect(saveSettingsDebounced).not.toHaveBeenCalled();
    // 本会话第 1 次修改：先滚入 .bak.json，再覆盖主文件
    expect(server.uploadCalls.map(c => c.name)).toEqual([WINTER_SNOW_BACKUP_FILE, WINTER_SNOW_STORE_FILE]);
    const latest = JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!);
    expect(latest.favoriteImages).toContain('user/images/柏宝绘_测试/fav2.jpg');
    expect(latest.bonus.customPresets).toHaveLength(2);
    expect(server.files.has(WINTER_SNOW_BACKUP_URL)).toBe(true);

    // 同一启动会话内继续第 2 次修改：只写主文件，绝不再重复写 .bak.json
    server.uploadCalls.length = 0;
    mod.setFavoriteImage('/user/images/柏宝绘_测试/fav3.jpg', true);
    await vi.advanceTimersByTimeAsync(500);
    expect(saveSettingsDebounced).not.toHaveBeenCalled();
    expect(server.uploadCalls.map(c => c.name)).toEqual([WINTER_SNOW_STORE_FILE]);
    const latest2 = JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!);
    expect(latest2.favoriteImages).toContain('user/images/柏宝绘_测试/fav3.jpg');
  });

  it('主文件损坏或 404 时自动从 .bak.json 滚动备份恢复并补写主文件', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
    vi.stubGlobal('fetch', createServerFetchMock(server));
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };

    const first = await import('@/state/settings');
    await first.hydrateSettings();
    // 拷贝一份作为 .bak.json，然后破坏主文件
    const goodText = server.files.get(WINTER_SNOW_STORE_URL)!;
    server.files.set(WINTER_SNOW_BACKUP_URL, goodText);
    server.files.set(WINTER_SNOW_STORE_URL, '{broken json');

    vi.resetModules();
    mocks.context = {
      extensionSettings: { baibai_image: { enabled: true, defaultBackend: 'nai' } },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };
    const second = await import('@/state/settings');
    await second.hydrateSettings();

    expect(second.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
    expect(second.activeQuickRerollPlan()?.id).toBe('qr_1');
    // 主文件已被自动修复重写
    expect(() => JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!)).not.toThrow();
  });

  it('服务端上传失败时绝不删除 baibai_image 中的旧数据，自动降级保底', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: true };
    vi.stubGlobal('fetch', createServerFetchMock(server));
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };

    const mod = await import('@/state/settings');
    await mod.hydrateSettings();

    // 旧数据仍然原封不动保留在 baibai_image 里
    expect(hasLegacyWinterSnowFields(mocks.context.extensionSettings.baibai_image)).toBe(true);
    expect(mod.ensureBonusSettings().customPresets).toHaveLength(1);
  });

  it('独立文件仓为空壳时若用户手工还原了旧版全量 settings.json 备份，遵循空不盖非空自动领养并同步', async () => {
    const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
    vi.stubGlobal('fetch', createServerFetchMock(server));

    // 先产生一个空壳独立文件仓（模拟切过原版后先开了新版）
    mocks.context = {
      extensionSettings: { baibai_image: { enabled: true, defaultBackend: 'nai' } },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };
    const emptyRun = await import('@/state/settings');
    await emptyRun.hydrateSettings();
    expect(JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!).bonus.customPresets).toHaveLength(0);

    // 现在用户把昨晚 18MB 的旧 settings.json 备份覆回酒馆，再刷新冬雪版
    vi.resetModules();
    mocks.context = {
      extensionSettings: { baibai_image: makeRichLegacyBaibaiImage() },
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
      saveSettingsDebounced: vi.fn(),
    };
    const restoredRun = await import('@/state/settings');
    await restoredRun.hydrateSettings();

    // 自动领养了旧备份里的盲盒、快捷重Roll、收藏等全部数据，且同步进了独立文件仓，再瘦身 baibai_image
    expect(restoredRun.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
    expect(restoredRun.activeQuickRerollPlan()?.id).toBe('qr_1');
    expect(restoredRun.settings.favoriteImages).toEqual(['user/images/柏宝绘_测试/fav1.jpg']);
    expect(JSON.parse(server.files.get(WINTER_SNOW_STORE_URL)!).bonus.customPresets).toHaveLength(1);
    expect(hasLegacyWinterSnowFields(mocks.context.extensionSettings.baibai_image)).toBe(false);
  });

  describe('文件仓读取未知失败（unreadable）写盘保护与读回校验', () => {
    const STORE_URLS = new Set([WINTER_SNOW_STORE_URL, WINTER_SNOW_BACKUP_URL]);
    const CHANGED_FAV = 'user/images/柏宝绘_测试/changed.jpg';

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // 5xx / 网络瞬断会先等 1 秒再重试（setTimeout），假计时器下要边推边等，hydrateSettings 返回就停
    async function settleWithTimers<T>(p: Promise<T>, stepMs = 500, maxSteps = 10): Promise<T> {
      let done = false;
      const tracked = p.finally(() => {
        done = true;
      });
      void tracked.catch(() => undefined);
      for (let i = 0; i < maxSteps && !done; i++) {
        await vi.advanceTimersByTimeAsync(stepMs);
      }
      if (!done) throw new Error(`hydrateSettings 推进 ${stepMs * maxSteps}ms 后仍未返回`);
      return tracked;
    }

    function withServerOutage(state: MockServerState, down: Set<string>, status = 503) {
      const inner = createServerFetchMock(state);
      return vi.fn(async (input: string | URL, init?: RequestInit) => {
        const baseUrl = String(input).split('?')[0];
        if (down.has(baseUrl)) {
          return new Response('<html><body>Service Unavailable</body></html>', { status });
        }
        return inner(input, init);
      });
    }

    function stubToastr() {
      const t = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() };
      vi.stubGlobal('toastr', t);
      return t;
    }

    function storeUploads(state: MockServerState, from = 0) {
      return state.uploadCalls
        .slice(from)
        .filter(c => c.name === WINTER_SNOW_STORE_FILE || c.name === WINTER_SNOW_BACKUP_FILE);
    }

    function makeContext(baibaiImage: unknown) {
      return {
        extensionSettings: { baibai_image: baibaiImage },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'ok' }),
        saveSettingsDebounced: vi.fn(),
      };
    }

    // 第一次会话正常迁移：返回服务端主文件快照与瘦身后的 baibai_image，并把快照放进 .bak.json
    async function migrateOnce(server: MockServerState) {
      vi.stubGlobal('fetch', createServerFetchMock(server));
      stubToastr();
      mocks.context = makeContext(makeRichLegacyBaibaiImage());
      const first = await import('@/state/settings');
      await first.hydrateSettings();
      const goodText = server.files.get(WINTER_SNOW_STORE_URL);
      expect(goodText).toBeTruthy();
      server.files.set(WINTER_SNOW_BACKUP_URL, goodText!);
      const slimBase = JSON.parse(JSON.stringify(mocks.context!.extensionSettings.baibai_image));
      expect(hasLegacyWinterSnowFields(slimBase)).toBe(false);
      return { goodText: goodText!, slimBase };
    }

    it('已迁移用户：主文件与备份都 503 且无本机镜像时绝不覆盖服务端真数据，静默只读且不弹打扰提示', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      const { goodText, slimBase } = await migrateOnce(server);
      const uploadsBefore = server.uploadCalls.length;

      vi.resetModules();
      vi.stubGlobal('fetch', withServerOutage(server, STORE_URLS));
      const toast = stubToastr();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.context = makeContext(slimBase);
      const second = await import('@/state/settings');
      const store = await import('@/state/winterSnowStore');
      await settleWithTimers(second.hydrateSettings());

      expect(toast.warning).not.toHaveBeenCalled();
      expect(
        errSpy.mock.calls.some(c => String(c[0]).includes('无本机镜像') && String(c[1]).includes('HTTP 503')),
      ).toBe(true);
      expect(toast.info).not.toHaveBeenCalled();
      expect(store.getWinterSnowWriteBlockReason()).not.toBe('');

      // 只读会话里改冬雪数据，并走完所有防抖
      second.settings.favoriteImages = [CHANGED_FAV];
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(store.saveWinterSnowStore({} as never)).resolves.toBe(false);

      // 服务端主文件与备份一字未动，没有任何冬雪文件上传，settings.json 也没被遗留键污染
      expect(server.files.get(WINTER_SNOW_STORE_URL)).toBe(goodText);
      expect(server.files.get(WINTER_SNOW_BACKUP_URL)).toBe(goodText);
      expect(storeUploads(server, uploadsBefore)).toHaveLength(0);
      expect(hasLegacyWinterSnowFields(mocks.context!.extensionSettings.baibai_image)).toBe(false);
    });

    it('未迁移老用户：文件仓不可读时数据仍完整留在酒馆设置里，静默降级且不碰文件仓', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      vi.stubGlobal('fetch', withServerOutage(server, STORE_URLS));
      const toast = stubToastr();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.context = makeContext(makeRichLegacyBaibaiImage());
      const mod = await import('@/state/settings');
      const store = await import('@/state/winterSnowStore');
      await settleWithTimers(mod.hydrateSettings());

      expect(toast.info).not.toHaveBeenCalled();
      expect(toast.warning).not.toHaveBeenCalled();
      expect(
        errSpy.mock.calls.some(c => String(c[0]).includes('无本机镜像') && String(c[1]).includes('HTTP 503')),
      ).toBe(true);
      expect(warnSpy.mock.calls.some(c => String(c[0]).includes('本次会话不写入文件仓'))).toBe(true);
      expect(store.getWinterSnowWriteBlockReason()).not.toBe('');
      expect(mod.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
      expect(mod.activeQuickRerollPlan()?.id).toBe('qr_1');

      await vi.advanceTimersByTimeAsync(10_000);
      expect(hasLegacyWinterSnowFields(mocks.context!.extensionSettings.baibai_image)).toBe(true);
      expect(storeUploads(server)).toHaveLength(0);
    });

    it('主文件 503、备份可读：只读加载备份，不回写主文件', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      const { goodText, slimBase } = await migrateOnce(server);
      const uploadsBefore = server.uploadCalls.length;

      vi.resetModules();
      vi.stubGlobal('fetch', withServerOutage(server, new Set([WINTER_SNOW_STORE_URL])));
      stubToastr();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.context = makeContext(slimBase);
      const second = await import('@/state/settings');
      const store = await import('@/state/winterSnowStore');
      await settleWithTimers(second.hydrateSettings());

      expect(
        warnSpy.mock.calls.some(c => String(c[0]).includes('只读加载滚动备份') && String(c[1]).includes('HTTP 503')),
      ).toBe(true);

      expect(second.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
      expect(store.getWinterSnowWriteBlockReason()).not.toBe('');

      second.settings.favoriteImages = [CHANGED_FAV];
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.files.get(WINTER_SNOW_STORE_URL)).toBe(goodText);
      expect(storeUploads(server, uploadsBefore)).toHaveLength(0);
    });

    it('对照组：主文件与备份都是明确 404 时仍按首次启用正常迁移，不误锁写盘', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      vi.stubGlobal('fetch', createServerFetchMock(server));
      stubToastr();
      mocks.context = makeContext(makeRichLegacyBaibaiImage());
      const mod = await import('@/state/settings');
      const store = await import('@/state/winterSnowStore');
      await mod.hydrateSettings();

      expect(store.getWinterSnowWriteBlockReason()).toBe('');
      expect(server.files.has(WINTER_SNOW_STORE_URL)).toBe(true);
      expect(hasLegacyWinterSnowFields(mocks.context!.extensionSettings.baibai_image)).toBe(false);
    });

    it('首次迁移写盘返回 200 但 GET 读回失败时，绝不删除 baibai_image 旧数据并自动降级', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      const inner = createServerFetchMock(server);
      // 模拟某些云酒馆/反代：POST /api/files/upload 返回 200，但 GET /user/files/* 始终 404 读不回来
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === '/api/files/upload') return inner(input, init);
          return new Response('not found', { status: 404 });
        }),
      );
      stubToastr();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.context = makeContext(makeRichLegacyBaibaiImage());

      const mod = await import('@/state/settings');
      await mod.hydrateSettings();

      expect(warnSpy.mock.calls.some(c => String(c[0]).includes('无法通过 GET 读回'))).toBe(true);
      expect(hasLegacyWinterSnowFields(mocks.context!.extensionSettings.baibai_image)).toBe(true);
      expect(mod.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
    });

    it('重启瞬断网络错在 1 秒自动重试后恢复 200 时，无感加载完整数据且不误锁写盘', async () => {
      const server: MockServerState = { files: new Map(), uploadCalls: [], failUpload: false };
      const { slimBase } = await migrateOnce(server);

      vi.resetModules();
      const inner = createServerFetchMock(server);
      let primaryAttempts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const baseUrl = String(input).split('?')[0];
          if (baseUrl === WINTER_SNOW_STORE_URL) {
            primaryAttempts += 1;
            if (primaryAttempts === 1) {
              throw new TypeError('Failed to fetch');
            }
          }
          return inner(input, init);
        }),
      );
      stubToastr();
      mocks.context = makeContext(slimBase);

      const second = await import('@/state/settings');
      const store = await import('@/state/winterSnowStore');
      await settleWithTimers(second.hydrateSettings());

      expect(primaryAttempts).toBe(2);
      expect(store.getWinterSnowWriteBlockReason()).toBe('');
      expect(second.ensureBonusSettings().customPresets[0].name).toBe('雪夜橱窗');
      expect(second.activeQuickRerollPlan()?.id).toBe('qr_1');
    });
  });
});
