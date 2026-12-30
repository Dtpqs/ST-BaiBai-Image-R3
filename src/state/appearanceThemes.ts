/**
 * 柏宝绘·二创冬雪版 —— 独立美化设置：内置挂件样式元数据与类型定义。
 *
 * 定位：
 * - 队列挂件：屏幕角落的无矩形底板艺术小摆件（靠微动效与小数字角标提醒，点击展开队列详情）；
 * - 折叠挂件：嵌在楼层段落间的纤薄装饰挂件（高 26~30px、宽自适应 min(100%, 460px)，不塞截断英文 tag）；
 * - 精选 10 套独立造型挂件（含 3 套盲盒主题衍生款）+ 1 套原版极简，支持一键成套或自由混搭。
 */

import {
  CONCRETE_BONUS_BOX_THEMES,
  isConcreteBonusBoxTheme,
  type BonusBoxTheme,
  type ConcreteBonusBoxTheme,
} from '@/autoTag/bonusPresets';

export type AppearanceSlot = 'queue' | 'bar' | 'bonus';

export type QueueBarPosition = 'top-right' | 'top-center' | 'bottom-right' | 'bottom-center';

/** 挂件空闲时的表现：quick = 常驻快捷动作与队列状态合体；auto_hide = 仅在生图/写词时浮现（旧版习惯） */
export type QueueBarIdleMode = 'quick' | 'auto_hide';

export const QUEUE_BAR_IDLE_MODES: readonly { value: QueueBarIdleMode; label: string }[] = [
  { value: 'auto_hide', label: '仅出图时显示' },
  { value: 'quick', label: '常驻完整功能' },
];

export type BuiltinAppearanceThemeId =
  | 'default'
  | 'snow-frost'
  | 'summer-lantern'
  | 'ink-fan'
  | 'pixel-spirit'
  | 'vintage-ticket'
  | 'retro-cassette'
  | 'matcha-polaroid'
  | 'pearl-ribbon'
  | 'star-moon'
  | 'gacha-ball';

export interface BuiltinAppearanceThemeMeta {
  id: BuiltinAppearanceThemeId;
  name: string;
  tagline: string;
  /** 分类小标注（如「盲盒同主题」「中式古风」「微动效」） */
  badge?: string;
  /** 仅用于样式列表小色点 */
  swatch: string;
  /** 桌面队列挂件右上角小数字角标色（背景 / 文字） */
  dotColors: [string, string];
  /** 对应的内置 3D 盲盒主题 ID（10 款精选挂件均与 10 款 3D 盲盒一一成套） */
  pairedBonusTheme?: ConcreteBonusBoxTheme;
  /** 对应 3D 盲盒的展示名称 */
  pairedBonusName?: string;
}

export const QUEUE_BAR_POSITIONS: readonly { value: QueueBarPosition; label: string }[] = [
  { value: 'top-right', label: '右上角停靠' },
  { value: 'top-center', label: '顶部居中' },
  { value: 'bottom-right', label: '右下角停靠' },
  { value: 'bottom-center', label: '底部居中' },
];

