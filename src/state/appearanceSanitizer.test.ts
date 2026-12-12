import { describe, expect, it } from 'vitest';

import {
  BONUS_BOX_THEMES,
  CONCRETE_BONUS_BOX_THEMES,
  isConcreteBonusBoxTheme,
  normalizeBonusSettings,
} from '@/autoTag/bonusPresets';
import {
  APPEARANCE_PACK_FORMAT,
  buildShadowSafetyCss,
  buildStarterTemplateBundleJson,
  detectAppearanceSlot,
  hasAppearancePackConflict,
  isSafeAssetUrl,
  mergeImportedAppearancePacks,
  normalizeCustomAppearancePack,
  parseAppearanceImportFile,
  parseAppearancePackJson,
  renderSafeThemeTemplate,
  sanitizeThemeCss,
  sanitizeThemeHtml,
  serializeAppearancePack,
} from '@/state/appearanceSanitizer';
import {
  appearanceDefaults,
  BUILTIN_APPEARANCE_SUITES,
  BUILTIN_APPEARANCE_THEMES,
  findAppearanceSuiteByBonus,
  findAppearanceSuiteByOrnament,
  listCustomAppearanceBundles,
  resolveFloorAppearance,
  findCustomBundlePeers,
  isBuiltinAppearanceTheme,
} from '@/state/appearanceThemes';
import { normalizeAppearanceSettings } from '@/state/settings';

