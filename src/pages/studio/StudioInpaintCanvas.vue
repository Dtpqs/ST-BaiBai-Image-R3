<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import {
  resolveFocusedInpaintPlan,
  suggestInpaintCropBoxFromMaskRgba,
  type InpaintCropBox,
} from '@/pages/studio/studioHelpers';
import { modalHost } from '@/state/ui';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

/**
 * 局部重绘遮罩涂抹 & 框选聚焦画布（v0.2.1 升级版）：
 * - 原生高清画布（最高 3072 边长 1:1 渲染），放大 4~6 倍涂抹睫毛、手指依然毫发毕现；
 * - 视图无级缩放与平移：
 *   · 手机端：单指涂抹/拉框，双指随时捏合缩放 + 双指拖动平移（落第二指自动撤销单指误触杂点），另配「抓手」单指拖动；
 *   · 电脑端：鼠标滚轮以光标为中心缩放；按住右键 / 中键 / 空格+左键 / 切换「抓手」工具均可丝滑拖动画布；
 * - 框选聚焦重绘（Focused Inpainting）：支持一键按遮罩智能生成带上下文留白的选框或手动拖拽/四角缩放，
 *   自动对齐 ≤ 104 万像素（64 倍数）免费档分辨率送审，免除大图额外扣点并原分辨率羽化贴回。
 */
const props = withDefaults(
  defineProps<{
    imageSrc: string;
    initialMaskDataUrl?: string;
    cropBox?: InpaintCropBox | null;
    fullscreen?: boolean;
    open?: boolean;
  }>(),
  { initialMaskDataUrl: '', cropBox: null, fullscreen: false, open: true },
);

const emit = defineEmits<{
  'update:mask': [payload: { maskBase64: string; maskDataUrl: string; hasStroke: boolean }];
  'update:cropBox': [box: InpaintCropBox | null];
  close: [];
}>();

type InpaintTool = 'brush' | 'eraser' | 'crop' | 'pan';
type CropDragKind = 'move' | 'new' | 'nw' | 'ne' | 'sw' | 'se';

const stageRef = ref<HTMLElement | null>(null);
const viewportRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const imgWidth = ref(0);
const imgHeight = ref(0);
const fitWidth = ref(320);
const fitHeight = ref(420);

const tool = ref<InpaintTool>('brush');
const brushSize = ref(36);
const hasStroke = ref(false);
const undoCount = ref(0);

/* ==================== 视图缩放与平移状态（1× ~ 6×） ==================== */

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const zoomScale = ref(1);
const panX = ref(0);
const panY = ref(0);
const spacePressed = ref(false);

const zoomPercent = computed(() => Math.round(zoomScale.value * 100));

function clampPan(nx: number, ny: number, scale: number): { x: number; y: number } {
  if (scale <= 1.005) return { x: 0, y: 0 };
  const bw = fitWidth.value || 320;
  const bh = fitHeight.value || 420;
  const maxX = Math.max(48, (bw * scale) / 2 - 36);
  const maxY = Math.max(48, (bh * scale) / 2 - 36);
  return {
    x: Math.max(-maxX, Math.min(maxX, nx)),
    y: Math.max(-maxY, Math.min(maxY, ny)),
  };
}

function resetZoom() {
  zoomScale.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function zoomAtClientPoint(nextRawScale: number, clientX: number, clientY: number) {
  const stage = stageRef.value;
  const prevScale = zoomScale.value;
  const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextRawScale));
  if (nextScale <= 1.01) {
    resetZoom();
    return;
  }
  if (!stage) {
    zoomScale.value = nextScale;
    return;
  }
  const rect = stage.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const k = nextScale / prevScale;
  const rawX = (clientX - cx) * (1 - k) + panX.value * k;
  const rawY = (clientY - cy) * (1 - k) + panY.value * k;
  const clamped = clampPan(rawX, rawY, nextScale);
  zoomScale.value = nextScale;
  panX.value = clamped.x;
  panY.value = clamped.y;
}

