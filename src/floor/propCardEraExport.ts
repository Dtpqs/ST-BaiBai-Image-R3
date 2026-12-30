import {
  PROP_MOUNT_CAPABLE_SKINS,
  propSkinEra,
  type PropCardMeta,
  type PropCardSkin,
  type ResolvedPropCardStyle,
} from '@/autoTag/immersiveDirector';

interface SkinTheme {
  bg: string;
  bg2?: string;
  border: string;
  fg: string;
  muted: string;
  line: string;
  radius: number;
  font: string;
  isDark?: boolean;
}

const SANS = '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif';
const SERIF = '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif';
const MONO = '"Cascadia Mono", Consolas, monospace';

function resolveSkinTheme(skin: PropCardSkin, spec: ResolvedPropCardStyle): SkinTheme {
  const tone = spec.tone;
  switch (skin) {
    case 'm_phone':
      return tone === 'obsidian'
        ? { bg: '#141923', border: '#2b3446', fg: '#f1f5f9', muted: '#94a3b8', line: '#334155', radius: 36, font: SANS, isDark: true }
        : { bg: '#ffffff', border: '#d5dee9', fg: '#181c24', muted: '#64748b', line: '#e2e8f0', radius: 36, font: SANS };
    case 'm_vinyl':
      if (tone === 'cream') return { bg: '#f5efe2', border: '#d6cbb8', fg: '#1f1b16', muted: '#6b6257', line: 'rgba(31,27,22,0.16)', radius: 8, font: SANS };
      if (tone === 'royal') return { bg: '#131c33', border: '#334e7d', fg: '#f4f4f6', muted: '#a1a1aa', line: 'rgba(255,255,255,0.14)', radius: 8, font: SANS, isDark: true };
      return { bg: '#1a1b20', border: '#323540', fg: '#f4f4f6', muted: '#a1a1aa', line: 'rgba(255,255,255,0.14)', radius: 8, font: SANS, isDark: true };
    case 'm_acrylic':
      if (tone === 'rose') return { bg: '#fff3f8', bg2: '#fce0ef', border: '#ffffff', fg: '#1e293b', muted: '#475569', line: '#e2c4d4', radius: 30, font: SANS };
      if (tone === 'emerald') return { bg: '#eefcf7', bg2: '#d8f4ec', border: '#ffffff', fg: '#1e293b', muted: '#475569', line: '#bddbd2', radius: 30, font: SANS };
      if (tone === 'amber') return { bg: '#fffaf0', bg2: '#fdeac8', border: '#ffffff', fg: '#1e293b', muted: '#475569', line: '#e2d2b4', radius: 30, font: SANS };
      return { bg: '#f5faff', bg2: '#e9ecfc', border: '#ffffff', fg: '#1e293b', muted: '#475569', line: '#cbd5e1', radius: 30, font: SANS };
    case 'm_binder':
      if (tone === 'kraft') return { bg: '#ebd9bc', border: '#bfa074', fg: '#2b1f13', muted: '#5d462e', line: 'rgba(98,70,38,0.28)', radius: 18, font: SANS };
      return { bg: '#fffef9', border: '#d5dce6', fg: '#1f2937', muted: '#526071', line: '#cbd5e1', radius: 18, font: SANS };
    case 'm_polaroid':
      if (tone === 'cream') return { bg: '#f8f2e4', border: '#e5dac3', fg: '#27272a', muted: '#71717a', line: '#e2d8c5', radius: 6, font: SANS };
      if (tone === 'obsidian') return { bg: '#18181b', border: '#32323a', fg: '#f4f4f5', muted: '#a1a1aa', line: '#3f3f46', radius: 6, font: SANS, isDark: true };
      return { bg: '#ffffff', border: '#e4e4e7', fg: '#27272a', muted: '#71717a', line: '#e4e4e7', radius: 6, font: SANS };
    case 'm_receipt':
      return tone === 'cream'
        ? { bg: '#f8f4e8', border: '#d6ccb4', fg: '#18181b', muted: '#71717a', line: '#d4d4d8', radius: 0, font: SANS }
        : { bg: '#fafafa', border: '#d4d4d8', fg: '#18181b', muted: '#71717a', line: '#d4d4d8', radius: 0, font: SANS };
    case 'm_ticket':
      if (tone === 'rose') return { bg: '#fdf5f6', border: '#e5c3ca', fg: '#1e293b', muted: '#78716c', line: '#d9b8bf', radius: 16, font: SANS };
      return { bg: tone === 'cream' ? '#f8f0df' : '#fdfbf5', border: '#d6cbb8', fg: '#1e293b', muted: '#78716c', line: '#d6cbb8', radius: 16, font: SANS };
    case 'm_film':
      return { bg: '#0d1016', border: '#2c3240', fg: '#e5e7eb', muted: '#f59e0b', line: 'rgba(255,255,255,0.14)', radius: 10, font: MONO, isDark: true };
    case 'm_magazine':
      if (tone === 'obsidian') return { bg: '#141417', border: '#2e2e36', fg: '#f8fafc', muted: '#a1a1aa', line: '#3f3f46', radius: 4, font: SANS, isDark: true };
      return { bg: tone === 'cream' ? '#f6efe0' : '#fbfaf7', border: '#d4d0c8', fg: '#141414', muted: '#52525b', line: '#d6d3cb', radius: 4, font: SANS };
    case 'm_window':
      return tone === 'obsidian'
        ? { bg: '#1c222e', bg2: '#141923', border: '#334155', fg: '#e2e8f0', muted: '#94a3b8', line: '#334155', radius: 20, font: SANS, isDark: true }
        : { bg: '#f8fafc', bg2: '#eef3f9', border: '#cbd5e1', fg: '#1e293b', muted: '#64748b', line: '#cbd5e1', radius: 20, font: SANS };
    case 'a_lantern':
      return tone === 'rose'
        ? { bg: '#4b1d1c', bg2: '#2c1111', border: '#96413b', fg: '#f6e6c4', muted: '#d6b68a', line: 'rgba(215,173,102,0.34)', radius: 4, font: SERIF, isDark: true }
        : { bg: '#3b2217', bg2: '#24140d', border: '#7d4e2d', fg: '#f6e6c4', muted: '#c9ae82', line: 'rgba(215,173,102,0.34)', radius: 4, font: SERIF, isDark: true };
    case 'a_zouzhe':
      return { bg: tone === 'amber' ? '#f7e1a8' : '#f6ebd2', border: '#b58d4c', fg: '#2c1f14', muted: '#7a5b39', line: 'rgba(168,50,40,0.3)', radius: 4, font: SERIF };
    case 'a_fanstand':
      return { bg: '#2c1a0e', border: '#c59750', fg: '#f4dfa8', muted: '#cbb084', line: 'rgba(215,178,114,0.34)', radius: 8, font: SERIF, isDark: true };
    case 'a_jade':
      if (tone === 'emerald') return { bg: '#ccebe0', bg2: '#89c4ae', border: '#4d9177', fg: '#17322a', muted: '#3b6457', line: 'rgba(150,119,66,0.38)', radius: 28, font: SERIF };
      if (tone === 'obsidian') return { bg: '#222c2a', bg2: '#131a19', border: '#5b736b', fg: '#e7ece9', muted: '#9eb3aa', line: 'rgba(212,175,95,0.36)', radius: 28, font: SERIF, isDark: true };
      if (tone === 'amber') return { bg: '#f5e6bf', bg2: '#d5b56e', border: '#b58d42', fg: '#342412', muted: '#7a5c2c', line: 'rgba(150,119,66,0.38)', radius: 28, font: SERIF };
      return { bg: '#e6efe9', bg2: '#c1d4c9', border: '#8aa599', fg: '#1f312d', muted: '#516b63', line: 'rgba(150,119,66,0.38)', radius: 28, font: SERIF };
    case 'a_scroll':
      return tone === 'cream'
        ? { bg: '#f6efe0', bg2: '#ebe0c9', border: '#c7b188', fg: '#2b2013', muted: '#725c3c', line: 'rgba(130,100,60,0.3)', radius: 2, font: SERIF }
        : { bg: '#edf3ef', bg2: '#dfebe6', border: '#8eb1ac', fg: '#213433', muted: '#516d6b', line: 'rgba(46,107,110,0.3)', radius: 2, font: SERIF };
    case 'a_book':
      return { bg: tone === 'kraft' ? '#e8d5b6' : '#f5ebd4', border: '#bfa273', fg: '#2b2116', muted: '#6f573d', line: 'rgba(124,92,56,0.34)', radius: 4, font: SERIF };
    case 'a_lacquer':
      return tone === 'emerald'
        ? { bg: '#1b2c27', bg2: '#0e1916', border: '#8a6a38', fg: '#f3e5c8', muted: '#b89c6a', line: 'rgba(212,168,83,0.34)', radius: 6, font: SERIF, isDark: true }
        : { bg: '#271e19', bg2: '#140f0d', border: '#8a6a38', fg: '#f3e5c8', muted: '#b89c6a', line: 'rgba(212,168,83,0.34)', radius: 6, font: SERIF, isDark: true };
    case 'a_letter':
      return { bg: '#f9f2e2', border: '#c9af83', fg: '#2b1f15', muted: '#7c4a3a', line: 'rgba(168,52,42,0.28)', radius: 4, font: SERIF };
    case 'a_porcelain':
      return tone === 'emerald'
        ? { bg: '#f7fdfb', bg2: '#e4f3ee', border: '#1f6860', fg: '#17524c', muted: '#3a756e', line: 'rgba(31,104,96,0.3)', radius: 16, font: SERIF }
        : { bg: '#f9fcff', bg2: '#e1ecf7', border: '#1d4a8e', fg: '#163a72', muted: '#3d6296', line: 'rgba(29,74,142,0.3)', radius: 16, font: SERIF };
    case 'a_bamboo':
      return { bg: '#f5ebd4', border: '#8a6c39', fg: '#2b2013', muted: '#78603c', line: 'rgba(125,97,48,0.34)', radius: 4, font: SERIF };
    case 'f_arch':
      if (tone === 'royal') return { bg: '#171e36', bg2: '#0d1224', border: '#c9a252', fg: '#f5e6c4', muted: '#c9b28a', line: 'rgba(212,175,95,0.36)', radius: 16, font: SERIF, isDark: true };
      if (tone === 'emerald') return { bg: '#152822', bg2: '#0b1613', border: '#c9a252', fg: '#f5e6c4', muted: '#c9b28a', line: 'rgba(212,175,95,0.36)', radius: 16, font: SERIF, isDark: true };
      return { bg: '#271e1a', bg2: '#16110f', border: '#c9a252', fg: '#f5e6c4', muted: '#c9b28a', line: 'rgba(212,175,95,0.36)', radius: 16, font: SERIF, isDark: true };
    case 'f_envelope':
      return { bg: '#f5ead3', border: '#c1a375', fg: '#312316', muted: '#6c5338', line: 'rgba(130,96,52,0.3)', radius: 8, font: SERIF };
    case 'f_tarot':
      return tone === 'obsidian'
        ? { bg: '#1a181e', bg2: '#0e0d12', border: '#d4af5e', fg: '#f4dfab', muted: '#cbb47b', line: 'rgba(212,175,94,0.4)', radius: 20, font: SERIF, isDark: true }
        : { bg: '#161b33', bg2: '#0d1021', border: '#d4af5e', fg: '#f4dfab', muted: '#cbb47b', line: 'rgba(212,175,94,0.4)', radius: 20, font: SERIF, isDark: true };
    case 'f_stamp':
      return tone === 'rose'
        ? { bg: '#f8eff0', border: '#bd8b92', fg: '#2c241b', muted: '#76624b', line: 'rgba(138,108,73,0.36)', radius: 4, font: SERIF }
        : { bg: '#f7f1e3', border: '#b59a72', fg: '#2c241b', muted: '#76624b', line: 'rgba(138,108,73,0.36)', radius: 4, font: SERIF };
    case 'f_velvet':
      if (tone === 'emerald') return { bg: '#144d3b', bg2: '#071f17', border: '#d7af62', fg: '#fae8c8', muted: '#d6ba88', line: 'rgba(215,175,98,0.38)', radius: 10, font: SERIF, isDark: true };
      if (tone === 'royal') return { bg: '#1a3060', bg2: '#09132b', border: '#d7af62', fg: '#fae8c8', muted: '#d6ba88', line: 'rgba(215,175,98,0.38)', radius: 10, font: SERIF, isDark: true };
      return { bg: '#5b1624', bg2: '#2a070e', border: '#d7af62', fg: '#fae8c8', muted: '#d6ba88', line: 'rgba(215,175,98,0.38)', radius: 10, font: SERIF, isDark: true };
    case 'f_specimen':
      return { bg: tone === 'kraft' ? '#e6d2b1' : '#efe5cf', border: '#b59d78', fg: '#2c2218', muted: '#6e5940', line: 'rgba(124,98,68,0.34)', radius: 4, font: SERIF };
    case 'f_brass':
      return { bg: '#4b3b29', bg2: '#2c2218', border: '#c69c52', fg: '#f3dfb6', muted: '#cbb07a', line: 'rgba(198,156,82,0.36)', radius: 14, font: SERIF, isDark: true };
    case 'f_news':
      return { bg: tone === 'kraft' ? '#e4d5ba' : '#ede6d6', border: '#bdb29c', fg: '#1f1b16', muted: '#5c5347', line: 'rgba(92,83,71,0.34)', radius: 4, font: SERIF };
    case 'f_bounty':
      return { bg: '#f1deb6', bg2: '#caa369', border: '#8a6434', fg: '#2e1d10', muted: '#6e4a26', line: 'rgba(122,82,42,0.38)', radius: 4, font: SERIF };
    case 'f_alchemy':
      if (tone === 'royal') return { bg: '#141c33', bg2: '#0a1020', border: '#c9a252', fg: '#f3e2b7', muted: '#c9b27c', line: 'rgba(212,175,95,0.38)', radius: 10, font: SERIF, isDark: true };
      if (tone === 'obsidian') return { bg: '#1c1917', bg2: '#0e0c0b', border: '#c9a252', fg: '#f3e2b7', muted: '#c9b27c', line: 'rgba(212,175,95,0.38)', radius: 10, font: SERIF, isDark: true };
      return { bg: '#152824', bg2: '#091311', border: '#c9a252', fg: '#f3e2b7', muted: '#c9b27c', line: 'rgba(212,175,95,0.38)', radius: 10, font: SERIF, isDark: true };
    case 's_hud':
      return { bg: '#0d1522', bg2: '#090e17', border: spec.accent || '#22d3ee', fg: '#d8f3ff', muted: '#7dd3fc', line: 'rgba(34,211,238,0.32)', radius: 0, font: MONO, isDark: true };
    case 's_blueprint':
      return { bg: tone === 'emerald' ? '#0b4640' : tone === 'obsidian' ? '#172133' : '#0e3a6d', border: 'rgba(186,224,255,0.6)', fg: '#eaf4ff', muted: '#bae0ff', line: 'rgba(186,224,255,0.35)', radius: 4, font: MONO, isDark: true };
    case 's_chip':
      return { bg: '#1b172b', bg2: '#100e1c', border: spec.accent || '#a855f7', fg: '#f0e7ff', muted: '#d8b4fe', line: 'rgba(168,85,247,0.38)', radius: 0, font: MONO, isDark: true };
    case 's_crt':
      return tone === 'obsidian'
        ? { bg: '#3f434a', bg2: '#26292f', border: '#181a1f', fg: '#86efac', muted: '#4ade80', line: 'rgba(74,222,128,0.32)', radius: 22, font: MONO, isDark: true }
        : { bg: '#cac6ba', bg2: '#8f8a7c', border: '#757063', fg: tone === 'amber' ? '#fde68a' : '#86efac', muted: tone === 'amber' ? '#f59e0b' : '#4ade80', line: 'rgba(74,222,128,0.32)', radius: 22, font: MONO, isDark: true };
    case 's_lab':
      return { bg: '#f8fbff', bg2: '#eaf2fa', border: '#bfdbfe', fg: '#0f172a', muted: '#0284c7', line: '#cbd5e1', radius: 22, font: SANS };
    case 's_badge':
      return { bg: tone === 'royal' ? '#172554' : '#1e293b', bg2: '#0f172a', border: '#475569', fg: '#f8fafc', muted: '#94a3b8', line: 'rgba(148,163,184,0.3)', radius: 22, font: SANS, isDark: true };
    case 's_hazard':
      return { bg: tone === 'amber' ? '#f6eed4' : '#eceae2', border: '#27272a', fg: '#18181b', muted: '#52525b', line: '#cbd5e1', radius: 8, font: SANS };
    case 's_neon':
      return { bg: '#1c0f2e', bg2: '#101528', border: tone === 'emerald' ? '#10b981' : tone === 'amber' ? '#f97316' : '#ff2e93', fg: '#ffffff', muted: '#a5f3fc', line: 'rgba(0,240,255,0.32)', radius: 16, font: MONO, isDark: true };
    case 's_md':
      return tone === 'obsidian'
        ? { bg: '#334155', bg2: '#1e293b', border: '#475569', fg: '#f1f5f9', muted: '#94a3b8', line: '#334155', radius: 16, font: MONO, isDark: true }
        : { bg: '#e2e8f0', bg2: '#94a3b8', border: '#64748b', fg: '#1e293b', muted: '#475569', line: '#cbd5e1', radius: 16, font: MONO };
    case 's_bio':
      if (tone === 'royal') return { bg: '#e8f5ff', bg2: '#c6e4fb', border: '#0284c7', fg: '#0c2b4a', muted: '#0369a1', line: 'rgba(2,132,199,0.28)', radius: 20, font: SANS };
      if (tone === 'amber') return { bg: '#fff7e6', bg2: '#fae2b4', border: '#d97706', fg: '#3b240b', muted: '#b45309', line: 'rgba(217,119,6,0.28)', radius: 20, font: SANS };
      return { bg: '#e7faf3', bg2: '#b4e4d6', border: '#14967f', fg: '#0b3b34', muted: '#0f766e', line: 'rgba(15,118,110,0.28)', radius: 20, font: SANS };
  }
}