describe('冬雪版 v0.1.0 第二阶段 · 挂件美化与安全主题包引擎', () => {
  it('内置包含原版极简 + 10 款精选挂件（共 11 款），盲盒随机项已去掉三款轮换后缀', () => {
    expect(BUILTIN_APPEARANCE_THEMES.length).toBe(11);
    expect(isBuiltinAppearanceTheme('default')).toBe(true);
    expect(isBuiltinAppearanceTheme('snow-frost')).toBe(true);
    expect(isBuiltinAppearanceTheme('summer-lantern')).toBe(true);
    expect(isBuiltinAppearanceTheme('ink-fan')).toBe(true);
    expect(isBuiltinAppearanceTheme('pixel-spirit')).toBe(true);
    expect(isBuiltinAppearanceTheme('vintage-ticket')).toBe(true);
    expect(isBuiltinAppearanceTheme('retro-cassette')).toBe(true);
    expect(isBuiltinAppearanceTheme('matcha-polaroid')).toBe(true);
    expect(isBuiltinAppearanceTheme('pearl-ribbon')).toBe(true);
    expect(isBuiltinAppearanceTheme('star-moon')).toBe(true);
    expect(isBuiltinAppearanceTheme('gacha-ball')).toBe(true);
    expect(isBuiltinAppearanceTheme('non-existent')).toBe(false);

    const randomBonus = BONUS_BOX_THEMES.find(t => t.value === 'random');
    expect(randomBonus?.label).toBe('每楼随机');

    // 10 款真 3D 盲盒 + 每楼随机 = 11 项，且与 10 款精选挂件一一成套
    expect(CONCRETE_BONUS_BOX_THEMES.length).toBe(10);
    expect(BONUS_BOX_THEMES.length).toBe(11);
    expect(BUILTIN_APPEARANCE_SUITES.length).toBe(10);
    for (const suite of BUILTIN_APPEARANCE_SUITES) {
      expect(isConcreteBonusBoxTheme(suite.bonusTheme)).toBe(true);
      expect(findAppearanceSuiteByOrnament(suite.themeId)?.bonusTheme).toBe(suite.bonusTheme);
      expect(findAppearanceSuiteByBonus(suite.bonusTheme)?.themeId).toBe(suite.themeId);
      expect(normalizeBonusSettings({ boxTheme: suite.bonusTheme }).boxTheme).toBe(suite.bonusTheme);
    }

    // 自定义合集包同套装伙伴查找 + 全局导入模式（skip / replace / 冲突检测）
    const bundleParsed = parseAppearanceImportFile(buildStarterTemplateBundleJson(), 'starter.json');
    const merged = mergeImportedAppearancePacks(appearanceDefaults(), bundleParsed.items, 'overwrite');
    const queueItem = merged.nextPacks.find(p => p.slot === 'queue')!;
    const peers = findCustomBundlePeers(merged.nextPacks, queueItem);
    expect(peers.map(p => p.slot).sort()).toEqual(['bar', 'bonus']);

    expect(hasAppearancePackConflict(merged.nextPacks, queueItem)).toBe(true);
    const skipped = mergeImportedAppearancePacks(
      { ...appearanceDefaults(), customPacks: merged.nextPacks },
      [queueItem],
      'skip',
      'merge',
    );
    expect(skipped.skippedCount).toBe(1);
    expect(skipped.nextPacks.length).toBe(3);

    const replaced = mergeImportedAppearancePacks(
      { ...appearanceDefaults(), customPacks: merged.nextPacks },
      [queueItem],
      'overwrite',
      'replace',
    );
    expect(replaced.nextPacks.length).toBe(1);
    expect(replaced.nextPacks[0].slot).toBe('queue');
  });

  it('严格拦截 script / iframe / style / on* 事件与非法 URL 协议', () => {
    const dirty = `
      <div class="box" onclick="alert(1)" onerror="evil()">
        <script>window.pwn=1</script>
        <iframe src="https://evil.example"></iframe>
        <style>body{display:none}</style>
        <img src="javascript:alert(2)" alt="bad" />
        <img src="data:image/svg+xml;base64,PHN2Zy8+" alt="svg-bad" />
        <img src="data:image/png;base64,iVBORw0KGgo=" alt="ok" />
        <span>{{title}}</span>
      </div>
    `;
    const clean = sanitizeThemeHtml(dirty);
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<style/i);
    expect(clean).not.toMatch(/onclick/i);
    expect(clean).not.toMatch(/onerror/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/image\/svg\+xml/i);
    expect(clean).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(clean).toContain('{{title}}');
  });

  it('CSS 清洗剥离 @import / expression / 非法 url 并将 position:fixed 降级', () => {
    const dirtyCss = `
      @import url("https://evil.example/a.css");
      .card {
        position: fixed;
        top: 0;
        background: url(javascript:alert(1));
        width: expression(alert(2));
        background-image: url("https://cdn.example/bg.png");
      }
      @keyframes float { 0% { opacity: 0.8; } 100% { opacity: 1; } }
    `;
    const clean = sanitizeThemeCss(dirtyCss);
    expect(clean).not.toMatch(/@import/i);
    expect(clean).not.toMatch(/expression\s*\(/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/position\s*:\s*fixed/i);
    expect(clean).toContain('position: absolute');
    expect(clean).toContain('https://cdn.example/bg.png');
    expect(clean).toContain('@keyframes float');
  });

  it('资产 URL 白名单仅放行安全位图 dataURL、站内相对路径与 http(s)', () => {
    expect(isSafeAssetUrl('https://example.com/a.webp')).toBe(true);
    expect(isSafeAssetUrl('/user/images/foo.png')).toBe(true);
    expect(isSafeAssetUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).toBe(true);
    expect(isSafeAssetUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAssetUrl('java\nscript:alert(1)')).toBe(false);
    expect(isSafeAssetUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isSafeAssetUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeAssetUrl('//evil.example/x.png')).toBe(false);
  });

  it('占位符渲染对动态文本进行 HTML 转义，杜绝正文字符注入破坏布局', () => {
    const html = '<div class="bar">{{title}} · {{count}} · {{unknown}}</div>';
    const out = renderSafeThemeTemplate(html, {
      title: '<img src=x onerror=alert(1)> & "雪"',
      count: '2 张',
    });
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;雪&quot;');
    expect(out).toContain('2 张');
    expect(out).not.toContain('{{unknown}}');
  });

  it('自动识别单文件 .html 与单件/合集 .json 的归属部位（队列 / 折叠 / 盲盒）', () => {
    expect(detectAppearanceSlot('<div>{{state}} {{total}}</div>')).toBe('queue');
    expect(detectAppearanceSlot('<div>{{ready}} / {{titles}}</div>')).toBe('bonus');
    expect(detectAppearanceSlot('<div>{{title}} {{count}}</div>')).toBe('bar');
    expect(detectAppearanceSlot('<!-- bbi-slot: bonus --><div>hello</div>')).toBe('bonus');

    const htmlFile = `
      <!doctype html>
      <html><head><title>星尘小礼盒</title><style>.x{color:gold;}</style></head>
      <body><div class="x">{{status}} ({{ready}}/{{count}})</div></body></html>
    `;
    const parsedHtml = parseAppearanceImportFile(htmlFile, 'custom.html');
    expect(parsedHtml.kind).toBe('single');
    expect(parsedHtml.items.length).toBe(1);
    expect(parsedHtml.items[0].slot).toBe('bonus');
    expect(parsedHtml.items[0].name).toBe('星尘小礼盒');
    expect(parsedHtml.items[0].css).toContain('color:gold');

    // 缺 slot 的单件 JSON 也能按占位符自动推导为 queue
    const noSlotJson = JSON.stringify({
      name: '自动识别队列挂件',
      html: '<div class="q">{{state}} {{total}}</div>',
      css: '.q { padding: 6px; }',
    });
    const parsedSingle = parseAppearanceImportFile(noSlotJson, 'my.json');
    expect(parsedSingle.kind).toBe('single');
    expect(parsedSingle.items[0].slot).toBe('queue');
  });

  it('三部位 Shadow 防爆边界样式均包含最大尺寸硬上限与 containment', () => {
    expect(buildShadowSafetyCss('bar')).toContain('max-height: 120px');
    expect(buildShadowSafetyCss('queue')).toContain('max-height: 168px');
    expect(buildShadowSafetyCss('bonus')).toContain('max-height: 260px');
    expect(buildShadowSafetyCss('bonus')).toContain('contain: layout style');
  });

  it('示例三件套制作模板可直接解析、导入、导出与合集往返无损', () => {
    const starter = buildStarterTemplateBundleJson();
    const parsed = parseAppearanceImportFile(starter, 'bundle.json');
    expect(parsed.kind).toBe('bundle');
    expect(parsed.bundleName).toContain('霜蓝信笺');
    expect(parsed.items.map(i => i.slot)).toEqual(['queue', 'bar', 'bonus']);

    const base = appearanceDefaults();
    const merged1 = mergeImportedAppearancePacks(base, parsed.items, 'overwrite');
    expect(merged1.nextPacks.length).toBe(3);

    const exported = serializeAppearancePack(merged1.nextPacks, { bundleName: '测试合集' });
    const reparsed = parseAppearancePackJson(exported);
    expect(JSON.parse(exported).type).toBe(APPEARANCE_PACK_FORMAT);
    expect(reparsed.items.length).toBe(3);
  });

  it('配置规范化在自定义包被删除或遇到旧版未知 ID 时安全回退，并无缝迁移旧版单部位随机', () => {
    const normalized = normalizeAppearanceSettings(
      {
        queueBarEnabled: false,
        queueThemeRandom: true,
        queueBarPosition: 'bottom-center',
        queueThemeId: 'missing_custom_id',
        foldBarThemeId: 'pearl-ribbon',
        bonusCustomPackId: 'missing_bonus_id',
        customPacks: [
          normalizeCustomAppearancePack({
            id: 'keep_1',
            slot: 'bar',
            name: '保留折叠挂件',
            html: '<div>{{title}}</div>',
            css: '.x{}',
          }),
        ],
      },
      'random',
    );
    expect(normalized.queueBarEnabled).toBe(false);
    expect(normalized.random.enabled).toBe(true);
    expect(normalized.random.mode).toBe('parts');
    expect(normalized.random.parts).toEqual({ queue: true, bar: false, bonus: true });
    expect(normalized.queueBarPosition).toBe('bottom-center');
    expect(normalized.queueThemeId).toBe('snow-frost');
    expect(normalized.foldBarThemeId).toBe('pearl-ribbon');
    expect(normalized.bonusCustomPackId).toBe('');
    expect(normalized.customPacks.length).toBe(1);
  });

  it('内置款式排序、改名与统一随机外观解析器（整套联动 / 分部位单多选互斥）正确', () => {
    expect(CONCRETE_BONUS_BOX_THEMES.slice(0, 4)).toEqual([
      'cube',
      'orrery',
      'gacha',
      'pixel-chest',
    ]);
    expect(BUILTIN_APPEARANCE_SUITES.slice(0, 4).map(s => s.themeId)).toEqual([
      'pearl-ribbon',
      'star-moon',
      'gacha-ball',
      'pixel-spirit',
    ]);
    expect(BUILTIN_APPEARANCE_SUITES[0].name).toBe('白金缎带');
    expect(BUILTIN_APPEARANCE_SUITES[3].name).toBe('像素吃豆人');
    expect(findAppearanceSuiteByBonus('wax-envelope')?.bonusName).toBe('旧日信封');
    expect(appearanceDefaults().random.enabled).toBe(false);

    // 自定义多件合集会被聚合为套装；单件散件不会混入套装池
    const base = appearanceDefaults();
    const bundleBar = normalizeCustomAppearancePack({
      id: 'cb_bar',
      slot: 'bar',
      name: '花影折叠',
      bundleId: 'b_flower',
      bundleName: '花影套装',
      html: '<div>{{title}}</div>',
      css: '.x{}',
    })!;
    const bundleBonus = normalizeCustomAppearancePack({
      id: 'cb_bonus',
      slot: 'bonus',
      name: '花影盲盒',
      bundleId: 'b_flower',
      bundleName: '花影套装',
      html: '<div>{{status}}</div>',
      css: '.x{}',
    })!;
    const looseQueue = normalizeCustomAppearancePack({
      id: 'loose_q',
      slot: 'queue',
      name: '单件小猫',
      html: '<div>{{state}}</div>',
      css: '.x{}',
    })!;
    const cfg = {
      ...base,
      queueThemeId: 'ink-fan',
      foldBarThemeId: 'ink-fan',
      customPacks: [bundleBar, bundleBonus, looseQueue],
      random: {
        enabled: true,
        mode: 'suite' as const,
        parts: { queue: false, bar: false, bonus: true },
      },
    };
    const bundles = listCustomAppearanceBundles(cfg.customPacks);
    expect(bundles.length).toBe(1);
    expect(bundles[0].barId).toBe('cb_bar');
    expect(bundles[0].bonusId).toBe('cb_bonus');
    expect(bundles[0].queueId).toBeUndefined();

    // 整套模式：同一楼层多次解析稳定一致，且折叠与盲盒成套对应
    const r1 = resolveFloorAppearance(cfg, 'ink-scroll', 'chat1:12:0');
    const r2 = resolveFloorAppearance(cfg, 'ink-scroll', 'chat1:12:0');
    expect(r1).toEqual(r2);
    if (!r1.bonusCustomPackId) {
      expect(findAppearanceSuiteByOrnament(r1.foldBarThemeId)?.bonusTheme).toBe(r1.bonusSkin);
      expect(r1.queueThemeId).toBe(r1.foldBarThemeId);
    }

    // 分部位模式：仅勾选盲盒时，队列与折叠严格保持固定设定
    const partsCfg = {
      ...cfg,
      random: {
        enabled: true,
        mode: 'parts' as const,
        parts: { queue: false, bar: false, bonus: true },
      },
    };
    const rp = resolveFloorAppearance(partsCfg, 'ink-scroll', 'chat1:15:0');
    expect(rp.queueThemeId).toBe('ink-fan');
    expect(rp.foldBarThemeId).toBe('ink-fan');

    const starter = JSON.parse(buildStarterTemplateBundleJson());
    expect(String(starter._guide?.staticAndMediaHint ?? '')).toContain('静态');
    expect(JSON.stringify(starter._guide?.placeholders ?? [])).toContain('{{progress}}');
  });
});
