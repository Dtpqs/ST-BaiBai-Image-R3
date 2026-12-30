/**
 * 剧情实体媒介卡（叠加开关）+ NAI V5 实景文字正负双向解封 + 纯静物/空镜三层反人脸污染护盾。
 *
 * 设计理念：
 * - 不新增冗余导演模式，而是以轻量叠加开关无缝融入「默认」「漫画分镜」及自定义模式（嬷系三档自动让位），
 *   完整保留漫画分镜与默认模式的叙事故事感；
 * - 乐高积木式实体媒介卡（PropCardMeta）：5 版式 × 7 材质 × 7 装帧边饰 × 4 印章风格 × 活强调色/条码，
 *   全字段容错兜底，跨古今中外题材零穿越；
 * - NAI V5 实景文字「正负双向按需解封」：正向精准剥离 `no text`/`textless`，负面精准剥离实景文字压制词，
 *   死守防伪水印负面词；
 * - 纯静物/空镜「三层反人脸护盾」：当单张图为纯无人静物或仅手部入画特写时，临时净化人像画师串里的五官/脸部词、
 *   温和提权 `no humans`、并在负面自动补齐反人脸护盾（有手入画时只防脸不防手），彻底根治试卷/餐桌长出半张脸。
 */

import type { ChatMsg } from '@/api/client';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { Orientation } from '@/backends/size';
import {
  PROP_STYLE_PRESETS,
  UNIVERSAL_PRESET_IDS,
  type PropStylePresetDef,
} from '@/autoTag/propCardPresets';

export type { PropStylePresetDef };

/** 防止卡片文案里混入内层协议标签破坏正文解析。 */
const PROP_FORBIDDEN_TAG_RE =
  /<\/?(?:bbi_image|tag|nl|negative|characters|size|type|layout|bonus|prop)\b[^>]*>/gi;

export type PropCardLayout = 'record' | 'split' | 'frame' | 'excerpt' | 'terminal';
export type PropCardMaterial =
  | 'clean'
  | 'aged'
  | 'parchment'
  | 'kraft'
  | 'grid'
  | 'dark'
  | 'glass'
  | 'lacquer'
  | 'silk';
export type PropCardEdge =
  | 'plain'
  | 'serrated'
  | 'notched'
  | 'punched'
  | 'taped'
  | 'double'
  | 'bezel'
  | 'stitched'
  | 'scroll'
  | 'film';
export type PropCardStampStyle = 'round' | 'square' | 'rect' | 'postmark';

/** 40 套四大时代专属实体外壳 ID（每时代 10 套，跨时代零换皮复用；缺省时自动走原版乐高引擎）。 */
export type PropCardSkin =
  // 现代都市 (10)
  | 'm_phone'
  | 'm_vinyl'
  | 'm_acrylic'
  | 'm_binder'
  | 'm_polaroid'
  | 'm_receipt'
  | 'm_ticket'
  | 'm_film'
  | 'm_magazine'
  | 'm_window'
  // 古代东方 (10)
  | 'a_lantern'
  | 'a_zouzhe'
  | 'a_fanstand'
  | 'a_jade'
  | 'a_scroll'
  | 'a_book'
  | 'a_lacquer'
  | 'a_letter'
  | 'a_porcelain'
  | 'a_bamboo'
  // 西幻复古 (10)
  | 'f_arch'
  | 'f_envelope'
  | 'f_tarot'
  | 'f_stamp'
  | 'f_velvet'
  | 'f_specimen'
  | 'f_brass'
  | 'f_news'
  | 'f_bounty'
  | 'f_alchemy'
  // 科幻赛博 (10)
  | 's_hud'
  | 's_blueprint'
  | 's_chip'
  | 's_crt'
  | 's_lab'
  | 's_badge'
  | 's_hazard'
  | 's_neon'
  | 's_md'
  | 's_bio';

/** 基础款纸品/相纸乐高边角固定附件（古风自动屏蔽防穿越）。 */
export type PropCardMount = 'none' | 'tape' | 'pin' | 'clip';

/** 乐高底色/材质微调色系（同款专属外壳反复抽到时自动错色防审美疲劳）。 */
export type PropCardTone =
  | 'default'
  | 'cream'
  | 'obsidian'
  | 'emerald'
  | 'royal'
  | 'amber'
  | 'rose'
  | 'kraft'
  | 'dot'
  | 'lined';

export const PROP_CARD_SKINS: readonly PropCardSkin[] = [
  'm_phone',
  'm_vinyl',
  'm_acrylic',
  'm_binder',
  'm_polaroid',
  'm_receipt',
  'm_ticket',
  'm_film',
  'm_magazine',
  'm_window',
  'a_lantern',
  'a_zouzhe',
  'a_fanstand',
  'a_jade',
  'a_scroll',
  'a_book',
  'a_lacquer',
  'a_letter',
  'a_porcelain',
  'a_bamboo',
  'f_arch',
  'f_envelope',
  'f_tarot',
  'f_stamp',
  'f_velvet',
  'f_specimen',
  'f_brass',
  'f_news',
  'f_bounty',
  'f_alchemy',
  's_hud',
  's_blueprint',
  's_chip',
  's_crt',
  's_lab',
  's_badge',
  's_hazard',
  's_neon',
  's_md',
  's_bio',
];

export const PROP_SKIN_LABELS: Record<PropCardSkin, string> = {
  m_phone: '现代 · 手机原生消息卡',
  m_vinyl: '现代 · 黑胶唱片封套',
  m_acrylic: '现代 · 高透亚克力透卡',
  m_binder: '现代 · 活页金属线圈手账',
  m_polaroid: '现代 · 拍立得相纸留影',
  m_receipt: '现代 · 锯齿热敏小票',
  m_ticket: '现代 · 双联检票票根',
  m_film: '现代 · 35mm 电影胶片',
  m_magazine: '现代 · 潮流杂志画报封面',
  m_window: '现代 · 桌面毛玻璃窗口',
  a_lantern: '古代 · 朱檐垂穗雕花宫灯',
  a_zouzhe: '古代 · 宫廷折页奏折',
  a_fanstand: '古代 · 扇面紫檀博古插屏',
  a_jade: '古代 · 雕花温润古玉腰牌',
  a_scroll: '古代 · 青绿素绢檀木挂轴',
  a_book: '古代 · 古籍四目线装书册',
  a_lacquer: '古代 · 玄黑大漆描金匣',
  a_letter: '古代 · 红栏朱砂方印手札',
  a_porcelain: '古代 · 青花缠枝莲瓷板画',
  a_bamboo: '古代 · 编绳青竹简牍画卷',
  f_arch: '西幻 · 巴洛克鎏金拱门框',
  f_envelope: '西幻 · 火漆封蜡三角信封',
  f_tarot: '西幻 · 神秘学塔罗金箔牌',
  f_stamp: '西幻 · 真锯齿花边纪念邮票',
  f_velvet: '西幻 · 丝绒歌剧包厢请柬',
  f_specimen: '西幻 · 维多利亚博物标本页',
  f_brass: '西幻 · 黄铜铆钉蒸汽铭牌',
  f_news: '西幻 · 复古报头头版剪报',
  f_bounty: '西幻 · 冒险公会羊皮委托令',
  f_alchemy: '西幻 · 炼金星象魔导手稿',
  s_hud: '科幻 · 战术光学 HUD 取景器',
  s_blueprint: '科幻 · 普鲁士蓝晒工程蓝图',
  s_chip: '科幻 · 金手指数据芯片卡',
  s_crt: '科幻 · 复古厚壳 CRT 监视器',
  s_lab: '科幻 · 白境科研高透玻璃',
  s_badge: '科幻 · 挂绳特工权限 ID 卡',
  s_hazard: '科幻 · 黄黑警戒收容物证箱',
  s_neon: '科幻 · 赛博街头霓虹灯箱',
  s_md: '科幻 · 拉丝钛合金磁光碟',
  s_bio: '科幻 · 生物培养舱观测卡',
};

export const PROP_CARD_MOUNTS: readonly PropCardMount[] = ['none', 'tape', 'pin', 'clip'];

export const PROP_MOUNT_LABELS: Record<PropCardMount, string> = {
  none: '无附件（平放）',
  tape: '斜贴和纸胶带',
  pin: '复古立体图钉',
  clip: '金属回形针',
};

export const PROP_CARD_TONES: readonly PropCardTone[] = [
  'default',
  'cream',
  'obsidian',
  'emerald',
  'royal',
  'amber',
  'rose',
  'kraft',
  'dot',
  'lined',
];

export const PROP_TONE_LABELS: Record<PropCardTone, string> = {
  default: '原色默认',
  cream: '奶油暖纸',
  obsidian: '酷黑 / 墨玉',
  emerald: '翡翠 / 祖母绿',
  royal: '皇室深蓝',
  amber: '琥珀 / 田黄',
  rose: '绯红 / 玫瑰',
  kraft: '复古牛皮纸',
  dot: '暖灰点阵纸',
  lined: '横线笔记本',
};

export const PROP_MOUNT_CAPABLE_SKINS: ReadonlySet<PropCardSkin> = new Set([
  'm_polaroid',
  'm_binder',
  'm_receipt',
  'm_ticket',
  'f_specimen',
  'f_news',
  'f_bounty',
  'f_stamp',
  's_blueprint',
]);

export function propSkinEra(skin: PropCardSkin): 'modern' | 'ancient' | 'fantasy' | 'scifi' {
  if (skin.startsWith('a_')) return 'ancient';
  if (skin.startsWith('f_')) return 'fantasy';
  if (skin.startsWith('s_')) return 'scifi';
  return 'modern';
}

export const PROP_CARD_LAYOUTS: readonly PropCardLayout[] = [
  'record',
  'split',
  'frame',
  'excerpt',
  'terminal',
];

export const PROP_CARD_MATERIALS: readonly PropCardMaterial[] = [
  'clean',
  'aged',
  'parchment',
  'kraft',
  'grid',
  'dark',
  'glass',
  'lacquer',
  'silk',
];

