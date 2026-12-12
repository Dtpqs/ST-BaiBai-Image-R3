<script setup lang="ts">
import type { BuiltinAppearanceThemeId } from '@/state/appearanceThemes';
import { computed } from 'vue';

/**
 * 10 款内置精选实体挂件统一渲染器（队列小摆件 mode="queue" / 纤薄折叠挂件 mode="bar"）。
 *
 * 在队列挂件、楼层卡片折叠态与美化设置工坊单选预览三处完全复用，
 * 保证所见即所得 100% 一致，且所有 SVG 渐变/裁切 ID 加实例前缀避免同页多卡冲突。
 */
const props = defineProps<{
  themeId: BuiltinAppearanceThemeId;
  mode: 'queue' | 'bar';
  /** 队列总数，或折叠挂件多张时的张数 */
  count?: number;
  /** 队列挂件角标文字（如 "1/3"、"1"、"…"；未传时回退为 count） */
  badgeText?: string;
  /** 队列挂件正下方极简无底框状态小字（如 "写词中"、"绘图中"、"盲盒中"、"已完成"） */
  statusText?: string;
  /** 是否正在生成/排队/写词 */
  busy?: boolean;
  /** 队列刚完成的短闪态 */
  done?: boolean;
  /** 折叠挂件报错文案（非空时温和展示报错，不埋没故障信息） */
  errorText?: string;
}>();

const uid = `bo${Math.random().toString(36).slice(2, 7)}`;
const resolvedBadge = computed(() => {
  if (props.done) return '✓';
  if (props.badgeText) return props.badgeText;
  return props.count && props.count > 0 ? String(props.count) : '';
});
const multiCount = computed(() => (props.count && props.count > 1 ? props.count : 0));
</script>

