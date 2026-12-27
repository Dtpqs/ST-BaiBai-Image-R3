import type { ChatMsg } from '@/api/client';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import { normalizeOrientation, type Orientation } from '@/backends/size';
import { CHAR_TAG_FIELDS, type CharTagEntry } from '@/state/charTags';

/**
 * 画集特典盲盒词库、配置规范化与双轨副 API 提示词/解析工具。
 *
 * 设计要点：
 * 1. 内置 32 套精雕细琢的特典盲盒词（画报媒介 8 套 + 趣味日常 9 套 + AU 变身 8 套 + 私密限定 7 套），
 *    全部遵循精细长短句 + NAI 权重写法，按题材自然搭配层次配饰（避免无脑全员扣帽）；
 *    严禁易偏黄的宽泛 warm colors、严禁生硬 split screen / white border、严禁商业商标。
 * 2. 永远先由前端代码做防重复随机抽签（按设定张数抽取，带 CSPRNG + 本楼/近期冷却避重），
 *    只把抽中的对应套数发给副 API，防止词库扩大撑爆副 API 上下文；
 *    抽到「毛绒变身·超级毛茸茸」时额外由前端随机抽签指定动物物种，避免同对角色永远锁死同一种动物。
 * 3. 支持「同轮并出（跟随生图副 API 一批出 tag）」与「单独再出一轮（分两批，可选专用副 API 渠道）」双模式，
 *    以及楼层随时手动开盒（自动读取角色库当前形象、可手动增删人物、可随机或指定样式、可自由设定张数）。
 */

export type BonusBuiltinCategory = 'editorial' | 'daily' | 'au' | 'nsfw';
/** 分类 ID：内置 4 大基础类，或用户自定义细化分类 ID（`bn_cat_...`） */
export type BonusCategory = BonusBuiltinCategory | (string & {});
export type BonusTriggerMode = 'off' | 'random' | 'always';
export type BonusApiMode = 'same_round' | 'separate_round';
export type BonusDedupeMode = 'global' | 'character' | 'recent';
/** 盲盒参演选人模式：auto=AI 智能选人（在勾选名单范围内按剧情与题材自由挑选） | manual=手动勾选（严格白名单 + 精确出镜方式） */
export type BonusCastMode = 'auto' | 'manual';
/** 全局手动勾选模式下的出镜方式：全部同框 / 所选随机 1～2 人 / 所选随机 1 人 / 所选随机 2 人 */
export type BonusManualCastPick = 'all' | 'random_1_2' | 'random_1' | 'random_2';
/** 楼层手动开盒弹窗的出镜方式：额外包含 ai_pick（所选随机出镜：每张根据勾选范围由 AI 结合提示词自由挑选） */
export type BonusManualDrawPick = BonusManualCastPick | 'ai_pick';

export const BONUS_MANUAL_CAST_PICK_OPTIONS: Array<{ value: BonusManualCastPick; label: string }> = [
  { value: 'all', label: '所选全部出镜' },
  { value: 'random_1_2', label: '所选随机 1～2 人' },
  { value: 'random_1', label: '所选随机 1 人' },
  { value: 'random_2', label: '所选随机 2 人' },
];

export const BONUS_MANUAL_DRAW_PICK_OPTIONS: Array<{ value: BonusManualDrawPick; label: string }> = [
  { value: 'all', label: '所选全部出镜' },
  { value: 'ai_pick', label: '所选随机出镜' },
  { value: 'random_1_2', label: '所选随机 1～2 人' },
  { value: 'random_1', label: '所选随机 1 人' },
  { value: 'random_2', label: '所选随机 2 人' },
];
export type ConcreteBonusBoxTheme =
  | 'snow-globe'
  | 'firefly-jar'
  | 'ink-scroll'
  | 'pixel-chest'
  | 'wax-envelope'
  | 'retro-tape'
  | 'polaroid-cam'
  | 'cube'
  | 'orrery'
  | 'gacha';
export type BonusBoxTheme = 'random' | ConcreteBonusBoxTheme;

export const CONCRETE_BONUS_BOX_THEMES: readonly ConcreteBonusBoxTheme[] = [
  'cube',
  'orrery',
  'gacha',
  'pixel-chest',
  'snow-globe',
  'firefly-jar',
  'ink-scroll',
  'wax-envelope',
  'retro-tape',
  'polaroid-cam',
];

export const BONUS_BUILTIN_CATEGORIES: readonly BonusBuiltinCategory[] = ['editorial', 'daily', 'au', 'nsfw'];
/** 分类总数硬上限（含 4 个内置基础大类，最多再新建 26 个自定义细化分类，防分类失控） */
export const MAX_BONUS_CATEGORIES = 30;
export const MAX_CUSTOM_BONUS_CATEGORIES = MAX_BONUS_CATEGORIES - BONUS_BUILTIN_CATEGORIES.length;

export const BONUS_BOX_THEMES: { value: BonusBoxTheme; label: string }[] = [
  { value: 'random', label: '每楼随机' },
  { value: 'cube', label: '白金典藏礼盒' },
  { value: 'orrery', label: '星夜金平糖魔盒' },
  { value: 'gacha', label: '精灵球特典扭蛋' },
  { value: 'pixel-chest', label: '像素星光宝箱' },
  { value: 'snow-globe', label: '冬雪水晶球' },
  { value: 'firefly-jar', label: '夏夜萤火瓶' },
  { value: 'ink-scroll', label: '丹青水墨手卷' },
  { value: 'wax-envelope', label: '旧日信封' },
  { value: 'retro-tape', label: '复古磁带盒' },
  { value: 'polaroid-cam', label: '抹茶拍立得机' },
];

/** 仅含 10 款具体 3D 盲盒外观（供下拉选择用；随机统一收拢到「随机外观样式」开关）。 */
export const CONCRETE_BONUS_BOX_OPTIONS: readonly { value: ConcreteBonusBoxTheme; label: string }[] =
  BONUS_BOX_THEMES.filter(
    (t): t is { value: ConcreteBonusBoxTheme; label: string } => t.value !== 'random',
  );

export const BONUS_CATEGORY_LABELS: Record<BonusBuiltinCategory, string> = {
  editorial: '画报媒介',
  daily: '趣味日常',
  au: 'AU变身',
  nsfw: '私密限定',
};

export interface BonusCustomCategory {
  id: string;
  name: string;
  /** 归属/兜底基础大类：删除分类或导入选择「归回四大基础类」时自动落回该类 */
  baseCategory: BonusBuiltinCategory;
  /** 是否受「私密限定 (NSFW)」随机总开关保护（默认 false） */
  isNsfw?: boolean;
}

export interface BonusCategoryMeta {
  id: BonusCategory;
  name: string;
  builtin: boolean;
  baseCategory: BonusBuiltinCategory;
  isNsfw: boolean;
  enabled: boolean;
}

export const BONUS_TRIGGER_MODES: { value: BonusTriggerMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'random', label: '随机' },
  { value: 'always', label: '常驻' },
];

export const BONUS_API_MODES: { value: BonusApiMode; label: string }[] = [
  { value: 'same_round', label: '跟随生图副 API 同轮并出' },
  { value: 'separate_round', label: '单独再出一轮' },
];

export const BONUS_DEDUPE_MODES: { value: BonusDedupeMode; label: string }[] = [
  { value: 'global', label: '全局库不重复' },
  { value: 'character', label: '角色库不重复' },
  { value: 'recent', label: '近期轻量避重' },
];

export interface BonusPreset {
  id: string;
  name: string;
  category: BonusCategory;
  /** true = 替换原常服或改变形态（AU 变身 / 换装生活场景）；false = 保留当前形象仅按媒介精修构图与光影 */
  restyleOutfit: boolean;
  /** 推荐画幅方向：仅强依赖画幅的样式固定横/竖（如四连拍横幅、冬日恋歌竖幅），其余按构图自动 */
  orientation: 'portrait' | 'landscape' | 'auto';
  /** 是否参与随机盲盒池 */
  enabled: boolean;
  /** 精美的 NAI 视觉风格、构图、服饰头饰/形态与氛围指引（喂给副 API 润色用） */
  prompt: string;
  /** 是否为内置只读基线词条 */
  builtin?: boolean;
}

export interface BonusTagMeta {
  presetId: string;
  title: string;
  category: BonusCategory;
  /** 抽中时所属分类显示名（自定义分类改名或删除后，老楼层卡片仍能显示准确分类名） */
  categoryLabel?: string;
  /** 10~25 字特典题记/画册短注，可空 */
  note?: string;
  /** 参演角色名列表，用于卡片眉标展示 */
  cast?: string[];
}

export interface BonusSettings {
  mode: BonusTriggerMode;
  /** 随机模式触发概率：5 ~ 100 */
  probability: number;
  /** 每次生成张数：≥1 正整数（与正文 maxImages 同口径，前端抽签与解析层硬截断） */
  countPerFloor: number;
  /** 副 API 调度：同轮并出 / 单独再出一轮 */
  apiMode: BonusApiMode;
  /** 单独一轮模式专用渠道 ID（空串 = 复用生图副 API） */
  channelId: string;
  /** 随机保底去重策略：全局库不重复 / 角色库不重复 / 近期轻量避重 */
  dedupeMode: BonusDedupeMode;
  /** 参演选人模式：auto=AI 智能选人 | manual=手动勾选 */
  castMode: BonusCastMode;
  /** 手动勾选模式下的出镜方式：全部出镜 / 所选随机 1～2 人 / 所选随机 1 人 / 所选随机 2 人 */
  manualCastPick: BonusManualCastPick;
  /** 全局本轮已开/已抽盲盒 ID（独立文件仓持久化，不进词库备份） */
  drawnGlobalIds: string[];
  /** 按角色名分开记录的本轮已开/已抽盲盒 ID（独立文件仓持久化，不进词库备份） */
  drawnByCharacter: Record<string, string[]>;
  /** 特典出图后自动加入图库收藏池 */
  autoFavorite: boolean;
  /** 是否允许「私密限定 (NSFW)」分类参与全部池随机抽签（默认关闭防误触；手动切到私密限定分类仍可随时点选/单抽） */
  allowNsfwInRandom: boolean;
  /** 楼层盲盒 3D 外观皮肤（random = 每楼按楼层稳定随机选三款之一） */
  boxTheme: BonusBoxTheme;
  /** 开盒瞬间播放轻柔合成风铃音效（零外部音频文件，默认开启） */
  boxSfx: boolean;
  /** 内置词条的用户覆盖（可改 prompt / name / enabled / restyleOutfit / orientation / category） */
  builtinOverrides: Record<string, Partial<Omit<BonusPreset, 'id' | 'builtin'>>>;
  /** 用户自定义新增的特典词条 */
  customPresets: BonusPreset[];
  /** 用户自定义细化分类（最多 26 个；加上内置 4 大类总计上限 30 个） */
  customCategories: BonusCustomCategory[];
  /** 分类级总开关：记录暂停参与全池随机抽签的分类 ID（保留组内单条 enabled 勾选记忆） */
  disabledCategories: string[];
}

export interface BonusCastMember {
  name: string;
  /** 角色身份/外貌锚点（已按 AU 换装与否整理） */
  appearanceTag: string;
  outfitTag: string;
  fandomTag: string;
  nl: string;
}

export interface ParsedBonusCard {
  tag: string;
  nl: string;
  negative: string;
  characters: ImageCharacterPrompt[];
  size: Orientation;
  bonus: BonusTagMeta;
}

/* ============ 32 套内置精美特典盲盒词库 ============ */

