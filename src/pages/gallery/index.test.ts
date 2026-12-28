import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as Vue from 'vue';
import { createRenderer, nextTick, ssrContextKey } from 'vue';
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc';
import Gallery from './index.vue';
import { listUserImageFolders, listUserImages, probeUserImage } from '@/st/images';
import { deleteImageFileOnly, sidecarPathFor } from '@/floor/storage';
import { isImageMissing, resetMissingImages } from '@/floor/missingImages';
import { openLightbox } from '@/floor/lightbox';
import { confirmDialog } from '@/components/confirm';
import { settings } from '@/state/settings';

declare const toastr: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

vi.mock('@/components/Icon.vue', () => ({ default: () => null }));
vi.mock('@/components/confirm', () => ({ confirmDialog: vi.fn() }));
vi.mock('@/floor/lightbox', () => ({ openLightbox: vi.fn() }));
vi.mock('@/floor/storage', () => ({
  readStore: vi.fn(),
  sidecarPathFor: vi.fn(),
  deleteImageFileOnly: vi.fn(),
}));
vi.mock('@/st/context', () => ({ getContext: () => ({ chat: [], name2: 'Alpha' }) }));
vi.mock('@/st/images', () => ({
  ARTIST_PREVIEW_FOLDER: 'artist-previews',
  CHAR_PORTRAIT_FOLDER: 'char-portraits',
  listUserImageFolders: vi.fn(),
  listUserImages: vi.fn(),
  probeUserImage: vi.fn(),
}));
vi.mock('vue', async importOriginal => {
  const vue = await importOriginal<typeof import('vue')>();
  // Keep Vue's real rendering and events; CSS transitions and native input listeners need a browser.
  return { ...vue, Transition: vue.BaseTransition, vModelText: {} };
});

// Vitest's Node pipeline supplies SSR output; compile the same template for client-side node checks.
const { descriptor } = parse(readFileSync(new URL('./index.vue', import.meta.url), 'utf8'));
const template = compileTemplate({
  source: descriptor.template!.content,
  filename: 'index.vue',
  id: 'gallery-test',
  compilerOptions: {
    mode: 'function',
    bindingMetadata: compileScript(descriptor, { id: 'gallery-test' }).bindings,
  },
});
if (template.errors.length) throw new Error(template.errors.join('\n'));
const ClientGallery = { ...Gallery, render: new Function('Vue', template.code)(Vue) };

interface TestNode {
  type: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
}

function node(type: string, text = ''): TestNode {
  return { type, text, props: {}, children: [], parent: null };
}

function remove(child: TestNode): void {
  if (!child.parent) return;
  child.parent.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
}

function insert(child: TestNode, parent: TestNode, anchor?: TestNode | null): void {
  remove(child);
  parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child);
  child.parent = parent;
}

// A small in-memory host lets the existing Node test suite count actual Vue-rendered nodes.
const renderer = createRenderer<TestNode, TestNode>({
  createElement: type => node(type),
  createText: text => node('#text', text),
  createComment: text => node('#comment', text),
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; target.children = []; },
  patchProp: (target, key, _previous, value) => { target.props[key] = value; },
  parentNode: target => target.parent,
  nextSibling: target => {
    const siblings = target.parent?.children ?? [];
    return siblings[siblings.indexOf(target) + 1] ?? null;
  },
  insert,
  remove,
  insertStaticContent: (content, parent, anchor) => {
    const target = node('#static', content);
    insert(target, parent, anchor);
    return [target, target];
  },
});

function find(root: TestNode, selector: string): TestNode[] {
  const matches = selector.startsWith('.')
    ? String(root.props.class ?? '').split(' ').includes(selector.slice(1))
    : root.type === selector;
  return [...(matches ? [root] : []), ...root.children.flatMap(child => find(child, selector))];
}

