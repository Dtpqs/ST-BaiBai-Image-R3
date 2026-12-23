/**
 * NovelAI 官号订阅/Anlas 余额查询与本地生成消耗预估。
 *
 * 注意路由差异：
 * - 生图与编码走 `{origin}/ai/generate-image`、`{origin}/ai/encode-vibe`；
 * - 账户订阅与 Anlas 余额走 `{origin}/user/subscription`（**不带 `/ai/` 前缀**），
 *   且使用持久化 Token (`pst-...`) 时官方要求走 `https://image.novelai.net/user/subscription`。
 * - 非官号/第三方站无此接口（404 或返回非标准结构）时，一律静默返回 null，不弹窗打扰用户。
 */

import { isNai5, naiFixedSettings } from '@/backends/nai';
import type { NaiRunConfig } from '@/state/settings';

export interface NaiSubscriptionInfo {
  /** 0=Free, 1=Tablet, 2=Scroll, 3=Opus */
  tier: number;
  tierName: string;
  active: boolean;
  /** 到期时间戳（秒或毫秒，已归一化为毫秒；缺失为 0） */
  expiresAtMs: number;
  /** 订阅月度配额剩余（fixedTrainingStepsLeft） */
  fixedAnlas: number;
  /** 额外购买的永久点数（purchasedTrainingSteps） */
  purchasedAnlas: number;
  /** 总可用 Anlas = fixedAnlas + purchasedAnlas */
  totalAnlas: number;
  /** V5 电池/百分比额度（官方 usage.percent；未返回时为 null） */
  v5Percent: number | null;
  /** V5 额外购买百分比（usage.purchasedPercent） */
  v5PurchasedPercent: number;
  /** V5 额度是否已透支（usage.isNegative） */
  v5IsNegative: boolean;
  /** 距离恢复下 1% 的秒数（usage.timeUntilNextPercent） */
  v5TimeUntilNextSec: number;
  /** 拉取成功时间 */
  fetchedAt: number;
}

const TIER_NAMES = ['Free', 'Tablet', 'Scroll', 'Opus'] as const;

export function naiTierLabel(tier: number): string {
  return TIER_NAMES[tier] ?? `Tier ${tier}`;
}

/**
 * 根据接入点 URL 派生 `/user/subscription` 主地址（用于测试连接与单测兼容）：
 * - 自动剥离尾部的 `/ai`、`/ai/generate-image` 等路径段，避免误拼出 `/ai/user/subscription`；
 * - 遇到 `api.novelai.net` 时规范切到 `image.novelai.net`（持久化 Token 官方要求）。
 */
export function resolveNaiSubscriptionUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === 'api.novelai.net' || host === 'image.novelai.net') {
      return 'https://image.novelai.net/user/subscription';
    }
    // 兼容自定义域名或反代前缀：去掉末尾 /ai 或 /ai/generate-image 后拼 /user/subscription
    let path = parsed.pathname.replace(/\/+$/, '');
    path = path.replace(/\/ai(?:\/(?:generate-image|encode-vibe|augment-image))?$/i, '');
    return `${parsed.origin}${path}/user/subscription`;
  } catch {
    return null;
  }
}

/**
 * 构造有序的订阅/V5额度查询候选 URL 列表：
 * - 先查当前接入点派生的 `/user/subscription` 与 `/user/data`；
 * - 若为官方域名，互为补充 `image.novelai.net` 与 `api.novelai.net`；
 * - 若为自定义反代接入点且填写的是官方持久化 Token (`pst-...`)，当反代未转发 `/user/*` 时兜底尝试官方订阅地址（绝不将非 `pst-` 第三方 Key 发往官方）。
 */
export function resolveNaiSubscriptionCandidates(rawUrl: string, apiKey = ''): string[] {
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  const add = (u: string | null | undefined) => {
    if (u && !out.includes(u)) out.push(u);
  };
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isOfficialHost = host === 'image.novelai.net' || host === 'api.novelai.net';
    if (isOfficialHost) {
      add('https://image.novelai.net/user/subscription');
      add('https://image.novelai.net/user/data');
      add('https://api.novelai.net/user/subscription');
      add('https://api.novelai.net/user/data');
    } else {
      let path = parsed.pathname.replace(/\/+$/, '');
      path = path.replace(/\/ai(?:\/(?:generate-image|encode-vibe|augment-image))?$/i, '');
      add(`${parsed.origin}${path}/user/subscription`);
      add(`${parsed.origin}${path}/user/data`);
      if (apiKey.trim().startsWith('pst-')) {
        add('https://image.novelai.net/user/subscription');
        add('https://image.novelai.net/user/data');
        add('https://api.novelai.net/user/subscription');
      }
    }
  } catch {
    return [];
  }
  return out;
}