export const BUILTIN_BONUS_PRESETS: readonly BonusPreset[] = [
  /* ——— 一、画报媒介向（8 套） ——— */
  {
    id: 'bn_magazine_cover',
    name: '前卫时尚·杂志封面',
    category: 'editorial',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 前卫时尚杂志封面】将角色拍成高定独立时尚杂志封面大片。采用错落非对称多视角叠压构图（主视觉全身或大半身定格 + 侧脸或局部眼神/手部特写小画框错位叠放，忌生硬对称并排两个半身像），配合极简超大背景英文排版视觉感（仅用 1-2 个抽象时尚词或留白，严禁堆砌长段乱码文字或真实商标）、高对比精致配色与轻度印刷纸张颗粒感；换上剪裁利落的高级时装并搭配精致金属发饰、叠戴耳饰与丝巾/手套等层次配饰，眼神富有镜头表现力。参考词感：((editorial fashion magazine cover)), ((asymmetrical layered composition)), inset detail close-up frame, crisp studio rim lighting, tailored haute couture silhouette, minimalist metallic hair clip, layered earrings and silk scarf, subtle print paper texture, bold negative space.',
  },
  {
    id: 'bn_scrapbook',
    name: '极繁主义·杂志剪贴簿',
    category: 'editorial',
    restyleOutfit: false,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 极繁主义手账剪贴簿】把角色做成精致华丽的杂志剪贴簿拼贴页。核心角色主体带有清晰的粗白贴纸描边，周围错落环绕纸胶带、邮票碎纸、蕾丝花边、干花书签、星月贴纸、小物拍立得切片与微妙纸张阴影，整体呈现繁复却主次分明的手账层次感，底纸为干净柔和的浅米/冷灰纸纹。参考词感：((maximalist collage scrapbook aesthetic)), 1.3::thick white sticker outline around subject::, layered washi tape, pressed dried flowers, vintage postage stamps, paper cutout shadows, charming editorial ephemera, lively dynamic pose, crisp paper grain.',
  },
  {
    id: 'bn_runway_backstage',
    name: '复古秀场·后台抓拍',
    category: 'editorial',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 复古时装周后台抓拍】直击秀场后台或 T 台谢幕瞬间的胶片纪实抓拍。换上质感考究的复古高定礼服/廓形外套，搭配复古丝绒宽发箍、架在头顶的复古墨镜、珍珠耳坠、缎面长手套与叠搭珠宝（严禁出现具体商业品牌商标文字）；带点漫不经心的回眸或整理衣领动作，采用 90 年代胶片直打闪光灯与轻微景深虚化，背景隐约有化妆镜灯光与衣架，冷暖光影层次克制通透不发黄。参考词感：((vintage fashion show backstage candid)), direct camera flash, 35mm film grain, tailored avant-garde couture outfit, velvet headband or vintage sunglasses resting on hair, pearl drop earrings and satin gloves, effortless candid glance over shoulder, dressing mirror lights bokeh, crisp cool-neutral white balance.',
  },
  {
    id: 'bn_cyber_poster',
    name: '赛博霓虹·映画海报',
    category: 'editorial',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 未来赛博映画海报】以经典科幻电影海报的排版张力呈现角色。采用双重曝光叠影与都市高楼雨夜剪影切分构图，清冷的青蓝、电光靛蓝与局部品红/琥珀霓虹高光形成电影级冷暖撞色（保持肤色自然通透不发黄）；角色换上未来感机能风长款风衣/高领暗纹战衣，搭配透明科技感护目镜或金属发夹/发光耳骨夹，细雨顺着发梢滑落，画面文字极度精简或全无。参考词感：((cinematic sci-fi movie poster composition)), 1.3::double exposure silhouette::, rain-slicked neon metropolis skyline, cyan and magenta rim lighting, dramatic atmospheric haze, futuristic sleek trench coat, translucent cyber visor goggles resting on forehead, metallic ear cuff, contemplative gaze, high-contrast film still.',
  },
  {
    id: 'bn_purikura_4cut',
    name: '拍立得四连拍 · 拍贴机',
    category: 'editorial',
    restyleOutfit: false,
    orientation: 'landscape',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 横幅拍贴机四连拍（务必横幅构图）】以横向四格并排或横幅 2×2 四格拍贴机连拍形式展示角色鲜活可爱的连续互动！四格各自有明显不同的表情、道具与小动作差分（例如：比耶 wink、戴上搞笑猫耳发箍/墨镜、凑近镜头捏脸鼓腮帮、笑场歪头互相靠肩），背景为清透浅色幕布配极简星星/爱心手绘涂鸦点缀，闪光灯柔和清透、洋溢真实生动的青春抓拍感。参考词感：((horizontal photo booth four-cut strip)), multiple views, 2x2 grid or four horizontal sequential frames, varied lively expressions across four shots, cute novelty hairband and playful glasses props, playful close-up poses, soft studio flash, clean pastel backdrop, cute doodle sparkles, crisp natural skin tone.',
  },
  {
    id: 'bn_cinema_still',
    name: '重庆森林·港风画报',
    category: 'editorial',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 重庆森林式 90 年代港风电影画报】把角色拍成王家卫《重庆森林》风格的经典 90 年代港片复古映画海报！强烈鲜明的港风胶片调色：冷冽翡翠青绿荧光灯与迷离霓虹绯红/洋红招牌光影交织（严禁发黄暗沉），带有标志性的慢快门抽帧动态拖影、浓郁复古 35mm 胶片粗颗粒与湿润迷蒙的潮气光泽；角色换上 90 年代复古港风穿搭（宽松卡其风衣配复古墨镜、花纹丝质衬衫或做旧牛仔外套），置身繁华迷离的深夜香港街头霓虹灯牌下、午夜快餐档玻璃窗倒影前或穿梭在虚化流动的人潮中，眼神疏离又暗藏暧昧心事，构图极具艺术电影海报张力与戏剧留白（严禁堆砌乱码文字）。参考词感：((1990s Hong Kong cinema poster aesthetic)), ((Wong Kar-wai Chungking Express film mood)), vivid emerald teal fluorescent lighting and neon crimson glow, subtle slow-shutter motion blur trails, heavy authentic 35mm film grain, vintage 90s trench coat or patterned retro shirt with tinted sunglasses, reflection on midnight snack bar glass and glowing Cantonese neon street bokeh, poetic longing glance, dramatic poster framing, crisp high-contrast color grading.',
  },
  {
    id: 'bn_tarot_exlibris',
    name: '烫金塔罗牌 · 藏书票',
    category: 'editorial',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · 古典烫金塔罗牌/藏书票】把角色绘成一张华美精致的命运塔罗大阿卡那牌或典藏藏书票。角色换上充满神秘仪式感的星月刺绣长袍、垂坠披肩与华美头饰（星月金属发冠、蕾丝轻纱头巾或垂珠星辰额饰），手持象征意象（星盘、银钥匙、荆棘玫瑰、沙漏或圣杯），外围环绕新艺术运动风格的纤细金属雕花拱门边框、星象刻度与藤蔓纹饰，层次细密华贵。参考词感：((ornate tarot card illustration)), art nouveau filigree arch frame, celestial moon and stars motifs, intricate metallic gold-ink linework, ceremonial embroidered cloak and robe, delicate crescent crown or sheer starry veil headpiece, symbolic prop in hand, refined museum print aesthetic, crisp clean lineart.',
  },
  {
    id: 'bn_chibi_merch_wall',
    name: 'Q版谷美·周边展示',
    category: 'editorial',
    restyleOutfit: false,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【画报媒介 · Q 版谷美立牌与贴纸陈列】将角色变成一整套让人爱不释手的官方Q版谷美周边展示页！画面主体为带透明亚克力光泽边缘与底座的精致 Q 版角色立牌，周围错落点缀几枚不同表情（气鼓鼓、星星眼、打瞌睡、开心比心）的粗白边 Q 版模切贴纸与迷你金属挂件，背景为清爽干净的展示底纸。参考词感：((chibi acrylic standee and die-cut sticker sheet showcase)), 1.3::chibi::, glossy clear acrylic edge highlight, multiple cute chibi expressions with thick white sticker border, miniature charm accessories, clean studio product flatlay aesthetic, crisp pastel palette.',
  },

  /* ——— 二、趣味日常向（9 套） ——— */
  {
    id: 'bn_little_kid_oversized',
    name: '童年时光机 · 小小的我们',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 童年时光机】时光倒流，展现角色 5-7 岁小时候的真实童年模样！严格保留原角色的标志性发色、瞳色、发型神韵与性格反差（例如原本冷静沉稳的人小时候依然皱着小眉头故作小大人）；换上合身又可爱的精致童装（如背带短裤/水手领针织小毛衣/格纹小斗篷与短袜小皮鞋），搭配可爱小发卡或绒球围巾，手里抱着旧毛绒玩偶、拿着彩色棒棒糖或背着迷你小书包，在洒满阳光的童年院落或儿童房里软萌又怀旧。参考词感：((childhood flashback young kid version)), adorable 6-year-old child reimagining preserving original hair color eyes and personality, tailored cute children outfit with overalls or sailor knit sweater, cute hairpins or mini scarf, holding plush toy or lollipop, chubby soft cheeks, bright nostalgic afternoon sunlight, crisp storybook colors.',
  },
  {
    id: 'bn_winter_love_song',
    name: '冬日恋歌·多格连拍',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'portrait',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 冬日恋歌多格连贯竖图连拍（务必竖屏构图）】以竖屏上下错落的多格叙事连拍分镜（2~4 格流动自然的无硬白边连贯构图，避免呆板对半分与粗大外白框）展现冬日雪景里的浪漫日常，**每一格的动作、景别与构图必须截然不同**：例如雪中举着相机互相抓拍回眸、蹲在厚雪地里一起给戴围巾的小雪人装眼睛、伸手在蓬松积雪上画爱心或仰头接住飘落的雪花。角色换上层次丰富的冬日保暖穿搭：厚实的格纹羊绒围巾、毛领呢子大衣、毛绒耳罩或针织发带与保暖手套，鼻尖和双颊微微泛红，呼吸化作清透白雾。参考词感：((winter love song vertical multi-panel photo story)), multiple views, vertical sequential panels of distinct snowy moments, candid camera snapshot in falling snow, building a cute snowman with scarf together, drawing a heart in fresh snow with gloved hands, fluffy earmuffs or chunky plaid scarf, fur-trimmed wool coat and warm mittens, rosy cheeks, visible cold breath, crisp crystalline winter light.',
  },
  {
    id: 'bn_carousel_night',
    name: '游乐场旋转木马 · 梦幻夜场',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 游乐场夜场旋转木马】角色在华灯初上的游乐场里乘坐精致华丽的复古旋转木马！换上精致约会穿搭（软糯针织毛衣/呢大衣/围巾），头上戴着可爱的游乐园主题发箍（发光星月发箍/毛绒兽耳发箍），扶着金色立柱回眸浅笑或微微发愣，手里拿着蓬松棉花糖或透亮发光气球；背景是如梦似幻的旋转木马串灯焦外散景与夜空摩天轮，微风吹起碎发，浪漫又充满生活气。参考词感：((amusement park carousel at twilight)), riding ornate vintage wooden carousel horse, cute theme-park glowing headband, soft scarf and stylish autumn-winter date coat, glowing fairground string lights bokeh, Ferris wheel silhouette in deep indigo night sky, holding fluffy cotton candy, joyful genuine smile, wind-swept hair, crisp luminous highlights.',
  },
  {
    id: 'bn_chibi_haunted_house',
    name: 'Q 版鬼屋大冒险',
    category: 'daily',
    restyleOutfit: false,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · Q 版鬼屋大冒险】角色化身超可爱的软萌 Q 版小人闯进游乐园鬼屋！若是多人则极致放大反差萌（有人吓得眼睛瞪圆、波浪嘴尖叫、死死抱住同伴胳膊或扯住衣角，另一人淡定举着手电筒照下巴或忍笑安抚）；若是单人则缩着脖子强装镇定举着小手电筒；周围漂浮着圆滚滚的呆萌布偶小幽灵、紫蓝色小灯笼和漫符汗滴，喜剧感十足。参考词感：((chibi haunted house comedy adventure)), 1.3::chibi::, hilarious contrasting reactions, panicked wavy mouth clinging to sleeve, calm flashlight beam, cute round cartoonish bedsheet ghosts floating around, comic sweatdrop and exclamation symbols, playful spooky indigo and violet glow.',
  },
  {
    id: 'bn_convenience_store_night',
    name: '日常烟火·深夜便利店',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 深夜便利店窗边】角色换上宽松自在的深夜外出叠穿私服（连帽卫衣配轻薄夹克外套、松垮围巾、随性碎发），坐在 24 小时便利店靠窗高脚凳上或站在亮灯玻璃门外。手里捧着冒着细微白气的关东煮纸杯、热牛奶或拆开一半的冰棍，窗外是微湿的安静街道与清冷路灯倒影，室内明亮通透的白炽灯光映出角色彻底卸下防备的温柔放松神态。参考词感：((late night convenience store window scene)), cozy layered oversized hoodie and casual jacket, soft scarf, relaxed natural hair, holding steaming oden cup or popsicle, sitting by glass counter, quiet rainy midnight street outside, clean crisp fluorescent interior light contrasting cool night blue outside, candid slice-of-life mood.',
  },
  {
    id: 'bn_rainy_transparent_umbrella',
    name: '日常烟火·雨天透明伞',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 雨天透明伞】细雨淅沥的傍晚街头，角色撑着一把挂满晶莹水珠的透明雨伞（若是双人则自然贴近肩并肩共撑一伞，微微倾斜伞面护住身旁人；单人则仰头轻接雨滴或安静回眸）。换上剪裁清爽的翻领风衣/针织雨天私服，搭配系带丝巾与精致耳饰，发丝微湿贴在颊边，空气清冽通透，湿润路面映出清冷碎光，氛围温柔心动。参考词感：((holding clear vinyl umbrella in gentle rain)), sparkling raindrops beading on transparent umbrella canopy, close shoulder-to-shoulder proximity, tailored trench coat with neck scarf and delicate earrings, damp windswept hair strands, glistening wet pavement reflections, cool misty blue twilight atmosphere, tender sidelong glance.',
  },
  {
    id: 'bn_cat_cafe_buried',
    name: '猫咪咖啡馆 · 被小猫埋没',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 被小猫淹没】角色在安静明亮的猫咪咖啡馆里被一群毛茸茸的小猫彻底包围“攻陷”！一只胖橘猫大喇喇趴在头顶发间或肩头，怀里窝着蓝眼布偶猫，膝盖和脚边还挤着踩奶的奶牛猫和三花小奶猫；角色穿着麻花针织毛衣配软糯毛绒发带，露出又无奈又宠溺（或高冷人设瞬间破防手足无措）的可爱反差表情，阳光透过木窗洒进温馨木质空间。参考词感：((buried under fluffy cats in cozy cat cafe)), adorable cats perched on head shoulder and lap, ginger tabby and ragdoll kittens pawing playfully, chunky cable-knit sweater, soft plush hairband, endearing flustered-yet-fond expression, bright airy sunlit cafe interior, fluffy fur details, clean crisp colors.',
  },
  {
    id: 'bn_lazy_morning_pajamas',
    name: '日常烟火·居家懒洋洋',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 居家懒洋洋俏皮互动】彻底脱离正剧紧绷感、充满烟火气与俏皮打闹的柔软居家清晨！采用富有临场感的微倾斜近景抓拍构图，拒绝呆板正坐端杯。角色穿着宽大柔软的格纹/条纹棉质睡衣配毛绒拖鞋，发顶翘起几撮睡乱呆毛、额前推着可爱动物睡眠眼罩或毛绒发带。**务必加入鲜活俏皮的居家互动细节**：若是多人，则一人裹紧格子毛毯赖床鼓腮帮/抱紧抱枕拒绝起床，另一人坏笑着凑近捏脸颊、戳额头或举着冒热气的猫咪陶瓷杯与刚烤好的吐司逗弄，沙发与床上散落着柔软抱枕和几根飘浮羽绒；若是单人，则半蜷在毛毯窝里伸大懒腰打哈欠、咬着吐司角或拿勺子戳奶泡做鬼脸，清晨清透阳光透过百叶窗洒下明亮光条，活泼治愈又有生活情趣。参考词感：((playful cozy lazy morning at home)), dynamic candid angle, lively teasing interaction, soft striped cotton pajamas, cute messy bedhead hair with ahoge, animal sleep mask pushed up on forehead, wrapped tightly in plaid blanket refusing to wake up while cheek being playfully pinched or teased with steaming cute mug and toast, tousled pillows and cozy living room clutter, crisp morning sunbeams through venetian blinds, bright cheerful intimate mood.',
  },
  {
    id: 'bn_claw_machine_battle',
    name: '日常烟火·抓娃娃大战',
    category: 'daily',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【趣味日常 · 抓娃娃机决战】电玩城五彩缤纷的抓娃娃机前上演一场严肃又好笑的胜负欲大战！角色换上轻松潮酷街拍私服（卫衣/牛仔夹克/针织叠穿，**不戴帽子、保留角色自然清晰的标志发型**），搭配挂脖头戴式耳机、斜挎帆布包与手腕挂饰；整个人凑近透明玻璃橱窗，神情极其认真专注地操控摇杆盯紧机械爪（若是双人则一人全神贯注操作、另一人在旁扒着玻璃急切指挥加油或怀里已经抱满战利品毛绒公仔）；玻璃反射出彩色霓虹灯球，动作生动充满抓拍乐趣。参考词感：((arcade claw machine battle candid)), stylish casual streetwear with headphones around neck and crossbody bag, no hat, natural recognizable hairstyle, leaning eagerly against glass UFO catcher cabinet, intensely focused competitive expression on joystick, piles of cute plushies inside illuminated machine, arms full of won stuffed toys, vibrant cool-toned arcade neon bokeh, lively slice-of-life humor.',
  },

  /* ——— 三、AU 题材 & 脑洞变身向（8 套） ——— */
  {
    id: 'bn_guofeng_xianxia',
    name: '古风仙侠 · 水墨丹青',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 换装 · 古风仙侠水墨丹青】彻底换装进入东方古风仙侠世界！保留角色的核心五官、瞳色与标志发色（可将发型自然化为披散长发/束发造型），头戴精致古风头饰（白玉束发冠、垂珠步摇发簪、轻纱帷帽或飘逸长发带），换上层叠飘逸的刺绣广袖汉服、云肩轻纱大袖衫与玉佩禁步；置身竹林云海、飞檐楼阁或青绿山水之间，融合细腻工笔线稿与通透水墨青绿晕染意境。参考词感：((chinese xianxia ink-wash fantasy AU)), flowing layered embroidered hanfu with wide sleeves and ornate cloud collar, intricate jade hair crown or pearl-tassel hairpins and flowing silk hair ribbons, jade pendant, misty emerald mountains and drifting clouds, graceful floating posture, delicate gongbi lineart blended with translucent watercolor ink wash, ethereal cool mist.',
  },
  {
    id: 'bn_deepsea_mermaid',
    name: '深海人鱼 · 荧光海域',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 变身 · 深海人鱼幻境】将角色变身为瑰丽梦幻的深海人鱼！严格保留角色的脸部辨识度、发色、瞳色与气质，发间缀以精巧的珍珠珊瑚头冠、贝壳水珠发链与微光半透明鳍耳，上身饰以星纱贝链与珍珠肩饰，下半身化为流光溢彩的半透明珍珠鳞片长尾与轻纱般的飘逸鱼鳍；整个人轻盈悬浮在蔚蓝深海中，发丝散开漂浮，周围游弋着发光水母、细碎气泡与穿透海面的丁达尔天光。参考词感：((ethereal deep-sea mermaid AU transformation)), 1.3::iridescent translucent fish tail with flowing gossamer fins::, shimmering pearlescent scales, delicate coral and pearl tiara headpiece with hanging pearl hair chains, finned ears, hair floating weightlessly underwater, bioluminescent jellyfish and rising bubbles, sunbeams piercing deep azure ocean water, luminous fantasy brushwork.',
  },
  {
    id: 'bn_fluffy_animal',
    name: '毛绒变身·超级毛茸茸',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 变身 · 超级毛茸茸小动物化】将角色变成软乎乎、超高辨识度的毛绒小动物！请优先采用下方本轮前端随机抽签分配的动物物种进行变身，通过精准还原角色的瞳色、标志发色挑染/眼神神态，并搭配迷你小领结、小眼镜、小披风或精致缎带配饰来保留一眼认出的角色辨识度！若是多人则画成紧挨贴贴、互相蹭蹭或踩奶打闹的毛绒小动物组合，毛发蓬松柔软、治愈度爆表。参考词感：((adorable ultra-fluffy animal transformation AU)), characters reimagined as the assigned cute fluffy animal species, preserving original eye color signature accents and expressive personality, wearing miniature ribbon bow tiny scarf or cozy little cape for instant identity recognition, ultra-soft plush fur texture, sparkling expressive eyes, nestled on soft cushion or flower meadow, storybook watercolor polish.',
  },
  {
    id: 'bn_superhero_cinema',
    name: '都市超英 · 异能战甲映画',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 换装 · 都市超英异能大片】将角色带入大银幕超级英雄电影宇宙！保留五官发色瞳色，换上剪裁利落、带金属质感纹理或能量光路的专属高定战甲与猎猎翻飞的披风，并搭配未来感头饰/半遮兜帽/流线战术护额或光影目镜（纯原创科幻超英美学，严禁任何现实商业英雄标志与文字）；立于狂风骤雨的摩天大楼边缘或凌空悬浮，掌心周身流转璀璨专属异能电光或星能粒子，低角度史诗仰拍张力拉满。参考词感：((epic superhero movie cinematic AU)), sleek custom tactical armor suit with luminous energy seams and sculpted shoulder guards, dramatic billowing hooded cape or sleek sci-fi visor headpiece, crackling superpower energy aura around hands, perched atop skyscraper in stormy night skyline, dynamic low-angle heroic framing, flying sparks and rain, crisp blockbuster lighting.',
  },
  {
    id: 'bn_fantasy_nonhuman',
    name: '幻想人外 · 圣翼与角冠',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 变身 · 幻想人外秘境】为角色赋予绝美神圣或危险迷人的幻想人外形态！严格保留原貌神韵，依据角色气质增添华丽人外特征与头冠配饰（巨大展开的黑羽/白羽圣翼、晶莹龙角缠绕细金珠链、荆棘星冠/神殿金属额饰、尖长精灵耳或异色竖瞳），换上神殿轻纱、金属肩链与暗纹王冠礼服，置身废墟圣殿或星辉森林，神秘、非人与美学张力拉满。参考词感：((ethereal non-human fantasy AU)), majestic feathered wings or crystalline dragon horns draped with delicate gold chains, ornate celestial circlet or thorn crown headpiece, elongated elf ears or slitted glowing pupils, ceremonial fantasy attire with draped silk and metallic ornaments, ancient starlit temple ruins, floating luminous petals and embers, breathtaking dark-fairy-tale elegance.',
  },
  {
    id: 'bn_gothic_stained_glass',
    name: '哥特彩窗 · 暗夜贵族',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 换装 · 哥特彩窗暗夜贵族】将角色置入华丽幽深的哥特教堂或古堡晚宴！保留原貌特征，换上繁复优雅的维多利亚/哥特贵族礼服（蕾丝立领、天鹅绒暗纹燕尾服或拖尾礼裙、缎面手套、银质胸针与红宝石配饰），头上搭配精致暗黑蕾丝小礼帽（带垂坠黑纱）、银质玫瑰发冠或丝绒蕾丝发带；背后是巨大的彩色玫瑰花窗倾泻下细碎彩光与丁达尔光束，深红玫瑰花瓣飘落，神秘贵气且极具艺术收藏感。参考词感：((gothic aristocrat cathedral AU)), intricate Victorian velvet and lace formal attire with lace gloves and silver filigree brooch, miniature gothic top hat with sheer black lace veil or silver thorn-rose headband, towering stained glass rose window behind casting jewel-toned light beams, drifting crimson rose petals, dramatic chiaroscuro lighting, aristocratic poised expression, fine detailed lineart.',
  },
  {
    id: 'bn_retro_romance',
    name: '复古浪漫 · 旧梦画报',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 换装 · 复古浪漫旧梦画报】穿越到风情万种的旧上海洋房、法式老街与黄金年代复古画报！保留原貌，换上极具年代风华的复古造型（织锦丝绒旗袍配皮草披肩、剪裁挺括的复古长款毛呢大衣与马甲、蕾丝手套与金丝怀表），头戴经典复古帽子或发饰（法式网纱钟形帽 cloche hat、宽檐呢绒礼帽、丝绒发箍或珍珠发梳）；背景为西洋雕花石廊、复古有轨电车或阳光玻璃花房，画面呈典雅老画报色调与细腻胶片颗粒，清冷与柔情并存。参考词感：((vintage romantic old-world portrait AU)), exquisite retro silk velvet qipao with fur stole or tailored vintage wool overcoat with vest and pocket watch, classic French mesh-veil cloche hat or vintage felt fedora and pearl hair comb, lace gloves, ornate vintage stone colonnade and conservatory flowers, poetic nostalgic film lighting, refined classic poster elegance, delicate translucent brushwork.',
  },
  {
    id: 'bn_fairytale_teaparty',
    name: '童话茶会 · 梦游秘境',
    category: 'au',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【AU 换装 · 童话秘境下午茶】闯进瑰丽奇幻的爱丽丝式童话茶会世界！保留角色特征，换上充满童话礼服感的蝴蝶结荷叶边蓬裙或扑克骑士礼服，头戴歪斜可爱的茶会迷你小礼帽（装饰缎带、玫瑰花朵或迷你扑克牌）或大号蕾丝蝴蝶结发饰，搭配蕾丝短手套与金丝怀表；周围是漂浮在半空中的骨瓷茶杯、多层马卡龙甜点塔、发光钥匙与繁盛的玫瑰拱门迷宫，色彩梦幻明净、细节像精装童话绘本跨页插图。参考词感：((whimsical fairytale tea party AU)), ornate storybook wonderland attire with layered ribbons lace gloves and brass pocket watch, tilted miniature tea-party top hat adorned with rose and ribbons or oversized lace bow headpiece, floating porcelain teacups and playing cards, tiered macaron patisserie stand, lush blooming rose garden labyrinth, magical sparkling motes, rich detailed picture-book illustration aesthetic.',
  },

  /* ——— 四、私密限定 · NSFW 氛围向（7 套，全性向适配，默认需开启开关才进全池随机） ——— */
  {
    id: 'bn_nsfw_midnight_silk',
    name: '午夜丝绸 · 卧室微光',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 午夜丝绸微光（NSFW 成人氛围）】在昏暗静谧的深夜卧室中展现极富情欲张力的私密瞬间。角色换上滑落肩头的真丝睡袍、半敞解扣的真丝衬衫或薄透蕾丝吊带睡衣，搭配精致细颈链/蕾丝发带或耳饰；凌乱丝绸床单间，冷清月光与一盏克制的床头微光勾勒出泛红微汗的锁骨、腰线与迷离或隐忍深邃的眼神（严格贴合角色自身攻受与性别气质，不刻意画娘），极富电影私密美感。参考词感：((sensual midnight bedroom portrait)), nsfw, suggestive, loose slipping silk robe or half-unbuttoned sheer dress shirt, delicate choker and subtle jewelry, rumpled satin bedsheets, glistening collarbone and subtle flush, half-closed intense gaze, moonlight and soft bedside rim light, shallow depth of field, refined artistic intimacy.',
  },
  {
    id: 'bn_nsfw_steamy_bath',
    name: '水汽氤氲 · 私密浴池',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 深夜水汽浴池（NSFW 成人氛围）】水雾朦胧的私人石砌汤池或幽暗大理石浴室。角色半浸在澄澈温水中，湿透的发丝凌乱贴在颊侧与肩颈，晶莹水珠顺着锁骨与泛红肌肤滑落，发间可松松挽起配细发簪或湿润丝带；漂浮花瓣与袅袅白雾恰到好处地构筑若隐若现的诱惑构图，若是双人则贴近池边依偎对视，光影清透湿润不发黄。参考词感：((steamy private bathhouse intimacy)), nsfw, wet hair clinging to flushed cheeks and bare shoulders, sparkling water droplets on glistening skin, loosely pinned wet hair with delicate hairpin, drifting mist and translucent steam veil, floating petals on dark reflective water, moody cool-neutral bathroom rim lighting, intoxicating gaze.',
  },
  {
    id: 'bn_nsfw_ribbon_allure',
    name: '束缚美学 · 缎带与领带',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 缎带与领带美学（NSFW 成人张力）】充满优雅危险气息的暗调束缚与拉扯艺术大片。角色身着半敞礼服衬衫、丝绒马甲或薄纱私服，真丝领带或暗红/墨黑丝绒缎带优雅轻缠在手腕、颈侧或半遮双眼（留出泛红眼尾与微张双唇），搭配金属耳骨夹、手套或精致丝绒发带；高对比电影明暗光线突显微仰脖颈、锁骨线条与克制隐忍的呼吸张力。参考词感：((artistic silk ribbon and necktie allure)), nsfw, suggestive, crimson velvet ribbon or silk necktie loosely looped around wrists or neck, half-unbuttoned crisp dress shirt or sheer lace camisole, sheer lace blindfold slipped slightly, parted lips, flushed ears and neck, dramatic chiaroscuro studio lighting, refined sensual tension.',
  },
  {
    id: 'bn_nsfw_lace_boudoir',
    name: '禁忌私服 · 蕾丝与袜带',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 华丽蕾丝私房画报（NSFW 成人私服）】极尽精致审美的高定暗调私房写真。根据角色性别与气质换上华丽诱人的私密穿搭（如精致暗纹蕾丝内衣/吊带长筒袜/透肤蕾丝长袍，或剪裁极欲的敞怀湿衬衫/绑带束腰与透视蕾丝手套），头戴精致蕾丝发带、薄纱发饰或垂坠金属额链/choker；倚靠复古丝绒贵妃榻或落地窗纱间，构图高级艳丽而不流俗。参考词感：((high-fashion lace boudoir photoshoot)), nsfw, intricate dark lace lingerie or sheer lace-trimmed open shirt with garter belt and thigh-high stockings, delicate lace headband and velvet choker, sheer fingerless lace gloves, reclining gracefully on antique velvet chaise lounge, dappled sheer curtain light, crisp refined skin texture.',
  },
  {
    id: 'bn_nsfw_neck_whisper',
    name: '耳鬓厮磨 · 颈侧余温',
    category: 'nsfw',
    restyleOutfit: false,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 极近距离耳鬓厮磨（NSFW 亲密特写）】极具电影窒息感与心动拉扯的近景亲密特写！若是双人则构图极致贴近：一人指尖轻扣对方下颌、发丝或衣领，温热唇息落在耳廓与颈侧、留下淡淡微红吻痕，另一人微仰脖颈、眼神失焦或咬唇隐忍；若是单人则为指尖轻抚唇畔与颈侧绯红印记的近景诱惑凝视；前景虚化、浅景深焦外柔和，微汗与呼吸感极强。参考词感：((intimate close-up neck whisper and kiss)), nsfw, suggestive, extreme close-up framing, fingers tangling in hair and tilting chin, warm breath against flushed ear and collarbone, faint hickey mark on neck, parted lips, half-closed unfocused eyes, disheveled collar, shallow depth of field, sensual cinematic lighting.',
  },
  {
    id: 'bn_nsfw_morning_after',
    name: '事后晨光 · 凌乱余温',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 清晨凌乱余温（NSFW 温柔事后）】大梦初醒般慵懒绵软的清晨私密时刻。清透的晨光透过纱帘与百叶窗斜斜洒在凌乱洁白的床单上，角色半裹着松滑的薄被或只披着宽大未系扣的睡衣衬衫，长发散乱铺在枕间（可配一枚滑落的丝带或眼罩），肌肤泛着温柔微红余韵，眼神惺忪带着刚醒的依恋与放松笑意，温柔且极富故事后劲。参考词感：((intimate morning-after sunlight in bed)), nsfw, suggestive, tousled hair spread across white pillows, loosely draped bedsheet exposing bare shoulder and collarbone, unbuttoned oversized shirt slipped off shoulder, lingering blush and soft sleepy fond gaze, crisp cool morning sunbeams through sheer curtains, tender peaceful aftermath atmosphere.',
  },
  {
    id: 'bn_nsfw_rainy_car',
    name: '雨夜车厢 · 雾气暗涌',
    category: 'nsfw',
    restyleOutfit: true,
    orientation: 'auto',
    enabled: true,
    builtin: true,
    prompt:
      '【私密限定 · 雨夜私密车厢（NSFW 狭小空间张力）】暴雨倾盆的深夜，在停驻于无人的街角或滨海高架旁的私密车厢后座里展开令人心跳失控的近距离亲密纠缠。车窗玻璃蒙着厚重温热雾气与滚落雨滴，窗外城市清冷霓虹散景透进昏暗皮质车厢；角色换上散乱解扣的晚宴衬衫、半褪毛呢大衣或滑落肩带的暗色丝绒礼裙，扯松的领带、微乱发丝与泛红耳尖锁骨透着克制不住的隐秘呼吸，一只手抵在起雾的车窗上留下水痕（严格贴合角色自身攻受与性别气质，全性向适配）。参考词感：((sensual rainy night car backseat intimacy)), nsfw, suggestive, fogged-up rain-streaked car window with hand pressed against glass, cool city neon bokeh glowing through mist outside, dark leather interior, half-unbuttoned dress shirt with loosened necktie or slipped velvet evening strap, flushed ears and collarbone, damp tousled hair, breathless close proximity, dramatic low-key cinematic lighting.',
  },
];