export const PROP_CARD_EDGES: readonly PropCardEdge[] = [
  'plain',
  'serrated',
  'notched',
  'punched',
  'taped',
  'double',
  'bezel',
  'stitched',
  'scroll',
  'film',
];

export const PROP_CARD_STAMP_STYLES: readonly PropCardStampStyle[] = [
  'round',
  'square',
  'rect',
  'postmark',
];

export const PROP_LAYOUT_LABELS: Record<PropCardLayout, string> = {
  record: '单据 / 回执 / 清册',
  split: '证件 / 信物分栏卡',
  frame: '拍立得 / 画幅 / 留影',
  excerpt: '书信 / 剪报 / 告示',
  terminal: '光屏 / 通讯终端',
};

export const PROP_MATERIAL_LABELS: Record<PropCardMaterial, string> = {
  clean: '公文白纸',
  aged: '泛黄旧纸',
  parchment: '宣纸 / 羊皮',
  kraft: '牛皮证物卡',
  grid: '方格 / 信纸',
  dark: '暗黑监控终端',
  glass: '清爽现代光屏',
  lacquer: '玄黑鎏金漆匣',
  silk: '月白天青素绢',
};

export const PROP_EDGE_LABELS: Record<PropCardEdge, string> = {
  plain: '利落细框',
  serrated: '热敏锯齿边',
  notched: '检票半圆缺口',
  punched: '档案打孔耳标',
  taped: '胶带贴角微倾',
  double: '古雅双线角纹',
  bezel: '监控取景准星',
  stitched: '古籍线装针脚',
  scroll: '素绢卷轴木杆',
  film: '宽银幕胶片齿孔',
};

export const PROP_STAMP_LABELS: Record<PropCardStampStyle, string> = {
  round: '圆形公章',
  square: '古风朱砂方印',
  rect: '斜盖矩形硬章',
  postmark: '邮戳印记',
};

export interface PropCardMeta {
  layout: PropCardLayout;
  material: PropCardMaterial;
  edge?: PropCardEdge;
  /** 40 套四大时代专属实体外壳 ID；缺省时 100% 走原版乐高积木外壳（存量老卡完全向后兼容）。 */
  skin?: PropCardSkin;
  /** 基础款乐高边角固定附件（和纸胶带 / 立体图钉 / 金属回形针 / 无）。 */
  mount?: PropCardMount;
  /** 乐高底色 / 玉质 / 丝绒 / 纸纹微调变体。 */
  tone?: PropCardTone;
  accent?: string;
  title?: string;
  meta?: string;
  rows?: Array<[string, string]>;
  highlight?: number;
  body?: string;
  stamp?: string;
  stampStyle?: PropCardStampStyle;
  barcode?: string;
}

export interface ResolvedPropCardStyle {
  layout: PropCardLayout;
  material: PropCardMaterial;
  edge: PropCardEdge;
  skin?: PropCardSkin;
  mount: PropCardMount;
  tone: PropCardTone;
  accent: string;
  stampStyle: PropCardStampStyle;
  barcode: string;
}

const LAYOUT_SET = new Set<string>(PROP_CARD_LAYOUTS);
const MATERIAL_SET = new Set<string>(PROP_CARD_MATERIALS);
const EDGE_SET = new Set<string>(PROP_CARD_EDGES);
const STAMP_STYLE_SET = new Set<string>(PROP_CARD_STAMP_STYLES);
const SKIN_SET = new Set<string>(PROP_CARD_SKINS);
const MOUNT_SET = new Set<string>(PROP_CARD_MOUNTS);
const TONE_SET = new Set<string>(PROP_CARD_TONES);

const SKIN_FALLBACK_LM: Record<
  PropCardSkin,
  { layout: PropCardLayout; material: PropCardMaterial; edge: PropCardEdge; accent: string; stampStyle: PropCardStampStyle }
> = {
  m_phone: { layout: 'terminal', material: 'glass', edge: 'plain', accent: '#3b82f6', stampStyle: 'round' },
  m_vinyl: { layout: 'frame', material: 'dark', edge: 'plain', accent: '#f59e0b', stampStyle: 'round' },
  m_acrylic: { layout: 'frame', material: 'glass', edge: 'plain', accent: '#6366f1', stampStyle: 'round' },
  m_binder: { layout: 'record', material: 'grid', edge: 'punched', accent: '#f59e0b', stampStyle: 'rect' },
  m_polaroid: { layout: 'frame', material: 'clean', edge: 'taped', accent: '#0f766e', stampStyle: 'round' },
  m_receipt: { layout: 'record', material: 'clean', edge: 'serrated', accent: '#0f766e', stampStyle: 'round' },
  m_ticket: { layout: 'record', material: 'aged', edge: 'notched', accent: '#b45309', stampStyle: 'postmark' },
  m_film: { layout: 'frame', material: 'dark', edge: 'film', accent: '#f59e0b', stampStyle: 'rect' },
  m_magazine: { layout: 'excerpt', material: 'clean', edge: 'plain', accent: '#e11d48', stampStyle: 'rect' },
  m_window: { layout: 'terminal', material: 'clean', edge: 'bezel', accent: '#2563eb', stampStyle: 'round' },
  a_lantern: { layout: 'frame', material: 'lacquer', edge: 'plain', accent: '#d9a441', stampStyle: 'square' },
  a_zouzhe: { layout: 'record', material: 'parchment', edge: 'double', accent: '#a83228', stampStyle: 'square' },
  a_fanstand: { layout: 'frame', material: 'silk', edge: 'plain', accent: '#c59750', stampStyle: 'square' },
  a_jade: { layout: 'split', material: 'silk', edge: 'plain', accent: '#2e6b6e', stampStyle: 'square' },
  a_scroll: { layout: 'frame', material: 'silk', edge: 'scroll', accent: '#2e6b6e', stampStyle: 'square' },
  a_book: { layout: 'record', material: 'aged', edge: 'stitched', accent: '#8b4513', stampStyle: 'square' },
  a_lacquer: { layout: 'frame', material: 'lacquer', edge: 'double', accent: '#d4a853', stampStyle: 'square' },
  a_letter: { layout: 'excerpt', material: 'parchment', edge: 'double', accent: '#b52b27', stampStyle: 'square' },
  a_porcelain: { layout: 'frame', material: 'silk', edge: 'double', accent: '#1d4a8e', stampStyle: 'square' },
  a_bamboo: { layout: 'excerpt', material: 'aged', edge: 'scroll', accent: '#7d6130', stampStyle: 'square' },
  f_arch: { layout: 'frame', material: 'lacquer', edge: 'double', accent: '#c9a252', stampStyle: 'postmark' },
  f_envelope: { layout: 'excerpt', material: 'parchment', edge: 'double', accent: '#9e2624', stampStyle: 'postmark' },
  f_tarot: { layout: 'frame', material: 'dark', edge: 'double', accent: '#d4af5e', stampStyle: 'postmark' },
  f_stamp: { layout: 'frame', material: 'aged', edge: 'serrated', accent: '#8b3a2b', stampStyle: 'postmark' },
  f_velvet: { layout: 'frame', material: 'lacquer', edge: 'plain', accent: '#d7af62', stampStyle: 'postmark' },
  f_specimen: { layout: 'record', material: 'aged', edge: 'plain', accent: '#4d6b47', stampStyle: 'postmark' },
  f_brass: { layout: 'record', material: 'lacquer', edge: 'plain', accent: '#c69c52', stampStyle: 'rect' },
  f_news: { layout: 'excerpt', material: 'aged', edge: 'taped', accent: '#57534e', stampStyle: 'postmark' },
  f_bounty: { layout: 'record', material: 'kraft', edge: 'punched', accent: '#9e2220', stampStyle: 'rect' },
  f_alchemy: { layout: 'frame', material: 'dark', edge: 'plain', accent: '#d9b466', stampStyle: 'postmark' },
  s_hud: { layout: 'frame', material: 'dark', edge: 'bezel', accent: '#22d3ee', stampStyle: 'rect' },
  s_blueprint: { layout: 'record', material: 'grid', edge: 'punched', accent: '#38bdf8', stampStyle: 'rect' },
  s_chip: { layout: 'record', material: 'dark', edge: 'bezel', accent: '#a855f7', stampStyle: 'rect' },
  s_crt: { layout: 'terminal', material: 'dark', edge: 'bezel', accent: '#4ade80', stampStyle: 'rect' },
  s_lab: { layout: 'frame', material: 'glass', edge: 'plain', accent: '#0284c7', stampStyle: 'rect' },
  s_badge: { layout: 'split', material: 'dark', edge: 'punched', accent: '#f43f5e', stampStyle: 'rect' },
  s_hazard: { layout: 'record', material: 'kraft', edge: 'plain', accent: '#eab308', stampStyle: 'rect' },
  s_neon: { layout: 'frame', material: 'dark', edge: 'film', accent: '#ff2e93', stampStyle: 'rect' },
  s_md: { layout: 'frame', material: 'clean', edge: 'plain', accent: '#0284c7', stampStyle: 'rect' },
  s_bio: { layout: 'frame', material: 'glass', edge: 'bezel', accent: '#14967f', stampStyle: 'rect' },
};

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const DEFAULT_ACCENT_BY_MATERIAL: Record<PropCardMaterial, string> = {
  clean: '#0f766e',
  aged: '#8b4513',
  parchment: '#a63429',
  kraft: '#991b1b',
  grid: '#2563eb',
  dark: '#38bdf8',
  glass: '#0284c7',
  lacquer: '#d4a853',
  silk: '#2e6b6e',
};

const ANCIENT_ONLY_MATERIALS = new Set<PropCardMaterial>(['parchment', 'lacquer', 'silk']);
const ANCIENT_SAFE_EDGES = new Set<PropCardEdge>(['double', 'stitched', 'scroll', 'plain']);

function cleanPropText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(PROP_FORBIDDEN_TAG_RE, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > maxLen ? text.slice(0, maxLen).trim() : text;
}

