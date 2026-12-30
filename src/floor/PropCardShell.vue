<script setup lang="ts">
import { computed } from 'vue';

import {
  PROP_MOUNT_CAPABLE_SKINS,
  resolvePropCardStyle,
  type PropCardMeta,
  type PropCardSkin,
} from '@/autoTag/immersiveDirector';
import type { Orientation } from '@/backends/size';

/**
 * 剧情道具卡高定外壳组件：
 * - 新版 40 套四大时代专属实体外壳（prop.skin）：每时代 10 套独有物理媒介，跨时代零换皮，
 *   基础纸品/相纸款支持乐高边角附件（胶带/图钉/回形针）与底色微调，器物款支持高定色系池；
 * - 存量老卡 / 自由乐高模式（无 prop.skin）：100% 保留原有 5 版式 × 9 材质 × 10 装帧边饰 × 4 印章渲染；
 * - 默认插槽承接 Card.vue 完整的 .bbi-figure__stage，全部装饰设 pointer-events: none，
 *   巴洛克拱门与扇面博古插屏自动将悬浮菜单避让到安全区，零裁切零遮挡。
 */
const props = defineProps<{
  prop: PropCardMeta;
  /** 为 true 时临时「脱壳」仅透传内部图片舞台，不卸载内部 <img>，一键秒切。 */
  bare?: boolean;
  /** 卡内图片构图方向：landscape 时自动舒展宽卡，拱门自动转柔和宽拱，分栏自动切换上下防空洞。 */
  orientation?: Orientation;
}>();

const styleSpec = computed(() => resolvePropCardStyle(props.prop));
const skin = computed<PropCardSkin | undefined>(() => styleSpec.value.skin);
const isLandscapeCard = computed(() => props.orientation === 'landscape');

/* ============ 旧乐高引擎计算属性（无 skin 时 100% 保持原样） ============ */
const isEffectiveSplit = computed(
  () => styleSpec.value.layout === 'split' && props.orientation !== 'landscape',
);
const isCompactTicket = computed(
  () =>
    styleSpec.value.layout === 'record' &&
    (styleSpec.value.edge === 'serrated' || styleSpec.value.edge === 'notched'),
);
const isMediaFirstFrame = computed(
  () => styleSpec.value.layout === 'frame' && styleSpec.value.edge !== 'bezel',
);
const hasRowsAndBody = computed(() => Boolean(props.prop.rows?.length && props.prop.body));
const isMultiColSquareStamp = computed(
  () => styleSpec.value.stampStyle === 'square' && [...(props.prop.stamp ?? '')].length >= 4,
);
const squareStampCols = computed<string[][]>(() => {
  if (!isMultiColSquareStamp.value || !props.prop.stamp) return [];
  const chars = [...props.prop.stamp].slice(0, 6);
  const splitAt = Math.ceil(chars.length / 2);
  return [chars.slice(0, splitAt), chars.slice(splitAt)];
});

const hasTopHeader = computed(() => {
  if (isMediaFirstFrame.value) return false;
  if (styleSpec.value.layout === 'frame') {
    return Boolean(props.prop.title || props.prop.meta || styleSpec.value.edge === 'bezel');
  }
  return Boolean(props.prop.title || (styleSpec.value.layout === 'terminal' && props.prop.meta));
});

const hasBottomCaptionHeader = computed(
  () => isMediaFirstFrame.value && Boolean(props.prop.title || props.prop.meta),
);

const showFooterMeta = computed(() => {
  if (!props.prop.meta) return false;
  if (styleSpec.value.edge === 'punched') return false;
  if (styleSpec.value.layout === 'terminal' || styleSpec.value.layout === 'frame') return false;
  if (styleSpec.value.layout === 'record' && props.prop.title) return false;
  return true;
});

const showTopMetaInRecord = computed(
  () =>
    styleSpec.value.layout === 'record' &&
    Boolean(props.prop.meta) &&
    styleSpec.value.edge !== 'punched',
);

const folderTabText = computed(() => {
  if (props.prop.meta) return props.prop.meta;
  if (props.prop.title) return props.prop.title.slice(0, 18);
  return 'ARCHIVE';
});

