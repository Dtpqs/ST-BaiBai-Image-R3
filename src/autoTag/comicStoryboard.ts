import type { Orientation } from '@/backends/size';
import { parseImageTagContent, parseImageTags } from '@/st/imageTagRegex';

/**
 * 漫画分镜模式专用物理隔离引擎（仅当 `activeDirectorModeId === 'comic'` 或该标签带有明确漫画分格锚点时触发，
 * 默认模式、嬷嬷专用与自定义模式 100% 旁路不触碰）。
 *
 * 三重根治能力：
 * 1. 负面词冲突清洗：仅在漫画分镜生图时剔除 `multiple views`, `split screen`, `comic`, `4koma`, `2koma`,
 *    `grid`, `collage`, `character sheet`, `ref sheet`, `screentone`, `halftone`, `dithering` 等反分格词；
 * 2. 正面高权重分格词兜底：确保 `Base.tag` 最前端带有 NAI 真正识别的分格硬锚点（`1.15::comic, multiple views, split screen::`），
 *    即使排在长画师串后面也不被吞没；
 * 3. 真随机洗牌导演抽签 + 跨楼层记忆避重 + 动态轮换结构示例：解决单张出图时副 API 位置偏置与照抄示例的问题，
 *    同时保持彩色、黑白、厚涂、Q 版画师串 100% 零画风污染。
 */

/** 漫画模式下需要从负面提示词中精准剔除的反分格与网点压制词（不区分大小写，匹配完整逗号分段）。 */
const COMIC_CONFLICT_NEGATIVE_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*multiple\s+views\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*split\s+screen\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*comic(?:\s+panel|\s+strip)?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*[234]koma\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*grid\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*collage\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:character|reference|ref)\s+sheet\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*screentones?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*halftones?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*dithering\s*(?:::)?$/i,
];

/**
 * 漫画模式下清洗负面提示词：按英文逗号切分并剥离反多格/反漫画排版的冲突词，其余画质/解剖负面词原封不动保留。
 */
export function stripComicConflictNegatives(negativePrompt: string): string {
  if (!negativePrompt.trim()) return negativePrompt;
  const kept = negativePrompt
    .split(',')
    .map(part => part.trim())
    .filter(part => {
      if (!part) return false;
      const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
      return !COMIC_CONFLICT_NEGATIVE_PATTERNS.some(re => re.test(unwrapped));
    });
  return kept.join(', ');
}

/** 检测一段 Base.tag 是否已经具备有效高权重漫画分格硬锚点或 CG 微距浮窗锚点（供负面词冲突剥离与重绘识别使用）。 */
export function hasExplicitComicPanelAnchor(baseTag: string): boolean {
  const t = baseTag.toLowerCase();
  return (
    t.includes('1.15::comic') ||
    t.includes('1.2::comic') ||
    t.includes('1.15::multiple views::') ||
    (/\bcomic\b/.test(t) && (/\bmultiple views\b/.test(t) || /\bsplit screen\b/.test(t) || /\b[234]koma\b/.test(t)))
  );
}

/**
 * 漫画模式下对 Base.tag 做前置分格词硬兜底：
 * - 若副 API 偷懒漏写了分格词，自动在 Base.tag 最前面注入 `1.15::comic, multiple views, split screen::`；
 * - 若副 API 写了裸 `comic` 但缺 `multiple views` 或高权重包裹，自动提权置顶，防止被前置长画师串淹没。
 */
export function ensureComicPanelPositiveAnchor(baseTag: string): string {
  const trimmed = baseTag.trim();
  if (!trimmed) return '1.15::comic, multiple views, split screen::';
  if (/^\d+(?:\.\d+)?::[^:]*\bcomic\b/i.test(trimmed)) {
    return trimmed;
  }
  // 去掉后面散落的重复裸词，统一提升到最前端高权重块，保持干净不冗余
  const rest = trimmed
    .split(',')
    .map(s => s.trim())
    .filter(s => {
      const low = s.toLowerCase();
      return (
        Boolean(low) &&
        low !== 'comic' &&
        low !== 'multiple views' &&
        low !== 'split screen' &&
        low !== 'multiple panels'
      );
    })
    .join(', ');
  return rest
    ? `1.15::comic, multiple views, split screen::, ${rest}`
    : '1.15::comic, multiple views, split screen::';
}

