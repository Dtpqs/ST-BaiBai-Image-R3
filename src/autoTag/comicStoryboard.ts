import type { Orientation } from '@/backends/size';
import { parseImageTagContent, parseImageTags } from '@/st/imageTagRegex';

/**
 * 漫画分镜模式专用物理隔离引擎（仅当 `activeDirectorModeId === 'comic'` 或该标签带有明确漫画分格锚点时触发，
 * 默认模式、嬷系三档与自定义模式 100% 旁路不触碰）。
 *
 * 三重核心能力：
 * 1. 负面词冲突清洗：仅在漫画分镜生图时剔除 `multiple views`, `split screen`, `comic`, `multiple panels`,
 *    `comic panels`, `manga`, `4koma`, `2koma`, `grid`, `collage`, `character sheet`, `ref sheet`,
 *    `screentone`, `halftone`, `dithering` 等反分格词；仅当本图正向词含 `chibi` 时才按需剔除负面 `chibi` / `super deformed`；
 * 2. 轻量漏写兜底：若副 API 已写出 `comic` 分格词，100% 原样放行绝不强加权重或 `split screen`；
 *    仅在副 API 漏写 `comic` 时才补上温和的 `comic, multiple views` 兜底；
 * 3. 真随机洗牌导演抽签（含独立 Q 版分格 + 真随机重心方向打破左大右小 + 流动叙事与无框融合版式）+ 跨楼层记忆避重 + 动态轮换结构示例。
 */

/** 漫画模式下需要从负面提示词中精准剔除的反分格与网点压制词（不区分大小写，匹配完整逗号分段）。 */
const COMIC_CONFLICT_NEGATIVE_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*multiple\s+views\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*multiple\s+panels\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*split\s+screen\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*comic(?:\s+panels?|\s+strip)?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*manga\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*[234]koma\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*grid\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*collage\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:character|reference|ref)\s+sheet\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*screentones?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*halftones?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*dithering\s*(?:::)?$/i,
];

/** 仅当本图正向提示词确实包含 `chibi` 时，按需剔除画师串负面里的反 Q 版压制词。 */
const CHIBI_CONFLICT_NEGATIVE_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*chibi(?:\s+inset)?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*super\s+deformed\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*sd\s*(?:::)?$/i,
];

export interface StripComicNegativeOptions {
  /** 本张图正向提示词是否显式请求了 chibi（仅 true 时剥离负面 chibi / super deformed）。 */
  stripChibi?: boolean;
}

/**
 * 仅当画师串正面或正文正向词显式请求了 chibi 时，剥离负面提示词中的反 Q 版词（chibi / super deformed / sd），
 * 不动任何其他负面词（供快捷重Roll换 Q 版画师串时防压制使用）。
 */
export function stripChibiOnlyNegatives(negativePrompt: string): string {
  if (!negativePrompt.trim()) return negativePrompt;
  const kept = negativePrompt
    .split(',')
    .map(part => part.trim())
    .filter(part => {
      if (!part) return false;
      const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
      return !CHIBI_CONFLICT_NEGATIVE_PATTERNS.some(re => re.test(unwrapped));
    });
  return kept.join(', ');
}

/**
 * 漫画模式下清洗负面提示词：按英文逗号切分并剥离反多格/反漫画排版的冲突词，其余画质/解剖负面词原封不动保留。
 */
export function stripComicConflictNegatives(
  negativePrompt: string,
  opts: StripComicNegativeOptions = {},
): string {
  if (!negativePrompt.trim()) return negativePrompt;
  const patterns = opts.stripChibi
    ? [...COMIC_CONFLICT_NEGATIVE_PATTERNS, ...CHIBI_CONFLICT_NEGATIVE_PATTERNS]
    : COMIC_CONFLICT_NEGATIVE_PATTERNS;
  const kept = negativePrompt
    .split(',')
    .map(part => part.trim())
    .filter(part => {
      if (!part) return false;
      const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
      return !patterns.some(re => re.test(unwrapped));
    });
  return kept.join(', ');
}

