<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  getBonusCategoryLabel,
  type BonusTagMeta,
  type ConcreteBonusBoxTheme,
} from '@/autoTag/bonusPresets';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { ComicLayout } from '@/backends/mossLayout';
import type { Orientation } from '@/backends/size';
import BuiltinBonusBox from '@/components/BuiltinBonusBox.vue';
import CustomThemeStage from '@/components/CustomThemeStage.vue';
import Icon from '@/components/Icon.vue';
import Card from '@/floor/Card.vue';
import { getGenRecord, slotKey } from '@/floor/genState';
import { isImageMissing } from '@/floor/missingImages';
import { promptHash, type BbiImageEntry } from '@/floor/storage';
import { resolveFloorAppearance } from '@/state/appearanceThemes';
import {
  ensureAppearanceSettings,
  ensureBonusSettings,
  findCustomAppearancePack,
  type ComfyKind,
} from '@/state/settings';

export interface BonusDeckItem {
  prompt: string;
  nl: string;
  negative: string;
  characters: ImageCharacterPrompt[];
  size: Orientation;
  kind: ComfyKind;
  layout: ComicLayout | null;
  bonus: BonusTagMeta;
  tag: string;
  messageId: number;
  seq: number;
  swipeId: number;
  history: BbiImageEntry[];
  staleEntry: BbiImageEntry | null;
  totalSlotCount?: number;
  oldVersionCount?: number;
  chatId: string;
}

type ConcreteSkin = ConcreteBonusBoxTheme;

/** 会话内跨重水合保留每个楼层特典盲盒的展开态与当前翻页位置，避免后台出图重水合时意外合上。 */
const deckOpenState = reactive<Record<string, boolean>>({});
const deckPageState = reactive<Record<string, number>>({});
const deckSeenCount = reactive<Record<string, number>>({});

/* ============ 极轻柔 Web Audio 合成风铃与蓄力音效（零外部音频文件） ============ */
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    if (!sharedAudioCtx) sharedAudioCtx = new Ctx();
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playChargeSfx(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.36);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.048, now + 0.15);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.42);
  } catch {
    // 静默忽略浏览器自动播放限制
  }
}

function playBurstSfx(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const freqs = [1046.5, 1318.5, 1568.0, 1975.5, 2349.3];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.048 / (1 + idx * 0.12), t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.95);
    });
  } catch {
    // 静默忽略
  }
}