function stepZoom(factor: number) {
  const stage = stageRef.value;
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  zoomAtClientPoint(zoomScale.value * factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function toggleOrResetZoom() {
  if (zoomScale.value > 1.02) {
    resetZoom();
  } else {
    stepZoom(2);
  }
}

function onStageWheel(e: WheelEvent) {
  const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
  const factor = Math.exp(-delta * 0.0018);
  zoomAtClientPoint(zoomScale.value * factor, e.clientX, e.clientY);
  if (hoverCursor.value.visible) {
    const stage = stageRef.value;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      hoverCursor.value = { x: e.clientX - rect.left, y: e.clientY - rect.top, visible: true };
    }
  }
}

/* ==================== 舞台自适应尺寸测量（确保遮罩与选框 100% 像素对齐） ==================== */

let stageRo: ResizeObserver | null = null;

function recomputeFitBox() {
  const stage = stageRef.value;
  const w = imgWidth.value;
  const h = imgHeight.value;
  if (!stage || !w || !h) return;
  const pad = 16;
  const availW = Math.max(80, stage.clientWidth - pad);
  const availH = Math.max(80, stage.clientHeight - pad);
  const k = Math.min(availW / w, availH / h);
  fitWidth.value = Math.max(48, Math.round(w * k));
  fitHeight.value = Math.max(48, Math.round(h * k));
  const clamped = clampPan(panX.value, panY.value, zoomScale.value);
  panX.value = clamped.x;
  panY.value = clamped.y;
}

/* ==================== 框选聚焦重绘（Focused Inpainting） ==================== */

const activeCropPlan = computed(() => {
  if (!props.cropBox || !imgWidth.value || !imgHeight.value) return null;
  return resolveFocusedInpaintPlan(imgWidth.value, imgHeight.value, props.cropBox);
});

const cropRectStyle = computed<Record<string, string> | null>(() => {
  const b = props.cropBox;
  if (!b) return null;
  return {
    left: `${(b.x * 100).toFixed(3)}%`,
    top: `${(b.y * 100).toFixed(3)}%`,
    width: `${(b.w * 100).toFixed(3)}%`,
    height: `${(b.h * 100).toFixed(3)}%`,
  };
});

const handleCounterScale = computed(() => {
  const inv = 1 / Math.max(1, Math.min(4, zoomScale.value));
  return `translate(-50%, -50%) scale(${inv.toFixed(3)})`;
});

function autoCreateOrSnapCropBox() {
  if (!maskCanvas || !maskCtx || !imgWidth.value || !imgHeight.value) {
    const fallback = resolveFocusedInpaintPlan(
      imgWidth.value || 832,
      imgHeight.value || 1216,
      { x: 0.22, y: 0.22, w: 0.56, h: 0.56 },
    );
    emit('update:cropBox', fallback.normBox);
    return;
  }
  const frame = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
  const suggested = suggestInpaintCropBoxFromMaskRgba(
    frame.data,
    maskCanvas.width,
    maskCanvas.height,
    imgWidth.value,
    imgHeight.value,
  );
  emit('update:cropBox', suggested);
}

function activateCropTool() {
  tool.value = 'crop';
  hoverCursor.value.visible = false;
  if (!props.cropBox) {
    autoCreateOrSnapCropBox();
  }
}

function clearCropBox() {
  emit('update:cropBox', null);
  if (tool.value === 'crop') {
    tool.value = 'brush';
  }
}

/* ==================== 画笔与遮罩核心 ==================== */

const showCenterPreview = ref(false);
let previewHideTimer: ReturnType<typeof setTimeout> | null = null;
const hoverCursor = ref<{ x: number; y: number; visible: boolean }>({ x: 0, y: 0, visible: false });

let maskCanvas: HTMLCanvasElement | null = null;
let maskCtx: CanvasRenderingContext2D | null = null;
let bgImg: HTMLImageElement | null = null;
const undoStack: ImageData[] = [];
const MAX_UNDO = 20;

let drawing = false;
let activePointerId: number | null = null;
let lastPt: { x: number; y: number } | null = null;
let strokeStartClient: { x: number; y: number; time: number } | null = null;
let strokeMovedFar = false;

let panDrag: {
  pointerId: number;
  startX: number;
  startY: number;
  originPanX: number;
  originPanY: number;
} | null = null;

let cropDrag: {
  pointerId: number;
  kind: CropDragKind;
  startNormX: number;
  startNormY: number;
  startBox: InpaintCropBox;
} | null = null;

let pinchState: {
  lastMidX: number;
  lastMidY: number;
  lastDist: number;
} | null = null;

function flashBrushPreview() {
  showCenterPreview.value = true;
  if (previewHideTimer) clearTimeout(previewHideTimer);
  previewHideTimer = setTimeout(() => {
    showCenterPreview.value = false;
  }, 750);
}

function pushUndoSnapshot() {
  if (!maskCanvas || !maskCtx) return;
  try {
    const snap = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
    undoStack.push(snap);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    undoCount.value = undoStack.length;
  } catch {
    /* ignore */
  }
}

function rollbackLatestUndoSilent() {
  if (!maskCtx || !undoStack.length) return;
  const prev = undoStack.pop()!;
  undoCount.value = undoStack.length;
  maskCtx.putImageData(prev, 0, 0);
  redrawPreview();
}

function redrawPreview() {
  const view = canvasRef.value;
  if (!view || !bgImg || !maskCanvas) return;
  const ctx = view.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.drawImage(bgImg, 0, 0, view.width, view.height);
  ctx.save();
  ctx.globalAlpha = 0.56;
  ctx.drawImage(maskCanvas, 0, 0, view.width, view.height);
  ctx.restore();
}

function checkHasStroke(): boolean {
  if (!maskCanvas || !maskCtx) return false;
  const data = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] > 16) return true;
  }
  return false;
}

function exportMaskPayload(): { maskBase64: string; maskDataUrl: string; hasStroke: boolean } {
  if (!maskCanvas || !imgWidth.value || !imgHeight.value) {
    return { maskBase64: '', maskDataUrl: '', hasStroke: false };
  }
  const stroke = checkHasStroke();
  hasStroke.value = stroke;
  if (!stroke) return { maskBase64: '', maskDataUrl: '', hasStroke: false };

  const out = document.createElement('canvas');
  out.width = imgWidth.value;
  out.height = imgHeight.value;
  const octx = out.getContext('2d');
  if (!octx) return { maskBase64: '', maskDataUrl: '', hasStroke: false };
  octx.fillStyle = '#000000';
  octx.fillRect(0, 0, out.width, out.height);

  // 对齐官方 Web 与 Plana：导出时按原图 8×8 网格量化（格内有涂抹则整格置纯白 #FFFFFF），适配 VAE 潜空间防细笔画被吞
  const tmp = document.createElement('canvas');
  tmp.width = out.width;
  tmp.height = out.height;
  const tctx = tmp.getContext('2d');
  if (tctx) {
    tctx.drawImage(maskCanvas, 0, 0, out.width, out.height);
    const frame = tctx.getImageData(0, 0, out.width, out.height);
    const src = frame.data;
    const outFrame = octx.createImageData(out.width, out.height);
    const dst = outFrame.data;
    const W = out.width;
    const H = out.height;
    for (let by = 0; by < H; by += 8) {
      const yEnd = Math.min(H, by + 8);
      for (let bx = 0; bx < W; bx += 8) {
        const xEnd = Math.min(W, bx + 8);
        let hit = false;
        for (let y = by; y < yEnd && !hit; y += 1) {
          const rowOff = y * W;
          for (let x = bx; x < xEnd; x += 1) {
            if (src[(rowOff + x) * 4 + 3] > 24) {
              hit = true;
              break;
            }
          }
        }
        const val = hit ? 255 : 0;
        for (let y = by; y < yEnd; y += 1) {
          const rowOff = y * W;
          for (let x = bx; x < xEnd; x += 1) {
            const idx = (rowOff + x) * 4;
            dst[idx] = val;
            dst[idx + 1] = val;
            dst[idx + 2] = val;
            dst[idx + 3] = 255;
          }
        }
      }
    }
    octx.putImageData(outFrame, 0, 0);
  }
  const maskDataUrl = out.toDataURL('image/png');
  const comma = maskDataUrl.indexOf(',');
  const maskBase64 = comma >= 0 ? maskDataUrl.slice(comma + 1) : maskDataUrl;
  out.width = 1;
  out.height = 1;
  tmp.width = 1;
  tmp.height = 1;
  return { maskBase64, maskDataUrl, hasStroke: true };
}

