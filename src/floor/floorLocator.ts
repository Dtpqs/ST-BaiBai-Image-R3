import { getContext, isAiStoryMessage } from '@/st/context';

export interface FloorRectSample {
  floor: number;
  top: number;
  bottom: number;
}

/**
 * 纯函数：根据滚动容器可视区 [viewportTop, viewportBottom] 与各 AI 剧情楼层的垂直边界，
 * 精准挑出用户当前正在阅读的目标楼层。
 *
 * 优先级：
 * 1. 若有某栋超长楼完整覆盖整个可视区（top <= visTop && bottom >= visBottom），直接命中它；
 * 2. 否则取在可视区内可见像素高度最大的一栋楼；
 * 3. 若多栋楼可见像素高度相近（差值 ≤ 24px），取楼层垂直中心最贴近可视区中线的那一栋
 *    （彻底告别原先平手无脑偏向最新楼的问题）；
 * 4. 若当前全部楼层均不在可视区内，回退到最新一栋 AI 剧情楼。
 */
export function pickBestVisibleFloor(
  storyFloors: readonly number[],
  samples: readonly FloorRectSample[],
  viewportBottom: number,
  viewportTop = 0,
): number | null {
  if (!storyFloors.length) return null;
  const visMin = Math.min(viewportTop, viewportBottom);
  const visMax = Math.max(visMin + 1, Math.max(viewportTop, viewportBottom));
  const visCenter = (visMin + visMax) / 2;
  const allowed = new Set(storyFloors);

  let bestFloor: number | null = null;
  let bestVisible = 0;
  let bestCenterDist = Number.POSITIVE_INFINITY;

  for (const s of samples) {
    if (!allowed.has(s.floor)) continue;
    if (s.top <= visMin + 2 && s.bottom >= visMax - 2) {
      return s.floor;
    }
    const visTop = Math.max(visMin, s.top);
    const visBottom = Math.min(visMax, s.bottom);
    const visible = Math.max(0, visBottom - visTop);
    if (visible <= 0) continue;

    const mid = (visTop + visBottom) / 2;
    const centerDist = Math.abs(mid - visCenter);

    if (bestFloor === null) {
      bestFloor = s.floor;
      bestVisible = visible;
      bestCenterDist = centerDist;
      continue;
    }
    if (visible > bestVisible + 24) {
      bestFloor = s.floor;
      bestVisible = visible;
      bestCenterDist = centerDist;
    } else if (Math.abs(visible - bestVisible) <= 24) {
      if (centerDist < bestCenterDist - 6 || (Math.abs(centerDist - bestCenterDist) <= 6 && s.floor > bestFloor)) {
        bestFloor = s.floor;
        bestVisible = visible;
        bestCenterDist = centerDist;
      }
    }
  }

  return bestFloor ?? storyFloors[storyFloors.length - 1];
}

/** 返回当前聊天中全部可插图的 AI 剧情楼层编号（升序）。 */
export function listAiStoryFloors(): number[] {
  const chat = getContext()?.chat;
  if (!Array.isArray(chat) || !chat.length) return [];
  const floors: number[] = [];
  for (let i = 0; i < chat.length; i += 1) {
    if (isAiStoryMessage(chat[i])) floors.push(i);
  }
  return floors;
}

/**
 * 探测用户当前正在视口内浏览的 AI 剧情楼层：
 * 优先按酒馆真正滚动容器 #chat 与屏幕视口的交集做可视裁切，避开顶栏和底部输入框遮挡。
 */
export function detectViewportStoryFloor(storyFloors = listAiStoryFloors()): number | null {
  if (!storyFloors.length) return null;
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return storyFloors[storyFloors.length - 1];
  }
  const winH = window.innerHeight || 800;
  let visTop = 0;
  let visBottom = winH;
  const chatEl = document.getElementById('chat');
  if (chatEl) {
    const cr = chatEl.getBoundingClientRect();
    if (cr.height > 40) {
      visTop = Math.max(0, cr.top);
      visBottom = Math.min(winH, cr.bottom);
    }
  }
  if (visBottom <= visTop + 20) {
    visTop = 0;
    visBottom = winH;
  }

  const samples: FloorRectSample[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('#chat .mes[mesid]')) {
    const floor = Number(el.getAttribute('mesid'));
    if (!Number.isInteger(floor)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) continue;
    samples.push({ floor, top: rect.top, bottom: rect.bottom });
  }
  return pickBestVisibleFloor(storyFloors, samples, visBottom, visTop);
}