<template>
  <!-- ==================== 队列桌面小摆件（无矩形底板） ==================== -->
  <span v-if="mode === 'queue'" class="bbi-orn-q" :data-orn="themeId">
    <!-- 正上方同行：主题色迷你进度角标 + 无底框状态小字（统一顶部对齐，绝不遮挡任何挂件主体） -->
    <span v-if="resolvedBadge || statusText" class="bbi-orn-q__top">
      <span
        v-if="resolvedBadge"
        class="bbi-orn-q__dot"
        :class="{ 'is-done': done }"
      >
        {{ resolvedBadge }}
      </span>
      <span v-if="statusText" class="bbi-orn-q__status" :class="{ 'is-done': done }">
        {{ statusText }}
      </span>
    </span>
    <span class="bbi-orn-q__stage">
    <!-- 1. 冬雪霜霁：雪夜叠层雪松水晶球 -->
    <span v-if="themeId === 'snow-frost'" class="bbi-sg" aria-hidden="true">
      <span class="bbi-sg__sphere">
        <span class="bbi-sg__moon" />
        <svg class="bbi-sg__scene" viewBox="0 0 58 58" fill="none">
          <path d="M-2 46 Q18 38 36 43 Q49 39 60 46 L60 60 L-2 60 Z" fill="rgba(220,238,255,0.82)" />
          <path d="M20 27 L13 38 L16.5 38 L11 46 L29 46 L23.5 38 L27 38 Z" fill="#2a4e7c" />
          <path d="M20 27 L16 33 Q20 31.5 24 33 Z" fill="#f0f8ff" />
          <path d="M35 22 L27 35 L31 35 L25 46 L45 46 L39 35 L43 35 Z" fill="#1e3d68" />
          <path d="M35 22 L30.5 29.5 Q35 27.8 39.5 29.5 Z" fill="#ffffff" />
          <path d="M45 31 L39 40 L42 40 L38 47 L52 47 L48 40 L51 40 Z" fill="#2e568a" />
          <path d="M-4 49 Q16 42 32 47 Q46 43 62 49 L62 60 L-4 60 Z" fill="#f7fbff" />
        </svg>
        <span class="bbi-sg__shine" />
        <span class="bbi-sg__dot d1" />
        <span class="bbi-sg__dot d2" />
        <span class="bbi-sg__dot d3" />
      </span>
      <span class="bbi-sg__base" />
    </span>

    <!-- 2. 夏夜暖灯：麻绳萤火玻璃瓶 -->
    <span v-else-if="themeId === 'summer-lantern'" class="bbi-ffjar" aria-hidden="true">
      <span class="bbi-ffjar__handle" />
      <span class="bbi-ffjar__cap" />
      <span class="bbi-ffjar__body">
        <span class="bbi-ffjar__bug b1" />
        <span class="bbi-ffjar__bug b2" />
        <span class="bbi-ffjar__bug b3" />
      </span>
    </span>

    <!-- 3. 墨韵折扇：半展洒金水墨折扇 -->
    <span v-else-if="themeId === 'ink-fan'" class="bbi-fan" aria-hidden="true">
      <svg width="76" height="62" viewBox="0 0 78 64" fill="none">
        <defs>
          <linearGradient :id="`${uid}-fp`" x1="10" y1="8" x2="68" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#fbf5e6" />
            <stop offset="60%" stop-color="#efe3ca" />
            <stop offset="100%" stop-color="#e3d2b0" />
          </linearGradient>
          <radialGradient :id="`${uid}-fi`" cx="0.68" cy="0.48" r="0.52">
            <stop offset="0%" stop-color="#3a6b66" stop-opacity="0.58" />
            <stop offset="65%" stop-color="#6b9e96" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#6b9e96" stop-opacity="0" />
          </radialGradient>
          <clipPath :id="`${uid}-fc`">
            <path d="M39 52 L8 22 A42 42 0 0 1 70 22 Z" />
          </clipPath>
        </defs>
        <path d="M39 52 L8 22 A42 42 0 0 1 70 22 Z" :fill="`url(#${uid}-fp)`" stroke="#7a573d" stroke-width="1.3" />
        <g :clip-path="`url(#${uid}-fc)`">
          <circle cx="51" cy="24" r="18" :fill="`url(#${uid}-fi)`" />
          <path d="M10 34 Q24 22 37 29 Q50 18 68 30 L72 48 L6 48 Z" fill="rgba(54,96,92,0.34)" />
          <path d="M22 39 Q38 28 56 36 L68 50 L14 50 Z" fill="rgba(42,76,72,0.44)" />
          <circle cx="24" cy="18" r="1" fill="#d9a84e" opacity="0.8" />
          <circle cx="44" cy="14" r="1.2" fill="#d9a84e" opacity="0.7" />
          <rect x="20" y="21" width="5" height="5" rx="0.8" fill="#b8362e" opacity="0.85" />
        </g>
        <g stroke="rgba(116,82,54,0.45)" stroke-width="0.9">
          <line x1="39" y1="52" x2="18" y2="15" />
          <line x1="39" y1="52" x2="29" y2="11" />
          <line x1="39" y1="52" x2="39" y2="10" />
          <line x1="39" y1="52" x2="49" y2="11" />
          <line x1="39" y1="52" x2="60" y2="15" />
        </g>
        <line x1="39" y1="53" x2="8" y2="22" stroke="#63422c" stroke-width="2.4" stroke-linecap="round" />
        <line x1="39" y1="53" x2="70" y2="22" stroke="#63422c" stroke-width="2.4" stroke-linecap="round" />
        <circle cx="39" cy="52.5" r="2.8" fill="#d8b26a" stroke="#5b3b26" stroke-width="1" />
        <g class="bbi-fan__tassel">
          <path d="M39 54 L36.5 63 M39 54 L39 63.5 M39 54 L41.5 63" stroke="#c23b32" stroke-width="1.3" stroke-linecap="round" />
        </g>
      </svg>
    </span>

    <!-- 4. 像素星灵：8-bit 黄脸吃豆人 + 粉萌小幽灵（Q3） -->
    <span v-else-if="themeId === 'pixel-spirit'" class="bbi-pac-q" aria-hidden="true">
      <span class="bbi-pac-ghost">
        <svg class="bbi-px-svg" width="22" height="24" viewBox="0 0 10 11">
          <path fill="#2d1f06" d="M3 0h4v1h2v2h1v7H9v-1H8v1H6V9H4v1H2V9H1v1H0V3h1V1h2z" />
          <path fill="#ff85b3" d="M3 1h4v1h2v7H8V8H6v1H4V8H2v1H1V2h2z" />
          <rect x="2" y="3" width="2" height="3" fill="#ffffff" />
          <rect x="6" y="3" width="2" height="3" fill="#ffffff" />
          <rect x="3" y="4" width="1" height="2" fill="#1e3a8a" />
          <rect x="7" y="4" width="1" height="2" fill="#1e3a8a" />
        </svg>
      </span>
      <span class="bbi-pac-bob">
        <svg class="bbi-px-svg" width="40" height="40" viewBox="0 0 14 14">
          <g class="bbi-pac-open">
            <path fill="#2d1f06" d="M4 0h6v1h2v1h1v2h-2v1H9v1H7v2h2v1h2v1h2v2h-1v1h-2v1H4v-1H2v-1H1v-2H0V4h1V2h1V1h2z" />
            <path fill="#ffd93d" d="M4 1h6v1h2v2h-2v1H8v1H6v2h2v1h2v1h2v2h-2v1H4v-1H2v-2H1V4h1V2h2z" />
            <path fill="#f0b424" d="M2 10h2v1h6v1H4v-1H2z" />
            <rect x="4" y="2" width="3" height="1" fill="#fff6b8" />
            <rect x="7" y="2" width="2" height="2" fill="#241908" />
            <rect x="7" y="2" width="1" height="1" fill="#ffffff" />
          </g>
          <g class="bbi-pac-shut">
            <path fill="#2d1f06" d="M4 0h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H4v-1H2v-1H1v-2H0V4h1V2h1V1h2z" />
            <path fill="#ffd93d" d="M4 1h6v1h2v2h1v6h-1v2h-2v1H4v-1H2v-2H1V4h1V2h2z" />
            <path fill="#f0b424" d="M2 10h2v1h6v1H4v-1H2z" />
            <rect x="4" y="2" width="3" height="1" fill="#fff6b8" />
            <rect x="7" y="2" width="2" height="2" fill="#241908" />
            <rect x="7" y="2" width="1" height="1" fill="#ffffff" />
            <rect x="8" y="7" width="5" height="1" fill="#2d1f06" />
          </g>
        </svg>
      </span>
    </span>

    <!-- 5. 旧日票根：立体纸艺便签叠 -->
    <span v-else-if="themeId === 'vintage-ticket'" class="bbi-pstack" aria-hidden="true">
      <span class="bbi-pstack__stamp">ART</span>
    </span>

    <!-- 6. 复古磁带：双轴运转透明复古磁带 -->
    <span v-else-if="themeId === 'retro-cassette'" class="bbi-cas" aria-hidden="true">
      <span class="bbi-cas__label">
        <span class="bbi-cas__spool" />
        <span class="bbi-cas__spool" />
      </span>
      <span class="bbi-cas__foot" />
    </span>

    <!-- 7. 手账拍立得：斜贴和纸胶带拍立得相纸 -->
    <span v-else-if="themeId === 'matcha-polaroid'" class="bbi-pol" aria-hidden="true">
      <svg width="62" height="68" viewBox="0 0 70 76" fill="none">
        <defs>
          <linearGradient :id="`${uid}-mps`" x1="16" y1="18" x2="54" y2="52" gradientUnits="userSpaceOnUse">
            <stop stop-color="#e3f4d7" />
            <stop offset="1" stop-color="#b4d99b" />
          </linearGradient>
        </defs>
        <g transform="rotate(-4 35 40)">
          <rect x="11" y="13" width="48" height="56" rx="5" fill="#fbfcf8" stroke="#c7d8bb" stroke-width="1.3" />
          <rect x="16" y="18" width="38" height="34" rx="2.5" :fill="`url(#${uid}-mps)`" />
          <circle cx="43" cy="27" r="4.2" fill="#fff8d6" />
          <path d="M16 44 Q28 34 39 42 Q47 36 54 44 L54 52 L16 52 Z" fill="#6f9c58" />
          <path d="M23 60 H47" stroke="#b6c9a9" stroke-width="1.8" stroke-linecap="round" />
        </g>
        <path d="M22 6 L48 8 L46 18 L20 16 Z" fill="rgba(146,194,118,0.74)" />
      </svg>
    </span>

    <!-- 8. 珍珠丝结（呼应白金礼盒主题） -->
    <span v-else-if="themeId === 'pearl-ribbon'" class="bbi-prib" aria-hidden="true">
      <svg width="74" height="74" viewBox="0 0 76 76" fill="none">
        <defs>
          <linearGradient :id="`${uid}-sg`" x1="12" y1="12" x2="64" y2="62" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#fffef9" />
            <stop offset="48%" stop-color="#f3e4c4" />
            <stop offset="100%" stop-color="#c9a666" />
          </linearGradient>
          <linearGradient :id="`${uid}-sl`" x1="10" y1="20" x2="40" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#ffffff" />
            <stop offset="65%" stop-color="#ecdcba" />
            <stop offset="100%" stop-color="#c5a062" />
          </linearGradient>
          <radialGradient :id="`${uid}-pc`" cx="0.34" cy="0.3" r="0.72">
            <stop offset="0%" stop-color="#ffffff" />
            <stop offset="55%" stop-color="#f7f4ee" />
            <stop offset="88%" stop-color="#dfd9ce" />
            <stop offset="100%" stop-color="#bfb6a6" />
          </radialGradient>
        </defs>
        <path class="bbi-prib__tl" d="M35 34 C30 46 21 56 15 66 L24 62 L27 70 C31 58 36 46 37 36 Z" :fill="`url(#${uid}-sg)`" stroke="rgba(255,255,255,0.72)" stroke-width="0.9" />
        <path class="bbi-prib__tr" d="M41 34 C46 46 55 56 61 66 L52 62 L49 70 C45 58 40 46 39 36 Z" :fill="`url(#${uid}-sg)`" stroke="rgba(255,255,255,0.72)" stroke-width="0.9" />
        <path d="M36 33 C24 14 7 17 11 32 C14 42 27 42 36 35 Z" :fill="`url(#${uid}-sl)`" stroke="rgba(255,255,255,0.85)" stroke-width="1" />
        <path d="M40 33 C52 14 69 17 65 32 C62 42 49 42 40 35 Z" :fill="`url(#${uid}-sl)`" stroke="rgba(255,255,255,0.85)" stroke-width="1" />
        <path d="M18 28 Q26 28 33 33" stroke="rgba(166,132,74,0.42)" stroke-width="1.2" stroke-linecap="round" />
        <path d="M58 28 Q50 28 43 33" stroke="rgba(166,132,74,0.42)" stroke-width="1.2" stroke-linecap="round" />
        <circle cx="38" cy="34" r="9.5" :fill="`url(#${uid}-sg)`" stroke="#ffffff" stroke-width="1" />
        <circle cx="38" cy="34" r="7.2" :fill="`url(#${uid}-pc)`" />
        <circle cx="35.6" cy="31.5" r="2.1" fill="#ffffff" />
      </svg>
    </span>

    <!-- 9. 星月垂铃（呼应星夜魔盒主题） -->
    <span v-else-if="themeId === 'star-moon'" class="bbi-smoon" aria-hidden="true">
      <svg width="70" height="78" viewBox="0 0 72 82" fill="none">
        <defs>
          <linearGradient :id="`${uid}-mg`" x1="16" y1="10" x2="54" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#fff8d8" />
            <stop offset="48%" stop-color="#ecc876" />
            <stop offset="100%" stop-color="#b78838" />
          </linearGradient>
          <radialGradient :id="`${uid}-mn`" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0%" stop-color="#7a98ff" stop-opacity="0.45" />
            <stop offset="100%" stop-color="#2c2466" stop-opacity="0" />
          </radialGradient>
        </defs>
        <circle cx="36" cy="7" r="3" stroke="#edd086" stroke-width="1.4" />
        <line x1="36" y1="10" x2="36" y2="15" stroke="#edd086" stroke-width="1.2" />
        <circle cx="36" cy="36" r="24" :fill="`url(#${uid}-mn)`" />
        <path d="M44 15 A21 21 0 1 0 51 49 A16.5 16.5 0 1 1 44 15 Z" :fill="`url(#${uid}-mg)`" stroke="rgba(255,250,226,0.8)" stroke-width="0.9" />
        <g class="bbi-smoon__ca">
          <line x1="41" y1="43" x2="41" y2="62" stroke="rgba(246,216,144,0.85)" stroke-width="1" />
          <path class="bbi-smoon__tw" d="M41 58 L43 64 L49 66 L43 68 L41 74 L39 68 L33 66 L39 64 Z" fill="#fff3c6" stroke="#e4ba64" stroke-width="0.6" />
        </g>
        <g class="bbi-smoon__cb">
          <line x1="26" y1="49" x2="26" y2="64" stroke="rgba(188,214,255,0.85)" stroke-width="0.9" />
          <path class="bbi-smoon__tw" d="M26 61 L27.4 65 L31.4 66.4 L27.4 67.8 L26 71.8 L24.6 67.8 L20.6 66.4 L24.6 65 Z" fill="#dcebff" />
        </g>
        <circle class="bbi-smoon__tw" cx="47" cy="28" r="1.5" fill="#fff6d2" />
        <circle cx="52" cy="36" r="1.1" fill="#c2dbff" />
      </svg>
    </span>

    <!-- 10. 精灵扭蛋（呼应精灵球扭蛋主题） -->
    <span v-else-if="themeId === 'gacha-ball'" class="bbi-gacha" aria-hidden="true">
      <span class="bbi-gacha__ring" />
      <span class="bbi-gacha__ball">
        <span class="bbi-gacha__gloss" />
        <span class="bbi-gacha__btn"><span class="bbi-gacha__core" /></span>
      </span>
    </span>
    </span>
  </span>

  <!-- ==================== 楼层折叠挂件（26~30px 纤薄自适应，零突兀文字） ==================== -->
  <span v-else class="bbi-orn-bwrap">
    <span class="bbi-orn-b" :class="{ 'is-busy': busy }" :data-orn="themeId">
      <!-- 1. 冬雪霜霁：26px 轻薄飘雪霜线 -->
      <span v-if="themeId === 'snow-frost'" class="bbi-fb-snow">
        <span class="bbi-fb-snow__bar" />
        <span class="bbi-fb-snow__core">❄</span>
        <span class="bbi-fb-snow__bar is-r" />
        <span class="bbi-fb-snow__dot" style="left: 16%; top: 2px;" />
        <span class="bbi-fb-snow__dot" style="left: 33%; top: 4px; animation-delay: 1.1s;" />
        <span class="bbi-fb-snow__dot" style="left: 71%; top: 2px; animation-delay: 0.6s;" />
        <span class="bbi-fb-snow__dot" style="left: 86%; top: 5px; animation-delay: 1.8s;" />
        <span v-if="multiCount" class="bbi-orn-b__cnt">{{ multiCount }}</span>
      </span>

      <!-- 2. 夏夜暖灯：30px 自然错落暖灯串 -->
      <span v-else-if="themeId === 'summer-lantern'" class="bbi-fb-fairy">
        <svg class="bbi-fb-fairy__cord" viewBox="0 0 460 30" preserveAspectRatio="none" fill="none">
          <path d="M4 4 Q120 15 235 9 T456 5" stroke="rgba(196,174,142,0.55)" stroke-width="1.3" />
        </svg>
        <span class="bbi-fb-hang" style="left: 9%;">
          <span class="bbi-fb-hang__line" style="height: 7px;" />
          <span class="bbi-fb-hang__bulb is-mini" />
        </span>
        <span class="bbi-fb-hang" style="left: 24%; animation-delay: 0.5s;">
          <span class="bbi-fb-hang__line" style="height: 14px;" />
          <span class="bbi-fb-hang__bulb" />
        </span>
        <span class="bbi-fb-hang" style="left: 41%; animation-delay: 0.2s;">
          <span class="bbi-fb-hang__line" style="height: 10px;" />
          <span class="bbi-fb-hang__bulb is-peach" />
        </span>
        <span class="bbi-fb-hang" style="left: 58%; animation-delay: 0.9s;">
          <span class="bbi-fb-hang__line" style="height: 15px;" />
          <span class="bbi-fb-hang__bulb" />
        </span>
        <span class="bbi-fb-hang" style="left: 75%; animation-delay: 0.35s;">
          <span class="bbi-fb-hang__line" style="height: 8px;" />
          <span class="bbi-fb-hang__bulb is-mini" />
        </span>
        <span class="bbi-fb-hang" style="left: 89%; animation-delay: 0.75s;">
          <span class="bbi-fb-hang__line" style="height: 12px;" />
          <span class="bbi-fb-hang__bulb is-peach" />
        </span>
        <span v-if="multiCount" class="bbi-orn-b__cnt">{{ multiCount }}</span>
      </span>

      <!-- 3. 墨韵折扇：28px 宣纸双木轴朱砂卷轴 -->
      <span v-else-if="themeId === 'ink-fan'" class="bbi-fb-scroll">
        <span class="bbi-fb-scroll__rod" />
        <span class="bbi-fb-scroll__paper">
          <span class="bbi-fb-scroll__seal">绘</span>
          <span v-if="multiCount" class="bbi-fb-scroll__num">· {{ multiCount }}</span>
        </span>
        <span class="bbi-fb-scroll__rod" />
      </span>

      <!-- 4. 像素星灵：B1 双蓝像素虚线外框 + B3 吃豆人与粉萌小幽灵 + 动态吃豆动画 -->
      <span v-else-if="themeId === 'pixel-spirit'" class="bbi-fb-px">
        <span class="bbi-fb-px__pac" aria-hidden="true">
          <svg class="bbi-px-svg" width="18" height="18" viewBox="0 0 14 14">
            <g class="bbi-pac-open">
              <path fill="#2d1f06" d="M4 0h6v1h2v1h1v2h-2v1H9v1H7v2h2v1h2v1h2v2h-1v1h-2v1H4v-1H2v-1H1v-2H0V4h1V2h1V1h2z" />
              <path fill="#ffd93d" d="M4 1h6v1h2v2h-2v1H8v1H6v2h2v1h2v1h2v2h-2v1H4v-1H2v-2H1V4h1V2h2z" />
              <rect x="7" y="2" width="2" height="2" fill="#241908" />
              <rect x="7" y="2" width="1" height="1" fill="#ffffff" />
            </g>
            <g class="bbi-pac-shut">
              <path fill="#2d1f06" d="M4 0h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H4v-1H2v-1H1v-2H0V4h1V2h1V1h2z" />
              <path fill="#ffd93d" d="M4 1h6v1h2v2h1v6h-1v2h-2v1H4v-1H2v-2H1V4h1V2h2z" />
              <rect x="7" y="2" width="2" height="2" fill="#241908" />
              <rect x="7" y="2" width="1" height="1" fill="#ffffff" />
              <rect x="8" y="7" width="5" height="1" fill="#2d1f06" />
            </g>
          </svg>
        </span>
        <span class="bbi-fb-px__dots" aria-hidden="true" />
        <span class="bbi-fb-px__ghost" aria-hidden="true">
          <svg class="bbi-px-svg" width="14" height="15" viewBox="0 0 10 11">
            <path fill="#2d1f06" d="M3 0h4v1h2v2h1v7H9v-1H8v1H6V9H4v1H2V9H1v1H0V3h1V1h2z" />
            <path fill="#ff85b3" d="M3 1h4v1h2v7H8V8H6v1H4V8H2v1H1V2h2z" />
            <rect x="2" y="3" width="2" height="3" fill="#ffffff" />
            <rect x="6" y="3" width="2" height="3" fill="#ffffff" />
            <rect x="3" y="4" width="1" height="2" fill="#1e3a8a" />
            <rect x="7" y="4" width="1" height="2" fill="#1e3a8a" />
          </svg>
        </span>
        <span v-if="multiCount" class="bbi-px-num">×{{ multiCount }}</span>
      </span>

      <!-- 5. 旧日票根：28px 纤薄复古撕口票根 -->
      <span v-else-if="themeId === 'vintage-ticket'" class="bbi-fb-ticket">
        <span>✦ · · · ✦</span>
        <span class="bbi-fb-ticket__no">{{ multiCount ? `NO.${String(multiCount).padStart(2, '0')}` : 'NO.01' }}</span>
      </span>

      <!-- 6. 复古磁带：28px 纤薄磁带卷标 -->
      <span v-else-if="themeId === 'retro-cassette'" class="bbi-fb-cas">
        <span class="bbi-fb-cas__spools"><span /><span /></span>
        <span>{{ multiCount ? `SIDE A · ${String(multiCount).padStart(2, '0')}` : 'SIDE A' }}</span>
      </span>

      <!-- 7. 手账拍立得：28px 方格抹茶和纸细条 -->
      <span v-else-if="themeId === 'matcha-polaroid'" class="bbi-fb-matcha">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <path d="M12 20V11" stroke="#5c8a47" stroke-width="1.8" stroke-linecap="round" />
          <path d="M12 13C7.2 13 5 9.6 5.4 5.6c4-.4 7 2.2 6.6 7.4Z" fill="#9bc97e" />
          <path d="M12 11.5c4.4 0 6.8-2.8 6.5-6.5-3.8-.3-6.5 2-6.5 6.5Z" fill="#b7dc9c" />
        </svg>
        <span v-if="multiCount" class="bbi-orn-b__cnt" style="right: 12px; color: #466e36;">{{ multiCount }}</span>
      </span>

      <!-- 8. 珍珠丝结：26px 纯净丝绸细缎带 + 珍珠蝶结 -->
      <span v-else-if="themeId === 'pearl-ribbon'" class="bbi-fb-prib">
        <span class="bbi-fb-prib__band" />
        <span class="bbi-fb-prib__knot">
          <svg width="44" height="22" viewBox="0 0 44 22" fill="none">
            <defs>
              <linearGradient :id="`${uid}-bsl`" x1="4" y1="4" x2="38" y2="18" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#ffffff" />
                <stop offset="65%" stop-color="#ecdcba" />
                <stop offset="100%" stop-color="#c5a062" />
              </linearGradient>
              <radialGradient :id="`${uid}-bpc`" cx="0.34" cy="0.3" r="0.72">
                <stop offset="0%" stop-color="#ffffff" />
                <stop offset="60%" stop-color="#f7f4ee" />
                <stop offset="100%" stop-color="#bfb6a6" />
              </radialGradient>
            </defs>
            <path d="M21 11 C15 2 4 4 6 11 C8 18 16 17 21 12 Z" :fill="`url(#${uid}-bsl)`" stroke="#fff" stroke-width="0.7" />
            <path d="M23 11 C29 2 40 4 38 11 C36 18 28 17 23 12 Z" :fill="`url(#${uid}-bsl)`" stroke="#fff" stroke-width="0.7" />
            <circle cx="22" cy="11" r="5" :fill="`url(#${uid}-bpc)`" stroke="#e4c686" stroke-width="0.9" />
            <circle cx="20.5" cy="9.4" r="1.3" fill="#fff" />
          </svg>
        </span>
        <span class="bbi-fb-prib__band is-r" />
        <span v-if="multiCount" class="bbi-orn-b__cnt">{{ multiCount }}</span>
      </span>

      <!-- 9. 星月垂铃：26px 极细星月金链 -->
      <span v-else-if="themeId === 'star-moon'" class="bbi-fb-smoon">
        <span class="bbi-fb-smoon__chain" />
        <span class="bbi-fb-smoon__center">
          <svg width="26" height="22" viewBox="0 0 26 22" fill="none">
            <defs>
              <linearGradient :id="`${uid}-bmg`" x1="6" y1="3" x2="20" y2="18" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#fff8d8" />
                <stop offset="52%" stop-color="#ecc876" />
                <stop offset="100%" stop-color="#b78838" />
              </linearGradient>
            </defs>
            <path d="M15.5 3 A8.2 8.2 0 1 0 18 16.5 A6.4 6.4 0 1 1 15.5 3 Z" :fill="`url(#${uid}-bmg)`" />
            <path d="M18.5 7 L19.4 9.6 L22 10.5 L19.4 11.4 L18.5 14 L17.6 11.4 L15 10.5 L17.6 9.6 Z" fill="#fff5cf" />
          </svg>
        </span>
        <span class="bbi-fb-smoon__chain is-r" />
        <span v-if="multiCount" class="bbi-orn-b__cnt">{{ multiCount }}</span>
      </span>

      <!-- 10. 精灵扭蛋：26px 纯净红白细带与中央发光小钮 -->
      <span v-else-if="themeId === 'gacha-ball'" class="bbi-fb-gacha">
        <span class="bbi-fb-gacha__l" />
        <span class="bbi-fb-gacha__node" />
        <span class="bbi-fb-gacha__r" />
        <span v-if="multiCount" class="bbi-orn-b__cnt">{{ multiCount }}</span>
      </span>

      <!-- 进行中微转小圈（不遮挡饰品主体） -->
      <span v-if="busy" class="bbi-orn-b__spin" aria-hidden="true" />
    </span>

    <!-- 仅在出错且非忙碌时温和提示一行简短红字，平时零占位 -->
    <span v-if="errorText && !busy" class="bbi-orn-b__err">{{ errorText }}</span>
  </span>
</template>