/** 原版极简 + 10 款精选实体挂件（队列小摆件 + 楼层纤薄折叠挂件成套呼应）。 */
export const BUILTIN_APPEARANCE_THEMES: readonly BuiltinAppearanceThemeMeta[] = [
  {
    id: 'default',
    name: '极简',
    tagline: '跟随当前酒馆配色的简洁细条与轻胶囊',
    swatch: '#9aa4b2',
    dotColors: ['#5b8de0', '#ffffff'],
  },
  {
    id: 'pearl-ribbon',
    name: '白金缎带',
    tagline: '呼应白金礼盒主题：微摆珍珠香槟丝带结 + 纯净丝绸细缎带',
    badge: '白金主题',
    swatch: '#ebd29e',
    dotColors: ['#d8b264', '#3a280c'],
    pairedBonusTheme: 'cube',
    pairedBonusName: '白金典藏礼盒',
  },
  {
    id: 'star-moon',
    name: '星月垂铃',
    tagline: '呼应星夜魔盒主题：镂空鎏金新月垂双星 + 纯净星月细金链',
    badge: '星夜主题',
    swatch: '#9ea8ff',
    dotColors: ['#e8c26e', '#1a1634'],
    pairedBonusTheme: 'orrery',
    pairedBonusName: '星夜金平糖魔盒',
  },
  {
    id: 'gacha-ball',
    name: '精灵扭蛋',
    tagline: '呼应精灵球扭蛋主题：微晃红白烤漆挂坠 + 纯净红白发光细带',
    badge: '扭蛋主题',
    swatch: '#ee4654',
    dotColors: ['#ff4252', '#ffffff'],
    pairedBonusTheme: 'gacha',
    pairedBonusName: '精灵球特典扭蛋',
  },
  {
    id: 'pixel-spirit',
    name: '像素吃豆人',
    tagline: '8-bit 黄脸吃豆人与粉萌小幽灵 + 双蓝像素虚线吃豆小径',
    badge: '像素',
    swatch: '#ffd93d',
    dotColors: ['#ffd93d', '#241908'],
    pairedBonusTheme: 'pixel-chest',
    pairedBonusName: '像素星光宝箱',
  },
  {
    id: 'snow-frost',
    name: '冬雪霜霁',
    tagline: '雪夜叠层雪松水晶球 + 26px 轻薄飘雪霜线',
    badge: '招牌',
    swatch: '#8ec4ff',
    dotColors: ['#4b8fe8', '#ffffff'],
    pairedBonusTheme: 'snow-globe',
    pairedBonusName: '冬雪水晶球',
  },
  {
    id: 'summer-lantern',
    name: '夏夜暖灯',
    tagline: '麻绳萤火玻璃瓶 + 错落垂坠精灵暖灯串',
    swatch: '#ffd466',
    dotColors: ['#f09c38', '#1c140a'],
    pairedBonusTheme: 'firefly-jar',
    pairedBonusName: '夏夜萤火瓶',
  },
  {
    id: 'ink-fan',
    name: '墨韵折扇',
    tagline: '洒金水墨微摇折扇 + 28px 宣纸双木轴朱砂卷轴',
    badge: '古风',
    swatch: '#6b9d95',
    dotColors: ['#b8362e', '#fff6f0'],
    pairedBonusTheme: 'ink-scroll',
    pairedBonusName: '丹青水墨手卷',
  },
  {
    id: 'vintage-ticket',
    name: '旧日票根',
    tagline: '立体纸艺便签叠 + 28px 复古半圆凹槽撕口票根',
    swatch: '#e0c496',
    dotColors: ['#9e5432', '#fbf3e4'],
    pairedBonusTheme: 'wax-envelope',
    pairedBonusName: '旧日信封',
  },
  {
    id: 'retro-cassette',
    name: '复古磁带',
    tagline: '双轴运转透明复古磁带 + 28px 复古磁带卷标',
    swatch: '#e58e48',
    dotColors: ['#e58e48', '#1a1617'],
    pairedBonusTheme: 'retro-tape',
    pairedBonusName: '复古磁带盒',
  },
  {
    id: 'matcha-polaroid',
    name: '手账拍立得',
    tagline: '斜贴和纸胶带拍立得相纸 + 28px 方格手账细条',
    swatch: '#84b86c',
    dotColors: ['#5b8c47', '#f6faf2'],
    pairedBonusTheme: 'polaroid-cam',
    pairedBonusName: '抹茶拍立得机',
  },
];

export const BUILTIN_THEME_ID_SET = new Set<string>(BUILTIN_APPEARANCE_THEMES.map(t => t.id));

export function isBuiltinAppearanceTheme(id: string): id is BuiltinAppearanceThemeId {
  return BUILTIN_THEME_ID_SET.has(id);
}