/* ============ 设置默认值与规范化 ============ */

export function bonusSettingsDefaults(): BonusSettings {
  return {
    mode: 'off',
    probability: 35,
    countPerFloor: 1,
    apiMode: 'same_round',
    channelId: '',
    dedupeMode: 'recent',
    castMode: 'auto',
    manualCastPick: 'all',
    drawnGlobalIds: [],
    drawnByCharacter: {},
    autoFavorite: true,
    allowNsfwInRandom: false,
    boxTheme: 'snow-globe',
    boxSfx: true,
    builtinOverrides: {},
    customPresets: [],
    customCategories: [],
    disabledCategories: [],
  };
}

const CONCRETE_BONUS_THEME_SET = new Set<string>(CONCRETE_BONUS_BOX_THEMES);

export function isConcreteBonusBoxTheme(raw: unknown): raw is ConcreteBonusBoxTheme {
  return typeof raw === 'string' && CONCRETE_BONUS_THEME_SET.has(raw);
}

function normalizeBoxTheme(raw: unknown): BonusBoxTheme {
  return raw === 'random' || isConcreteBonusBoxTheme(raw) ? raw : 'snow-globe';
}

export function isBuiltinBonusCategory(raw: unknown): raw is BonusBuiltinCategory {
  return raw === 'editorial' || raw === 'daily' || raw === 'au' || raw === 'nsfw';
}

function normalizeBaseCategory(raw: unknown): BonusBuiltinCategory {
  return isBuiltinBonusCategory(raw) ? raw : 'daily';
}

function normalizeCategory(
  raw: unknown,
  validCustomIds?: ReadonlySet<string>,
  fallback: BonusBuiltinCategory = 'editorial',
): BonusCategory {
  if (isBuiltinBonusCategory(raw)) return raw;
  if (typeof raw === 'string') {
    const clean = raw.trim();
    if (clean && validCustomIds?.has(clean)) return clean;
  }
  return fallback;
}

function normalizeCustomCategories(
  raw: unknown,
  enforceCap = true,
): BonusCustomCategory[] {
  if (!Array.isArray(raw)) return [];
  const out: BonusCustomCategory[] = [];
  const seenIds = new Set<string>(BONUS_BUILTIN_CATEGORIES);
  const seenNames = new Set<string>(
    BONUS_BUILTIN_CATEGORIES.map(k => BONUS_CATEGORY_LABELS[k].trim().toLowerCase()),
  );
  const cap = enforceCap ? MAX_CUSTOM_BONUS_CATEGORIES : 128;

  for (const item of raw) {
    if (out.length >= cap) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 24) : '';
    if (!name) continue;
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    let id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id || seenIds.has(id)) {
      id = `bn_cat_${Date.now().toString(36)}_${out.length + 1}`;
      while (seenIds.has(id)) id += '_x';
    }
    seenIds.add(id);
    seenNames.add(nameKey);
    const baseCategory = normalizeBaseCategory(obj.baseCategory);
    const isNsfw = typeof obj.isNsfw === 'boolean' ? obj.isNsfw : baseCategory === 'nsfw';
    out.push({ id, name, baseCategory, ...(isNsfw ? { isNsfw: true } : {}) });
  }
  return out;
}

function normalizeBonusOrientation(raw: unknown): 'portrait' | 'landscape' | 'auto' {
  return raw === 'portrait' || raw === 'landscape' ? raw : 'auto';
}

function normalizeCount(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1;
}

function normalizeBonusDedupeMode(raw: unknown): BonusDedupeMode {
  return raw === 'global' || raw === 'character' || raw === 'recent' ? raw : 'recent';
}

/** 规范化角色维度保底 key（排除 SillyTavern System 与空白名）。 */
export function normalizeBonusCharacterKey(raw?: string | null): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || clean.toLowerCase() === 'sillytavern system') return '';
  return clean;
}

function normalizeStringIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function normalizeDrawnByCharacter(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = normalizeBonusCharacterKey(key);
    if (!cleanKey) continue;
    const list = normalizeStringIdList(val);
    if (list.length) out[cleanKey] = list;
  }
  return out;
}

export function normalizeBonusSettings(raw?: Partial<BonusSettings> | null): BonusSettings {
  const d = bonusSettingsDefaults();
  if (!raw || typeof raw !== 'object') return d;
  const mode: BonusTriggerMode =
    raw.mode === 'random' || raw.mode === 'always' || raw.mode === 'off' ? raw.mode : d.mode;
  const probability = Math.min(100, Math.max(5, Math.round(Number(raw.probability) || d.probability)));
  const countPerFloor = normalizeCount(raw.countPerFloor);
  const apiMode: BonusApiMode =
    raw.apiMode === 'separate_round' || raw.apiMode === 'same_round' ? raw.apiMode : d.apiMode;
  const channelId = typeof raw.channelId === 'string' ? raw.channelId.trim() : '';
  const dedupeMode = normalizeBonusDedupeMode(raw.dedupeMode);
  const castMode: BonusCastMode = raw.castMode === 'manual' ? 'manual' : 'auto';
  const manualCastPick: BonusManualCastPick =
    raw.manualCastPick === 'random_1_2' ||
    raw.manualCastPick === 'random_1' ||
    raw.manualCastPick === 'random_2'
      ? raw.manualCastPick
      : 'all';
  const drawnGlobalIds = normalizeStringIdList(raw.drawnGlobalIds);
  const drawnByCharacter = normalizeDrawnByCharacter(raw.drawnByCharacter);
  const autoFavorite = typeof raw.autoFavorite === 'boolean' ? raw.autoFavorite : d.autoFavorite;
  const allowNsfwInRandom =
    typeof raw.allowNsfwInRandom === 'boolean' ? raw.allowNsfwInRandom : d.allowNsfwInRandom;
  const boxTheme = normalizeBoxTheme(raw.boxTheme);
  const boxSfx = typeof raw.boxSfx === 'boolean' ? raw.boxSfx : d.boxSfx;

  const customCategories = normalizeCustomCategories(raw.customCategories, true);
  const validCustomIds = new Set(customCategories.map(c => c.id));
  const validAllCatIds = new Set<string>([...BONUS_BUILTIN_CATEGORIES, ...validCustomIds]);

  const disabledCategories: string[] = [];
  if (Array.isArray(raw.disabledCategories)) {
    const seenDisabled = new Set<string>();
    for (const id of raw.disabledCategories) {
      if (typeof id !== 'string') continue;
      const clean = id.trim();
      if (!clean || seenDisabled.has(clean) || !validAllCatIds.has(clean)) continue;
      seenDisabled.add(clean);
      disabledCategories.push(clean);
    }
  }

  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  const builtinOverrides: BonusSettings['builtinOverrides'] = {};
  if (raw.builtinOverrides && typeof raw.builtinOverrides === 'object') {
    for (const [id, ov] of Object.entries(raw.builtinOverrides)) {
      const basePreset = builtinById.get(id);
      if (!basePreset || !ov || typeof ov !== 'object') continue;
      const clean: Partial<Omit<BonusPreset, 'id' | 'builtin'>> = {};
      if (typeof ov.name === 'string' && ov.name.trim()) clean.name = ov.name.trim();
      if (ov.category) {
        clean.category = normalizeCategory(ov.category, validCustomIds, normalizeBaseCategory(basePreset.category));
      }
      if (typeof ov.restyleOutfit === 'boolean') clean.restyleOutfit = ov.restyleOutfit;
      if (ov.orientation) clean.orientation = normalizeBonusOrientation(ov.orientation);
      if (typeof ov.enabled === 'boolean') clean.enabled = ov.enabled;
      if (typeof ov.prompt === 'string' && ov.prompt.trim()) clean.prompt = ov.prompt.trim();
      const pruned = pruneBuiltinBonusOverride(id, clean);
      if (pruned) builtinOverrides[id] = pruned;
    }
  }

  const customPresets: BonusPreset[] = [];
  const seenCustom = new Set<string>();
  if (Array.isArray(raw.customPresets)) {
    for (const item of raw.customPresets) {
      if (!item || typeof item !== 'object') continue;
      const id =
        typeof item.id === 'string' && item.id.trim() && !builtinById.has(item.id.trim())
          ? item.id.trim()
          : `bn_custom_${Date.now()}_${customPresets.length + 1}`;
      if (seenCustom.has(id)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
      if (!name || !prompt) continue;
      seenCustom.add(id);
      customPresets.push({
        id,
        name,
        category: normalizeCategory(item.category, validCustomIds, 'daily'),
        restyleOutfit: typeof item.restyleOutfit === 'boolean' ? item.restyleOutfit : true,
        orientation: normalizeBonusOrientation(item.orientation),
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        prompt,
        builtin: false,
      });
    }
  }

  return {
    mode,
    probability,
    countPerFloor,
    apiMode,
    channelId,
    dedupeMode,
    castMode,
    manualCastPick,
    drawnGlobalIds,
    drawnByCharacter,
    autoFavorite,
    allowNsfwInRandom,
    boxTheme,
    boxSfx,
    builtinOverrides,
    customPresets,
    customCategories,
    disabledCategories,
  };
}

/* ============ 分类列表、开关与增删改合并工具（内置 4 置顶 + 自定义最多 26 = 总上限 30） ============ */

/** 列出全部有效分类：前 4 位固定为内置基础大类（不可删），后接用户自定义分类（总计 <= 12）。 */
export function listAllBonusCategories(cfg?: BonusSettings | null): BonusCategoryMeta[] {
  const norm = normalizeBonusSettings(cfg);
  const disabledSet = new Set(norm.disabledCategories);
  const builtins: BonusCategoryMeta[] = BONUS_BUILTIN_CATEGORIES.map(id => ({
    id,
    name: BONUS_CATEGORY_LABELS[id],
    builtin: true,
    baseCategory: id,
    isNsfw: id === 'nsfw',
    enabled: !disabledSet.has(id),
  }));
  const customs: BonusCategoryMeta[] = norm.customCategories.map(c => ({
    id: c.id,
    name: c.name,
    builtin: false,
    baseCategory: c.baseCategory,
    isNsfw: Boolean(c.isNsfw),
    enabled: !disabledSet.has(c.id),
  }));
  return [...builtins, ...customs];
}

export function getBonusCategoryMeta(
  cfg: BonusSettings | null | undefined,
  categoryId: BonusCategory,
): BonusCategoryMeta | undefined {
  return listAllBonusCategories(cfg).find(c => c.id === categoryId);
}

export function getBonusCategoryLabel(
  cfg: BonusSettings | null | undefined,
  categoryId: BonusCategory,
  fallbackLabel?: string,
): string {
  if (isBuiltinBonusCategory(categoryId)) return BONUS_CATEGORY_LABELS[categoryId];
  const found = cfg?.customCategories?.find(c => c.id === categoryId);
  if (found?.name) return found.name;
  if (fallbackLabel?.trim()) return fallbackLabel.trim();
  return '自定义分类';
}

export function isBonusCategoryNsfw(
  cfg: BonusSettings | null | undefined,
  categoryId: BonusCategory,
): boolean {
  if (categoryId === 'nsfw') return true;
  const found = cfg?.customCategories?.find(c => c.id === categoryId);
  return Boolean(found?.isNsfw);
}

export function isBonusCategoryEnabled(
  cfg: BonusSettings | null | undefined,
  categoryId: BonusCategory,
): boolean {
  if (!cfg?.disabledCategories?.length) return true;
  return !cfg.disabledCategories.includes(categoryId);
}

export function canAddCustomBonusCategory(cfg?: BonusSettings | null): boolean {
  const norm = normalizeBonusSettings(cfg);
  return norm.customCategories.length < MAX_CUSTOM_BONUS_CATEGORIES;
}

export function createCustomBonusCategory(
  cfg: BonusSettings,
  input: { name: string; baseCategory?: BonusBuiltinCategory; isNsfw?: boolean },
): BonusCustomCategory {
  const cleanName = input.name.trim().slice(0, 24);
  if (!cleanName) throw new Error('请填写分类名称');
  const norm = normalizeBonusSettings(cfg);
  if (norm.customCategories.length >= MAX_CUSTOM_BONUS_CATEGORIES) {
    throw new Error(`最多支持 ${MAX_BONUS_CATEGORIES} 个分类（含 4 个内置大类）`);
  }
  const lower = cleanName.toLowerCase();
  const exists = listAllBonusCategories(norm).some(c => c.name.trim().toLowerCase() === lower);
  if (exists) throw new Error(`分类「${cleanName}」已存在`);

  const usedIds = new Set<string>([...BONUS_BUILTIN_CATEGORIES, ...norm.customCategories.map(c => c.id)]);
  let id = `bn_cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  while (usedIds.has(id)) {
    id = `bn_cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }
  const baseCategory = normalizeBaseCategory(input.baseCategory);
  const isNsfw = typeof input.isNsfw === 'boolean' ? input.isNsfw : baseCategory === 'nsfw';
  const created: BonusCustomCategory = { id, name: cleanName, baseCategory, ...(isNsfw ? { isNsfw: true } : {}) };
  if (!Array.isArray(cfg.customCategories)) cfg.customCategories = [];
  cfg.customCategories.push(created);
  return created;
}