function cleanPropBody(raw: unknown, maxLen = 420): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(PROP_FORBIDDEN_TAG_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return '';
  return text.length > maxLen ? text.slice(0, maxLen).trim() : text;
}

function parsePropRows(raw: unknown): Array<[string, string]> {
  if (!Array.isArray(raw)) return [];
  const rows: Array<[string, string]> = [];
  for (const item of raw) {
    if (rows.length >= 8) break;
    if (Array.isArray(item) && item.length >= 2) {
      const k = cleanPropText(item[0], 36);
      const v = cleanPropText(item[1], 120);
      if (k && v) rows.push([k, v]);
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const k = cleanPropText(rec.label ?? rec.key ?? rec.k ?? rec.name, 36);
      const v = cleanPropText(rec.value ?? rec.val ?? rec.v ?? rec.text, 120);
      if (k && v) rows.push([k, v]);
    }
  }
  return rows;
}

function normalizeLayoutValue(raw: unknown, hasRows: boolean, hasBody: boolean): PropCardLayout {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (LAYOUT_SET.has(s)) return s as PropCardLayout;
  if (s === 'receipt' || s === 'dossier' || s === 'card' || s === 'ticket') return 'record';
  if (s === 'id' || s === 'badge' || s === 'profile') return 'split';
  if (s === 'photo' || s === 'polaroid' || s === 'cctv' || s === 'monitor') return 'frame';
  if (s === 'note' || s === 'letter' || s === 'clipping' || s === 'newspaper' || s === 'poster') return 'excerpt';
  if (s === 'screen' || s === 'phone' || s === 'chat' || s === 'social') return 'terminal';
  if (hasRows) return 'record';
  if (hasBody) return 'excerpt';
  return 'frame';
}

function normalizeMaterialValue(raw: unknown, layout: PropCardLayout): PropCardMaterial {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (MATERIAL_SET.has(s)) return s as PropCardMaterial;
  if (s === 'paper' || s === 'white' || s === 'thermal') return 'clean';
  if (s === 'vintage' || s === 'news' || s === 'newsprint' || s === 'old') return 'aged';
  if (s === 'scroll' || s === 'ancient' || s === 'xuan' || s === 'vellum') return 'parchment';
  if (s === 'wood' || s === 'ebony' || s === 'gold' || s === 'box' || s === 'obsidian') return 'lacquer';
  if (s === 'brocade' || s === 'jade' || s === 'celadon' || s === 'linen' || s === 'cloth') return 'silk';
  if (s === 'folder' || s === 'evidence' || s === 'brown') return 'kraft';
  if (s === 'notebook' || s === 'lined' || s === 'memo') return 'grid';
  if (s === 'cctv' || s === 'terminal' || s === 'cyber' || s === 'black') return 'dark';
  if (s === 'screen' || s === 'light' || s === 'ui') return 'glass';
  return layout === 'terminal' ? 'glass' : 'clean';
}

/**
 * 强容错解析实体媒介卡元数据：
 * - 任何缺省/别名/乱填字段平滑归一；
 * - 若所有可读文案字段（title/meta/rows/body/stamp）全空，返回 null 自动降级回普通无框图。
 */
export function normalizePropCard(raw: unknown): PropCardMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;

  const title = cleanPropText(o.title ?? o.heading, 80);
  const meta = cleanPropText(o.meta ?? o.subtitle ?? o.date ?? o.source, 96);
  const rows = parsePropRows(o.rows ?? o.fields ?? o.items);
  const body = cleanPropBody(o.body ?? o.text ?? o.caption ?? o.note, 420);
  const stamp = cleanPropText(o.stamp ?? o.seal, 24);
  const barcodeRaw = cleanPropText(o.barcode ?? o.code, 36);

  if (!title && !meta && !rows.length && !body && !stamp) return null;

  const skinStr = typeof o.skin === 'string' ? o.skin.trim().toLowerCase() : '';
  const skin: PropCardSkin | undefined = SKIN_SET.has(skinStr) ? (skinStr as PropCardSkin) : undefined;
  const skinFallback = skin ? SKIN_FALLBACK_LM[skin] : null;
  const isAncientSkin = skin ? propSkinEra(skin) === 'ancient' : false;

  const hasRawLayout = typeof (o.layout ?? o.type) === 'string' && String(o.layout ?? o.type).trim().length > 0;
  const hasRawMaterial = typeof (o.material ?? o.surface) === 'string' && String(o.material ?? o.surface).trim().length > 0;
  const layout =
    !hasRawLayout && skinFallback
      ? skinFallback.layout
      : normalizeLayoutValue(o.layout ?? o.type, rows.length > 0, Boolean(body));
  const material =
    !hasRawMaterial && skinFallback
      ? skinFallback.material
      : normalizeMaterialValue(o.material ?? o.surface, layout);

  const edgeStr = typeof o.edge === 'string' ? o.edge.trim().toLowerCase() : '';
  let edge: PropCardEdge | undefined = EDGE_SET.has(edgeStr)
    ? (edgeStr as PropCardEdge)
    : skinFallback?.edge;
  // 跨时代边饰防穿越护栏：古风宣纸/漆匣/素绢只允许古韵装帧边饰；纸质单据禁出监控准星 bezel
  if ((ANCIENT_ONLY_MATERIALS.has(material) || isAncientSkin) && edge && !ANCIENT_SAFE_EDGES.has(edge)) {
    edge = material === 'silk' ? 'scroll' : 'double';
  }
  if (layout === 'record' && material !== 'dark' && material !== 'glass' && edge === 'bezel') {
    edge = ANCIENT_ONLY_MATERIALS.has(material) ? 'double' : undefined;
  }

  // 乐高边角附件解析与防穿越护栏（古风皮肤禁搭回形针/胶带/图钉，非基础纸品外壳不强贴附件）
  const mountStr = typeof o.mount === 'string' ? o.mount.trim().toLowerCase() : '';
  let mount: PropCardMount | undefined = MOUNT_SET.has(mountStr) ? (mountStr as PropCardMount) : undefined;
  if (mount && (isAncientSkin || (skin && !PROP_MOUNT_CAPABLE_SKINS.has(skin)))) {
    mount = undefined;
  }
  if (mount && skin && propSkinEra(skin) === 'fantasy' && mount === 'clip' && skin !== 'f_news') {
    mount = 'pin';
  }

  const toneStr = typeof o.tone === 'string' ? o.tone.trim().toLowerCase() : '';
  const tone: PropCardTone | undefined =
    TONE_SET.has(toneStr) && toneStr !== 'default' ? (toneStr as PropCardTone) : undefined;

  const stampStyleStr = typeof o.stampStyle === 'string' ? o.stampStyle.trim().toLowerCase() : '';
  const stampStyle = STAMP_STYLE_SET.has(stampStyleStr)
    ? (stampStyleStr as PropCardStampStyle)
    : undefined;

  const accentRaw = typeof o.accent === 'string' ? o.accent.trim() : '';
  const accent = SAFE_HEX_COLOR_RE.test(accentRaw) ? accentRaw : undefined;

  let highlight: number | undefined;
  if (rows.length > 0 && o.highlight !== undefined && o.highlight !== null && o.highlight !== '') {
    const idx = Math.floor(Number(o.highlight));
    if (Number.isInteger(idx) && idx >= 0 && idx < rows.length) highlight = idx;
  }

  // 古风宣纸/漆匣/素绢或古风专属外壳自动忽略条形码，防小模型意外串联穿越
  const barcode = ANCIENT_ONLY_MATERIALS.has(material) || isAncientSkin ? '' : barcodeRaw;

  const out: PropCardMeta = { layout, material };
  if (skin) out.skin = skin;
  if (edge) out.edge = edge;
  if (mount) out.mount = mount;
  if (tone) out.tone = tone;
  if (accent) out.accent = accent;
  if (title) out.title = title;
  if (meta) out.meta = meta;
  if (rows.length) out.rows = rows;
  if (highlight !== undefined) out.highlight = highlight;
  if (body) out.body = body;
  if (stamp) out.stamp = stamp;
  if (stamp && stampStyle) out.stampStyle = stampStyle;
  if (barcode) out.barcode = barcode;
  return out;
}

/** 按版式与材质补全缺省的边饰、强调色、印章风格与乐高配件，保证轻量模型少填字段照样呈现高定细节。 */
export function resolvePropCardStyle(prop: PropCardMeta): ResolvedPropCardStyle {
  const skin = prop.skin && SKIN_SET.has(prop.skin) ? prop.skin : undefined;
  const skinFallback = skin ? SKIN_FALLBACK_LM[skin] : null;
  const isAncientSkin = skin ? propSkinEra(skin) === 'ancient' : false;
  const layout = prop.layout;
  const material = prop.material;

  let edge: PropCardEdge = prop.edge ?? skinFallback?.edge ?? 'plain';
  if (!prop.edge && !skinFallback) {
    if (material === 'silk') edge = layout === 'split' ? 'plain' : 'scroll';
    else if (material === 'lacquer') edge = 'double';
    else if (material === 'parchment') edge = layout === 'record' ? 'stitched' : 'double';
    else if (layout === 'terminal' || material === 'dark') edge = 'bezel';
    else if (material === 'kraft') edge = 'punched';
    else if (layout === 'frame' && (material === 'clean' || material === 'aged')) edge = 'taped';
    else edge = 'plain';
  }

  let stampStyle: PropCardStampStyle = prop.stampStyle ?? skinFallback?.stampStyle ?? 'round';
  if (!prop.stampStyle && !skinFallback) {
    if (ANCIENT_ONLY_MATERIALS.has(material)) stampStyle = 'square';
    else if (material === 'kraft' || material === 'dark' || layout === 'split') stampStyle = 'rect';
    else if (material === 'aged' && layout === 'excerpt') stampStyle = 'postmark';
    else stampStyle = 'round';
  }

  let mount: PropCardMount = prop.mount ?? 'none';
  if (!prop.mount && skin) {
    if (skin === 'm_polaroid') mount = 'tape';
    else if (skin === 'f_bounty') mount = 'pin';
  }
  if (isAncientSkin || (skin && !PROP_MOUNT_CAPABLE_SKINS.has(skin))) {
    mount = 'none';
  }

  const tone: PropCardTone = prop.tone && TONE_SET.has(prop.tone) ? prop.tone : 'default';

  const accent =
    prop.accent && SAFE_HEX_COLOR_RE.test(prop.accent)
      ? prop.accent
      : skinFallback?.accent ?? DEFAULT_ACCENT_BY_MATERIAL[material];

  const barcode = ANCIENT_ONLY_MATERIALS.has(material) || isAncientSkin ? '' : (prop.barcode ?? '');
  return { layout, material, edge, ...(skin ? { skin } : {}), mount, tone, accent, stampStyle, barcode };
}