/* ============ 7 种叙事分镜手法 + 5 种几何版式（真随机洗牌 & 跨楼层避重） ============ */

export interface ComicTechniqueDef {
  id: string;
  name: string;
  desc: string;
}

export interface ComicGeometryDef {
  id: string;
  name: string;
  markerRegex: RegExp;
  nlPattern: string;
  preferredSize: Orientation | 'either';
}

export const COMIC_TECHNIQUES: readonly ComicTechniqueDef[] = [
  {
    id: 'montage',
    name: '蒙太奇情绪碎片格 (Sensory & Object Montage)',
    desc: '1 个主人物情绪格 + 1～2 个极窄局部/物象隐喻切格（如攥紧发白的指节、滑落的衣领、晃动的杯盏或光影局部），营造电影级留白与暗涌张力。',
  },
  {
    id: 'popout',
    name: '破框跨格立体演出 (Border-Breaking Pop-out)',
    desc: '前景核心人物的肢体动作、长发或衣摆直接冲破白色分格边框跨压在相邻格上（在 Base nl 写明 figure breaking out of panel border overlapping adjacent frames），打破方格死板感。',
  },
  {
    id: 'unseen_subtlety',
    name: '表面镇定×暗处失控切 (Hidden Micro-Action Cut)',
    desc: '主格拍角色表面平静的侧脸/背影与对话气泡，紧邻小插格特写对方看不见的隐秘细节（背后微颤的手指、桌下轻勾的脚尖、泛红的耳廓）。',
  },
  {
    id: 'distance_cut',
    name: '远近景推镜切 (Cinematic Push-In Cut)',
    desc: '一格中景交代人物空间关系与姿态，另一格骤然推至极近特写（眼神震颤、微张的唇瓣或触碰瞬间）。',
  },
  {
    id: 'before_after',
    name: '动作前后一秒连拍 (Split-Second Progression)',
    desc: '捕捉触碰/变故发生前蓄势的一瞬，与下一秒反应落定的连续动态对比。',
  },
  {
    id: 'duo_gaze',
    name: '双人错位视线对切 (Asymmetric Two-Person Counter-Cut)',
    desc: '用错落斜切或交错面板分别框住互动双方的表情与视线交锋，强化对话博弈感。',
  },
  {
    id: 'chibi_contrast',
    name: 'Q版内心戏反差浮窗 (Chibi Inner-Drama Pop-in)',
    desc: '当正文含吐槽、口是心非、害羞吃醋或日常轻松反差时采用：正比主画面角落叠入云朵/圆角 Q 版小人反应格（必须在 Base tag 与变 Q 角色自己的 characters[].tag 双端同时写 chibi！）。',
  },
];

