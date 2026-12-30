import {
  propCardSummaryTitle,
  resolvePropCardStyle,
  type PropCardMaterial,
  type PropCardMeta,
} from '@/autoTag/immersiveDirector';
import { renderEraSkinPropCardPngBlob } from '@/floor/propCardEraExport';

interface MaterialPalette {
  bg: string;
  bgSoft: string;
  border: string;
  divider: string;
  fg: string;
  muted: string;
  font: string;
  radius: number;
}

const PALETTES: Record<PropCardMaterial, MaterialPalette> = {
  clean: {
    bg: '#f8fafc',
    bgSoft: 'rgba(15, 23, 42, 0.04)',
    border: '#cbd5e1',
    divider: '#94a3b8',
    fg: '#1e293b',
    muted: '#556478',
    font: '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
    radius: 10,
  },
  aged: {
    bg: '#f4ecda',
    bgSoft: 'rgba(92, 66, 36, 0.06)',
    border: '#cbb99a',
    divider: 'rgba(122, 96, 62, 0.5)',
    fg: '#2f2519',
    muted: '#6c5942',
    font: '"Songti SC", "Noto Serif SC", Georgia, serif',
    radius: 8,
  },
  parchment: {
    bg: '#f6eedc',
    bgSoft: 'rgba(132, 92, 46, 0.06)',
    border: '#bfa273',
    divider: 'rgba(154, 114, 62, 0.55)',
    fg: '#2c2116',
    muted: '#6f573d',
    font: '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif',
    radius: 4,
  },
  kraft: {
    bg: '#e7d4b6',
    bgSoft: 'rgba(68, 44, 20, 0.08)',
    border: '#b39268',
    divider: 'rgba(98, 70, 38, 0.5)',
    fg: '#2b1f13',
    muted: '#5d462e',
    font: '"PingFang SC", "Microsoft YaHei", sans-serif',
    radius: 6,
  },
  grid: {
    bg: '#fdfcf7',
    bgSoft: 'rgba(30, 41, 59, 0.04)',
    border: '#cfd8e3',
    divider: 'rgba(100, 116, 139, 0.4)',
    fg: '#1f2937',
    muted: '#5b6878',
    font: '"PingFang SC", "Microsoft YaHei", sans-serif',
    radius: 8,
  },
  dark: {
    bg: '#121823',
    bgSoft: 'rgba(148, 163, 184, 0.1)',
    border: '#2b384d',
    divider: 'rgba(148, 163, 184, 0.3)',
    fg: '#e5edf7',
    muted: '#8fa3bd',
    font: '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
    radius: 12,
  },
  glass: {
    bg: '#f8fafd',
    bgSoft: 'rgba(15, 23, 42, 0.045)',
    border: '#b6c4d6',
    divider: '#cbd5e1',
    fg: '#182334',
    muted: '#5b6b80',
    font: '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
    radius: 16,
  },
  lacquer: {
    bg: '#1c1613',
    bgSoft: 'rgba(212, 168, 83, 0.09)',
    border: '#5a4630',
    divider: 'rgba(212, 168, 83, 0.36)',
    fg: '#f2e6cf',
    muted: '#baa37e',
    font: '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif',
    radius: 6,
  },
  silk: {
    bg: '#ebf2f0',
    bgSoft: 'rgba(46, 107, 110, 0.06)',
    border: '#b2c8c4',
    divider: 'rgba(46, 107, 110, 0.36)',
    fg: '#1d3133',
    muted: '#516d70',
    font: '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif',
    radius: 4,
  },
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('读取原图失败，无法合成实体卡'));
    img.src = src;
  });
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of para) {
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawSerratedCardPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tooth = 12,
): void {
  const half = tooth / 2;
  const count = Math.max(4, Math.floor(w / tooth));
  const step = w / count;
  ctx.beginPath();
  ctx.moveTo(x, y + half);
  for (let i = 0; i < count; i++) {
    ctx.lineTo(x + i * step + step / 2, y);
    ctx.lineTo(x + (i + 1) * step, y + half);
  }
  ctx.lineTo(x + w, y + h - half);
  for (let i = count - 1; i >= 0; i--) {
    ctx.lineTo(x + i * step + step / 2, y + h);
    ctx.lineTo(x + i * step, y + h - half);
  }
  ctx.closePath();
}

function drawNotchedCardPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  notchR = 12,
): void {
  const midY = y + h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, midY - notchR);
  ctx.arc(x + w, midY, notchR, -Math.PI / 2, Math.PI / 2, true);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, midY + notchR);
  ctx.arc(x, midY, notchR, Math.PI / 2, -Math.PI / 2, true);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function barcodeWidths(code: string): number[] {
  let seed = 2166136261;
  for (let i = 0; i < code.length; i++) {
    seed ^= code.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < 38; i++) {
    seed = Math.imul(seed ^ (i + 17), 1664525) + 1013904223;
    const pick = Math.abs(seed >>> 0) % 4;
    out.push(pick === 0 ? 4 : pick === 1 ? 3 : 1.6);
  }
  return out;
}

/**
 * 离线纯原生 Canvas 合成 2× 高清「剧情道具卡 + 原图」完整 PNG。
 * 完全不依赖 DOM 截屏与折叠态，1:1 还原 5 版式 × 9 材质 × 10 装帧边饰 × 4 印章、流式底栏与条形码。
 */
export async function renderPropCardPngBlob(
  imageSrc: string,
  prop: PropCardMeta,
): Promise<Blob> {
  const img = await loadImage(imageSrc);
  const spec = resolvePropCardStyle(prop);
  if (spec.skin) {
    return await renderEraSkinPropCardPngBlob(img, prop, spec);
  }
  const pal = PALETTES[spec.material];

  const isLandscapeImg =
    img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth > img.naturalHeight * 1.08;
  // 横图禁止强塞左右分栏左列（避免缩小成邮票并在下方留大片空洞），自动切换宽幅上下卡
  const isSplit = spec.layout === 'split' && !isLandscapeImg;
  const isCompactTicket =
    spec.layout === 'record' && (spec.edge === 'serrated' || spec.edge === 'notched');
  const isMediaFirstFrame = spec.layout === 'frame' && spec.edge !== 'bezel';

  const cardW = isSplit
    ? 760
    : isCompactTicket
      ? isLandscapeImg
        ? 630
        : 540
      : isLandscapeImg
        ? 720
        : spec.layout === 'frame'
          ? 680
          : 600;
  const outerPad = 34;
  const padLeft = spec.edge === 'double' ? 32 : 24;
  const padRight = spec.edge === 'stitched' ? 50 : spec.edge === 'double' ? 32 : 24;
  const padTop =
    spec.edge === 'punched'
      ? 40
      : spec.edge === 'film'
        ? 38
        : spec.edge === 'scroll'
          ? 32
          : spec.edge === 'serrated'
            ? 32
            : 24;
  const padBottom =
    spec.edge === 'film'
      ? 38
      : spec.edge === 'scroll'
        ? 32
        : spec.edge === 'serrated'
          ? 32
          : isMediaFirstFrame && spec.edge === 'taped'
            ? 30
            : 24;
  const folderTabH = spec.edge === 'punched' ? 28 : 0;
  const innerW = cardW - padLeft - padRight;

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('浏览器不支持 Canvas 2D 合成');

  const monoFont = '"Cascadia Mono", Consolas, monospace';

  // 计算抬头区高度（非监控 frame 让图置顶，不在顶部放抬头）
  const hasTopHeader = isMediaFirstFrame
    ? false
    : spec.layout === 'frame'
      ? Boolean(prop.title || prop.meta || spec.edge === 'bezel')
      : Boolean(prop.title || (spec.layout === 'terminal' && prop.meta));
  let headerH = 0;
  let titleLines: string[] = [];
  if (hasTopHeader) {
    if (prop.title) {
      mctx.font = `700 22px ${pal.font}`;
      const maxTitleW = spec.layout === 'terminal' || spec.layout === 'frame' ? innerW - 150 : innerW;
      titleLines = wrapTextLines(mctx, prop.title, Math.max(160, maxTitleW));
      headerH += titleLines.length * 30;
    } else if (spec.layout === 'frame' && spec.edge === 'bezel') {
      headerH += 24;
    }
    if (spec.layout === 'record' && prop.meta && spec.edge !== 'punched') {
      headerH += 22;
    }
    headerH += spec.layout === 'frame' ? 12 : 22;
  }

  // 画幅优先模式底部题签行测量
  const hasBottomCaptionHeader = isMediaFirstFrame && Boolean(prop.title || prop.meta);
  let captionTitleLines: string[] = [];
  let captionHeaderH = 0;
  if (hasBottomCaptionHeader) {
    if (prop.title) {
      mctx.font = `700 20px ${pal.font}`;
      const maxCapW = prop.meta ? innerW - 170 : innerW;
      captionTitleLines = wrapTextLines(mctx, prop.title, Math.max(180, maxCapW));
      captionHeaderH = Math.max(26, captionTitleLines.length * 26);
    } else {
      captionHeaderH = 22;
    }
  }

  // 计算图片尺寸
  const imgAspect =
    img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalHeight / img.naturalWidth : 1.2;
  const splitGap = 24;
  const mediaW = isSplit ? Math.round(innerW * 0.44) : innerW;
  const mediaH = Math.min(isSplit ? 460 : 920, Math.max(140, Math.round(mediaW * imgAspect)));

  // 计算详情区高度（split 左右分栏时仅 rows 放右栏，body 通栏落底）
  const detailW = isSplit ? innerW - mediaW - splitGap : innerW;
  const belowW = innerW;
  interface MeasuredRow {
    k: string;
    vLines: string[];
    h: number;
    hl: boolean;
  }
  const measuredRows: MeasuredRow[] = [];
  let rowsTotalH = 0;
  if (prop.rows?.length) {
    mctx.font = `400 18px ${pal.font}`;
    for (let i = 0; i < prop.rows.length; i++) {
      const [k, v] = prop.rows[i];
      const kW = Math.min(detailW * 0.44, mctx.measureText(k).width + 12);
      const vLines = wrapTextLines(mctx, v, Math.max(100, detailW - kW - 10));
      const h = Math.max(28, vLines.length * 25 + 10);
      measuredRows.push({ k, vLines, h, hl: prop.highlight === i });
      rowsTotalH += h;
    }
  }

  let bodyLines: string[] = [];
  let bodyH = 0;
  if (prop.body) {
    mctx.font = `400 18px ${pal.font}`;
    const bodyContainerW = isSplit ? belowW : detailW;
    const bodyMaxW =
      spec.layout === 'terminal'
        ? bodyContainerW - 28
        : spec.layout === 'excerpt'
          ? bodyContainerW - 18
          : bodyContainerW;
    bodyLines = wrapTextLines(mctx, prop.body, Math.max(120, bodyMaxW));
    bodyH = bodyLines.length * 28 + (spec.layout === 'terminal' ? 24 : 6);
  }

  const showFooterMeta =
    Boolean(prop.meta) &&
    spec.edge !== 'punched' &&
    spec.layout !== 'terminal' &&
    spec.layout !== 'frame' &&
    !(spec.layout === 'record' && Boolean(prop.title));

  // 测量印章尺寸（与流式底栏同行排布，零 75px 空洞）
  let stampBoxW = 0;
  let stampBoxH = 0;
  if (prop.stamp) {
    if (spec.stampStyle === 'round') {
      stampBoxW = 72;
      stampBoxH = 72;
    } else if (spec.stampStyle === 'square') {
      const chars = [...prop.stamp].slice(0, 6);
      const twoCol = chars.length >= 4;
      const colRows = twoCol ? Math.ceil(chars.length / 2) : chars.length;
      stampBoxW = twoCol ? 48 : 30;
      stampBoxH = Math.max(44, colRows * 18 + 14);
    } else if (spec.stampStyle === 'rect') {
      mctx.font = `800 16px ${pal.font}`;
      stampBoxW = Math.max(66, mctx.measureText(prop.stamp).width + 24);
      stampBoxH = 34;
    } else {
      mctx.font = `700 14px ${pal.font}`;
      stampBoxW = Math.max(68, mctx.measureText(prop.stamp).width + 26);
      stampBoxH = 30;
    }
  }

  let footMetaLines: string[] = [];
  if (showFooterMeta && prop.meta) {
    mctx.font = `400 15px ${monoFont}`;
    const metaMaxW = prop.stamp ? Math.max(140, innerW - stampBoxW - 24) : innerW;
    footMetaLines = wrapTextLines(mctx, prop.meta, metaMaxW);
  }
  const footMetaH = footMetaLines.length ? footMetaLines.length * 21 : 0;
  const barcodeBlockH = spec.barcode ? 46 : 0;
  const leftFooterH = barcodeBlockH + (barcodeBlockH && footMetaH ? 8 : 0) + footMetaH;
  const hasFooter = Boolean(spec.barcode || footMetaH > 0 || prop.stamp);
  const footerTopGap = hasFooter ? (spec.barcode ? 20 : 12) : 0;
  const footerH = hasFooter ? footerTopGap + Math.max(leftFooterH, stampBoxH) : 0;

  const detailTotalH = isSplit
    ? rowsTotalH
    : (captionHeaderH > 0 ? captionHeaderH : 0) +
      (captionHeaderH && rowsTotalH ? 10 : 0) +
      rowsTotalH +
      ((captionHeaderH || rowsTotalH) && bodyH ? 8 : 0) +
      bodyH;

  const contentH = isSplit
    ? Math.max(mediaH, rowsTotalH) + (bodyH > 0 ? 22 + bodyH : 0)
    : mediaH + (detailTotalH > 0 ? 16 + detailTotalH : 0);

  const cardH = padTop + headerH + contentH + footerH + padBottom;

  const dpr = 2;
  const totalW = cardW + outerPad * 2;
  const totalH = cardH + folderTabH + outerPad * 2;

  const canvas = document.createElement('canvas');
  canvas.width = totalW * dpr;
  canvas.height = totalH * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化导出画布');
  ctx.scale(dpr, dpr);

  const cardX = outerPad;
  const cardY = outerPad + folderTabH;

  // 文件夹标签耳
  if (spec.edge === 'punched') {
    const tabW = Math.min(cardW * 0.56, 260);
    ctx.save();
    drawRoundedRectPath(ctx, cardX + 20, outerPad, tabW, folderTabH + 6, 10);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = `700 14px ${pal.font}`;
    ctx.fillStyle = pal.muted;
    ctx.textBaseline = 'middle';
    const tabLabel = (prop.meta || prop.title || 'ARCHIVE').slice(0, 20);
    ctx.fillText(tabLabel, cardX + 36, outerPad + folderTabH / 2 + 1);
    ctx.restore();
  }

  // 主卡片路径 + 阴影
  ctx.save();
  ctx.shadowColor =
    spec.material === 'dark' || spec.material === 'lacquer'
      ? 'rgba(0,0,0,0.48)'
      : 'rgba(15,23,42,0.18)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  const traceCard = () => {
    if (spec.edge === 'serrated') drawSerratedCardPath(ctx, cardX, cardY, cardW, cardH, 14);
    else if (spec.edge === 'notched')
      drawNotchedCardPath(ctx, cardX, cardY, cardW, cardH, pal.radius, 12);
    else drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, pal.radius);
  };
  traceCard();
  ctx.fillStyle = pal.bg;
  ctx.fill();
  ctx.restore();

  // 卡片内部纹理裁剪
  ctx.save();
  traceCard();
  ctx.clip();

  if (spec.material === 'grid') {
    ctx.strokeStyle = 'rgba(100,116,139,0.11)';
    ctx.lineWidth = 1;
    for (let gx = cardX; gx < cardX + cardW; gx += 24) {
      ctx.beginPath();
      ctx.moveTo(gx, cardY);
      ctx.lineTo(gx, cardY + cardH);
      ctx.stroke();
    }
    for (let gy = cardY; gy < cardY + cardH; gy += 24) {
      ctx.beginPath();
      ctx.moveTo(cardX, gy);
      ctx.lineTo(cardX + cardW, gy);
      ctx.stroke();
    }
  } else if (spec.material === 'parchment' || spec.material === 'aged') {
    const grad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    grad.addColorStop(0, 'rgba(255,252,240,0.42)');
    grad.addColorStop(1, 'rgba(182,144,86,0.12)');
    ctx.fillStyle = grad;
    ctx.fillRect(cardX, cardY, cardW, cardH);
  } else if (spec.material === 'silk') {
    const grad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    grad.addColorStop(0, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(154,194,190,0.15)');
    ctx.fillStyle = grad;
    ctx.fillRect(cardX, cardY, cardW, cardH);
  } else if (spec.material === 'lacquer') {
    const grad = ctx.createRadialGradient(
      cardX + cardW * 0.25,
      cardY + cardH * 0.15,
      20,
      cardX + cardW * 0.25,
      cardY + cardH * 0.15,
      cardW * 0.9,
    );
    grad.addColorStop(0, 'rgba(212,168,83,0.11)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cardX, cardY, cardW, cardH);
  } else if (spec.material === 'dark') {
    const grad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + 180);
    grad.addColorStop(0, 'rgba(56,189,248,0.08)');
    grad.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cardX, cardY, cardW, 180);
  }

  // 卡片边框
  traceCard();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  if (spec.edge === 'notched') ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // 装帧边饰细节
  if (spec.edge === 'punched') {
    ctx.fillStyle = 'rgba(15,23,42,0.18)';
    for (const dx of [-48, 48]) {
      ctx.beginPath();
      ctx.arc(cardX + cardW / 2 + dx, cardY + 18, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (spec.edge === 'double') {
    ctx.strokeStyle = spec.material === 'lacquer' ? 'rgba(212,168,83,0.48)' : pal.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(cardX + 9, cardY + 9, cardW - 18, cardH - 18);
    ctx.strokeStyle = spec.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cardX + 9, cardY + 25);
    ctx.lineTo(cardX + 9, cardY + 9);
    ctx.lineTo(cardX + 25, cardY + 9);
    ctx.moveTo(cardX + cardW - 25, cardY + cardH - 9);
    ctx.lineTo(cardX + cardW - 9, cardY + cardH - 9);
    ctx.lineTo(cardX + cardW - 9, cardY + cardH - 25);
    ctx.stroke();
  } else if (spec.edge === 'bezel') {
    ctx.strokeStyle = spec.accent;
    ctx.lineWidth = 2.4;
    const cs = 16;
    const inset = 10;
    const corners: Array<[number, number, number, number]> = [
      [cardX + inset, cardY + inset, 1, 1],
      [cardX + cardW - inset, cardY + inset, -1, 1],
      [cardX + inset, cardY + cardH - inset, 1, -1],
      [cardX + cardW - inset, cardY + cardH - inset, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + sy * cs);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + sx * cs, cy);
      ctx.stroke();
    }
  } else if (spec.edge === 'stitched') {
    const railX = cardX + cardW - 30;
    ctx.fillStyle = pal.bgSoft;
    ctx.fillRect(railX, cardY, 30, cardH);
    ctx.strokeStyle = pal.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(railX, cardY);
    ctx.lineTo(railX, cardY + cardH);
    ctx.stroke();
    ctx.fillStyle = pal.muted;
    ctx.strokeStyle = pal.muted;
    ctx.lineWidth = 1.6;
    for (let i = 1; i <= 4; i++) {
      const sy = cardY + (cardH * i) / 5;
      ctx.beginPath();
      ctx.arc(railX + 11, sy, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(railX + 14, sy);
      ctx.lineTo(cardX + cardW - 2, sy);
      ctx.stroke();
    }
  } else if (spec.edge === 'scroll') {
    const drawRod = (ry: number) => {
      const grad = ctx.createLinearGradient(cardX, ry, cardX, ry + 10);
      grad.addColorStop(0, '#8b6243');
      grad.addColorStop(0.6, '#5e3e28');
      grad.addColorStop(1, '#3f2819');
      ctx.fillStyle = grad;
      ctx.fillRect(cardX, ry, cardW, 10);
      const capGrad = ctx.createLinearGradient(cardX, ry, cardX, ry + 10);
      capGrad.addColorStop(0, '#d7b983');
      capGrad.addColorStop(1, '#7a5c2f');
      ctx.fillStyle = capGrad;
      ctx.fillRect(cardX, ry, 18, 10);
      ctx.fillRect(cardX + cardW - 18, ry, 18, 10);
    };
    drawRod(cardY);
    drawRod(cardY + cardH - 10);
  } else if (spec.edge === 'film') {
    const drawStrip = (sy: number) => {
      ctx.fillStyle = '#0b0f17';
      ctx.fillRect(cardX, sy, cardW, 22);
      ctx.fillStyle = 'rgba(232,238,248,0.24)';
      for (let fx = cardX + 12; fx < cardX + cardW - 14; fx += 32) {
        drawRoundedRectPath(ctx, fx, sy + 6, 14, 10, 2);
        ctx.fill();
      }
    };
    drawStrip(cardY);
    drawStrip(cardY + cardH - 22);
  }

  let cursorY = cardY + padTop;
  const contentX = cardX + padLeft;

  // 绘制抬头
  if (hasTopHeader) {
    if (spec.layout === 'terminal' || spec.layout === 'frame') {
      let leftX = contentX;
      if (spec.layout === 'frame' && spec.edge === 'bezel') {
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(leftX + 5, cursorY + 11, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `700 14px ${monoFont}`;
        ctx.textBaseline = 'top';
        ctx.fillText('REC', leftX + 15, cursorY + 4);
        leftX += 58;
      } else if (spec.layout === 'terminal') {
        ctx.fillStyle = spec.accent;
        ctx.globalAlpha = 0.75;
        ctx.beginPath();
        ctx.arc(leftX + 5, cursorY + 12, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.arc(leftX + 17, cursorY + 12, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        leftX += 30;
      }
      if (titleLines.length) {
        ctx.font = `700 22px ${pal.font}`;
        ctx.fillStyle = pal.fg;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        for (let i = 0; i < titleLines.length; i++) {
          ctx.fillText(titleLines[i], leftX, cursorY + i * 30);
        }
      }
      if (prop.meta) {
        ctx.font = `400 15px ${monoFont}`;
        ctx.fillStyle = pal.muted;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText(prop.meta, contentX + innerW, cursorY + 4);
        ctx.textAlign = 'left';
      }
      cursorY += headerH;
      if (spec.layout === 'terminal') {
        ctx.strokeStyle = pal.divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(contentX, cursorY - 10);
        ctx.lineTo(contentX + innerW, cursorY - 10);
        ctx.stroke();
      }
    } else if (spec.layout === 'excerpt') {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `700 22px ${pal.font}`;
      ctx.fillStyle = pal.fg;
      for (let i = 0; i < titleLines.length; i++) {
        ctx.fillText(titleLines[i], contentX, cursorY + i * 30);
      }
      cursorY += headerH;
      ctx.strokeStyle = pal.divider;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(contentX, cursorY - 12);
      ctx.lineTo(contentX + innerW, cursorY - 12);
      ctx.moveTo(contentX, cursorY - 8);
      ctx.lineTo(contentX + innerW, cursorY - 8);
      ctx.stroke();
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = `700 22px ${pal.font}`;
      ctx.fillStyle = pal.fg;
      for (let i = 0; i < titleLines.length; i++) {
        ctx.fillText(titleLines[i], contentX + innerW / 2, cursorY + i * 30);
      }
      if (spec.layout === 'record' && prop.meta && spec.edge !== 'punched') {
        ctx.font = `400 15px ${monoFont}`;
        ctx.fillStyle = pal.muted;
        ctx.fillText(prop.meta, contentX + innerW / 2, cursorY + titleLines.length * 30 + 2);
      }
      ctx.textAlign = 'left';
      cursorY += headerH;
      ctx.strokeStyle = pal.divider;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(contentX, cursorY - 10);
      ctx.lineTo(contentX + innerW, cursorY - 10);
      ctx.stroke();
    }
  }

  // 绘制内嵌图片（保持原始比例裁剪填满目标画框）
  const mediaX = contentX;
  const mediaY = cursorY;
  ctx.save();
  drawRoundedRectPath(ctx, mediaX, mediaY, mediaW, mediaH, 6);
  ctx.clip();
  const srcRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const dstRatio = mediaW / Math.max(1, mediaH);
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (srcRatio > dstRatio) {
    sw = img.naturalHeight * dstRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / dstRatio;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, mediaX, mediaY, mediaW, mediaH);
  ctx.restore();

  ctx.strokeStyle = spec.material === 'lacquer' ? 'rgba(212,168,83,0.4)' : pal.border;
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, mediaX, mediaY, mediaW, mediaH, 6);
  ctx.stroke();

  // 绘制详情区
  const detailX = isSplit ? contentX + mediaW + splitGap : contentX;
  let detailY = isSplit ? cursorY : cursorY + mediaH + 16;

  // 画幅优先底部题签行
  if (!isSplit && hasBottomCaptionHeader) {
    ctx.textBaseline = 'top';
    if (captionTitleLines.length) {
      ctx.font = `700 20px ${pal.font}`;
      ctx.fillStyle = spec.material === 'lacquer' ? '#f3dca8' : pal.fg;
      ctx.textAlign = 'left';
      for (let i = 0; i < captionTitleLines.length; i++) {
        ctx.fillText(captionTitleLines[i], detailX, detailY + i * 26);
      }
    }
    if (prop.meta) {
      ctx.font = `400 14px ${monoFont}`;
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(prop.meta, detailX + detailW, detailY + 4);
      ctx.textAlign = 'left';
    }
    detailY += captionHeaderH + (measuredRows.length ? 10 : bodyLines.length ? 8 : 0);
  }

  if (measuredRows.length) {
    ctx.textBaseline = 'top';
    for (let i = 0; i < measuredRows.length; i++) {
      const row = measuredRows[i];
      ctx.font = `400 18px ${pal.font}`;
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.fillText(row.k, detailX, detailY);

      ctx.font = row.hl ? `700 18px ${pal.font}` : `400 18px ${pal.font}`;
      ctx.fillStyle = row.hl ? spec.accent : pal.fg;
      ctx.textAlign = 'right';
      for (let li = 0; li < row.vLines.length; li++) {
        ctx.fillText(row.vLines[li], detailX + detailW, detailY + li * 25);
      }
      ctx.textAlign = 'left';
      detailY += row.h;

      if (i < measuredRows.length - 1) {
        ctx.save();
        ctx.strokeStyle = pal.divider;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(detailX, detailY - 5);
        ctx.lineTo(detailX + detailW, detailY - 5);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (!isSplit && bodyLines.length) detailY += 10;
  }

  // split 模式下，body 通栏渲染在左右两列下方
  let belowX = detailX;
  let belowY = detailY;
  let belowDrawW = detailW;
  if (isSplit && bodyLines.length) {
    belowX = contentX;
    belowY = mediaY + Math.max(mediaH, rowsTotalH) + 12;
    belowDrawW = belowW;
    ctx.save();
    ctx.strokeStyle = pal.divider;
    ctx.globalAlpha = 0.45;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(belowX, belowY);
    ctx.lineTo(belowX + belowDrawW, belowY);
    ctx.stroke();
    ctx.restore();
    belowY += 10;
  }

  if (bodyLines.length) {
    ctx.font = `400 18px ${pal.font}`;
    ctx.textBaseline = 'top';
    if (spec.layout === 'terminal') {
      drawRoundedRectPath(ctx, belowX, belowY, belowDrawW, bodyH, 8);
      ctx.fillStyle = pal.bgSoft;
      ctx.fill();
      ctx.fillStyle = spec.accent;
      ctx.fillRect(belowX, belowY, 4, bodyH);
      ctx.fillStyle = pal.fg;
      for (let i = 0; i < bodyLines.length; i++) {
        ctx.fillText(bodyLines[i], belowX + 16, belowY + 12 + i * 28);
      }
    } else if (spec.layout === 'excerpt') {
      ctx.save();
      ctx.fillStyle = spec.accent;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(belowX, belowY + 2, 3, Math.max(20, bodyH - 8));
      ctx.restore();
      ctx.fillStyle = pal.fg;
      for (let i = 0; i < bodyLines.length; i++) {
        ctx.fillText(bodyLines[i], belowX + 14, belowY + i * 28);
      }
    } else if (spec.layout === 'frame') {
      ctx.fillStyle = pal.muted;
      for (let i = 0; i < bodyLines.length; i++) {
        ctx.fillText(bodyLines[i], belowX, belowY + i * 28);
      }
    } else {
      ctx.fillStyle = pal.fg;
      for (let i = 0; i < bodyLines.length; i++) {
        ctx.fillText(bodyLines[i], belowX, belowY + i * 28);
      }
    }
  }

  // 流式无空洞底栏（左侧条码/落款 + 右侧印章，垂直底对齐）
  if (hasFooter) {
    const footerTopY = cardY + cardH - padBottom - Math.max(leftFooterH, stampBoxH);
    const footerBottomY = cardY + cardH - padBottom;

    if (spec.barcode) {
      ctx.save();
      ctx.strokeStyle = pal.divider;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(contentX, footerTopY - 10);
      ctx.lineTo(contentX + innerW, footerTopY - 10);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.82;

      const widths = barcodeWidths(spec.barcode);
      const hasStamp = Boolean(prop.stamp);
      const totalBarsW = widths.reduce((sum, w) => sum + w + 2.5, 0);
      const maxBarcodeW = hasStamp ? Math.max(120, innerW - stampBoxW - 24) : innerW;
      const barScale = totalBarsW > maxBarcodeW ? maxBarcodeW / totalBarsW : 1;
      const barDrawY = footerBottomY - leftFooterH;
      let bx = hasStamp ? contentX : contentX + (innerW - totalBarsW * barScale) / 2;
      ctx.fillStyle = pal.fg;
      for (const w of widths) {
        ctx.fillRect(bx, barDrawY, w * barScale, 24);
        bx += (w + 2.5) * barScale;
      }
      ctx.font = `400 13px ${monoFont}`;
      ctx.fillStyle = pal.muted;
      ctx.textBaseline = 'top';
      if (hasStamp) {
        ctx.textAlign = 'left';
        ctx.fillText(spec.barcode, contentX, barDrawY + 28, maxBarcodeW);
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(spec.barcode, contentX + innerW / 2, barDrawY + 28);
        ctx.textAlign = 'left';
      }
      ctx.restore();
    }

    if (footMetaLines.length) {
      ctx.font = `400 15px ${monoFont}`;
      ctx.fillStyle = pal.muted;
      ctx.textBaseline = 'top';
      const metaStartY = footerBottomY - footMetaH;
      if (prop.stamp || spec.barcode) {
        ctx.textAlign = 'left';
        for (let i = 0; i < footMetaLines.length; i++) {
          ctx.fillText(footMetaLines[i], contentX, metaStartY + i * 21);
        }
      } else {
        ctx.textAlign = 'right';
        for (let i = 0; i < footMetaLines.length; i++) {
          ctx.fillText(footMetaLines[i], contentX + innerW, metaStartY + i * 21);
        }
        ctx.textAlign = 'left';
      }
    }

    if (prop.stamp) {
      ctx.save();
      ctx.globalAlpha = 0.8;
      const isDarkSurface = spec.material === 'lacquer' || spec.material === 'dark';
      const stampColor =
        spec.stampStyle === 'square' ? (isDarkSurface ? '#e66a5c' : '#b83227') : spec.accent;
      ctx.strokeStyle = stampColor;
      ctx.fillStyle = stampColor;
      const rightEdgeX = contentX + innerW;
      const stampCenterY = footerBottomY - stampBoxH / 2;

      if (spec.stampStyle === 'round') {
        const cx = rightEdgeX - 36;
        const cy = stampCenterY;
        ctx.translate(cx, cy);
        ctx.rotate(-0.21);
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(0, 0, 32, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, 27, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `700 12px ${pal.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = wrapTextLines(ctx, prop.stamp, 46).slice(0, 2);
        lines.forEach((line, idx) => {
          ctx.fillText(line, 0, (idx - (lines.length - 1) / 2) * 15);
        });
      } else if (spec.stampStyle === 'square') {
        const chars = [...prop.stamp].slice(0, 6);
        const twoCol = chars.length >= 4;
        const colRows = twoCol ? Math.ceil(chars.length / 2) : chars.length;
        const boxH = Math.max(44, colRows * 18 + 14);
        const boxW = twoCol ? 48 : 30;
        ctx.translate(rightEdgeX - boxW / 2 - 2, stampCenterY);
        ctx.rotate(-0.045);
        ctx.fillStyle = isDarkSurface ? 'rgba(230, 106, 92, 0.14)' : 'rgba(184, 50, 39, 0.08)';
        ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
        ctx.lineWidth = 2.2;
        ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
        ctx.fillStyle = stampColor;
        ctx.font = `700 ${twoCol ? 15 : 16}px ${pal.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (twoCol) {
          const rightCol = chars.slice(0, colRows);
          const leftCol = chars.slice(colRows);
          rightCol.forEach((ch, idx) => {
            ctx.fillText(ch, 10, (idx - (rightCol.length - 1) / 2) * 18);
          });
          leftCol.forEach((ch, idx) => {
            ctx.fillText(ch, -10, (idx - (leftCol.length - 1) / 2) * 18);
          });
        } else {
          chars.forEach((ch, idx) => {
            ctx.fillText(ch, 0, (idx - (chars.length - 1) / 2) * 18);
          });
        }
      } else if (spec.stampStyle === 'rect') {
        ctx.font = `800 15px ${pal.font}`;
        const tw = stampBoxW;
        const th = 30;
        ctx.translate(rightEdgeX - tw / 2 - 2, stampCenterY);
        ctx.rotate(-0.14);
        ctx.lineWidth = 2.4;
        drawRoundedRectPath(ctx, -tw / 2, -th / 2, tw, th, 4);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(prop.stamp, 0, 1);
      } else {
        ctx.font = `700 14px ${pal.font}`;
        const tw = stampBoxW;
        const th = 28;
        ctx.translate(rightEdgeX - tw / 2 - 2, stampCenterY);
        ctx.rotate(-0.12);
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        drawRoundedRectPath(ctx, -tw / 2, -th / 2, tw, th, 14);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(prop.stamp, 0, 1);
      }
      ctx.restore();
    }
  }

  ctx.restore();

  // 胶带贴角（画在卡片裁剪区域外，压住顶边）
  if (spec.edge === 'taped') {
    const drawTape = (cx: number, cy: number, rad: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rad);
      ctx.fillStyle = 'rgba(238, 224, 184, 0.78)';
      ctx.strokeStyle = 'rgba(196, 176, 128, 0.5)';
      ctx.lineWidth = 1;
      ctx.fillRect(-34, -10, 68, 20);
      ctx.strokeRect(-34, -10, 68, 20);
      ctx.restore();
    };
    drawTape(cardX + 54, cardY + 1, -0.19);
    drawTape(cardX + cardW - 54, cardY + 1, 0.17);
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('导出 PNG 编码失败'));
    }, 'image/png');
  });
}

export async function exportPropCardPng(
  imageSrc: string,
  prop: PropCardMeta,
  characterName: string,
): Promise<void> {
  const blob = await renderPropCardPngBlob(imageSrc, prop);
  const safeChar = characterName.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'card';
  const safeTitle = propCardSummaryTitle(prop)
    .replace(/[<>:"/\\|?*\u0000-\u001f\s]+/g, '_')
    .slice(0, 28);
  const filename = `bbi_card_${safeChar}_${safeTitle || 'prop'}.png`;
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}