/** 实体媒介卡摘要标题（用于折叠条与可读提示词头）。 */
export function propCardSummaryTitle(prop: PropCardMeta): string {
  if (prop.title) return prop.title;
  if (prop.meta) return prop.meta;
  if (prop.rows?.length) return `${prop.rows[0][0]}：${prop.rows[0][1]}`;
  if (prop.body) return prop.body.slice(0, 28);
  return PROP_LAYOUT_LABELS[prop.layout];
}

/* ============ 纯静物 / 空镜「三层反人脸污染护盾」（根治重人像画师串在特写里长脸） ============ */

export type NoHumansShieldMode = 'none' | 'no_face_keep_hands' | 'strict_no_humans';

const EXPLICIT_PERSON_COUNT_RE =
  /\b(?:1girl|1boy|[2-9]\+?(?:girls?|boys?)|multiple\s+(?:girls|boys)|couple|crowd|female\s+focus|male\s+focus|upper\s+body|full\s+body|cowboy\s+shot|portrait|selfie)\b/i;

const STILL_LIFE_HINT_RE =
  /\b(?:still\s+life|object\s+focus|food\s+focus|text\s+focus|scenery)\b/i;

const HAND_INTENT_RE =
  /\b(?:pov\s+hands?|hands?|fingers?|fingertips?|thumb|holding|wrist|sleeves?|gloves?|gloved\s+hand)\b/i;

/**
 * 精准识别本张图是否需要启用「纯静物/空镜反人脸护盾」：
 * - 有任何 characters[] 或人物计数词时恒返回 'none'，绝不误伤正常人物画；
 * - 显式含 `no humans`（或带实体卡且标明静物/物体特写且无人）时激活：
 *   · 含手部入画词（如拿试卷/端杯子）→ 'no_face_keep_hands'（只防脸/眼，保护手指）；
 *   · 完全无人静物/空镜（如餐桌煎蛋面、纯风景）→ 'strict_no_humans'（人/脸/眼/手全防）。
 */
export function detectNoHumansShieldMode(
  prompt: string,
  nl = '',
  characters: readonly ImageCharacterPrompt[] = [],
  hasPropCard = false,
): NoHumansShieldMode {
  if (characters.length > 0) return 'none';
  if (EXPLICIT_PERSON_COUNT_RE.test(prompt)) return 'none';

  const hasExplicitNoHumans = /\bno\s+humans\b/i.test(prompt);
  const hasStillLifeProp =
    hasPropCard &&
    STILL_LIFE_HINT_RE.test(prompt) &&
    !/\b(?:girl|boy|woman|man|person|people|silhouette|character)\b/i.test(prompt);

  if (!hasExplicitNoHumans && !hasStillLifeProp) return 'none';

  const combined = `${prompt}\n${nl}`;
  return HAND_INTENT_RE.test(combined) ? 'no_face_keep_hands' : 'strict_no_humans';
}

/**
 * 仅在纯无人静物/空镜发请求瞬间，临时剥离人像画师串与质量词里的五官/妆容/皮肤/人像主体标签：
 * - 支持拆解 `weight::a, b, c::` 复合权重块，只剥人像修脸词，完整保留同块里的光影/色调词且绝不留残缺 `::`；
 * - 100% 保留 `artist:xxx`、笔触、光影与色彩画风词，并保留 Q 串原本的 `chibi` 萌系画风；
 * - 绝不改动用户画师串原库。
 */
const ARTIST_FACE_PORTRAIT_PATTERNS: readonly RegExp[] = [
  /^(?:1girl|1boy|solo|girl|boy|woman|man|female|male|human|anime\s+girl|anime\s+boy|bjd|doll)$/i,
  /^(?:portrait|headshot|bust|upper\s+body|cowboy\s+shot|close-?up\s+portrait|face\s+focus|eye\s+focus)$/i,
  /^(?:[a-z0-9-]+\s+){0,3}(?:face|eyes?|eyelash(?:es)?|eyelids?|eyebrows?|pupils?|iris|sclera|nose|lips?|mouth|teeth|tongue|cheeks?|chin|jaw(?:line)?|forehead|neck|collarbone|ears?|skin|hair|bangs|ahoge)$/i,
  /^(?:skin\s+texture|hair\s+strands?|floating\s+hair|double\s+eyelids?|aegyo\s+sal|lip\s+gloss|blush\s+stickers|beauty\s+mark|parted\s+lips|looking\s+at\s+viewer|eye\s+contact|head\s+tilt|facial\s+expression)$/i,
  /^(?:makeup|lipstick|blush|eyeshadow|eyeliner|mascara|freckles|mole|gaze|stare|smile|expression)$/i,
];

function isFacePortraitToken(rawToken: string): boolean {
  const token = rawToken.trim();
  if (!token) return true;
  // 带 artist: 前缀或明确画风/构图/Q版词一律保留
  if (/artist:/i.test(token)) return false;
  const unwrapped = token.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
  if (!unwrapped) return true;
  return ARTIST_FACE_PORTRAIT_PATTERNS.some(re => re.test(unwrapped));
}