export const COMIC_GEOMETRIES: readonly ComicGeometryDef[] = [
  {
    id: 'solo_hero_bleed',
    name: '单人霸屏主大格 + 互动/细节切格 (80% Solo Hero Main Bleed + Partner/Detail Cut-ins)',
    markerRegex: /solo\s+main\s+panel|dominant\s+solo\s+frame|single\s+character\s+occupying/i,
    nlPattern:
      'A multi-panel comic page where a dominant solo main panel (occupying 80% of the page) frames ONE protagonist\'s expressive face and upper body in striking detail, paired with 1–2 smaller side/corner inset panels showing the other person\'s reaction gaze or touching hands...',
    preferredSize: 'either',
  },
  {
    id: 'floating_inset',
    name: '主画幅 + 悬浮特写插格 (75% Main Bleed + Floating Inset)',
    markerRegex: /floating\s+inset|inset\s+panel|corner\s+inset/i,
    nlPattern:
      'A multi-panel comic page with a dominant full-bleed main frame occupying three-quarters of the page and 1–2 crisp white-bordered floating inset panels layered over the corner...',
    preferredSize: 'either',
  },
  {
    id: 'diagonal_slash',
    name: '锐角斜切对峙分格 (Dynamic Angled / Diagonal Borders)',
    markerRegex: /diagonal|angled\s+(?:panel|divider|border)/i,
    nlPattern:
      'A multi-panel comic spread sliced by bold angled white panel borders rather than flat horizontal lines: Upper-left angled panel: ... Lower-right angled panel: ...',
    preferredSize: 'landscape',
  },
  {
    id: 'stepped_three',
    name: '阶梯三格递进式 (Stepped 3-Panel Rhythm)',
    markerRegex: /three-panel|3-panel|stepped|top\s+panel[\s\S]*middle\s+panel/i,
    nlPattern:
      'A 3-panel comic page arranged in an uneven stepped rhythm divided by clean white borders: Wide top panel: ... Narrow middle detail panel: ... Larger bottom panel: ...',
    preferredSize: 'portrait',
  },
  {
    id: 'asymmetric_tl',
    name: 'T型 / L型不对称拼格 (Asymmetric T/L Manga Grid)',
    markerRegex: /tall\s+(?:left|right)\s+panel|l-shaped|two\s+stacked\s+(?:side|right|left)\s+panels/i,
    nlPattern:
      'An asymmetric multi-panel comic page pairing one tall vertical panel on one side with two stacked smaller reaction/detail panels on the other side, separated by crisp panel borders...',
    preferredSize: 'either',
  },
  {
    id: 'layered_popout',
    name: '跨格破框叠层版式 (Overlapping Pop-Out Frame)',
    markerRegex: /breaking\s+out\s+of|overlaps?\s+the\s+(?:panel\s+)?border|pop-out/i,
    nlPattern:
      'A multi-panel comic page divided by clear panel borders where the foreground character breaks out across the white frame divider, connecting the upper and lower panels...',
    preferredSize: 'portrait',
  },
];

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 扫描最近历史楼层原文（直接读 `message.mes`，不受酒馆显示/提示词正则滤镜影响），
 * 识别上一楼漫画卡片刚使用过的几何版式 ID，供本楼避重使用。
 */
export function detectRecentComicGeometryIds(recentRawMessages: readonly string[]): string[] {
  const found = new Set<string>();
  for (const mes of recentRawMessages) {
    if (!mes) continue;
    const rawTags = parseImageTags(mes);
    for (const raw of rawTags) {
      const content = parseImageTagContent(raw);
      const text = `${content.tag} ${content.nl}`;
      for (const geo of COMIC_GEOMETRIES) {
        if (geo.markerRegex.test(text)) {
          found.add(geo.id);
        }
      }
    }
  }
  return [...found];
}

/**
 * 为本次 `[漫画分镜]` 请求生成**真随机洗牌 + 跨楼层避重**的动态导演场记指令：
 * - 单张出图时不再每次盯着第 1 条抄，而是从避开上一楼版式的候选中真随机抽 2 套版式 + 2 套叙事切镜供本轮择优匹配；
 * - 多张出图时要求本楼各张分别取洗牌后的不同版式与切镜。
 */
export function buildComicRandomDirectorNote(
  recentRawMessages: readonly string[],
  rng: () => number = Math.random,
): string {
  const recentGeoIds = new Set(detectRecentComicGeometryIds(recentRawMessages));
  const freshGeos = COMIC_GEOMETRIES.filter(g => !recentGeoIds.has(g.id));
  const geoPool = freshGeos.length >= 2 ? freshGeos : COMIC_GEOMETRIES;

  const shuffledGeos = shuffleWithRng(geoPool, rng);
  // 常规切镜（除特定语境触发的 Q 版外）先洗牌抽 2 个主推，Q 版保留按欢脱/吐槽语境优先触发
  const nonChibiTechs = COMIC_TECHNIQUES.filter(t => t.id !== 'chibi_contrast');
  const shuffledTechs = shuffleWithRng(nonChibiTechs, rng);

  const pickGeoA = shuffledGeos[0];
  const pickGeoB = shuffledGeos[1] ?? shuffledGeos[0];
  const pickTechA = shuffledTechs[0];
  const pickTechB = shuffledTechs[1] ?? shuffledTechs[0];

  const avoidLine =
    recentGeoIds.size > 0
      ? `- 跨楼层避重令：最近楼层刚使用过【${COMIC_GEOMETRIES.filter(g => recentGeoIds.has(g.id))
          .map(g => g.name)
          .join('、')}】，本楼**严禁重复该版式**！`
      : '- 单图防固化令：严禁默认照抄固定模板或平分死板豆腐块！';

  return [
    '【漫画分镜 · 本轮动态导演抽签指令（仅本轮生效，严格执行）】',
    avoidLine,
    `- 本轮随机主推切镜（二选一贴合正文情绪；若本楼出多张则各张分别采用不同切镜；若正文恰有明显吐槽/口是心非/害羞反差则可改选「Q版内心戏反差浮窗」）：`,
    `  ① ${pickTechA.name}：${pickTechA.desc}`,
    `  ② ${pickTechB.name}：${pickTechB.desc}`,
    `- 本轮随机主推面板几何（优先从以下两款版式中择一写入 Base.nl，用清晰的英文面板边界句式描述每一格画面）：`,
    `  ① ${pickGeoA.name} —— 句式参考：\`${pickGeoA.nlPattern}\``,
    `  ② ${pickGeoB.name} —— 句式参考：\`${pickGeoB.nlPattern}\``,
    '- 硬性锚点与零画风污染：每张图的 `Base.tag` 最前面必须写出 `1.15::comic, multiple views, split screen::`（严禁漏写分格词！）；严禁输出任何黑白/彩色/网点/赛璐璐/色调词（如 monochrome, greyscale, full color, screentones, anime style, warm/cold colors），让彩色、黑白、厚涂或 Q 版画师串 100% 原样发挥！',
  ].join('\n');
}