/** \u6587\u672c\u5185\u5bb9\uff08\u542b\u5168\u90e8\u540e\u4ee3\uff09\u3002\u63d2\u503c\u4f1a\u5404\u81ea\u6210\u4e00\u4e2a #text \u8282\u70b9\uff0c\u9010\u5c42\u62fc\u8d77\u6765\u624d\u770b\u5f97\u5230\u6574\u53e5\u3002 */
function text(target: TestNode): string {
  return target.text + target.children.map(text).join('');
}

/** \u6392\u7a7a\u5fae\u4efb\u52a1 + \u4e00\u4e2a\u5b8f\u4efb\u52a1\uff1a\u7ec4\u4ef6\u91cc await \u8fc7\u7f51\u7edc\u7684\u90a3\u4e9b\u5206\u652f\u8981\u7b49\u5b83\u624d\u843d\u5230 DOM \u4e0a\u3002 */
async function flush(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
  await nextTick();
}

async function click(target: TestNode): Promise<void> {
  (target.props.onClick as () => void)();
  await nextTick();
}

async function change(target: TestNode): Promise<void> {
  (target.props.onChange as () => void)();
  await nextTick();
}

const prefix = '\u67cf\u5b9d\u7ed8_';
const alpha = `${prefix}Alpha`;
const beta = `${prefix}Beta`;
const expandedKey = 'bbi.ui.galleryExpanded.v1';
/** 删除调用要的是归一化 key（解码、无前导斜杠），与组件 image.key、markImagesMissing 同一口径；<img> 用的编码 src 是另一回事（见 imageSrc）。 */
const keyOf = (folder: string, file: string) => `user/images/${folder}/${file}`;
let stored: Map<string, string>;
let app: ReturnType<typeof renderer.createApp> | undefined;

async function mount(): Promise<TestNode> {
  app?.unmount();
  const root = node('root');
  app = renderer.createApp(ClientGallery);
  app.provide(ssrContextKey, {});
  app.mount(root);
  await flush();
  return root;
}