/* ============ 12 尖角立体多面星体（金平糖 / 小星形十二面体）纯数学 3D 网格 ============ */
type Vec3 = [number, number, number];
type Tri3 = [Vec3, Vec3, Vec3];

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const POLY_STAR_TRIS: readonly Tri3[] = (() => {
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawIco: Vec3[] = (
    [
      [-1, phi, 0],
      [1, phi, 0],
      [-1, -phi, 0],
      [1, -phi, 0],
      [0, -1, phi],
      [0, 1, phi],
      [0, -1, -phi],
      [0, 1, -phi],
      [phi, 0, -1],
      [phi, 0, 1],
      [-phi, 0, -1],
      [-phi, 0, 1],
    ] as Vec3[]
  ).map(norm3);

  const icoFaces: [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  const spikes: Vec3[] = rawIco.map(v => [v[0] * 1.9, v[1] * 1.9, v[2] * 1.9]);
  const valleys: Vec3[] = icoFaces.map(([a, b, c]) => {
    const m = norm3([
      rawIco[a][0] + rawIco[b][0] + rawIco[c][0],
      rawIco[a][1] + rawIco[b][1] + rawIco[c][1],
      rawIco[a][2] + rawIco[b][2] + rawIco[c][2],
    ]);
    return [m[0] * 0.92, m[1] * 0.92, m[2] * 0.92];
  });

  const edgeToFaces = new Map<string, number[]>();
  icoFaces.forEach((f, fi) => {
    const pairs: [number, number][] = [
      [f[0], f[1]],
      [f[1], f[2]],
      [f[2], f[0]],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const list = edgeToFaces.get(key) ?? [];
      list.push(fi);
      edgeToFaces.set(key, list);
    }
  });

  const tris: Tri3[] = [];
  edgeToFaces.forEach((fList, key) => {
    if (fList.length !== 2) return;
    const [u, v] = key.split('_').map(Number);
    const va = valleys[fList[0]];
    const vb = valleys[fList[1]];
    tris.push([spikes[u], va, vb]);
    tris.push([spikes[v], vb, va]);
  });

  return tris.map(([p0, p1, p2]): Tri3 => {
    const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const n: Vec3 = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    const cen: Vec3 = [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3];
    const dot = n[0] * cen[0] + n[1] * cen[1] + n[2] * cen[2];
    return dot < 0 ? [p0, p2, p1] : [p0, p1, p2];
  });
})();

const POLY_LIGHT = norm3([-0.48, -0.62, 0.84]);
const POLY_RIM = norm3([0.65, 0.42, 0.55]);

const SKIN_PALETTES: Record<ConcreteSkin, readonly string[]> = {
  'snow-globe': ['#ffffff', '#a6dcff', '#dff4ff', '#ffe29c', '#7bc4f2'],
  'firefly-jar': ['#fff6b8', '#ffc857', '#ff9f43', '#8ce6c8', '#ffffff'],
  'ink-scroll': ['#f5d48a', '#e05248', '#ffffff', '#7bb8b0', '#d9a452'],
  'pixel-chest': ['#ffe066', '#b894ff', '#ff5c8a', '#ffffff', '#6be5ff'],
  'wax-envelope': ['#f5dfb8', '#df4f45', '#ffffff', '#e6b868', '#5280a6'],
  'retro-tape': ['#ff8652', '#5ad0e6', '#fff2d6', '#ffd166', '#ffffff'],
  'polaroid-cam': ['#b8e0ad', '#fff8e2', '#f4c95d', '#e76f51', '#ffffff'],
  cube: ['#ffffff', '#fff2cc', '#e5cfa0', '#dce6fa', '#f6e7c4'],
  gacha: ['#ff5e6a', '#ffffff', '#ffe699', '#ff9aa2', '#ffd166'],
  orrery: ['#ffe5a3', '#d9a852', '#c8dcff', '#b89eff', '#f4b8d8'],
};

const SKIN_OPEN_BADGE: Record<ConcreteSkin, string> = {
  'snow-globe': '冬雪水晶球',
  'firefly-jar': '夏夜萤火瓶',
  'ink-scroll': '丹青手卷',
  'pixel-chest': '像素宝箱',
  'wax-envelope': '旧日信封',
  'retro-tape': '复古磁带',
  'polaroid-cam': '拍立得机',
  cube: '白金典藏',
  gacha: '精灵球扭蛋',
  orrery: '星夜魔盒',
};

const props = defineProps<{
  chatId: string;
  messageId: number;
  swipeId: number;
  items: BonusDeckItem[];
}>();

const deckKey = computed(() => `${props.chatId}:${props.messageId}:${props.swipeId}`);
const bonusCfg = computed(() => ensureBonusSettings());
const appearanceCfg = computed(() => ensureAppearanceSettings());
const resolvedAppearance = computed(() =>
  resolveFloorAppearance(appearanceCfg.value, bonusCfg.value.boxTheme, deckKey.value),
);
const customBonusPack = computed(() =>
  findCustomAppearancePack('bonus', resolvedAppearance.value.bonusCustomPackId),
);

const activeSkin = computed<ConcreteSkin>(() => resolvedAppearance.value.bonusSkin);

const expanded = computed<boolean>({
  get: () => !!deckOpenState[deckKey.value],
  set: v => {
    deckOpenState[deckKey.value] = v;
  },
});

const activeIndex = ref(0);
const phase = ref<'idle' | 'charging' | 'bursting'>('idle');
const justRevealed = ref(false);
const tiltStyle = ref<Record<string, string>>({});

const rootRef = ref<HTMLElement | null>(null);
const fxCanvasRef = ref<HTMLCanvasElement | null>(null);
const polyCanvasRef = ref<HTMLCanvasElement | null>(null);

watch(
  () => [deckKey.value, props.items.length] as const,
  ([k, len]) => {
    const prevCount = deckSeenCount[k] ?? len;
    if (len > prevCount) {
      activeIndex.value = len - 1;
      deckPageState[k] = activeIndex.value;
    } else {
      const saved = deckPageState[k] ?? 0;
      activeIndex.value = Math.min(Math.max(0, saved), Math.max(0, len - 1));
    }
    deckSeenCount[k] = len;
  },
  { immediate: true },
);

function setPage(idx: number): void {
  const clamped = Math.min(Math.max(0, idx), Math.max(0, props.items.length - 1));
  activeIndex.value = clamped;
  deckPageState[deckKey.value] = clamped;
}

const currentItem = computed<BonusDeckItem | null>(() => props.items[activeIndex.value] ?? props.items[0] ?? null);

const readyCount = computed(() =>
  props.items.filter(item => item.history.some(e => !isImageMissing(e.path))).length,
);

const busyCount = computed(() =>
  props.items.filter(item => {
    const rec = getGenRecord(slotKey(item.chatId, item.messageId, item.swipeId, item.seq));
    const curHash = promptHash(item.tag);
    return !!rec && rec.hash === curHash && (rec.phase === 'queued' || rec.phase === 'generating');
  }).length,
);

const SKIN_STATUS_COPY: Record<
  ConcreteSkin,
  { busy: string; ready: string; pending: string }
> = {
  cube: { busy: '显影充能中', ready: '点击拆盒', pending: '点击拆盒' },
  orrery: { busy: '星轨显影中', ready: '触碰共振', pending: '点击共振' },
  gacha: { busy: '显影摇晃中', ready: '捕获开启', pending: '点击开启' },
  'pixel-chest': { busy: '宝箱蓄能中', ready: '解锁开箱', pending: '点击开箱' },
  'snow-globe': { busy: '雪雾凝聚中', ready: '摇摇雪球', pending: '摇摇雪球' },
  'firefly-jar': { busy: '流萤汇聚中', ready: '打开瓶子', pending: '打开瓶子' },
  'ink-scroll': { busy: '丹青晕染中', ready: '展卷赏画', pending: '点击展卷' },
  'wax-envelope': { busy: '火漆封缄中', ready: '启封拆信', pending: '点击启封' },
  'retro-tape': { busy: '磁带倒带中', ready: '推带播放', pending: '点击播放' },
  'polaroid-cam': { busy: '相纸显影中', ready: '咔嚓出片', pending: '点击显影' },
};

const pillStatusText = computed(() => {
  const total = props.items.length;
  const skin = activeSkin.value;
  const skinName = customBonusPack.value ? customBonusPack.value.name : SKIN_OPEN_BADGE[skin];
  const copy = SKIN_STATUS_COPY[skin];
  if (busyCount.value > 0) {
    const prog = total > 1 ? ` (${readyCount.value}/${total})` : '';
    if (customBonusPack.value) return `${skinName} · 绘制中${prog} · 可先拆开`;
    return `${skinName} · ${copy.busy}${prog} · 可先开启`;
  }
  const countLabel = `${total} 帧`;
  if (readyCount.value === total && total > 0) {
    if (customBonusPack.value) return `${skinName} · ${countLabel} · 点击拆封`;
    return `${skinName} · ${countLabel} · ${copy.ready}`;
  }
  if (readyCount.value > 0) {
    return `${skinName} · 已成 ${readyCount.value}/${total} · 点击开启`;
  }
  return `${skinName} · ${countLabel} · ${copy.pending}`;
});

/* ============ 视口休眠 + Canvas 物理星尘/光学爆光 + 3D 多角星体引擎 ============ */
interface AmbientMote {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  phase: number;
  idx: number;
  star: boolean;
}

interface BurstMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  life: number;
  decay: number;
  c: string;
  shape: 'star' | 'ribbon' | 'dot';
}