function emitMask() {
  emit('update:mask', exportMaskPayload());
}

async function initCanvas() {
  if (!props.imageSrc || !props.open) return;
  tool.value = 'brush';
  resetZoom();
  await nextTick();
  const view = canvasRef.value;
  if (!view) return;

  if (stageRef.value && typeof ResizeObserver !== 'undefined') {
    stageRo?.disconnect();
    stageRo = new ResizeObserver(() => recomputeFitBox());
    stageRo.observe(stageRef.value);
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    bgImg = img;
    const w = img.naturalWidth || img.width || 832;
    const h = img.naturalHeight || img.height || 1216;
    imgWidth.value = w;
    imgHeight.value = h;
    recomputeFitBox();

    // 最高按 NAI 官方满边长 3072 1:1 建画布，放大 4~6 倍看细节涂抹依然原图级锐利
    const maxEdge = 3072;
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    const vw = Math.max(1, Math.round(w * scale));
    const vh = Math.max(1, Math.round(h * scale));
    view.width = vw;
    view.height = vh;

    maskCanvas = document.createElement('canvas');
    maskCanvas.width = vw;
    maskCanvas.height = vh;
    maskCtx = maskCanvas.getContext('2d');
    undoStack.length = 0;
    undoCount.value = 0;
    hasStroke.value = false;

    if (props.initialMaskDataUrl && maskCtx) {
      const mImg = new Image();
      mImg.onload = () => {
        if (!maskCtx || !maskCanvas) return;
        const tmp = document.createElement('canvas');
        tmp.width = maskCanvas.width;
        tmp.height = maskCanvas.height;
        const tctx = tmp.getContext('2d');
        if (tctx) {
          tctx.drawImage(mImg, 0, 0, tmp.width, tmp.height);
          const pixels = tctx.getImageData(0, 0, tmp.width, tmp.height);
          const d = pixels.data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 128) {
              d[i] = 255;
              d[i + 1] = 86;
              d[i + 2] = 148;
              d[i + 3] = 255;
            } else {
              d[i + 3] = 0;
            }
          }
          maskCtx.putImageData(pixels, 0, 0);
          hasStroke.value = checkHasStroke();
        }
        tmp.width = 1;
        tmp.height = 1;
        redrawPreview();
      };
      mImg.src = props.initialMaskDataUrl;
    } else {
      redrawPreview();
    }
  };
  img.src = props.imageSrc;
}

function clientToNorm(clientX: number, clientY: number): { x: number; y: number } | null {
  const view = canvasRef.value;
  if (!view) return null;
  const rect = view.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: (clientX - rect.left) / rect.width,
    y: (clientY - rect.top) / rect.height,
  };
}

function clientToCanvas(clientX: number, clientY: number): { x: number; y: number } | null {
  const view = canvasRef.value;
  const norm = clientToNorm(clientX, clientY);
  if (!view || !norm) return null;
  return {
    x: norm.x * view.width,
    y: norm.y * view.height,
  };
}

function strokeLine(from: { x: number; y: number }, to: { x: number; y: number }) {
  if (!maskCtx || !maskCanvas) return;
  const view = canvasRef.value;
  // getBoundingClientRect().width 已包含当前 zoomScale 放大倍率：放大 3 倍时落笔自动细 3 倍，与屏幕光标圆环 1:1 吻合
  const rectW = view?.getBoundingClientRect().width || maskCanvas.width;
  const radiusScale = maskCanvas.width / Math.max(1, rectW);

  maskCtx.save();
  maskCtx.lineCap = 'round';
  maskCtx.lineJoin = 'round';
  maskCtx.lineWidth = Math.max(1.5, brushSize.value * radiusScale);
  if (tool.value === 'eraser') {
    maskCtx.globalCompositeOperation = 'destination-out';
    maskCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.strokeStyle = '#ff5694';
  }
  maskCtx.beginPath();
  maskCtx.moveTo(from.x, from.y);
  maskCtx.lineTo(to.x, to.y);
  maskCtx.stroke();
  maskCtx.restore();
  redrawPreview();
}

function updateHoverCursor(e: PointerEvent) {
  if (
    e.pointerType !== 'mouse' ||
    spacePressed.value ||
    tool.value === 'pan' ||
    tool.value === 'crop' ||
    panDrag !== null
  ) {
    hoverCursor.value.visible = false;
    return;
  }
  const stage = stageRef.value;
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  hoverCursor.value = {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
    visible: true,
  };
}

/* ==================== 指针拖动（画笔 / 选框 / 电脑抓手） ==================== */

