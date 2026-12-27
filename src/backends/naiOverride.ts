import { BUILTIN_NAI_ARTISTS, isNai45 } from '@/backends/nai';
import {
  activeNaiPlan,
  ensureQuickRerollPlans,
  isRandomNaiArtistId,
  selectNaiArtist,
  settings,
  type NaiArtistPreset,
  type NaiPlan,
} from '@/state/settings';

let lastRandomArtistId = '';

function secureRandomUnit(): number {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] / 0x100000000;
    }
  } catch {
    /* 环境不支持 crypto 时回落 Math.random */
  }
  return Math.random();
}

/** 仅供单元测试重置连续避重记录。 */
export function resetRandomArtistHistoryForTest(): void {
  lastRandomArtistId = '';
}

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
    preciseRefs: plan.preciseRefs ? plan.preciseRefs.map(r => ({ ...r })) : [],
  };
}

/** 获取全部可选画师串（内置 + 自建）。 */
export function listAllNaiArtists(): Array<{ preset: NaiArtistPreset; builtin: boolean }> {
  return [
    ...BUILTIN_NAI_ARTISTS.map(preset => ({ preset, builtin: true })),
    ...settings.nai.artistPresets.map(preset => ({ preset, builtin: false })),
  ];
}

/**
 * 从全库（内置 + 自建）随机抽取一条画师串，并带轻量「尽量不与上一张连续撞串」避重。
 */
export function pickRandomNaiArtist(options?: {
  avoidId?: string;
  rng?: () => number;
}): NaiArtistPreset | null {
  const all = listAllNaiArtists().map(item => item.preset);
  if (!all.length) return null;
  const avoid = options?.avoidId ?? lastRandomArtistId;
  const pool = all.length > 1 && avoid ? all.filter(item => item.id !== avoid) : all;
  const candidates = pool.length ? pool : all;
  const rand = options?.rng ? options.rng() : secureRandomUnit();
  const normalized = Number.isFinite(rand) ? Math.min(0.999999999, Math.max(0, rand)) : 0;
  const picked = candidates[Math.floor(normalized * candidates.length)] ?? candidates[0];
  if (picked) lastRandomArtistId = picked.id;
  return picked ?? null;
}

/**
 * 把选择了「随机画师串」的方案展开为本次出图专用的临时方案副本（绝不污染原方案）：
 * - 全库随机抽一条画师串（含连续避重），质量词与负面词跟随原串；
 * - 若原串保存了 boundParams / 快捷 Vibe 组，优先沿用原串配置（种子始终保留基准方案，不改动接入点、画幅锁与顶栏导演模式）；
 * - 若原串未绑定参数，沿用基准方案下方已有参数；
 * - 最终落定模型为 NAI 4.5 时自动关闭本次发送自然语言（防超 token），其他模型完全跟随基准方案设置。
 */
export function materializeRandomArtistPlan(
  basePlan: NaiPlan,
  options?: { avoidId?: string; rng?: () => number },
): { plan: NaiPlan; artist: NaiArtistPreset | null } {
  const clone = cloneNaiPlan(basePlan);
  const picked = pickRandomNaiArtist(options);
  if (!picked) {
    clone.artistId = '';
    return { plan: clone, artist: null };
  }
  const preservedSeed = basePlan.seed;
  selectNaiArtist(clone, picked.id, { syncDirectorMode: false });
  clone.seed = preservedSeed;
  if (isNai45(clone.model)) {
    clone.naturalLanguage = false;
  }
  return { plan: clone, artist: picked };
}

/**
 * 供生图入口（generateImage）调用：普通方案原样透传；随机画师串方案现场展开为一次性副本。
 */
export function resolvePlanForGeneration(
  plan: NaiPlan,
  options?: { avoidId?: string; rng?: () => number },
): NaiPlan {
  if (!isRandomNaiArtistId(plan.artistId)) return plan;
  return materializeRandomArtistPlan(plan, options).plan;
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
    if (isRandomNaiArtistId(id)) {
      const { plan, artist } = materializeRandomArtistPlan(basePlan);
      return {
        plan,
        label: artist ? `随机画师串「${artist.name?.trim() || artist.id}」` : '随机画师串',
      };
    }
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