export function updateCustomBonusCategory(
  cfg: BonusSettings,
  id: string,
  patch: { name?: string; baseCategory?: BonusBuiltinCategory; isNsfw?: boolean },
): void {
  if (isBuiltinBonusCategory(id)) throw new Error('内置基础大类不可修改');
  const target = cfg.customCategories?.find(c => c.id === id);
  if (!target) throw new Error('找不到该自定义分类');
  if (typeof patch.name === 'string') {
    const cleanName = patch.name.trim().slice(0, 24);
    if (!cleanName) throw new Error('请填写分类名称');
    const lower = cleanName.toLowerCase();
    const dup = listAllBonusCategories(cfg).some(
      c => c.id !== id && c.name.trim().toLowerCase() === lower,
    );
    if (dup) throw new Error(`分类「${cleanName}」已存在`);
    target.name = cleanName;
  }
  if (patch.baseCategory) target.baseCategory = normalizeBaseCategory(patch.baseCategory);
  if (typeof patch.isNsfw === 'boolean') {
    if (patch.isNsfw) target.isNsfw = true;
    else delete target.isNsfw;
  }
}

/** 将源自定义分类合并进目标分类（支持合并到内置大类或另一个自定义分类），并移除源分类。 */
export function mergeCustomBonusCategory(
  cfg: BonusSettings,
  sourceId: string,
  targetId: BonusCategory,
): number {
  if (isBuiltinBonusCategory(sourceId)) throw new Error('内置基础大类不可合并删除');
  if (sourceId === targetId) return 0;
  const cats = listAllBonusCategories(cfg);
  if (!cats.some(c => c.id === sourceId)) throw new Error('找不到源分类');
  if (!cats.some(c => c.id === targetId)) throw new Error('找不到目标分类');

  let moved = 0;
  for (const preset of cfg.customPresets) {
    if (preset.category === sourceId) {
      preset.category = targetId;
      moved++;
    }
  }
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  for (const [id, ov] of Object.entries(cfg.builtinOverrides)) {
    if (ov?.category === sourceId) {
      const base = builtinById.get(id);
      if (base && base.category === targetId) {
        delete ov.category;
        if (!Object.keys(ov).length) delete cfg.builtinOverrides[id];
      } else {
        ov.category = targetId;
      }
      moved++;
    }
  }
  cfg.customCategories = (cfg.customCategories ?? []).filter(c => c.id !== sourceId);
  cfg.disabledCategories = (cfg.disabledCategories ?? []).filter(d => d !== sourceId);
  return moved;
}

/** 删除自定义分类：默认将其下词条安全迁回兜底基础大类，也支持连同删除自定义词条（内置词恒回归出厂类）。 */
export function deleteCustomBonusCategory(
  cfg: BonusSettings,
  id: string,
  mode: 'move_to_base' | 'delete_custom_presets' = 'move_to_base',
): { moved: number; deleted: number } {
  if (isBuiltinBonusCategory(id)) throw new Error('内置基础大类不可删除');
  const target = cfg.customCategories?.find(c => c.id === id);
  if (!target) throw new Error('找不到该自定义分类');

  let moved = 0;
  let deleted = 0;
  if (mode === 'delete_custom_presets') {
    const before = cfg.customPresets.length;
    cfg.customPresets = cfg.customPresets.filter(p => p.category !== id);
    deleted = before - cfg.customPresets.length;
  } else {
    for (const preset of cfg.customPresets) {
      if (preset.category === id) {
        preset.category = target.baseCategory;
        moved++;
      }
    }
  }

  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  for (const [bid, ov] of Object.entries(cfg.builtinOverrides)) {
    if (ov?.category === id) {
      const base = builtinById.get(bid);
      if (!base || base.category === target.baseCategory || mode === 'delete_custom_presets') {
        delete ov.category;
        if (!Object.keys(ov).length) delete cfg.builtinOverrides[bid];
      } else {
        ov.category = target.baseCategory;
      }
      moved++;
    }
  }

  cfg.customCategories = (cfg.customCategories ?? []).filter(c => c.id !== id);
  cfg.disabledCategories = (cfg.disabledCategories ?? []).filter(d => d !== id);
  return { moved, deleted };
}

/**
 * 切换分类级总开关（保留组内单条勾选记忆）：
 * - 关闭整类：只记录到 disabledCategories，不改动组内每条的 enabled，之后再开回原样恢复；
 * - 开启整类：若组内此前全被单条关掉了，则自动帮用户把组内全启用，避免开了总开关却还是 0 条生效。
 */
export function toggleBonusCategoryEnabled(
  cfg: BonusSettings,
  categoryId: BonusCategory,
  forceEnabled?: boolean,
): boolean {
  if (!Array.isArray(cfg.disabledCategories)) cfg.disabledCategories = [];
  const currentlyEnabled = !cfg.disabledCategories.includes(categoryId);
  const nextEnabled = typeof forceEnabled === 'boolean' ? forceEnabled : !currentlyEnabled;
  if (nextEnabled) {
    cfg.disabledCategories = cfg.disabledCategories.filter(id => id !== categoryId);
    const presetsInCat = listAllBonusPresets(cfg).filter(p => p.category === categoryId);
    if (presetsInCat.length > 0 && presetsInCat.every(p => !p.enabled)) {
      setAllPresetsEnabledInCategory(cfg, categoryId, true);
    }
  } else if (!cfg.disabledCategories.includes(categoryId)) {
    cfg.disabledCategories.push(categoryId);
  }
  return nextEnabled;
}

/**
 * 剔除内置词条覆盖中与出厂默认值完全一致的冗余字段；若无任何实质差异则返回 null。
 * 这样单纯“关闭再打开”或“点保存未改内容”都不会在 builtinOverrides 里留下脏键。
 */
export function pruneBuiltinBonusOverride(
  id: string,
  ov: Partial<Omit<BonusPreset, 'id' | 'builtin'>> | null | undefined,
): Partial<Omit<BonusPreset, 'id' | 'builtin'>> | null {
  if (!ov) return null;
  const base = BUILTIN_BONUS_PRESETS.find(p => p.id === id);
  if (!base) return null;
  const clean: Partial<Omit<BonusPreset, 'id' | 'builtin'>> = {};
  if (typeof ov.name === 'string' && ov.name.trim() && ov.name.trim() !== base.name) {
    clean.name = ov.name.trim();
  }
  if (ov.category && ov.category !== base.category) {
    clean.category = ov.category;
  }
  if (typeof ov.restyleOutfit === 'boolean' && ov.restyleOutfit !== base.restyleOutfit) {
    clean.restyleOutfit = ov.restyleOutfit;
  }
  if (ov.orientation && ov.orientation !== base.orientation) {
    clean.orientation = ov.orientation;
  }
  if (typeof ov.enabled === 'boolean' && ov.enabled !== base.enabled) {
    clean.enabled = ov.enabled;
  }
  if (typeof ov.prompt === 'string' && ov.prompt.trim() && ov.prompt.trim() !== base.prompt) {
    clean.prompt = ov.prompt.trim();
  }
  return Object.keys(clean).length ? clean : null;
}

/** 写入内置词条覆盖（自动剔除与出厂默认值一致的字段，空则移除覆盖键）。 */
export function writeBuiltinBonusOverride(
  cfg: BonusSettings,
  id: string,
  patch: Partial<Omit<BonusPreset, 'id' | 'builtin'>>,
  replace = false,
): void {
  const merged = replace ? { ...patch } : { ...(cfg.builtinOverrides[id] ?? {}), ...patch };
  const pruned = pruneBuiltinBonusOverride(id, merged);
  if (pruned) cfg.builtinOverrides[id] = pruned;
  else delete cfg.builtinOverrides[id];
}

/** 统一设置单条特典的启停状态（内置词恢复默认开启时自动清理覆盖键，不留“已改”误判）。 */
export function setBonusPresetEnabled(
  cfg: BonusSettings,
  preset: Pick<BonusPreset, 'id' | 'builtin' | 'category'>,
  enabled: boolean,
): void {
  if (preset.builtin) {
    writeBuiltinBonusOverride(cfg, preset.id, { enabled });
  } else {
    const target = cfg.customPresets.find(c => c.id === preset.id);
    if (target) target.enabled = enabled;
  }
  if (enabled && Array.isArray(cfg.disabledCategories)) {
    cfg.disabledCategories = cfg.disabledCategories.filter(id => id !== preset.category);
  }
}

/** 清空除出厂初始内置词库外的所有内容（自定义词条、自定义分类、内置修改与分类暂停状态），保留个人偏好设置。 */
export function resetBonusLibraryToDefaults(cfg: BonusSettings): void {
  cfg.builtinOverrides = {};
  cfg.customPresets = [];
  cfg.customCategories = [];
  cfg.disabledCategories = [];
}

/** 一键设置某分类下全部词条的单条勾选状态（全选 / 全不选）。 */
export function setAllPresetsEnabledInCategory(
  cfg: BonusSettings,
  categoryId: BonusCategory,
  enabled: boolean,
): void {
  const presetsInCat = listAllBonusPresets(cfg).filter(p => p.category === categoryId);
  for (const p of presetsInCat) {
    if (p.builtin) {
      writeBuiltinBonusOverride(cfg, p.id, { enabled });
    } else {
      const target = cfg.customPresets.find(c => c.id === p.id);
      if (target) target.enabled = enabled;
    }
  }
  if (enabled && Array.isArray(cfg.disabledCategories)) {
    cfg.disabledCategories = cfg.disabledCategories.filter(id => id !== categoryId);
  }
}

/** 批量移动选中词条到指定分类（支持自定义词条与内置词条）。 */
export function moveBonusPresetsToCategory(
  cfg: BonusSettings,
  presetIds: ReadonlySet<string>,
  targetCategoryId: BonusCategory,
): number {
  const validCat = listAllBonusCategories(cfg).some(c => c.id === targetCategoryId);
  if (!validCat) throw new Error('目标分类不存在');
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  let moved = 0;

  for (const id of presetIds) {
    const base = builtinById.get(id);
    if (base) {
      const cur = cfg.builtinOverrides[id] ?? {};
      if (base.category === targetCategoryId) {
        if ('category' in cur) {
          delete cur.category;
          if (!Object.keys(cur).length) delete cfg.builtinOverrides[id];
          else cfg.builtinOverrides[id] = cur;
        }
      } else {
        cfg.builtinOverrides[id] = { ...cur, category: targetCategoryId };
      }
      moved++;
      continue;
    }
    const custom = cfg.customPresets.find(c => c.id === id);
    if (custom) {
      custom.category = targetCategoryId;
      moved++;
    }
  }
  return moved;
}

/** 批量启用或停用选中的词条。 */
export function batchSetBonusPresetsEnabled(
  cfg: BonusSettings,
  presetIds: ReadonlySet<string>,
  enabled: boolean,
): number {
  const builtinIds = new Set(BUILTIN_BONUS_PRESETS.map(p => p.id));
  let updated = 0;
  for (const id of presetIds) {
    if (builtinIds.has(id)) {
      writeBuiltinBonusOverride(cfg, id, { enabled });
      updated++;
      continue;
    }
    const custom = cfg.customPresets.find(c => c.id === id);
    if (custom) {
      custom.enabled = enabled;
      updated++;
    }
  }
  return updated;
}

/** 批量删除选中的自定义词条（自动跳过内置词条）。 */
export function batchDeleteCustomBonusPresets(
  cfg: BonusSettings,
  presetIds: ReadonlySet<string>,
): number {
  const before = cfg.customPresets.length;
  cfg.customPresets = cfg.customPresets.filter(c => !presetIds.has(c.id));
  return before - cfg.customPresets.length;
}

/** 列出全部有效特典词（内置应用覆盖后 + 用户自定义）。 */
export function listAllBonusPresets(cfg?: BonusSettings | null): BonusPreset[] {
  const norm = normalizeBonusSettings(cfg);
  const builtins = BUILTIN_BONUS_PRESETS.map(base => {
    const ov = norm.builtinOverrides[base.id];
    return ov ? { ...base, ...ov, id: base.id, builtin: true } : { ...base, builtin: true };
  });
  return [...builtins, ...norm.customPresets.map(c => ({ ...c, builtin: false }))];
}

export function getBonusPresetById(cfg: BonusSettings | null | undefined, id: string): BonusPreset | null {
  return listAllBonusPresets(cfg).find(p => p.id === id) ?? null;
}

/**
 * 判断内置词条的实质内容（名称 / 分类 / 换装 / 画幅 / 提示词）是否偏离出厂默认。
 * 仅仅切换勾选开关（enabled 打开或关闭）不视为「已改」，避免产生误解。
 */
export function isBuiltinBonusEdited(cfg: BonusSettings | null | undefined, id: string): boolean {
  const ov = cfg?.builtinOverrides?.[id];
  if (!ov) return false;
  const base = BUILTIN_BONUS_PRESETS.find(p => p.id === id);
  if (!base) return false;
  if (typeof ov.name === 'string' && ov.name.trim() && ov.name.trim() !== base.name) return true;
  if (ov.category && ov.category !== base.category) return true;
  if (typeof ov.restyleOutfit === 'boolean' && ov.restyleOutfit !== base.restyleOutfit) return true;
  if (ov.orientation && ov.orientation !== base.orientation) return true;
  if (typeof ov.prompt === 'string' && ov.prompt.trim() && ov.prompt.trim() !== base.prompt) return true;
  return false;
}

/** 会话级近期已抽盲盒冷却队列：避免连续多次抽签（或单楼连测）撞到同一套样式。 */
const recentBonusHistory: string[] = [];
const RECENT_HISTORY_CAP = 12;

/**
 * 「毛绒变身·超级毛茸茸」专属前端随机动物物种池（24 种）+ 冷却队列。
 * 同一对 AU 每次传给副 API 的发色/性格锚点不变，若交由模型自由联想极易每次收敛到同一对高频动物（如黑狼+黑猫）；
 * 改为前端 CSPRNG 每次抽签分配不同物种并带近期避重，彻底打破同对角色反复撞动物的惯性。
 */
export const FLUFFY_ANIMAL_SPECIES_POOL: readonly string[] = [
  '毛绒幼狼 / 小狼犬 (fluffy wolf cub)',
  '傲娇长毛猫 / 蓬松小猫 (fluffy long-haired cat)',
  '圆滚滚小熊猫 (fluffy red panda)',
  '垂耳软毛兔 (fluffy lop-eared bunny)',
  '小水獭 (cute fluffy sea otter)',
  '雪貂 / 白鼬 (fluffy stoat ferret)',
  '蓬松萨摩耶幼犬 (fluffy Samoyed puppy)',
  '赤狐 / 耳廓狐 (fluffy fennec fox)',
  '毛绒柴犬 (chubby Shiba Inu puppy)',
  '蓝眼布偶猫 (fluffy ragdoll kitten)',
  '雪豹幼崽 (fluffy snow leopard cub)',
  '软萌北极熊幼崽 (fluffy polar bear cub)',
  '短腿柯基幼犬 (fluffy corgi puppy)',
  '软糯羊驼 (fluffy baby alpaca)',
  '胖嘟嘟金丝仓鼠 (chubby golden hamster)',
  '绒毛龙猫 (fluffy chinchilla)',
  '呆萌小浣熊 (fluffy baby raccoon)',
  '圆滚滚小海豹 (fluffy harp seal pup)',
  '蓬松小猫头鹰 (fluffy baby owl)',
  '软萌棕熊幼崽 (fluffy brown bear cub)',
  '毛绒小刺猬 (cute fluffy hedgehog)',
  '短尾矮袋鼠 (smiling quokka)',
  '软绵绵小羊羔 (fluffy baby lamb)',
  '软萌水豚卡皮巴拉 (cute fluffy capybara)',
  '蓬松松鼠 (fluffy bushy-tailed squirrel)',
];