function applyCropDrag(normX: number, normY: number) {
  if (!cropDrag) return;
  const dx = normX - cropDrag.startNormX;
  const dy = normY - cropDrag.startNormY;
  const sb = cropDrag.startBox;
  const minFrac = 0.1;

  if (cropDrag.kind === 'move') {
    const nx = Math.max(0, Math.min(1 - sb.w, sb.x + dx));
    const ny = Math.max(0, Math.min(1 - sb.h, sb.y + dy));
    emit('update:cropBox', { x: nx, y: ny, w: sb.w, h: sb.h });
    return;
  }

  if (cropDrag.kind === 'new') {
    const x0 = Math.max(0, Math.min(1, Math.min(cropDrag.startNormX, normX)));
    const y0 = Math.max(0, Math.min(1, Math.min(cropDrag.startNormY, normY)));
    const x1 = Math.max(0, Math.min(1, Math.max(cropDrag.startNormX, normX)));
    const y1 = Math.max(0, Math.min(1, Math.max(cropDrag.startNormY, normY)));
    const nw = Math.max(minFrac, Math.min(1 - x0, x1 - x0));
    const nh = Math.max(minFrac, Math.min(1 - y0, y1 - y0));
    emit('update:cropBox', { x: x0, y: y0, w: nw, h: nh });
    return;
  }

  let left = sb.x;
  let top = sb.y;
  let right = sb.x + sb.w;
  let bottom = sb.y + sb.h;

  if (cropDrag.kind === 'nw' || cropDrag.kind === 'sw') {
    left = Math.max(0, Math.min(right - minFrac, sb.x + dx));
  }
  if (cropDrag.kind === 'ne' || cropDrag.kind === 'se') {
    right = Math.min(1, Math.max(left + minFrac, sb.x + sb.w + dx));
  }
  if (cropDrag.kind === 'nw' || cropDrag.kind === 'ne') {
    top = Math.max(0, Math.min(bottom - minFrac, sb.y + dy));
  }
  if (cropDrag.kind === 'sw' || cropDrag.kind === 'se') {
    bottom = Math.min(1, Math.max(top + minFrac, sb.y + sb.h + dy));
  }
  emit('update:cropBox', { x: left, y: top, w: right - left, h: bottom - top });
}

function snapCurrentCropBoxToValidRatio() {
  if (!props.cropBox || !imgWidth.value || !imgHeight.value) return;
  const plan = resolveFocusedInpaintPlan(imgWidth.value, imgHeight.value, props.cropBox);
  emit('update:cropBox', plan.normBox);
}

function onWindowPointerMove(e: PointerEvent) {
  if (pinchState) return;
  if (panDrag && e.pointerId === panDrag.pointerId) {
    e.preventDefault();
    const nx = panDrag.originPanX + (e.clientX - panDrag.startX);
    const ny = panDrag.originPanY + (e.clientY - panDrag.startY);
    const clamped = clampPan(nx, ny, zoomScale.value);
    panX.value = clamped.x;
    panY.value = clamped.y;
    return;
  }

  if (cropDrag && e.pointerId === cropDrag.pointerId) {
    e.preventDefault();
    const norm = clientToNorm(e.clientX, e.clientY);
    if (norm) applyCropDrag(norm.x, norm.y);
    return;
  }

  if (!drawing) return;
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  e.preventDefault();
  if (
    strokeStartClient &&
    !strokeMovedFar &&
    Math.hypot(e.clientX - strokeStartClient.x, e.clientY - strokeStartClient.y) > 14
  ) {
    strokeMovedFar = true;
  }
  updateHoverCursor(e);
  const pt = clientToCanvas(e.clientX, e.clientY);
  if (!pt || !lastPt) return;
  strokeLine(lastPt, pt);
  lastPt = pt;
}

function onWindowPointerUp(e: PointerEvent) {
  if (panDrag && e.pointerId === panDrag.pointerId) {
    panDrag = null;
    detachWindowListeners();
    return;
  }

  if (cropDrag && e.pointerId === cropDrag.pointerId) {
    cropDrag = null;
    detachWindowListeners();
    snapCurrentCropBoxToValidRatio();
    return;
  }

  if (!drawing) return;
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  drawing = false;
  activePointerId = null;
  lastPt = null;
  strokeStartClient = null;
  strokeMovedFar = false;
  detachWindowListeners();
  emitMask();
}

function attachWindowListeners() {
  window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}

function detachWindowListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
}

function startPanDrag(e: PointerEvent) {
  e.preventDefault();
  hoverCursor.value.visible = false;
  panDrag = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    originPanX: panX.value,
    originPanY: panY.value,
  };
  attachWindowListeners();
}

function shouldStartPanOnPointerDown(e: PointerEvent): boolean {
  if (tool.value === 'pan') return true;
  if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2 || spacePressed.value)) {
    return true;
  }
  return false;
}

function onStagePointerDown(e: PointerEvent) {
  if (pinchState) return;
  if (shouldStartPanOnPointerDown(e)) {
    startPanDrag(e);
  }
}

function onCropHandlePointerDown(kind: CropDragKind, e: PointerEvent) {
  if (pinchState) return;
  if (shouldStartPanOnPointerDown(e)) {
    startPanDrag(e);
    return;
  }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const norm = clientToNorm(e.clientX, e.clientY);
  if (!norm) return;
  e.preventDefault();
  e.stopPropagation();
  const baseBox = props.cropBox ?? { x: norm.x, y: norm.y, w: 0.12, h: 0.12 };
  cropDrag = {
    pointerId: e.pointerId,
    kind,
    startNormX: norm.x,
    startNormY: norm.y,
    startBox: { ...baseBox },
  };
  attachWindowListeners();
}

