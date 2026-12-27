import { reactive } from 'vue';

/**
 * 实体媒介占位卡（`<bbi_prop>`）的在途配图状态表（跨水合重建存活）。
 * 同 floor/tagPlanState.ts 职责，用于让原地搭好框的占位卡实时展示「正在构思并配图…」。
 */
const active = reactive(new Set<string>());

export function propPlanKey(chatId: string | undefined, messageId: number, swipeId: number | undefined): string {
  return `${chatId || '-'}|${messageId}|${swipeId ?? 0}`;
}

export function beginPropPlan(chatId: string | undefined, messageId: number, swipeId: number | undefined): void {
  active.add(propPlanKey(chatId, messageId, swipeId));
}

export function endPropPlan(chatId: string | undefined, messageId: number, swipeId: number | undefined): void {
  active.delete(propPlanKey(chatId, messageId, swipeId));
}

export function isPropPlanning(chatId: string | undefined, messageId: number, swipeId: number | undefined): boolean {
  return active.has(propPlanKey(chatId, messageId, swipeId));
}

export function clearAllPropPlans(): void {
  active.clear();
}
