<script setup lang="ts">
import type { ConcreteBonusBoxTheme } from '@/autoTag/bonusPresets';
import { renderPolyStarToCanvas, type PolyStarAngles } from '@/floor/polyStarRenderer';
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    skin: ConcreteBonusBoxTheme;
    tiltStyle?: Record<string, string>;
    /** 在美化工坊弹窗中独立预览星夜魔盒时启用自带星晶循环；楼层内由 BonusDeckCard 统一视口休眠调度。 */
    selfRenderOrrery?: boolean;
    /** 当前动画阶段（idle / charging / bursting），供星夜魔盒蓄力加速用。 */
    phase?: 'idle' | 'charging' | 'bursting';
  }>(),
  {
    tiltStyle: () => ({}),
    selfRenderOrrery: false,
    phase: 'idle',
  },
);

const polyCanvasRef = ref<HTMLCanvasElement | null>(null);
let rafId = 0;
const angles: PolyStarAngles = { ax: 0.42, ay: 0, az: 0.15 };

function stopOrreryLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function startOrreryLoop(): void {
  stopOrreryLoop();
  if (!props.selfRenderOrrery || props.skin !== 'orrery') return;
  const canvas = polyCanvasRef.value;
  if (!canvas) return;

  const tick = () => {
    if (props.skin !== 'orrery' || !props.selfRenderOrrery) {
      rafId = 0;
      return;
    }
    const target = polyCanvasRef.value;
    if (target) {
      renderPolyStarToCanvas(target, angles, props.phase === 'charging' ? 4.8 : 1);
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

watch(
  () => [props.skin, props.selfRenderOrrery] as const,
  () => {
    void nextTick(() => startOrreryLoop());
  },
);

onMounted(() => {
  startOrreryLoop();
});

onBeforeUnmount(() => {
  stopOrreryLoop();
});
</script>

<template>
  <!-- 1. 冬雪水晶球 -->
  <span v-if="skin === 'snow-globe'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-sg-stage">
          <span class="bbi-sg-orb-shell">
            <span class="bbi-sg-scene3d">
              <span class="bbi-sg-ground" />
              <span class="bbi-sg-tree bbi-sg-tree--l">
                <span class="bbi-sg-tree-p" /><span class="bbi-sg-tree-p bbi-sg-tree-p--b" />
              </span>
              <span class="bbi-sg-tree bbi-sg-tree--r">
                <span class="bbi-sg-tree-p" /><span class="bbi-sg-tree-p bbi-sg-tree-p--b" />
              </span>
              <span class="bbi-sg-cabin">
                <span class="bbi-sg-cf bbi-sg-cfront">
                  <span class="bbi-sg-win" /><span class="bbi-sg-win" />
                </span>
                <span class="bbi-sg-cf bbi-sg-cback" />
                <span class="bbi-sg-cf bbi-sg-cright" />
                <span class="bbi-sg-cf bbi-sg-cleft" />
                <span class="bbi-sg-roof-f" /><span class="bbi-sg-roof-b" />
              </span>
            </span>
            <span class="bbi-sg-snow s1" /><span class="bbi-sg-snow s2" /><span class="bbi-sg-snow s3" />
            <span class="bbi-sg-snow s4" /><span class="bbi-sg-snow s5" />
            <span class="bbi-sg-glint" />
          </span>
          <span class="bbi-sg-ped3d-wrap">
            <span class="bbi-sg-oct">
              <span class="bbi-sg-oct-s o0" /><span class="bbi-sg-oct-s o1" /><span class="bbi-sg-oct-s o2" /><span class="bbi-sg-oct-s o3" />
              <span class="bbi-sg-oct-s o4" /><span class="bbi-sg-oct-s o5" /><span class="bbi-sg-oct-s o6" /><span class="bbi-sg-oct-s o7" />
              <span class="bbi-sg-oct-cap bbi-sg-oct-top" /><span class="bbi-sg-oct-cap bbi-sg-oct-bot" />
            </span>
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 2. 夏夜萤火瓶 -->
  <span v-else-if="skin === 'firefly-jar'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-fj-asm">
          <span class="bbi-bbx-c3d bbi-fj-cork-wrap">
            <span class="bbi-bbx-c3d bbi-fj-cork">
              <span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-kfront" /><span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-kback" />
              <span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-kright" /><span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-kleft" />
              <span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-ktop" /><span class="bbi-bbx-f3d bbi-fj-kface bbi-fj-kbot" />
            </span>
          </span>
          <span class="bbi-bbx-c3d bbi-fj-collar">
            <span class="bbi-bbx-f3d bbi-fj-cface bbi-fj-cfront" /><span class="bbi-bbx-f3d bbi-fj-cface bbi-fj-cback" />
            <span class="bbi-bbx-f3d bbi-fj-cface bbi-fj-cright" /><span class="bbi-bbx-f3d bbi-fj-cface bbi-fj-cleft" />
            <span class="bbi-bbx-f3d bbi-fj-cface bbi-fj-ctop" />
          </span>
          <span class="bbi-bbx-c3d bbi-fj-body">
            <span class="bbi-fj-bug b1" /><span class="bbi-fj-bug b2" /><span class="bbi-fj-bug b3" /><span class="bbi-fj-bug b4" />
            <span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gfront" /><span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gback" />
            <span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gright" /><span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gleft" />
            <span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gtop" /><span class="bbi-bbx-f3d bbi-fj-gface bbi-fj-gbot" />
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 3. 丹青水墨手卷（C：高仰大波浪风托感） -->
  <span v-else-if="skin === 'ink-scroll'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-is-asm">
          <span class="bbi-bbx-c3d bbi-is-chain-root">
            <span class="bbi-is-seg bbi-is-seg--1">
              <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
              <span class="bbi-is-roll bbi-is-roll--l">
                <span class="bbi-is-cyl-s c0" /><span class="bbi-is-cyl-s c1" /><span class="bbi-is-cyl-s c2" /><span class="bbi-is-cyl-s c3" />
                <span class="bbi-is-cyl-s c4" /><span class="bbi-is-cyl-s c5" /><span class="bbi-is-cyl-s c6" /><span class="bbi-is-cyl-s c7" />
                <span class="bbi-is-cyl-cap bbi-is-cyl-top" /><span class="bbi-is-cyl-cap bbi-is-cyl-bot" />
                <span class="bbi-is-knob-s k0" /><span class="bbi-is-knob-s k1" /><span class="bbi-is-knob-s k2" />
                <span class="bbi-is-knob-s k3" /><span class="bbi-is-knob-s k4" /><span class="bbi-is-knob-s k5" />
                <span class="bbi-is-knob-cap bbi-is-knob-top" /><span class="bbi-is-knob-cap bbi-is-knob-bot" />
              </span>
              <span class="bbi-is-seg bbi-is-seg--2">
                <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                <span class="bbi-is-seg bbi-is-seg--3">
                  <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                  <span class="bbi-is-seg bbi-is-seg--4">
                    <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                    <span class="bbi-is-seg bbi-is-seg--5">
                      <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                      <span class="bbi-is-seg bbi-is-seg--6">
                        <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                        <span class="bbi-is-seg bbi-is-seg--7">
                          <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                          <span class="bbi-is-seg bbi-is-seg--8">
                            <span class="bbi-is-seg-f" /><span class="bbi-is-seg-b" />
                            <span class="bbi-is-roll bbi-is-roll--r">
                              <span class="bbi-is-cyl-s c0" /><span class="bbi-is-cyl-s c1" /><span class="bbi-is-cyl-s c2" /><span class="bbi-is-cyl-s c3" />
                              <span class="bbi-is-cyl-s c4" /><span class="bbi-is-cyl-s c5" /><span class="bbi-is-cyl-s c6" /><span class="bbi-is-cyl-s c7" />
                              <span class="bbi-is-cyl-cap bbi-is-cyl-top" /><span class="bbi-is-cyl-cap bbi-is-cyl-bot" />
                              <span class="bbi-is-knob-s k0" /><span class="bbi-is-knob-s k1" /><span class="bbi-is-knob-s k2" />
                              <span class="bbi-is-knob-s k3" /><span class="bbi-is-knob-s k4" /><span class="bbi-is-knob-s k5" />
                              <span class="bbi-is-knob-cap bbi-is-knob-top" /><span class="bbi-is-knob-cap bbi-is-knob-bot" />
                              <span class="bbi-is-tassel-wrap">
                                <span class="bbi-is-tassel" /><span class="bbi-is-tassel bbi-is-tassel--b" />
                              </span>
                            </span>
                          </span>
                        </span>
                      </span>
                    </span>
                  </span>
                </span>
              </span>
            </span>
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 4. 像素星光宝箱 -->
  <span v-else-if="skin === 'pixel-chest'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-px-asm">
          <span class="bbi-bbx-c3d bbi-px-star" />
          <span class="bbi-bbx-c3d bbi-px-body">
            <span class="bbi-bbx-f3d bbi-px-face bbi-px-front" /><span class="bbi-bbx-f3d bbi-px-face bbi-px-back" />
            <span class="bbi-bbx-f3d bbi-px-face bbi-px-right" /><span class="bbi-bbx-f3d bbi-px-face bbi-px-left" />
            <span class="bbi-bbx-f3d bbi-px-face bbi-px-bot" /><span class="bbi-bbx-f3d bbi-px-inner" />
          </span>
          <span class="bbi-bbx-c3d bbi-px-lock">
            <span class="bbi-bbx-f3d bbi-px-lk bbi-px-lk-f" /><span class="bbi-bbx-f3d bbi-px-lk bbi-px-lk-t" />
            <span class="bbi-bbx-f3d bbi-px-lk bbi-px-lk-b" /><span class="bbi-bbx-f3d bbi-px-lk bbi-px-lk-l" />
            <span class="bbi-bbx-f3d bbi-px-lk bbi-px-lk-r" />
          </span>
          <span class="bbi-bbx-c3d bbi-px-lid-anchor">
            <span class="bbi-bbx-c3d bbi-px-lid-hinge">
              <span class="bbi-bbx-c3d bbi-px-lid-box">
                <span class="bbi-bbx-f3d bbi-px-lface bbi-px-lfront" /><span class="bbi-bbx-f3d bbi-px-lface bbi-px-lback" />
                <span class="bbi-bbx-f3d bbi-px-lface bbi-px-lright" /><span class="bbi-bbx-f3d bbi-px-lface bbi-px-lleft" />
                <span class="bbi-bbx-f3d bbi-px-lface bbi-px-ltop" /><span class="bbi-bbx-f3d bbi-px-lface bbi-px-lbot" />
              </span>
            </span>
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 5. 复古火漆信封 -->
  <span v-else-if="skin === 'wax-envelope'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-we-asm">
          <span class="bbi-bbx-f3d bbi-we-back" />
          <span class="bbi-bbx-f3d bbi-we-edge-t" /><span class="bbi-bbx-f3d bbi-we-edge-b" />
          <span class="bbi-bbx-f3d bbi-we-edge-l" /><span class="bbi-bbx-f3d bbi-we-edge-r" />
          <span class="bbi-bbx-f3d bbi-we-card">✦</span>
          <span class="bbi-bbx-f3d bbi-we-front"><span class="bbi-we-stamp">✉</span></span>
          <span class="bbi-bbx-c3d bbi-we-flap-anchor">
            <span class="bbi-we-flap">
              <span class="bbi-we-flap-tri" />
              <span class="bbi-we-wax-stack">
                <span class="bbi-we-wl bbi-we-wl1" /><span class="bbi-we-wl bbi-we-wl2" /><span class="bbi-we-wl bbi-we-wl3">❀</span>
              </span>
            </span>
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 6. 复古磁带盒 -->
  <span v-else-if="skin === 'retro-tape'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-rt-asm">
          <span class="bbi-bbx-f3d bbi-rt-face bbi-rt-front">
            <span class="bbi-rt-label">
              <span class="bbi-rt-win">
                <span class="bbi-rt-reel" /><span class="bbi-rt-tape-mid" /><span class="bbi-rt-reel bbi-rt-reel--r" />
              </span>
            </span>
            <span class="bbi-rt-chin" />
          </span>
          <span class="bbi-bbx-f3d bbi-rt-face bbi-rt-back">
            <span class="bbi-rt-label bbi-rt-label--b">
              <span class="bbi-rt-win">
                <span class="bbi-rt-reel bbi-rt-reel--r" /><span class="bbi-rt-tape-mid" /><span class="bbi-rt-reel" />
              </span>
            </span>
            <span class="bbi-rt-chin" />
          </span>
          <span class="bbi-bbx-f3d bbi-rt-face bbi-rt-top" /><span class="bbi-bbx-f3d bbi-rt-face bbi-rt-bot" />
          <span class="bbi-bbx-f3d bbi-rt-face bbi-rt-left" /><span class="bbi-bbx-f3d bbi-rt-face bbi-rt-right" />
        </span>
      </span>
    </span>
  </span>

  <!-- 7. 抹茶拍立得机 -->
  <span v-else-if="skin === 'polaroid-cam'" class="bbi-bbx-view3d" aria-hidden="true">
    <span class="bbi-bbx-float3d">
      <span class="bbi-bbx-tilt3d" :style="tiltStyle">
        <span class="bbi-bbx-c3d bbi-pc-asm">
          <span class="bbi-bbx-f3d bbi-pc-photo" />
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-front">
            <span class="bbi-pc-led" /><span class="bbi-pc-flash" /><span class="bbi-pc-stripe" />
            <span class="bbi-pc-lens-stack">
              <span class="bbi-pc-lr bbi-pc-lr1" /><span class="bbi-pc-lr bbi-pc-lr2" />
              <span class="bbi-pc-lr bbi-pc-lr3" /><span class="bbi-pc-lr bbi-pc-lr4" />
              <span class="bbi-pc-lr bbi-pc-lr5" /><span class="bbi-pc-lr bbi-pc-lr6" />
            </span>
          </span>
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-back" />
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-right" />
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-left" />
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-top">
            <span class="bbi-pc-shutter">
              <span class="bbi-pc-sh bbi-pc-sh1" /><span class="bbi-pc-sh bbi-pc-sh2" /><span class="bbi-pc-sh bbi-pc-sh3" />
            </span>
          </span>
          <span class="bbi-bbx-f3d bbi-pc-face bbi-pc-bot" />
        </span>
      </span>
    </span>
  </span>

  <!-- 8. 原有 · 白金典藏礼盒（100% 原版结构与样式） -->
  <span v-else-if="skin === 'cube'" class="bbi-bbx-cube-view" aria-hidden="true">
    <span class="bbi-bbx-cube-float">
      <span class="bbi-bbx-tilt" :style="tiltStyle">
        <span class="bbi-bbx-box3d">
          <span class="bbi-bbx-box3d__core" />
          <span class="bbi-bbx-box3d__body">
            <span class="bbi-bbx-bface bbi-bbx-bfront"><span class="bbi-bbx-bemblem">✦</span></span>
            <span class="bbi-bbx-bface bbi-bbx-bright" />
            <span class="bbi-bbx-bface bbi-bbx-bleft" />
            <span class="bbi-bbx-bface bbi-bbx-bback" />
            <span class="bbi-bbx-bface bbi-bbx-bbottom" />
          </span>
          <span class="bbi-bbx-box3d__lid">
            <span class="bbi-bbx-lface bbi-bbx-ltop"><span class="bbi-bbx-lbow" /></span>
            <span class="bbi-bbx-lface bbi-bbx-lfront" />
            <span class="bbi-bbx-lface bbi-bbx-lright" />
            <span class="bbi-bbx-lface bbi-bbx-lleft" />
            <span class="bbi-bbx-lface bbi-bbx-lback" />
          </span>
        </span>
      </span>
    </span>
  </span>

  <!-- 9. 原有 · 精灵球扭蛋（100% 原版结构与样式，含十字星芒与红灯按钮） -->
  <span v-else-if="skin === 'gacha'" class="bbi-bbx-gacha-stage" aria-hidden="true">
    <span class="bbi-bbx-gacha-ring" />
    <span class="bbi-bbx-gacha-orb" :style="tiltStyle">
      <span class="bbi-bbx-gacha-flare" />
      <span class="bbi-bbx-gacha-top" />
      <span class="bbi-bbx-gacha-bot" />
      <span class="bbi-bbx-gacha-belt">
        <span class="bbi-bbx-gacha-btn">
          <span class="bbi-bbx-gacha-core" />
        </span>
      </span>
    </span>
  </span>

  <!-- 10. 原有 · 星夜金平糖魔盒（100% 原版结构、三重星轨与蓝紫星夜 12 尖角星晶） -->
  <span v-else class="bbi-bbx-orrery-stage" aria-hidden="true">
    <span class="bbi-bbx-orrery-cosmos" />
    <span class="bbi-bbx-orrery-asm" :style="tiltStyle">
      <span class="bbi-bbx-oring bbi-bbx-oring--outer" />
      <span class="bbi-bbx-oring bbi-bbx-oring--mid" />
      <span class="bbi-bbx-oring bbi-bbx-oring--inner" />
      <canvas ref="polyCanvasRef" class="bbi-bbx-poly" width="164" height="164" />
    </span>
  </span>
</template>