function onCanvasPointerDown(e: PointerEvent) {
  if (pinchState) return;
  if (shouldStartPanOnPointerDown(e)) {
    startPanDrag(e);
    return;
  }
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  if (tool.value === 'crop') {
    const norm = clientToNorm(e.clientX, e.clientY);
    if (!norm) return;
    const b = props.cropBox;
    const inside =
      b && norm.x >= b.x && norm.x <= b.x + b.w && norm.y >= b.y && norm.y <= b.y + b.h;
    onCropHandlePointerDown(inside ? 'move' : 'new', e);
    return;
  }

  if (!maskCtx) return;
  const pt = clientToCanvas(e.clientX, e.clientY);
  if (!pt) return;
  e.preventDefault();
  pushUndoSnapshot();
  drawing = true;
  activePointerId = e.pointerId;
  lastPt = pt;
  strokeStartClient = { x: e.clientX, y: e.clientY, time: performance.now() };
  strokeMovedFar = false;
  updateHoverCursor(e);
  strokeLine(pt, { x: pt.x + 0.2, y: pt.y + 0.2 });
  attachWindowListeners();
}

function onCanvasPointerMove(e: PointerEvent) {
  updateHoverCursor(e);
}

function onCanvasPointerLeave() {
  hoverCursor.value.visible = false;
}

/* ==================== 手机端双指捏合缩放 + 双指平移（自动回滚单指误触点） ==================== */

function getTouchPairMetrics(touches: TouchList) {
  const t0 = touches[0];
  const t1 = touches[1];
  return {
    midX: (t0.clientX + t1.clientX) / 2,
    midY: (t0.clientY + t1.clientY) / 2,
    dist: Math.max(8, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
  };
}

function onStageTouchStart(e: TouchEvent) {
  if (e.touches.length >= 2) {
    e.preventDefault();
    // 第二指落下时若第一指刚落笔不久且未大幅划动，自动静默撤销误触的那一下点，保持遮罩干净
    if (drawing) {
      const quickTap =
        !strokeMovedFar ||
        (strokeStartClient !== null && performance.now() - strokeStartClient.time < 220);
      drawing = false;
      activePointerId = null;
      lastPt = null;
      strokeStartClient = null;
      strokeMovedFar = false;
      if (quickTap) {
        rollbackLatestUndoSilent();
      } else {
        emitMask();
      }
    }
    cropDrag = null;
    panDrag = null;
    detachWindowListeners();
    const m = getTouchPairMetrics(e.touches);
    pinchState = { lastMidX: m.midX, lastMidY: m.midY, lastDist: m.dist };
  }
}

function onStageTouchMove(e: TouchEvent) {
  if (!pinchState || e.touches.length < 2) return;
  e.preventDefault();
  const stage = stageRef.value;
  if (!stage) return;
  const m = getTouchPairMetrics(e.touches);
  const rect = stage.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const prevScale = zoomScale.value;
  const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prevScale * (m.dist / pinchState.lastDist)));
  if (nextScale <= 1.01) {
    zoomScale.value = 1;
    panX.value = 0;
    panY.value = 0;
  } else {
    const k = nextScale / prevScale;
    const rawX = m.midX - cx - (pinchState.lastMidX - cx - panX.value) * k;
    const rawY = m.midY - cy - (pinchState.lastMidY - cy - panY.value) * k;
    const clamped = clampPan(rawX, rawY, nextScale);
    zoomScale.value = nextScale;
    panX.value = clamped.x;
    panY.value = clamped.y;
  }
  pinchState = { lastMidX: m.midX, lastMidY: m.midY, lastDist: m.dist };
}

function onStageTouchEnd(e: TouchEvent) {
  if (pinchState && e.touches.length < 2) {
    pinchState = null;
  }
}

/* ==================== 电脑空格键抓手监听 ==================== */

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function onWindowKeyDown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.code === 'Space' && !isEditableTarget(e.target)) {
    if (!spacePressed.value) {
      spacePressed.value = true;
      hoverCursor.value.visible = false;
    }
    e.preventDefault();
  }
}

function onWindowKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') {
    spacePressed.value = false;
  }
}

const canvasCursorClass = computed(() => {
  if (panDrag) return 'is-grabbing';
  if (spacePressed.value || tool.value === 'pan') return 'is-grab';
  if (tool.value === 'crop') return 'is-crosshair';
  return 'is-paint';
});

function undo() {
  if (!maskCtx || !undoStack.length) return;
  const prev = undoStack.pop()!;
  undoCount.value = undoStack.length;
  maskCtx.putImageData(prev, 0, 0);
  redrawPreview();
  emitMask();
}

function clearMask() {
  if (!maskCanvas || !maskCtx) return;
  pushUndoSnapshot();
  maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  redrawPreview();
  emitMask();
}

function confirmAndClose() {
  emitMask();
  emit('close');
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('keyup', onWindowKeyUp);
  void initCanvas();
});

watch(
  () => [props.imageSrc, props.open],
  () => void initCanvas(),
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeyDown);
  window.removeEventListener('keyup', onWindowKeyUp);
  stageRo?.disconnect();
  stageRo = null;
  detachWindowListeners();
  if (previewHideTimer) clearTimeout(previewHideTimer);
  if (maskCanvas) {
    maskCanvas.width = 1;
    maskCanvas.height = 1;
    maskCanvas = null;
  }
  maskCtx = null;
  bgImg = null;
});
</script>