beforeEach(() => {
  stored = new Map();
  resetMissingImages();
  settings.favoriteImages = [];
  settings.imageKinds = {};
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  vi.stubGlobal('toastr', { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() });
  vi.mocked(sidecarPathFor).mockReturnValue('');
  vi.mocked(listUserImageFolders).mockResolvedValue([alpha, beta]);
  vi.mocked(listUserImages).mockImplementation(async folder =>
    Array.from({ length: folder === alpha ? 53 : 5 }, (_, i) => `image-${i}.png`),
  );
  // 默认每张 1 KB:体积相关断言用得上,其余用例无副作用
  vi.mocked(probeUserImage).mockResolvedValue({ exists: true, size: 1024 });
  vi.mocked(deleteImageFileOnly).mockResolvedValue(undefined);
  vi.mocked(confirmDialog).mockResolvedValue(true);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('gallery on-demand rendering', () => {
  it('starts folded without image nodes, including when old collapsed preferences exist', async () => {
    stored.set('bbi.ui.galleryCollapsed.v1', JSON.stringify([beta]));
    const root = await mount();
    expect(find(root, '.gal-fold-trigger').map(head => head.props['aria-expanded'])).toEqual([false, false]);
    expect(find(root, 'img')).toHaveLength(0);
    // 折叠容器本身常驻(高度过渡要有 0fr 起点),但没展开过的组不渲染任何内容
    expect(find(root, '.gal-fold-wrap')).toHaveLength(2);
    expect(find(root, '.gal-fold-body')).toHaveLength(0);
  });

  it('adds at most 24 images per click, handles the remainder and keeps folded groups loaded', async () => {
    const root = await mount();
    const [alphaHead, betaHead] = find(root, '.gal-fold-trigger');
    await click(alphaHead);
    expect(find(root, 'img')).toHaveLength(24);
    expect(find(root, 'img').every(image => image.props.loading === 'lazy')).toBe(true);
    await click(find(root, '.gal-more')[0]);
    expect(find(root, 'img')).toHaveLength(48);
    expect(find(root, '.gal-more')[0].children.some(child => child.text.includes('5'))).toBe(true);
    await click(find(root, '.gal-more')[0]);
    expect(find(root, 'img')).toHaveLength(53);
    expect(find(root, '.gal-more')).toHaveLength(0);

    // 收起只把高度归零,<img> 必须留在 DOM 里:重挂一次就是一张图一个网络往返
    // (/user/images 不带 maxAge,Firefox 更是 no-store),公网连 ST 时会白屏一拍。
    await click(alphaHead);
    expect(find(root, '.gal-fold-wrap')[0].props.class).toContain('is-collapsed');
    expect(find(root, 'img')).toHaveLength(53);
    await click(alphaHead);
    expect(find(root, '.gal-fold-wrap')[0].props.class).not.toContain('is-collapsed');
    expect(find(root, 'img')).toHaveLength(53);
    await click(betaHead);
    expect(find(root, 'img')).toHaveLength(58);
    expect(find(root, '.gal-more')).toHaveLength(0);
  });

  it('remembers manual expansion but resets batch sizes on remount and folds new groups', async () => {
    let root = await mount();
    await click(find(root, '.gal-fold-trigger')[0]);
    await click(find(root, '.gal-more')[0]);
    expect(JSON.parse(stored.get(expandedKey)!)).toEqual([alpha]);

    vi.mocked(listUserImageFolders).mockResolvedValue([alpha, beta, `${prefix}Gamma`]);
    root = await mount();
    expect(find(root, 'img')).toHaveLength(24);
    expect(find(root, '.gal-fold-trigger').map(head => head.props['aria-expanded'])).toEqual([true, false, false]);
    await click(find(root, '.gal-fold-trigger')[0]);
    expect(JSON.parse(stored.get(expandedKey)!)).toEqual([]);
    root = await mount();
    expect(find(root, 'img')).toHaveLength(0);
  });

  it.each(['invalid json', '{}', 'null', '[123, null]'])(
    'falls back to folded groups for unusable preferences: %s',
    async raw => {
      stored.set(expandedKey, raw);
      expect(find(await mount(), 'img')).toHaveLength(0);
    },
  );

  it('still toggles and loads batches when localStorage is unavailable', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('Storage disabled'); },
      setItem: () => { throw new Error('Storage disabled'); },
    });
    const root = await mount();
    expect(find(root, 'img')).toHaveLength(0);
    await click(find(root, '.gal-fold-trigger')[0]);
    await click(find(root, '.gal-more')[0]);
    expect(find(root, 'img')).toHaveLength(48);
  });

  it('does not open groups just because they match a search', async () => {
    const root = await mount();
    (find(root, 'input')[0].props['onUpdate:modelValue'] as (query: string) => void)('Beta');
    await nextTick();
    expect(find(root, '.gal-fold-trigger')).toHaveLength(1);
    expect(find(root, 'img')).toHaveLength(0);
    await click(find(root, '.gal-fold-trigger')[0]);
    expect(find(root, 'img')).toHaveLength(5);
  });
});