/** 检测一段 Base.tag 是否已经具备漫画分格锚点或 CG 微距浮窗锚点（兼容新旧卡片，供重绘时识别负面词清洗使用）。 */
export function hasExplicitComicPanelAnchor(baseTag: string): boolean {
  const t = baseTag.toLowerCase();
  if (
    t.includes('1.15::comic') ||
    t.includes('1.2::comic') ||
    t.includes('1.15::multiple views::') ||
    (/\bmultiple views\b/.test(t) && /\bzoom layer\b/.test(t))
  ) {
    return true;
  }
  return (
    /\bcomic\b/.test(t) &&
    (/\bmultiple panels\b/.test(t) ||
      /\bmultiple views\b/.test(t) ||
      /\bdiagonal split\b/.test(t) ||
      /\boverlapping panels\b/.test(t) ||
      /\blayered panels\b/.test(t) ||
      /\basymmetrical layout\b/.test(t) ||
      /\bborderless panels\b/.test(t) ||
      /\bchibi inset\b/.test(t) ||
      /\bzoom layer\b/.test(t) ||
      /\bsplit screen\b/.test(t) ||
      /\b[234]koma\b/.test(t))
  );
}

/**
 * 漫画模式下对 Base.tag 做「仅漏写兜底」：
 * - 若副 API 已经老实写出了 `comic`（搭配斜切/叠层/不对称/无框等自由分格词），100% 原样放行绝不篡改、绝不强加权重或 `split screen`；
 * - 只有当副 API 真的偷懒连 `comic` 都没写时，才在最前端补上温和干净的 `comic, multiple views`。
 */
export function ensureComicPanelPositiveAnchor(baseTag: string): string {
  const trimmed = baseTag.trim();
  if (!trimmed) return 'comic, multiple views';
  if (/\bcomic\b/i.test(trimmed)) {
    return trimmed;
  }
  return `comic, multiple views, ${trimmed}`;
}

/* ============ 7 种流动叙事分镜手法 + 6 种差异化自由版式 + 真随机重心方向（打破左大右小） ============ */

export interface ComicTechniqueDef {
  id: string;
  name: string;
  desc: string;
}

export interface ComicGeometryDef {
  id: string;
  name: string;
  markerRegex: RegExp;
  layoutTags: string;
  nlPattern: string;
  preferredSize: Orientation | 'either';
}

export const COMIC_TECHNIQUES: readonly ComicTechniqueDef[] = [
  {
    id: 'before_after',
    name: '时间差连拍推进 (Split-Second Time Progression)',
    desc: '用 2～3 个剧情格表现连续的时间流动（例如：抬手/靠近的瞬间 → 触碰或开口 → 对方下一秒的表情与姿态变化），每一格都是活生生的人物动态，不要只放静物特写。',
  },
  {
    id: 'duo_gaze',
    name: '双人正反打视角转换 (Shot / Reverse-Shot Perspective Switch)',
    desc: '不同分格自由切换双人机位（如一格是双人同框互动、另一格切到 A 或 B 的正面反打反应，或双人分别占斜切/错落格视线交锋），打破双人只能挤在一格里的局限。',
  },
  {
    id: 'distance_cut',
    name: '远近景推镜叙事 (Cinematic Push-In / Pull-Back)',
    desc: '一格中景交代人物空间站位与双人关系，另一格骤然推进至面部神情/眼神震颤或动作接触瞬间，形成电影剪辑节奏。',
  },
  {
    id: 'popout',
    name: '破框跨格立体演出 (Border-Breaking Pop-out)',
    desc: '前景人物或双人互动直接冲破分格线跨压在相邻格之上（Base.tag 带 `overlapping panels, layered panels`），背后的 1～2 个剧情格承接前一秒动作或另一人的表情反应。',
  },
  {
    id: 'chibi_contrast',
    name: 'Q版反差演出 (Standalone Chibi Panel / + Bubble Combo)',
    desc: '表现口是心非、害羞炸毛、吃醋或内心吐槽时使用，**二选一（独立 Q 版分格永远必保底，绝不只画微小气泡 Q！）**：① **纯独立 Q 版分格**——把其中一整个独立分格画成 Q 版小人画面（Base.tag 写 `chibi`，不加 `thought bubble`）；② **独立 Q 版分格 + 角落想法气泡 Q 同页双出**——除了 1 个独立 Q 版分格外，还在正比大格角落叠入 1 个想法气泡 Q 版小人（Base.tag 写 `chibi, chibi inset, thought bubble`）！**独立 Q 版格的位置完全自由——可放在开篇第一格、中段插格、左上/右上斜格或收尾格，绝不要总是锁死在最后一格！**无论哪种，变 Q 角色自己的 `characters[].tag` 都必须同步写 `chibi`、`characters[].nl` 点明其独立 Q 版分格演出；仅严肃悲剧、生死危机或激烈显式性爱时跳过。',
  },
  {
    id: 'unseen_subtlety',
    name: '表面镇定×暗处微动作 (Calm Exterior vs Hidden Action)',
    desc: '一格拍双人对话或角色表面从容的神情，另一格切到对方看不见的隐秘小动作（背后微颤的手指、泛红的耳尖、暗中攥紧的衣角），按需配无字漫符（`sweatdrop`, `spoken ellipsis`）。',
  },
  {
    id: 'montage',
    name: '情绪碎片与景物留白 (Atmospheric Emotion Montage)',
    desc: '适合细腻抒情或安静氛围段：主人物情绪格 + 1 个情绪眼神/姿态格，最多配 1 个有剧情意义的局部或关键道具隐喻，保持人物叙事为主体、不堆砌纯静物。',
  },
];