/** 按顶层逗号切分提示词（尊重 `weight::a, b::` 内部逗号，并拆分无逗号紧邻的多个权重块）。 */
function splitTopLevelNaiTags(input: string): string[] {
  const out: string[] = [];
  let buf = '';
  let i = 0;
  let inWeightBlock = false;
  while (i < input.length) {
    if (!inWeightBlock) {
      const weightMatch = input.slice(i).match(/^-?\d+(?:\.\d+)?::/);
      if (weightMatch && buf.trim() === '') {
        inWeightBlock = true;
        buf += weightMatch[0];
        i += weightMatch[0].length;
        continue;
      }
      if (input[i] === ',') {
        if (buf.trim()) out.push(buf.trim());
        buf = '';
        i += 1;
        continue;
      }
      buf += input[i];
      i += 1;
    } else {
      if (input[i] === ':' && input[i + 1] === ':') {
        buf += '::';
        i += 2;
        inWeightBlock = false;
        // 兼容无逗号连续拼接权重块（如 `0.8::artist:a :: 0.6::artist:b ::`）
        let peek = i;
        while (peek < input.length && /\s/.test(input[peek])) peek += 1;
        if (/^-?\d+(?:\.\d+)?::/.test(input.slice(peek))) {
          if (buf.trim()) out.push(buf.trim());
          buf = '';
          i = peek;
        }
        continue;
      }
      buf += input[i];
      i += 1;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/**
 * 权重块安全的 NAI 提示词过滤器（共用底座）：
 * 1. 若一个 `weight::...::` 块里没有任何词命中 `shouldDrop`，原样逐字节保留（绝不误删 `0.8::artist:jun98 ::` 末尾的数字防爆空格或 `_`！）；
 * 2. 若块内部分词被剥除后需要重组，且保留的最后一个词以数字结尾（或原块本就带尾空格），强制在 `::` 前保留 1 个保护空格，
 *    彻底杜绝 `artist:jun98::` 被 NAI 解析为 `98::` 巨额权重导致画面爆马赛克乱码！
 */
function filterNaiTagList(
  tagSegment: string,
  shouldDrop: (rawToken: string) => boolean,
): string {
  if (!tagSegment.trim()) return tagSegment;
  const segments = splitTopLevelNaiTags(tagSegment);
  const kept: string[] = [];

  for (const seg of segments) {
    const weightMatch = seg.match(/^(-?\d+(?:\.\d+)?::)([\s\S]*?)(::)$/);
    if (weightMatch) {
      const [, prefix, inner, suffix] = weightMatch;
      const rawParts = inner.split(',');
      const keptParts: string[] = [];
      let droppedAny = false;
      for (const part of rawParts) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        if (shouldDrop(trimmed)) {
          droppedAny = true;
        } else {
          keptParts.push(trimmed);
        }
      }
      if (!droppedAny) {
        // 零改动时逐字节原样放行，100% 保护原有空格、下划线与任何合法语法
        kept.push(seg);
      } else if (keptParts.length > 0) {
        const joined = keptParts.join(', ');
        const needsGuardSpace = /\d$/.test(joined) || /\s+$/.test(inner);
        kept.push(`${prefix}${joined}${needsGuardSpace ? ' ' : ''}${suffix}`);
      }
      continue;
    }
    if (!shouldDrop(seg)) kept.push(seg);
  }
  return kept.join(', ');
}

export function stripFacePortraitTagsFromArtist(artistPrompt: string): string {
  return filterNaiTagList(artistPrompt, isFacePortraitToken);
}

/** 提权正向里的 `no humans` 至 1.4 权重（并去除残余重复裸词），压住强修脸画师串的惯性人脸倾向。 */
export function boostNoHumansInPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return '1.4::no humans::';
  // 已经带权重（如 1.2::no humans::）则保持用户显式权重原样
  if (/\d+(?:\.\d+)?::[^:]*\bno\s+humans\b/i.test(trimmed)) return trimmed;
  if (/\bno\s+humans\b/i.test(trimmed)) {
    return trimmed.replace(/\bno\s+humans\b/i, '1.4::no humans::');
  }
  return `1.4::no humans::, ${trimmed}`;
}

/** 剥除提示词里独立的 `no humans`（便于将其提权并置顶到画师串之前抢占第一注意力）。 */
export function extractLeadingNoHumansPrompt(prompt: string): { lead: string; rest: string } {
  const trimmed = prompt.trim();
  const weightedMatch = trimmed.match(/(-?\d+(?:\.\d+)?::[^:]*\bno\s+humans\b[^:]*::)/i);
  if (weightedMatch) {
    const lead = weightedMatch[1].trim();
    const rest = trimmed
      .replace(weightedMatch[1], '')
      .replace(/(?:^|,\s*),\s*/g, ', ')
      .replace(/^,\s*|,\s*$/g, '')
      .trim();
    return { lead, rest };
  }
  const rest = trimmed
    .replace(/(?:^|,\s*)\bno\s+humans\b(?=\s*,|\s*$)/gi, '')
    .replace(/^,\s*|,\s*$/g, '')
    .replace(/,\s*,+/g, ', ')
    .trim();
  return { lead: '1.4::no humans::', rest };
}

const NO_FACE_SHIELD_TOKENS = [
  'face',
  'human face',
  'eyes',
  'head',
  'portrait',
  'eyelashes',
  'eyebrows',
  'eyelids',
  'pupils',
  'iris',
  'lips',
  'mouth',
  'nose',
  'cheeks',
  'blush',
  'makeup',
  'hair',
  'skin',
  'looking at viewer',
  'eye contact',
  '1girl',
  '1boy',
  'girl',
  'boy',
  'woman',
  'man',
];

const STRICT_NO_HUMANS_EXTRA_TOKENS = ['human', 'person', 'hands'];

/** 在负面提示词末尾按护盾档位去重追加反人脸污染词（带手入画时只防脸不防手）。 */
export function appendNoHumansNegativeShield(
  negativePrompt: string,
  mode: NoHumansShieldMode,
): string {
  if (mode === 'none') return negativePrompt;
  const existing = new Set(
    negativePrompt
      .split(',')
      .map(s => s.trim().toLowerCase().replace(/^[\[{(\s]+|[\]})\s]+$/g, ''))
      .filter(Boolean),
  );
  const tokens =
    mode === 'strict_no_humans'
      ? [...NO_FACE_SHIELD_TOKENS, ...STRICT_NO_HUMANS_EXTRA_TOKENS]
      : NO_FACE_SHIELD_TOKENS;
  const toAdd = tokens.filter(tok => !existing.has(tok));
  if (!toAdd.length) return negativePrompt;
  const base = negativePrompt.trim();
  return base ? `${base}, ${toAdd.join(', ')}` : toAdd.join(', ');
}

/* ============ NAI V5 实景文字「正负双向按需解封」 ============ */

const EXPLICIT_QUOTED_TEXT_RE =
  /(?:\b(?:text|reading|reads|saying|says|labeled|labelled|titled|marked|stamped|engraved|inscribed|printed|written|banner|sign|plaque|headline|caption)\b[^.\n]{0,32}["“「『][^"”」』\n]{1,48}["”」』])/i;

const IN_SCENE_TEXT_INTENT_RE =
  /\b(?:english\s+text|chinese\s+text|japanese\s+text|korean\s+text|text\s+focus|printed\s+text|handwritten\s+text|handwriting|calligraphy|inscription|neon\s+sign|street\s+sign|shop\s+sign|road\s+sign|storefront\s+sign|signage|billboard|police\s+tape|crime\s+scene\s+tape|caution\s+tape|evidence\s+tag|evidence\s+bag|wanted\s+poster|newspaper|headline|receipt|ticket|boarding\s+pass|exam\s+paper|test\s+paper|id\s+card|campus\s+card|badge|business\s+card|document|dossier|case\s+file|medical\s+report|plaque|wooden\s+plaque|banner|poster|screen\s+display|phone\s+screen|monitor\s+screen|cctv|timestamp|license\s+plate|book\s+cover|letter|envelope|postmark|stamp)\b/i;

/** 判断单张图是否显式包含实景文字意图。 */
export function hasPositiveInSceneTextIntent(
  prompt: string,
  nl = '',
  opts: { allowBroad?: boolean } = {},
): boolean {
  const combined = `${prompt}\n${nl}`;
  if (!combined.trim()) return false;
  if (EXPLICIT_QUOTED_TEXT_RE.test(combined)) return true;
  if (opts.allowBroad && IN_SCENE_TEXT_INTENT_RE.test(combined)) return true;
  return false;
}

const POSITIVE_NO_TEXT_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*no\s+text\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*textless\s*(?:::)?$/i,
];

/** 正向端精准剥离质量词/画师串里的 `no text` / `textless` 封条，权重块与数字尾空格零损伤。 */
export function stripNoTextFromPositiveTags(tagSegment: string): string {
  return filterNaiTagList(tagSegment, part => {
    if (/artist:/i.test(part)) return false;
    const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
    return POSITIVE_NO_TEXT_PATTERNS.some(re => re.test(unwrapped));
  });
}

/**
 * 负面端仅剥离会抹杀实景道具文字的压制词；
 * 死守 watermark / too many watermarks / username / artist name / signature 防伪水印，且权重块零损伤。
 */
const IN_SCENE_TEXT_CONFLICT_NEGATIVES: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*text\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:english|chinese|japanese|korean)\s+text\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:signage|typography|lettering|calligraphy|font)\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:logo|logos|stamp|stamps|date|label|labels|subtitle|subtitles)\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*speech\s+bubbles?\s*(?:::)?$/i,
];

export function stripInSceneTextConflictNegatives(negativePrompt: string): string {
  return filterNaiTagList(negativePrompt, part => {
    const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
    return IN_SCENE_TEXT_CONFLICT_NEGATIVES.some(re => re.test(unwrapped));
  });
}

/* ============ 实体媒介卡隔离配图协议（主 API 原地搭框 + 副 API 物理隔离配图 / 缺省兜底） ============ */

export interface PropPlaceholderBrief {
  /** 在当前楼层 `<bbi_prop>` 列表中的 0-based 序号。 */
  index: number;
  prop: PropCardMeta;
  scene: string;
}

export type FloorPropTask =
  | { kind: 'pair_placeholders'; placeholders: PropPlaceholderBrief[] }
  | { kind: 'fallback_create' };

const CHIBI_LEAK_TAG_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*chibi(?:\s+inset|\s+only)?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*sd\s+character\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:speech|thought)\s+bubbles?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*reaction\s+panel\s*(?:::)?$/i,
];

/**
 * 若某张实体媒介卡本身属于无人静物/单据/书信/终端（`characters` 为空且版式为 `record`/`excerpt`/`terminal`），
 * 自动清掉副 API 在漫画分镜模式下惯性带入的 Q 版/气泡泄漏词；保留 `comic, multiple panels, asymmetrical layout` 等道具多格微距词。
 */
export function sanitizePropMediaPrompt(
  tag: string,
  prop: PropCardMeta,
  hasCharacters: boolean,
): string {
  if (!tag.trim()) return tag;
  if (hasCharacters) return tag;
  if (prop.layout !== 'record' && prop.layout !== 'excerpt' && prop.layout !== 'terminal') {
    return tag;
  }
  const kept = tag
    .split(',')
    .map(part => part.trim())
    .filter(part => {
      if (!part) return false;
      const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
      return !CHIBI_LEAK_TAG_PATTERNS.some(re => re.test(unwrapped));
    });
  return kept.join(', ');
}

function formatPlaceholderDigest(item: PropPlaceholderBrief, pos: number): string {
  const { prop, scene } = item;
  const rowsSummary = prop.rows?.length
    ? prop.rows.map(([k, v]) => `${k}:${v}`).join(' | ')
    : '';
  const pieces = [
    `#${pos + 1} [layout=${prop.layout}, material=${prop.material}]`,
    prop.title ? `标题「${prop.title}」` : '',
    prop.meta ? `副标「${prop.meta}」` : '',
    rowsSummary ? `明细「${rowsSummary}」` : '',
    prop.body ? `正文/图注「${prop.body.slice(0, 120)}」` : '',
    prop.stamp ? `印章「${prop.stamp}」` : '',
    scene ? `主模型指定画面「${scene}」` : '',
  ].filter(Boolean);
  return pieces.join(' · ');
}

function buildPropFramingDirection(opts: {
  nlOn: boolean;
  naiCharPrompts: boolean;
  lockedSize: Orientation | null;
}): string {
  const nlHint = opts.nlOn
    ? '；在英文 `nl` 中用引号写出物件/屏幕上真实可见的简短字样，后端自动解封 NAI V5 实景文字'
    : '';
  const sizeHint = opts.lockedSize
    ? `size 固定填 "${opts.lockedSize}"`
    : '横竖构图与版式精准匹配（绝不死板统一）：① `frame` / `excerpt` / `record`(宽器物、盒匣、摊开书卷/战报、桌面陈设、风景空镜、监控) 优先用 `"landscape"`（横图配宽卡，视野舒展）；② `split`（左右分栏左图）必须配 `"portrait"`（竖图撑满左栏高度），2～3 格自上而下无人物道具连拍、单人竖构图留影、手机竖屏也用 `"portrait"`';
  const charHint = opts.naiCharPrompts
    ? '（纯静物/道具/空镜时 `characters` 填 `[]`；相框/监控/证件照有人物出镜时，正常把角色固定外貌照抄进 `characters[]`）'
    : '（纯静物/道具/空镜以 `no humans` 开头；相框/证件照有人物时照抄角色库外貌）';
  return `画面风格直给方向（完全独立于当前导演模式的漫画 Q 版与嬷系锁脸规则，自由适配卡面内容）：
- 实物单据/试卷/信笺/剪报/终端（\`record\`/\`excerpt\`/\`terminal\`）或静物描述：直拍实物本身。若是小票/采购凭条，优先拍收银台或桌面上**对应的实物商品/器物与凭条同框**，避免只画一张光秃秃的糊字白纸；多物件细节（如刷卡机+校园卡+打印回执）可用无人物 2～3 格微距连拍（\`no humans, comic, multiple panels, asymmetrical layout\`）${nlHint}；
- 相纸/监控/风景留影/古画或分栏证件（\`frame\`/\`split\`）：直接还原卡面对应的大场景风景空镜（\`no humans, scenery\`）或相框/监控/证件格内的人物瞬间${charHint}；
- 忠于地域与年代器物形制（如中式古风明确写 \`chinese sword / chinese dao, calligraphy scroll, wooden lacquer box, bronze oil lamp\`，避免西式器物串台）；
- ${sizeHint}。`;
}