// 体积统计暂时禁用:作者不满意「逐张 HEAD 读 Content-Length」的方案(见 index.vue 的 load())。
// 以下用例原样保留,恢复 measureSizes 调用时去掉 .skip 即可。
describe.skip('gallery size readout', () => {
  it('sums measured bytes per group and in total, sizing every image including unrendered ones', async () => {
    const root = await mount();
    // 58 张全都量过(懒加载只是渲染策略,体积统计必须覆盖整组,否则角标随下拉往上跳)
    expect(vi.mocked(probeUserImage)).toHaveBeenCalledTimes(58);
    expect(find(root, '.gal-size').map(text)).toEqual(['53 KB', '5.0 KB']);
    expect(text(find(root, '.gal-count')[0])).toContain('58 KB');
    // 量全了就不带「≥」,也不再显示「还在量」的加号
    expect(find(root, '.gal-size').some(span => text(span).includes('≥'))).toBe(false);
    expect(find(root, '.gal-measuring')).toHaveLength(0);
  });

  it('marks partial sums with ≥ and never counts an unmeasurable file as zero', async () => {
    // 探不到大小的那些(HEAD 失败 / 缺 Content-Length)一律不计入,而不是当 0 字节累加:
    // 谎报 0 会让「量不到」看起来像「量到了,就是空的」。
    vi.mocked(probeUserImage).mockImplementation(async src =>
      src.includes(encodeURIComponent(alpha))
        ? (src.endsWith('image-0.png') ? { exists: true, size: 2048 } : null)
        : { exists: true, size: null },
    );
    const root = await mount();
    // Alpha 只量出一张 → 带 ≥;Beta 一张都没量出来 → 整个角标不显示(而非 0 B)
    expect(find(root, '.gal-size').map(text)).toEqual(['≥ 2.0 KB']);
    expect(text(find(root, '.gal-count')[0])).toContain('2.0 KB');
  });

  it('skips already-measured images when reloading', async () => {
    const root = await mount();
    expect(vi.mocked(probeUserImage)).toHaveBeenCalledTimes(58);
    vi.mocked(listUserImages).mockImplementation(async folder =>
      Array.from({ length: folder === alpha ? 54 : 5 }, (_, i) => `image-${i}.png`),
    );
    await click(find(root, '.gal-icon-btn')[0]);
    await flush();
    // 只有新增的那一张要量
    expect(vi.mocked(probeUserImage)).toHaveBeenCalledTimes(59);
    expect(find(root, '.gal-size').map(text)).toEqual(['54 KB', '5.0 KB']);
  });
});

describe('gallery size readout disabled', () => {
  it('issues no HEAD probes and renders no size UI', async () => {
    const root = await mount();
    // 进页零体积探测;刷新也不该冒出来——请求数随图库线性增长正是暂时停用它的原因
    expect(vi.mocked(probeUserImage)).not.toHaveBeenCalled();
    await click(find(root, '.gal-icon-btn')[0]);
    await flush();
    expect(vi.mocked(probeUserImage)).not.toHaveBeenCalled();
    // 分组角标、总计体积、测量中的「+」一律不出现
    expect(find(root, '.gal-size')).toHaveLength(0);
    expect(find(root, '.gal-measuring')).toHaveLength(0);
    expect(text(find(root, '.gal-count')[0])).not.toContain('KB');
  });
});