export const COMIC_GEOMETRIES: readonly ComicGeometryDef[] = [
  {
    id: 'borderless_montage',
    name: '无硬框呼吸感融合页 (Borderless Free-Flow Fusion)',
    markerRegex: /borderless\s+panels|borderless\s+montage|free-flow/i,
    layoutTags: 'comic, multiple views, borderless panels, montage',
    nlPattern:
      'A borderless free-flow manga composition blending a main figure or two-shot seamlessly into 1–2 drifting emotional reaction or perspective-shift moments across soft negative space with no hard boxes...',
    preferredSize: 'either',
  },
  {
    id: 'diagonal_slash',
    name: '锐角斜切多格叙事 (Dynamic Angled / Diagonal Multi-Cut)',
    markerRegex: /diagonal\s+split|diagonal|angled\s+(?:panel|divider|cut|slanted)/i,
    layoutTags: 'comic, multiple panels, diagonal split, dynamic angle',
    nlPattern:
      'A dynamic manga spread sliced by bold slanted diagonal dividers into 2–3 uneven story panels showing action progression or two-character shot/reverse-shot...',
    preferredSize: 'landscape',
  },
  {
    id: 'cinematic_bands',
    name: '错落宽幅电影三横格 (Uneven 3-Tier Cinematic Horizontal Panels)',
    markerRegex: /three\s+uneven\s+horizontal|top\s+panel[\s\S]*middle\s+panel|3-tier|cinematic\s+bands/i,
    layoutTags: 'comic, multiple panels, asymmetrical layout',
    nlPattern:
      'A vertical 3-panel manga page arranged in uneven horizontal tiers (place an opening hook or standalone chibi beat freely in the top, middle, or bottom tier according to rhythm rather than always putting chibi last)...',
    preferredSize: 'portrait',
  },
  {
    id: 'layered_popout',
    name: '破框跨格立体叠层 (Overlapping Pop-Out Narrative Page)',
    markerRegex: /overlapping\s+panels|breaking\s+out|overlaps?\s+the\s+(?:gutter|divider|panel)|pop-out/i,
    layoutTags: 'comic, multiple panels, layered panels, overlapping panels',
    nlPattern:
      'A layered manga page where the foreground character or pair steps freely across the panel divider, backed by 2 uneven narrative panels showing the preceding beat and the partner reaction...',
    preferredSize: 'portrait',
  },
  {
    id: 'asymmetric_tl',
    name: '错落 T/L 型多格日漫页 (Asymmetric T/L Multi-Character Page)',
    markerRegex: /asymmetrical\s+layout|t-shaped|l-shaped|stacked\s+(?:left|right|top|bottom)\s+panels/i,
    layoutTags: 'comic, multiple panels, asymmetrical layout, layered panels',
    nlPattern:
      'An asymmetric 3-panel manga page combining one expansive anchor panel with two uneven companion panels advancing character interaction, perspective change, or a standalone chibi reaction panel...',
    preferredSize: 'either',
  },
  {
    id: 'floating_narrative',
    name: '主画幅 + 悬浮叙事副格 (Full-Bleed Main + Floating Narrative Panel)',
    markerRegex: /floating\s+(?:panel|cut-in|inset)|zoom\s+layer/i,
    layoutTags: 'comic, multiple panels, zoom layer, layered panels',
    nlPattern:
      'A full-bleed manga composition anchored by one expressive main scene with an overlapping floating panel showing the partner counter-expression, next-second action, or a standalone chibi reaction...',
    preferredSize: 'either',
  },
];