let inViewport = true;
let rafId = 0;
let io: IntersectionObserver | null = null;
let ro: ResizeObserver | null = null;
let chargeTimer: ReturnType<typeof setTimeout> | null = null;
let revealTimer: ReturnType<typeof setTimeout> | null = null;

let fxW = 320;
let fxH = 290;
const ambientMotes: AmbientMote[] = Array.from({ length: 22 }, (_, i) => ({
  x: Math.random() * 320,
  y: Math.random() * 260,
  r: 1.1 + Math.random() * 2.0,
  vy: -(0.18 + Math.random() * 0.4),
  vx: (Math.random() - 0.5) * 0.26,
  phase: Math.random() * Math.PI * 2,
  idx: i,
  star: i % 3 === 0,
}));
const burstMotes: BurstMote[] = [];
let shockwave: { x: number; y: number; r: number; r2: number; maxR: number; alpha: number } | null = null;
let rays: { x: number; y: number; alpha: number; rot: number } | null = null;
let polyAx = 0.4;
let polyAy = 0.2;
let polyAz = 0;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

let fxResizeRaf = 0;

/**
 * 同步粒子画布物理像素尺寸（四重防爆守卫，彻底杜绝 Safari 下 33554432px 死循环）：
 * 1. 只测量宿主容器 rootRef（绝不测量 canvas 自身，切断 canvas -> deck -> ResizeObserver -> canvas 自反馈环）；
 * 2. 校验 canvas 处于 position:absolute，避免极端样式未就绪时按 dpr 写回属性把文档流撑高；
 * 3. 对逻辑宽高加硬上限（1200×2000），物理上杜绝指数爆炸；
 * 4. 像素宽高未变时直接跳过，避免重复触发 ResizeObserver。
 */
const FX_MAX_LOGICAL_W = 1200;
const FX_MAX_LOGICAL_H = 2000;
const FX_BLEED = 14;

