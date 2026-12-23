<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import { getNaiQuotaSnapshot, refreshNaiQuota } from '@/state/naiQuota';
import type { NaiEndpoint } from '@/state/settings';
import { computed, onMounted, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    endpoint: Pick<NaiEndpoint, 'id' | 'url' | 'key'> | null | undefined;
    /** 紧凑模式（窄屏/顶栏只显点数字，省略档位名） */
    compact?: boolean;
  }>(),
  { compact: false },
);

const snap = computed(() => getNaiQuotaSnapshot(props.endpoint));

const tooltip = computed(() => {
  const info = snap.value.info;
  if (!info) return '点击刷新官号额度';
  const exp = info.expiresAtMs
    ? ` · 到期 ${new Date(info.expiresAtMs).toLocaleDateString()}`
    : '';
  const lines = [
    `${info.tierName}${info.active ? '' : '(未激活)'}${exp}`,
    `点数余额：${info.totalAnlas.toLocaleString()}（月度 ${info.fixedAnlas.toLocaleString()} + 永久 ${info.purchasedAnlas.toLocaleString()}）`,
  ];
  if (info.v5Percent !== null) {
    const extra = info.v5PurchasedPercent > 0 ? ` + 额外 ${info.v5PurchasedPercent}%` : '';
    const neg = info.v5IsNegative ? '（已耗尽，改扣点数）' : '';
    const nextMin = info.v5TimeUntilNextSec > 0 ? ` · 约 ${Math.ceil(info.v5TimeUntilNextSec / 60)} 分钟回充 +1%` : '';
    lines.push(`V5 额度：${info.v5Percent}%${extra}${neg}${nextMin}`);
  }
  lines.push('点击手动刷新');
  return lines.join('\n');
});

const formattedTotal = computed(() => {
  const info = snap.value.info;
  return info ? info.totalAnlas.toLocaleString() : '';
});

const v5PercentText = computed(() => {
  const info = snap.value.info;
  if (!info || info.v5Percent === null) return '';
  const totalPct = Math.round((info.v5Percent + info.v5PurchasedPercent) * 10) / 10;
  return `${totalPct}%`;
});

function triggerRefresh(force = false) {
  if (!props.endpoint?.key?.trim()) return;
  void refreshNaiQuota(props.endpoint, { force });
}

onMounted(() => triggerRefresh(false));

watch(
  () => [props.endpoint?.id, props.endpoint?.url, props.endpoint?.key],
  () => triggerRefresh(false),
);
</script>

<template>
  <button
    v-if="snap.info"
    class="bbi-quota-badge"
    :class="{ 'is-loading': snap.loading, 'is-compact': compact }"
    type="button"
    :title="tooltip"
    @click.stop="triggerRefresh(true)"
  >
    <Icon name="sparkles" :size="12" class="bbi-quota-icon" />
    <span v-if="!compact" class="bbi-quota-tier">{{ snap.info.tierName }}</span>
    <span class="bbi-quota-num">{{ formattedTotal }}</span>
    <span v-if="v5PercentText" class="bbi-quota-v5">
      {{ compact ? v5PercentText : `V5 ${v5PercentText}` }}
    </span>
  </button>
</template>

<style scoped>
.bbi-quota-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    color var(--bbi-dur) var(--bbi-ease);
}

.bbi-quota-badge:hover {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.bbi-quota-badge.is-loading {
  opacity: 0.65;
}

.bbi-quota-icon {
  color: var(--bbi-accent);
  flex: 0 0 auto;
}

.bbi-quota-tier {
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-quota-num {
  font-variant-numeric: tabular-nums;
}

.bbi-quota-v5 {
  padding-left: 5px;
  margin-left: 1px;
  border-left: 1px solid var(--bbi-line-strong);
  color: var(--bbi-accent);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.bbi-quota-badge.is-compact {
  padding: 2px 7px;
  font-size: 11px;
}
</style>