<template>
  <Teleport v-if="fullscreen" :to="modalHost || 'body'" :disabled="!modalHost">
    <div v-if="open" class="inp-fs-shell" @touchmove.stop>
      <header class="inp-fs-head">
        <button class="bbi-btn bbi-btn-sm" type="button" @click="emit('close')">取消</button>
        <span class="inp-fs-title">
          {{ activeCropPlan ? `框选重绘 (${activeCropPlan.sendW}×${activeCropPlan.sendH})` : '涂抹要重绘的区域' }}
        </span>
        <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="confirmAndClose">
          完成
        </button>
      </header>

      <div
        ref="stageRef"
        class="inp-stage"
        :class="canvasCursorClass"
        @wheel.prevent="onStageWheel"
        @pointerdown="onStagePointerDown"
        @touchstart="onStageTouchStart"
        @touchmove="onStageTouchMove"
        @touchend="onStageTouchEnd"
        @touchcancel="onStageTouchEnd"
        @contextmenu.prevent
      >
        <div
          ref="viewportRef"
          class="inp-viewport"
          :style="{
            width: `${fitWidth}px`,
            height: `${fitHeight}px`,
            transform: `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})`,
          }"
        >
          <canvas
            ref="canvasRef"
            class="inp-canvas"
            @pointerdown="onCanvasPointerDown"
            @pointermove="onCanvasPointerMove"
            @pointerleave="onCanvasPointerLeave"
          />

          <div
            v-if="cropBox && cropRectStyle"
            class="inp-crop-layer"
            :class="{ 'is-editing': tool === 'crop' }"
          >
            <div
              class="inp-crop-rect"
              :style="cropRectStyle"
              @pointerdown="tool === 'crop' && onCropHandlePointerDown('move', $event)"
            >
              <template v-if="tool === 'crop'">
                <span
                  class="inp-crop-handle is-nw"
                  :style="{ transform: handleCounterScale }"
                  @pointerdown="onCropHandlePointerDown('nw', $event)"
                />
                <span
                  class="inp-crop-handle is-ne"
                  :style="{ transform: handleCounterScale }"
                  @pointerdown="onCropHandlePointerDown('ne', $event)"
                />
                <span
                  class="inp-crop-handle is-sw"
                  :style="{ transform: handleCounterScale }"
                  @pointerdown="onCropHandlePointerDown('sw', $event)"
                />
                <span
                  class="inp-crop-handle is-se"
                  :style="{ transform: handleCounterScale }"
                  @pointerdown="onCropHandlePointerDown('se', $event)"
                />
              </template>
            </div>
          </div>
        </div>

        <!-- 左上角框选聚焦状态胶囊 -->
        <div v-if="activeCropPlan" class="inp-crop-badge" @pointerdown.stop>
          <span>框选送审 {{ activeCropPlan.sendW }}×{{ activeCropPlan.sendH }} · 免大图扣点</span>
          <button
            type="button"
            class="inp-crop-badge-close"
            title="取消框选，恢复整图重绘"
            @click.stop="clearCropBox"
          >
            × 整图
          </button>
        </div>

        <!-- 右上角紧凑缩放控制胶囊 -->
        <div class="inp-zoom-pill" @pointerdown.stop>
          <button type="button" class="inp-zoom-btn" title="缩小" @click="stepZoom(1 / 1.25)">
            <Icon name="minus" :size="11" />
          </button>
          <button
            type="button"
            class="inp-zoom-pct"
            :title="zoomScale > 1.02 ? '点击复位 100%' : '点击放大至 200%'"
            @click="toggleOrResetZoom"
          >
            {{ zoomPercent }}%
          </button>
          <button type="button" class="inp-zoom-btn" title="放大" @click="stepZoom(1.25)">
            <Icon name="plus" :size="11" />
          </button>
        </div>

        <span
          v-if="showCenterPreview && (tool === 'brush' || tool === 'eraser')"
          class="inp-brush-preview is-center"
          :class="{ 'is-eraser': tool === 'eraser' }"
          :style="{ width: `${brushSize}px`, height: `${brushSize}px` }"
        />
      </div>

      <footer class="inp-toolbar">
        <div class="inp-tool-group">
          <button
            type="button"
            class="inp-tool-btn"
            :class="{ 'is-on': tool === 'brush' }"
            title="画笔涂抹（双指可随时捏合缩放平移）"
            @click="tool = 'brush'; flashBrushPreview()"
          >
            <Icon name="brush" :size="15" />
          </button>
          <button
            type="button"
            class="inp-tool-btn"
            :class="{ 'is-on': tool === 'eraser' }"
            title="橡皮擦"
            @click="tool = 'eraser'; flashBrushPreview()"
          >
            <Icon name="eraser" :size="15" />
          </button>
          <button
            type="button"
            class="inp-tool-btn"
            :class="{ 'is-on': tool === 'crop' || !!cropBox }"
            title="框选聚焦重绘：只裁切选框区域以 ≤104万像素送审，免除大图额外扣点并无损贴回原大图"
            @click="activateCropTool"
          >
            <Icon name="crop" :size="15" />
          </button>
          <button
            type="button"
            class="inp-tool-btn"
            :class="{ 'is-on': tool === 'pan' }"
            title="抓手：单指拖动画布（双指也可直接捏合缩放平移）"
            @click="tool = 'pan'"
          >
            <Icon name="pan" :size="15" />
          </button>
        </div>

        <template v-if="tool === 'brush' || tool === 'eraser'">
          <input
            v-model.number="brushSize"
            class="bbi-range inp-range"
            type="range"
            min="6"
            max="120"
            step="2"
            aria-label="笔刷粗细"
            @input="flashBrushPreview"
          />
          <span class="inp-size-val">{{ brushSize }}px</span>
        </template>
        <div v-else-if="tool === 'crop'" class="inp-crop-tip-inline">
          <button type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="autoCreateOrSnapCropBox">
            按遮罩框选
          </button>
          <button v-if="cropBox" type="button" class="bbi-btn bbi-btn-sm stu-xs-btn" @click="clearCropBox">
            取消框选
          </button>
        </div>
        <span v-else class="inp-pan-tip">拖动画面 · 双指缩放</span>

        <div class="inp-tool-group">
          <button type="button" class="inp-tool-btn" :disabled="!undoCount" title="撤销一步" @click="undo">
            <Icon name="undo" :size="15" />
          </button>
          <button type="button" class="inp-tool-btn" :disabled="!hasStroke" title="清空遮罩" @click="clearMask">
            <Icon name="trash" :size="14" />
          </button>
        </div>
      </footer>
    </div>
  </Teleport>

  <div v-else-if="open" class="inp-inline-shell">
    <div
      ref="stageRef"
      class="inp-stage"
      :class="canvasCursorClass"
      @wheel.prevent="onStageWheel"
      @pointerdown="onStagePointerDown"
      @touchstart="onStageTouchStart"
      @touchmove="onStageTouchMove"
      @touchend="onStageTouchEnd"
      @touchcancel="onStageTouchEnd"
      @contextmenu.prevent
    >
      <div
        ref="viewportRef"
        class="inp-viewport"
        :style="{
          width: `${fitWidth}px`,
          height: `${fitHeight}px`,
          transform: `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})`,
        }"
      >
        <canvas
          ref="canvasRef"
          class="inp-canvas"
          @pointerdown="onCanvasPointerDown"
          @pointermove="onCanvasPointerMove"
          @pointerleave="onCanvasPointerLeave"
        />

        <div
          v-if="cropBox && cropRectStyle"
          class="inp-crop-layer"
          :class="{ 'is-editing': tool === 'crop' }"
        >
          <div
            class="inp-crop-rect"
            :style="cropRectStyle"
            @pointerdown="tool === 'crop' && onCropHandlePointerDown('move', $event)"
          >
            <template v-if="tool === 'crop'">
              <span
                class="inp-crop-handle is-nw"
                :style="{ transform: handleCounterScale }"
                @pointerdown="onCropHandlePointerDown('nw', $event)"
              />
              <span
                class="inp-crop-handle is-ne"
                :style="{ transform: handleCounterScale }"
                @pointerdown="onCropHandlePointerDown('ne', $event)"
              />
              <span
                class="inp-crop-handle is-sw"
                :style="{ transform: handleCounterScale }"
                @pointerdown="onCropHandlePointerDown('sw', $event)"
              />
              <span
                class="inp-crop-handle is-se"
                :style="{ transform: handleCounterScale }"
                @pointerdown="onCropHandlePointerDown('se', $event)"
              />
            </template>
          </div>
        </div>
      </div>

      <!-- 左上角框选聚焦状态胶囊 -->
      <div v-if="activeCropPlan" class="inp-crop-badge" @pointerdown.stop>
        <span>框选送审 {{ activeCropPlan.sendW }}×{{ activeCropPlan.sendH }} · 免大图扣点</span>
        <button
          type="button"
          class="inp-crop-badge-close"
          title="取消框选，恢复整图重绘"
          @click.stop="clearCropBox"
        >
          × 整图
        </button>
      </div>

      <!-- 右上角紧凑缩放控制胶囊（滚轮缩放 + 右键/空格拖动） -->
      <div
        class="inp-zoom-pill"
        title="电脑：滚轮缩放，按住右键 / 中键 / 空格+左键拖动画布；手机：双指捏合缩放平移"
        @pointerdown.stop
      >
        <button type="button" class="inp-zoom-btn" title="缩小" @click="stepZoom(1 / 1.25)">
          <Icon name="minus" :size="11" />
        </button>
        <button
          type="button"
          class="inp-zoom-pct"
          :title="zoomScale > 1.02 ? '点击复位 100%' : '点击放大至 200%'"
          @click="toggleOrResetZoom"
        >
          {{ zoomPercent }}%
        </button>
        <button type="button" class="inp-zoom-btn" title="放大" @click="stepZoom(1.25)">
          <Icon name="plus" :size="11" />
        </button>
      </div>

      <span
        v-if="showCenterPreview && (tool === 'brush' || tool === 'eraser')"
        class="inp-brush-preview is-center"
        :class="{ 'is-eraser': tool === 'eraser' }"
        :style="{ width: `${brushSize}px`, height: `${brushSize}px` }"
      />
      <span
        v-else-if="hoverCursor.visible && (tool === 'brush' || tool === 'eraser')"
        class="inp-brush-preview is-cursor"
        :class="{ 'is-eraser': tool === 'eraser' }"
        :style="{
          width: `${brushSize}px`,
          height: `${brushSize}px`,
          left: `${hoverCursor.x}px`,
          top: `${hoverCursor.y}px`,
        }"
      />
    </div>

    <div class="inp-toolbar">
      <div class="inp-tool-group">
        <button
          type="button"
          class="inp-tool-btn"
          :class="{ 'is-on': tool === 'brush' }"
          title="画笔涂抹（滚轮可放大，右键/空格可拖动画布）"
          @click="tool = 'brush'; flashBrushPreview()"
        >
          <Icon name="brush" :size="14" />
          <span>画笔</span>
        </button>
        <button
          type="button"
          class="inp-tool-btn"
          :class="{ 'is-on': tool === 'eraser' }"
          title="橡皮擦"
          @click="tool = 'eraser'; flashBrushPreview()"
        >
          <Icon name="eraser" :size="14" />
          <span>橡皮</span>
        </button>
        <button
          type="button"
          class="inp-tool-btn"
          :class="{ 'is-on': tool === 'crop', 'is-accent-border': !!cropBox && tool !== 'crop' }"
          title="框选聚焦重绘：只裁切选框区域按 ≤104万像素送审，免大图扣点并原分辨率羽化贴回"
          @click="activateCropTool"
        >
          <Icon name="crop" :size="14" />
          <span>框选</span>
        </button>
        <button
          type="button"
          class="inp-tool-btn"
          :class="{ 'is-on': tool === 'pan' }"
          title="抓手平移（也可直接按住鼠标右键 / 中键 / 空格+左键拖动）"
          @click="tool = 'pan'"
        >
          <Icon name="pan" :size="14" />
        </button>
      </div>

      <template v-if="tool === 'brush' || tool === 'eraser'">
        <input
          v-model.number="brushSize"
          class="bbi-range inp-range"
          type="range"
          min="6"
          max="120"
          step="2"
          aria-label="笔刷粗细"
          @input="flashBrushPreview"
        />
        <span class="inp-size-val">{{ brushSize }}px</span>
      </template>
      <div v-else-if="tool === 'crop'" class="inp-crop-tip-inline">
        <button type="button" class="bbi-btn bbi-btn-sm inp-mini-btn" @click="autoCreateOrSnapCropBox">
          按遮罩自动框选
        </button>
        <button v-if="cropBox" type="button" class="bbi-btn bbi-btn-sm inp-mini-btn" @click="clearCropBox">
          取消框选
        </button>
      </div>
      <span v-else class="inp-pan-tip">左键/右键拖动平移 · 滚轮缩放</span>

      <div class="inp-tool-group">
        <button type="button" class="inp-tool-btn" :disabled="!undoCount" title="撤销" @click="undo">
          <Icon name="undo" :size="14" />
        </button>
        <button type="button" class="inp-tool-btn" :disabled="!hasStroke" title="清空遮罩" @click="clearMask">
          <Icon name="trash" :size="13" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inp-fs-shell {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  z-index: 10020;
  display: flex;
  flex-direction: column;
  background: var(--bbi-surface);
  padding-top: env(safe-area-inset-top);
  padding-bottom: env(safe-area-inset-bottom);
}

