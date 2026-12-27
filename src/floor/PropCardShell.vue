<script setup lang="ts">
import { computed } from 'vue';

import {
  resolvePropCardStyle,
  type PropCardMeta,
} from '@/autoTag/immersiveDirector';
import type { Orientation } from '@/backends/size';

/**
 * 剧情道具卡高定外壳组件（5 版式 × 9 材质 × 10 装帧边饰 × 4 印章）：
 * - 默认插槽直接承接 Card.vue 完整的 .bbi-figure__stage，保留 100% 原生灯箱点击、
 *   悬浮三点菜单、翻页、重绘与骨架态，且所有装饰元素均设 pointer-events: none 绝不遮挡交互；
 * - 流式底栏（.bbi-prop__footer）让落款/条码与印章同行左右排布，彻底消除底部空洞与叠字；
 * - 非监控态的 frame 版式采用「画面置顶 + 底部画签/拍立得留白」，与 record/excerpt 清晰拉开辨识度。
 */
const props = defineProps<{
  prop: PropCardMeta;
  /** 为 true 时临时「脱壳」仅透传内部图片舞台，不卸载内部 <img>，一键秒切。 */
  bare?: boolean;
  /** 卡内图片构图方向：landscape 时自动加宽卡面成舒展横卡，打破清一色窄竖卡。 */
  orientation?: Orientation;
}>();

const styleSpec = computed(() => resolvePropCardStyle(props.prop));
/**
 * 几何自洽守则：
 * 左右分栏（split）仅在左图是竖构图时才左右并排，且右栏只放简洁键值对；
 * 一旦卡内图片是横构图（landscape），左右并排会把横图压成小邮票并在图下留下大片空白，
 * 因此自动切换为「宽幅横图置顶 + 通栏明细/正文在下」的舒展宽卡！
 */
const isEffectiveSplit = computed(
  () => styleSpec.value.layout === 'split' && props.orientation !== 'landscape',
);
const isLandscapeCard = computed(() => props.orientation === 'landscape');
/** 小票/票根保持紧凑票据宽度节奏，与宽幅画框和分栏卡形成错落视觉差。 */
const isCompactTicket = computed(
  () =>
    styleSpec.value.layout === 'record' &&
    (styleSpec.value.edge === 'serrated' || styleSpec.value.edge === 'notched'),
);
/** 非监控态的 frame 版式（拍立得 / 素绢卷轴 / 漆匣 / 胶片 / 明信片）让画面置顶做绝对主角。 */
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
  // 传统中式方印：右列先读，左列次之（CSS 用 flex-direction: row-reverse 展示）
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
  const barCount = 34;
  for (let i = 0; i < barCount; i++) {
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
</script>

<template>
  <div
    :class="
      props.bare
        ? 'bbi-prop-bare'
        : [
            'bbi-prop-wrap',
            `bbi-prop-wrap--${styleSpec.layout}`,
            {
              'bbi-prop-wrap--landscape': isLandscapeCard,
              'bbi-prop-wrap--compact': isCompactTicket,
            },
          ]
    "
  >
    <!-- 档案夹耳标（仅 edge="punched" 时呈现） -->
    <div v-if="!props.bare && styleSpec.edge === 'punched'" class="bbi-prop-folder-tab">
      {{ folderTabText }}
    </div>

    <div
      :class="
        props.bare
          ? 'bbi-prop-bare__inner'
          : [
              'bbi-prop',
              `bbi-prop--layout-${styleSpec.layout}`,
              `bbi-prop--mat-${styleSpec.material}`,
              `bbi-prop--edge-${styleSpec.edge}`,
              {
                'bbi-prop--media-first': isMediaFirstFrame,
                'bbi-prop--has-barcode-stamp': hasBarcodeAndStamp,
                'bbi-prop--has-rows-body': hasRowsAndBody,
              },
            ]
      "
      :style="props.bare ? undefined : { '--bbi-prop-accent': styleSpec.accent }"
    >
      <!-- 装帧边饰辅助元素（全 pointer-events: none） -->
      <template v-if="!props.bare">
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

        <!-- 抬头 / 顶栏（监控 frame 与 record / excerpt / split / terminal 使用） -->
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
      </template>

      <!-- 主体：脱壳时零样式透传 <slot />；真左右分栏（竖图）仅把键值对放右栏，长引文通栏落底 -->
      <div
        :class="
          props.bare
            ? 'bbi-prop-bare__content'
            : ['bbi-prop__content', { 'bbi-prop__content--split': isEffectiveSplit }]
        "
      >
        <div :class="props.bare ? 'bbi-prop-bare__media' : 'bbi-prop__media'">
          <slot />
        </div>

        <div v-if="!props.bare && hasDetailsBlock" class="bbi-prop__details">
          <!-- 画幅优先模式（拍立得 / 素绢卷轴 / 漆匣 / 胶片 / 明信片）：图下雅致题签行 -->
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

      <!-- 左右分栏模式下的通栏摘录（横跨左右两列，避免挤长右栏导致左图下方空洞） -->
      <div
        v-if="!props.bare && isEffectiveSplit && props.prop.body"
        class="bbi-prop__below-split"
      >
        <div class="bbi-prop__body">{{ props.prop.body }}</div>
      </div>

      <!-- 流式底栏：落款/条码与印章自然同行左右排布，彻底消除底部空洞与叠字 -->
      <div
        v-if="!props.bare && hasFooter"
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
