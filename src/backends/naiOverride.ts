import { BUILTIN_NAI_ARTISTS } from '@/backends/nai';
import {
  activeNaiPlan,
  ensureQuickRerollPlans,
  selectNaiArtist,
  settings,
  type NaiArtistPreset,
  type NaiPlan,
} from '@/state/settings';

export interface TemporaryNaiOptionGroup {
  plans: Array<{ value: string; label: string; isActive: boolean }>;
  quickRerollPlans: Array<{ value: string; label: string }>;
  artists: Array<{ value: string; label: string; builtin: boolean }>;
}

/** 克隆一份独立的 NAI 方案快照，确保任何临时调整绝不污染全局配置。 */
export function cloneNaiPlan(plan: NaiPlan): NaiPlan {
  return {
    ...plan,
    vibeIds: [...plan.vibeIds],
    vibeStrengths: plan.vibeStrengths ? { ...plan.vibeStrengths } : {},
  };
}

/** 获取全部可选画师串（内置 + 自建）。 */
export function listAllNaiArtists(): Array<{ preset: NaiArtistPreset; builtin: boolean }> {
  return [
    ...BUILTIN_NAI_ARTISTS.map(preset => ({ preset, builtin: true })),
    ...settings.nai.artistPresets.map(preset => ({ preset, builtin: false })),
  ];
}

/** 生成「本次临时换方案 / 换画师串」下拉选项（供提示词编辑弹窗与角色定妆照共用）。 */
export function listTemporaryNaiOptions(): TemporaryNaiOptionGroup {
  const currentId = activeNaiPlan().id;
  const plans = settings.nai.plans.map((p, idx) => ({
    value: `plan:${p.id}`,
    label: p.name?.trim() || `方案 ${idx + 1}`,
    isActive: p.id === currentId,
  }));
  const quickRerollPlans = ensureQuickRerollPlans().map((p, idx) => ({
    value: `qr:${p.id}`,
    label: p.name?.trim() || `快捷重Roll ${idx + 1}`,
  }));
  const artists = listAllNaiArtists().map(({ preset, builtin }) => ({
    value: `artist:${preset.id}`,
    label: preset.name?.trim() || preset.id,
    builtin,
  }));
  return { plans, quickRerollPlans, artists };
}

/**
 * 根据下拉选择值构造一次性的 NAI 方案覆写快照（不动全局方案、不动全局导演模式）。
 * - '' -> undefined（跟随当前）
 * - 'plan:<id>' / 'qr:<id>' -> 对应方案深拷贝
 * - 'artist:<id>' -> 基于当前方案副本切换画师串（自动继承其绑定参数与快捷 Vibe 组，syncDirectorMode=false）
 */
export function resolveTemporaryNaiPlan(
  selection: string,
  basePlan: NaiPlan = activeNaiPlan(),
): { plan?: NaiPlan; label: string } {
  const raw = selection.trim();
  if (!raw) return { plan: undefined, label: '' };

  if (raw.startsWith('plan:')) {
    const id = raw.slice('plan:'.length);
    const found = settings.nai.plans.find(p => p.id === id);
    if (!found) return { plan: undefined, label: '' };
    return {
      plan: cloneNaiPlan(found),
      label: `方案「${found.name?.trim() || '未命名方案'}」`,
    };
  }

  if (raw.startsWith('qr:')) {
    const id = raw.slice('qr:'.length);
    const found = ensureQuickRerollPlans().find(p => p.id === id);
    if (!found) return { plan: undefined, label: '' };
    return {
      plan: cloneNaiPlan(found),
      label: `快捷方案「${found.name?.trim() || '未命名方案'}」`,
    };
  }

  if (raw.startsWith('artist:')) {
    const id = raw.slice('artist:'.length);
    const found = listAllNaiArtists().find(item => item.preset.id === id);
    if (!found) return { plan: undefined, label: '' };
    const clone = cloneNaiPlan(basePlan);
    selectNaiArtist(clone, id, { syncDirectorMode: false });
    return {
      plan: clone,
      label: `画师串「${found.preset.name?.trim() || id}」`,
    };
  }

  return { plan: undefined, label: '' };
}

/**
 * 将角色外貌库拼出的 tag 轻柔整理为更贴合 NAI Character Prompt 规范的串：
 * 仅把独立的 `1girl` / `1boy` 转为 `girl` / `boy`，其余词条原样保留。
 */
export function normalizeCharTagForPrompt(rawTag: string): string {
  const parts = rawTag
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      if (/^1girl$/i.test(part)) return 'girl';
      if (/^1boy$/i.test(part)) return 'boy';
      return part;
    });
  return parts.join(', ');
}