.inp-fs-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--bbi-line);
}

.inp-fs-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bbi-ink);
  font-variant-numeric: tabular-nums;
}

.inp-inline-shell {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.inp-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
  overflow: hidden;
  background: var(--bbi-surface-2);
  touch-action: none;
  user-select: none;
}

.inp-stage.is-paint .inp-canvas {
  cursor: none;
}

.inp-stage.is-grab,
.inp-stage.is-grab .inp-canvas {
  cursor: grab;
}

.inp-stage.is-grabbing,
.inp-stage.is-grabbing .inp-canvas {
  cursor: grabbing;
}

.inp-stage.is-crosshair .inp-canvas {
  cursor: crosshair;
}

.inp-viewport {
  position: relative;
  flex: 0 0 auto;
  transform-origin: center center;
  will-change: transform;
  border-radius: 6px;
  box-shadow: 0 2px 14px rgba(0, 0, 0, 0.16);
}

.inp-canvas {
  width: 100%;
  height: 100%;
  display: block;
  border-radius: 6px;
  touch-action: none;
  user-select: none;
}

/* 框选聚焦遮罩层 */
.inp-crop-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: 6px;
  pointer-events: none;
}

.inp-crop-rect {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid #38bdf8;
  outline: 1px dashed rgba(255, 255, 255, 0.88);
  outline-offset: -3px;
  box-shadow: 0 0 0 9999px rgba(8, 10, 16, 0.46);
  pointer-events: none;
}