function rrect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function archPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, archH: number, br = 12): void {
  ctx.beginPath();
  ctx.moveTo(x, y + archH);
  ctx.ellipse(x + w / 2, y + archH, w / 2, archH, 0, Math.PI, 0, false);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + br, y + h);
  ctx.arcTo(x, y + h, x, y + h - br, br);
  ctx.closePath();
}

function fanPolyPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const pts: Array<[number, number]> = [
    [0, 0.35], [0.05, 0.245], [0.11, 0.162], [0.18, 0.098], [0.26, 0.05], [0.34, 0.02], [0.42, 0.005], [0.5, 0],
    [0.58, 0.005], [0.66, 0.02], [0.74, 0.05], [0.82, 0.098], [0.89, 0.162], [0.95, 0.245], [1, 0.35],
    [0.845, 0.97], [0.77, 0.905], [0.69, 0.852], [0.6, 0.816], [0.5, 0.802], [0.4, 0.816], [0.31, 0.852], [0.23, 0.905], [0.155, 0.97],
  ];
  ctx.beginPath();
  pts.forEach(([px, py], i) => {
    const gx = x + px * w;
    const gy = y + py * h;
    if (i === 0) ctx.moveTo(gx, gy);
    else ctx.lineTo(gx, gy);
  });
  ctx.closePath();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let cur = '';
    for (const ch of para) {
      if (ctx.measureText(cur + ch).width > maxW && cur) {
        out.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function makeBarcode(code: string): number[] {
  let seed = 2166136261;
  for (let i = 0; i < code.length; i++) {
    seed ^= code.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < 36; i++) {
    seed = Math.imul(seed ^ (i + 17), 1664525) + 1013904223;
    const p = Math.abs(seed >>> 0) % 4;
    out.push(p === 0 ? 4 : p === 1 ? 3 : 1.6);
  }
  return out;
}

/**
 * 40 套四大时代专属实体外壳 + 乐高配件的高清 2× Canvas 导出渲染器（与 PropCardShell.vue 1:1 对应）。
 */
export async function renderEraSkinPropCardPngBlob(
  img: HTMLImageElement,
  prop: PropCardMeta,
  spec: ResolvedPropCardStyle,
): Promise<Blob> {
  const skin = spec.skin!;
  const theme = resolveSkinTheme(skin, spec);
  const isLandscape = img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth > img.naturalHeight * 1.08;
  const isSplit = !isLandscape && (skin === 'a_jade' || skin === 's_badge' || skin === 'f_news');

  const outerPad = 42;
  const extraTop = skin === 'a_lantern' ? 88 : skin === 'a_jade' ? 32 : skin === 'm_acrylic' ? 40 : 0;
  const extraBottom = skin === 'a_lantern' ? 88 : skin === 'a_fanstand' ? 168 : 0;
  const extraRight = skin === 'm_vinyl' ? 84 : 0;

  const cardW = isSplit
    ? 740
    : skin === 'm_receipt' || skin === 'm_acrylic' || skin === 'f_tarot' || skin === 'f_arch'
      ? isLandscape ? 680 : 580
      : isLandscape ? 720 : 620;

  const padL =
    skin === 'm_binder' ? 54 : skin === 's_md' ? 42 : skin === 'a_bamboo' ? 58 : skin === 's_bio' ? 66 : 28;
  const padR =
    skin === 'a_book' ? 62 : skin === 'a_bamboo' ? 64 : skin === 'm_ticket' ? 186 : 28;
  const padT =
    skin === 'f_envelope' ? 92
      : skin === 'm_film' ? 38
      : skin === 'm_acrylic' || skin === 's_badge' || skin === 's_md' ? 42
      : skin === 'a_porcelain' ? 76
      : skin === 'f_alchemy' ? 104
      : skin === 's_hazard' ? 44
      : skin === 'a_scroll' ? 36
      : skin === 'm_window' ? 54
      : 28;
  const padB =
    skin === 'm_film' ? 38
      : skin === 's_chip' ? 48
      : skin === 's_crt' ? 68
      : skin === 's_hazard' ? 36
      : skin === 'a_porcelain' ? 48
      : skin === 'a_scroll' ? 36
      : skin === 'm_polaroid' ? 38
      : 28;

  const innerW = cardW - padL - padR;

  const mc = document.createElement('canvas');
  const mctx = mc.getContext('2d');
  if (!mctx) throw new Error('浏览器不支持 Canvas 2D 合成');

  // 计算图文尺寸
  const imgAspect = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalHeight / img.naturalWidth : 1.15;
  const mediaW = isSplit ? Math.round(innerW * 0.42) : innerW;
  const mediaH =
    skin === 'a_fanstand'
      ? Math.round(mediaW * (9.2 / 16))
      : Math.min(isSplit ? 440 : 880, Math.max(180, Math.round(mediaW * imgAspect)));

  const hasTopTitle = Boolean(
    prop.title &&
      skin !== 'a_fanstand' &&
      skin !== 'f_arch' &&
      skin !== 'f_tarot' &&
      skin !== 'a_lantern' &&
      skin !== 'a_scroll' &&
      skin !== 'a_lacquer' &&
      skin !== 'a_porcelain' &&
      skin !== 'a_bamboo' &&
      skin !== 'm_polaroid' &&
      skin !== 'm_vinyl' &&
      skin !== 'm_acrylic' &&
      skin !== 'm_film' &&
      skin !== 'f_stamp' &&
      skin !== 'f_specimen' &&
      skin !== 'f_alchemy' &&
      skin !== 's_md',
  );
  const topHeaderH =
    skin === 'm_phone'
      ? 92 + (prop.body ? 48 : 0)
      : skin === 'm_magazine'
        ? 84
        : hasTopTitle
          ? 52
          : skin === 'f_tarot' || skin === 's_hud' || skin === 'a_jade' || skin === 's_crt'
            ? 38
            : 0;

  // 测量底部文案块高度
  const detailW = isSplit ? innerW - mediaW - 22 : innerW;
  mctx.font = `700 22px ${theme.font}`;
  const bottomTitleLines = !hasTopTitle && prop.title && skin !== 'a_fanstand' ? wrapLines(mctx, prop.title, detailW) : [];
  mctx.font = `400 18px ${theme.font}`;
  const bodyLines = prop.body && skin !== 'm_phone' && skin !== 'a_fanstand' ? wrapLines(mctx, prop.body, detailW) : [];
  const rows = prop.rows ?? [];
  const rowsH = rows.length * 34;

  let detailH = 0;
  if (bottomTitleLines.length) detailH += bottomTitleLines.length * 28 + 10;
  if (rowsH) detailH += rowsH + 10;
  if (bodyLines.length) detailH += bodyLines.length * 26 + 14;
  if (skin === 'm_vinyl' || skin === 's_bio' || skin === 'f_alchemy') detailH += 44;
  if (skin === 'f_tarot') detailH += 46;
  if (skin === 'm_window' || skin === 'm_phone') detailH += 34;

  const hasFooter = Boolean(
    skin !== 'a_fanstand' &&
      (spec.barcode || (prop.stamp && skin !== 'm_ticket' && skin !== 's_hazard')),
  );
  const footerH = hasFooter ? 68 : 0;

  const contentH =
    skin === 'a_fanstand'
      ? mediaH
      : isSplit
        ? Math.max(mediaH, detailH + 24)
        : topHeaderH + mediaH + (detailH ? detailH + 16 : 0) + footerH;

  const cardH = padT + contentH + padB;
  const totalW = cardW + outerPad * 2 + extraRight;
  const totalH = cardH + outerPad * 2 + extraTop + extraBottom;

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D 合成');

  const cx = outerPad;
  const cy = outerPad + extraTop;

  // 背景透明（或微柔阴影），便于在任何深浅底色预览
  ctx.clearRect(0, 0, totalW, totalH);

  // 1. 卡片外前置物理组件（黑胶半露唱盘 / 玉牌朱红丝绦 / 宫灯檐顶）
  if (skin === 'm_vinyl') {
    const discR = Math.min(138, Math.round(cardH * 0.36));
    const dx = cx + cardW + 8;
    const dy = cy + cardH / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(dx, dy, discR, 0, Math.PI * 2);
    ctx.fillStyle = '#18181c';
    ctx.fill();
    for (let r = discR - 8; r > discR * 0.34; r -= 7) {
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(dx, dy, discR * 0.33, 0, Math.PI * 2);
    ctx.fillStyle = spec.accent || '#d9534f';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx, dy, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.restore();
  }

  if (skin === 'm_acrylic') {
    // 顶部银色金属圆扣挂环（在卡顶外侧，绝不遮挡画面）
    ctx.save();
    const mx = cx + cardW / 2;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(mx, cy - 18, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    rrect(ctx, mx - 6, cy - 6, 12, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (skin === 'a_jade') {
    ctx.save();
    ctx.strokeStyle = '#a82824';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx + cardW / 2, cy + 4, 26, Math.PI, 0, false);
    ctx.stroke();
    ctx.translate(cx + cardW / 2, cy - 2);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#b82c26';
    ctx.fillRect(-8, -8, 16, 16);
    ctx.strokeStyle = '#e6c278';
    ctx.lineWidth = 2;
    ctx.strokeRect(-8, -8, 16, 16);
    ctx.restore();
  }

  if (skin === 'a_lantern') {
    // 顶部紫檀描金飞檐翘角
    ctx.save();
    const rx = cx - 24;
    const rw = cardW + 48;
    const ry = cy - 72;
    ctx.strokeStyle = '#e8c374';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx + cardW / 2, ry + 14, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#472716';
    ctx.strokeStyle = '#c59750';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(cx + cardW / 2, ry + 26);
    ctx.quadraticCurveTo(cx + cardW * 0.28, ry + 42, rx, ry + 64);
    ctx.lineTo(rx + 28, ry + 74);
    ctx.lineTo(rx + rw - 28, ry + 74);
    ctx.lineTo(rx + rw, ry + 64);
    ctx.quadraticCurveTo(cx + cardW * 0.72, ry + 42, cx + cardW / 2, ry + 26);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 2. 卡片主体裁剪与背景填充
  const defineCardShape = () => {
    if (skin === 'f_arch') {
      archPath(ctx, cx, cy, cardW, cardH, isLandscape ? 92 : Math.round(cardW * 0.45), 16);
    } else if (skin === 's_hud') {
      const cut = 28;
      ctx.beginPath();
      ctx.moveTo(cx + cut, cy);
      ctx.lineTo(cx + cardW, cy);
      ctx.lineTo(cx + cardW, cy + cardH - cut);
      ctx.lineTo(cx + cardW - cut, cy + cardH);
      ctx.lineTo(cx, cy + cardH);
      ctx.lineTo(cx, cy + cut);
      ctx.closePath();
    } else if (skin === 's_chip') {
      const cut = 40;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cardW - cut, cy);
      ctx.lineTo(cx + cardW, cy + cut);
      ctx.lineTo(cx + cardW, cy + cardH);
      ctx.lineTo(cx, cy + cardH);
      ctx.closePath();
    } else if (skin === 'm_receipt') {
      const tooth = 18;
      const cnt = Math.max(8, Math.floor(cardW / tooth));
      const step = cardW / cnt;
      ctx.beginPath();
      ctx.moveTo(cx, cy + 9);
      for (let i = 0; i < cnt; i++) {
        ctx.lineTo(cx + i * step + step / 2, cy);
        ctx.lineTo(cx + (i + 1) * step, cy + 9);
      }
      ctx.lineTo(cx + cardW, cy + cardH - 9);
      for (let i = cnt - 1; i >= 0; i--) {
        ctx.lineTo(cx + i * step + step / 2, cy + cardH);
        ctx.lineTo(cx + i * step, cy + cardH - 9);
      }
      ctx.closePath();
    } else {
      rrect(ctx, cx, cy, cardW, cardH, theme.radius);
    }
  };

  if (skin !== 'a_fanstand') {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    defineCardShape();
    if (theme.bg2) {
      const g = ctx.createLinearGradient(cx, cy, cx + cardW * 0.4, cy + cardH);
      g.addColorStop(0, theme.bg);
      g.addColorStop(1, theme.bg2);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = theme.bg;
    }
    ctx.fill();
    ctx.restore();

    // 卡片边框与内部纹饰
    ctx.save();
    defineCardShape();
    ctx.clip();

    // 网格 / 蓝图 / 奏折三折 / 红栏 / 警戒条纹等背景纹理
    if (skin === 'm_binder') {
      ctx.strokeStyle = spec.tone === 'kraft' ? 'rgba(90,62,32,0.16)' : 'rgba(59,130,246,0.12)';
      ctx.lineWidth = 1;
      if (spec.tone === 'lined') {
        for (let y = cy + 32; y < cy + cardH; y += 30) {
          ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx + cardW, y); ctx.stroke();
        }
      } else {
        for (let x = cx + 26; x < cx + cardW; x += 26) {
          ctx.beginPath(); ctx.moveTo(x, cy); ctx.lineTo(x, cy + cardH); ctx.stroke();
        }
        for (let y = cy + 26; y < cy + cardH; y += 26) {
          ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx + cardW, y); ctx.stroke();
        }
      }
    } else if (skin === 's_blueprint') {
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      for (let x = cx + 28; x < cx + cardW; x += 28) {
        ctx.beginPath(); ctx.moveTo(x, cy); ctx.lineTo(x, cy + cardH); ctx.stroke();
      }
      for (let y = cy + 28; y < cy + cardH; y += 28) {
        ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx + cardW, y); ctx.stroke();
      }
    } else if (skin === 'a_zouzhe') {
      ctx.fillStyle = 'rgba(180, 146, 92, 0.2)';
      ctx.fillRect(cx + cardW * 0.33, cy, 4, cardH);
      ctx.fillRect(cx + cardW * 0.66, cy, 4, cardH);
    } else if (skin === 'a_letter') {
      ctx.strokeStyle = 'rgba(168, 52, 42, 0.16)';
      ctx.lineWidth = 1.5;
      for (let x = cx + 48; x < cx + cardW; x += 48) {
        ctx.beginPath(); ctx.moveTo(x, cy); ctx.lineTo(x, cy + cardH); ctx.stroke();
      }
    } else if (skin === 's_hazard') {
      const drawStripe = (sy: number, sh: number) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx, sy, cardW, sh);
        ctx.clip();
        ctx.fillStyle = '#facc15';
        ctx.fillRect(cx, sy, cardW, sh);
        ctx.fillStyle = '#18181b';
        for (let sx = cx - sh; sx < cx + cardW + sh; sx += 28) {
          ctx.beginPath();
          ctx.moveTo(sx, sy + sh);
          ctx.lineTo(sx + 14, sy + sh);
          ctx.lineTo(sx + 14 + sh, sy);
          ctx.lineTo(sx + sh, sy);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      };
      drawStripe(cy, 22);
      drawStripe(cy + cardH - 16, 16);
    } else if (skin === 'f_envelope') {
      ctx.fillStyle = '#e7d5b4';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cardW, cy);
      ctx.lineTo(cx + cardW / 2, cy + 68);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(130, 96, 52, 0.38)';
      ctx.stroke();
      // 立体火漆蜡印
      const wx = cx + cardW / 2;
      const wy = cy + 56;
      ctx.beginPath();
      ctx.arc(wx, wy, 24, 0, Math.PI * 2);
      ctx.fillStyle = spec.accent || '#9e2624';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 224, 170, 0.5)';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.fillStyle = '#f9d99a';
      ctx.font = `700 20px ${SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⚜', wx, wy + 1);
    } else if (skin === 'm_window') {
      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(148,163,184,0.16)';
      ctx.fillRect(cx, cy, cardW, 42);
      const colors = ['#ff5f57', '#febc2e', '#28c840'];
      colors.forEach((c, i) => {
        ctx.beginPath();
        ctx.arc(cx + 24 + i * 20, cy + 21, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = c;
        ctx.fill();
      });
      ctx.fillStyle = theme.muted;
      ctx.font = `600 14px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(prop.title || 'IMG_ARCHIVE.JPG', cx + cardW / 2, cy + 21);
    } else if (skin === 'm_film') {
      ctx.fillStyle = 'rgba(255,255,255,0.24)';
      for (let fx = cx + 16; fx < cx + cardW - 18; fx += 34) {
        rrect(ctx, fx, cy + 8, 16, 12, 2); ctx.fill();
        rrect(ctx, fx, cy + cardH - 20, 16, 12, 2); ctx.fill();
      }
    } else if (skin === 'a_bamboo') {
      const drawWing = (wx: number, slats: number, label?: string) => {
        const sw = 24;
        for (let i = 0; i < slats; i++) {
          const sx = wx + i * (sw + 3);
          const g = ctx.createLinearGradient(sx, cy, sx + sw, cy);
          g.addColorStop(0, '#b8985c'); g.addColorStop(0.5, '#dfc488'); g.addColorStop(1, '#a88749');
          ctx.fillStyle = g;
          ctx.fillRect(sx, cy, sw, cardH);
          ctx.strokeStyle = '#7d6130';
          ctx.lineWidth = 1.4;
          ctx.strokeRect(sx, cy, sw, cardH);
          if (i === 0 && label) {
            ctx.fillStyle = '#362612';
            ctx.font = `700 14px ${SERIF}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            [...label].slice(0, 6).forEach((ch, ci) => {
              ctx.fillText(ch, sx + sw / 2, cy + cardH * 0.32 + ci * 22);
            });
          }
        }
      };
      drawWing(cx + 2, 2);
      drawWing(cx + cardW - 56, 2, (prop.title || '太史简录').replace(/\s+/g, ''));
      // 麻绳编联仅压在左右竹简翼上，绝不横穿中间画心
      ctx.fillStyle = '#e5d4b0';
      ctx.fillRect(cx, cy + cardH * 0.16, 56, 7);
      ctx.fillRect(cx + cardW - 58, cy + cardH * 0.16, 58, 7);
      ctx.fillRect(cx, cy + cardH * 0.84, 56, 7);
      ctx.fillRect(cx + cardW - 58, cy + cardH * 0.84, 58, 7);
    } else if (skin === 'a_porcelain') {
      // 顶部青花宝相莲简化高精绘制
      ctx.save();
      ctx.strokeStyle = theme.fg;
      ctx.fillStyle = theme.fg;
      const mid = cx + cardW / 2;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(cx + 36, cy + 44);
      ctx.bezierCurveTo(cx + 120, cy + 12, mid - 90, cy + 56, mid - 26, cy + 36);
      ctx.moveTo(cx + cardW - 36, cy + 44);
      ctx.bezierCurveTo(cx + cardW - 120, cy + 12, mid + 90, cy + 56, mid + 26, cy + 36);
      ctx.stroke();
      for (const ang of [-0.6, -0.3, 0, 0.3, 0.6]) {
        ctx.save();
        ctx.translate(mid, cy + 38);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.ellipse(0, -14, 7, 15, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(mid, cy + 38, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#f9fcff';
      ctx.fill();
      ctx.stroke();
      // 底部仰莲瓣纹
      ctx.beginPath();
      for (let lx = cx + 26; lx < cx + cardW - 36; lx += 28) {
        ctx.moveTo(lx, cy + cardH - 12);
        ctx.quadraticCurveTo(lx + 14, cy + cardH - 32, lx + 28, cy + cardH - 12);
      }
      ctx.strokeStyle = theme.fg;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    } else if (skin === 'f_alchemy') {
      // 顶部精密黄道星盘半弧、圣日、双弦月与八芒星
      ctx.save();
      const mid = cx + cardW / 2;
      const baseY = cy + 90;
      ctx.strokeStyle = '#c9a252';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(mid, baseY, cardW * 0.41, 74, 0, Math.PI, 0, false);
      ctx.stroke();
      ctx.setLineDash([5, 6]);
      ctx.beginPath();
      ctx.ellipse(mid, baseY, cardW * 0.33, 56, 0, Math.PI, 0, false);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(cx + 26, baseY); ctx.lineTo(cx + cardW - 26, baseY); ctx.stroke();
      // 圣日
      ctx.beginPath(); ctx.arc(mid, cy + 50, 15, 0, Math.PI * 2); ctx.fillStyle = '#e6c474'; ctx.fill();
      ctx.beginPath(); ctx.arc(mid, cy + 50, 5.5, 0, Math.PI * 2); ctx.fillStyle = '#0f1f1c'; ctx.fill();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(mid + Math.cos(a) * 19, cy + 50 + Math.sin(a) * 19);
        ctx.lineTo(mid + Math.cos(a) * 30, cy + 50 + Math.sin(a) * 30);
        ctx.strokeStyle = '#f0d284'; ctx.stroke();
      }
      // 左右双弦月
      for (const dir of [-1, 1]) {
        const mx = mid + dir * 135;
        const my = cy + 54;
        ctx.beginPath(); ctx.arc(mx, my, 13, 0, Math.PI * 2); ctx.fillStyle = '#e8cb80'; ctx.fill();
        ctx.beginPath(); ctx.arc(mx - dir * 5, my - 1, 11, 0, Math.PI * 2); ctx.fillStyle = theme.bg; ctx.fill();
      }
      ctx.restore();
    } else if (skin === 's_chip') {
      // 底部 9 枚金手指
      const pinAreaW = cardW - 64;
      const pinW = (pinAreaW - 8 * 8) / 9;
      for (let i = 0; i < 9; i++) {
        const px = cx + 32 + i * (pinW + 8);
        const g = ctx.createLinearGradient(px, cy + cardH - 22, px, cy + cardH);
        g.addColorStop(0, '#fcd34d'); g.addColorStop(1, '#b45309');
        ctx.fillStyle = g;
        rrect(ctx, px, cy + cardH - 22, pinW, 22, 3);
        ctx.fill();
      }
    } else if (skin === 's_crt') {
      // 完整 CRT 深黑凹槽外框 + 内凹荧光屏（包裹顶栏、图片与终端输出正文）
      ctx.fillStyle = '#1d2120';
      rrect(ctx, cx + 16, cy + 16, cardW - 32, cardH - 72, 16);
      ctx.fill();
      ctx.fillStyle = '#06140c';
      rrect(ctx, cx + 22, cy + 22, cardW - 44, cardH - 84, 12);
      ctx.fill();
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      // 底部硬件面板
      const dy = cy + cardH - 40;
      ctx.beginPath(); ctx.arc(cx + 38, dy + 10, 7, 0, Math.PI * 2); ctx.fillStyle = '#22c55e'; ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 58, dy + 10, 7, 0, Math.PI * 2); ctx.fillStyle = '#f59e0b'; ctx.fill();
      for (let k = 0; k < 3; k++) {
        ctx.beginPath(); ctx.arc(cx + cardW / 2 - 28 + k * 28, dy + 10, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#3c3933'; ctx.fill();
      }
      ctx.fillStyle = '#4b4840';
      for (let v = 0; v < 9; v++) {
        ctx.fillRect(cx + cardW - 108 + v * 9, dy, 4, 20);
      }
    } else if (skin === 'a_book') {
      ctx.strokeStyle = 'rgba(110,82,48,0.45)';
      ctx.beginPath(); ctx.moveTo(cx + cardW - 44, cy + 16); ctx.lineTo(cx + cardW - 44, cy + cardH - 16); ctx.stroke();
      for (let i = 0; i < 4; i++) {
        const sy = cy + cardH * (0.2 + i * 0.2);
        ctx.fillStyle = '#fffbf2';
        ctx.fillRect(cx + cardW - 38, sy, 34, 4);
        ctx.beginPath(); ctx.arc(cx + cardW - 34, sy + 2, 4.5, 0, Math.PI * 2); ctx.fillStyle = '#6b5235'; ctx.fill();
      }
    } else if (skin === 's_lab') {
      ctx.fillStyle = spec.accent || '#0284c7';
      ctx.fillRect(cx + padL, cy + 12, innerW * 0.65, 6);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(cx + padL + innerW * 0.65, cy + 12, innerW * 0.23, 6);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(cx + padL + innerW * 0.88, cy + 12, innerW * 0.12, 6);
    }

    // 金属装饰件（吊孔 / 铆钉 / 挂绳槽 / 磁光碟推钮）
    if (skin === 'm_acrylic') {
      // 金属圆护眼孔 + 顶部外框左右小星芒（绝不进入画面区）
      const mx = cx + cardW / 2;
      ctx.beginPath();
      ctx.arc(mx, cy + 20, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15,23,42,0.28)';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = spec.accent || '#6366f1';
      ctx.font = `700 18px ${SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('✦', cx + 32, cy + 20);
      ctx.fillText('✦', cx + cardW - 32, cy + 20);
    } else if (skin === 's_badge') {
      ctx.fillStyle = '#020617';
      rrect(ctx, cx + cardW / 2 - 36, cy + 14, 72, 11, 5); ctx.fill();
    } else if (skin === 's_md') {
      ctx.fillStyle = '#64748b';
      rrect(ctx, cx + cardW - 142, cy, 108, 20, 4); ctx.fill();
      for (let gy = cy + 44; gy < cy + cardH - 44; gy += 10) {
        ctx.fillStyle = '#64748b';
        ctx.fillRect(cx + 12, gy, 14, 4);
      }
    } else if (skin === 's_bio') {
      ctx.fillStyle = '#64748b';
      rrect(ctx, cx + cardW / 2 - 74, cy, 148, 14, 6); ctx.fill();
    } else if (skin === 'f_brass') {
      for (const [rx, ry] of [[cx + 14, cy + 14], [cx + cardW - 14, cy + 14], [cx + 14, cy + cardH - 14], [cx + cardW - 14, cy + cardH - 14]]) {
        ctx.beginPath(); ctx.arc(rx, ry, 5.5, 0, Math.PI * 2); ctx.fillStyle = '#e7c678'; ctx.fill();
      }
    } else if (skin === 'f_bounty') {
      for (const nx of [cx + 22, cx + cardW - 22]) {
        ctx.beginPath(); ctx.arc(nx, cy + 16, 8, 0, Math.PI * 2); ctx.fillStyle = '#3b261b'; ctx.fill();
      }
    }

    // 绘制顶部标题区
    let cursorY = cy + padT;
    if (skin === 'm_phone') {
      ctx.fillStyle = theme.muted;
      ctx.font = `700 14px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(prop.meta ? prop.meta.slice(0, 12) : '21:48', cx + padL, cursorY + 8);
      ctx.textAlign = 'right';
      ctx.fillText('5G · 92%', cx + cardW - padR, cursorY + 8);
      ctx.beginPath(); ctx.arc(cx + padL + 20, cursorY + 46, 20, 0, Math.PI * 2); ctx.fillStyle = spec.accent; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `700 18px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText([...(prop.title || '友')][0] || '友', cx + padL + 20, cursorY + 47);
      ctx.textAlign = 'left'; ctx.fillStyle = theme.fg; ctx.font = `700 19px ${SANS}`;
      ctx.fillText(prop.title || '好友动态', cx + padL + 50, cursorY + 42);
      if (prop.body) {
        ctx.fillStyle = 'rgba(148,163,184,0.16)';
        rrect(ctx, cx + padL, cursorY + 76, innerW, 42, 12); ctx.fill();
        ctx.fillStyle = theme.fg; ctx.font = `400 16px ${SANS}`;
        ctx.fillText(prop.body.slice(0, 34), cx + padL + 14, cursorY + 98);
      }
      cursorY += topHeaderH;
    } else if (skin === 'm_magazine') {
      ctx.fillStyle = theme.fg; ctx.font = `900 32px ${SERIF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('CITY VOGUE', cx + padL, cursorY);
      ctx.fillStyle = theme.muted; ctx.font = `700 14px ${MONO}`; ctx.textAlign = 'right';
      ctx.fillText(prop.meta || 'VOL.12', cx + cardW - padR, cursorY + 12);
      ctx.fillStyle = theme.fg; ctx.fillRect(cx + padL, cursorY + 40, innerW, 3);
      ctx.fillRect(cx + padL, cursorY + 50, 96, 22);
      ctx.fillStyle = '#fff'; ctx.font = `700 13px ${MONO}`; ctx.textAlign = 'center';
      ctx.fillText('EXCLUSIVE', cx + padL + 48, cursorY + 54);
      ctx.fillStyle = spec.accent; ctx.font = `700 15px ${SANS}`; ctx.textAlign = 'right';
      ctx.fillText((prop.title || '城市画报特辑').slice(0, 22), cx + cardW - padR, cursorY + 54);
      cursorY += topHeaderH;
    } else if (topHeaderH > 0) {
      ctx.textBaseline = 'top';
      if (skin === 's_hud') {
        ctx.beginPath(); ctx.arc(cx + padL + 6, cursorY + 9, 5, 0, Math.PI * 2); ctx.fillStyle = '#f43f5e'; ctx.fill();
        ctx.fillStyle = '#f43f5e'; ctx.font = `700 15px ${MONO}`; ctx.textAlign = 'left';
        ctx.fillText(`REC · ${prop.title || 'OPTIC-04'}`, cx + padL + 18, cursorY);
        ctx.fillStyle = theme.muted; ctx.textAlign = 'right';
        ctx.fillText(prop.meta || '', cx + cardW - padR, cursorY);
      } else if (skin === 'f_bounty' || skin === 'f_news') {
        ctx.fillStyle = theme.fg;
        ctx.fillRect(cx + padL, cursorY, innerW, 3);
        ctx.fillRect(cx + padL, cursorY + 36, innerW, 2);
        ctx.font = `900 22px ${SERIF}`; ctx.textAlign = 'center';
        ctx.fillText(prop.title || (skin === 'f_bounty' ? 'GUILD QUEST' : 'THE CHRONICLE'), cx + cardW / 2, cursorY + 7);
      } else if (skin === 'f_tarot') {
        ctx.fillStyle = '#e5c67a'; ctx.font = `700 17px ${SERIF}`; ctx.textAlign = 'center';
        ctx.fillText(`✦ ${prop.meta || 'XVII'} ✦`, cx + cardW / 2, cursorY + 4);
      } else if (skin === 'a_jade') {
        ctx.fillStyle = '#9c7536'; ctx.font = `700 16px ${SERIF}`; ctx.textAlign = 'center';
        ctx.fillText(`❖ ${prop.meta || '如 意 玉 牌'} ❖`, cx + cardW / 2, cursorY + 4);
      } else if (skin === 's_hazard') {
        ctx.fillStyle = theme.fg; ctx.font = `900 21px ${SANS}`; ctx.textAlign = 'left';
        ctx.fillText(prop.title || '异常收容物证档案', cx + padL, cursorY + 12);
        ctx.save();
        ctx.translate(cx + cardW - padR - 58, cursorY + 22);
        ctx.rotate(-0.08);
        ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 3;
        ctx.strokeRect(-56, -15, 112, 30);
        ctx.fillStyle = '#dc2626'; ctx.font = `900 15px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(prop.stamp || 'CLASSIFIED', 0, 1);
        ctx.restore();
      } else {
        ctx.fillStyle = skin === 's_crt' ? theme.muted : theme.fg;
        ctx.font = `700 21px ${theme.font}`;
        ctx.textAlign = skin === 'f_velvet' || skin === 'm_receipt' ? 'center' : 'left';
        ctx.fillText(prop.title || '', skin === 'f_velvet' || skin === 'm_receipt' ? cx + cardW / 2 : cx + padL, cursorY + 4);
        if (prop.meta && skin !== 'f_velvet' && skin !== 'm_receipt') {
          ctx.fillStyle = theme.muted; ctx.font = `600 14px ${MONO}`; ctx.textAlign = 'right';
          ctx.fillText(prop.meta, cx + cardW - padR, cursorY + 9);
        }
      }
      cursorY += topHeaderH;
    }

    // 3. 绘制图片舞台
    const mediaX = cx + padL;
    const mediaY = cursorY;

    // 生物培养舱左侧液位刻度标尺
    if (skin === 's_bio') {
      ctx.save();
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx + padL - 10, mediaY); ctx.lineTo(cx + padL - 10, mediaY + mediaH); ctx.stroke();
      ctx.fillStyle = theme.muted; ctx.font = `700 13px ${MONO}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ['100', '75', '50', '25', '0mL'].forEach((lbl, idx) => {
        ctx.fillText(lbl, cx + padL - 16, mediaY + (mediaH * idx) / 4);
      });
      ctx.restore();
    }

    // CRT 屏幕外框已在外层整体包裹顶栏/图片/正文，此处无需重复画黑框

    ctx.save();
    if (skin === 'f_arch') {
      archPath(ctx, mediaX, mediaY, mediaW, mediaH, isLandscape ? 72 : Math.round(mediaW * 0.44), 10);
    } else {
      rrect(ctx, mediaX, mediaY, mediaW, mediaH, skin === 'm_phone' || skin === 'm_acrylic' ? 16 : 6);
    }
    ctx.clip();
    ctx.drawImage(img, mediaX, mediaY, mediaW, mediaH);
    ctx.restore();

    // 图片框线与准星
    ctx.save();
    if (skin === 'f_arch') {
      archPath(ctx, mediaX, mediaY, mediaW, mediaH, isLandscape ? 72 : Math.round(mediaW * 0.44), 10);
      ctx.strokeStyle = 'rgba(212,175,95,0.68)'; ctx.lineWidth = 2.6; ctx.stroke();
    } else if (skin === 's_hud') {
      ctx.strokeStyle = spec.accent; ctx.lineWidth = 3;
      const b = 22;
      const corners: Array<[number, number, number, number]> = [
        [mediaX + 10, mediaY + 10, 1, 1],
        [mediaX + mediaW - 10, mediaY + 10, -1, 1],
        [mediaX + 10, mediaY + mediaH - 10, 1, -1],
        [mediaX + mediaW - 10, mediaY + mediaH - 10, -1, -1],
      ];
      for (const [px, py, dx, dy] of corners) {
        ctx.beginPath(); ctx.moveTo(px, py + dy * b); ctx.lineTo(px, py); ctx.lineTo(px + dx * b, py); ctx.stroke();
      }
    } else {
      rrect(ctx, mediaX, mediaY, mediaW, mediaH, skin === 'm_phone' || skin === 'm_acrylic' ? 16 : 6);
      ctx.strokeStyle = theme.line; ctx.lineWidth = 1.6; ctx.stroke();
    }
    ctx.restore();

    // 票根右侧检票副券
    if (skin === 'm_ticket') {
      const stubX = mediaX + mediaW + 18;
      ctx.save();
      ctx.strokeStyle = '#b6a68d'; ctx.lineWidth = 2.5; ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.moveTo(stubX, cy + 12); ctx.lineTo(stubX, cy + cardH - 12); ctx.stroke();
      ctx.setLineDash([]);
      const stubMid = stubX + (cx + cardW - stubX) / 2;
      ctx.fillStyle = theme.muted; ctx.font = `700 13px ${MONO}`; ctx.textAlign = 'center';
      ctx.fillText('ADMIT ONE', stubMid, cy + 36);
      const seat = rows[0]?.[1] || '01';
      ctx.fillStyle = spec.accent; ctx.font = `900 28px ${MONO}`;
      ctx.fillText(seat.slice(0, 8), stubMid, cy + cardH / 2 - 8);
      if (prop.stamp) {
        ctx.strokeStyle = spec.accent; ctx.lineWidth = 2;
        rrect(ctx, stubMid - 42, cy + cardH - 54, 84, 28, 6); ctx.stroke();
        ctx.font = `700 14px ${SANS}`; ctx.fillText(prop.stamp, stubMid, cy + cardH - 34);
      }
      ctx.restore();
    }

    // 4. 详情区（分栏在右 / 非分栏在下）
    const detX = isSplit ? mediaX + mediaW + 22 : cx + padL;
    let detY = isSplit ? mediaY : mediaY + mediaH + 18;
    const isCenterText = skin === 'f_arch' || skin === 'f_tarot' || skin === 'f_velvet';

    if (bottomTitleLines.length) {
      ctx.fillStyle = theme.fg;
      ctx.font = `700 22px ${theme.font}`;
      ctx.textAlign = isCenterText ? 'center' : 'left';
      ctx.textBaseline = 'top';
      for (const line of bottomTitleLines) {
        ctx.fillText(line, isCenterText ? detX + detailW / 2 : detX, detY);
        detY += 28;
      }
      if (prop.meta && !isCenterText && skin !== 'm_vinyl' && skin !== 's_bio') {
        ctx.fillStyle = theme.muted; ctx.font = `500 15px ${MONO}`; ctx.textAlign = 'right';
        ctx.fillText(prop.meta, detX + detailW, detY - 24);
      }
      detY += 8;
    }

    if (skin === 'm_vinyl') {
      ctx.fillStyle = 'rgba(148,163,184,0.28)';
      rrect(ctx, detX + 54, detY + 10, detailW - 108, 6, 3); ctx.fill();
      ctx.fillStyle = spec.accent;
      rrect(ctx, detX + 54, detY + 10, (detailW - 108) * 0.62, 6, 3); ctx.fill();
      ctx.fillStyle = theme.muted; ctx.font = `600 13px ${MONO}`; ctx.textAlign = 'left'; ctx.fillText('02:18', detX, detY + 6);
      ctx.textAlign = 'right'; ctx.fillText('03:45', detX + detailW, detY + 6);
      detY += 36;
    }

    if (skin === 's_bio') {
      ctx.save();
      ctx.strokeStyle = theme.muted; ctx.lineWidth = 2.6;
      ctx.beginPath();
      const ecgPts: Array<[number, number]> = [[0, 14], [48, 14], [60, 14], [70, 2], [80, 26], [90, 10], [100, 14], [170, 14], [182, 14], [192, 4], [202, 24], [212, 12], [224, 14], [detailW - 96, 14]];
      ecgPts.forEach(([ex, ey], i) => {
        if (i === 0) ctx.moveTo(detX + ex, detY + ey);
        else ctx.lineTo(detX + ex, detY + ey);
      });
      ctx.stroke();
      ctx.fillStyle = theme.muted; ctx.font = `800 15px ${MONO}`; ctx.textAlign = 'right';
      ctx.fillText(prop.meta || '72 BPM', detX + detailW, detY + 8);
      ctx.restore();
      detY += 38;
    }

    if (skin === 'f_alchemy') {
      // 右下角烫金六芒星圆阵
      const hx = detX + detailW - 28;
      const hy = detY + 20;
      ctx.save();
      ctx.strokeStyle = '#d9b466'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(hx, hy, 24, 0, Math.PI * 2); ctx.stroke();
      const tri = (dir: number) => {
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const a = (i * 2 * Math.PI) / 3 + (dir > 0 ? -Math.PI / 2 : Math.PI / 2);
          const tx = hx + Math.cos(a) * 18;
          const ty = hy + Math.sin(a) * 18;
          if (i === 0) ctx.moveTo(tx, ty); else ctx.lineTo(tx, ty);
        }
        ctx.closePath(); ctx.stroke();
      };
      tri(1); tri(-1);
      ctx.restore();
    }

    // 明细行
    if (rows.length) {
      ctx.textBaseline = 'top';
      rows.forEach(([k, v], idx) => {
        const hl = prop.highlight === idx;
        ctx.fillStyle = theme.muted; ctx.font = `600 16px ${theme.font}`; ctx.textAlign = 'left';
        ctx.fillText(k, detX, detY);
        ctx.fillStyle = hl ? spec.accent : theme.fg;
        ctx.font = `${hl ? 800 : 500} 17px ${theme.font}`; ctx.textAlign = 'right';
        ctx.fillText(v.slice(0, 26), detX + detailW, detY);
        detY += 30;
        ctx.strokeStyle = theme.line; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(detX, detY - 4); ctx.lineTo(detX + detailW, detY - 4); ctx.stroke();
      });
      detY += 8;
    }

    // 正文摘录 / 朱批
    if (bodyLines.length) {
      if (skin === 'a_zouzhe') {
        const zh = bodyLines.length * 26 + 18;
        ctx.fillStyle = 'rgba(168,50,40,0.08)';
        ctx.strokeStyle = 'rgba(168,50,40,0.58)';
        ctx.lineWidth = 1.6;
        ctx.fillRect(detX, detY, detailW, zh);
        ctx.strokeRect(detX, detY, detailW, zh);
        ctx.fillStyle = '#a83228'; ctx.font = `700 18px ${SERIF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        bodyLines.forEach((l, i) => ctx.fillText(l, detX + 12, detY + 10 + i * 26));
        detY += zh + 10;
      } else {
        ctx.fillStyle = theme.fg; ctx.font = `400 18px ${theme.font}`;
        ctx.textAlign = isCenterText ? 'center' : 'left'; ctx.textBaseline = 'top';
        for (const line of bodyLines) {
          ctx.fillText(line, isCenterText ? detX + detailW / 2 : detX, detY);
          detY += 26;
        }
        detY += 8;
      }
    }

    // 底栏条码 + 印章
    if (hasFooter) {
      const fy = cy + cardH - padB - 48;
      if (spec.barcode) {
        const bars = makeBarcode(spec.barcode);
        let bx = cx + padL;
        ctx.fillStyle = theme.fg;
        for (const bw of bars) {
          ctx.fillRect(bx, fy, bw, 24);
          bx += bw + 2.2;
        }
        ctx.fillStyle = theme.muted; ctx.font = `500 12px ${MONO}`; ctx.textAlign = 'left';
        ctx.fillText(spec.barcode, cx + padL, fy + 28);
      }
      if (prop.stamp && skin !== 'm_ticket' && skin !== 's_hazard') {
        const sx = cx + cardW - padR - 42;
        const sy = fy + 16;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(-0.08);
        const sColor = skin === 'a_porcelain' ? theme.fg : propSkinEra(skin) === 'ancient' ? '#b52b27' : spec.accent;
        ctx.strokeStyle = sColor; ctx.fillStyle = sColor; ctx.lineWidth = 2.4;
        if (spec.stampStyle === 'square') {
          ctx.strokeRect(-26, -24, 52, 48);
          ctx.font = `800 15px ${SERIF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          const chars = [...prop.stamp].slice(0, 4);
          if (chars.length >= 4) {
            ctx.fillText(chars[0], 10, -10); ctx.fillText(chars[1], 10, 10);
            ctx.fillText(chars[2], -10, -10); ctx.fillText(chars[3], -10, 10);
          } else {
            ctx.fillText(prop.stamp, 0, 1);
          }
        } else {
          rrect(ctx, -46, -16, 92, 32, spec.stampStyle === 'postmark' ? 16 : 4);
          if (spec.stampStyle === 'postmark') ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = `800 14px ${theme.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(prop.stamp.slice(0, 8), 0, 1);
        }
        ctx.restore();
      }
    }

    ctx.restore(); // end clip

    // 外框描边
    ctx.save();
    defineCardShape();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = skin === 'f_arch' || skin === 'a_porcelain' || skin === 's_neon' || skin === 's_hazard' ? 3.5 : 2;
    if (skin === 'f_stamp') ctx.setLineDash([10, 7]);
    ctx.stroke();
    ctx.restore();
  } else {
    // ====== 扇面紫檀博古插屏专属高清绘制 ======
    const fx = cx;
    const fy = cy;
    const fw = cardW;
    const fh = mediaH;
    // 外层紫檀木边
    ctx.save();
    fanPolyPath(ctx, fx, fy, fw, fh);
    ctx.fillStyle = '#5c3b20';
    ctx.fill();
    ctx.restore();
    // 宣纸白边
    ctx.save();
    fanPolyPath(ctx, fx + 8, fy + 6, fw - 16, fh - 12);
    ctx.fillStyle = '#f5ecd6';
    ctx.fill();
    ctx.restore();
    // 扇面画面
    ctx.save();
    fanPolyPath(ctx, fx + 15, fy + 12, fw - 30, fh - 24);
    ctx.clip();
    ctx.drawImage(img, fx + 15, fy + 12, fw - 30, fh - 24);
    // 放射竹骨折痕微光
    for (let i = -6; i <= 6; i++) {
      ctx.beginPath();
      ctx.moveTo(fx + fw / 2, fy + fh * 1.48);
      ctx.lineTo(fx + fw / 2 + i * (fw * 0.08), fy);
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255,250,236,0.14)' : 'rgba(28,18,10,0.15)';
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.restore();

    // 底部紫檀镂空博古托座与嵌金题铭牌
    const py = fy + fh - 66;
    const sx = fw / 392;
    ctx.save();
    ctx.translate(fx, py);
    ctx.scale(sx, sx);
    // 弧形承托托槽
    ctx.fillStyle = '#4f311b';
    ctx.strokeStyle = '#c59750';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(55, 37);
    ctx.quadraticCurveTo(196, -12, 337, 37);
    ctx.lineTo(344, 48);
    ctx.quadraticCurveTo(196, 3, 48, 48);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    // 博古立柱与错格
    ctx.fillStyle = '#472b17';
    ctx.fillRect(64, 42, 10, 44); ctx.fillRect(318, 42, 10, 44);
    ctx.strokeStyle = '#c89a50'; ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(74, 58); ctx.lineTo(118, 58); ctx.lineTo(118, 35);
    ctx.moveTo(318, 56); ctx.lineTo(276, 56); ctx.lineTo(276, 35);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(196, 54, 19, 0, Math.PI * 2); ctx.stroke();
    // 须弥座与嵌金铭牌
    ctx.fillStyle = '#25150c';
    ctx.beginPath();
    ctx.moveTo(32, 115); ctx.lineTo(360, 115); ctx.lineTo(368, 128); ctx.lineTo(346, 128);
    ctx.lineTo(340, 122); ctx.lineTo(52, 122); ctx.lineTo(46, 128); ctx.lineTo(24, 128); ctx.closePath();
    ctx.fill(); ctx.stroke();
    rrect(ctx, 46, 80, 300, 42, 4); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#f4dfa8'; ctx.font = `700 13px ${SERIF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((prop.title || '紫檀博古扇面插屏').slice(0, 20), 196, prop.body ? 95 : 101);
    if (prop.body) {
      ctx.fillStyle = '#cbb084'; ctx.font = `400 10px ${SERIF}`;
      ctx.fillText(prop.body.slice(0, 24), 196, 111);
    }
    ctx.restore();
  }

  // 5. 外挂组件（挂轴上下木杆 / 手账线圈 / 宫灯底部流苏 / 乐高边角附件）
  if (skin === 'a_scroll') {
    for (const ry of [cy - 6, cy + cardH - 6]) {
      ctx.fillStyle = '#6b4528';
      rrect(ctx, cx - 10, ry, cardW + 20, 12, 5); ctx.fill();
      ctx.fillStyle = '#cfa968';
      ctx.fillRect(cx - 10, ry, 22, 12);
      ctx.fillRect(cx + cardW - 12, ry, 22, 12);
    }
  }

  if (skin === 'm_binder') {
    for (let i = 0; i < 5; i++) {
      const ry = cy + 48 + ((cardH - 96) * i) / 4;
      ctx.fillStyle = '#64748b';
      rrect(ctx, cx - 10, ry, 34, 9, 4); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 28, ry + 4.5, 6.5, 0, Math.PI * 2); ctx.fillStyle = '#cbd5e1'; ctx.fill();
    }
  }

  if (skin === 'a_lantern') {
    const by = cy + cardH;
    ctx.save();
    ctx.fillStyle = '#2f190f'; ctx.strokeStyle = '#c59750'; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 10, by); ctx.lineTo(cx + cardW + 10, by);
    ctx.lineTo(cx + cardW - 16, by + 22); ctx.lineTo(cx + 16, by + 22); ctx.closePath();
    ctx.fill(); ctx.stroke();
    // 三缕朱红流苏
    for (const [tx, len] of [[cx + 64, 44], [cx + cardW / 2, 62], [cx + cardW - 64, 44]] as const) {
      ctx.strokeStyle = '#e8c374'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(tx, by + 22); ctx.lineTo(tx, by + 36); ctx.stroke();
      ctx.beginPath(); ctx.arc(tx, by + 38, 5, 0, Math.PI * 2); ctx.fillStyle = '#f0ce82'; ctx.fill();
      ctx.fillStyle = '#c4322b';
      ctx.beginPath();
      ctx.moveTo(tx - 8, by + 43); ctx.lineTo(tx + 8, by + 43);
      ctx.lineTo(tx + 12, by + 43 + len); ctx.lineTo(tx - 12, by + 43 + len); ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // 乐高边角附件（胶带 / 图钉 / 回形针）
  if (PROP_MOUNT_CAPABLE_SKINS.has(skin) && spec.mount !== 'none') {
    if (spec.mount === 'tape') {
      const drawTape = (tx: number, ty: number, rad: number) => {
        ctx.save(); ctx.translate(tx, ty); ctx.rotate(rad);
        ctx.fillStyle = 'rgba(246, 224, 162, 0.82)';
        ctx.strokeStyle = 'rgba(186, 164, 114, 0.55)';
        ctx.fillRect(-44, -12, 88, 24); ctx.strokeRect(-44, -12, 88, 24);
        ctx.restore();
      };
      drawTape(cx + 68, cy + 2, -0.19);
      drawTape(cx + cardW - 68, cy + 2, 0.16);
    } else if (spec.mount === 'pin' && skin !== 'f_bounty') {
      ctx.save();
      ctx.beginPath(); ctx.arc(cx + cardW / 2, cy, 13, 0, Math.PI * 2);
      ctx.fillStyle = '#c62828'; ctx.fill();
      ctx.beginPath(); ctx.arc(cx + cardW / 2 - 4, cy - 4, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fill();
      ctx.restore();
    } else if (spec.mount === 'clip') {
      ctx.save();
      ctx.translate(cx + cardW - 44, cy + 6);
      ctx.rotate(0.12);
      ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 4;
      rrect(ctx, -11, -24, 22, 54, 11); ctx.stroke();
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 2.5;
      rrect(ctx, -6, -16, 12, 36, 6); ctx.stroke();
      ctx.restore();
    }
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('导出 PNG 编码失败'));
    }, 'image/png');
  });
}
