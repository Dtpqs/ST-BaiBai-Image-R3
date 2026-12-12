<script setup lang="ts">
import {
  buildShadowSafetyCss,
  renderSafeThemeTemplate,
  sanitizeThemeCss,
  sanitizeThemeHtml,
} from '@/state/appearanceSanitizer';
import type { AppearanceSlot } from '@/state/appearanceThemes';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

/**
 * 自定义美化主题包安全沙箱渲染器。
 *
 * 每一块自定义皮肤（队列浮条 / 楼层折叠条 / 盲盒外观）都在自己独立的 open ShadowRoot
 * 中渲染：
 * - CSS 彻底局部隔离，零污染柏宝绘与酒馆宿主样式；
 * - HTML 经严格白名单清洗，零脚本、零事件属性、零非法外链协议；
 * - 宿主级防爆尺寸边界（buildShadowSafetyCss）锁死最大宽高与 position:fixed；
 * - 仅在最终 HTML 变更时才更新 DOM，切换 data-phase / data-busy 属性绝不打断 CSS 动画。
 */
const props = defineProps<{
  slot: AppearanceSlot;
  html: string;
  css: string;
  tokens: Record<string, string | number | undefined | null>;
  stateAttrs?: Record<string, string>;
}>();

const hostEl = ref<HTMLElement | null>(null);
let shadow: ShadowRoot | null = null;
let styleEl: HTMLStyleElement | null = null;
let rootEl: HTMLDivElement | null = null;
let lastRenderedHtml = '';
let lastRenderedCss = '';

function syncStyle(): void {
  if (!styleEl) return;
  const nextCss = `${buildShadowSafetyCss(props.slot)}\n${sanitizeThemeCss(props.css)}`;
  if (nextCss !== lastRenderedCss) {
    styleEl.textContent = nextCss;
    lastRenderedCss = nextCss;
  }
}

function syncContent(): void {
  if (!rootEl) return;
  const cleanTemplate = sanitizeThemeHtml(props.html);
  const rendered = renderSafeThemeTemplate(cleanTemplate, props.tokens);
  if (rendered !== lastRenderedHtml) {
    rootEl.innerHTML = rendered;
    lastRenderedHtml = rendered;
  }
}

function syncStateAttrs(): void {
  if (!rootEl) return;
  const attrs = props.stateAttrs ?? {};
  // 清理旧的自定义 data-* 状态键
  for (const attr of Array.from(rootEl.attributes)) {
    if (attr.name.startsWith('data-') && !(attr.name in attrs)) {
      rootEl.removeAttribute(attr.name);
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (!k.startsWith('data-')) continue;
    if (rootEl.getAttribute(k) !== v) {
      rootEl.setAttribute(k, v);
    }
  }
}

onMounted(() => {
  const host = hostEl.value;
  if (!host) return;
  shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.textContent = '';

  styleEl = document.createElement('style');
  rootEl = document.createElement('div');
  rootEl.className = 'bbi-ct-root';
  shadow.appendChild(styleEl);
  shadow.appendChild(rootEl);

  syncStyle();
  syncContent();
  syncStateAttrs();
});

watch(
  () => [props.slot, props.css] as const,
  () => syncStyle(),
);

watch(
  () => [props.html, props.tokens] as const,
  () => syncContent(),
  { deep: true },
);

watch(
  () => props.stateAttrs,
  () => syncStateAttrs(),
  { deep: true },
);

onBeforeUnmount(() => {
  shadow = null;
  styleEl = null;
  rootEl = null;
  lastRenderedHtml = '';
  lastRenderedCss = '';
});
</script>

<template>
  <span ref="hostEl" class="bbi-custom-theme-host" />
</template>

<style scoped>
.bbi-custom-theme-host {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
</style>
