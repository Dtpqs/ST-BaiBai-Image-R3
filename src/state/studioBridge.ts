/**
 * 冬雪版「一键导入绘台」跨页面联动总线。
 *
 * 供楼层卡片（Card.vue）、图库（gallery）、角色管理（characters）与参考大库（NaiRefAssetsPanel）
 * 以极简「图标 + 绘台」按钮直接唤起绘台，并携带底图、精准参考、提示词配方或楼层回填锚点。
 */

import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { NaiPreciseRefType } from '@/backends/refLibraryStore';
import type { GenerationMeta } from '@/generationMeta';
import { openPanel, ui } from '@/state/ui';
import { reactive } from 'vue';

export type StudioWorkMode = 'txt2img' | 'img2img' | 'infill' | 'augment' | 'clean';

/** 来源楼层槽位锚点：绘台精修完成后可直接一键回填到原楼层槽位（严格绑定 chatId 防跨对话串台）。 */
export interface StudioFloorAnchor {
  /** 归属聊天 ID（必填校验：仅在同源聊天内允许显示与执行回填，切聊天自动失效）。 */
  chatId?: string;
  floor: number;
  slot: number;
  swipe?: number;
  promptHash?: string;
}

export interface StudioHandoffPayload {
  /** 目标绘台模式（缺省按传入素材自动判断：有底图进 img2img，否则 txt2img） */
  mode?: StudioWorkMode;
  /** 底图 URL / dataURL（用于图生图 / 局部重绘 / 修图工具） */
  baseImageUrl?: string;
  /** 来自参考大库的底图资产 id */
  baseImageRefAssetId?: string;
  /** 来自参考大库的精准参考资产 id */
  refAssetId?: string;
  /** 直接作为精准参考导入的图片 URL / dataURL */
  preciseRefImageUrl?: string;
  preciseRefName?: string;
  preciseRefType?: NaiPreciseRefType;
  /** 可选带入的提示词与角色配方（如正文楼层卡片一键导入绘台时连图带词一起带去） */
  prompt?: string;
  nl?: string;
  negative?: string;
  characters?: ImageCharacterPrompt[];
  seed?: number;
  /** 楼层条目随图保存的完整出图快照（含画师串、模型与采样参数） */
  meta?: GenerationMeta;
  /** 若图片来自聊天楼层，附带回填锚点供精修完一键写回该槽位 */
  floorAnchor?: StudioFloorAnchor;
  /** 可选自动关联角色名（如角色公式照送入绘台） */
  linkedCharName?: string;
  /** 入口来源提示：用于统一导入小卡高亮推荐用途，但不锁死任何用途 */
  sourceHint?: 'floor' | 'gallery' | 'character' | 'reflib';
  /** 图库归一化路径（供统一前置探测器自动兜底读取图库侧写 JSON） */
  imageKey?: string;
}

export const studioBridge = reactive<{
  seq: number;
  pending: StudioHandoffPayload | null;
}>({
  seq: 0,
  pending: null,
});

/** 从任意页面一键导入绘台：自动确保绘台显示并打开面板切换至绘台。 */
export function sendToStudio(payload: StudioHandoffPayload): void {
  studioBridge.pending = { ...payload };
  studioBridge.seq += 1;
  if (!ui.showStudio) {
    ui.showStudio = true;
  }
  ui.activePage = 'studio';
  openPanel();
}

export function consumeStudioHandoff(): StudioHandoffPayload | null {
  const next = studioBridge.pending;
  studioBridge.pending = null;
  return next;
}