const recentFluffyAnimalHistory: string[] = [];
const RECENT_ANIMAL_CAP = 10;

export function clearRecentBonusHistory(): void {
  recentBonusHistory.length = 0;
  recentFluffyAnimalHistory.length = 0;
}

export function rollFluffyAnimalSpecies(
  count: number,
  rng: () => number = defaultUniformRng,
): string[] {
  const wanted = Math.max(1, Math.min(6, Math.floor(count) || 2));
  const recentSet = new Set(recentFluffyAnimalHistory);
  const fresh = shuffleInPlace(
    FLUFFY_ANIMAL_SPECIES_POOL.filter(s => !recentSet.has(s)),
    rng,
  );
  const picked: string[] = [];
  for (const s of fresh) {
    if (picked.length >= wanted) break;
    picked.push(s);
  }
  if (picked.length < wanted) {
    const rest = shuffleInPlace(
      FLUFFY_ANIMAL_SPECIES_POOL.filter(s => !picked.includes(s)),
      rng,
    );
    for (const s of rest) {
      if (picked.length >= wanted) break;
      picked.push(s);
    }
  }
  for (const s of picked) {
    const idx = recentFluffyAnimalHistory.indexOf(s);
    if (idx >= 0) recentFluffyAnimalHistory.splice(idx, 1);
    recentFluffyAnimalHistory.push(s);
  }
  while (recentFluffyAnimalHistory.length > RECENT_ANIMAL_CAP) {
    recentFluffyAnimalHistory.shift();
  }
  return picked;
}

export function recordRecentBonusIds(ids: Iterable<string>): void {
  for (const id of ids) {
    if (!id) continue;
    const idx = recentBonusHistory.indexOf(id);
    if (idx >= 0) recentBonusHistory.splice(idx, 1);
    recentBonusHistory.push(id);
  }
  while (recentBonusHistory.length > RECENT_HISTORY_CAP) {
    recentBonusHistory.shift();
  }
}

/**
 * 统一录入已开/已抽盲盒 ID（无论自动随机、手动随机还是手动指定开盒均调用此函数）：
 * - 同步记入全局已抽袋 `drawnGlobalIds`、当前角色已抽袋 `drawnByCharacter[charKey]` 与会话近期冷却队列；
 * - 两个库维度同时维护，用户在「全局库不重复」与「角色库不重复」之间切换时进度始终连贯。
 */
export function recordBonusDrawnIds(
  cfg: BonusSettings | null | undefined,
  ids: Iterable<string>,
  characterName?: string | null,
): void {
  const cleanIds: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id) cleanIds.push(id);
  }
  if (!cleanIds.length) return;
  recordRecentBonusIds(cleanIds);
  if (!cfg) return;

  if (!Array.isArray(cfg.drawnGlobalIds)) cfg.drawnGlobalIds = [];
  const globalSet = new Set(cfg.drawnGlobalIds);
  for (const id of cleanIds) {
    if (!globalSet.has(id)) {
      cfg.drawnGlobalIds.push(id);
      globalSet.add(id);
    }
  }

  const charKey = normalizeBonusCharacterKey(characterName);
  if (charKey) {
    if (!cfg.drawnByCharacter || typeof cfg.drawnByCharacter !== 'object') {
      cfg.drawnByCharacter = {};
    }
    const existing = Array.isArray(cfg.drawnByCharacter[charKey]) ? [...cfg.drawnByCharacter[charKey]] : [];
    const charSet = new Set(existing);
    let changed = false;
    for (const id of cleanIds) {
      if (!charSet.has(id)) {
        existing.push(id);
        charSet.add(id);
        changed = true;
      }
    }
    if (changed) {
      cfg.drawnByCharacter = { ...cfg.drawnByCharacter, [charKey]: existing };
    }
  }
}

/** 清理某维度已抽袋中属于指定池子的 ID（用于整轮抽空后自动开启新一轮，保留池外/暂关分类的进度）。 */
function clearBagIdsInPool(
  cfg: BonusSettings,
  scope: 'global' | 'character',
  poolIds: ReadonlySet<string>,
  charKey: string,
): void {
  if (scope === 'global') {
    if (!Array.isArray(cfg.drawnGlobalIds)) cfg.drawnGlobalIds = [];
    cfg.drawnGlobalIds = cfg.drawnGlobalIds.filter(id => !poolIds.has(id));
    return;
  }
  if (!charKey || !cfg.drawnByCharacter || typeof cfg.drawnByCharacter !== 'object') return;
  const list = cfg.drawnByCharacter[charKey];
  if (!Array.isArray(list)) return;
  const remaining = list.filter(id => !poolIds.has(id));
  const next = { ...cfg.drawnByCharacter };
  if (remaining.length) next[charKey] = remaining;
  else delete next[charKey];
  cfg.drawnByCharacter = next;
}

/** 重置已抽保底进度（供设置页「重置」按钮调用）。 */
export function resetBonusDrawnProgress(
  cfg: BonusSettings,
  scope: 'global' | 'character' | 'all',
  characterName?: string | null,
): void {
  if (scope === 'global' || scope === 'all') {
    cfg.drawnGlobalIds = [];
  }
  if (scope === 'all') {
    cfg.drawnByCharacter = {};
    return;
  }
  if (scope === 'character') {
    const charKey = normalizeBonusCharacterKey(characterName);
    if (!charKey || !cfg.drawnByCharacter) return;
    if (charKey in cfg.drawnByCharacter) {
      const next = { ...cfg.drawnByCharacter };
      delete next[charKey];
      cfg.drawnByCharacter = next;
    }
  }
}

/**
 * 将集邮册静态索引 JSON（/user/files/bonus_stamp_album_v1.json）中的历史已解锁盲盒，
 * 增量合并进冬雪版的全局与按角色已抽保底记录中（纯只读解析，绝不依赖集邮册运行态）。
 */
export function mergeStampAlbumIntoBonusDrawn(
  cfg: BonusSettings,
  rawAlbum: unknown,
): { addedGlobal: number; addedCharEntries: number } {
  if (!rawAlbum || typeof rawAlbum !== 'object') return { addedGlobal: 0, addedCharEntries: 0 };
  const slots = (rawAlbum as { slots?: unknown }).slots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) {
    return { addedGlobal: 0, addedCharEntries: 0 };
  }
  if (!Array.isArray(cfg.drawnGlobalIds)) cfg.drawnGlobalIds = [];
  if (!cfg.drawnByCharacter || typeof cfg.drawnByCharacter !== 'object') {
    cfg.drawnByCharacter = {};
  }

  const globalSet = new Set(cfg.drawnGlobalIds);
  const nextByChar: Record<string, string[]> = { ...cfg.drawnByCharacter };
  const charSetMap = new Map<string, Set<string>>();
  let addedGlobal = 0;
  let addedCharEntries = 0;

  for (const [slotKey, rawSlot] of Object.entries(slots as Record<string, unknown>)) {
    if (!rawSlot || typeof rawSlot !== 'object') continue;
    const slotObj = rawSlot as { presetId?: unknown; images?: unknown };
    const presetId =
      typeof slotObj.presetId === 'string' && slotObj.presetId.trim()
        ? slotObj.presetId.trim()
        : slotKey.trim();
    if (!presetId) continue;
    const images = Array.isArray(slotObj.images) ? slotObj.images : [];
    if (!images.length) continue;

    if (!globalSet.has(presetId)) {
      cfg.drawnGlobalIds.push(presetId);
      globalSet.add(presetId);
      addedGlobal++;
    }

    for (const rawImg of images) {
      if (!rawImg || typeof rawImg !== 'object') continue;
      const charKey = normalizeBonusCharacterKey((rawImg as { character?: unknown }).character as string);
      if (!charKey) continue;
      let cset = charSetMap.get(charKey);
      if (!cset) {
        const list = Array.isArray(nextByChar[charKey]) ? [...nextByChar[charKey]] : [];
        nextByChar[charKey] = list;
        cset = new Set(list);
        charSetMap.set(charKey, cset);
      }
      if (!cset.has(presetId)) {
        nextByChar[charKey].push(presetId);
        cset.add(presetId);
        addedCharEntries++;
      }
    }
  }

  if (addedCharEntries > 0) {
    cfg.drawnByCharacter = nextByChar;
  }
  return { addedGlobal, addedCharEntries };
}

/** 计算当前有效全池随机词库下的保底进度（用于设置页展示）。 */
export function getBonusDedupeProgress(
  cfg: BonusSettings | null | undefined,
  characterName?: string | null,
): { mode: BonusDedupeMode; drawn: number; total: number; charKey: string } {
  const norm = normalizeBonusSettings(cfg);
  const allowNsfw = norm.allowNsfwInRandom;
  const activePool = listAllBonusPresets(norm).filter(
    p => p.enabled && isBonusCategoryEnabled(norm, p.category) && (allowNsfw || !isBonusCategoryNsfw(norm, p.category)),
  );
  const poolIdSet = new Set(activePool.map(p => p.id));
  const charKey = normalizeBonusCharacterKey(characterName);

  if (norm.dedupeMode === 'global') {
    const drawn = norm.drawnGlobalIds.filter(id => poolIdSet.has(id)).length;
    return { mode: 'global', drawn, total: activePool.length, charKey };
  }
  if (norm.dedupeMode === 'character') {
    const list = charKey ? (norm.drawnByCharacter[charKey] ?? []) : [];
    const drawn = list.filter(id => poolIdSet.has(id)).length;
    return { mode: 'character', drawn, total: activePool.length, charKey };
  }
  return { mode: 'recent', drawn: 0, total: activePool.length, charKey };
}

function defaultUniformRng(): number {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] / 0x100000000;
  }
  return Math.random();
}