/** 根据编号确定性生成条形码竖条宽度，避免每张卡条码一模一样。 */
const barcodeBars = computed<number[]>(() => {
  const code = styleSpec.value.barcode;
  if (!code) return [];
  const widths: number[] = [];
  let seed = 2166136261;
  for (let i = 0; i < code.length; i++) {
    seed ^= code.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  for (let i = 0; i < 34; i++) {
    seed = Math.imul(seed ^ (i + 17), 1664525) + 1013904223;
    const pick = Math.abs(seed >>> 0) % 4;
    widths.push(pick === 0 ? 3 : pick === 1 ? 2 : 1);
  }
  return widths;
});

const hasFooter = computed(() =>
  Boolean(showFooterMeta.value || barcodeBars.value.length || props.prop.stamp),
);
const isStampOnlyFooter = computed(() =>
  Boolean(props.prop.stamp && !showFooterMeta.value && !barcodeBars.value.length),
);
const hasBarcodeAndStamp = computed(() => Boolean(props.prop.stamp && barcodeBars.value.length));
const hasDetailsBlock = computed(() => {
  if (isEffectiveSplit.value) return Boolean(props.prop.rows?.length);
  return Boolean(
    hasBottomCaptionHeader.value || (props.prop.rows && props.prop.rows.length) || props.prop.body,
  );
});

/* ============ 新版 40 套专属皮肤辅助计算 ============ */
const skinMount = computed(() => {
  if (!skin.value) return 'none';
  if (!PROP_MOUNT_CAPABLE_SKINS.has(skin.value)) return 'none';
  return styleSpec.value.mount;
});

const skinIsSplitSide = computed(() => {
  if (!skin.value || isLandscapeCard.value) return false;
  return skin.value === 'a_jade' || skin.value === 's_badge' || skin.value === 'f_news';
});

const skinIsTicket = computed(() => skin.value === 'm_ticket');

const skinIsWideCapable = computed(() => {
  if (!skin.value) return false;
  return (
    skin.value === 'f_arch' ||
    skin.value === 'a_lantern' ||
    skin.value === 'm_acrylic' ||
    skin.value === 'f_tarot' ||
    skin.value === 'm_magazine'
  );
});

/** 皮肤自带专属顶栏（不在下方重复渲染标题）。 */
const SKIN_TOP_HEADER_SET = new Set<PropCardSkin>([
  'm_phone',
  'm_binder',
  'm_receipt',
  'm_ticket',
  'm_magazine',
  'm_window',
  'a_zouzhe',
  'a_jade',
  'a_book',
  'a_letter',
  'f_envelope',
  'f_tarot',
  'f_velvet',
  'f_brass',
  'f_news',
  'f_bounty',
  's_hud',
  's_blueprint',
  's_chip',
  's_crt',
  's_lab',
  's_badge',
  's_hazard',
  's_neon',
  's_bio',
]);

const skinUsesTopHeader = computed(() => Boolean(skin.value && SKIN_TOP_HEADER_SET.has(skin.value)));

/** 皮肤自带专属底部视觉组件（宫灯/博古扇屏/青花/炼金/CRT/芯片/生物舱/警戒箱/黑胶）。 */
const skinAvatarChar = computed(() => {
  const t = (props.prop.title || '友').trim();
  return [...t][0] || '友';
});

const ticketStubPrimary = computed(() => {
  if (props.prop.rows?.length) {
    const hl = typeof props.prop.highlight === 'number' ? props.prop.rows[props.prop.highlight] : props.prop.rows[0];
    return hl ?? props.prop.rows[0];
  }
  return null;
});

const skinHasExtraRows = computed(() => {
  if (!props.prop.rows?.length) return false;
  if (skinIsTicket.value && props.prop.rows.length <= 1) return false;
  return true;
});

const bambooSideLabel = computed(() => {
  const raw = (props.prop.title || '太史简录').replace(/\s+/g, '');
  return [...raw].slice(0, 6).join('');
});

const fanPoemLabel = computed(() => {
  const raw = (props.prop.meta || props.prop.title || '清风入怀').trim();
  const short = raw.split(/[·\s/—-]+/)[0] || raw;
  return [...short].slice(0, 6).join('');
});
</script>

<template>
  <!-- 脱壳态：零样式透传原图舞台 -->
  <div v-if="props.bare" class="bbi-prop-bare">
    <div class="bbi-prop-bare__inner">
      <div class="bbi-prop-bare__content">
        <div class="bbi-prop-bare__media">
          <slot />
        </div>
      </div>
    </div>
  </div>

  <!-- ============ 新版：40 套四大时代专属实体外壳 + 乐高配件微变 ============ -->
  <div
    v-else-if="skin"
    :class="[
      'bbi-ps-wrap',
      `bbi-ps-wrap--${skin}`,
      {
        'bbi-ps-wrap--landscape': isLandscapeCard,
        'bbi-ps-wrap--wide-override': skinIsWideCapable && isLandscapeCard,
      },
    ]"
    :style="{ '--bbi-prop-accent': styleSpec.accent }"
  >
    <!-- 黑胶唱片右侧半露实体唱盘 -->
    <div v-if="skin === 'm_vinyl'" class="bbi-ps-vinyl-disc" aria-hidden="true" />

    <!-- 古玉腰牌顶部朱红丝绦穿绳 -->
    <div v-if="skin === 'a_jade'" class="bbi-ps-jade-cord" aria-hidden="true" />

    <!-- 亚克力谷子挂件顶部银色金属圆扣与珠链挂环 -->
    <svg
      v-if="skin === 'm_acrylic'"
      class="bbi-ps-acrylic-clasp"
      viewBox="0 0 80 34"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="40" cy="11" r="8.5" stroke="#cbd5e1" stroke-width="2.6" />
      <circle cx="40" cy="11" r="8.5" stroke="#ffffff" stroke-width="1" stroke-dasharray="10 18" opacity="0.9" />
      <rect x="37" y="18" width="6" height="12" rx="3" fill="#e2e8f0" stroke="#64748b" stroke-width="1.2" />
      <circle cx="40" cy="29" r="3" fill="#f8fafc" stroke="#64748b" stroke-width="1.2" />
    </svg>

    <!-- 宫灯顶部紫檀描金飞檐翘角 SVG -->
    <svg
      v-if="skin === 'a_lantern'"
      class="bbi-ps-lantern-roof"
      viewBox="0 0 360 54"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="180" cy="9" r="5.5" stroke="#e8c374" stroke-width="2.2" fill="none" />
      <path d="M172 20 Q180 12 188 20 Z" fill="#e8c374" />
      <path
        d="M180 18 Q106 27 10 42 Q26 49 48 48 L312 48 Q334 49 350 42 Q254 27 180 18 Z"
        fill="#472716"
        stroke="#c59750"
        stroke-width="1.4"
      />
      <path d="M180 19 Q114 31 24 44" stroke="#e4be72" stroke-width="1.1" opacity="0.8" />
      <path d="M180 19 Q246 31 336 44" stroke="#e4be72" stroke-width="1.1" opacity="0.8" />
      <rect x="20" y="47" width="320" height="6" rx="2" fill="#2c170d" stroke="#b98a42" stroke-width="1" />
      <circle cx="18" cy="46" r="2.6" fill="#e8c374" />
      <circle cx="342" cy="46" r="2.6" fill="#e8c374" />
    </svg>

    <!-- 主体卡壳 -->
    <div
      :class="[
        'bbi-ps',
        `bbi-ps--${skin}`,
        {
          'bbi-ps--wide': isLandscapeCard,
          'bbi-ps--split-active': skinIsSplitSide,
        },
      ]"
      :data-tone="styleSpec.tone"
      :data-mount="skinMount"
    >
      <!-- 乐高边角附件（仅基础纸品/相纸款生效，古风绝不渲染） -->
      <template v-if="skinMount === 'tape'">
        <span class="bbi-ps-mount-tape bbi-ps-mount-tape--l" aria-hidden="true" />
        <span class="bbi-ps-mount-tape bbi-ps-mount-tape--r" aria-hidden="true" />
      </template>
      <span v-else-if="skinMount === 'pin' && skin !== 'f_bounty'" class="bbi-ps-mount-pin" aria-hidden="true" />
      <span v-else-if="skinMount === 'clip'" class="bbi-ps-mount-clip" aria-hidden="true" />

      <!-- 各专属外壳物理结构装饰（全 pointer-events: none） -->
      <template v-if="skin === 'm_acrylic'">
        <span class="bbi-ps-acrylic-hole" aria-hidden="true" />
        <span class="bbi-ps-acrylic-spark bbi-ps-acrylic-spark--l" aria-hidden="true">✦</span>
        <span class="bbi-ps-acrylic-spark bbi-ps-acrylic-spark--r" aria-hidden="true">✦</span>
      </template>
      <div v-if="skin === 'm_binder'" class="bbi-ps-binder-rings" aria-hidden="true">
        <span /><span /><span /><span /><span />
      </div>
      <template v-if="skin === 'm_film'">
        <span class="bbi-ps-film-perf bbi-ps-film-perf--t" aria-hidden="true" />
        <span class="bbi-ps-film-perf bbi-ps-film-perf--b" aria-hidden="true" />
      </template>
      <template v-if="skin === 'a_jade'">
        <span class="bbi-ps-jade-carve" aria-hidden="true" />
        <span class="bbi-ps-jade-corner bbi-ps-jade-corner--tl" aria-hidden="true" />
        <span class="bbi-ps-jade-corner bbi-ps-jade-corner--tr" aria-hidden="true" />
        <span class="bbi-ps-jade-corner bbi-ps-jade-corner--bl" aria-hidden="true" />
        <span class="bbi-ps-jade-corner bbi-ps-jade-corner--br" aria-hidden="true" />
      </template>
      <template v-if="skin === 'a_scroll'">
        <span class="bbi-ps-scroll-rod bbi-ps-scroll-rod--t" aria-hidden="true" />
        <span class="bbi-ps-scroll-rod bbi-ps-scroll-rod--b" aria-hidden="true" />
      </template>
      <div v-if="skin === 'a_book'" class="bbi-ps-book-rail" aria-hidden="true">
        <span /><span /><span /><span />
      </div>
      <template v-if="skin === 'f_envelope'">
        <span class="bbi-ps-env-flap" aria-hidden="true" />
        <span class="bbi-ps-env-wax" aria-hidden="true">⚜</span>
      </template>
      <template v-if="skin === 'f_brass'">
        <span class="bbi-ps-rivet bbi-ps-rivet--tl" aria-hidden="true" />
        <span class="bbi-ps-rivet bbi-ps-rivet--tr" aria-hidden="true" />
        <span class="bbi-ps-rivet bbi-ps-rivet--bl" aria-hidden="true" />
        <span class="bbi-ps-rivet bbi-ps-rivet--br" aria-hidden="true" />
      </template>
      <template v-if="skin === 'f_bounty'">
        <span class="bbi-ps-nail bbi-ps-nail--l" aria-hidden="true" />
        <span class="bbi-ps-nail bbi-ps-nail--r" aria-hidden="true" />
      </template>
      <span v-if="skin === 's_badge'" class="bbi-ps-badge-slot" aria-hidden="true" />
      <div v-if="skin === 's_hazard'" class="bbi-ps-hazard-stripe" aria-hidden="true" />
      <span v-if="skin === 's_md'" class="bbi-ps-md-shutter" aria-hidden="true" />
      <span v-if="skin === 's_md'" class="bbi-ps-md-grip" aria-hidden="true" />
      <span v-if="skin === 's_bio'" class="bbi-ps-bio-cap" aria-hidden="true" />
      <div v-if="skin === 's_lab'" class="bbi-ps-lab-strip" aria-hidden="true" />

      <!-- 青花缠枝莲瓷板画顶部盛开宝相莲 SVG -->
      <svg
        v-if="skin === 'a_porcelain'"
        class="bbi-ps-porcelain-crown"
        viewBox="0 0 360 36"
        fill="none"
        aria-hidden="true"
      >
        <path d="M18 22 C44 6, 72 30, 102 18 C122 10, 140 16, 158 18" stroke="currentColor" stroke-width="1.6" fill="none" />
        <path d="M342 22 C316 6, 288 30, 258 18 C238 10, 220 16, 202 18" stroke="currentColor" stroke-width="1.6" fill="none" />
        <path d="M46 15 C38 6, 56 3, 60 14 C53 16, 48 16, 46 15 Z" fill="currentColor" opacity="0.72" />
        <path d="M74 22 C80 32, 95 29, 92 20 C85 19, 78 20, 74 22 Z" fill="currentColor" opacity="0.88" />
        <path d="M116 14 C112 5, 129 4, 132 14 C124 16, 119 15, 116 14 Z" fill="currentColor" opacity="0.62" />
        <circle cx="30" cy="20" r="3" fill="currentColor" /><circle cx="102" cy="18" r="2.5" fill="currentColor" opacity="0.8" />
        <path d="M314 15 C322 6, 304 3, 300 14 C307 16, 312 16, 314 15 Z" fill="currentColor" opacity="0.72" />
        <path d="M286 22 C280 32, 265 29, 268 20 C275 19, 282 20, 286 22 Z" fill="currentColor" opacity="0.88" />
        <path d="M244 14 C248 5, 231 4, 228 14 C236 16, 241 15, 244 14 Z" fill="currentColor" opacity="0.62" />
        <circle cx="330" cy="20" r="3" fill="currentColor" /><circle cx="258" cy="18" r="2.5" fill="currentColor" opacity="0.8" />
        <path d="M180 4 C186 10, 187 17, 180 22 C173 17, 174 10, 180 4 Z" fill="currentColor" />
        <path d="M180 22 C168 18, 162 11, 168 7 C174 9, 178 15, 180 22 Z" fill="currentColor" opacity="0.8" />
        <path d="M180 22 C192 18, 198 11, 192 7 C186 9, 182 15, 180 22 Z" fill="currentColor" opacity="0.8" />
        <path d="M180 24 C165 25, 156 20, 160 14 C167 15, 174 19, 180 24 Z" fill="currentColor" opacity="0.58" />
        <path d="M180 24 C195 25, 204 20, 200 14 C193 15, 186 19, 180 24 Z" fill="currentColor" opacity="0.58" />
        <ellipse cx="180" cy="22" rx="6" ry="3.5" fill="#f5f9fe" stroke="currentColor" stroke-width="1.3" />
        <circle cx="180" cy="22" r="2" fill="currentColor" />
        <line x1="6" y1="33" x2="354" y2="33" stroke="currentColor" stroke-width="1.1" />
      </svg>

      <!-- 炼金星象魔导手稿顶部黄道星盘与圣日 SVG -->
      <svg
        v-if="skin === 'f_alchemy'"
        class="bbi-ps-alchemy-astrolabe"
        viewBox="0 0 350 54"
        fill="none"
        aria-hidden="true"
      >
        <path d="M26 50 A152 152 0 0 1 324 50" stroke="#c9a252" stroke-width="1" opacity="0.55" fill="none" />
        <path d="M52 50 A124 124 0 0 1 298 50" stroke="#d9b466" stroke-width="1.2" stroke-dasharray="3 4" opacity="0.7" fill="none" />
        <line x1="10" y1="50" x2="340" y2="50" stroke="#c9a252" stroke-width="0.9" opacity="0.6" />
        <g stroke="#e6c474" stroke-linecap="round">
          <line x1="175" y1="4" x2="175" y2="14" stroke-width="1.4" />
          <line x1="175" y1="40" x2="175" y2="48" stroke-width="1.2" />
          <line x1="150" y1="27" x2="160" y2="27" stroke-width="1.4" />
          <line x1="190" y1="27" x2="200" y2="27" stroke-width="1.4" />
          <line x1="158" y1="10" x2="164" y2="16" stroke-width="1.1" />
          <line x1="192" y1="10" x2="186" y2="16" stroke-width="1.1" />
          <line x1="158" y1="43" x2="164" y2="37" stroke-width="1.1" />
          <line x1="192" y1="43" x2="186" y2="37" stroke-width="1.1" />
        </g>
        <circle cx="175" cy="27" r="11.5" stroke="#e6c474" stroke-width="1.3" fill="#10221e" />
        <circle cx="175" cy="27" r="7" fill="#e6c474" />
        <circle cx="175" cy="27" r="2.8" fill="#10221e" />
        <path d="M98 21 A10 10 0 1 0 98 39 A7 10 0 1 1 98 21 Z" fill="#e8cb80" />
        <path d="M252 21 A10 10 0 1 1 252 39 A7 10 0 1 0 252 21 Z" fill="#e8cb80" />
        <polyline points="22,35 44,23 62,33 80,27" stroke="#c9a252" stroke-width="0.8" opacity="0.7" />
        <circle cx="22" cy="35" r="2" fill="#f3dca0" /><circle cx="44" cy="23" r="2.1" fill="#f3dca0" /><circle cx="62" cy="33" r="1.7" fill="#f3dca0" /><circle cx="80" cy="27" r="1.7" fill="#f3dca0" />
        <polyline points="328,35 306,23 288,33 270,27" stroke="#c9a252" stroke-width="0.8" opacity="0.7" />
        <circle cx="328" cy="35" r="2" fill="#f3dca0" /><circle cx="306" cy="23" r="2.1" fill="#f3dca0" /><circle cx="288" cy="33" r="1.7" fill="#f3dca0" /><circle cx="270" cy="27" r="1.7" fill="#f3dca0" />
        <path d="M126 13 L128 19 L134 21 L128 23 L126 29 L124 23 L118 21 L124 19 Z" fill="#e6c474" />
        <path d="M224 13 L226 19 L232 21 L226 23 L224 29 L222 23 L216 21 L222 19 Z" fill="#e6c474" />
      </svg>

      <!-- ====== 各皮肤顶部抬头 / 状态栏 ====== -->
      <div v-if="skin === 'm_phone'" class="bbi-ps-phone-top">
        <div class="bbi-ps-phone-bar">
          <span>{{ props.prop.meta ? props.prop.meta.slice(0, 12) : '21:48' }}</span>
          <span class="bbi-ps-phone-notch" aria-hidden="true" />
          <span>5G · 92%</span>
        </div>
        <div class="bbi-ps-phone-user">
          <span class="bbi-ps-phone-ava">{{ skinAvatarChar }}</span>
          <div class="bbi-ps-phone-uinfo">
            <div class="bbi-ps-phone-uname">{{ props.prop.title || '好友动态' }}</div>
            <div v-if="props.prop.meta" class="bbi-ps-phone-umeta">{{ props.prop.meta }}</div>
          </div>
        </div>
        <div v-if="props.prop.body" class="bbi-ps-phone-bubble">{{ props.prop.body }}</div>
      </div>

      <div v-else-if="skin === 'm_window'" class="bbi-ps-win-bar">
        <span class="bbi-ps-win-dots" aria-hidden="true"><i /><i /><i /></span>
        <span class="bbi-ps-win-url">{{ props.prop.title || 'IMG_ARCHIVE.JPG' }}</span>
        <span class="bbi-ps-win-exp" aria-hidden="true">⤢</span>
      </div>

      <div v-else-if="skin === 'm_magazine'" class="bbi-ps-mag-top">
        <div class="bbi-ps-mag-mast">
          <span class="bbi-ps-mag-brand">CITY VOGUE</span>
          <span class="bbi-ps-mag-issue">{{ props.prop.meta || 'VOL.12' }}</span>
        </div>
        <div class="bbi-ps-mag-pills">
          <span class="bbi-ps-mag-pill">EXCLUSIVE</span>
          <span class="bbi-ps-mag-subtag">{{ props.prop.title || '城市画报特辑' }}</span>
        </div>
      </div>

      <div v-else-if="skin === 's_hud'" class="bbi-ps-hud-bar">
        <span class="bbi-ps-hud-rec"><i />REC · {{ props.prop.title || 'OPTIC-04' }}</span>
        <span v-if="props.prop.meta">{{ props.prop.meta }}</span>
      </div>

      <div v-else-if="skin === 's_neon'" class="bbi-ps-neon-head">
        <span class="bbi-ps-neon-logo">{{ props.prop.title || 'NIGHT CITY // CH-09' }}</span>
        <span class="bbi-ps-neon-tag">LIVE 24H</span>
      </div>

      <div v-else-if="skin === 's_hazard'" class="bbi-ps-hazard-head">
        <div class="bbi-ps-hazard-titles">
          <div v-if="props.prop.meta" class="bbi-ps-hazard-code">{{ props.prop.meta }}</div>
          <div v-if="props.prop.title" class="bbi-ps-hazard-title">{{ props.prop.title }}</div>
        </div>
        <span class="bbi-ps-hazard-stamp">{{ props.prop.stamp || 'CLASSIFIED' }}</span>
      </div>

      <div v-else-if="skin === 'f_news'" class="bbi-ps-news-mast">
        {{ props.prop.title || 'THE CHRONICLE' }}
      </div>

      <div v-else-if="skin === 'f_bounty'" class="bbi-ps-bounty-head">
        {{ props.prop.title || 'GUILD QUEST' }}
      </div>

      <div v-else-if="skin === 'f_tarot'" class="bbi-ps-tarot-num">
        ✦ {{ props.prop.meta || 'XVII' }} ✦
      </div>

      <div v-else-if="skin === 'f_velvet'" class="bbi-ps-velvet-head">
        <div class="bbi-ps-velvet-sub">{{ props.prop.meta || 'INVITATION · ROYAL BOX' }}</div>
        <div v-if="props.prop.title" class="bbi-ps-velvet-title">{{ props.prop.title }}</div>
      </div>

      <div v-else-if="skin === 'a_jade'" class="bbi-ps-jade-cloud">
        ❖ {{ props.prop.meta || '如 意 玉 牌' }} ❖
      </div>

      <div v-else-if="skin === 'm_receipt'" class="bbi-ps-rec-head">
        <div v-if="props.prop.title" class="bbi-ps-rec-title">{{ props.prop.title }}</div>
        <div v-if="props.prop.meta" class="bbi-ps-rec-meta">{{ props.prop.meta }}</div>
      </div>

      <div v-else-if="skin === 'm_binder' && props.prop.title" class="bbi-ps-binder-head">
        <span class="bbi-ps-binder-hl">{{ props.prop.title }}</span>
        <span v-if="props.prop.meta" class="bbi-ps-binder-meta">{{ props.prop.meta }}</span>
      </div>

      <div v-else-if="skin === 'a_zouzhe'" class="bbi-ps-zouzhe-head">
        <strong v-if="props.prop.title">{{ props.prop.title }}</strong>
        <span v-if="props.prop.meta">{{ props.prop.meta }}</span>
      </div>

      <div
        v-else-if="
          skinUsesTopHeader &&
          skin !== 's_crt' &&
          skin !== 's_badge' &&
          skin !== 'm_ticket' &&
          (props.prop.title || props.prop.meta)
        "
        class="bbi-ps-std-head"
      >
        <div v-if="props.prop.title" class="bbi-ps-std-title">{{ props.prop.title }}</div>
        <div v-if="props.prop.meta" class="bbi-ps-std-meta">{{ props.prop.meta }}</div>
      </div>

      <!-- ====== 中央主体区域（单一 <slot />，绝不重复挂载） ====== -->
      <div
        :class="[
          'bbi-ps-stage-wrap',
          {
            'bbi-ps-stage-wrap--bamboo': skin === 'a_bamboo',
            'bbi-ps-stage-wrap--bio': skin === 's_bio',
            'bbi-ps-stage-wrap--ticket': skinIsTicket,
            'bbi-ps-stage-wrap--split': skinIsSplitSide,
            'bbi-ps-stage-wrap--crt': skin === 's_crt',
          },
        ]"
      >
        <!-- 竹简左翼 + 双道编绳 -->
        <template v-if="skin === 'a_bamboo'">
          <span class="bbi-ps-bamboo-cord bbi-ps-bamboo-cord--t" aria-hidden="true" />
          <span class="bbi-ps-bamboo-cord bbi-ps-bamboo-cord--b" aria-hidden="true" />
          <div class="bbi-ps-bamboo-wing" aria-hidden="true">
            <span class="bbi-ps-bamboo-slat" /><span class="bbi-ps-bamboo-slat" />
          </div>
        </template>

        <!-- 生物培养舱左侧独立液位刻度标尺 -->
        <div v-if="skin === 's_bio'" class="bbi-ps-bio-scale" aria-hidden="true">
          <span>100</span><span>75</span><span>50</span><span>25</span><span>0mL</span>
        </div>

        <!-- 主画面承载盒（针对 CRT/票根/青花/炼金/扇面/拱门/HUD/竹简精调内框） -->
        <div class="bbi-ps-main-col">
          <!-- CRT 内屏抬头 -->
          <div v-if="skin === 's_crt'" class="bbi-ps-crt-head">
            <span>{{ props.prop.title || 'CH-03 // MONITOR' }}</span>
            <span>[{{ props.prop.meta || 'SIGNAL OK' }}]</span>
          </div>

          <!-- 票根左侧抬头 -->
          <div v-if="skinIsTicket && props.prop.title" class="bbi-ps-ticket-title">
            {{ props.prop.title }}
          </div>

          <!-- 画面外框（承接扇面折痕 / 青花云角 / 炼金四元素 / HUD 准星 / 拱门裁切） -->
          <div
            :class="[
              'bbi-ps-media-box',
              {
                'bbi-ps-media-box--arch': skin === 'f_arch',
                'bbi-ps-media-box--fan': skin === 'a_fanstand',
                'bbi-ps-media-box--porcelain': skin === 'a_porcelain',
                'bbi-ps-media-box--alchemy': skin === 'f_alchemy',
                'bbi-ps-media-box--hud': skin === 's_hud',
                'bbi-ps-media-box--lantern': skin === 'a_lantern',
              },
            ]"
          >
            <!-- 青花四角如意云头 SVG -->
            <template v-if="skin === 'a_porcelain'">
              <svg class="bbi-ps-pc-corner bbi-ps-pc-corner--tl" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M1 1 H20 Q12 3 10 10 Q3 12 1 20 Z" fill="currentColor" opacity="0.88" /><path d="M4 4 H13 Q8 6 7 11" stroke="#f5f9fe" stroke-width="1.2" fill="none" /></svg>
              <svg class="bbi-ps-pc-corner bbi-ps-pc-corner--tr" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M1 1 H20 Q12 3 10 10 Q3 12 1 20 Z" fill="currentColor" opacity="0.88" /><path d="M4 4 H13 Q8 6 7 11" stroke="#f5f9fe" stroke-width="1.2" fill="none" /></svg>
              <svg class="bbi-ps-pc-corner bbi-ps-pc-corner--bl" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M1 1 H20 Q12 3 10 10 Q3 12 1 20 Z" fill="currentColor" opacity="0.88" /><path d="M4 4 H13 Q8 6 7 11" stroke="#f5f9fe" stroke-width="1.2" fill="none" /></svg>
              <svg class="bbi-ps-pc-corner bbi-ps-pc-corner--br" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M1 1 H20 Q12 3 10 10 Q3 12 1 20 Z" fill="currentColor" opacity="0.88" /><path d="M4 4 H13 Q8 6 7 11" stroke="#f5f9fe" stroke-width="1.2" fill="none" /></svg>
            </template>

            <!-- 炼金四角四元素金印（火/风/水/土） -->
            <template v-if="skin === 'f_alchemy'">
              <span class="bbi-ps-al-elem bbi-ps-al-elem--tl" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><polygon points="6,2 10.5,10 1.5,10" stroke="#f0d284" stroke-width="1.2" /></svg></span>
              <span class="bbi-ps-al-elem bbi-ps-al-elem--tr" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><polygon points="6,2 10.5,10 1.5,10" stroke="#f0d284" stroke-width="1.2" /><line x1="2.5" y1="6.2" x2="9.5" y2="6.2" stroke="#f0d284" stroke-width="1.1" /></svg></span>
              <span class="bbi-ps-al-elem bbi-ps-al-elem--bl" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><polygon points="6,10 10.5,2 1.5,2" stroke="#f0d284" stroke-width="1.2" /></svg></span>
              <span class="bbi-ps-al-elem bbi-ps-al-elem--br" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><polygon points="6,10 10.5,2 1.5,2" stroke="#f0d284" stroke-width="1.2" /><line x1="2.5" y1="5.8" x2="9.5" y2="5.8" stroke="#f0d284" stroke-width="1.1" /></svg></span>
            </template>

            <!-- 画面内层容器 + 唯一 <slot /> -->
            <div class="bbi-ps-media-inner">
              <slot />
              <!-- 扇面竹骨折痕光影 + 竖排诗签 -->
              <template v-if="skin === 'a_fanstand'">
                <span class="bbi-ps-fan-pleats" aria-hidden="true" />
                <span v-if="fanPoemLabel" class="bbi-ps-fan-poem" aria-hidden="true">{{ fanPoemLabel }}</span>
              </template>
              <!-- HUD 四角光学准星 -->
              <template v-if="skin === 's_hud'">
                <span class="bbi-ps-hud-ret bbi-ps-hud-ret--tl" aria-hidden="true" />
                <span class="bbi-ps-hud-ret bbi-ps-hud-ret--tr" aria-hidden="true" />
                <span class="bbi-ps-hud-ret bbi-ps-hud-ret--bl" aria-hidden="true" />
                <span class="bbi-ps-hud-ret bbi-ps-hud-ret--br" aria-hidden="true" />
              </template>
            </div>
          </div>

          <!-- CRT 内屏底部命令行正文 -->
          <div v-if="skin === 's_crt' && props.prop.body" class="bbi-ps-crt-body">
            {{ props.prop.body }}
          </div>

          <!-- 票根左侧底部日期/场次 -->
          <div v-if="skinIsTicket && props.prop.meta" class="bbi-ps-ticket-meta">
            {{ props.prop.meta }}
          </div>

          <!-- 竹简中央底部画签（放在中间素帛内，让两侧竹简包住全高） -->
          <div v-if="skin === 'a_bamboo' && (props.prop.title || props.prop.meta || props.prop.body)" class="bbi-ps-bamboo-cap">
            <div class="bbi-ps-cap-row">
              <strong v-if="props.prop.title">{{ props.prop.title }}</strong>
              <span v-if="props.prop.meta">{{ props.prop.meta }}</span>
            </div>
            <div v-if="props.prop.body" class="bbi-ps-body">{{ props.prop.body }}</div>
          </div>
        </div>

        <!-- 竹简右翼（含竖排题字） -->
        <div v-if="skin === 'a_bamboo'" class="bbi-ps-bamboo-wing" aria-hidden="true">
          <span class="bbi-ps-bamboo-slat"><span class="bbi-ps-bamboo-txt">{{ bambooSideLabel }}</span></span>
          <span class="bbi-ps-bamboo-slat" />
        </div>

        <!-- 双联票根右侧检票副券 -->
        <div v-if="skinIsTicket" class="bbi-ps-ticket-stub">
          <span class="bbi-ps-ticket-admit">ADMIT ONE</span>
          <div class="bbi-ps-ticket-seat-box">
            <div class="bbi-ps-ticket-seat">{{ ticketStubPrimary ? ticketStubPrimary[1] : '01' }}</div>
            <div v-if="ticketStubPrimary" class="bbi-ps-ticket-seat-lbl">{{ ticketStubPrimary[0] }}</div>
          </div>
          <span v-if="props.prop.stamp" class="bbi-ps-ticket-stamp">{{ props.prop.stamp }}</span>
        </div>

        <!-- 左右分栏右侧信息栏（古玉腰牌 / 特工 ID 卡 / 复古剪报，竖图并排，横图自动转下方） -->
        <div v-if="skinIsSplitSide" class="bbi-ps-split-col">
          <span v-if="skin === 's_badge' && props.prop.meta" class="bbi-ps-badge-lvl">{{ props.prop.meta }}</span>
          <div v-if="props.prop.title && skin !== 'f_news'" class="bbi-ps-split-title">{{ props.prop.title }}</div>
          <div v-if="props.prop.meta && skin === 'f_news'" class="bbi-ps-split-title">{{ props.prop.meta }}</div>
          <div v-if="props.prop.rows?.length" class="bbi-ps-rows">
            <div
              v-for="(row, idx) in props.prop.rows"
              :key="idx"
              class="bbi-ps-row"
              :class="{ 'is-hl': props.prop.highlight === idx }"
            >
              <span class="bbi-ps-row-k">{{ row[0] }}</span>
              <span class="bbi-ps-row-v">{{ row[1] }}</span>
            </div>
          </div>
          <div v-if="props.prop.body" class="bbi-ps-body">{{ props.prop.body }}</div>
          <span v-if="skin === 'a_jade' && props.prop.stamp" class="bbi-ps-jade-seal">{{ props.prop.stamp }}</span>
        </div>
      </div>

      <!-- ====== 下半部文案 / 明细 / 正文 / 专属器物配件 ====== -->
      <!-- 扇面紫檀博古插屏：镂空紫檀博古托座 SVG + 嵌金题铭牌 -->
      <div v-if="skin === 'a_fanstand'" class="bbi-ps-fan-pedestal">
        <svg viewBox="0 0 392 132" fill="none" aria-hidden="true">
          <path d="M55 37 Q196 -12 337 37 L344 48 Q196 3 48 48 Z" fill="#4f311b" stroke="#c59750" stroke-width="1.3" />
          <rect x="64" y="42" width="10" height="44" rx="1.5" fill="#472b17" stroke="#9e743b" stroke-width="0.9" />
          <rect x="318" y="42" width="10" height="44" rx="1.5" fill="#472b17" stroke="#9e743b" stroke-width="0.9" />
          <path d="M74 58 L118 58 L118 35" stroke="#5b3921" stroke-width="5" stroke-linecap="square" />
          <path d="M74 58 L118 58 L118 35" stroke="#c89a50" stroke-width="1" opacity="0.78" />
          <path d="M94 58 L94 74 L148 74 L148 84" stroke="#4d2f1b" stroke-width="4.5" stroke-linecap="square" />
          <path d="M94 58 L94 74 L148 74 L148 84" stroke="#c89a50" stroke-width="0.9" opacity="0.68" />
          <path d="M118 46 L154 46 L154 27" stroke="#5b3921" stroke-width="4.5" stroke-linecap="square" />
          <path d="M118 46 L154 46 L154 27" stroke="#c89a50" stroke-width="0.9" opacity="0.72" />
          <path d="M318 56 L276 56 L276 35" stroke="#5b3921" stroke-width="5" stroke-linecap="square" />
          <path d="M318 56 L276 56 L276 35" stroke="#c89a50" stroke-width="1" opacity="0.78" />
          <path d="M296 56 L296 74 L244 74 L244 84" stroke="#4d2f1b" stroke-width="4.5" stroke-linecap="square" />
          <path d="M296 56 L296 74 L244 74 L244 84" stroke="#c89a50" stroke-width="0.9" opacity="0.68" />
          <path d="M276 46 L238 46 L238 27" stroke="#5b3921" stroke-width="4.5" stroke-linecap="square" />
          <path d="M276 46 L238 46 L238 27" stroke="#c89a50" stroke-width="0.9" opacity="0.72" />
          <circle cx="196" cy="54" r="19" stroke="#5b3921" stroke-width="5" fill="none" />
          <circle cx="196" cy="54" r="19" stroke="#d4ab60" stroke-width="1.1" fill="none" opacity="0.85" />
          <line x1="196" y1="22" x2="196" y2="35" stroke="#c89a50" stroke-width="2" />
          <line x1="196" y1="73" x2="196" y2="84" stroke="#c89a50" stroke-width="2" />
          <line x1="154" y1="54" x2="177" y2="54" stroke="#5b3921" stroke-width="4" />
          <line x1="215" y1="54" x2="238" y2="54" stroke="#5b3921" stroke-width="4" />
          <path d="M32 115 L360 115 L368 128 L346 128 L340 122 L52 122 L46 128 L24 128 Z" fill="#25150c" stroke="#b88a44" stroke-width="1.2" />
          <rect x="46" y="80" width="300" height="42" rx="4" fill="#25150c" stroke="#c59750" stroke-width="1.2" />
          <rect x="52" y="85" width="288" height="32" rx="2.5" fill="none" stroke="rgba(220,180,110,0.45)" stroke-width="1" />
        </svg>
        <div class="bbi-ps-fan-plaque">
          <div class="bbi-ps-fan-title">{{ props.prop.title || '紫檀博古扇面插屏' }}</div>
          <div v-if="props.prop.body" class="bbi-ps-fan-sub">{{ props.prop.body }}</div>
        </div>
      </div>

      <!-- 常规底部详情区（跳过已在右侧分栏/竹简内/扇面铭牌里完整呈现的部分） -->
      <div
        v-else-if="skin !== 'a_bamboo' && skin !== 's_crt'"
        class="bbi-ps-details"
        :class="{ 'bbi-ps-details--center': skin === 'f_arch' || skin === 'f_tarot' || skin === 'f_velvet' }"
      >
        <!-- 黑胶进度条 -->
        <template v-if="skin === 'm_vinyl'">
          <div class="bbi-ps-cap-row">
            <strong v-if="props.prop.title">{{ props.prop.title }}</strong>
            <span class="bbi-ps-accent-tag">{{ props.prop.meta || 'SIDE A' }}</span>
          </div>
          <div class="bbi-ps-vinyl-track" aria-hidden="true">
            <span>02:18</span><span class="bbi-ps-vinyl-bar"><i /></span><span>03:45</span>
          </div>
        </template>

        <!-- 塔罗底带 -->
        <div v-else-if="skin === 'f_tarot'" class="bbi-ps-tarot-ribbon">
          {{ props.prop.title || 'ARCANA' }}
        </div>

        <!-- 桌面窗口底栏 -->
        <div v-else-if="skin === 'm_window'" class="bbi-ps-win-foot">
          <span>{{ props.prop.meta || '35mm · f/1.8 · 1/125s' }}</span>
          <span class="bbi-ps-win-heart">♥ 已收藏</span>
        </div>

        <!-- 手机消息底栏 -->
        <div v-else-if="skin === 'm_phone'" class="bbi-ps-phone-foot">
          <span>♡ 已赞 · 评论</span>
          <span>已送达</span>
        </div>

        <!-- 博物标本双线拉丁底标 -->
        <div v-else-if="skin === 'f_specimen'" class="bbi-ps-spec-label">
          <div>
            <div v-if="props.prop.title" class="bbi-ps-spec-title">{{ props.prop.title }}</div>
            <div v-if="props.prop.meta" class="bbi-ps-spec-meta">{{ props.prop.meta }}</div>
          </div>
          <span v-if="props.prop.stamp" class="bbi-ps-spec-tag">{{ props.prop.stamp }}</span>
        </div>

        <!-- 炼金底栏 + 烫金六芒星圆阵 SVG -->
        <div v-else-if="skin === 'f_alchemy'" class="bbi-ps-alchemy-foot">
          <div>
            <div v-if="props.prop.title" class="bbi-ps-al-title">{{ props.prop.title }}</div>
            <div v-if="props.prop.meta" class="bbi-ps-al-meta">{{ props.prop.meta }}</div>
            <div v-if="props.prop.body" class="bbi-ps-body">{{ props.prop.body }}</div>
          </div>
          <svg width="34" height="34" viewBox="0 0 40 40" fill="none" aria-hidden="true" style="flex-shrink: 0">
            <circle cx="20" cy="20" r="18" stroke="#d9b466" stroke-width="1.2" />
            <circle cx="20" cy="20" r="14.5" stroke="#c9a252" stroke-width="0.8" stroke-dasharray="2 2" />
            <polygon points="20,6 32,27 8,27" stroke="#f0d284" stroke-width="1.2" fill="none" />
            <polygon points="20,34 32,13 8,13" stroke="#f0d284" stroke-width="1.2" fill="none" />
            <circle cx="20" cy="20" r="3" fill="#f0d284" />
          </svg>
        </div>

        <!-- 生物培养舱心电波曲线底栏 -->
        <div v-else-if="skin === 's_bio'" class="bbi-ps-bio-ecg">
          <svg viewBox="0 0 210 22" fill="none" aria-hidden="true" class="bbi-ps-bio-svg">
            <polyline
              points="0,12 36,12 44,12 50,3 57,20 64,9 70,12 118,12 126,12 132,4 139,19 146,10 152,12 210,12"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <span class="bbi-ps-bio-bpm">{{ props.prop.meta || '72 BPM' }}</span>
        </div>

        <!-- 其余底部题签行（拍立得 / 亚克力 / 胶片 / 宫灯 / 挂轴 / 漆匣 / 青花 / 拱门 / 邮票 / 磁光碟） -->
        <div
          v-else-if="!skinUsesTopHeader && !skinIsSplitSide && (props.prop.title || props.prop.meta)"
          class="bbi-ps-cap-row"
        >
          <strong v-if="props.prop.title">{{ props.prop.title }}</strong>
          <span v-if="props.prop.meta">{{ props.prop.meta }}</span>
        </div>

        <!-- 竖图未走分栏的横图自动回落抬头（古玉/特工卡） -->
        <div v-if="!skinIsSplitSide && (skin === 'a_jade' || skin === 's_badge') && props.prop.title" class="bbi-ps-cap-row">
          <strong>{{ props.prop.title }}</strong>
          <span v-if="skin === 's_badge' && props.prop.meta" class="bbi-ps-badge-lvl">{{ props.prop.meta }}</span>
        </div>

        <!-- 明细键值对（非分栏态，所有皮肤统一支持乐高挂明细） -->
        <div v-if="!skinIsSplitSide && skinHasExtraRows" class="bbi-ps-rows" :class="{ 'bbi-ps-rows--grid': skin === 's_blueprint' }">
          <div
            v-for="(row, idx) in props.prop.rows"
            :key="idx"
            class="bbi-ps-row"
            :class="{ 'is-hl': props.prop.highlight === idx }"
          >
            <span class="bbi-ps-row-k">{{ row[0] }}</span>
            <span class="bbi-ps-row-v">{{ row[1] }}</span>
          </div>
        </div>

        <!-- 正文摘录 / 图注 / 奏折朱批 -->
        <div
          v-if="
            props.prop.body &&
            !skinIsSplitSide &&
            skin !== 'm_phone' &&
            skin !== 'f_alchemy'
          "
          :class="skin === 'a_zouzhe' ? 'bbi-ps-zhupi' : skin === 'm_binder' ? 'bbi-ps-binder-note' : 'bbi-ps-body'"
        >
          {{ props.prop.body }}
        </div>

        <!-- 底栏：条形码 + 印章（过滤已自带印章位置的皮肤防重复） -->
        <div
          v-if="
            barcodeBars.length ||
            (props.prop.stamp &&
              !skinIsTicket &&
              skin !== 's_hazard' &&
              skin !== 'f_specimen' &&
              !(skin === 'a_jade' && skinIsSplitSide))
          "
          class="bbi-ps-footer"
        >
          <div v-if="barcodeBars.length" class="bbi-ps-barcode" aria-hidden="true">
            <div class="bbi-ps-barcode-bars">
              <span v-for="(w, idx) in barcodeBars" :key="idx" :style="{ width: `${w}px` }" />
            </div>
            <div class="bbi-ps-barcode-txt">{{ styleSpec.barcode }}</div>
          </div>

          <div
            v-if="
              props.prop.stamp &&
              !skinIsTicket &&
              skin !== 's_hazard' &&
              skin !== 'f_specimen' &&
              !(skin === 'a_jade' && skinIsSplitSide)
            "
            class="bbi-prop__stamp"
            :class="[
              `bbi-prop__stamp--${styleSpec.stampStyle}`,
              { 'bbi-prop__stamp--square-grid': isMultiColSquareStamp },
            ]"
            aria-hidden="true"
          >
            <template v-if="isMultiColSquareStamp">
              <span v-for="(col, cIdx) in squareStampCols" :key="cIdx" class="bbi-prop__stamp-col">
                <span v-for="(ch, rIdx) in col" :key="rIdx">{{ ch }}</span>
              </span>
            </template>
            <template v-else>{{ props.prop.stamp }}</template>
          </div>
        </div>
      </div>

      <!-- CRT 底部实体硬件控制面板（LED 指示灯 + 3 旋钮 + 散热栅） -->
      <div v-if="skin === 's_crt'" class="bbi-ps-crt-deck" aria-hidden="true">
        <div class="bbi-ps-crt-leds">
          <span class="bbi-ps-crt-led" />
          <span class="bbi-ps-crt-led is-amber" />
          <span>PWR / SYNC</span>
        </div>
        <div class="bbi-ps-crt-knobs"><span /><span /><span /></div>
        <div class="bbi-ps-crt-vents" />
      </div>

      <!-- 金手指数据存储芯片底部金属引脚 -->
      <div v-if="skin === 's_chip'" class="bbi-ps-chip-pins" aria-hidden="true">
        <span /><span /><span /><span /><span /><span /><span /><span /><span />
      </div>

      <!-- 黄黑警戒收容箱底部警示条 -->
      <div v-if="skin === 's_hazard'" class="bbi-ps-hazard-stripe bbi-ps-hazard-stripe--bot" aria-hidden="true" />

      <!-- 青花缠枝莲底部仰莲瓣纹排边 SVG -->
      <svg
        v-if="skin === 'a_porcelain'"
        class="bbi-ps-porcelain-foot"
        viewBox="0 0 360 18"
        fill="none"
        aria-hidden="true"
      >
        <line x1="6" y1="2" x2="354" y2="2" stroke="currentColor" stroke-width="1.1" />
        <path
          d="M12 16 Q24 4 36 16 Q48 4 60 16 Q72 4 84 16 Q96 4 108 16 Q120 4 132 16 Q144 4 156 16 Q168 4 180 16 Q192 4 204 16 Q216 4 228 16 Q240 4 252 16 Q264 4 276 16 Q288 4 300 16 Q312 4 324 16 Q336 4 348 16"
          stroke="currentColor"
          stroke-width="1.4"
          fill="rgba(29,74,142,0.1)"
        />
        <circle cx="24" cy="13" r="1.5" fill="currentColor" /><circle cx="48" cy="13" r="1.5" fill="currentColor" />
        <circle cx="72" cy="13" r="1.5" fill="currentColor" /><circle cx="96" cy="13" r="1.5" fill="currentColor" />
        <circle cx="120" cy="13" r="1.5" fill="currentColor" /><circle cx="144" cy="13" r="1.5" fill="currentColor" />
        <circle cx="168" cy="13" r="1.5" fill="currentColor" /><circle cx="192" cy="13" r="1.5" fill="currentColor" />
        <circle cx="216" cy="13" r="1.5" fill="currentColor" /><circle cx="240" cy="13" r="1.5" fill="currentColor" />
        <circle cx="264" cy="13" r="1.5" fill="currentColor" /><circle cx="288" cy="13" r="1.5" fill="currentColor" />
        <circle cx="312" cy="13" r="1.5" fill="currentColor" /><circle cx="336" cy="13" r="1.5" fill="currentColor" />
      </svg>
    </div>

    <!-- 宫灯底部雕花托座 + 三缕朱红流苏 SVG -->
    <svg
      v-if="skin === 'a_lantern'"
      class="bbi-ps-lantern-base"
      viewBox="0 0 360 56"
      fill="none"
      aria-hidden="true"
    >
      <path d="M22 0 L338 0 L322 14 L38 14 Z" fill="#2f190f" stroke="#b98a42" stroke-width="1.2" />
      <path d="M56 14 L304 14 L290 22 L70 22 Z" fill="#462516" stroke="#c89a4d" stroke-width="1" />
      <line x1="76" y1="22" x2="76" y2="30" stroke="#d4aa5a" stroke-width="1.5" />
      <circle cx="76" cy="31" r="2.6" fill="#e8c374" />
      <path d="M72 34 L80 34 L82 48 L70 48 Z" fill="#b82c26" />
      <line x1="284" y1="22" x2="284" y2="30" stroke="#d4aa5a" stroke-width="1.5" />
      <circle cx="284" cy="31" r="2.6" fill="#e8c374" />
      <path d="M280 34 L288 34 L290 48 L278 48 Z" fill="#b82c26" />
      <rect x="174" y="23" width="12" height="10" rx="2" transform="rotate(45 180 28)" fill="#a82420" stroke="#e8c374" stroke-width="1.2" />
      <circle cx="180" cy="36" r="3.2" fill="#f0ce82" />
      <path d="M174 39 L186 39 L189 55 L171 55 Z" fill="#c4322b" />
    </svg>
  </div>

  <!-- ============ 旧版：100% 兼容存量老卡与自由乐高积木引擎 ============ -->
  <div
    v-else
    :class="[
      'bbi-prop-wrap',
      `bbi-prop-wrap--${styleSpec.layout}`,
      {
        'bbi-prop-wrap--landscape': isLandscapeCard,
        'bbi-prop-wrap--compact': isCompactTicket,
      },
    ]"
  >
    <div v-if="styleSpec.edge === 'punched'" class="bbi-prop-folder-tab">
      {{ folderTabText }}
    </div>

    <div
      :class="[
        'bbi-prop',
        `bbi-prop--layout-${styleSpec.layout}`,
        `bbi-prop--mat-${styleSpec.material}`,
        `bbi-prop--edge-${styleSpec.edge}`,
        {
          'bbi-prop--media-first': isMediaFirstFrame,
          'bbi-prop--has-barcode-stamp': hasBarcodeAndStamp,
          'bbi-prop--has-rows-body': hasRowsAndBody,
        },
      ]"
      :style="{ '--bbi-prop-accent': styleSpec.accent }"
    >
      <template v-if="styleSpec.edge === 'notched'">
        <span class="bbi-prop__notch bbi-prop__notch--left" aria-hidden="true" />
        <span class="bbi-prop__notch bbi-prop__notch--right" aria-hidden="true" />
      </template>
      <div v-if="styleSpec.edge === 'punched'" class="bbi-prop__holes" aria-hidden="true">
        <span class="bbi-prop__hole" />
        <span class="bbi-prop__hole" />
      </div>
      <template v-if="styleSpec.edge === 'taped'">
        <span class="bbi-prop__tape bbi-prop__tape--left" aria-hidden="true" />
        <span class="bbi-prop__tape bbi-prop__tape--right" aria-hidden="true" />
      </template>
      <span v-if="styleSpec.edge === 'double'" class="bbi-prop__double-frame" aria-hidden="true" />
      <template v-if="styleSpec.edge === 'bezel'">
        <span class="bbi-prop__bezel-corner bbi-prop__bezel-corner--tl" aria-hidden="true" />
        <span class="bbi-prop__bezel-corner bbi-prop__bezel-corner--tr" aria-hidden="true" />
        <span class="bbi-prop__bezel-corner bbi-prop__bezel-corner--bl" aria-hidden="true" />
        <span class="bbi-prop__bezel-corner bbi-prop__bezel-corner--br" aria-hidden="true" />
      </template>
      <div v-if="styleSpec.edge === 'stitched'" class="bbi-prop__stitch-rail" aria-hidden="true">
        <span class="bbi-prop__stitch-node" />
        <span class="bbi-prop__stitch-node" />
        <span class="bbi-prop__stitch-node" />
        <span class="bbi-prop__stitch-node" />
      </div>
      <template v-if="styleSpec.edge === 'scroll'">
        <span class="bbi-prop__scroll-rod bbi-prop__scroll-rod--top" aria-hidden="true" />
        <span class="bbi-prop__scroll-rod bbi-prop__scroll-rod--bottom" aria-hidden="true" />
      </template>
      <template v-if="styleSpec.edge === 'film'">
        <span class="bbi-prop__film-strip bbi-prop__film-strip--top" aria-hidden="true" />
        <span class="bbi-prop__film-strip bbi-prop__film-strip--bottom" aria-hidden="true" />
      </template>

      <div
        v-if="hasTopHeader"
        class="bbi-prop__head"
        :class="{
          'bbi-prop__head--terminal': styleSpec.layout === 'terminal',
          'bbi-prop__head--frame': styleSpec.layout === 'frame',
          'bbi-prop__head--excerpt': styleSpec.layout === 'excerpt',
        }"
      >
        <div v-if="styleSpec.layout === 'frame' && styleSpec.edge === 'bezel'" class="bbi-prop__rec">
          <span class="bbi-prop__rec-dot" />
          <span>REC</span>
        </div>
        <div v-if="styleSpec.layout === 'terminal'" class="bbi-prop__term-dots" aria-hidden="true">
          <span class="bbi-prop__term-dot" />
          <span class="bbi-prop__term-dot" />
        </div>
        <div v-if="props.prop.title" class="bbi-prop__title">{{ props.prop.title }}</div>
        <div
          v-if="
            (styleSpec.layout === 'terminal' || styleSpec.layout === 'frame' || showTopMetaInRecord) &&
            props.prop.meta
          "
          class="bbi-prop__meta"
        >
          {{ props.prop.meta }}
        </div>
      </div>

      <div :class="['bbi-prop__content', { 'bbi-prop__content--split': isEffectiveSplit }]">
        <div class="bbi-prop__media">
          <slot />
        </div>

        <div v-if="hasDetailsBlock" class="bbi-prop__details">
          <div v-if="hasBottomCaptionHeader" class="bbi-prop__caption-bar">
            <div v-if="props.prop.title" class="bbi-prop__caption-title">{{ props.prop.title }}</div>
            <div v-if="props.prop.meta" class="bbi-prop__caption-meta">{{ props.prop.meta }}</div>
          </div>

          <div v-if="props.prop.rows && props.prop.rows.length" class="bbi-prop__rows">
            <div
              v-for="(row, idx) in props.prop.rows"
              :key="idx"
              class="bbi-prop__row"
              :class="{ 'bbi-prop__row--hl': props.prop.highlight === idx }"
            >
              <span class="bbi-prop__row-k">{{ row[0] }}</span>
              <span class="bbi-prop__row-v">{{ row[1] }}</span>
            </div>
          </div>

          <template v-if="!isEffectiveSplit">
            <div v-if="props.prop.body" class="bbi-prop__body">{{ props.prop.body }}</div>
          </template>
        </div>
      </div>

      <div v-if="isEffectiveSplit && props.prop.body" class="bbi-prop__below-split">
        <div class="bbi-prop__body">{{ props.prop.body }}</div>
      </div>

      <div
        v-if="hasFooter"
        class="bbi-prop__footer"
        :class="{
          'bbi-prop__footer--stamp-only': isStampOnlyFooter,
          'bbi-prop__footer--has-barcode': barcodeBars.length > 0,
        }"
      >
        <div v-if="barcodeBars.length || showFooterMeta" class="bbi-prop__footer-main">
          <div v-if="barcodeBars.length" class="bbi-prop__barcode" aria-hidden="true">
            <div class="bbi-prop__barcode-bars">
              <span
                v-for="(w, idx) in barcodeBars"
                :key="idx"
                class="bbi-prop__barcode-bar"
                :style="{ width: `${w}px` }"
              />
            </div>
            <div class="bbi-prop__barcode-text">{{ styleSpec.barcode }}</div>
          </div>
          <div v-if="showFooterMeta" class="bbi-prop__foot-meta">{{ props.prop.meta }}</div>
        </div>

        <div
          v-if="props.prop.stamp"
          class="bbi-prop__stamp"
          :class="[
            `bbi-prop__stamp--${styleSpec.stampStyle}`,
            { 'bbi-prop__stamp--square-grid': isMultiColSquareStamp },
          ]"
          aria-hidden="true"
        >
          <template v-if="isMultiColSquareStamp">
            <span v-for="(col, cIdx) in squareStampCols" :key="cIdx" class="bbi-prop__stamp-col">
              <span v-for="(ch, rIdx) in col" :key="rIdx">{{ ch }}</span>
            </span>
          </template>
          <template v-else>{{ props.prop.stamp }}</template>
        </div>
      </div>
    </div>
  </div>
</template>