export function getBuiltinAppearanceTheme(id: string): BuiltinAppearanceThemeMeta {
  return BUILTIN_APPEARANCE_THEMES.find(t => t.id === id) ?? BUILTIN_APPEARANCE_THEMES[0];
}

export interface BuiltinAppearanceSuite {
  themeId: BuiltinAppearanceThemeId;
  name: string;
  bonusTheme: ConcreteBonusBoxTheme;
  bonusName: string;
  swatch: string;
}

/** 10 套完整的内置三件套（队列挂件 + 折叠挂件 + 3D 盲盒）。 */
export const BUILTIN_APPEARANCE_SUITES: readonly BuiltinAppearanceSuite[] = BUILTIN_APPEARANCE_THEMES.filter(
  (t): t is BuiltinAppearanceThemeMeta & { pairedBonusTheme: ConcreteBonusBoxTheme; pairedBonusName: string } =>
    !!t.pairedBonusTheme && !!t.pairedBonusName,
).map(t => ({
  themeId: t.id,
  name: t.name,
  bonusTheme: t.pairedBonusTheme,
  bonusName: t.pairedBonusName,
  swatch: t.swatch,
}));

export function findAppearanceSuiteByOrnament(id: string): BuiltinAppearanceSuite | null {
  return BUILTIN_APPEARANCE_SUITES.find(s => s.themeId === id) ?? null;
}

export function findAppearanceSuiteByBonus(bonusTheme: string): BuiltinAppearanceSuite | null {
  return BUILTIN_APPEARANCE_SUITES.find(s => s.bonusTheme === bonusTheme) ?? null;
}

/** 查找与指定自定义样式同属一个合集主题包的其他部位条目。 */
export function findCustomBundlePeers(
  packs: readonly CustomAppearancePack[],
  target: CustomAppearancePack,
): CustomAppearancePack[] {
  const key = (target.bundleId || target.bundleName || '').trim();
  if (!key) return [];
  return packs.filter(p => p.id !== target.id && (p.bundleId || p.bundleName || '').trim() === key);
}

/** 聚合自定义多件合集套装（同 bundleId/bundleName 且包含至少 2 个不同部位才算成套）。 */
export interface CustomAppearanceBundle {
  key: string;
  name: string;
  queueId?: string;
  barId?: string;
  bonusId?: string;
}

export function listCustomAppearanceBundles(
  packs: readonly CustomAppearancePack[],
): CustomAppearanceBundle[] {
  const map = new Map<string, CustomAppearanceBundle>();
  for (const p of packs) {
    const key = (p.bundleId || p.bundleName || '').trim();
    if (!key) continue;
    let b = map.get(key);
    if (!b) {
      b = { key, name: (p.bundleName || p.name).trim() || key };
      map.set(key, b);
    }
    if (p.slot === 'queue' && !b.queueId) b.queueId = p.id;
    else if (p.slot === 'bar' && !b.barId) b.barId = p.id;
    else if (p.slot === 'bonus' && !b.bonusId) b.bonusId = p.id;
  }
  const out: CustomAppearanceBundle[] = [];
  for (const b of map.values()) {
    const slots = (b.queueId ? 1 : 0) + (b.barId ? 1 : 0) + (b.bonusId ? 1 : 0);
    if (slots >= 2) out.push(b);
  }
  return out;
}

/** 稳定 32 位 FNV-1a 哈希，保证同一楼层跨刷新抽中同一套外观不乱跳。 */
export function stableAppearanceHash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export type AppearanceRandomMode = 'suite' | 'parts';

export interface AppearanceRandomConfig {
  /** 总开关：是否开启随机外观样式 */
  enabled: boolean;
  /** 互斥模式：suite = 随机整套联动；parts = 分部位单选/多选独立随机（含散件） */
  mode: AppearanceRandomMode;
  /** 分部位模式下的勾选状态（至少勾选 1 项；与 suite 互斥） */
  parts: {
    queue: boolean;
    bar: boolean;
    bonus: boolean;
  };
}

