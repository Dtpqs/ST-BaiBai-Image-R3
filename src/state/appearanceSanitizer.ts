import type {
  AppearanceSettings,
  AppearanceSlot,
  CustomAppearancePack,
} from '@/state/appearanceThemes';

/**
 * 自定义美化主题包（队列浮条 / 楼层折叠条 / 盲盒外观）安全引擎：
 *
 * 1. 不走脆弱正则去改酒馆正文，全部走结构化数据绑定 + 独立 ShadowRoot 局部渲染；
 * 2. 严禁任何脚本、事件处理器、iframe、外部样式表加载与危险协议 URL；
 * 3. CSS 剥离 @import / expression / javascript: 等危险语法，并将 position: fixed 降级为 absolute，
 *    配合宿主容器 contain + max-height 防爆边界，从根上杜绝「主题包撑爆楼层或劫持全屏」；
 * 4. 完整支持单件主题包（仅队列 / 仅折叠条 / 仅盲盒）与成套合集包 JSON 导入导出。
 */

export const APPEARANCE_PACK_FORMAT = 'bbi-appearance-pack';
export const APPEARANCE_PACK_SCHEMA_VERSION = 1;

/** 单条主题包 HTML / CSS 字符上限，防止超大恶意文件或超重 dataURL 拖慢渲染。 */
export const MAX_PACK_HTML_LENGTH = 32_000;
export const MAX_PACK_CSS_LENGTH = 48_000;
export const MAX_CUSTOM_PACKS = 80;

const ALLOWED_HTML_TAGS = new Set([
  'div',
  'span',
  'p',
  'section',
  'article',
  'header',
  'footer',
  'small',
  'strong',
  'em',
  'b',
  'i',
  'u',
  's',
  'sub',
  'sup',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'img',
  'figure',
  'figcaption',
  'mark',
  'code',
  'kbd',
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'title',
  'desc',
]);

const FORBIDDEN_BLOCK_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'textarea',
  'select',
  'option',
  'button',
  'link',
  'meta',
  'base',
  'head',
  'html',
  'body',
  'foreignobject',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'portal',
  'noscript',
]);

const ALLOWED_COMMON_ATTRS = new Set([
  'class',
  'id',
  'title',
  'role',
  'aria-label',
  'aria-hidden',
  'style',
  'dir',
  'lang',
]);

const ALLOWED_IMG_ATTRS = new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding']);

const ALLOWED_SVG_ATTRS = new Set([
  'viewbox',
  'width',
  'height',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'fill-opacity',
  'fill-rule',
  'clip-rule',
  'opacity',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'preserveaspectratio',
  'xmlns',
  'clip-path',
  'mask',
]);

const SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'title',
  'desc',
]);

/** 判断图片/CSS url() 地址是否安全。允许相对路径、http(s)、以及位图 dataURL（严禁 svg/html/js dataURL）。 */
export function isSafeAssetUrl(raw: string): boolean {
  const value = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!value) return false;
  // 去掉控制字符与空白后再检查协议，防止 `java\tscript:` 绕过
  const compact = value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    compact.startsWith('javascript:') ||
    compact.startsWith('vbscript:') ||
    compact.startsWith('file:') ||
    compact.startsWith('blob:')
  ) {
    return false;
  }
  if (compact.startsWith('data:')) {
    return /^data:image\/(png|jpe?g|webp|gif|avif);base64,[a-z0-9+/=]+$/i.test(compact);
  }
  if (compact.startsWith('http://') || compact.startsWith('https://')) {
    return true;
  }
  // 仅允许相对路径或酒馆本地站内路径（不带未知协议前缀）
  if (compact.startsWith('/') || compact.startsWith('./') || compact.startsWith('../')) {
    return !compact.startsWith('//');
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(compact);
}

/** 清洗内联 style 属性值，阻断 expression / url(javascript:) / position:fixed。 */
export function sanitizeInlineStyle(raw: string): string {
  if (!raw) return '';
  let out = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/behavior\s*:[^;]*/gi, '')
    .replace(/-moz-binding\s*:[^;]*/gi, '')
    .replace(/position\s*:\s*fixed/gi, 'position: absolute');
  out = out.replace(/url\s*\(([^)]*)\)/gi, (_m, inner: string) => {
    const cleaned = String(inner ?? '').trim();
    return isSafeAssetUrl(cleaned) ? `url(${cleaned})` : 'none';
  });
  return out.trim();
}