describe('gallery multi-select delete', () => {
  /** 进入选择态并展开 Alpha。 */
  async function selectMode(): Promise<TestNode> {
    const root = await mount();
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-fold-trigger')[0]);
    return root;
  }

  it('keeps thumbnails opening the lightbox until selection mode is on', async () => {
    const root = await mount();
    await click(find(root, '.gal-fold-trigger')[0]);
    expect(find(root, '.gal-check')).toHaveLength(0);
    await click(find(root, '.gal-thumb')[0]);
    await flush();
    expect(vi.mocked(openLightbox)).toHaveBeenCalledTimes(1);

    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-thumb')[0]);
    await flush();
    // 选择态下点图只勾选,不再放大
    expect(vi.mocked(openLightbox)).toHaveBeenCalledTimes(1);
    expect(find(root, '.gal-thumb')[0].props.class).toContain('is-selected');
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1');
  });

  it('deletes the picked images and their sidecars, then drops them in place', async () => {
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-thumb')[2]);
    // 先把 Alpha 翻到第二批:删除后不能把用户翻出来的批次重置回 24 张
    await click(find(root, '.gal-more')[0]);
    expect(find(root, 'img')).toHaveLength(48);

    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();

    expect(vi.mocked(confirmDialog)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deleteImageFileOnly).mock.calls.map(call => call[0])).toEqual([
      keyOf(alpha, 'image-0.png'),
      keyOf(alpha, 'image-2.png'),
    ]);
    // 就地摘除:53 → 51,且没有重新拉目录(重新 load 会把展开态和批次全重置)
    expect(vi.mocked(listUserImages)).toHaveBeenCalledTimes(2);
    expect(find(root, '.gal-badge').map(text)).toEqual(['51', '5']);
    // 已显示张数(48)不变,后面的图往前补位——删两张不该让用户重新往下翻
    expect(find(root, 'img')).toHaveLength(48);
    expect(text(find(root, '.gal-count')[0])).toContain('56 张');
    // 体积显示已暂时禁用(见 load()):删除后就地渲染的列表里也不该出现任何体积角标
    expect(find(root, '.gal-size')).toHaveLength(0);
    // 楼层卡片据此立刻降级,不必等它自己 404
    expect(isImageMissing(`user/images/${alpha}/image-0.png`)).toBe(true);
    expect(isImageMissing(`user/images/${alpha}/image-1.png`)).toBe(false);
    // 选中项清空后自动退出选择态
    expect(find(root, '.gal-actionbar')).toHaveLength(0);
  });

  it('selects the whole group from the header checkbox, not just the rendered batch', async () => {
    const root = await selectMode();
    expect(find(root, 'img')).toHaveLength(24);
    await change(find(root, '.gal-group-check')[0].children[0]);
    // 懒加载只渲染了 24 张,但「全选这个角色」指的是这个角色的全部 53 张
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('53');

    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();
    expect(vi.mocked(deleteImageFileOnly)).toHaveBeenCalledTimes(53);
    // 删空的分组整组消失
    expect(find(root, '.gal-fold-trigger')).toHaveLength(1);
    expect(text(find(root, '.gal-count')[0])).toContain('1 位角色');
  });

  it('keeps the files when the confirmation is declined', async () => {
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();
    expect(vi.mocked(deleteImageFileOnly)).not.toHaveBeenCalled();
    // 取消不该顺手把选中项清掉:用户多半是想再核对一遍
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1');
    expect(find(root, '.gal-badge').map(text)).toEqual(['53', '5']);
  });

  it('keeps failed deletions selected and reports them instead of pretending they went', async () => {
    vi.mocked(deleteImageFileOnly).mockImplementation(async path => {
      if (path.endsWith('image-1.png')) throw new Error('EBUSY');
    });
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-thumb')[1]);
    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();

    // 成功的摘掉、失败的留在列表里且仍勾着,用户可以直接重试
    expect(find(root, '.gal-badge').map(text)).toEqual(['52', '5']);
    expect(isImageMissing(`user/images/${alpha}/image-0.png`)).toBe(true);
    expect(isImageMissing(`user/images/${alpha}/image-1.png`)).toBe(false);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1');
    expect(toastr.error).toHaveBeenCalled();
    expect(toastr.success).not.toHaveBeenCalled();
  });

  it('drops the selection when leaving selection mode', async () => {
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-select-toggle')[0]);
    // 留着上次的选中项,下次进来会对着一批不记得为何选中的图按删除
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('0');
    expect(find(root, '.gal-thumb')[0].props.class).not.toContain('is-selected');
  });

  it('puts the action bar right below the toolbar, not after the (possibly very long) list', async () => {
    // 呼出它的「选择」钮在工具条里。操作条若摆在列表末尾,角色多时按下去屏幕上什么都不动,
    // 像没生效;吸顶则一按就看见。这条锁的是顺序——CSS 的 sticky 单测看不见,但 DOM 顺序看得见。
    const root = await mount();
    await click(find(root, '.gal-select-toggle')[0]);
    const page = find(root, '.bbi-page')[0];
    const order = page.children.map(child => String(child.props.class ?? ''));
    expect(order.findIndex(cls => cls.includes('gal-actionbar')))
      .toBeLessThan(order.findIndex(cls => cls.includes('gal-groups')));
  });

  it('uses the shared .bbi-checkbox so themes restyling it (pastel redraws the tick) apply here too', async () => {
    const root = await selectMode();
    const box = find(root, '.gal-group-check')[0].children[0];
    expect(String(box.props.class ?? '')).toContain('bbi-checkbox');
  });

  it('passes the whole group queue, clicked index, and lazy prompt resolver to openLightbox for swipe navigation', async () => {
    const root = await mount();
    await click(find(root, '.gal-fold-trigger')[0]);
    const thumbs = find(root, '.gal-thumb');
    expect(thumbs.length).toBeGreaterThanOrEqual(2);
    await click(thumbs[1]);
    await flush();

    expect(vi.mocked(openLightbox)).toHaveBeenCalledTimes(1);
    const call = vi.mocked(openLightbox).mock.calls[0][0];
    expect(call.initialIndex).toBe(1);
    // 列表首屏只懒渲染 24 张，但灯箱滑图队列应包含本组全部 53 张，无需退出再点「显示更多」
    expect(thumbs).toHaveLength(24);
    expect(call.items?.length).toBe(53);
    expect(call.items?.[1]?.src).toBe(call.src);
    expect(typeof call.resolvePrompt).toBe('function');
    expect(typeof call.onDeleteItem).toBe('function');
  });

  it('supports deleting the active image directly from the lightbox and updates the gallery in place', async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(true);
    const root = await mount();
    await click(find(root, '.gal-fold-trigger')[0]);
    const thumbs = find(root, '.gal-thumb');
    await click(thumbs[0]);
    await flush();

    const call = vi.mocked(openLightbox).mock.calls[0][0];
    const target = call.items![0];
    const ok = await call.onDeleteItem!(target, 0);
    await flush();

    expect(ok).toBe(true);
    expect(vi.mocked(confirmDialog)).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' }));
    expect(vi.mocked(deleteImageFileOnly)).toHaveBeenCalledWith(target.favoritePath);
    expect(isImageMissing(target.favoritePath!)).toBe(true);
  });

  it('reveals ZIP and per-file download options in management mode when multiple images are picked', async () => {
    const root = await selectMode();
    const thumbs = find(root, '.gal-thumb');
    await click(thumbs[0]);
    await click(thumbs[1]);
    await flush();

    expect(find(root, '.gal-export-strip')).toHaveLength(0);
    await click(find(root, '.gal-download-btn')[0]);
    await flush();
    expect(find(root, '.gal-export-strip')).toHaveLength(1);
  });

  it('switches image ordering between newest and oldest without refetching', async () => {
    const root = await mount();
    await click(find(root, '.gal-fold-trigger')[0]);
    const before = find(root, '.gal-thumb').map(t => String(find(t, 'img')[0]?.props.src ?? ''));
    const sortWrap = find(root, '.gal-sort-seg')[0];
    expect(sortWrap).toBeDefined();
    const sortButtons = find(sortWrap, 'button');
    expect(sortButtons).toHaveLength(2);
    const listCallsBefore = vi.mocked(listUserImages).mock.calls.length;

    await click(sortButtons[1]); // 切换到「最早」
    await flush();
    const after = find(root, '.gal-thumb').map(t => String(find(t, 'img')[0]?.props.src ?? ''));
    expect(vi.mocked(listUserImages).mock.calls.length).toBe(listCallsBefore);
    expect(after[0]).toBeTruthy();
    expect(after[0]).not.toBe(before[0]);
  });
});