/** 从官方响应 JSON 解析订阅与 Anlas 余额；结构不合法返回 null。 */
export function parseNaiSubscriptionPayload(
  raw: unknown,
  now = Date.now(),
): NaiSubscriptionInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const root = raw as Record<string, unknown>;
  const sub =
    root.subscription && typeof root.subscription === 'object' && !Array.isArray(root.subscription)
      ? (root.subscription as Record<string, unknown>)
      : root;

  const tier = typeof sub.tier === 'number' && Number.isFinite(sub.tier) ? sub.tier : Number.NaN;
  const steps =
    sub.trainingStepsLeft && typeof sub.trainingStepsLeft === 'object' && !Array.isArray(sub.trainingStepsLeft)
      ? (sub.trainingStepsLeft as Record<string, unknown>)
      : null;

  const usage =
    (sub.usage && typeof sub.usage === 'object' && !Array.isArray(sub.usage)
      ? (sub.usage as Record<string, unknown>)
      : null) ??
    (root.usage && typeof root.usage === 'object' && !Array.isArray(root.usage)
      ? (root.usage as Record<string, unknown>)
      : null) ??
    (sub.v5Usage && typeof sub.v5Usage === 'object' && !Array.isArray(sub.v5Usage)
      ? (sub.v5Usage as Record<string, unknown>)
      : null) ??
    (sub.imageUsage && typeof sub.imageUsage === 'object' && !Array.isArray(sub.imageUsage)
      ? (sub.imageUsage as Record<string, unknown>)
      : null);

  // 若既无合法 tier 又无 trainingStepsLeft 且无 usage，视为第三方非标响应，静默忽略
  if (!Number.isFinite(tier) && !steps && !usage) return null;

  const fixedAnlas =
    typeof steps?.fixedTrainingStepsLeft === 'number' && Number.isFinite(steps.fixedTrainingStepsLeft)
      ? Math.max(0, Math.floor(steps.fixedTrainingStepsLeft))
      : 0;
  const purchasedAnlas =
    typeof steps?.purchasedTrainingSteps === 'number' && Number.isFinite(steps.purchasedTrainingSteps)
      ? Math.max(0, Math.floor(steps.purchasedTrainingSteps))
      : 0;

  const rawPercentCandidate =
    usage?.percent ?? usage?.remainingPercent ?? usage?.usagePercent ?? null;
  const rawPercent =
    typeof rawPercentCandidate === 'number' && Number.isFinite(rawPercentCandidate)
      ? rawPercentCandidate
      : null;
  const v5PurchasedPercent =
    typeof usage?.purchasedPercent === 'number' && Number.isFinite(usage.purchasedPercent)
      ? Math.max(0, Math.round(usage.purchasedPercent * 10) / 10)
      : 0;
  const v5IsNegative = usage?.isNegative === true;
  const v5TimeUntilNextSec =
    typeof usage?.timeUntilNextPercent === 'number' && Number.isFinite(usage.timeUntilNextPercent)
      ? Math.max(0, Math.floor(usage.timeUntilNextPercent))
      : 0;

  let expiresAtMs = 0;
  if (typeof sub.expiresAt === 'number' && Number.isFinite(sub.expiresAt) && sub.expiresAt > 0) {
    expiresAtMs = sub.expiresAt < 1e12 ? sub.expiresAt * 1000 : sub.expiresAt;
  }

  const safeTier = Number.isFinite(tier) ? Math.max(0, Math.floor(tier)) : 0;
  return {
    tier: safeTier,
    tierName: naiTierLabel(safeTier),
    active: sub.active !== false,
    expiresAtMs,
    fixedAnlas,
    purchasedAnlas,
    totalAnlas: fixedAnlas + purchasedAnlas,
    v5Percent: rawPercent !== null ? Math.round(rawPercent * 10) / 10 : null,
    v5PurchasedPercent,
    v5IsNegative,
    v5TimeUntilNextSec,
    fetchedAt: now,
  };
}

/**
 * 查询官号订阅、Anlas 余额与 V5 百分比额度。
 * 按候选列表依次探测：拿到基础订阅后若缺少 V5 百分比，会再补试下一条 `/user/data` 端点合并补齐；
 * 第三方无此接口或网络超时/404 时静默返回 null，绝不抛异常打断主流程。
 */
export async function fetchNaiSubscription(
  endpoint: Pick<NaiRunConfig, 'url' | 'key'>,
  signal?: AbortSignal,
): Promise<NaiSubscriptionInfo | null> {
  const key = endpoint.key.trim();
  const candidates = resolveNaiSubscriptionCandidates(endpoint.url, key);
  if (!key || !candidates.length) return null;

  let merged = null as NaiSubscriptionInfo | null;
  for (const url of candidates) {
    if (signal?.aborted) break;
    try {
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
        signal,
      });
      if (!resp.ok) continue;
      const json = (await resp.json().catch(() => null)) as unknown;
      const parsed = parseNaiSubscriptionPayload(json);
      if (!parsed) continue;
      if (merged === null) {
        merged = parsed;
      } else if (merged.v5Percent === null && parsed.v5Percent !== null) {
        merged = {
          tier: merged.tier,
          tierName: merged.tierName,
          active: merged.active,
          expiresAtMs: merged.expiresAtMs,
          fixedAnlas: merged.fixedAnlas,
          purchasedAnlas: merged.purchasedAnlas,
          totalAnlas: merged.totalAnlas,
          fetchedAt: merged.fetchedAt,
          v5Percent: parsed.v5Percent,
          v5PurchasedPercent: parsed.v5PurchasedPercent,
          v5IsNegative: parsed.v5IsNegative,
          v5TimeUntilNextSec: parsed.v5TimeUntilNextSec,
        };
      }
      if (merged.v5Percent !== null) return merged;
    } catch {
      /* 单条候选失败继续下一条 */
    }
  }
  return merged;
}