/** 判定本楼自动流程是否触发特典。 */
export function shouldTriggerAutoBonus(cfg: BonusSettings | null | undefined, rng = defaultUniformRng): boolean {
  const norm = normalizeBonusSettings(cfg);
  if (norm.mode === 'off') return false;
  if (norm.mode === 'always') return true;
  return rng() * 100 < norm.probability;
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 前端真随机不放回抽签（按设定张数抽取，不超过当前可用词库总数），支持三档随机保底机制：
 * - `global`（全局库不重复）：整库抽完一轮再自动重洗开启新一轮；
 * - `character`（角色库不重复）：按当前聊天角色独立维护已抽袋，各角色一轮不重样；
 * - `recent`（近期轻量避重）：避开 `excludeIds`（本楼/近楼）与会话近期 12 条冷却队列。
 * 抽完后只要 `remember !== false`，统一把结果录入全局袋、当前角色袋与近期冷却队列。
 */
export function rollBonusPresets(
  cfg: BonusSettings | null | undefined,
  count: number,
  opts: {
    category?: BonusCategory | 'all';
    excludeIds?: Iterable<string>;
    characterName?: string | null;
    remember?: boolean;
    rng?: () => number;
  } = {},
): BonusPreset[] {
  const norm = normalizeBonusSettings(cfg);
  const rng = opts.rng ?? defaultUniformRng;
  const wanted = normalizeCount(count);
  const all = listAllBonusPresets(norm);
  const filterCat = opts.category ?? 'all';
  const allowNsfw =
    filterCat !== 'all' ? true : norm.allowNsfwInRandom;

  const isAllowedInAllPool = (p: BonusPreset): boolean =>
    isBonusCategoryEnabled(norm, p.category) && (allowNsfw || !isBonusCategoryNsfw(norm, p.category));

  let pool = all.filter(p =>
    p.enabled &&
    (filterCat === 'all' ? isAllowedInAllPool(p) : p.category === filterCat),
  );
  if (!pool.length) {
    if (filterCat === 'all') {
      // 若分类全被暂停或单条全关，兜底时仍绝不把未允许的 NSFW 混进来
      pool = all.filter(p => p.enabled && (allowNsfw || !isBonusCategoryNsfw(norm, p.category)));
      if (!pool.length) {
        pool = all.filter(p => allowNsfw || !isBonusCategoryNsfw(norm, p.category));
      }
    } else {
      pool = all.filter(p => p.category === filterCat);
      if (!pool.length) return [];
    }
  }
  if (!pool.length) {
    pool = all.filter(p => allowNsfw || !isBonusCategoryNsfw(norm, p.category));
  }
  if (!pool.length) pool = all;

  const hardExclude = new Set<string>(opts.excludeIds ?? []);
  const recentSet = new Set<string>(recentBonusHistory);
  const charKey = normalizeBonusCharacterKey(opts.characterName);
  const effectiveBagScope: 'global' | 'character' | null =
    norm.dedupeMode === 'global'
      ? 'global'
      : norm.dedupeMode === 'character'
        ? charKey
          ? 'character'
          : 'global'
        : null;

  const picked: BonusPreset[] = [];
  const pickedIds = new Set<string>();

  const pushUnique = (list: BonusPreset[]) => {
    for (const item of list) {
      if (picked.length >= wanted) break;
      if (pickedIds.has(item.id)) continue;
      picked.push(item);
      pickedIds.add(item.id);
    }
  };

  if (effectiveBagScope) {
    const bagList =
      effectiveBagScope === 'global'
        ? norm.drawnGlobalIds
        : (norm.drawnByCharacter[charKey] ?? []);
    const bagSet = new Set<string>(bagList);

    // 第一梯队：本轮袋子里未抽过、且不在本楼硬排除里的全新词条
    const freshInRound = shuffleInPlace(
      pool.filter(p => !hardExclude.has(p.id) && !bagSet.has(p.id)),
      rng,
    );
    pushUnique(freshInRound);

    // 若本轮全新词条不足本次所需张数 → 本轮已抽空，自动开启新一轮并从新池补齐
    if (picked.length < wanted) {
      if (cfg && opts.remember !== false) {
        clearBagIdsInPool(cfg, effectiveBagScope, new Set(pool.map(p => p.id)), charKey);
      }
    }

    if (picked.length < wanted) {
      // 新一轮优先避开本楼已有与近期冷却
      const nextRoundFresh = shuffleInPlace(
        pool.filter(p => !pickedIds.has(p.id) && !hardExclude.has(p.id) && !recentSet.has(p.id)),
        rng,
      );
      pushUnique(nextRoundFresh);
    }
    if (picked.length < wanted) {
      const nextRoundNonFloor = shuffleInPlace(
        pool.filter(p => !pickedIds.has(p.id) && !hardExclude.has(p.id)),
        rng,
      );
      pushUnique(nextRoundNonFloor);
    }
    if (picked.length < wanted) {
      const rest = shuffleInPlace(
        pool.filter(p => !pickedIds.has(p.id)),
        rng,
      );
      pushUnique(rest);
    }
  } else {
    // 近期轻量避重（原逻辑）：第一梯队避开本楼/近楼与近期 12 条冷却
    const fresh = shuffleInPlace(
      pool.filter(p => !hardExclude.has(p.id) && !recentSet.has(p.id)),
      rng,
    );
    pushUnique(fresh);

    if (picked.length < wanted) {
      const cooled = pool
        .filter(p => !pickedIds.has(p.id) && !hardExclude.has(p.id))
        .sort((a, b) => recentBonusHistory.indexOf(a.id) - recentBonusHistory.indexOf(b.id));
      pushUnique(cooled);
    }

    if (picked.length < wanted) {
      const rest = shuffleInPlace(
        pool.filter(p => !pickedIds.has(p.id)),
        rng,
      );
      pushUnique(rest);
    }
  }

  if (opts.remember !== false && picked.length) {
    recordBonusDrawnIds(cfg, picked.map(p => p.id), opts.characterName);
  }
  return picked;
}

/* ============ 角色形象提取（支持 AU 换装锁定核心特征） ============ */

export function extractBonusCastFromEntries(
  entries: readonly CharTagEntry[],
  selectedNames?: readonly string[],
): BonusCastMember[] {
  const filter = selectedNames ? new Set(selectedNames) : null;
  const out: BonusCastMember[] = [];
  for (const entry of entries) {
    if (filter && !filter.has(entry.name)) continue;
    const coreParts: string[] = [];
    for (const f of CHAR_TAG_FIELDS) {
      if (f === 'fandom' || f === 'outfit') continue;
      const val = entry.fields[f]?.trim();
      if (val) coreParts.push(val);
    }
    const appearanceTag = coreParts.length ? coreParts.join(', ') : entry.raw.trim();
    out.push({
      name: entry.name,
      appearanceTag,
      outfitTag: entry.fields.outfit?.trim() || '',
      fandomTag: entry.fields.fandom?.trim() || '',
      nl: entry.nl?.trim() || '',
    });
  }
  return out;
}

function dedupeCastMembers(groups: readonly (readonly BonusCastMember[])[]): BonusCastMember[] {
  const seen = new Set<string>();
  const out: BonusCastMember[] = [];
  for (const group of groups) {
    for (const member of group) {
      const key = member.name.trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(member);
    }
  }
  return out;
}

function arePerSlotCastsDifferent(perPresetCast?: readonly (readonly BonusCastMember[])[]): boolean {
  if (!perPresetCast || perPresetCast.length <= 1) return false;
  const sig = (list: readonly BonusCastMember[]) =>
    list
      .map(c => c.name.trim())
      .filter(Boolean)
      .join('\u0000');
  const first = sig(perPresetCast[0]);
  return perPresetCast.some(list => sig(list) !== first);
}

function buildSampleTagPrefix(memberCount: number): string {
  if (memberCount <= 1) return '((detailed editorial composition)), ...';
  if (memberCount === 2) return '2people, interactive composition, ((detailed editorial composition)), ...';
  return `${memberCount}people, group composition, ((detailed editorial composition)), ...`;
}

function buildSampleCharactersForSlot(
  members: readonly BonusCastMember[],
  nlOn: boolean,
  strictExactAll: boolean,
  slotIndex = 0,
): Array<{ name: string; tag: string; nl?: string }> {
  let targets: readonly BonusCastMember[];
  if (strictExactAll) {
    targets = members;
  } else if (members.length <= 1) {
    targets = members;
  } else {
    // AI 自由挑人（含勾选范围内「所选随机出镜」）：按张轮换示范 1～2 位不同角色，避免锚定首位单人也不强塞全员
    const start = (slotIndex * 2) % members.length;
    const count = slotIndex % 2 === 0 ? 2 : 1;
    const picked: BonusCastMember[] = [];
    for (let k = 0; k < count && picked.length < members.length; k++) {
      const m = members[(start + k) % members.length];
      if (!picked.some(x => x.name === m.name)) picked.push(m);
    }
    targets = picked;
  }
  if (!targets.length) {
    return [
      {
        name: '角色名',
        tag: 'girl/boy, fixed core appearance, themed outfit/accessories and pose, ...',
        ...(nlOn ? { nl: 'Concise English appearance, outfit, accessories and pose.' } : {}),
      },
    ];
  }
  return targets.map((member, idx) => ({
    name: member.name,
    tag:
      idx === 0
        ? 'girl/boy, fixed core appearance from profile, themed outfit/accessories and pose, ...'
        : 'girl/boy, fixed core appearance from profile, themed outfit/accessories and interactive pose, ...',
    ...(nlOn ? { nl: 'Concise English appearance, outfit, accessories and pose.' } : {}),
  }));
}

function formatCastBlock(
  cast: readonly BonusCastMember[],
  hasAuRestyle: boolean,
  strictWhitelist = true,
  hasPerSlotDiff = false,
  aiPickFromWhitelist = false,
): string {
  if (!cast.length) {
    return strictWhitelist
      ? '【本轮特典唯一允许出镜人物】默认以玩家主控（{{user}}）单人出镜；严禁拉取无关配角或路人 NPC 入镜。'
      : '【可选参演角色】当前角色库为空；请结合当前剧情与人物关系自然塑造核心人物的清晰外貌特征。';
  }
  const lines = cast.map(member => {
    const parts = [
      member.fandomTag ? `同人身份:${member.fandomTag}` : '',
      member.appearanceTag ? `固定核心外貌:${member.appearanceTag}` : '',
      member.outfitTag ? `原常服:${member.outfitTag}` : '',
      member.nl ? `自然语言:${member.nl}` : '',
    ].filter(Boolean);
    const desc = parts.length
      ? parts.join(' | ')
      : '未建档主角（请按玩家人设或本楼剧情设定准确还原其性别与外貌特征）';
    return `- ${member.name}：${desc}`;
  });
  const outfitRule = hasAuRestyle
    ? '标记为【需换装/形态变身】的特典，必须严格保留上述角色的同人身份、性别、发色发型、瞳色、肤色与标志特征，但**剥离其“原常服”**，彻底替换为该特典题材对应的精美服装/变身形态，并按题材自然搭配耳饰、发饰、围巾、披肩、手套或按需头饰等层次细节（未明确要求戴帽子的题材请保留角色自然发型，勿千篇一律扣帽子）；未标记换装的特典则保留其当前着装并按画报媒介微调细节。'
    : '严格保留上述角色的固定核心外貌与原常服，围绕特典媒介风格精修构图、姿态、材质与光影。';
  if (!strictWhitelist) {
    return `【可选参演角色档案（已从柏宝绘角色库同步）】\n${lines.join('\n')}\n（选人规则：请结合本楼剧情与人物关系，从中挑选最契合本轮特典题材的 1～3 位核心角色出镜，可按氛围灵活安排单人特写或双人/多人互动，不必千篇一律只画第一位，也不必强行塞入全员大合照。${outfitRule}）`;
  }
  if (aiPickFromWhitelist && cast.length >= 2) {
    return `【本轮特典严格允许出镜范围（共 ${cast.length} 位 · 勾选范围内 AI 自由挑选）】\n${lines.join('\n')}\n（范围与选人铁律：本轮特典**只允许从上述勾选名单内挑选出镜人物**，严禁把角色库里未列入此名单或已取消勾选的角色、本楼过场配角或路人 NPC 拉入画面！同时，**每张盲盒请独立根据该张特典的提示词题材与本楼剧情氛围，从上述范围中自由挑选最契合的 1～3 位角色出镜**（可单人特写、双人互动或多人同框，不必强行全员同框；多张盲盒请尽量错开人选，不要每张都只画第一位）。${outfitRule}）`;
  }
  if (hasPerSlotDiff) {
    return `【本轮特典唯一允许出镜人物（严格白名单，共 ${cast.length} 位）】\n${lines.join('\n')}\n（逐张严格出镜铁律：每张特典的精确必出名单已在下方各条特典里逐一指定！每张画面必须**恰好画齐**该条指定的全部角色——指定 1 位即单人特写，指定 2 位及以上必须全员同框互动、Base 写准对应总人数且 characters 数组缺一不可，即使题材描述为单数口吻也不得只画 1 人或漏画任何指定成员；严禁把角色库里未列入此名单的其他角色、本楼过场配角或路人 NPC 拉入画面！${outfitRule}）`;
  }
  if (cast.length >= 2) {
    return `【本轮特典唯一允许出镜人物（严格白名单，共 ${cast.length} 位）】\n${lines.join('\n')}\n（全员必出同框铁律：本轮每张特典**必须让上述全部 ${cast.length} 位角色共同同框出镜**——Base(tag) 必须准确写明对应总人数，characters 数组必须恰好包含这 ${cast.length} 位角色、缺一不可！即使特典题材原文为单数口吻，也必须自然编排这 ${cast.length} 位的同框互动与站位构图，严禁偷懒只画 1 人或漏掉任何一位，同时严禁把角色库里未列入此名单的其他角色、本楼过场配角或路人 NPC 拉入画面！${outfitRule}）`;
  }
  return `【本轮特典唯一允许出镜人物（严格白名单，共 1 位）】\n${lines.join('\n')}\n（严格白名单铁律：本轮特典**必须且仅允许上述「${cast[0].name}」单人出镜**，严禁把角色库里未列入此名单的其他角色、本楼过场配角或路人 NPC 拉入画面！${outfitRule}）`;
}

/* ============ 双轨副 API 提示词组装 ============ */

function formatRolledPresetList(
  presets: readonly BonusPreset[],
  opts: {
    castNames?: readonly string[];
    perPresetCast?: readonly (readonly BonusCastMember[])[];
    strictWhitelist?: boolean;
    aiPickFromWhitelist?: boolean;
    rng?: () => number;
    cfg?: BonusSettings | null;
  } = {},
): string {
  return presets
    .map((p, idx) => {
      const restyleTag = p.restyleOutfit ? '需换装/形态变身' : '保留原常服精修媒介';
      const orientHint =
        p.orientation === 'portrait'
          ? '固定建议竖屏(portrait)'
          : p.orientation === 'landscape'
            ? '固定建议横屏(landscape)'
            : '按构图与人数自选横竖(portrait 或 landscape)';
      const slotCast = opts.perPresetCast?.[idx];
      const slotNames =
        slotCast && slotCast.length
          ? slotCast.map(c => c.name).filter(Boolean)
          : (opts.castNames?.filter(Boolean) ?? []);
      let castDirective = '';
      if (opts.strictWhitelist && slotNames.length) {
        if (opts.aiPickFromWhitelist && slotNames.length >= 2) {
          castDirective = `\n本张出镜范围（请由 AI 根据本题材提示词与剧情从以下勾选范围中自由挑选 1～3 位，严禁越界）：${slotNames
            .map(n => `「${n}」`)
            .join('、')}`;
        } else {
          castDirective =
            slotNames.length === 1
              ? `\n本张必出人物（严格 1 位单人）：「${slotNames[0]}」`
              : `\n本张必出人物（严格 ${slotNames.length} 位必须全部同框，characters 须恰好写齐这 ${slotNames.length} 位，缺一不可）：${slotNames
                  .map(n => `「${n}」`)
                  .join('、')}`;
        }
      }
      let extraDirective = '';
      if (p.id === 'bn_fluffy_animal') {
        const speciesCount = Math.max(2, slotNames.length);
        const assigned = rollFluffyAnimalSpecies(speciesCount, opts.rng);
        const mapping = slotNames.length
          ? slotNames.map((n, i) => `${n} → ${assigned[i % assigned.length]}`).join('；')
          : assigned.map((s, i) => `角色${i + 1} → ${s}`).join('；');
        extraDirective = `\n本轮随机动物抽签（请按此物种变身并结合角色发色瞳色与神态保留辨识度）：${mapping}`;
      }
      const catLabel = getBonusCategoryLabel(opts.cfg, p.category);
      return `特典 ${idx + 1}｜id="${p.id}"｜名称「${p.name}」｜类型:${catLabel}｜${restyleTag}｜${orientHint}\n指令：${p.prompt}${castDirective}${extraDirective}`;
    })
    .join('\n\n');
}

/**
 * 判断某套盲盒样式本身是否属于多格/连拍/剪贴簿/漫画分格题材。
 * 若返回 true，说明该盲盒原本就允许分格或拼贴，同轮去毒逻辑 100% 原样放行不误杀。
 * 注意：不匹配 `comic sweatdrop` 这类单幅漫符特效词，避免把单幅喜剧盲盒误判为多格。
 */
const MULTI_PANEL_PRESET_RE =
  /多格|分格|分镜|连拍|四格|三格|二格|条漫|格漫|漫画分格|漫画分镜|贴纸机|拍贴机|剪贴簿|拼贴|\b(?:comic\s+(?:panels?|strip|page|layout)|manga\s+(?:panels?|page|strip)|panels?|multiple\s+views|multiple\s+panels|[234]koma|photo\s+(?:strip|booth)|collage|scrapbook|grid|split\s+screen)\b/i;

export function isMultiPanelBonusPreset(preset: Pick<BonusPreset, 'id' | 'name' | 'prompt'> | undefined): boolean {
  if (!preset) return false;
  return MULTI_PANEL_PRESET_RE.test(`${preset.id} ${preset.name} ${preset.prompt}`);
}

/** 仅匹配同轮漫画分镜导演模式泄露到单幅盲盒中的纯分格/漫画模板词（完整逗号分段，兼容权重/括号包裹）。 */
const LEAKED_COMIC_TAG_PATTERNS: readonly RegExp[] = [
  /^(?:\d+(?:\.\d+)?::)?\s*comic(?:\s+panels?|\s+strip)?\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*manga\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*multiple\s+(?:panels|views)\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:asymmetrical|panel)\s+layout\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:layered|overlapping|borderless)\s+panels\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:diagonal\s+split|split\s+screen)\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*[234]koma\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:chibi\s+inset|zoom\s+layer)\s*(?:::)?$/i,
  /^(?:\d+(?:\.\d+)?::)?\s*(?:screentones?|halftones?)\s*(?:::)?$/i,
];

/**
 * 同轮漫画分镜模式下的轻量去毒：仅从单幅盲盒的 tag 逗号分段中剔除副 API 惯性手滑带入的漫画分格词，
 * 不动任何人物、场景、光影、材质与画集构图词；若剔除后为空则安全回退原串。
 */
export function stripLeakedDirectorComicTags(tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed) return trimmed;
  const kept = trimmed
    .split(',')
    .map(part => part.trim())
    .filter(part => {
      if (!part) return false;
      const unwrapped = part.replace(/^[\[{(\s]+|[\]})\s]+$/g, '').trim();
      return !LEAKED_COMIC_TAG_PATTERNS.some(re => re.test(unwrapped));
    });
  return kept.length ? kept.join(', ') : trimmed;
}

/**
 * 轨道 A（同轮并出）：附加到正文自动 tag 任务的简短指令。
 * 只发已抽中的对应套数特典，零冗余，不干扰正文 images 协议与当前导演模式。
 */
export function buildSameRoundBonusInstruction(
  rolledPresets: readonly BonusPreset[],
  opts: {
    nlOn: boolean;
    naiCharPrompts: boolean;
    cfg?: BonusSettings | null;
    /** 本轮特典严格出镜白名单（兼容单份名单传入，自动展开给每张特典） */
    cast?: readonly BonusCastMember[];
    /** 逐张特典精确必出名单（支持多张随机轮换不同人物；传入时优先于 cast） */
    perPresetCast?: readonly (readonly BonusCastMember[])[];
    /** true=勾选范围内由 AI 根据剧情与各特典提示词自由挑选（不强迫全员同框，严禁画出名单外角色） */
    aiPickFromWhitelist?: boolean;
    /** 当前全局选人模式（用于未传白名单时明示 AI 智能选人独立规则） */
    castMode?: BonusCastMode;
    /** 本轮正文是否处于 NAI 漫画分镜导演模式（仅用于精准提醒作用域隔离，绝不削弱正文分镜要求） */
    comicDirectorActive?: boolean;
  },
): string {
  if (!rolledPresets.length) return '';

  const resolvedPerPresetCast: BonusCastMember[][] | undefined =
    opts.perPresetCast && opts.perPresetCast.some(list => list.length > 0)
      ? rolledPresets.map((_, i) => [...(opts.perPresetCast![i] ?? opts.perPresetCast![0] ?? [])])
      : opts.cast && opts.cast.length
        ? rolledPresets.map(() => [...opts.cast!])
        : undefined;
  const allCastList = resolvedPerPresetCast ? dedupeCastMembers(resolvedPerPresetCast) : [];
  const strictWhitelist = allCastList.length > 0;
  const aiPickFromWhitelist = Boolean(opts.aiPickFromWhitelist && strictWhitelist);
  const strictExactAll = strictWhitelist && !aiPickFromWhitelist;
  const hasPerSlotDiff = !aiPickFromWhitelist && arePerSlotCastsDifferent(resolvedPerPresetCast);

  const sampleItems = rolledPresets.map((p, i) => {
    const slotCast = resolvedPerPresetCast?.[i] ?? [];
    const sampleObj: Record<string, unknown> = {
      presetId: p.id,
      title: p.name,
      note: '一句10~22字精致中文画册题记',
      size: p.orientation === 'landscape' ? 'landscape' : 'portrait',
      tag: strictExactAll
        ? `第${i + 1}张特典(${slotCast.length}人)的精美高权重英文生图提示词`
        : `第${i + 1}张特典的精美高权重英文生图提示词`,
      ...(opts.nlOn ? { nl: 'Concise vivid English visual sentence' } : {}),
      negative: '',
      ...(opts.naiCharPrompts
        ? {
            characters: buildSampleCharactersForSlot(slotCast, opts.nlOn, strictExactAll, i),
          }
        : {}),
    };
    return JSON.stringify(sampleObj);
  });

  const hasSingleFrameBonus = rolledPresets.some(p => !isMultiPanelBonusPreset(p));
  const comicScopeNote =
    opts.comicDirectorActive && hasSingleFrameBonus
      ? '（作用域隔离提醒：本轮仅正文 "images" 执行漫画分镜；"bonus" 中凡未注明多格连拍/剪贴簿的样式一律写为完整单幅画集插画，勿向这些单幅 bonus 写入 comic / multiple panels / multiple views 等分格词。）'
      : '';

  const castNames = allCastList.map(c => c.name).filter(Boolean);
  const castRefNotes = allCastList
    .filter(c => (c.appearanceTag && c.appearanceTag !== c.name) || c.fandomTag)
    .map(c => {
      const desc = [c.fandomTag, c.appearanceTag].filter(Boolean).join(', ');
      return `（参考：${c.name} = ${desc}）`;
    })
    .join('');

  const castRule = strictWhitelist
    ? aiPickFromWhitelist && allCastList.length >= 2
      ? `5. 【本轮特典严格允许出镜范围（共 ${allCastList.length} 位 · 勾选范围内 AI 自由挑选）】本轮 "bonus" **只允许从以下人物范围中挑选出镜**：${allCastList
          .map(c => `「${c.name}」`)
          .join('、')}。每张特典请独立结合本题材提示词与本楼剧情氛围，从中自由挑选最契合的 1～3 位角色出镜（可单人特写、双人互动或多人同框，不必强塞全员，多张尽量错开人选），且不受正文导演模式的单人/视角锁死约束；严禁从上方【角色固定外貌库】或本楼正文中把名单之外或已取消勾选的任何配角、反派或路人 NPC 拉入 "bonus" 画面（正文 "images" 仍按剧情正常选人，不受此限）。${castRefNotes}`
      : hasPerSlotDiff
        ? `5. 【本轮特典严格出镜白名单（共 ${allCastList.length} 位）】本轮 "bonus" **只允许以下人物出镜**：${allCastList
            .map(c => `「${c.name}」`)
            .join('、')}，且每张特典的具体必出名单已在下方逐条指定——每张必须**恰好画齐**该条指定的全部角色（指定 2 位及以上必须全员同框、characters 数组缺一不可，严禁只画 1 人或漏画）；严禁从上方【角色固定外貌库】或本楼正文中把名单之外的任何配角、反派或路人 NPC 拉入 "bonus" 画面（正文 "images" 仍按剧情正常选人，不受此限）。${castRefNotes}`
        : allCastList.length >= 2
          ? `5. 【本轮特典严格出镜白名单（共 ${allCastList.length} 位）】本轮 "bonus" **只允许以下人物出镜，且每张都必须让这 ${allCastList.length} 位全部同框出镜**（Base 须写明对应总人数、characters 数组必须恰好包含这 ${allCastList.length} 位、缺一不可，即使题材描述为单数口吻也不得只画 1 人）：${allCastList
              .map(c => `「${c.name}」`)
              .join('、')}。严禁从上方【角色固定外貌库】或本楼正文中把名单之外的任何配角、反派或路人 NPC 拉入 "bonus" 画面（正文 "images" 仍按剧情正常选人，不受此限）。${castRefNotes}`
          : `5. 【本轮特典严格出镜白名单（共 1 位）】本轮 "bonus" **必须且只允许以下人物单人出镜**：${allCastList
              .map(c => `「${c.name}」`)
              .join('、')}。严禁从上方【角色固定外貌库】或本楼正文中把名单之外的任何配角、反派或路人 NPC 拉入 "bonus" 画面（正文 "images" 仍按剧情正常选人，不受此限）。${castRefNotes}`
    : `5. 【本轮特典 AI 智能选人规则】请结合本楼剧情互动与人物关系，从上方角色库与核心人物中自然挑选最契合各特典题材的 1～3 位角色出镜（可单人特写也可双人/多人互动，不必强塞全员大合照），且 "bonus" 选人不受正文导演模式的单人/视角锁死约束（正文 "images" 仍 100% 严格遵循主规则与当前导演模式）。`;

  return [
    `【附加任务：画集特典盲盒（共 ${rolledPresets.length} 张，与正文插画完全独立）】`,
    `请在本轮输出的同一个 JSON 对象中，除原有 "images" 与 "changes" 之外，额外附带一个 "bonus" 数组（恰好 ${rolledPresets.length} 项，严格按顺序一一对应下方抽中的不同特典样式，禁止把多张写成同一种样式），格式参考：`,
    `"bonus":[${sampleItems.join(',')}]`,
    `编写硬规矩：`,
    `1. 正文 "images" 必须 100% 严格遵守上方全部主系统指令与当前导演模式（不得因附加 bonus 而丝毫削弱或改变正文的选图、分格、画风与数量）；"bonus" 则完全独立于正文导演模式，仅忠实服从下方各自抽中的特典样式，严禁把正文的漫画分镜、多格切镜或特定视角模板套用到未要求多格的 bonus 条目中。${comicScopeNote}`,
    `2. 对标记为「需换装/形态变身」的特典：必须锁定角色库中的核心辨识度（同人身份、发色发型、瞳色、标志特征），**彻底替换掉原常服**为该特典的精美造型/变身形态，并按题材自然搭配契合的配饰（如耳饰、发饰、围巾、披肩、手套等；未要求戴帽子的题材保持自然发型，勿强行戴帽）。`,
    `3. 提示词采用精细英文长短句结合 NAI 权重语法（如 ((...))、1.3::...::），细节刻画构图、材质、光影与氛围；**严禁宽泛 warm colors（防偏黄）、严禁 split screen / white border、严禁商业商标文字**。`,
    `4. "note" 为 10~22 字优雅克制的中文诗意短题记，像实体特典明信片底部的留白寄语或文学氛围句；**严禁写成画面说明书或直白复述衣着/肢体变形描写**（禁止出现“长袍化作……”“发丝变成……”“额角长出……”等直白白描），应聚焦意境、情绪或羁绊。`,
    castRule,
    '',
    formatRolledPresetList(rolledPresets, {
      castNames,
      perPresetCast: resolvedPerPresetCast,
      strictWhitelist,
      aiPickFromWhitelist,
      cfg: opts.cfg,
    }),
  ].join('\n');
}