/**
 * 清洗局部 CSS：
 * - 剥离 @import / @charset / @namespace（禁外部加载）
 * - 剥离 expression() / behavior / -moz-binding / javascript:
 * - 校验所有 url(...)，禁止非法协议与 svg/html dataURL
 * - 将 position: fixed 降级为 position: absolute，防主题包逃逸占满整个酒馆屏幕
 */
export function sanitizeThemeCss(rawCss: string): string {
  if (typeof rawCss !== 'string') return '';
  let css = rawCss.slice(0, MAX_PACK_CSS_LENGTH);
  // 剥离可能的闭合 </style> 注入痕迹
  css = css.replace(/<\/?style\b[^>]*>/gi, '');
  // 剥离注释中的畸形字符（保留普通可读性，先清理危险规则）
  css = css.replace(/@import\b[^;{}]*(?:;|$)/gi, '');
  css = css.replace(/@charset\b[^;{}]*(?:;|$)/gi, '');
  css = css.replace(/@namespace\b[^;{}]*(?:;|$)/gi, '');
  css = css.replace(/expression\s*\([^)]*\)/gi, '');
  css = css.replace(/behavior\s*:[^;{}]*/gi, '');
  css = css.replace(/-moz-binding\s*:[^;{}]*/gi, '');
  css = css.replace(/position\s*:\s*fixed\b/gi, 'position: absolute');
  css = css.replace(/url\s*\(([^)]*)\)/gi, (_m, inner: string) => {
    const cleaned = String(inner ?? '').trim();
    if (cleaned.startsWith('#') || cleaned.startsWith("'#") || cleaned.startsWith('"#')) {
      return `url(${cleaned})`;
    }
    return isSafeAssetUrl(cleaned) ? `url(${cleaned})` : 'none';
  });
  return css.trim();
}

function sanitizeDomElement(el: Element): void {
  const tag = el.tagName.toLowerCase();
  if (FORBIDDEN_BLOCK_TAGS.has(tag)) {
    el.remove();
    return;
  }

  // 先递归处理子节点（倒序或拷贝数组防实时列表移位）
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 8) {
      // 注释节点直接移除
      child.parentNode?.removeChild(child);
    } else if (child.nodeType === 1) {
      sanitizeDomElement(child as Element);
    }
  }

  if (!ALLOWED_HTML_TAGS.has(tag)) {
    // 非白名单但非危险块标签：展开其已清洗的子文本/子节点，移除外层标签
    const parent = el.parentNode;
    if (parent) {
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
    }
    return;
  }

  const isSvg = SVG_TAGS.has(tag);
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const val = attr.value;
    if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'xlink:href') {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name.startsWith('data-')) {
      // 允许安全的 data-* 展示钩子
      continue;
    }
    const allowed =
      ALLOWED_COMMON_ATTRS.has(name) ||
      (tag === 'img' && ALLOWED_IMG_ATTRS.has(name)) ||
      (isSvg && ALLOWED_SVG_ATTRS.has(name));
    if (!allowed) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'src') {
      if (!isSafeAssetUrl(val)) el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'style') {
      const cleanedStyle = sanitizeInlineStyle(val);
      if (cleanedStyle) el.setAttribute('style', cleanedStyle);
      else el.removeAttribute('style');
    }
  }
}