.inp-crop-layer.is-editing .inp-crop-rect {
  pointer-events: auto;
  cursor: move;
}

.inp-crop-handle {
  position: absolute;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #38bdf8;
  border: 2px solid #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
  pointer-events: auto;
}

.inp-crop-handle.is-nw {
  left: 0;
  top: 0;
  cursor: nwse-resize;
}

.inp-crop-handle.is-ne {
  left: 100%;
  top: 0;
  cursor: nesw-resize;
}

.inp-crop-handle.is-sw {
  left: 0;
  top: 100%;
  cursor: nesw-resize;
}

.inp-crop-handle.is-se {
  left: 100%;
  top: 100%;
  cursor: nwse-resize;
}

.inp-crop-badge {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(14, 22, 34, 0.82);
  border: 1px solid rgba(56, 189, 248, 0.55);
  color: #e0f2fe;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  backdrop-filter: blur(4px);
}

.inp-crop-badge-close {
  border: 0;
  padding: 1px 6px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  font-size: 10.5px;
  cursor: pointer;
}

.inp-crop-badge-close:hover {
  background: rgba(255, 255, 255, 0.26);
}

.inp-zoom-pill {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.74);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #fff;
  backdrop-filter: blur(4px);
}

.inp-zoom-btn {
  width: 24px;
  height: 22px;
  border: 0;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.inp-zoom-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}

.inp-zoom-pct {
  border: 0;
  padding: 0 5px;
  height: 22px;
  min-width: 40px;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.inp-zoom-pct:hover {
  background: rgba(255, 255, 255, 0.16);
}

.inp-brush-preview {
  position: absolute;
  z-index: 7;
  border-radius: 50%;
  pointer-events: none;
  border: 2px solid rgba(255, 86, 148, 0.95);
  background: rgba(255, 86, 148, 0.24);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.85);
  transform: translate(-50%, -50%);
}

.inp-brush-preview.is-eraser {
  border-color: rgba(255, 255, 255, 0.95);
  background: rgba(20, 22, 28, 0.22);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
}

.inp-brush-preview.is-center {
  left: 50%;
  top: 50%;
}

.inp-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}

.inp-tool-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

.inp-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
  touch-action: manipulation;
}

.inp-tool-btn.is-accent-border {
  border-color: #38bdf8;
  color: #38bdf8;
}

.inp-tool-btn.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}

.inp-tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.inp-range {
  flex: 1;
  min-width: 54px;
}

.inp-size-val {
  font-size: 11.5px;
  color: var(--bbi-ink-soft);
  min-width: 32px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.inp-crop-tip-inline {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.inp-mini-btn {
  padding: 3px 8px;
  font-size: 11px;
}

.inp-pan-tip {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
