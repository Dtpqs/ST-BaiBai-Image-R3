/**
 * NAI 官号订阅与 Anlas 余额全局响应式缓存。
 * 按接入点 id + url + key 指纹缓存，第三方站无接口时静默记录 unsupported 不重复打扰。
 */

import { fetchNaiSubscription, type NaiSubscriptionInfo } from '@/backends/naiAnlas';
import type { NaiEndpoint } from '@/state/settings';
import { reactive } from 'vue';

interface QuotaEntry {
  fingerprint: string;
  info: NaiSubscriptionInfo | null;
  unsupported: boolean;
  loading: boolean;
  lastAttemptAt: number;
}

const MIN_REFRESH_GAP_MS = 15_000;
/** 失败后的自动重试冷却（60 秒）：避免手机端刚进页短暂网络抖动就把额度永久封杀，同时不频繁打扰无此接口的第三方站。 */
const FAIL_RETRY_GAP_MS = 60_000;
const cache = reactive<Record<string, QuotaEntry>>({});

function endpointFingerprint(ep: Pick<NaiEndpoint, 'url' | 'key'>): string {
  const k = ep.key.trim();
  const tail = k.length > 8 ? `${k.slice(0, 4)}..${k.slice(-4)}:${k.length}` : String(k.length);
  return `${ep.url.trim()}|${tail}`;
}

export function getNaiQuotaSnapshot(ep: Pick<NaiEndpoint, 'id' | 'url' | 'key'> | null | undefined): {
  info: NaiSubscriptionInfo | null;
  loading: boolean;
  unsupported: boolean;
} {
  if (!ep || !ep.id || !ep.key.trim()) {
    return { info: null, loading: false, unsupported: true };
  }
  const fp = endpointFingerprint(ep);
  const entry = cache[ep.id];
  if (!entry || entry.fingerprint !== fp) {
    return { info: null, loading: false, unsupported: false };
  }
  return {
    info: entry.info,
    loading: entry.loading,
    unsupported: entry.unsupported,
  };
}

/**
 * 刷新指定接入点的官号余额；force=false 时 15 秒内节流且对已知第三方站静默跳过。
 */
export async function refreshNaiQuota(
  ep: Pick<NaiEndpoint, 'id' | 'url' | 'key'> | null | undefined,
  opts: { force?: boolean } = {},
): Promise<NaiSubscriptionInfo | null> {
  if (!ep || !ep.id || !ep.key.trim() || !ep.url.trim()) return null;
  const fp = endpointFingerprint(ep);
  let entry = cache[ep.id];
  if (!entry || entry.fingerprint !== fp) {
    entry = reactive<QuotaEntry>({
      fingerprint: fp,
      info: null,
      unsupported: false,
      loading: false,
      lastAttemptAt: 0,
    });
    cache[ep.id] = entry;
  }

  const now = Date.now();
  if (entry.loading) return entry.info;
  if (!opts.force) {
    if (entry.unsupported && now - entry.lastAttemptAt < FAIL_RETRY_GAP_MS) return null;
    if (!entry.unsupported && now - entry.lastAttemptAt < MIN_REFRESH_GAP_MS) return entry.info;
  }

  entry.loading = true;
  entry.lastAttemptAt = now;
  try {
    const info = await fetchNaiSubscription({ url: ep.url, key: ep.key });
    if (cache[ep.id]?.fingerprint === fp) {
      entry.info = info;
      entry.unsupported = info === null;
    }
    return info;
  } finally {
    if (cache[ep.id]?.fingerprint === fp) {
      entry.loading = false;
    }
  }
}