/** 无 DOM 环境（如纯 Node 单测）回退清洗，确保在非浏览器测试中同样严格拦截脚本与事件属性。 */
function sanitizeHtmlFallback(rawHtml: string): string {
  let html = rawHtml.slice(0, MAX_PACK_HTML_LENGTH);
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const bad of FORBIDDEN_BLOCK_TAGS) {
    const pairRe = new RegExp(`<${bad}\\b[^>]*>[\\s\\S]*?<\\/${bad}>`, 'gi');
    const singleRe = new RegExp(`<\\/?${bad}\\b[^>]*>`, 'gi');
    html = html.replace(pairRe, '').replace(singleRe, '');
  }
  // 剔除内联事件处理器与危险协议
  html = html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  html = html.replace(/\s+(?:href|src|xlink:href)\s*=\s*(['"]?)\s*(?:javascript:|vbscript:|data:text\/html|data:image\/svg\+xml)[^'">\s]*\1/gi, '');
  return html.trim();
}

/** 严格白名单清洗 HTML 模板（优先使用浏览器原生 DOMParser，Node 环境回退正则清洗）。 */
export function sanitizeThemeHtml(rawHtml: string): string {
  if (typeof rawHtml !== 'string') return '';
  const sliced = rawHtml.slice(0, MAX_PACK_HTML_LENGTH);
  if (typeof DOMParser === 'undefined') {
    return sanitizeHtmlFallback(sliced);
  }
  try {
    const doc = new DOMParser().parseFromString(`<body>${sliced}</body>`, 'text/html');
    const body = doc.body;
    if (!body) return sanitizeHtmlFallback(sliced);
    for (const child of Array.from(body.childNodes)) {
      if (child.nodeType === 8) {
        child.parentNode?.removeChild(child);
      } else if (child.nodeType === 1) {
        sanitizeDomElement(child as Element);
      }
    }
    return body.innerHTML.trim();
  } catch {
    return sanitizeHtmlFallback(sliced);
  }
}

/** HTML 实体转义：占位符注入动态文案时必须先转义，防止动态剧情文字破坏主题 HTML 结构。 */
export function escapeHtmlText(value: string | number | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 将已清洗的主题包 HTML 模板中的 `{{key}}` 占位符替换为转义后的实时数据。
 * 未知占位符替换为空串，避免页面露出丑陋的原始花括号。
 */
export function renderSafeThemeTemplate(
  sanitizedHtml: string,
  tokens: Record<string, string | number | undefined | null>,
): string {
  if (!sanitizedHtml) return '';
  return sanitizedHtml.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    if (!(key in tokens)) return '';
    return escapeHtmlText(tokens[key]);
  });
}

/** 独立 ShadowRoot 内置的尺寸防爆与基础重置样式（保证任何主题包都不会撑爆楼层或遮挡全屏）。 */
export function buildShadowSafetyCss(slot: AppearanceSlot): string {
  const maxBox =
    slot === 'bar'
      ? 'max-width: 100%; max-height: 120px;'
      : slot === 'queue'
        ? 'max-width: min(92vw, 340px); max-height: 168px;'
        : 'max-width: min(100%, 340px); max-height: 260px;';

  return `
:host {
  display: block;
  width: ${slot === 'bar' ? '100%' : 'fit-content'};
  ${maxBox}
  contain: layout style;
  font-family: var(--bbi-font-sans, system-ui, -apple-system, sans-serif);
  color: var(--bbi-ink, #1f2937);
  box-sizing: border-box;
  user-select: none;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.bbi-ct-root {
  position: relative;
  width: ${slot === 'bar' ? '100%' : 'auto'};
  ${maxBox}
  overflow: hidden;
  transform: translateZ(0);
}
.bbi-ct-root img {
  max-width: 100%;
  max-height: 100%;
  pointer-events: none;
}
`.trim();
}

/* ================= 主题包文件（.json）解析、序列化与合集导入 ================= */

export interface AppearancePackFileItem {
  id?: string;
  slot: AppearanceSlot;
  name: string;
  author?: string;
  description?: string;
  animated?: boolean;
  html: string;
  css: string;
}

export interface AppearancePackFile {
  type: typeof APPEARANCE_PACK_FORMAT;
  schemaVersion: number;
  /** 合集包名称（单件包可空） */
  bundleName?: string;
  author?: string;
  description?: string;
  exportedAt?: string;
  items: AppearancePackFileItem[];
}

export function isValidAppearanceSlot(v: unknown): v is AppearanceSlot {
  return v === 'queue' || v === 'bar' || v === 'bonus';
}

function makePackId(slot: AppearanceSlot): string {
  return `ap_${slot}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/** 规范化单条自定义主题包（用于 hydrate 读取与导入清洗）。 */
export function normalizeCustomAppearancePack(raw: unknown): CustomAppearancePack | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isValidAppearanceSlot(r.slot)) return null;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 40) : '';
  if (!name) return null;
  const html = sanitizeThemeHtml(typeof r.html === 'string' ? r.html : '');
  const css = sanitizeThemeCss(typeof r.css === 'string' ? r.css : '');
  if (!html) return null;
  const id =
    typeof r.id === 'string' && r.id.trim() && r.id.trim().length <= 80
      ? r.id.trim()
      : makePackId(r.slot);
  const author = typeof r.author === 'string' ? r.author.trim().slice(0, 32) : undefined;
  const description = typeof r.description === 'string' ? r.description.trim().slice(0, 160) : undefined;
  const bundleId = typeof r.bundleId === 'string' && r.bundleId.trim() ? r.bundleId.trim().slice(0, 64) : undefined;
  const bundleName = typeof r.bundleName === 'string' && r.bundleName.trim() ? r.bundleName.trim().slice(0, 40) : undefined;
  const animated =
    typeof r.animated === 'boolean'
      ? r.animated
      : /@keyframes\b|animation\s*:|transition\s*:/i.test(css);
  const createdAt =
    typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
  return {
    id,
    slot: r.slot,
    name,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    animated,
    html,
    css,
    ...(bundleId ? { bundleId } : {}),
    ...(bundleName ? { bundleName } : {}),
    createdAt,
  };
}

/** 根据 HTML 模板中的占位符与元标记自动推导美化样式归属部位（queue / bar / bonus）。 */
export function detectAppearanceSlot(rawHtml: string, rawCss = '', fileName = ''): AppearanceSlot {
  const combined = `${rawHtml}\n${rawCss}`;
  // 1. 显式注释或 data-slot 声明优先（如 <!-- bbi-slot: bonus --> 或 data-bbi-slot="queue"）
  const explicit = combined.match(/(?:bbi-slot|data-slot)\s*[:=]\s*["']?\s*(queue|bar|bonus)\b/i);
  if (explicit) {
    return explicit[1].toLowerCase() as AppearanceSlot;
  }
  // 2. 按专属占位符精准识别
  if (/\{\{\s*(?:running|queued|total|detail|state)\s*\}\}/.test(rawHtml)) {
    return 'queue';
  }
  if (/\{\{\s*(?:ready|titles|busy)\s*\}\}/.test(rawHtml)) {
    return 'bonus';
  }
  if (/\{\{\s*(?:title|badge|count|status)\s*\}\}/.test(rawHtml)) {
    // 若同时含拆盒阶段状态钩子，优先归为盲盒外观
    if (/data-phase\s*=\s*["']?(?:charging|bursting)/i.test(combined)) return 'bonus';
    return 'bar';
  }
  // 3. 文件名关键字兜底
  const lowerName = fileName.toLowerCase();
  if (/盲盒|bonus|blindbox|gacha|orrery/.test(lowerName)) return 'bonus';
  if (/队列|浮条|摆件|queue|orb/.test(lowerName)) return 'queue';
  return 'bar';
}

/**
 * 统一导入解析入口：同时支持
 * 1. 标准单件 / 合集主题包（.json）；
 * 2. 单文件独立样式（.html，自动提取 <style> 与正文并智能识别队列挂件 / 折叠挂件 / 盲盒外观）。
 */
export function parseAppearanceImportFile(
  text: string,
  fileName = '',
): {
  kind: 'bundle' | 'single';
  bundleName?: string;
  author?: string;
  items: CustomAppearancePack[];
} {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('文件内容为空');
  }
  const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[') || /\.json$/i.test(fileName);
  if (looksJson) {
    // 兼容顶层直接是数组 [...]
    if (trimmed.startsWith('[')) {
      const wrapped = JSON.stringify({ items: JSON.parse(trimmed) });
      const parsed = parseAppearancePackJson(wrapped);
      return {
        kind: parsed.items.length > 1 ? 'bundle' : 'single',
        ...parsed,
      };
    }
    const parsed = parseAppearancePackJson(trimmed);
    return {
      kind: parsed.items.length > 1 ? 'bundle' : 'single',
      ...parsed,
    };
  }

  // 单文件 HTML 解析：抽取全部 <style> 合并为局部 CSS，其余主体作 HTML 模板
  const styles: string[] = [];
  const htmlWithoutStyle = trimmed.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssText: string) => {
    if (cssText && cssText.trim()) styles.push(cssText.trim());
    return '';
  });
  const bodyMatch = htmlWithoutStyle.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const rawBody = (bodyMatch ? bodyMatch[1] : htmlWithoutStyle).trim();
  const titleMatch = trimmed.match(/<title\b[^>]*>([^<]+)<\/title>/i);
  const fallbackName = fileName.replace(/\.[^.]+$/, '').trim() || '导入样式';
  const name = (titleMatch?.[1]?.trim() || fallbackName).slice(0, 40);
  const css = styles.join('\n\n');
  const slot = detectAppearanceSlot(trimmed, css, fileName);

  const item = normalizeCustomAppearancePack({
    slot,
    name,
    html: rawBody,
    css,
  });
  if (!item) {
    throw new Error('未能从该 HTML 文件中提取到有效的可视化样式内容');
  }
  return { kind: 'single', items: [item] };
}

/** 解析用户导入的主题包 JSON（支持单件包对象，也支持 `items: [...]` 成套合集包；缺 slot 时自动推导）。 */
export function parseAppearancePackJson(text: string): {
  bundleName?: string;
  author?: string;
  items: CustomAppearancePack[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSON 格式无效，请确认导入的是柏宝绘美化样式或主题包（.json / .html）');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('文件内容不是有效的美化主题包对象');
  }
  const obj = parsed as Record<string, unknown>;
  const bundleName =
    typeof obj.bundleName === 'string' && obj.bundleName.trim()
      ? obj.bundleName.trim().slice(0, 40)
      : undefined;
  const rootAuthor =
    typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim().slice(0, 32) : undefined;
  const bundleId = bundleName ? `bdl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` : undefined;

  let rawItems: unknown[] = [];
  if (Array.isArray(obj.items)) {
    rawItems = obj.items;
  } else if (typeof obj.html === 'string') {
    // 兼容单件扁平对象（缺 slot 时自动识别）
    rawItems = [obj];
  } else {
    throw new Error('未识别到美化样式内容（需要包含 items 数组，或单件 name / html 字段）');
  }

  const items: CustomAppearancePack[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const inferredSlot = isValidAppearanceSlot(r.slot)
      ? r.slot
      : detectAppearanceSlot(
          typeof r.html === 'string' ? r.html : '',
          typeof r.css === 'string' ? r.css : '',
          typeof r.name === 'string' ? r.name : '',
        );
    const normalized = normalizeCustomAppearancePack({
      ...r,
      slot: inferredSlot,
      author: typeof r.author === 'string' && r.author.trim() ? r.author : rootAuthor,
      bundleId: r.bundleId || (rawItems.length > 1 ? bundleId : undefined),
      bundleName: r.bundleName || (rawItems.length > 1 ? bundleName : undefined),
    });
    if (normalized) items.push(normalized);
  }

  if (!items.length) {
    throw new Error('主题包中没有通过安全校验的可用样式（请检查 name 与 html 字段是否非空）');
  }
  return { bundleName, author: rootAuthor, items };
}

/** 序列化单个或多个美化包为可分享的标准 `.json` 文件。 */
export function serializeAppearancePack(
  packs: CustomAppearancePack[],
  meta?: { bundleName?: string; author?: string; description?: string },
): string {
  const payload: AppearancePackFile = {
    type: APPEARANCE_PACK_FORMAT,
    schemaVersion: APPEARANCE_PACK_SCHEMA_VERSION,
    ...(meta?.bundleName?.trim() ? { bundleName: meta.bundleName.trim() } : {}),
    ...(meta?.author?.trim() ? { author: meta.author.trim() } : {}),
    ...(meta?.description?.trim() ? { description: meta.description.trim() } : {}),
    exportedAt: new Date().toISOString(),
    items: packs.map(p => ({
      id: p.id,
      slot: p.slot,
      name: p.name,
      ...(p.author ? { author: p.author } : {}),
      ...(p.description ? { description: p.description } : {}),
      animated: !!p.animated,
      html: p.html,
      css: p.css,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

/** 判断导入条目是否与本地已有自定义样式同名/同 ID 冲突。 */
export function hasAppearancePackConflict(
  existing: readonly CustomAppearancePack[],
  incoming: CustomAppearancePack,
): boolean {
  return existing.some(
    p => p.slot === incoming.slot && (p.id === incoming.id || p.name === incoming.name),
  );
}

/** 将解析后的主题包合入现有配置（支持同名覆盖、跳过、另存副本与全量替换，严守容量上限）。 */
export function mergeImportedAppearancePacks(
  current: AppearanceSettings,
  incoming: CustomAppearancePack[],
  dupStrategy: 'overwrite' | 'copy' | 'skip' = 'overwrite',
  mode: 'merge' | 'replace' = 'merge',
): {
  nextPacks: CustomAppearancePack[];
  addedIds: string[];
  overwrittenIds: string[];
  skippedCount: number;
  skippedOverflow: number;
} {
  const nextPacks = mode === 'replace' ? [] : current.customPacks.map(p => ({ ...p }));
  const addedIds: string[] = [];
  const overwrittenIds: string[] = [];
  let skippedCount = 0;
  let skippedOverflow = 0;

  for (const item of incoming) {
    const sameIdx = nextPacks.findIndex(
      p => p.slot === item.slot && (p.id === item.id || p.name === item.name),
    );
    if (sameIdx >= 0 && dupStrategy === 'skip') {
      skippedCount++;
      continue;
    }
    if (sameIdx >= 0 && dupStrategy === 'overwrite') {
      const keepId = nextPacks[sameIdx].id;
      nextPacks[sameIdx] = { ...item, id: keepId };
      overwrittenIds.push(keepId);
      continue;
    }
    if (nextPacks.length >= MAX_CUSTOM_PACKS) {
      skippedOverflow++;
      skippedCount++;
      continue;
    }
    let finalName = item.name;
    if (sameIdx >= 0) {
      let suffix = 2;
      while (nextPacks.some(p => p.slot === item.slot && p.name === `${item.name} (${suffix})`)) {
        suffix++;
      }
      finalName = `${item.name} (${suffix})`;
    }
    const uniqueId = nextPacks.some(p => p.id === item.id) ? makePackId(item.slot) : item.id;
    nextPacks.push({ ...item, id: uniqueId, name: finalName });
    addedIds.push(uniqueId);
  }

  return { nextPacks, addedIds, overwrittenIds, skippedCount, skippedOverflow };
}

/* ================= 主题包制作模板与说明（方便分享与二次创作） ================= */

export const APPEARANCE_PLACEHOLDER_GUIDE = [
  {
    slot: 'queue' as AppearanceSlot,
    title: '队列挂件（slot: "queue"）',
    sizeLimit: '建议小摆件造型 56~84px 或紧凑胶囊（硬上限 340×168px）',
    tokens: [
      { token: '{{state}}', desc: '当前状态词（绘图中 / 排队中 / 写词中 / 盲盒中 / 重试中 / 已完成）' },
      { token: '{{progress}}', desc: '本轮生图进度（多图如「1/3」，单图「1」，写词中「…」）' },
      { token: '{{label}}', desc: '精简进度摘要（如「绘制 1 · 排队 2」）' },
      { token: '{{running}}', desc: '正在执行的任务数' },
      { token: '{{queued}}', desc: '排队等待的任务数' },
      { token: '{{total}}', desc: '全部在途任务总数（适合做角落数字小标）' },
      { token: '{{detail}}', desc: '当前首个任务说明（如「#12楼 正在出图」）' },
    ],
    attrs: '根节点自动挂 data-phase="running|queued|planning|done"、data-busy="1|0"',
  },
  {
    slot: 'bar' as AppearanceSlot,
    title: '楼层折叠挂件（slot: "bar"）',
    sizeLimit: '宽度自适应楼层，建议高度 24~36px 纤薄装饰比例（硬上限 120px）',
    tokens: [
      { token: '{{title}}', desc: '主文案或报错信息（无需展示时可省略）' },
      { token: '{{status}}', desc: '当前状态（已生成 / 生成中 / 排队中 / 待生成 / 出错）' },
      { token: '{{count}}', desc: '多张时的张数（如「3 张」，单张为空）' },
      { token: '{{badge}}', desc: '卡片类型标签（插画 / 漫画 / 特典）' },
      { token: '{{phase}}', desc: '状态标识（ready / generating / queued / pending / stale / error）' },
    ],
    attrs: '根节点自动挂 data-phase="..."、data-busy="1|0"、data-error="1|0"',
  },
  {
    slot: 'bonus' as AppearanceSlot,
    title: '盲盒折叠外观（slot: "bonus"）',
    sizeLimit: '居中展示舞台，建议宽度 200~280px、高度 120~180px（硬上限 340×260px）',
    tokens: [
      { token: '{{status}}', desc: '盲盒状态提示（如「点击拆封 · 2 帧」或「绘制中 1/2…」）' },
      { token: '{{count}}', desc: '本楼盲盒总张数' },
      { token: '{{ready}}', desc: '已出图张数' },
      { token: '{{busy}}', desc: '正在绘制张数' },
      { token: '{{titles}}', desc: '本楼盲盒题材名（顿号拼接）' },
      { token: '{{phase}}', desc: '拆盒动画阶段（idle / charging / bursting）' },
    ],
    attrs: '根节点自动挂 data-phase="idle|charging|bursting"、data-busy="1|0"，适合用 CSS 写动态开盒光效',
  },
];

/** 一键生成可直接导入测试的「三件套制作示例包」（含队列 + 折叠条 + 动态盲盒）。 */
export function buildStarterTemplateBundleJson(): string {
  const sample: AppearancePackFile & { _guide: Record<string, unknown> } = {
    type: APPEARANCE_PACK_FORMAT,
    schemaVersion: APPEARANCE_PACK_SCHEMA_VERSION,
    bundleName: '霜蓝信笺·示例三件套',
    author: '你的署名',
    description: '柏宝绘美化三件套制作模板（队列挂件 + 折叠挂件 + 盲盒外观），可直接导入或修改后分享。',
    exportedAt: new Date().toISOString(),
    _guide: {
      note: '通用制作模板：支持单件 .json / .html 导入，也支持本文件这样的多件合集 .json 导入。导入时自动剥离脚本并在独立 Shadow DOM 中安全渲染。',
      staticAndMediaHint:
        '不限动静态与 2D/3D：想做纯静态盲盒或静态挂件，直接删掉 CSS 中的 @keyframes / [data-phase] 动效，或直接放入静态卡片、SVG、<img> 图片（支持 https:// 外链、酒馆站内相对路径或 png/jpg/webp/gif 的 data:image base64）即可通用。',
      singleItemHint: '若只想做其中 1 个部位，删除 items 数组中不需要的条目即可，或直接写单个 .html 文件导入（顶部加注释 <!-- bbi-slot: queue|bar|bonus --> 指定部位，未写时自动识别）。',
      placeholders: APPEARANCE_PLACEHOLDER_GUIDE,
    },
    items: [
      {
        slot: 'queue',
        name: '霜蓝信笺·队列挂件',
        author: '你的署名',
        description: '磨砂霜蓝信笺挂件，带柔和星点脉冲',
        animated: true,
        html: `<div class="q-card">
  <span class="q-dot"></span>
  <div class="q-main">
    <div class="q-top"><span class="q-state">{{state}}</span><span class="q-num">{{total}}</span></div>
    <div class="q-sub">{{label}}</div>
  </div>
</div>`,
        css: `.q-card {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 196px;
  padding: 8px 14px;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(242, 248, 255, 0.94), rgba(226, 239, 255, 0.92));
  border: 1px solid rgba(114, 162, 224, 0.42);
  box-shadow: 0 8px 22px rgba(40, 82, 138, 0.14);
  color: #1f3554;
}
.q-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #4e90e8;
  box-shadow: 0 0 0 0 rgba(78, 144, 232, 0.55);
  animation: q-pulse 1.8s ease-out infinite;
  flex-shrink: 0;
}
.q-main { min-width: 0; flex: 1; }
.q-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.q-state { font-size: 12px; font-weight: 700; letter-spacing: 0.03em; }
.q-num {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(78, 144, 232, 0.14);
  color: #2c65b5;
  font-weight: 700;
}
.q-sub {
  margin-top: 2px;
  font-size: 11px;
  color: #536f94;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@keyframes q-pulse {
  0% { box-shadow: 0 0 0 0 rgba(78, 144, 232, 0.55); }
  70% { box-shadow: 0 0 0 7px rgba(78, 144, 232, 0); }
  100% { box-shadow: 0 0 0 0 rgba(78, 144, 232, 0); }
}`,
      },
      {
        slot: 'bar',
        name: '霜蓝信笺·折叠条',
        author: '你的署名',
        description: '同套冰透信笺书签折叠条，自动区分待生成/生成中/报错态',
        animated: true,
        html: `<div class="f-bar">
  <span class="f-seal">❄</span>
  <span class="f-badge">{{badge}}</span>
  <span class="f-title">{{title}}</span>
  <span class="f-count">{{count}}</span>
  <span class="f-arrow">▾</span>