export function appearanceRandomDefaults(): AppearanceRandomConfig {
  return {
    enabled: false,
    mode: 'suite',
    parts: {
      queue: false,
      bar: false,
      bonus: true,
    },
  };
}

/** 用户导入或自建的自定义美化样式条目（单部位：队列挂件 / 折叠挂件 / 盲盒外观）。 */
export interface CustomAppearancePack {
  id: string;
  slot: AppearanceSlot;
  name: string;
  author?: string;
  description?: string;
  animated?: boolean;
  html: string;
  css: string;
  bundleId?: string;
  bundleName?: string;
  createdAt: number;
}

export interface AppearanceSettings {
  /** 是否显示快捷与状态挂件（默认开） */
  queueBarEnabled: boolean;
  /** 挂件空闲时的展示策略：quick = 常驻快捷与状态合体；auto_hide = 仅出图与有掉落时浮现 */
  queueBarIdleMode: QueueBarIdleMode;
  /** 是否允许挂件拖近左右边缘自动贴边并空闲半隐（false = 禁止贴边，停在任意安全位置不缩边） */
  queueBarAutoDock: boolean;
  /** 挂件预设停靠位置（支持自由拖拽，拖拽坐标存本机 localStorage） */
  queueBarPosition: QueueBarPosition;
  /** 当前队列挂件固定样式 ID：内置挂件 ID 或 customPacks[].id */
  queueThemeId: string;
  /** 当前楼层折叠挂件固定样式 ID：内置挂件 ID 或 customPacks[].id */
  foldBarThemeId: string;
  /** 当前自定义盲盒外观包 ID（空串 = 使用内置 3D 盲盒外观） */
  bonusCustomPackId: string;
  /** 统一随机外观样式配置（总开关 + 整套随机 / 分部位单多选互斥） */
  random: AppearanceRandomConfig;
  /** 已导入/自建的自定义美化样式库 */
  customPacks: CustomAppearancePack[];
}

export const APPEARANCE_SLOT_LABELS: Record<AppearanceSlot, string> = {
  queue: '队列挂件',
  bar: '折叠挂件',
  bonus: '盲盒外观',
};

export function appearanceDefaults(): AppearanceSettings {
  return {
    queueBarEnabled: true,
    queueBarIdleMode: 'auto_hide',
    queueBarAutoDock: true,
    queueBarPosition: 'top-right',
    queueThemeId: 'snow-frost',
    foldBarThemeId: 'snow-frost',
    bonusCustomPackId: '',
    random: appearanceRandomDefaults(),
    customPacks: [],
  };
}

export interface ResolvedFloorAppearance {
  queueThemeId: string;
  foldBarThemeId: string;
  bonusSkin: ConcreteBonusBoxTheme;
  bonusCustomPackId: string;
}

/**
 * 统一解析某楼层（或某轮队列任务）实际生效的三部位外观：
 * - 未开随机：严格按三项固定设置走（兼容老数据 boxTheme === 'random'）；
 * - 随机套装（suite）：从 10 套内置 + 自定义多件合集套装中按 floorKey 稳定抽取同一套，自定义合集缺件用固定设置兜底；
 * - 分部位随机（parts）：仅对已勾选的部位从「内置 + 该部位全部自定义（含散件）」独立抽取，未勾选部位保持固定设置。
 */