describe('gallery category filters, corner badges, and protected delete', () => {
  const kStory0 = keyOf(alpha, 'image-0.png');
  const kStoryFav = keyOf(alpha, 'image-1.png');
  const kBonus = keyOf(alpha, 'image-2.png');
  const kProp = keyOf(alpha, 'image-3.png');
  const kPropFav = keyOf(alpha, 'image-4.png');

  beforeEach(() => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([
      'image-0.png',
      'image-1.png',
      'image-2.png',
      'image-3.png',
      'image-4.png',
    ]);
    settings.favoriteImages = [kStoryFav, kPropFav];
    settings.imageKinds = {
      [kBonus]: 'bonus',
      [kProp]: 'prop',
      [kPropFav]: 'prop',
    };
  });

  it('shows 5 single-select filter chips while browsing, per-character breakdown counts, and mini corner marks for fav/bonus/prop', async () => {
    const root = await mount();
    const chips = find(root, '.gal-fchip');
    expect(chips.map(c => text(c).replace(/\s+/g, ''))).toEqual([
      '全部5',
      '剧情2',
      '特典1',
      '收藏2',
      '道具卡2',
    ]);
    // 角色卡折叠状态下就能直接看到本卡各类型张数
    expect(find(root, '.gal-gstat').map(s => text(s).replace(/\s+/g, ''))).toEqual([
      '剧情2',
      '特典1',
      '收藏2',
      '道具卡2',
    ]);

    await click(find(root, '.gal-fold-trigger')[0]);
    expect(find(root, '.gal-thumb')).toHaveLength(5);
    const marksAll = find(root, '.gal-corner-mark');
    expect(marksAll.filter(m => String(m.props.class).includes('is-fav'))).toHaveLength(2);
    expect(marksAll.filter(m => String(m.props.class).includes('is-bonus'))).toHaveLength(1);
    expect(marksAll.filter(m => String(m.props.class).includes('is-prop'))).toHaveLength(2);

    // 切到「道具卡」仅展示 2 张道具卡，其中被收藏的仍保留双角标
    await click(chips[4]);
    expect(find(root, '.gal-thumb')).toHaveLength(2);
    expect(find(root, '.gal-badge').map(text)).toEqual(['2 / 5']);
    const marksProp = find(root, '.gal-corner-mark');
    expect(marksProp.filter(m => String(m.props.class).includes('is-fav'))).toHaveLength(1);
    expect(marksProp.filter(m => String(m.props.class).includes('is-prop'))).toHaveLength(2);
  });

  it('inherits browse filter into management multi-select exclusion, protects favorited props, and renames clear button to 取消', async () => {
    const root = await mount();
    // 浏览态切到「道具卡」再点「管理」
    await click(find(root, '.gal-fchip')[4]);
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-fold-trigger')[0]);

    // 浏览筛选条隐藏，操作条内切为多选排除条；按钮文案为「取消」
    expect(find(root, '.gal-filterbar')).toHaveLength(0);
    expect(find(root, '.gal-manage-filter')).toHaveLength(1);
    expect(text(find(root, '.gal-clear-sel-btn')[0]).trim()).toBe('取消');

    // 默认开启「排除已收藏」→ 2 张道具卡中被收藏的 image-4.png 被隐藏保护，只剩未收藏的 image-3.png；角色卡副行同步显示待操作数与已保护数
    expect(find(root, '.gal-thumb')).toHaveLength(1);
    expect(find(root, '.gal-badge').map(text)).toEqual(['1 / 5']);
    expect(find(root, '.gal-gstat').map(s => text(s).replace(/\s+/g, ''))).toEqual([
      '道具卡1',
      '已保4',
    ]);

    // 整组全选只选中未收藏的道具卡 image-3.png
    await change(find(root, '.gal-group-check')[0].children[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1');

    // 点「取消」仅取消勾选，绝不删图
    await click(find(root, '.gal-clear-sel-btn')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('0');
    expect(vi.mocked(deleteImageFileOnly)).not.toHaveBeenCalled();

    // 重新全选并删除 → 只删除 image-3.png，不误删已收藏道具卡 image-4.png
    await change(find(root, '.gal-group-check')[0].children[0]);
    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();
    expect(vi.mocked(deleteImageFileOnly).mock.calls.map(c => c[0])).toEqual([kProp]);
    expect(vi.mocked(confirmDialog).mock.calls[0][0].text).toContain('剧情道具卡：1 张');
  });

  it('prunes hidden selections when filter changes and shows full breakdown when deleting protected items', async () => {
    const root = await mount();
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-fold-trigger')[0]);

    // 取消「排除已收藏」让全部 5 张（含收藏/特典/道具卡）可见，折叠角色卡同步醒目提示「含收藏 2」
    await click(find(root, '.gal-mchip-fav')[0]);
    expect(find(root, '.gal-thumb')).toHaveLength(5);
    expect(find(root, '.gal-gstat').map(s => text(s).replace(/\s+/g, ''))).toContain('含收藏2');
    // 管理态缩略图角标依然常显
    const marksSel = find(root, '.gal-corner-mark');
    expect(marksSel.filter(m => String(m.props.class).includes('is-fav'))).toHaveLength(2);
    expect(marksSel.filter(m => String(m.props.class).includes('is-bonus'))).toHaveLength(1);
    expect(marksSel.filter(m => String(m.props.class).includes('is-prop'))).toHaveLength(2);

    // 整组全选 5 张，然后重新开启「排除已收藏」→ 被隐藏的 2 张收藏图立刻从选中里踢掉（防幽灵删除）
    await change(find(root, '.gal-group-check')[0].children[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('5');
    await click(find(root, '.gal-mchip-fav')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('3');

    // 再关掉排除已收藏，全选 5 张并点删除，检查确认弹窗里的完整分类明细提示
    await click(find(root, '.gal-mchip-fav')[0]);
    await change(find(root, '.gal-group-check')[0].children[0]);
    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();
    const confirmText = vi.mocked(confirmDialog).mock.calls[0][0].text;
    expect(confirmText).toContain('已收藏图片：2 张');
    expect(confirmText).toContain('特典盲盒：1 张');
    expect(confirmText).toContain('剧情道具卡：2 张');
  });

  it('verifies unresolved legacy sidecars before deletion and auto-protects hidden legacy bonus & prop images', async () => {
    // 模拟 3 张从未被索引过的存量老图（未展开直接全选删除）
    settings.favoriteImages = [];
    settings.imageKinds = {};
    vi.mocked(listUserImages).mockResolvedValue(['old-story.png', 'old-bonus.png', 'old-prop.png']);
    vi.mocked(sidecarPathFor).mockImplementation(p => `/user/files/${p.split('/').pop()!.replace('.png', '.json')}`);
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('bonus_stamp_album_v1.json')) {
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }
      if (url.includes('old-bonus.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            prompt: '<bbi_image>1girl<bonus>{"id":"b1","title":"雪夜特典","category":"daily"}</bonus></bbi_image>',
          }),
        } as Response;
      }
      if (url.includes('old-prop.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            prompt: '<bbi_image>no humans<prop>{"layout":"excerpt","material":"parchment","title":"密信"}</prop></bbi_image>',
          }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ prompt: '<bbi_image>1girl, smiling</bbi_image>' }),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const root = await mount();
    // 浏览态先切到「剧情」，不展开角色，直接进「管理」并勾选整组全选（此时只留剧情、排除特典和道具卡）
    await click(find(root, '.gal-fchip')[1]);
    await click(find(root, '.gal-select-toggle')[0]);
    await change(find(root, '.gal-group-check')[0].children[0]);
    await click(find(root, '.bbi-btn-danger')[0]);
    await flush();

    // 删前核验自动识别并护住存量老特典 + 老道具卡，只删普通剧情图！
    expect(vi.mocked(deleteImageFileOnly).mock.calls.map(c => c[0])).toEqual([
      keyOf(alpha, 'old-story.png'),
    ]);
    const confirmText = vi.mocked(confirmDialog).mock.calls[0][0].text;
    expect(confirmText).toContain('1 张存量特典盲盒');
    expect(confirmText).toContain('1 张存量剧情道具卡');
  });
});