/**
 * 轨道 B（单独再出一轮 / 楼层手动开盒）：超轻量独立消息列，即使较笨的副 API 也能稳定写出高精精美 tag。
 */
export function buildSeparateBonusMessages(params: {
  presets: readonly BonusPreset[];
  cast: readonly BonusCastMember[];
  /** 逐张特典精确必出名单（支持多张随机轮换不同人物；传入时优先于 cast 决定每张示例与逐条要求） */
  perPresetCast?: readonly (readonly BonusCastMember[])[];
  storyExcerpt?: string;
  useStoryMood?: boolean;
  /** true=严格白名单（手动勾选/楼层开盒/已过滤名单）；false=全库 AI 智能选人 */
  strictCastWhitelist?: boolean;
  /** true=在严格白名单范围内由 AI 根据每张盲盒提示词自由挑选出镜人物（不强迫全员同框，严禁画出名单外角色） */
  aiPickFromWhitelist?: boolean;
  nlOn: boolean;
  naiCharPrompts: boolean;
  lockedSize: Orientation | null;
  jailbreak?: string;
  cfg?: BonusSettings | null;
}): ChatMsg[] {
  const {
    presets,
    cast,
    perPresetCast,
    storyExcerpt,
    useStoryMood,
    strictCastWhitelist = true,
    aiPickFromWhitelist = false,
    nlOn,
    naiCharPrompts,
    lockedSize,
    jailbreak,
    cfg,
  } = params;
  const hasAu = presets.some(p => p.restyleOutfit);
  const effectiveAiPickFromWhitelist = Boolean(strictCastWhitelist && aiPickFromWhitelist);
  const strictExactAll = strictCastWhitelist && !effectiveAiPickFromWhitelist;
  const resolvedPerPresetCast: BonusCastMember[][] | undefined =
    strictCastWhitelist && perPresetCast && perPresetCast.some(list => list.length > 0)
      ? presets.map((_, i) => [...(perPresetCast[i] ?? perPresetCast[0] ?? cast)])
      : strictCastWhitelist && cast.length > 0
        ? presets.map(() => [...cast])
        : undefined;
  const effectiveCastBlockList = resolvedPerPresetCast
    ? dedupeCastMembers(resolvedPerPresetCast)
    : cast;
  const hasPerSlotDiff = strictExactAll && arePerSlotCastsDifferent(resolvedPerPresetCast);

  const sampleBonus = {
    bonus: presets.map((p, idx) => {
      const slotCast = resolvedPerPresetCast?.[idx] ?? cast;
      return {
        presetId: p.id,
        title: p.name,
        note: '一句10~22字克制优雅的中文画册短题记',
        size: lockedSize ?? (p.orientation === 'landscape' ? 'landscape' : 'portrait'),
        tag: strictExactAll
          ? buildSampleTagPrefix(slotCast.length)
          : '((detailed editorial composition)), ...',
        ...(nlOn ? { nl: 'A vivid concise English description of the bonus artwork.' } : {}),
        negative: '',
        ...(naiCharPrompts
          ? {
              characters: buildSampleCharactersForSlot(slotCast, nlOn, strictExactAll, idx),
            }
          : {}),
      };
    }),
  };

  const sizeRule = lockedSize
    ? `size 已锁定为 "${lockedSize}"，每项都填 "${lockedSize}"。`
    : 'size 须遵守各特典标注的「固定建议横屏/竖屏」；标注为「按构图自选横竖」的则依据人数与构图自由填写 "portrait" 或 "landscape"。';

  const charRule = naiCharPrompts
    ? strictExactAll
      ? 'NAI 4.5/V5 结构：Base(tag) 写准确的总人数（如 1girl / 1boy, 1girl / 2girls / 4people 等）、构图、媒介风格、背景与光影；本张指定的每一位必出角色都必须各占一条 characters[]（数量与下方指定人数严格一致，缺一不可），把各自的发色、瞳色、标志特征、特典换装与配饰/形态及个人动作表情放进各自的 characters[].tag（首词用 girl/boy 而非 1girl/1boy，同人身份 tag 放最前），严禁混写进 Base，更严禁偷懒漏画任何指定角色。'
      : 'NAI 4.5/V5 结构：Base(tag) 写人数总纲（如 1girl / 1boy, 1girl / 2boys）、构图、媒介风格、背景与光影；每个参演角色的发色、瞳色、标志特征、特典换装与配饰/形态及个人动作表情放进各自的 characters[].tag（首词用 girl/boy 而非 1girl/1boy，同人身份 tag 放最前），严禁混写进 Base。'
    : '将参演角色外貌、特典造型与配饰、姿态表情、场景与媒介风格清晰融进 tag 中，用精准英文短语与权重语法表达。';

  const systemPrompt = [
    '你是顶级二次元画集艺术指导与 NovelAI 精细生图提示词大师。你的任务是为抽中的「画集特典盲盒」编写高审美、高精度的生图提示词。',
    '请仅返回一个可解析的 JSON 对象（不要 Markdown 代码块外多余废话），格式固定为：',
    JSON.stringify(sampleBonus),
    '',
    '硬性质量与避坑铁律：',
    `1. bonus 数组必须恰好包含 ${presets.length} 项，严格按顺序一一对应下方抽中的不同特典样式（保留对应 presetId 与 title，绝不重复同一种样式）。`,
    `2. ${charRule}`,
    `3. ${sizeRule}`,
    '4. 提示词质量必须精美：采用精细英文短语与适度权重语法（((...))、1.25::...::），细腻刻画景别、互动细节、服装材质剪裁、配饰层次、光影与媒介质感，拒绝敷衍干瘪的几个词。',
    '5. 凡是换装/变身类特典，请按题材自然搭配耳饰、发饰、围巾、披肩、手套或契合题材的头饰，未要求戴帽子的题材请保留自然发型，不要千篇一律强行戴帽子。',
    '6. 严禁以下雷区词：禁止宽泛 warm colors（极易发黄）、禁止 split screen / white border / panel layout、禁止空 speech bubble、禁止真实商业品牌商标文字。',
    '7. 严禁在任何字段里出现 <bbi_image>/<tag>/<nl>/<negative>/<size>/<bonus> 标签字面量。',
    '8. note 填一句 10~22 字极富画册或拍立得氛围的中文诗意短题记（像明信片底部的文学短句或情绪留白）；严禁写成画面说明书或直白复述衣着/肢体变形动作（如禁止“长袍延展作……”“发丝化作……”“额角生长……”），应落笔于意境、情绪或人物羁绊。',
  ].join('\n');

  const userParts: string[] = [
    formatCastBlock(
      effectiveCastBlockList,
      hasAu,
      strictCastWhitelist,
      hasPerSlotDiff,
      effectiveAiPickFromWhitelist,
    ),
    '',
    '【本次抽中的特典盲盒样式】',
    formatRolledPresetList(presets, {
      castNames: strictCastWhitelist ? effectiveCastBlockList.map(c => c.name) : [],
      perPresetCast: resolvedPerPresetCast,
      strictWhitelist: strictCastWhitelist,
      aiPickFromWhitelist: effectiveAiPickFromWhitelist,
      cfg,
    }),
  ];
  if (useStoryMood && storyExcerpt?.trim()) {
    userParts.push(
      '',
      '【本楼剧情氛围参考（仅借用人物关系、情绪或细节呼应，画面仍须严格服从特典样式主题）】',
      storyExcerpt.trim().slice(-1400),
    );
  }

  const messages: ChatMsg[] = [];
  if (jailbreak?.trim()) messages.push({ role: 'system', content: jailbreak.trim() });
  messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: userParts.join('\n') });
  return messages;
}

/* ============ 宽容 JSON 解析（绝不连累正文出图） ============ */

function stripSubtagsForSafety(text: string): string {
  return text
    .replace(/<\/?(?:bbi_image|tag|nl|negative|size|characters|type|layout|bonus)\b[^>]*>/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const candidates: string[] = [];
  for (const m of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(m[1].trim());
  candidates.push(cleaned);
  for (let start = 0; start < cleaned.length; start++) {
    if (cleaned[start] !== '{') continue;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') quoted = false;
        continue;
      }
      if (ch === '"') quoted = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        candidates.push(cleaned.slice(start, i + 1));
        break;
      }
    }
  }
  for (const c of candidates) {
    try {
      const v: unknown = JSON.parse(c);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      /* 尝试下一个 */
    }
  }
  return null;
}

function parseBonusCharacters(raw: unknown): ImageCharacterPrompt[] {
  if (!Array.isArray(raw)) return [];
  const out: ImageCharacterPrompt[] = [];
  for (const item of raw.slice(0, 16)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const name = stripSubtagsForSafety(typeof obj.name === 'string' ? obj.name : '');
    const tag = stripSubtagsForSafety(typeof obj.tag === 'string' ? obj.tag : typeof obj.prompt === 'string' ? obj.prompt : '');
    const nl = stripSubtagsForSafety(typeof obj.nl === 'string' ? obj.nl : '');
    if (name && tag) out.push({ name, tag, nl });
  }
  return out;
}

/**
 * 从同轮或独立轮的原始响应中解析特典列表。
 * 同轮模式（strict=false）时：哪怕副 API 漏写了 bonus 字段也只返回空数组，绝不让正文出图报错。
 * 独立轮模式（strict=true）时：找不到有效特典则抛错，交给重试机制。
 */
export function parseBonusCards(
  raw: string,
  rolledPresets: readonly BonusPreset[],
  opts: {
    strict?: boolean;
    lockedSize?: Orientation | null;
    nlOn?: boolean;
    castNames?: readonly string[];
    /** 逐张特典对应的必出角色名列表（用于非 NAI 角色块场景回退标注，及可选漏人重试校验） */
    perPresetCastNames?: readonly (readonly string[])[];
    /** 开启时（通常仅在尚有重试余量且 NAI 4.5/V5 时）：若指定 ≥2 人必出但副 API 漏画人数，抛错触发重试 */
    enforceMinCharacters?: boolean;
    cfg?: BonusSettings | null;
    /**
     * 同轮漫画分镜导演模式兜底：为 true 时，对非多格/非漫画类盲盒剥离副 API 惯性泄露的漫画分格词；
     * 多格/连拍/剪贴簿/漫画题材盲盒一律原样放行。
     */
    stripLeakedComicTags?: boolean;
  } = {},
): ParsedBonusCard[] {
  const obj = extractFirstJsonObject(raw);
  if (!obj) {
    if (opts.strict) throw new Error('副 API 没有返回可解析的特典 JSON');
    return [];
  }
  const rawList = Array.isArray(obj.bonus)
    ? obj.bonus
    : opts.strict && Array.isArray(obj.images)
      ? obj.images
      : [];
  if (!rawList.length) {
    if (opts.strict) throw new Error('副 API 返回的特典数组为空');
    return [];
  }

  const presetMap = new Map(rolledPresets.map(p => [p.id, p]));
  const usedPresetIds = new Set<string>();
  const cards: ParsedBonusCard[] = [];

  for (let i = 0; i < rawList.length && cards.length < Math.max(1, rolledPresets.length); i++) {
    const rawItem = rawList[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const tag = stripSubtagsForSafety(
      typeof item.tag === 'string' ? item.tag : typeof item.prompt === 'string' ? item.prompt : '',
    );
    if (!tag) continue;
    const nl = opts.nlOn === false ? '' : stripSubtagsForSafety(typeof item.nl === 'string' ? item.nl : '');
    const negative = stripSubtagsForSafety(
      typeof item.negative === 'string'
        ? item.negative
        : typeof item.negative_prompt === 'string'
          ? item.negative_prompt
          : '',
    );
    const characters = parseBonusCharacters(item.characters).map(c => ({
      ...c,
      nl: opts.nlOn === false ? '' : c.nl,
    }));

    const requestedId = typeof item.presetId === 'string' ? item.presetId.trim() : '';
    let matchedPreset = requestedId && !usedPresetIds.has(requestedId) ? presetMap.get(requestedId) : undefined;
    if (!matchedPreset) {
      matchedPreset =
        (rolledPresets[i] && !usedPresetIds.has(rolledPresets[i].id) ? rolledPresets[i] : undefined) ??
        rolledPresets.find(p => !usedPresetIds.has(p.id)) ??
        rolledPresets[i] ??
        rolledPresets[0];
    }
    if (matchedPreset) usedPresetIds.add(matchedPreset.id);

    // 若该样式有明确固定推荐画幅（如四连拍横幅 / 电影剧照横幅 / 冬日恋歌三格竖幅），且渠道未强锁方向，则优先保证该画幅不跑错
    const presetPinnedSize: Orientation | null =
      matchedPreset?.orientation === 'landscape'
        ? 'landscape'
        : matchedPreset?.orientation === 'portrait'
          ? 'portrait'
          : null;
    const size: Orientation =
      opts.lockedSize ??
      presetPinnedSize ??
      (item.size || item.orientation || item.aspect
        ? normalizeOrientation(item.size ?? item.orientation ?? item.aspect)
        : 'portrait');

    const title =
      matchedPreset?.name ||
      stripSubtagsForSafety(typeof item.title === 'string' ? item.title : '') ||
      '画集特典';
    const note = stripSubtagsForSafety(typeof item.note === 'string' ? item.note : '').slice(0, 60);
    const slotExpectedNames = opts.perPresetCastNames?.[cards.length];
    if (
      opts.enforceMinCharacters &&
      slotExpectedNames &&
      slotExpectedNames.length >= 2 &&
      characters.length < slotExpectedNames.length
    ) {
      throw new Error(
        `特典「${title}」指定 ${slotExpectedNames.length} 位角色同框（${slotExpectedNames.join('、')}），副 API 仅返回 ${characters.length} 位`,
      );
    }
    const cast = characters.length
      ? characters.map(c => c.name)
      : slotExpectedNames?.length
        ? [...slotExpectedNames]
        : opts.castNames?.length
          ? [...opts.castNames]
          : undefined;

    const resolvedCat = matchedPreset?.category || 'editorial';
    const resolvedCatLabel = isBuiltinBonusCategory(resolvedCat)
      ? undefined
      : getBonusCategoryLabel(opts.cfg, resolvedCat);
    const finalTag =
      opts.stripLeakedComicTags && !isMultiPanelBonusPreset(matchedPreset)
        ? stripLeakedDirectorComicTags(tag)
        : tag;

    cards.push({
      tag: finalTag,
      nl,
      negative,
      characters,
      size,
      bonus: {
        presetId: matchedPreset?.id || 'bn_custom',
        title,
        category: resolvedCat,
        ...(resolvedCatLabel ? { categoryLabel: resolvedCatLabel } : {}),
        ...(note ? { note } : {}),
        ...(cast && cast.length ? { cast } : {}),
      },
    });
  }

  if (!cards.length && opts.strict) {
    throw new Error('副 API 返回的特典内容无效（缺少 tag）');
  }
  return cards;
}

/* ============ 备份导出与导入恢复（纯词库内容，不含触发/皮肤/音效/分类开关等个人偏好设置） ============ */

export interface BonusBackupLibrary {
  builtinOverrides: BonusSettings['builtinOverrides'];
  customPresets: BonusPreset[];
  /** v2.1+ 可选：随导出词条打包的自定义分类元数据（旧包无此字段，100% 向下兼容） */
  customCategories?: BonusCustomCategory[];
}

export interface BonusBackupPayload {
  type?: 'baibai-bonus-presets';
  version: 1 | 2;
  exportedAt: string;
  /** v2 起纯词库字段（不含个人开关与外观设置）；兼容读取 v1 的 settings 字段 */
  library?: BonusBackupLibrary;
  settings?: Partial<BonusSettings>;
}

export interface BonusBackupEntry {
  id: string;
  name: string;
  category: BonusCategory;
  /** 用于导入预览显示的分类名（含原包自定义分类名） */
  categoryLabel: string;
  builtin: boolean;
  /** 是否与本地存在同名自定义词条或同内置修改冲突 */
  conflict: boolean;
}

export type BonusImportMode = 'merge' | 'replace';
export type BonusDuplicateStrategy = 'overwrite' | 'skip' | 'copy';
/** 导入防爆分类策略：single=收口归入单一分类，base=归回四大基础类，keep=保留原分类(同名合并且不超30上限) */
export type BonusImportCategoryStrategy = 'single' | 'base' | 'keep';

export interface BonusImportSummary {
  added: number;
  overwritten: number;
  skipped: number;
  createdCategories: string[];
  overflowToBaseCount: number;
}

/** 判断导入包是否包含任何自定义分类（用于导入弹窗自动切到默认收口防爆模式）。 */
export function hasIncomingCustomCategories(library: BonusBackupLibrary | null | undefined): boolean {
  if (!library) return false;
  if (library.customCategories?.length) return true;
  if (library.customPresets.some(p => !isBuiltinBonusCategory(p.category))) return true;
  for (const ov of Object.values(library.builtinOverrides)) {
    if (ov?.category && !isBuiltinBonusCategory(ov.category)) return true;
  }
  return false;
}

/** 从导入包文件名推断一个干净的默认合集分类名（去掉日期、扩展名与常见前缀）。 */
export function suggestImportCategoryName(fileName?: string): string {
  if (!fileName?.trim()) return '导入特典合集';
  const base = fileName
    .replace(/\.json$/i, '')
    .replace(/^柏宝绘[_-\s]*/i, '')
    .replace(/^画集特典(?:词库)?[_-\s]*/i, '')
    .replace(/[_-\s]*20\d{2}[-_.]?\d{2}[-_.]?\d{2}$/i, '')
    .trim()
    .slice(0, 20);
  return base || '导入特典合集';
}

/** 列出词库备份里的可选条目（用于导入弹窗展示条目与原分类名）。 */
export function listBonusBackupEntries(
  library: BonusBackupLibrary,
  localForConflict?: BonusSettings,
): BonusBackupEntry[] {
  const local = localForConflict ? normalizeBonusSettings(localForConflict) : null;
  const localCustomNames = new Set(local ? local.customPresets.map(p => p.name.trim()) : []);
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  const incomingCatMap = new Map((library.customCategories ?? []).map(c => [c.id, c]));
  const resolveIncomingLabel = (cat: BonusCategory): string => {
    if (isBuiltinBonusCategory(cat)) return BONUS_CATEGORY_LABELS[cat];
    return incomingCatMap.get(cat)?.name || getBonusCategoryLabel(local, cat, '自定义分类');
  };
  const out: BonusBackupEntry[] = [];

  for (const c of library.customPresets) {
    out.push({
      id: c.id,
      name: c.name,
      category: c.category,
      categoryLabel: resolveIncomingLabel(c.category),
      builtin: false,
      conflict: localCustomNames.has(c.name.trim()),
    });
  }
  for (const [id, ov] of Object.entries(library.builtinOverrides)) {
    const base = builtinById.get(id);
    if (!base || !ov || !Object.keys(ov).length) continue;
    const cat = ov.category ?? base.category;
    out.push({
      id,
      name: ov.name?.trim() || base.name,
      category: cat,
      categoryLabel: resolveIncomingLabel(cat),
      builtin: true,
      conflict: isBuiltinBonusEdited(local, id),
    });
  }
  return out;
}

/**
 * 导出画集特典纯词库 JSON（不含模式/概率/张数/渠道/皮肤/音效/NSFW开关/分类开关等个人设置）。
 * - 未传 `selectedIds`：导出全部自定义词条 + 已编辑的内置覆盖；
 * - 传入 `selectedIds`：精确导出所勾选的自定义词条与内置词条；
 * - 仅打包本次导出词条实际引用到的自定义分类元数据，干净无冗余。
 */
export function serializeBonusBackup(cfg: BonusSettings, selectedIds?: ReadonlySet<string>): string {
  const norm = normalizeBonusSettings(cfg);
  const builtinOverrides: BonusSettings['builtinOverrides'] = {};
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));

  if (!selectedIds) {
    for (const [id, ov] of Object.entries(norm.builtinOverrides)) {
      if (ov && Object.keys(ov).length) builtinOverrides[id] = { ...ov };
    }
  } else {
    for (const id of selectedIds) {
      const base = builtinById.get(id);
      if (!base) continue;
      const ov = norm.builtinOverrides[id];
      if (ov && Object.keys(ov).length) {
        builtinOverrides[id] = { ...ov };
      } else {
        builtinOverrides[id] = {
          name: base.name,
          category: base.category,
          restyleOutfit: base.restyleOutfit,
          orientation: base.orientation,
          enabled: base.enabled,
          prompt: base.prompt,
        };
      }
    }
  }

  const customPresets = selectedIds
    ? norm.customPresets.filter(c => selectedIds.has(c.id))
    : norm.customPresets;

  // 仅附带本次导出词条引用到的自定义分类定义
  const referencedCatIds = new Set<string>();
  for (const p of customPresets) {
    if (!isBuiltinBonusCategory(p.category)) referencedCatIds.add(p.category);
  }
  for (const ov of Object.values(builtinOverrides)) {
    if (ov?.category && !isBuiltinBonusCategory(ov.category)) referencedCatIds.add(ov.category);
  }
  const customCategories = norm.customCategories.filter(c => referencedCatIds.has(c.id));

  const payload: BonusBackupPayload = {
    type: 'baibai-bonus-presets',
    version: 2,
    exportedAt: new Date().toISOString(),
    library: {
      builtinOverrides,
      customPresets,
      ...(customCategories.length ? { customCategories } : {}),
    },
  };
  return JSON.stringify(payload, null, 2);
}