export function resolveFloorAppearance(
  appearance: AppearanceSettings,
  bonusBoxTheme: BonusBoxTheme,
  floorKey: string,
): ResolvedFloorAppearance {
  const baseQueue = appearance.queueThemeId || 'snow-frost';
  const baseBar = appearance.foldBarThemeId || 'snow-frost';
  const baseBonusCustom =
    appearance.bonusCustomPackId &&
    appearance.customPacks.some(p => p.slot === 'bonus' && p.id === appearance.bonusCustomPackId)
      ? appearance.bonusCustomPackId
      : '';
  const baseBonusSkin: ConcreteBonusBoxTheme = isConcreteBonusBoxTheme(bonusBoxTheme)
    ? bonusBoxTheme
    : CONCRETE_BONUS_BOX_THEMES[
        stableAppearanceHash(`${floorKey}:legacy-bonus`) % CONCRETE_BONUS_BOX_THEMES.length
      ];

  const rand = appearance.random;
  if (!rand?.enabled) {
    return {
      queueThemeId: baseQueue,
      foldBarThemeId: baseBar,
      bonusSkin: baseBonusSkin,
      bonusCustomPackId: baseBonusCustom,
    };
  }

  if (rand.mode === 'suite') {
    const customBundles = listCustomAppearanceBundles(appearance.customPacks);
    const totalSuites = BUILTIN_APPEARANCE_SUITES.length + customBundles.length;
    if (totalSuites <= 0) {
      return {
        queueThemeId: baseQueue,
        foldBarThemeId: baseBar,
        bonusSkin: baseBonusSkin,
        bonusCustomPackId: baseBonusCustom,
      };
    }
    const idx = stableAppearanceHash(`${floorKey}:suite`) % totalSuites;
    if (idx < BUILTIN_APPEARANCE_SUITES.length) {
      const s = BUILTIN_APPEARANCE_SUITES[idx];
      return {
        queueThemeId: s.themeId,
        foldBarThemeId: s.themeId,
        bonusSkin: s.bonusTheme,
        bonusCustomPackId: '',
      };
    }
    const cb = customBundles[idx - BUILTIN_APPEARANCE_SUITES.length];
    return {
      queueThemeId: cb.queueId || baseQueue,
      foldBarThemeId: cb.barId || baseBar,
      bonusSkin: baseBonusSkin,
      bonusCustomPackId: cb.bonusId || baseBonusCustom,
    };
  }

  // mode === 'parts'：分部位单选 / 多选（含散件）
  let queueThemeId = baseQueue;
  if (rand.parts.queue) {
    const pool = [
      ...BUILTIN_APPEARANCE_SUITES.map(s => s.themeId),
      ...appearance.customPacks.filter(p => p.slot === 'queue').map(p => p.id),
    ];
    if (pool.length) {
      queueThemeId = pool[stableAppearanceHash(`${floorKey}:queue`) % pool.length];
    }
  }

  let foldBarThemeId = baseBar;
  if (rand.parts.bar) {
    const pool = [
      ...BUILTIN_APPEARANCE_SUITES.map(s => s.themeId),
      ...appearance.customPacks.filter(p => p.slot === 'bar').map(p => p.id),
    ];
    if (pool.length) {
      foldBarThemeId = pool[stableAppearanceHash(`${floorKey}:bar`) % pool.length];
    }
  }

  let bonusSkin = baseBonusSkin;
  let bonusCustomPackId = baseBonusCustom;
  if (rand.parts.bonus) {
    const customBonuses = appearance.customPacks.filter(p => p.slot === 'bonus');
    const totalPool = CONCRETE_BONUS_BOX_THEMES.length + customBonuses.length;
    if (totalPool > 0) {
      const idx = stableAppearanceHash(`${floorKey}:bonus`) % totalPool;
      if (idx < CONCRETE_BONUS_BOX_THEMES.length) {
        bonusSkin = CONCRETE_BONUS_BOX_THEMES[idx];
        bonusCustomPackId = '';
      } else {
        bonusCustomPackId = customBonuses[idx - CONCRETE_BONUS_BOX_THEMES.length].id;
      }
    }
  }

  return {
    queueThemeId,
    foldBarThemeId,
    bonusSkin,
    bonusCustomPackId,
  };
}
