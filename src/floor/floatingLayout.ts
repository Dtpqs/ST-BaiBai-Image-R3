/**
 * 悬浮挂件贴边吸附、禁止贴边安全区约束与独立展开面板防溢出布局算法（纯函数，便于单测）。
 */

export type FloatingDock = 'left' | 'right' | 'none';

export interface FloatingPosState {
  dock: FloatingDock;
  x: number;
  y: number;
}

export interface ViewportRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SafeZoneMargins {
  top: number;
  bottom: number;
  side: number;
}

export const DEFAULT_FLOAT_SAFE_ZONE: SafeZoneMargins = {
  top: 50,
  bottom: 72,
  side: 10,
};

/**
 * 钳制悬浮物坐标进安全可视区，避开酒馆顶栏与底部输入框。
 * 当 autoDock === false（禁止贴边）时，强制把已贴边的坐标迁出至安全区全显位置。
 */
export function clampFloatingPos(
  pos: FloatingPosState,
  itemW: number,
  itemH: number,
  vw: number,
  vh: number,
  autoDock: boolean,
  safe: SafeZoneMargins = DEFAULT_FLOAT_SAFE_ZONE,
): FloatingPosState {
  const safeW = Math.max(24, itemW);
  const safeH = Math.max(24, itemH);
  const minY = safe.top;
  const maxY = Math.max(minY, vh - safeH - safe.bottom);
  const y = Math.min(Math.max(minY, Math.round(pos.y)), maxY);

  let dock: FloatingDock = pos.dock;
  let x = Math.round(pos.x);

  if (!autoDock && dock !== 'none') {
    x = dock === 'left' ? safe.side : Math.max(safe.side, vw - safeW - safe.side);
    dock = 'none';
  }

  if (dock === 'none') {
    const maxX = Math.max(safe.side, vw - safeW - safe.side);
    x = Math.min(Math.max(safe.side, x), maxX);
  }

  return { dock, x, y };
}

/**
 * 拖拽松手后决定是否贴边吸附（autoDock === false 时永远返回 dock: 'none'）。
 */
export function resolveSnapAfterDrag(
  x: number,
  y: number,
  itemW: number,
  itemH: number,
  vw: number,
  vh: number,
  autoDock: boolean,
  snapZone = 52,
  safe: SafeZoneMargins = DEFAULT_FLOAT_SAFE_ZONE,
): FloatingPosState {
  let dock: FloatingDock = 'none';
  if (autoDock) {
    const distLeft = x;
    const distRight = vw - (x + itemW);
    if (distLeft <= snapZone) dock = 'left';
    else if (distRight <= snapZone) dock = 'right';
  }
  return clampFloatingPos({ dock, x, y }, itemW, itemH, vw, vh, autoDock, safe);
}

export interface ComputedPanelBox {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  opensUp: boolean;
}

/**
 * 独立计算悬浮展开面板的 fixed 绝对坐标：
 * - 挂件本体完全不动，绝不会因为展开面板而被撑歪/推跑；
 * - 手机窄屏（vw <= 520）水平自动居中，左右均等留白；
 * - 桌面端按挂件所在左右半屏顺势贴齐，并严格 clamp 在视口安全边距内；
 * - 纵向优先向剩余空间更大的一侧展开，距挂件留 10px 呼吸间距，且自动计算安全 maxHeight。
 */
export function computeQuickPanelPosition(
  triggerRect: ViewportRect,
  vw: number,
  vh: number,
  preferredWidth = 286,
  preferredMaxHeight = 480,
): ComputedPanelBox {
  const margin = 10;
  const gap = 10;
  const width = Math.min(preferredWidth, Math.max(220, vw - margin * 2));

  // 水平定位：手机窄屏优雅居中，宽屏顺着挂件所在侧边缘对齐并夹紧
  let left: number;
  if (vw <= 520) {
    left = Math.round((vw - width) / 2);
  } else {
    const center = triggerRect.left + triggerRect.width / 2;
    if (center > vw * 0.5) {
      left = Math.round(triggerRect.right - width);
    } else {
      left = Math.round(triggerRect.left);
    }
    left = Math.min(Math.max(margin, left), Math.max(margin, vw - width - margin));
  }

  // 垂直定位：比较挂件上方与下方可用高度，取空间更大的一侧
  const spaceBelow = Math.max(0, vh - triggerRect.bottom - gap - margin);
  const spaceAbove = Math.max(0, triggerRect.top - gap - margin);
  const opensUp = spaceAbove > spaceBelow && spaceBelow < 320;

  let top: number;
  let maxHeight: number;
  if (opensUp) {
    maxHeight = Math.min(preferredMaxHeight, Math.max(180, Math.floor(spaceAbove)));
    top = Math.max(margin, Math.round(triggerRect.top - gap - maxHeight));
  } else {
    maxHeight = Math.min(preferredMaxHeight, Math.max(180, Math.floor(spaceBelow)));
    top = Math.min(
      Math.max(margin, Math.round(triggerRect.bottom + gap)),
      Math.max(margin, vh - maxHeight - margin),
    );
  }

  return { left, top, width, maxHeight, opensUp };
}