/**
 * 同轮并出（路径 A：主 API 已在正文原地落下 `<bbi_prop>`）：
 * 在同一个 JSON 里用物理隔离的顶层键 `"propMedia"` 仅配卡内图片，零额外副 API 调用、零干扰 `images[]`。
 */
export function buildSameRoundPropMediaInstruction(
  placeholders: readonly PropPlaceholderBrief[],
  opts: { nlOn: boolean; naiCharPrompts: boolean; lockedSize: Orientation | null },
): string {
  const sampleItem: Record<string, unknown> = {
    tag: 'no humans, still life, close-up, wooden lacquer box and folded letter on antique desk, warm daylight',
    ...(opts.nlOn
      ? { nl: 'Wide horizontal close-up of a wooden lacquer box and folded letter resting on an antique desk in warm daylight.' }
      : {}),
    ...(opts.naiCharPrompts ? { characters: [] } : {}),
    size: opts.lockedSize ?? 'landscape',
  };
  const digest = placeholders.map((p, idx) => formatPlaceholderDigest(p, idx)).join('\n');
  return `【附加顶层任务｜实体媒介卡原地配图（与 images[] 物理隔离）】
本楼正文已由主模型在对应段落原地搭好 ${placeholders.length} 张实体媒介卡框架。请让 \`images[]\` 继续 100% 原样执行当前导演模式与分镜规则，**同时在最终 JSON 顶层新增 \`"propMedia"\` 数组**（长度恰好为 ${placeholders.length}，按顺序一一对应下方卡片），只负责写出每张卡内部要生成的图片提示词（不要把实体卡塞进 \`images[]\`，也不要改动 \`images[]\` 的正常张数）：
${digest}

${buildPropFramingDirection(opts)}
顶层字段示例：\`"propMedia": ${JSON.stringify([sampleItem])}\``;
}

export interface RecentPropSummary {
  title: string;
  skin?: PropCardSkin;
  layout: PropCardLayout;
  material: PropCardMaterial;
  edge: PropCardEdge;
}

export type PropEraContext = 'ancient' | 'modern' | 'fantasy' | 'scifi' | 'universal';
export type PropStylePoolChoice = 'auto' | 'modern' | 'ancient' | 'fantasy' | 'scifi' | 'all';

/*
 * 分层题材/年代锚点词表（0-token 前端轻量探测）：
 * - Strong（×2.5）：明确题材/世界观/经典同人锚点（按视觉器物美学归类，如火影/死神/鬼灭→和风古韵，
 *   全职猎人/海贼/哈利波特/诡秘→西幻复古，咒术回战/柯南→现代都市，EVA/高达/系统副本/赛博→科幻赛博）；
 * - General（×1.0）：常规时代词（移除跨时代歧义词「马车」「殿下」，避免西幻/民国被误吸进古代东方）；
 * - Modern Weak（×0.4）：高频日常/年份词（手机/屏幕/电脑/199x/202x），防止科幻终端或 1991 魔法校园被单字抢票。
 */
const ANCIENT_STRONG_RE =
  /陛下|皇上|太后|圣旨|诏书|奏折|科举|镖局|未央宫|长安城|宗门|仙门|修仙|渡劫|丹药|炼丹|灵脉|剑宗|火影|木叶|忍村|查克拉|写轮眼|晓组织|鬼杀队|呼吸法|日轮刀|尸魂界|护廷十三队|斩魄刀|瀞灵廷|阴阳师|平安京|式神|幕府|武士道/g;

const ANCIENT_ERA_RE =
  /娘娘|公主|王爷|臣妾|奴婢|本宫|微臣|折子|衙门|银两|纹银|铜钱|文钱|宣纸|毛笔|砚台|案几|烛火|油灯|轿子|城门|关隘|边关|军营|战报|露布|药棚|大夫|郎中|师尊|灵力|剑气|玉佩|发簪|香囊|锦衣|长袍|绣鞋|长安|未央|将军府|府邸|丫鬟|小厮|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时|壬寅|甲子|乙丑|庚子|忍者|忍术|灵压|武士|浪人/g;

const FANTASY_STRONG_RE =
  /哈利波特|霍格沃茨|格兰芬多|斯莱特林|拉文克劳|赫奇帕奇|分院帽|对角巷|魁地奇|阿兹卡班|巫师|麻瓜|加隆|西可|魔药|魔杖|黑魔法|魔法学院|圣殿骑士|骑士团|精灵族|矮人族|魔王|勇者|炼金术|法阵|羊皮纸|火漆|全职猎人|猎人协会|念能力|幻影旅团|贪婪之岛|海贼王|恶魔果实|伟大航路|调查兵团|立体机动|诡秘之主|塔罗会|非凡者|克苏鲁|魔戒|中土|巡捕房|上海滩|蒸汽朋克|民国/g;

const FANTASY_ERA_RE =
  /魔法|魔力|圣殿|公爵|伯爵|男爵|领主|女巫|法师|炼金|教会|修道院|精灵|矮人|龙族|公会|金币|银币|蒸汽|洋行|留声机|怀表|礼帽|城堡|古堡|魔导|圣剑|符文|占卜|塔罗|魔兽|佣兵|贵族|领地|学院长桌|级长|猎人执照|悬赏令/g;

const SCIFI_STRONG_RE =
  /星舰|跃迁|光脑|全息|机甲|义体|赛博|仿生人|太空站|空间站|星际|星系|能源核心|量子|神经接入|曲率|轨道站|反重力|芯片植入|碳基生命|底层代码|发条纤维|协议边界|绝对不可同化|无限流|主神空间|系统面板|系统协议|莫比乌斯|新世纪福音战士|使徒|初号机|机动战士|高达|殖民卫星|攻壳机动队|电子脑|夜之城|星穹铁道|罗德岛|源石|机械义肢/g;

const SCIFI_ERA_RE =
  /联邦|终端机|终端|飞船|外星|芯片|人工智能|基因|克隆|辐射|废土|实验室|扫描仪|诊断代码|安全协议|全息屏|数据流|底层|副本|同化|机油|机械|齿轮|能量核心|矩阵|空间裂缝|次元/g;

const MODERN_STRONG_RE =
  /微信|朋友圈|微博|抖音|热搜|外卖|网约车|地铁|高铁|校园卡|一卡通|身份证|学生证|派出所|急诊科|便利店|奶茶店|超市|人民币|高一|高二|高三|初一|初二|初三|咒术回战|咒术高专|领域展开|咒灵|名侦探柯南|警视厅|排球少年|灌篮高手|蓝色监狱|电锯人|公安对魔/g;

const MODERN_ERA_RE =
  /短信|电话|公交|电梯|笔记本电脑|键盘|监控|摄像头|公寓|小区|新苑|医院|急诊|警局|大学|教室|食堂|咖啡店|奶茶|冰箱|空调|出租车|刷卡|发票|小票|¥|Wi-Fi|wifi|APP|飞机|机场|写字楼|影城|董事长|总监|经纪人/g;

const MODERN_WEAK_RE = /手机|屏幕|电脑|202\d|201\d|199\d/g;

function stripPropTagsForEraScan(raw: string): string {
  return raw
    .replace(/<bbi_image>[\s\S]*?<\/bbi_image>/gi, ' ')
    .replace(/<bbi_prop>[\s\S]*?<\/bbi_prop>/gi, ' ');
}

function scoreEraSource(text: string, capPerBucket: number): Record<Exclude<PropEraContext, 'universal'>, number> {
  const cnt = (re: RegExp) => {
    const matches = text.match(re);
    return matches ? Math.min(matches.length, capPerBucket) : 0;
  };
  return {
    ancient: cnt(ANCIENT_STRONG_RE) * 2.5 + cnt(ANCIENT_ERA_RE),
    fantasy: cnt(FANTASY_STRONG_RE) * 2.5 + cnt(FANTASY_ERA_RE) * 1.15,
    scifi: cnt(SCIFI_STRONG_RE) * 2.5 + cnt(SCIFI_ERA_RE) * 1.25,
    modern: cnt(MODERN_STRONG_RE) * 2.0 + cnt(MODERN_ERA_RE) + cnt(MODERN_WEAK_RE) * 0.4,
  };
}

/**
 * 0-token 前端轻量语境探测：扫一眼近几楼正文 +（可选）角色卡与激活世界书，自动分流进最贴合的高定签筒。
 * 信号微弱或混合世界观时安全落回 `universal` 通用签筒（已平衡覆盖现代/古代/西幻/科幻），绝不强行误判。
 */
export function detectPropEraContext(
  texts: readonly string[],
  opts?: { worldTexts?: readonly string[] },
): PropEraContext {
  const prose = texts.map(stripPropTagsForEraScan).join('\n').trim();
  const world = (opts?.worldTexts ?? [])
    .map(stripPropTagsForEraScan)
    .join('\n')
    .trim()
    .slice(0, 5000);
  if (!prose && !world) return 'universal';

  const proseScore = prose ? scoreEraSource(prose, 30) : { ancient: 0, fantasy: 0, scifi: 0, modern: 0 };
  const worldScore = world ? scoreEraSource(world, 20) : { ancient: 0, fantasy: 0, scifi: 0, modern: 0 };

  const eras: Array<Exclude<PropEraContext, 'universal'>> = ['ancient', 'modern', 'scifi', 'fantasy'];
  const scores = eras.map(era => ({
    era,
    score: proseScore[era] + worldScore[era] * 1.5,
  }));
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const second = scores[1];
  if (top.score < 2) return 'universal';
  if (second.score > 0 && top.score < second.score * 1.3) return 'universal';
  return top.era;
}