/** 真随机视觉重心方向池：彻底打破永远「左大右小」的模板惯性。 */
export const COMIC_WEIGHT_DIRECTIONS: readonly string[] = [
  '右大左小（主画面放右侧，左侧安排斜切/叠落副格或反打反应格）',
  '上大下小（上方铺开主剧情格，下方安排错落推进格或独立 Q 版/反打格）',
  '下大上小（上方先用窄格/斜格铺垫动作前奏，下方大画幅落定高潮互动或反差表情）',
  '对角呼应（左上与右下错位斜切，打破水平垂直对齐）',
  '三段纵深流动（自上而下或错落三格推进时间差与视角转换，不偏重单边）',
  '左大右小（主画面放左侧，右侧安排推进或反打格）',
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
 * 为本次 `[漫画分镜]` 请求生成**真随机洗牌 + 重心方向随机 + 跨楼层避重**的动态导演场记指令：
 * - 包含 `chibi_contrast`（独立 Q 版分格）在内的全部 7 种叙事切镜均参与洗牌；
 * - 避开最近楼层已用几何版式，同时随机抽 1 个重心方向打破千篇一律的「左大右小」。
 */
export function buildComicRandomDirectorNote(
  recentRawMessages: readonly string[],
  rng: () => number = Math.random,
): string {
  const recentGeoIds = new Set(detectRecentComicGeometryIds(recentRawMessages));
  const freshGeos = COMIC_GEOMETRIES.filter(g => !recentGeoIds.has(g.id));
  const geoPool = freshGeos.length >= 2 ? freshGeos : COMIC_GEOMETRIES;

  const shuffledGeos = shuffleWithRng(geoPool, rng);
  const shuffledTechs = shuffleWithRng(COMIC_TECHNIQUES, rng);
  const shuffledDirs = shuffleWithRng(COMIC_WEIGHT_DIRECTIONS, rng);

  const pickGeoA = shuffledGeos[0];
  const pickGeoB = shuffledGeos[1] ?? shuffledGeos[0];
  const pickTechA = shuffledTechs[0];
  const pickTechB = shuffledTechs[1] ?? shuffledTechs[0];
  const pickDir = shuffledDirs[0];

  const chibiAlreadyPicked = pickTechA.id === 'chibi_contrast' || pickTechB.id === 'chibi_contrast';
  const avoidLine =
    recentGeoIds.size > 0
      ? `- 跨楼层避重：最近楼层刚用过【${COMIC_GEOMETRIES.filter(g => recentGeoIds.has(g.id))
          .map(g => g.name)
          .join('、')}】，本楼换用下方新推荐版式。`
      : '- 流动叙事提醒：副格优先表现人物反打视角、动作时间差推进、双人跨格互动或独立 Q 版格，不要全画成纯静物/局部碎片。';

  const techHeader = chibiAlreadyPicked
    ? '- 本轮随机推荐切镜（二选一贴合正文情绪；若本楼出多张则各张分别采用不同切镜；若抽中 Q 版而正文为严肃悲剧/生死危机/激烈显式性爱则改用另一项）：'
    : '- 本轮随机推荐切镜（二选一贴合正文情绪；若本楼出多张则各张分别采用不同切镜；若正文含吐槽、害羞反差或轻松日常，亦可自由选用「Q版反差演出」）：';

  return [
    '【漫画分镜 · 本轮动态导演抽签指令（仅本轮生效）】',
    avoidLine,
    `- 本轮随机视觉重心方向：**${pickDir}**（按此方向安排主副格方位，打破固定的左大右小惯性！）。`,
    techHeader,
    `  ① ${pickTechA.name}：${pickTechA.desc}`,
    `  ② ${pickTechB.name}：${pickTechB.desc}`,
    '- 本轮随机推荐自由版式（择一直接采用其推荐分格 Tag，并在 Base.nl 用自然英文描述各格视角与时间流动）：',
    `  ① ${pickGeoA.name} —— 推荐分格 Tag：\`${pickGeoA.layoutTags}\` ｜ 句式参考：\`${pickGeoA.nlPattern}\``,
    `  ② ${pickGeoB.name} —— 推荐分格 Tag：\`${pickGeoB.layoutTags}\` ｜ 句式参考：\`${pickGeoB.nlPattern}\``,
    '- 结构与气泡要点：直接用自然分格 Tag（不加 `1.15::` 权重，不用 `split screen`、`white border`、`panel layout`）；出现 Q 版时只能在「纯独立 Q 版分格」与「独立 Q 版分格 + 角落想法气泡 Q 版（`chibi inset, thought bubble`）」之间二选一（绝不单独只画气泡 Q 而没有独立 Q 版格，也切勿放空白无人的 `thought bubble`）；不用空白文字气泡，改用无字图标气泡与漫符（`spoken heart`, `spoken question mark`, `spoken exclamation mark`, `spoken ellipsis`, `sweatdrop`, `anger vein`, `emphasis lines`, `speed lines`, `sound effects`）。',
  ].join('\n');
}

/**
 * 为 `[漫画分镜]` 模式提供 3 套方向各异（右大左小 / 上下三横格+独立 Q 版格 / 无硬框自由融合）的轮换协议示例。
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
      size: 'landscape',
      tag: '1girl, comic, multiple panels, diagonal split, dynamic angle, emphasis lines, sound effects, hallway, window light, medium shot, close-up',
      nl: 'A dynamic horizontal manga spread sliced by an angled diagonal divider with the larger anchor frame on the right. Narrower left panel: medium shot as she halts mid-step in the bright hallway. Larger right angled panel: upper-body turn back toward the camera with widened eyes and emphasis lines.',
      charActionTag: `${charTagBase}, surprised, widened eyes, looking back`,
      charNl: 'She halts mid-step in the left panel, then spins halfway around in the larger right angled frame.',
    },
    {
      size: 'portrait',
      tag: '1girl, comic, multiple panels, asymmetrical layout, chibi, sweatdrop, spoken exclamation mark, indoors, soft lighting, upper body',
      nl: 'An uneven 3-panel vertical manga page progressing in time. Opening top standalone chibi panel: her full chibi self flailing hands in flustered panic with a sweatdrop. Narrow middle panel: quick sideways glance as she steadies her breath. Expansive lower panel: upper body leaning calmly by a desk trying to look composed.',
      charActionTag: `${charTagBase}, blush, flustered, looking away, chibi`,
      charNl: 'She panics as an expressive chibi figure across the opening top panel, then regains a composed normal-proportioned posture with a faint blush in the lower panels.',
    },
    {
      size: 'portrait',
      tag: '1girl, comic, multiple views, borderless panels, montage, spoken ellipsis, rooftop, natural light, medium shot, close-up',
      nl: 'A borderless free-flow manga montage without hard boxes: an expansive lower main figure leans against the rooftop railing in natural light, blending seamlessly upward into a drifting close-up vignette of her softened expression looking sideways.',
      charActionTag: `${charTagBase}, serious, sideways glance, holding letter`,
      charNl: 'She leans by the railing in the lower full-bleed pose while the upper borderless vignette shifts closer onto her quiet sideways glance.',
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