/** 解析纯词库 JSON（完全向后兼容 v1/v2 老备份，仅提取词库条目与自定义分类，忽略其中的个人设置）。 */
export function parseBonusBackupLibrary(jsonText: string): BonusBackupLibrary {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('备份文件不是有效的 JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('备份文件格式不正确');
  }
  const obj = raw as Record<string, unknown>;
  const source =
    obj.library && typeof obj.library === 'object' && !Array.isArray(obj.library)
      ? (obj.library as Partial<BonusSettings>)
      : obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
        ? (obj.settings as Partial<BonusSettings>)
        : (obj as Partial<BonusSettings>);

  if (!('builtinOverrides' in source) && !('customPresets' in source)) {
    throw new Error('未识别到有效的画集特典词库字段');
  }

  // 解析阶段不截断原包自定义分类数量，留待 applyBonusBackupImport 按防爆策略统一收口
  const customCategories = normalizeCustomCategories(source.customCategories, false);
  const validIncomingCats = new Set(customCategories.map(c => c.id));
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));

  const builtinOverrides: BonusSettings['builtinOverrides'] = {};
  if (source.builtinOverrides && typeof source.builtinOverrides === 'object') {
    for (const [id, ov] of Object.entries(source.builtinOverrides)) {
      const basePreset = builtinById.get(id);
      if (!basePreset || !ov || typeof ov !== 'object') continue;
      const clean: Partial<Omit<BonusPreset, 'id' | 'builtin'>> = {};
      if (typeof ov.name === 'string' && ov.name.trim()) clean.name = ov.name.trim();
      if (ov.category) {
        clean.category = normalizeCategory(ov.category, validIncomingCats, normalizeBaseCategory(basePreset.category));
      }
      if (typeof ov.restyleOutfit === 'boolean') clean.restyleOutfit = ov.restyleOutfit;
      if (ov.orientation) clean.orientation = normalizeBonusOrientation(ov.orientation);
      if (typeof ov.enabled === 'boolean') clean.enabled = ov.enabled;
      if (typeof ov.prompt === 'string' && ov.prompt.trim()) clean.prompt = ov.prompt.trim();
      const pruned = pruneBuiltinBonusOverride(id, clean);
      if (pruned) builtinOverrides[id] = pruned;
    }
  }

  const customPresets: BonusPreset[] = [];
  const seenCustom = new Set<string>();
  if (Array.isArray(source.customPresets)) {
    for (const item of source.customPresets) {
      if (!item || typeof item !== 'object') continue;
      const id =
        typeof item.id === 'string' && item.id.trim() && !builtinById.has(item.id.trim())
          ? item.id.trim()
          : `bn_custom_${Date.now()}_${customPresets.length + 1}`;
      if (seenCustom.has(id)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
      if (!name || !prompt) continue;
      seenCustom.add(id);
      customPresets.push({
        id,
        name,
        category: normalizeCategory(item.category, validIncomingCats, 'daily'),
        restyleOutfit: typeof item.restyleOutfit === 'boolean' ? item.restyleOutfit : true,
        orientation: normalizeBonusOrientation(item.orientation),
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        prompt,
        builtin: false,
      });
    }
  }

  return {
    builtinOverrides,
    customPresets,
    ...(customCategories.length ? { customCategories } : {}),
  };
}

/** 兼容旧调用签名：基于默认设置壳返回解析后的词库对象（不覆盖外部调用方个人设置时请改用 applyBonusBackupImport）。 */
export function parseBonusBackup(jsonText: string, currentChannelId = ''): BonusSettings {
  const lib = parseBonusBackupLibrary(jsonText);
  return normalizeBonusSettings({
    ...bonusSettingsDefaults(),
    channelId: currentChannelId,
    builtinOverrides: lib.builtinOverrides,
    customPresets: lib.customPresets,
    customCategories: lib.customCategories ?? [],
  });
}

/**
 * 将解析好的盲盒词库合入当前本地配置：
 * - **永远不动本地个人设置**（mode / probability / countPerFloor / apiMode / channelId / autoFavorite / allowNsfwInRandom / boxTheme / boxSfx / disabledCategories 全部原样保留）；
 * - 支持增量合并（merge）与全量覆盖（replace），支持同名覆盖 / 跳过 / 另存副本与逐条勾选；
 * - 内置**分类防爆收口阀**：支持归入单一分类（single）、归回四大基础类（base）、保留原分类（keep，同名自动合并且严格不超 30 个分类上限）。
 */
export function applyBonusBackupImport(
  current: BonusSettings,
  incoming: BonusBackupLibrary,
  opts: {
    mode?: BonusImportMode;
    duplicateStrategy?: BonusDuplicateStrategy;
    selectedIds?: ReadonlySet<string>;
    categoryStrategy?: BonusImportCategoryStrategy;
    /** categoryStrategy === 'single' 时指定归入的已有分类 ID（可选） */
    targetCategoryId?: BonusCategory;
    /** categoryStrategy === 'single' 时新建的单一合集分类名（可选；重名自动复用） */
    newCategoryName?: string;
    newCategoryBase?: BonusBuiltinCategory;
    newCategoryIsNsfw?: boolean;
  } = {},
): { next: BonusSettings; summary: BonusImportSummary } {
  const cur = normalizeBonusSettings(current);
  const importMode: BonusImportMode = opts.mode === 'replace' ? 'replace' : 'merge';
  const dupStrategy: BonusDuplicateStrategy = opts.duplicateStrategy ?? 'overwrite';
  const selected = opts.selectedIds;
  const categoryStrategy: BonusImportCategoryStrategy =
    opts.categoryStrategy ?? (hasIncomingCustomCategories(incoming) ? 'single' : 'keep');

  const nextBuiltinOverrides: BonusSettings['builtinOverrides'] =
    importMode === 'replace' ? {} : { ...cur.builtinOverrides };
  const nextCustomPresets: BonusPreset[] =
    importMode === 'replace' ? [] : cur.customPresets.map(c => ({ ...c, builtin: false }));
  const nextCustomCategories: BonusCustomCategory[] = cur.customCategories.map(c => ({ ...c }));

  const incomingCatMap = new Map((incoming.customCategories ?? []).map(c => [c.id, c]));
  const builtinById = new Map(BUILTIN_BONUS_PRESETS.map(p => [p.id, p]));
  const createdCategories: string[] = [];
  let overflowToBaseCount = 0;

  const findLocalCategoryByName = (name: string): BonusCategory | undefined => {
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    for (const bid of BONUS_BUILTIN_CATEGORIES) {
      if (BONUS_CATEGORY_LABELS[bid].toLowerCase() === key) return bid;
    }
    const found = nextCustomCategories.find(c => c.name.trim().toLowerCase() === key);
    return found?.id;
  };

  const ensureLocalCustomCategory = (spec: {
    name: string;
    baseCategory: BonusBuiltinCategory;
    isNsfw?: boolean;
    preferredId?: string;
  }): BonusCategory | null => {
    const cleanName = spec.name.trim().slice(0, 24);
    if (!cleanName) return null;
    const existing = findLocalCategoryByName(cleanName);
    if (existing) return existing;
    if (nextCustomCategories.length >= MAX_CUSTOM_BONUS_CATEGORIES) return null;
    const usedIds = new Set<string>([
      ...BONUS_BUILTIN_CATEGORIES,
      ...nextCustomCategories.map(c => c.id),
    ]);
    let id = spec.preferredId && !usedIds.has(spec.preferredId)
      ? spec.preferredId
      : `bn_cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    while (usedIds.has(id)) {
      id = `bn_cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    }
    nextCustomCategories.push({
      id,
      name: cleanName,
      baseCategory: normalizeBaseCategory(spec.baseCategory),
      ...(spec.isNsfw ? { isNsfw: true } : {}),
    });
    createdCategories.push(cleanName);
    return id;
  };

  // 计算 single 模式下的统一落点分类
  let singleResolvedTarget: BonusCategory | null = null;
  if (categoryStrategy === 'single') {
    const validLocalIds = new Set<string>([
      ...BONUS_BUILTIN_CATEGORIES,
      ...nextCustomCategories.map(c => c.id),
    ]);
    if (opts.newCategoryName?.trim()) {
      const createdOrFound = ensureLocalCustomCategory({
        name: opts.newCategoryName,
        baseCategory: opts.newCategoryBase ?? 'daily',
        isNsfw: opts.newCategoryIsNsfw,
      });
      if (createdOrFound) {
        singleResolvedTarget = createdOrFound;
      } else if (opts.targetCategoryId && validLocalIds.has(opts.targetCategoryId)) {
        singleResolvedTarget = opts.targetCategoryId;
      } else {
        singleResolvedTarget = opts.newCategoryBase ?? 'daily';
        overflowToBaseCount++;
      }
    } else if (opts.targetCategoryId && validLocalIds.has(opts.targetCategoryId)) {
      singleResolvedTarget = opts.targetCategoryId;
    } else {
      singleResolvedTarget = 'daily';
    }
  }

  // keep 模式下的映射缓存（同一个原包分类只建一次）
  const keepCatMap = new Map<string, BonusCategory>();
  const overflowedKeepCats = new Set<string>();

  const resolveImportedCategory = (
    rawCat: BonusCategory,
    fallbackBase: BonusBuiltinCategory = 'daily',
  ): BonusCategory => {
    const incomingMeta = incomingCatMap.get(rawCat);
    const baseFallback = isBuiltinBonusCategory(rawCat)
      ? rawCat
      : incomingMeta?.baseCategory ?? fallbackBase;

    if (categoryStrategy === 'single') {
      return singleResolvedTarget ?? baseFallback;
    }
    if (categoryStrategy === 'base') {
      return baseFallback;
    }
    // categoryStrategy === 'keep'
    if (isBuiltinBonusCategory(rawCat)) return rawCat;
    const cached = keepCatMap.get(rawCat);
    if (cached) return cached;
    if (incomingMeta) {
      const mapped = ensureLocalCustomCategory({
        name: incomingMeta.name,
        baseCategory: incomingMeta.baseCategory,
        isNsfw: incomingMeta.isNsfw,
        preferredId: incomingMeta.id,
      });
      if (mapped) {
        keepCatMap.set(rawCat, mapped);
        return mapped;
      }
      if (!overflowedKeepCats.has(rawCat)) {
        overflowedKeepCats.add(rawCat);
        overflowToBaseCount++;
      }
      keepCatMap.set(rawCat, incomingMeta.baseCategory);
      return incomingMeta.baseCategory;
    }
    // 未提供自定义分类元数据时，检查本地是否恰好已有同 ID
    if (nextCustomCategories.some(c => c.id === rawCat)) return rawCat;
    return baseFallback;
  };

  let added = 0;
  let overwritten = 0;
  let skipped = 0;

  const usedIds = new Set<string>([
    ...BUILTIN_BONUS_PRESETS.map(p => p.id),
    ...nextCustomPresets.map(c => c.id),
  ]);
  const usedNames = new Set(nextCustomPresets.map(c => c.name.trim()));

  const uniqueCopyName = (baseName: string): string => {
    const candidate = `${baseName} 副本`;
    if (!usedNames.has(candidate)) return candidate;
    let n = 1;
    while (usedNames.has(`${candidate} (${n})`)) n++;
    return `${candidate} (${n})`;
  };

  const uniqueCustomId = (preferred: string): string => {
    if (preferred && !usedIds.has(preferred)) return preferred;
    let id = `bn_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    while (usedIds.has(id)) {
      id = `bn_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    }
    return id;
  };

  for (const item of incoming.customPresets) {
    if (selected && !selected.has(item.id)) continue;
    const cleanName = item.name.trim();
    const mappedCategory = resolveImportedCategory(item.category, 'daily');
    const existing = importMode === 'merge'
      ? nextCustomPresets.find(c => c.name.trim() === cleanName)
      : undefined;
    if (existing) {
      if (dupStrategy === 'skip') {
        skipped++;
        continue;
      }
      if (dupStrategy === 'overwrite') {
        existing.category = mappedCategory;
        existing.restyleOutfit = item.restyleOutfit;
        existing.orientation = item.orientation;
        existing.enabled = item.enabled;
        existing.prompt = item.prompt;
        overwritten++;
        continue;
      }
      const nextId = uniqueCustomId('');
      const nextName = uniqueCopyName(cleanName);
      usedIds.add(nextId);
      usedNames.add(nextName);
      nextCustomPresets.push({
        ...item,
        id: nextId,
        name: nextName,
        category: mappedCategory,
        builtin: false,
      });
      added++;
      continue;
    }
    const nextId = uniqueCustomId(item.id);
    usedIds.add(nextId);
    usedNames.add(cleanName);
    nextCustomPresets.push({
      ...item,
      id: nextId,
      name: cleanName,
      category: mappedCategory,
      builtin: false,
    });
    added++;
  }

  for (const [id, ov] of Object.entries(incoming.builtinOverrides)) {
    if (!ov || !Object.keys(ov).length) continue;
    if (selected && !selected.has(id)) continue;
    const base = builtinById.get(id);
    const mappedOv: Partial<Omit<BonusPreset, 'id' | 'builtin'>> = { ...ov };
    if (mappedOv.category) {
      mappedOv.category = resolveImportedCategory(
        mappedOv.category,
        base ? normalizeBaseCategory(base.category) : 'daily',
      );
    }
    const hasLocal = Boolean(nextBuiltinOverrides[id] && Object.keys(nextBuiltinOverrides[id]).length);
    if (importMode === 'merge' && hasLocal) {
      if (dupStrategy === 'skip' || dupStrategy === 'copy') {
        skipped++;
        continue;
      }
      nextBuiltinOverrides[id] = mappedOv;
      overwritten++;
    } else {
      nextBuiltinOverrides[id] = mappedOv;
      added++;
    }
  }

  const next = normalizeBonusSettings({
    ...cur,
    builtinOverrides: nextBuiltinOverrides,
    customPresets: nextCustomPresets,
    customCategories: nextCustomCategories,
  });
  return {
    next,
    summary: { added, overwritten, skipped, createdCategories, overflowToBaseCount },
  };
}