/** 查询指定年代签筒内的全部高定皮肤定义（`'all'` 返回全部 40 套全风格大盲盒，供引擎抽签与单测审计）。 */
export function listPropStylePresetsByEra(era: PropEraContext | 'all'): readonly PropStylePresetDef[] {
  if (era === 'all') return PROP_STYLE_PRESETS;
  if (era === 'universal') {
    return PROP_STYLE_PRESETS.filter(p => UNIVERSAL_PRESET_IDS.has(p.id));
  }
  return PROP_STYLE_PRESETS.filter(p => p.era === era);
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickFromPool<T>(pool: readonly T[], rng: () => number): T {
  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
  return pool[idx];
}

/**
 * 0-token 前端安全皮肤微调（不改变 (layout, material, edge) 冷却指纹、不增加任何模型负担）：
 * 1. 在同气质安全雅色板 `accentPool` 里随机微换强调色；
 * 2. 对支持可选印章的皮肤在「清爽无章留白」与「精致短章」间随机微切，并在安全印章形态池内微调。
 */
function instantiatePresetWithMicroVariation(
  preset: PropStylePresetDef,
  rng: () => number,
): PropStylePresetDef {
  const accent =
    preset.accentPool && preset.accentPool.length > 0
      ? pickFromPool(preset.accentPool, rng)
      : preset.accent;

  const tpl: Record<string, unknown> = { ...preset.propTemplate, skin: preset.skin, accent };

  // 乐高底色/材质微调（每套专属外壳都可自然出同系不同色，越抽越丰富）
  if (preset.tonePool && preset.tonePool.length > 0) {
    const pickedTone = pickFromPool(preset.tonePool, rng);
    if (pickedTone !== 'default') tpl.tone = pickedTone;
    else delete tpl.tone;
  }

  // 基础纸品/相纸乐高边角固定附件（和纸胶带 / 立体图钉 / 金属回形针 / 无）
  if (preset.mountPool && preset.mountPool.length > 0 && PROP_MOUNT_CAPABLE_SKINS.has(preset.skin)) {
    const pickedMount = pickFromPool(preset.mountPool, rng);
    if (pickedMount !== 'none') tpl.mount = pickedMount;
    else delete tpl.mount;
  }

  let suggestStamp = preset.suggestStamp;
  let stampStyle = preset.stampStyle;

  if (preset.optionalStampToggle) {
    const wantStamp = rng() < 0.55;
    suggestStamp = wantStamp;
    if (!wantStamp) {
      delete tpl.stamp;
      delete tpl.stampStyle;
    } else {
      if (preset.stampStylePool && preset.stampStylePool.length > 0) {
        stampStyle = pickFromPool(preset.stampStylePool, rng);
      }
      if (!tpl.stamp) {
        tpl.stamp =
          preset.era === 'ancient'
            ? '已勘'
            : preset.era === 'scifi'
              ? 'VERIFIED'
              : '已阅';
      }
      if (stampStyle) tpl.stampStyle = stampStyle;
    }
  } else if (suggestStamp && preset.stampStylePool && preset.stampStylePool.length > 0) {
    stampStyle = pickFromPool(preset.stampStylePool, rng);
    tpl.stampStyle = stampStyle;
  }

  return {
    ...preset,
    accent,
    stampStyle,
    suggestStamp,
    propTemplate: tpl,
  };
}

/**
 * 直接扫描最近历史楼层原文 `message.mes`（绕过酒馆隐藏正则，同时读取 `<prop>` 与 `<bbi_prop>`），
 * 按最新优先完整抽出最近 `maxItems` 张道具卡记录（默认 10 张，用于近 8～10 楼精准皮肤冷却）。
 */
export function extractRecentPropCards(
  recentRawMessages: readonly string[],
  maxItems = 10,
): RecentPropSummary[] {
  const results: RecentPropSummary[] = [];

  for (const mes of recentRawMessages) {
    if (!mes || results.length >= maxItems) continue;
    const rawJsonList: string[] = [];
    for (const m of mes.matchAll(/<prop>([\s\S]*?)<\/prop>/gi)) rawJsonList.push(m[1]);
    for (const m of mes.matchAll(/<bbi_prop>([\s\S]*?)<\/bbi_prop>/gi)) rawJsonList.push(m[1]);

    for (let i = rawJsonList.length - 1; i >= 0 && results.length < maxItems; i--) {
      const cleaned = rawJsonList[i]
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      if (!cleaned) continue;
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        const first = cleaned.indexOf('{');
        const last = cleaned.lastIndexOf('}');
        if (first >= 0 && last > first) {
          try {
            parsed = JSON.parse(cleaned.slice(first, last + 1));
          } catch {
            parsed = null;
          }
        }
      }
      const prop = normalizePropCard(parsed);
      if (!prop) continue;
      const resolved = resolvePropCardStyle(prop);
      const title = propCardSummaryTitle(prop);
      results.push({
        title,
        ...(resolved.skin ? { skin: resolved.skin } : {}),
        layout: resolved.layout,
        material: resolved.material,
        edge: resolved.edge,
      });
    }
  }
  return results;
}

export interface PropAntiRepeatPlan {
  /** 动态防重 + 极简 2 选 1 成品皮肤指令（零冗长枚举，大幅减轻模型负担）。 */
  note: string;
  /** 本轮主推样式（同步驱动动态 JSON 示例，彻底破除死抄模板）。 */
  recommendedLayout: PropCardLayout;
  /** 本轮命中的时代签筒（或用户显式锁定的风格池 / 'all' 40 套全混抽）。 */
  era: PropEraContext | 'all';
  /** 本轮前端真随机冷却抽出并经乐高雅色/配件微调后的 2 套高定成品皮肤。 */
  picks: [PropStylePresetDef, PropStylePresetDef];
  /** 仅列最近 4 条去重标题（发给模型，精简不费 token）。 */
  recentTitles: string[];
  recentLayouts: PropCardLayout[];
  recentMaterials: PropCardMaterial[];
  recentEdges: PropCardEdge[];
}

/**
 * 10 套时代专属外壳「无偏科阶梯冷却」打分器（等效近 8～10 楼无放回轮转洗牌）：
 * 1. 第一优先级（专属外壳 `skin` 优先、无 `skin` 老卡兼容 `(layout, material, edge)` 指纹冷却，分值 300～1000）：
 *    凡近 8 楼未出过的皮肤一律 0 惩罚，严格排在所有近期已出皮肤之前；
 * 2. 第二优先级（微弱相邻错色，分值 ≤ 30，绝不盖过第一优先级）：
 *    仅避开上一楼 `recent[0]` 的材质/边饰/版式，不跨多楼累计材质惩罚。
 */
function scorePresetPenalty(
  preset: PropStylePresetDef,
  recent: readonly RecentPropSummary[],
): number {
  const cooldownWindow = Math.min(8, recent.length);
  let exactAge = -1;
  for (let i = 0; i < cooldownWindow; i++) {
    const r = recent[i];
    const sameSkin = Boolean(r.skin && r.skin === preset.skin);
    const sameLegacy =
      !r.skin &&
      r.layout === preset.layout &&
      r.material === preset.material &&
      r.edge === preset.edge;
    if (sameSkin || sameLegacy) {
      exactAge = i;
      break;
    }
  }

  let penalty = exactAge >= 0 ? (10 - exactAge) * 100 : 0;

  const latest = recent[0];
  if (latest) {
    if (preset.material === latest.material) penalty += 12;
    if (preset.edge === latest.edge) penalty += 10;
    if (preset.layout === latest.layout) penalty += 8;
  }
  return penalty;
}

function pickBestFromSubpool(
  subpool: readonly PropStylePresetDef[],
  recent: readonly RecentPropSummary[],
  rng: () => number,
): PropStylePresetDef {
  const scored = shuffleWithRng(subpool, rng).map(preset => ({
    preset,
    score: scorePresetPenalty(preset, recent),
  }));
  scored.sort((a, b) => a.score - b.score);
  return scored[0].preset;
}

function formatPresetChoiceLine(indexLabel: string, preset: PropStylePresetDef): string {
  const orientLabel = preset.orientation === 'portrait' ? '建议竖图 portrait' : '建议横图 landscape';
  const stampHint = preset.suggestStamp ? '可按需盖短章' : '建议不盖章留白';
  return `  ${indexLabel}【${preset.label} · ${orientLabel} · ${stampHint}】适：${preset.fit}\n     外壳直抄：${JSON.stringify(preset.propTemplate)}`;
}

/**
 * 剧情道具卡「四大时代 40 套专属物理媒介 + 8~10 楼无偏科阶梯冷却 + 乐高配件/雅色微调 + 2 选 1 减负」引擎。
 */