/* ==================== 本地 Anlas 消耗预估 ==================== */

export interface NaiAnlasEstimateInput {
  model: string;
  width: number;
  height: number;
  steps: number;
  /** 生成模式 */
  mode?: 'generate' | 'img2img' | 'infill' | 'augment';
  /** img2img / infill 变化强度 (0~1)，影响实际消耗折扣 */
  strength?: number;
  /** 启用的精准参考数量（每张 +5 Anlas，且不受 Opus 免费豁免） */
  preciseRefCount?: number;
  /** 连抽张数（默认 1） */
  batchCount?: number;
  /** 是否 Opus 订阅（已知为 Opus 时按免费档算；未知时按 isOpus 传入） */
  isOpus?: boolean;
  /** Director Tools 类型 */
  augmentType?: 'bg-removal' | 'lineart' | 'sketch' | 'declutter' | 'colorize' | 'emotion';
}

export interface NaiAnlasEstimate {
  /** 预估单张消耗 */
  perImage: number;
  /** 预估总消耗（× batchCount） */
  total: number;
  /** 是否命中 Opus 免费基础档（0 点） */
  opusFree: boolean;
  /** 面向用户的精简短标签，例如 "Opus 免费" / "约 5 点" / "约 17 点" */
  label: string;
}

const OPUS_FREE_MAX_PIXELS = 1024 * 1024;
const OPUS_FREE_MAX_STEPS = 28;
const PRECISE_REF_COST_PER_IMAGE = 5;

/**
 * 按 NovelAI 官方计费规律给出轻量估算（用于防手滑提醒，实际扣点以官方服务端为准）。
 */
export function estimateNaiAnlas(input: NaiAnlasEstimateInput): NaiAnlasEstimate {
  const batch = Math.max(1, Math.min(8, Math.floor(input.batchCount ?? 1)));
  const pixels = Math.max(64 * 64, Math.floor(input.width) * Math.floor(input.height));
  const fixed = naiFixedSettings(input.model);
  const steps = Math.max(1, Math.floor(fixed?.steps ?? input.steps));
  const mode = input.mode ?? 'generate';
  const refCount = Math.max(0, Math.floor(input.preciseRefCount ?? 0));
  const isOpus = input.isOpus === true;

  if (mode === 'augment') {
    const isBgRemoval = input.augmentType === 'bg-removal';
    const smallEnough = pixels <= OPUS_FREE_MAX_PIXELS;
    // 官方 Director Tools 在 Opus 小分辨率下除 bg-removal 外多数免费，bg-removal 需消耗较多点数
    if (isOpus && smallEnough && !isBgRemoval) {
      return { perImage: 0, total: 0, opusFree: true, label: 'Opus 免费' };
    }
    const base = Math.max(2, Math.ceil((pixels / OPUS_FREE_MAX_PIXELS) * (isBgRemoval ? 20 : 12)));
    const total = base * batch;
    return { perImage: base, total, opusFree: false, label: `约 ${total} 点` };
  }

  const inOpusFreeBounds = pixels <= OPUS_FREE_MAX_PIXELS && steps <= OPUS_FREE_MAX_STEPS;

  // 计算基础生图成本（未计精准参考）
  let baseCost = 0;
  if (isOpus && inOpusFreeBounds) {
    baseCost = 0;
  } else {
    // 贴近官方 V4.5 / V5 的线性像素 × 步数近似曲线（1024×1024 @ 28步 ≈ 17~20 点；Medium 约省 40%）
    const areaFactor = pixels / OPUS_FREE_MAX_PIXELS;
    const stepFactor = steps / 28;
    const modelScale = fixed ? 11 : isNai5(input.model) ? 20 : 17;
    let raw = Math.max(2, Math.ceil(areaFactor * stepFactor * modelScale));
    if (mode === 'img2img' || mode === 'infill') {
      const str = Math.min(1, Math.max(0.05, input.strength ?? 0.7));
      raw = Math.max(2, Math.ceil(raw * str));
    }
    baseCost = raw;
  }

  const refCost = refCount * PRECISE_REF_COST_PER_IMAGE;
  const perImage = baseCost + refCost;
  const total = perImage * batch;
  const opusFree = isOpus && total === 0;

  return {
    perImage,
    total,
    opusFree,
    label: opusFree ? 'Opus 免费' : `约 ${total} 点`,
  };
}