</div>`,
        css: `.f-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 38px;
  padding: 6px 12px;
  border-radius: 12px;
  background: linear-gradient(90deg, rgba(240, 247, 255, 0.92), rgba(230, 241, 255, 0.88));
  border: 1px solid rgba(114, 162, 224, 0.36);
  color: #243b5a;
  font-size: 12px;
}
.f-seal { color: #5492e6; font-size: 13px; flex-shrink: 0; }
.f-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(84, 146, 230, 0.14);
  color: #2f69ba;
  font-size: 10.5px;
  font-weight: 600;
}
.f-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.f-count { font-size: 11px; color: #5b789e; flex-shrink: 0; }
.f-arrow { color: #6f94c4; font-size: 11px; flex-shrink: 0; }
.bbi-ct-root[data-busy='1'] .f-seal { animation: f-spin 2.2s linear infinite; }
.bbi-ct-root[data-error='1'] .f-bar { border-color: rgba(217, 83, 79, 0.45); color: #9c2b27; }
@keyframes f-spin { to { transform: rotate(360deg); } }`,
      },
      {
        slot: 'bonus',
        name: '霜蓝信笺·火漆信封盲盒',
        author: '你的署名',
        description: '静态悬浮微动效信封，点击拆封时火漆发光蓄力',
        animated: true,
        html: `<div class="env-stage">
  <div class="env-body">
    <div class="env-flap"></div>
    <div class="env-wax">❄</div>
  </div>
  <div class="env-pill">{{status}}</div>
</div>`,
        css: `.env-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 14px 20px 10px;
}
.env-body {
  position: relative;
  width: 118px;
  height: 76px;
  border-radius: 10px;
  background: linear-gradient(155deg, #f7fbff 0%, #dcebff 100%);
  border: 1.5px solid rgba(102, 154, 224, 0.55);
  box-shadow: 0 10px 24px rgba(56, 100, 166, 0.18);
  animation: env-float 3.2s ease-in-out infinite;
  transition: transform 0.35s ease, box-shadow 0.35s ease;
}
.env-flap {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 44px;
  background: linear-gradient(180deg, rgba(182, 214, 255, 0.72), rgba(235, 245, 255, 0.35));
  clip-path: polygon(0 0, 100% 0, 50% 100%);
}
.env-wax {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 28px;
  height: 28px;
  transform: translate(-50%, -44%);
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #8ec2ff, #427ed4);
  color: #fff;
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 3px 10px rgba(66, 126, 212, 0.45);
}
.env-pill {
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(242, 248, 255, 0.92);
  border: 1px solid rgba(114, 162, 224, 0.38);
  color: #254166;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.bbi-ct-root[data-phase='charging'] .env-body {
  transform: scale(1.07);
  box-shadow: 0 0 26px rgba(96, 164, 255, 0.65);
}
.bbi-ct-root[data-phase='bursting'] .env-body {
  transform: scale(1.16) translateY(-6px);
  opacity: 0.25;
}
@keyframes env-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-5px); }
}`,
      },
    ],
  };
  return JSON.stringify(sample, null, 2);
}