/**
 * 为 `[漫画分镜]` 模式提供去具象化、3 套轮换的协议格式示例（防止模型照抄普通单张图示例，也防止死抄某一种分镜场景）。
 */
export function buildComicSampleImage(opts: {
  nlOn: boolean;
  hasLibrary: boolean;
  lockedSize: Orientation | null;
  rng?: () => number;
}): Record<string, unknown> {
  const rng = opts.rng ?? Math.random;
  const charTagBase = opts.hasLibrary
    ? 'girl, long silver hair, red eyes, navy blazer, white shirt'
    : 'girl, short black hair, blue eyes, white dress';

  const variants: Array<{
    size: Orientation;
    tag: string;
    nl: string;
    charActionTag: string;
    charNl: string;
  }> = [
    {
      size: 'portrait',
      tag: '1girl, 1.15::comic, multiple views, split screen::, panel layout, white border, speech bubble, indoors, window light, medium shot, close-up',
      nl: 'A multi-panel comic page divided by crisp white panel borders with a dominant main frame and a floating corner inset. Main panel: medium shot by a sunlit window. Floating inset panel: tight close-up on fingers gripping a letter.',
      charActionTag: `${charTagBase}, serious, looking down, holding letter`,
      charNl: 'She stands by the window in the main frame, while her hand holds the letter in the inset.',
    },
    {
      size: 'landscape',
      tag: '1girl, 1.15::comic, multiple views, split screen::, panel layout, white border, emphasis lines, hallway, sunlight, upper body, close-up',
      nl: 'A horizontal multi-panel comic spread sliced by an angled white panel divider. Larger left panel: upper body turning in a bright hallway. Narrower right panel: extreme close-up on startled eyes.',
      charActionTag: `${charTagBase}, surprised, looking back`,
      charNl: 'She turns halfway back in the left panel, her eyes wide in the angled right close-up.',
    },
    {
      size: 'portrait',
      tag: '1girl, 1.15::comic, multiple views, split screen::, panel layout, white border, thought bubble, rooftop, backlighting, full body, close-up',
      nl: 'A stepped 3-panel comic page separated by clean panel borders. Top panel: wide view under backlighting. Middle narrow panel: close-up on parted lips. Bottom panel: figure leaning against the railing.',
      charActionTag: `${charTagBase}, blush, looking away, leaning`,
      charNl: 'She leans by the railing across the stepped comic panels, averting her gaze.',
    },
  ];

  const chosen = variants[Math.floor(rng() * variants.length)] ?? variants[0];
  return {
    position: 'P2',
    tag: chosen.tag,
    ...(opts.nlOn ? { nl: chosen.nl } : {}),
    characters: [
      {
        name: '小雪',
        tag: chosen.charActionTag,
        ...(opts.nlOn ? { nl: chosen.charNl } : {}),
      },
    ],
    size: opts.lockedSize ?? chosen.size,
  };
}