export function buildPropAntiRepeatPlan(
  recentRawMessages: readonly string[],
  rng: () => number = Math.random,
  extraStoryText = '',
  opts?: {
    stylePool?: PropStylePoolChoice;
    worldTexts?: readonly string[];
  },
): PropAntiRepeatPlan {
  const recent = extractRecentPropCards(recentRawMessages, 10);
  const recentTitles: string[] = [];
  const seenTitles = new Set<string>();
  for (const r of recent) {
    if (!r.title || seenTitles.has(r.title)) continue;
    seenTitles.add(r.title);
    recentTitles.push(r.title);
    if (recentTitles.length >= 4) break;
  }

  const recentLayouts = [...new Set(recent.slice(0, 2).map(r => r.layout))];
  const recentMaterials = [...new Set(recent.slice(0, 2).map(r => r.material))];
  const recentEdges = [...new Set(recent.slice(0, 2).map(r => r.edge))];

  const chosenPool = opts?.stylePool ?? 'auto';
  const era: PropEraContext | 'all' =
    chosenPool !== 'auto'
      ? chosenPool
      : detectPropEraContext(
          extraStoryText ? [extraStoryText, ...recentRawMessages] : recentRawMessages,
          { worldTexts: opts?.worldTexts },
        );
  const pool = listPropStylePresetsByEra(era);
  const scenicPool = pool.filter(p => p.role === 'scenic');
  const artifactPool = pool.filter(p => p.role === 'artifact');

  const pickedScenicRaw = pickBestFromSubpool(scenicPool.length ? scenicPool : pool, recent, rng);
  const distinctArtifactPool = artifactPool.filter(
    p => p.skin !== pickedScenicRaw.skin && (p.material !== pickedScenicRaw.material || p.edge !== pickedScenicRaw.edge),
  );
  const pickedArtifactRaw = pickBestFromSubpool(
    distinctArtifactPool.length ? distinctArtifactPool : artifactPool.length ? artifactPool : pool,
    recent,
    rng,
  );

  const pickedScenic = instantiatePresetWithMicroVariation(pickedScenicRaw, rng);
  const pickedArtifact = instantiatePresetWithMicroVariation(pickedArtifactRaw, rng);

  let first = pickedScenic;
  let second = pickedArtifact;
  if (recent[0]?.layout === 'frame') {
    first = pickedArtifact;
    second = pickedScenic;
  } else if (recent[0]) {
    first = pickedScenic;
    second = pickedArtifact;
  } else if (rng() >= 0.5) {
    first = pickedArtifact;
    second = pickedScenic;
  }

  const lines: string[] = [];
  if (recentTitles.length > 0) {
    lines.push(
      `【跨楼防重】近几楼已做过：${recentTitles.map(t => `「${t}」`).join('、')}。严禁再做相同物件、同事件换皮（如刚出过捷报/名册/试卷就别再画同类纸质文书，改画本楼新器物、随身信物、饮食或风景空镜）！`,
    );
  }
  const extraModernTerminal =
    era === 'modern' && first.skin !== 'm_phone' && second.skin !== 'm_phone'
      ? '（若本楼明确出现手机聊天/朋友圈，可改用 skin:"m_phone", layout:"terminal", material:"glass", edge:"plain"）'
      : '';
  lines.push(
    `【本轮精选 2 选 1 高定皮肤】直接照抄其中更贴合本楼剧情的 1 套外壳样式字段（skin/layout/material/edge/tone/mount/accent 保持原样，只替换文字内容）${extraModernTerminal}：`,
    formatPresetChoiceLine('①', first),
    formatPresetChoiceLine('②', second),
  );

  return {
    note: lines.join('\n'),
    recommendedLayout: first.layout,
    era,
    picks: [first, second],
    recentTitles,
    recentLayouts,
    recentMaterials,
    recentEdges,
  };
}

function buildSampleCardFromPreset(
  preset: PropStylePresetDef,
  opts: {
    nlOn: boolean;
    naiCharPrompts: boolean;
    lockedSize: Orientation | null;
    negativeOn?: boolean;
  },
): Record<string, unknown> {
  return {
    position: 'P2',
    prop: preset.propTemplate,
    tag: preset.sampleTag,
    ...(opts.nlOn ? { nl: preset.sampleNl } : {}),
    ...(opts.negativeOn ? { negative: '' } : {}),
    ...(opts.naiCharPrompts ? { characters: [] } : {}),
    size: opts.lockedSize ?? preset.orientation,
  };
}

/**
 * 同轮兜底（路径 B：开启了剧情道具卡但主 API 未输出 `<bbi_prop>`，例如「跟随生图轮次」或严苛预设拦截）：
 * 仅喂前端抽好的 2 套成品皮肤骨架，极度瘦身零负担。
 */
export function buildSameRoundFallbackPropCardInstruction(opts: {
  nlOn: boolean;
  naiCharPrompts: boolean;
  lockedSize: Orientation | null;
  recentRawMessages?: readonly string[];
  storyExcerpt?: string;
  stylePool?: PropStylePoolChoice;
  worldTexts?: readonly string[];
  rng?: () => number;
}): string {
  const antiRepeat = buildPropAntiRepeatPlan(
    opts.recentRawMessages ?? [],
    opts.rng,
    opts.storyExcerpt ?? '',
    { stylePool: opts.stylePool, worldTexts: opts.worldTexts },
  );
  const sampleCard = buildSampleCardFromPreset(antiRepeat.picks[0], opts);
  return `【附加顶层任务｜剧情道具卡同轮补位（与 images[] 物理隔离）】
请让 \`images[]\` 继续 100% 原样执行当前导演模式与分镜规则；**同时在最终 JSON 顶层额外输出 1 个 \`"propCard"\` 对象**（先写 \`position\` 与 \`prop\`，再写紧贴该卡面的 \`tag\`${opts.nlOn ? '/`nl`' : ''}，绝不挤占 \`images[]\`）：
${antiRepeat.note}
1. \`position\` 填目标正文最贴合的 \`P编号\`；纯散步/对话/风景优先选画幅留影卡，绝不硬编假单据；条码仅在单据/票根有真实编号时填，不用占位假号。
2. ${buildPropFramingDirection(opts)}
顶层字段示例：\`"propCard": ${JSON.stringify(sampleCard)}\``;
}

/** 追加在思维链末尾的极简自检句（只点拨隔离分工，不增加长禁止项）。 */
export function buildPropTaskThinkingHint(task: FloorPropTask): string {
  if (task.kind === 'pair_placeholders') {
    return `\n\n【附加自检｜propMedia 隔离配图】\`images[]\` 照常完整执行当前导演模式；顶层 \`propMedia\` 数组按顺序为已落位的 ${task.placeholders.length} 张实体媒介卡配图，画面严格贴合各自卡面与 \`scene\`（可单幅实物特写/风景/留影，也可无人物 2～3 格道具微距连拍），不受漫画 Q 版或嬷系锁脸限制。`;
  }
  return '\n\n【附加自检｜propCard 独立补位】`images[]` 照常完整执行当前导演模式；顶层单独输出 1 个 `propCard`（从本轮精选 2 套皮肤里挑更贴合剧情的 1 套照抄外壳、填好文案再紧扣卡面写 `tag`/`nl`），不受漫画 Q 版或嬷系锁脸限制。';
}

/**
 * 独立轮次副 API 请求消息构造（供「独立轮次」模式与占位卡手动点击「为实体卡配图」共用）：
 * 上下文极度纯净，零导演模式干扰，只专注为实体媒介卡产出最贴合的生图提示词。
 */
export function buildSeparatePropMediaMessages(opts: {
  jailbreak: string;
  storyExcerpt: string;
  libraryText: string;
  task: FloorPropTask;
  nlOn: boolean;
  naiCharPrompts: boolean;
  lockedSize: Orientation | null;
  negativeOn?: boolean;
  recentRawMessages?: readonly string[];
  stylePool?: PropStylePoolChoice;
  worldTexts?: readonly string[];
  rng?: () => number;
}): ChatMsg[] {
  const messages: ChatMsg[] = [];
  if (opts.jailbreak.trim()) {
    messages.push({ role: 'system', content: opts.jailbreak.trim() });
  }

  const framing = buildPropFramingDirection({
    nlOn: opts.nlOn,
    naiCharPrompts: opts.naiCharPrompts,
    lockedSize: opts.lockedSize,
  });

  if (opts.task.kind === 'pair_placeholders') {
    const sampleItem: Record<string, unknown> = {
      tag: 'no humans, still life, close-up, wooden lacquer box and folded letter on desk, warm lighting',
      ...(opts.nlOn
        ? { nl: 'Horizontal close-up of the wooden lacquer box and folded letter resting on the desk.' }
        : {}),
      ...(opts.negativeOn ? { negative: '' } : {}),
      ...(opts.naiCharPrompts ? { characters: [] } : {}),
      size: opts.lockedSize ?? 'landscape',
    };
    const digest = opts.task.placeholders.map((p, idx) => formatPlaceholderDigest(p, idx)).join('\n');
    const systemPrompt = `你是专业的剧情实体媒介配图提示词编写员。根据本楼剧情、角色外貌库与下方已搭建好的实体媒介卡内容，仅输出一个合法 JSON 对象（不要 Markdown 代码块或额外解释）：
${JSON.stringify({ propMedia: [sampleItem] })}

要求：
1. \`propMedia\` 数组长度必须恰好为 ${opts.task.placeholders.length}，按顺序一一对应以下卡片：
${digest}
2. ${framing}
3. 正向提示词只写画面内容，不写质量词、负面词或 XML 标签；中文角色名保持原样。`;
    messages.push({ role: 'system', content: systemPrompt });
  } else {
    const antiRepeat = buildPropAntiRepeatPlan(
      opts.recentRawMessages ?? [],
      opts.rng,
      opts.storyExcerpt,
      { stylePool: opts.stylePool, worldTexts: opts.worldTexts },
    );
    const sampleCard = buildSampleCardFromPreset(antiRepeat.picks[0], {
      nlOn: opts.nlOn,
      naiCharPrompts: opts.naiCharPrompts,
      lockedSize: opts.lockedSize,
      negativeOn: opts.negativeOn,
    });
    const systemPrompt = `你是专业的剧情道具卡策划与配图提示词编写员。请从下方带 ⟦Pn⟧ 段落编号的剧情正文中，挑出最有画面感的一处，生成恰好 1 张剧情道具卡及对应配图提示词，仅输出一个合法 JSON 对象（不要 Markdown 代码块或额外解释，先写 \`prop\` 再写 \`tag\`）：
${JSON.stringify({ propCard: sampleCard })}

${antiRepeat.note}

要求：
1. \`position\` 填目标正文中的 \`P编号\`；纯风景/散步/对话选画幅留影卡，绝不硬编假单据、绝不重复做旧道具。
2. ${framing}
3. 正向提示词只写画面内容，不写质量词、负面词或 XML 标签；中文角色名保持原样。`;
    messages.push({ role: 'system', content: systemPrompt });
  }

  const userParts = [
    opts.libraryText.trim() ? opts.libraryText.trim() : '',
    `--- 本楼正文 ---\n${opts.storyExcerpt.trim()}`,
  ].filter(Boolean);
  messages.push({ role: 'user', content: userParts.join('\n\n') });
  return messages;
}