function resizeFxCanvas(): void {
  const canvas = fxCanvasRef.value;
  const host = rootRef.value;
  if (!canvas || !host) return;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    if (window.getComputedStyle(canvas).position !== 'absolute') return;
  }
  const hostRect = host.getBoundingClientRect();
  if (!hostRect.width || !hostRect.height) return;
  const logicalW = Math.min(Math.max(1, hostRect.width + FX_BLEED * 2), FX_MAX_LOGICAL_W);
  const logicalH = Math.min(Math.max(1, hostRect.height + FX_BLEED * 2), FX_MAX_LOGICAL_H);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(logicalW * dpr);
  const targetH = Math.round(logicalH * dpr);
  fxW = logicalW;
  fxH = logicalH;
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function scheduleResizeFxCanvas(): void {
  if (typeof requestAnimationFrame !== 'function') {
    resizeFxCanvas();
    return;
  }
  if (fxResizeRaf) return;
  fxResizeRaf = requestAnimationFrame(() => {
    fxResizeRaf = 0;
    resizeFxCanvas();
  });
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  rot: number,
  color: string,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    ctx.lineTo(Math.cos(a + Math.PI / 4) * r * 0.34, Math.sin(a + Math.PI / 4) * r * 0.34);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

const customBonusTokens = computed(() => ({
  status: pillStatusText.value,
  count: props.items.length,
  ready: readyCount.value,
  busy: busyCount.value,
  titles: props.items.map(i => i.bonus.title).filter(Boolean).join('、'),
  phase: phase.value,
}));

const customBonusStateAttrs = computed(() => ({
  'data-phase': phase.value,
  'data-busy': busyCount.value > 0 ? '1' : '0',
}));

function renderPolyStarFrame(): void {
  const canvas = polyCanvasRef.value;
  if (!canvas || customBonusPack.value || activeSkin.value !== 'orrery' || expanded.value) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;
  const cx = W / 2;
  const cy = H / 2;
  const scale = 30;
  const sp = phase.value === 'charging' ? 4.8 : busyCount.value > 0 ? 2.4 : 1;

  polyAy += 0.015 * sp;
  polyAx += 0.008 * sp;
  polyAz += 0.004 * sp;

  ctx.clearRect(0, 0, W, H);
  const cx1 = Math.cos(polyAx);
  const sx1 = Math.sin(polyAx);
  const cy1 = Math.cos(polyAy);
  const sy1 = Math.sin(polyAy);
  const cz1 = Math.cos(polyAz);
  const sz1 = Math.sin(polyAz);

  const rot3 = (p: Vec3): Vec3 => {
    const x1 = p[0] * cy1 + p[2] * sy1;
    const z1 = -p[0] * sy1 + p[2] * cy1;
    const y2 = p[1] * cx1 - z1 * sx1;
    const z2 = p[1] * sx1 + z1 * cx1;
    return [x1 * cz1 - y2 * sz1, x1 * sz1 + y2 * cz1, z2];
  };

  const drawList: { z: number; pts: [Vec3, Vec3, Vec3]; fill: string; stroke: string }[] = [];
  for (let i = 0; i < POLY_STAR_TRIS.length; i++) {
    const [a, b, c] = POLY_STAR_TRIS[i];
    const ra = rot3(a);
    const rb = rot3(b);
    const rc = rot3(c);

    const e1: Vec3 = [rb[0] - ra[0], rb[1] - ra[1], rb[2] - ra[2]];
    const e2: Vec3 = [rc[0] - ra[0], rc[1] - ra[1], rc[2] - ra[2]];
    const n = norm3([
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ]);
    if (n[2] < -0.18) continue;

    const zAvg = (ra[2] + rb[2] + rc[2]) / 3;
    const diff = Math.max(0, n[0] * POLY_LIGHT[0] + n[1] * POLY_LIGHT[1] + n[2] * POLY_LIGHT[2]);
    const rim = Math.max(0, n[0] * POLY_RIM[0] + n[1] * POLY_RIM[1] + n[2] * POLY_RIM[2]);
    const spec = Math.pow(diff, 5);

    const r = Math.min(255, Math.round(78 + diff * 124 + rim * 64 + spec * 78));
    const g = Math.min(255, Math.round(82 + diff * 116 + rim * 42 + spec * 72));
    const bl = Math.min(255, Math.round(166 + diff * 86 + rim * 24 + spec * 44));

    drawList.push({
      z: zAvg,
      pts: [ra, rb, rc],
      fill: `rgb(${r},${g},${bl})`,
      stroke: `rgba(255, 244, 214, ${(0.18 + spec * 0.65).toFixed(2)})`,
    });
  }

  drawList.sort((a, b) => a.z - b.z);
  const persp = 5.4;
  for (const item of drawList) {
    ctx.beginPath();
    item.pts.forEach((p, idx) => {
      const k = persp / (persp - p[2] * 0.55);
      const sx = cx + p[0] * scale * k;
      const sy = cy + p[1] * scale * k;
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = item.fill;
    ctx.fill();
    ctx.strokeStyle = item.stroke;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}

function shouldKeepAnimating(): boolean {
  if (!inViewport) return false;
  if (prefersReducedMotion()) return false;
  if (!expanded.value) return true;
  return burstMotes.length > 0 || !!rays || !!shockwave;
}

function tickFrame(): void {
  rafId = 0;
  const canvas = fxCanvasRef.value;
  const skin = activeSkin.value;
  const colors = SKIN_PALETTES[skin];

  if (canvas) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, fxW, fxH);

      // 折叠态环境星尘
      if (!expanded.value) {
        const speedMul = busyCount.value > 0 ? 2.2 : 1;
        for (const p of ambientMotes) {
          p.x += p.vx * speedMul;
          p.y += p.vy * speedMul;
          p.phase += 0.045 * speedMul;
          if (p.y < 10) {
            p.y = fxH - 16;
            p.x = fxW * 0.2 + Math.random() * fxW * 0.6;
          }
          if (p.x < 8) p.x = fxW - 8;
          if (p.x > fxW - 8) p.x = 8;
          const a = 0.24 + (Math.sin(p.phase) * 0.5 + 0.5) * 0.62;
          const color = colors[p.idx % colors.length];
          if (p.star) {
            drawFourPointStar(ctx, p.x, p.y, p.r * 2.1, p.phase * 0.5, color, a);
          } else {
            ctx.save();
            ctx.globalAlpha = a;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
      }

      // 爆开瞬间纤细清透光学星针（lighter 混合，绝不糊屏）
      if (rays) {
        rays.alpha -= 0.044;
        rays.rot += 0.01;
        if (rays.alpha <= 0) {
          rays = null;
        } else {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.translate(rays.x, rays.y);
          ctx.rotate(rays.rot);
          const rayLen = Math.max(fxW, fxH) * 0.5;
          const tint =
            skin === 'gacha'
              ? 'rgba(255, 198, 206,'
              : skin === 'orrery' || skin === 'pixel-chest'
                ? 'rgba(216, 204, 255,'
                : skin === 'snow-globe'
                  ? 'rgba(182, 228, 255,'
                  : skin === 'polaroid-cam'
                    ? 'rgba(196, 234, 188,'
                    : 'rgba(255, 246, 224,';
          for (let i = 0; i < 10; i++) {
            ctx.rotate((Math.PI * 2) / 10);
            const len = i % 2 === 0 ? rayLen : rayLen * 0.66;
            const grad = ctx.createLinearGradient(0, 0, 0, -len);
            grad.addColorStop(0, `rgba(255, 255, 255, ${(rays.alpha * 0.72).toFixed(3)})`);
            grad.addColorStop(0.32, `${tint} ${(rays.alpha * 0.34).toFixed(3)})`);
            grad.addColorStop(1, `${tint} 0)`);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(-1.8, 0);
            ctx.lineTo(1.8, 0);
            ctx.lineTo(5.5, -len);
            ctx.lineTo(-5.5, -len);
            ctx.closePath();
            ctx.fill();
          }
          const coreGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 32);
          coreGrad.addColorStop(0, `rgba(255, 255, 255, ${(rays.alpha * 0.85).toFixed(3)})`);
          coreGrad.addColorStop(0.45, `${tint} ${(rays.alpha * 0.25).toFixed(3)})`);
          coreGrad.addColorStop(1, `${tint} 0)`);
          ctx.fillStyle = coreGrad;
          ctx.beginPath();
          ctx.arc(0, 0, 32, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // 双层清透脉冲光环
      if (shockwave) {
        shockwave.r += (shockwave.maxR - shockwave.r) * 0.16 + 3.8;
        shockwave.r2 += (shockwave.maxR * 0.78 - shockwave.r2) * 0.13 + 2.4;
        shockwave.alpha -= 0.042;
        if (shockwave.alpha <= 0) {
          shockwave = null;
        } else {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = shockwave.alpha * 0.85;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(0.8, 2.2 * shockwave.alpha);
          ctx.beginPath();
          ctx.arc(shockwave.x, shockwave.y, shockwave.r, 0, Math.PI * 2);
          ctx.stroke();

          ctx.globalAlpha = shockwave.alpha * 0.65;
          ctx.strokeStyle = colors[0];
          ctx.lineWidth = Math.max(0.6, 1.6 * shockwave.alpha);
          ctx.beginPath();
          ctx.arc(shockwave.x, shockwave.y, shockwave.r2, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 物理星芒与彩片喷涌
      for (let i = burstMotes.length - 1; i >= 0; i--) {
        const b = burstMotes[i];
        b.x += b.vx;
        b.y += b.vy;
        b.vx *= 0.965;
        b.vy = b.vy * 0.965 + 0.14;
        b.rot += b.vrot;
        b.life -= b.decay;
        if (b.life <= 0) {
          burstMotes.splice(i, 1);
          continue;
        }
        if (b.shape === 'star') {
          drawFourPointStar(ctx, b.x, b.y, b.size * 1.4, b.rot, b.c, b.life);
        } else if (b.shape === 'ribbon') {
          ctx.save();
          ctx.translate(b.x, b.y);
          ctx.rotate(b.rot);
          ctx.globalAlpha = b.life;
          ctx.fillStyle = b.c;
          ctx.fillRect(-b.size, -b.size * 0.36, b.size * 2, b.size * 0.72);
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = b.life;
          ctx.fillStyle = b.c;
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.size * 0.55, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  renderPolyStarFrame();

  if (shouldKeepAnimating()) {
    rafId = requestAnimationFrame(tickFrame);
  }
}

function ensureLoopRunning(): void {
  if (rafId || !shouldKeepAnimating()) return;
  rafId = requestAnimationFrame(tickFrame);
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function triggerBurstFx(): void {
  resizeFxCanvas();
  const colors = SKIN_PALETTES[activeSkin.value];
  const cx = fxW * 0.5;
  const cy = fxH * 0.44;
  shockwave = { x: cx, y: cy, r: 8, r2: 2, maxR: Math.max(fxW, fxH) * 0.56, alpha: 0.92 };
  rays = { x: cx, y: cy, alpha: 0.92, rot: Math.random() * 0.4 };

  for (let i = 0; i < 52; i++) {
    const angle = (Math.PI * 2 * i) / 52 + (Math.random() - 0.5) * 0.35;
    const speed = 2.6 + Math.random() * 6.4;
    burstMotes.push({
      x: cx,
      y: cy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (activeSkin.value === 'cube' ? 2.5 : 1.1),
      size: 2.8 + Math.random() * 5.2,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.24,
      life: 1,
      decay: 0.014 + Math.random() * 0.012,
      c: colors[i % colors.length],
      shape: i % 3 === 0 ? 'star' : i % 3 === 1 ? 'ribbon' : 'dot',
    });
  }
  ensureLoopRunning();
}

function onPedestalPointerMove(e: PointerEvent): void {
  if (phase.value !== 'idle' || expanded.value || prefersReducedMotion()) return;
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
  const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
  tiltStyle.value = {
    transform: `rotateX(${(-ny * 14).toFixed(1)}deg) rotateY(${(nx * 18).toFixed(1)}deg) scale(1.04)`,
  };
}

function onPedestalPointerLeave(): void {
  tiltStyle.value = {};
}

function openBlindBox(): void {
  if (expanded.value || phase.value !== 'idle') return;
  tiltStyle.value = {};

  if (prefersReducedMotion()) {
    expanded.value = true;
    return;
  }

  phase.value = 'charging';
  if (bonusCfg.value.boxSfx) playChargeSfx();
  ensureLoopRunning();

  chargeTimer = setTimeout(() => {
    chargeTimer = null;
    phase.value = 'bursting';
    triggerBurstFx();
    if (bonusCfg.value.boxSfx) playBurstSfx();
  }, 420);

  revealTimer = setTimeout(() => {
    revealTimer = null;
    phase.value = 'idle';
    justRevealed.value = true;
    expanded.value = true;
  }, 940);
}

function foldBlindBox(): void {
  if (chargeTimer) {
    clearTimeout(chargeTimer);
    chargeTimer = null;
  }
  if (revealTimer) {
    clearTimeout(revealTimer);
    revealTimer = null;
  }
  phase.value = 'idle';
  justRevealed.value = false;
  expanded.value = false;
  void nextTick(() => {
    resizeFxCanvas();
    ensureLoopRunning();
  });
}

watch(
  () => [expanded.value, activeSkin.value] as const,
  () => {
    void nextTick(() => {
      resizeFxCanvas();
      if (shouldKeepAnimating()) ensureLoopRunning();
      else stopLoop();
    });
  },
);

onMounted(() => {
  resizeFxCanvas();
  if (typeof IntersectionObserver !== 'undefined' && rootRef.value) {
    io = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        inViewport = entry ? entry.isIntersecting : true;
        if (inViewport) {
          resizeFxCanvas();
          ensureLoopRunning();
        } else {
          stopLoop();
        }
      },
      { rootMargin: '80px 0px' },
    );
    io.observe(rootRef.value);
  }
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    ro = new ResizeObserver(() => scheduleResizeFxCanvas());
    ro.observe(rootRef.value);
  }
  ensureLoopRunning();
});

onBeforeUnmount(() => {
  stopLoop();
  if (fxResizeRaf && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(fxResizeRaf);
    fxResizeRaf = 0;
  }
  if (chargeTimer) clearTimeout(chargeTimer);
  if (revealTimer) clearTimeout(revealTimer);
  io?.disconnect();
  ro?.disconnect();
  io = null;
  ro = null;
});
</script>

<template>
  <div
    ref="rootRef"
    class="bbi-bonus-deck"
    style="position: relative;"
    :class="[
      `bbi-bbx--${activeSkin}`,
      {
        'is-open': expanded,
        'is-busy': busyCount > 0,
        'is-charging': phase === 'charging',
        'is-bursting': phase === 'bursting',
      },
    ]"
    :data-expanded="expanded ? '1' : ''"
  >
    <!-- 实时 Canvas 氛围星尘与开盒清透光学特效层（内联绝对定位防样式未就绪时撑高楼层；视口外自动休眠 0 消耗） -->
    <canvas
      ref="fxCanvasRef"
      class="bbi-bbx-fx"
      style="position: absolute; top: -14px; right: -14px; bottom: -14px; left: -14px; width: calc(100% + 28px); height: calc(100% + 28px); pointer-events: none;"
      aria-hidden="true"
    />

    <!-- 折叠态：自定义美化盲盒主题包（独立 ShadowRoot 安全沙箱） -->
    <button
      v-if="!expanded && customBonusPack"
      type="button"
      class="bbi-bbx-pedestal bbi-bbx-pedestal--custom"
      :title="pillStatusText"
      @click="openBlindBox"
    >
      <CustomThemeStage
        slot="bonus"
        :html="customBonusPack.html"
        :css="customBonusPack.css"
        :tokens="customBonusTokens"
        :state-attrs="customBonusStateAttrs"
      />
    </button>

    <!-- 折叠态：3 款真 3D 立体动态盲盒舞台（零笨重矩形卡感） -->
    <button
      v-else-if="!expanded"
      type="button"
      class="bbi-bbx-pedestal"
      :title="pillStatusText"
      @pointermove="onPedestalPointerMove"
      @pointerleave="onPedestalPointerLeave"
      @click="openBlindBox"
    >
      <span class="bbi-bbx-aura" aria-hidden="true" />

      <!-- 款式 A：白金银白珠光 3D 悬浮礼盒 -->
      <span v-if="activeSkin === 'cube'" class="bbi-bbx-cube-view" aria-hidden="true">
        <span class="bbi-bbx-cube-float">
          <span class="bbi-bbx-tilt" :style="tiltStyle">
            <span class="bbi-bbx-box3d">
              <span class="bbi-bbx-box3d__core" />
              <span class="bbi-bbx-box3d__body">
                <span class="bbi-bbx-bface bbi-bbx-bfront"><span class="bbi-bbx-bemblem">✦</span></span>
                <span class="bbi-bbx-bface bbi-bbx-bright" />
                <span class="bbi-bbx-bface bbi-bbx-bleft" />
                <span class="bbi-bbx-bface bbi-bbx-bback" />
                <span class="bbi-bbx-bface bbi-bbx-bbottom" />
              </span>
              <span class="bbi-bbx-box3d__lid">
                <span class="bbi-bbx-lface bbi-bbx-ltop"><span class="bbi-bbx-lbow" /></span>
                <span class="bbi-bbx-lface bbi-bbx-lfront" />
                <span class="bbi-bbx-lface bbi-bbx-lright" />
                <span class="bbi-bbx-lface bbi-bbx-lleft" />
                <span class="bbi-bbx-lface bbi-bbx-lback" />
              </span>
            </span>
          </span>
        </span>
      </span>

      <!-- 款式 B：经典红白烤漆精灵球扭蛋 -->
      <span v-else-if="activeSkin === 'gacha'" class="bbi-bbx-gacha-stage" aria-hidden="true">
        <span class="bbi-bbx-gacha-ring" />
        <span class="bbi-bbx-gacha-orb" :style="tiltStyle">
          <span class="bbi-bbx-gacha-flare" />
          <span class="bbi-bbx-gacha-top" />
          <span class="bbi-bbx-gacha-bot" />
          <span class="bbi-bbx-gacha-belt">
            <span class="bbi-bbx-gacha-btn">
              <span class="bbi-bbx-gacha-core" />
            </span>
          </span>
        </span>
      </span>

      <!-- 款式 C：星夜蓝紫黑 · 三重星轨 + 3D 实时旋转多角星体（金平糖星晶） -->
      <span v-else-if="activeSkin === 'orrery'" class="bbi-bbx-orrery-stage" aria-hidden="true">
        <span class="bbi-bbx-orrery-cosmos" />
        <span class="bbi-bbx-orrery-asm" :style="tiltStyle">
          <span class="bbi-bbx-oring bbi-bbx-oring--outer" />
          <span class="bbi-bbx-oring bbi-bbx-oring--mid" />
          <span class="bbi-bbx-oring bbi-bbx-oring--inner" />
          <canvas ref="polyCanvasRef" class="bbi-bbx-poly" width="164" height="164" />
        </span>
      </span>

      <!-- 新增 7 款成套真 3D 盲盒 -->
      <BuiltinBonusBox v-else :skin="activeSkin" :tilt-style="tiltStyle" />

      <span class="bbi-bbx-shadow" aria-hidden="true" />
      <span class="bbi-bbx-pill">
        <span class="bbi-bbx-pill-dot" aria-hidden="true" />
        <span>{{ pillStatusText }}</span>
      </span>
    </button>

    <!-- 展开容器：常驻 DOM（折叠态 grid-template-rows: 0fr 隐藏），保证所有内嵌 Card 后台照常生图与自动收藏 -->
    <div class="bbi-figure__collapse bbi-bonus-deck__collapse" :data-collapsed="expanded ? '' : '1'">
      <div class="bbi-figure__collapse-inner">
        <div v-if="currentItem" class="bbi-bonus-deck__shell" :class="{ 'is-just-revealed': justRevealed }">
          <!-- 顶部画框外栏：左侧固定两行（盲盒名称 + 人物名左对齐恒定占位），右侧翻页与收起 -->
          <div class="bbi-bonus-deck__header">
            <div class="bbi-bonus-deck__meta">
              <div class="bbi-bonus-deck__title-row">
                <span class="bbi-bonus-pill">
                  <Icon name="sparkles" :size="11" />
                  {{ customBonusPack ? customBonusPack.name : SKIN_OPEN_BADGE[activeSkin] }}
                </span>
                <span class="bbi-bonus-title" :title="currentItem.bonus.title">
                  {{ currentItem.bonus.title }}
                </span>
                <span class="bbi-bonus-cat">{{ getBonusCategoryLabel(ensureBonusSettings(), currentItem.bonus.category, currentItem.bonus.categoryLabel) }}</span>
              </div>
              <div
                class="bbi-bonus-deck__cast-row"
                :title="currentItem.bonus.cast && currentItem.bonus.cast.length ? currentItem.bonus.cast.join(' · ') : ''"
              >
                <span
                  v-if="currentItem.bonus.cast && currentItem.bonus.cast.length"
                  class="bbi-bonus-cast"
                >
                  {{ currentItem.bonus.cast.join(' · ') }}
                </span>
              </div>
            </div>

            <div class="bbi-bonus-deck__controls">
              <div v-if="items.length > 1" class="bbi-bonus-pager" role="group" aria-label="特典翻页">
                <button
                  type="button"
                  class="bbi-bonus-pager__btn"
                  :disabled="activeIndex <= 0"
                  title="上一张特典"
                  @click="setPage(activeIndex - 1)"
                >
                  ◀
                </button>
                <span class="bbi-bonus-pager__num">{{ activeIndex + 1 }} / {{ items.length }}</span>
                <button
                  type="button"
                  class="bbi-bonus-pager__btn"
                  :disabled="activeIndex >= items.length - 1"
                  title="下一张特典"
                  @click="setPage(activeIndex + 1)"
                >
                  ▶
                </button>
              </div>
              <button
                type="button"
                class="bbi-bonus-fold-btn"
                title="收起合回盲盒"
                @click="foldBlindBox"
              >
                <span>收起</span>
                <Icon name="chevron" :size="12" style="transform: rotate(180deg)" />
              </button>
            </div>
          </div>

          <!-- 多张时的顶部题材快切胶囊条（位于画框外） -->
          <div v-if="items.length > 1" class="bbi-bonus-deck__tabs">
            <button
              v-for="(item, idx) in items"
              :key="`${item.seq}-${item.bonus.presetId}`"
              type="button"
              class="bbi-bonus-tab"
              :class="{ 'is-active': idx === activeIndex }"
              @click="setPage(idx)"
            >
              <span class="bbi-bonus-tab__idx">{{ idx + 1 }}</span>
              <span class="bbi-bonus-tab__name">{{ item.bonus.title }}</span>
            </button>
          </div>

          <!-- 内嵌各特典画片：全部保持挂载，仅显示当前页，后台并发出图互不打断 -->
          <div class="bbi-bonus-deck__stage">
            <div
              v-for="(item, idx) in items"
              :key="`${item.seq}-${item.tag}`"
              v-show="idx === activeIndex"
              class="bbi-bonus-deck__pane"
            >
              <Card
                :prompt="item.prompt"
                :nl="item.nl"
                :negative="item.negative"
                :characters="item.characters"
                :size="item.size"
                :kind="item.kind"
                :layout="item.layout"
                :bonus="item.bonus"
                :embedded-bonus="true"
                :tag="item.tag"
                :message-id="item.messageId"
                :seq="item.seq"
                :swipe-id="item.swipeId"
                :history="item.history"
                :stale-entry="item.staleEntry"
                :total-slot-count="item.totalSlotCount"
                :old-version-count="item.oldVersionCount"
                :chat-id="item.chatId"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
