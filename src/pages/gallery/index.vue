<script setup lang="ts">
import { formatBytes } from '@/bytes';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';
import StudioClusterModal from '@/pages/gallery/StudioClusterModal.vue';
import { imageDownloadFileName, saveImageFile } from '@/floor/download';
import { openLightbox, type LightboxItem } from '@/floor/lightbox';
import { markImagesMissing, normalizeImagePath } from '@/floor/missingImages';
import { deleteImageFileOnly, readStore, sidecarPathFor, type BbiImageSidecar } from '@/floor/storage';
import { formatGenerationMeta, type GenerationMeta } from '@/generationMeta';
import { mapLimit } from '@/pool';
import { getContext } from '@/st/context';
import { formatPromptText, parseImageTagContent } from '@/st/imageTagRegex';
import {
  ARTIST_PREVIEW_FOLDER,
  CHAR_PORTRAIT_FOLDER,
  listUserImageFolders,
  listUserImages,
  probeUserImage,
} from '@/st/images';
import {
  addStudioGalleryCategory,
  ensureStudioGalleryCategories,
  isFavoriteImage,
  recordImageKindsBatch,
  removeFavoriteImages,
  removeStudioGalleryCategory,
  settings,
  type RecordedImageKind,
} from '@/state/settings';
import {
  browseToManageFilter,
  buildGalleryDeleteConfirmText,
  classifyTagKind,
  fetchStampAlbumBonusPaths,
  isManageFilterActive,
  loadKindScanCache,
  matchesBrowseFilter,
  matchesManageFilter,
  saveKindScanCache,
  type GalleryBrowseFilter,
  type GalleryManageFilter,
  type GalleryMediaKind,
} from '@/pages/gallery/galleryKinds';
import {
  isStudioGalleryFolder,
  parseStudioPromptHashFromFile,
  STUDIO_GALLERY_FOLDER,
  STUDIO_UNCLASSIFIED_LABEL,
  studioCategoryFromFolder,
} from '@/pages/studio/studioHelpers';
import { zipSync } from 'fflate';
import { computed, onMounted, ref } from 'vue';

/**
 * 图库页 —— 按角色名分组浏览已生成的图片（GALLERY-STORAGE-DESIGN.md）。
 *
 * 分组键取**目录名**而非文件名:落盘文件名里的角色名是哈希
 * (floor/storage.ts imageFileName,防中文名被清洗成连续下划线),可读名只能从
 * `user/images/柏宝绘_<角色名>/` 的目录名还原。
 *
 * 【删除】支持多选删除,但**只删文件、不碰聊天记录**:图片路径同时被
 * message.extra.bbiImage 引用,而图库按目录列图、指针散在各个聊天里,两者之间没有反向
 * 索引(扫全库反查不可行,见 floor/storage.ts 顶部)。破指针由楼层卡片侧运行时降级兜底:
 * 卡片的 <img> @error 会确认 404 后把这张图记进 floor/missingImages.ts,翻页器与张数
 * 随即按存活口径重算,全删光则退回「生成图片」态。删完本页也会就地标记,免得用户
 * 切回聊天才发现。
 *
 * 提示词从两处取(见 promptFor):当前聊天的 extra 直接读,其余靠存图时写下的侧写 json。
 */

const FOLDER_PREFIX = '柏宝绘_';
/** 展开后先渲染一批,每次再追加一批,不一次铺开整个目录。 */
const PREVIEW_COUNT = 24;
/** 侧写请求超时:点图后要等它才开灯箱,不能让服务端卡住把点击拖成「点了没反应」。 */
const SIDECAR_TIMEOUT_MS = 4000;
/**
 * 批量请求(探体积、删图)的并发上限。
 * 不开大:ST 是单进程,几十个请求一起压过去会把用户自己的聊天卡住;
 * 公网连接下更明显。6 路够快又不至于霸占连接池。
 */
const REQUEST_CONCURRENCY = 6;
/** 体积攒够这么多张再推一次响应式更新(理由见 measureSizes)。 */
const SIZE_PUBLISH_BATCH = 12;

interface GalleryImage {
  /** 目录内的文件名(组内唯一,作 key) */
  file: string;
  /** 归一化的完整路径,提示词缓存的键(跨目录唯一) */
  key: string;
  /** <img src>,已按段编码 */
  src: string;
  /** 另存文件名 */
  download: string;
  /** 从文件名 genId 解析出的毫秒级创建时间（非标准旧文件为 null）。 */
  createdAt: number | null;
  /** 服务端 date desc 返回的原始索引（无文件名时间戳时的保底排序依据）。 */
  serverIndex: number;
}

interface GalleryGroupStats {
  totalStory: number;
  totalBonus: number;
  totalProp: number;
  totalFavorite: number;
  shownStory: number;
  shownBonus: number;
  shownProp: number;
  shownFavorite: number;
}

interface GalleryGroup {
  /** 完整目录名(含前缀) */
  folder: string;
  /** 展示用角色名(去前缀) */
  name: string;
  images: GalleryImage[];
  /** 筛选前的本组原始总张数（用于筛选态下显示 筛后/总数）。 */
  totalCount?: number;
  /** 剧情主标签页下，本角色卡各分类精确张数（用于折叠/展开状态下都一眼看到本卡各类型数量）。 */
  stats?: GalleryGroupStats;
}

const groups = ref<GalleryGroup[]>([]);
const loading = ref(false);
const error = ref('');
/** 部分目录读取失败的条数:整页不失败,但要如实说明少了几组。 */
const partialFailed = ref(0);
const query = ref('');
/** 副标签页：'all' = 剧情图库，'favorites' = 已收藏，'studio' = 绘台存图 */
const subTab = ref<'all' | 'favorites' | 'studio'>('all');
/** 图片时间排序：'newest' = 最新优先（默认），'oldest' = 最早优先（方便从早期图片开始大扫除）。 */
const sortOrder = ref<'newest' | 'oldest'>('newest');

/** 从 bbi_<hash>_<swipe>_<promptHash>-g<base36Ts><rand4>.<ext> 解码出生成时间戳；非本插件命名返回 null。 */
function parseCreatedAtFromFileName(file: string): number | null {
  const match = file.match(/-g([0-9a-z]+)\.[a-z0-9]+$/i);
  if (!match) return null;
  const body = match[1];
  // generationId() = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  // 2020~2050 年间的毫秒时间戳 36 进制为 8~9 位，末尾附 0~4 位随机后缀
  if (body.length < 8) return null;
  const tsPart = body.length > 11 ? body.slice(0, body.length - 4) : body.slice(0, 8);
  const parsed = Number.parseInt(tsPart, 36);
  if (!Number.isFinite(parsed) || parsed < 1_577_836_800_000 || parsed > 4_102_444_800_000) return null;
  return parsed;
}

function sortGalleryImages(images: readonly GalleryImage[], order: 'newest' | 'oldest'): GalleryImage[] {
  const list = [...images];
  list.sort((a, b) => {
    if (a.createdAt !== null && b.createdAt !== null && a.createdAt !== b.createdAt) {
      return order === 'newest' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt;
    }
    return order === 'newest' ? a.serverIndex - b.serverIndex : b.serverIndex - a.serverIndex;
  });
  return list;
}

function switchSubTab(tab: 'all' | 'favorites' | 'studio'): void {
  if (subTab.value === tab) return;
  subTab.value = tab;
  if (tab === 'studio') {
    const studioList = groups.value.filter(g => isStudioGalleryFolder(g.folder));
    // 只有 1 个分类时自动展开，多分类则保持清晰折叠列表
    if (studioList.length === 1) {
      const only = studioList[0].folder;
      if (!expanded.value.has(only)) {
        const nextExp = new Set(expanded.value);
        nextExp.add(only);
        expanded.value = nextExp;
      }
      if (!mounted.value.has(only)) {
        mounted.value = new Set(mounted.value).add(only);
      }
    }
  }
  if (selecting.value) {
    selecting.value = false;
    selected.value = new Set();
  }
}

/* —— 绘台图库分类管理弹窗（与绘台右上角分类列表共享数据源） —— */
const studioCatManageOpen = ref(false);
const studioNewCatDraft = ref('');
const allStudioCategoryNames = computed(() => {
  const set = new Set<string>(ensureStudioGalleryCategories());
  for (const g of groups.value) {
    if (!isStudioGalleryFolder(g.folder)) continue;
    const cat = studioCategoryFromFolder(g.folder);
    if (cat && cat !== STUDIO_UNCLASSIFIED_LABEL) set.add(cat);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
});

function handleGalleryAddStudioCat() {
  const res = addStudioGalleryCategory(studioNewCatDraft.value);
  if (!res.ok) {
    toastr.warning(res.reason || '无法添加该分类', '绘台分类');
    return;
  }
  studioNewCatDraft.value = '';
  toastr.success(`已添加分类「${res.name}」`, '绘台分类');
}

function handleGalleryRemoveStudioCat(cat: string) {
  removeStudioGalleryCategory(cat);
  toastr.info(`已从分类列表移除「${cat}」（已保存的图片仍保留在图库中）`, '绘台分类');
}

/**
 * 静态路由 /user/images/* 服务端做 decodeURIComponent(users.js createRouteHandler),
 * 故逐段编码:中文名浏览器本会自动编码,但角色名里的 # ? 不编码会被当成 URL 片段/查询。
 */
function imageSrc(folder: string, file: string): string {
  return `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

/** 从 bbi_<nameHash>_<swipe>_<promptHash>-<genId>.<ext> 里取 genId,取不到则回退原文件名。 */
function downloadName(characterName: string, file: string): string {
  const genId = file.match(/-([^-.]+)\.[a-z0-9]+$/i)?.[1];
  return genId ? imageDownloadFileName(file, characterName, genId) : file;
}

/* —— 提示词:当前聊天直接读 extra,其余走侧写 —— */

/**
 * 归一化路径 → 提示词全文。两个来源合用一张表:
 * - load() 时从**当前聊天**的 extra 预填(零网络开销,让本聊天的存量老图也有提示词);
 * - 点图未命中时取侧写 json 回填。
 * 取不到的记 null 并留在表里,免得反复点同一张图反复打 404。
 */
const promptCache = ref(new Map<string, string | null>());

/** 侧写/extra 里存的都是 tag 原文,统一在这里解析成人读的全文(与卡片同一口径)。
 *  meta(画师串/vibe/采样参数)是只读溯源信息,追加在后面;它不在可编辑的 tag 文本里。 */
function renderPrompt(rawTag: string, seed: number | null, meta?: GenerationMeta): string {
  const text = formatPromptText(parseImageTagContent(rawTag));
  if (!text) return '';
  const lines = [text];
  if (seed !== null) lines.push(`Seed: ${seed}`);
  if (meta) lines.push(formatGenerationMeta(meta));
  return lines.filter(Boolean).join('\n\n');
}

/**
 * 图片来源分类缓存（story / bonus / prop）：
 * - 新图走冬雪版独立文件仓轻索引 `settings.imageKinds`（0 请求跨设备同步）；
 * - 存量老图经 当前聊天 extra + 集邮册 1 次请求 + 已展开组懒扫侧写 回填到本缓存并落 localStorage，
 *   扫过一次后续永久 0 请求。
 */
const kindCache = ref<Map<string, GalleryMediaKind>>(loadKindScanCache());
/** 当前正在并发扫描老图侧写的任务数（>0 时在筛选条尾部展示轻量「识别中…」提示）。 */
const kindScanning = ref(0);
/** 避免对同一张老图并发重复发起侧写探测。 */
const scanningKeys = new Set<string>();

function imageKindOf(key: string): GalleryMediaKind {
  const recorded = settings.imageKinds?.[key];
  if (recorded === 'bonus' || recorded === 'prop') return recorded;
  return kindCache.value.get(key) ?? 'story';
}

function isKindResolved(key: string): boolean {
  const recorded = settings.imageKinds?.[key];
  return recorded === 'bonus' || recorded === 'prop' || kindCache.value.has(key);
}

function commitScannedKinds(updates: ReadonlyMap<string, GalleryMediaKind>): void {
  if (!updates.size) return;
  const next = new Map(kindCache.value);
  const persistentKinds: Array<[string, RecordedImageKind]> = [];
  let changed = false;
  for (const [k, kind] of updates) {
    if (next.get(k) !== kind) {
      next.set(k, kind);
      changed = true;
    }
    if (kind === 'bonus' || kind === 'prop') {
      persistentKinds.push([k, kind]);
    }
  }
  if (changed) {
    kindCache.value = next;
    saveKindScanCache(next);
  }
  if (persistentKinds.length) {
    recordImageKindsBatch(persistentKinds);
  }
}

/** 扫当前聊天的 extra,把 path → 提示词与来源分类全部收进缓存（零网络开销）。 */
function seedPromptsFromChat(): void {
  const chat = getContext()?.chat;
  if (!Array.isArray(chat)) return;
  const next = new Map(promptCache.value);
  const kindUpdates = new Map<string, GalleryMediaKind>();
  for (const message of chat) {
    const store = readStore(message);
    if (!store) continue;
    for (const bucket of Object.values(store)) {
      for (const list of Object.values(bucket)) {
        for (const entry of list) {
          if (!entry?.path || !entry.prompt) continue;
          const norm = normalizeImagePath(entry.path);
          if (!norm) continue;
          next.set(norm, renderPrompt(entry.prompt, entry.seed ?? null, entry.meta));
          kindUpdates.set(norm, classifyTagKind(entry.prompt));
        }
      }
    }
  }
  promptCache.value = next;
  commitScannedKinds(kindUpdates);
}

interface SidecarFetchOutcome {
  prompt: string | null;
  kind: GalleryMediaKind | null;
  /** true 表示服务端明确给出结论（200 或 404），可安全写入本地缓存避免重复请求。 */
  definitive: boolean;
}

async function fetchSidecarData(imagePath: string): Promise<SidecarFetchOutcome> {
  const sidecar = sidecarPathFor(imagePath);
  if (!sidecar) return { prompt: null, kind: 'story', definitive: true };
  if (typeof fetch !== 'function') return { prompt: null, kind: null, definitive: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SIDECAR_TIMEOUT_MS);
  try {
    const response = await fetch(sidecar, { signal: controller.signal });
    if (response.status === 404) return { prompt: null, kind: 'story', definitive: true };
    if (!response.ok) return { prompt: null, kind: null, definitive: false };
    const data = (await response.json()) as Partial<BbiImageSidecar>;
    if (!data || typeof data.prompt !== 'string' || !data.prompt) {
      return { prompt: null, kind: 'story', definitive: true };
    }
    return {
      prompt: renderPrompt(data.prompt, typeof data.seed === 'number' ? data.seed : null, data.meta),
      kind: classifyTagKind(data.prompt),
      definitive: true,
    };
  } catch {
    return { prompt: null, kind: null, definitive: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 取侧写 json。走裸 fetch 不带 headers——静态路由不需要鉴权头
 * (与 backends/vibeStore.ts loadVibeData 同款)。
 * 顺手将解析出的分类写入缓存，避免二次探测。
 */
async function fetchSidecarPrompt(imagePath: string): Promise<string | null> {
  const res = await fetchSidecarData(imagePath);
  if (res.definitive && res.kind) {
    commitScannedKinds(new Map([[normalizeImagePath(imagePath), res.kind]]));
  }
  return res.prompt;
}

/** 按需轻扫一批尚未定性老图的侧写 .json（限 6 并发，扫完即落本地缓存，并顺手填充 promptCache）。 */
async function scanImagesKinds(images: readonly GalleryImage[]): Promise<void> {
  const pendingList = images.filter(
    img => !isKindResolved(img.key) && !scanningKeys.has(img.key) && Boolean(sidecarPathFor(img.key)),
  );
  if (!pendingList.length) return;
  pendingList.forEach(img => scanningKeys.add(img.key));
  kindScanning.value++;
  const bufferedKinds = new Map<string, GalleryMediaKind>();
  const bufferedPrompts = new Map<string, string | null>();
  const flushBuffers = (): void => {
    if (bufferedKinds.size) {
      commitScannedKinds(bufferedKinds);
      bufferedKinds.clear();
    }
    if (bufferedPrompts.size) {
      const nextPrompts = new Map(promptCache.value);
      for (const [k, v] of bufferedPrompts) {
        if (!nextPrompts.has(k)) nextPrompts.set(k, v);
      }
      bufferedPrompts.clear();
      promptCache.value = nextPrompts;
    }
  };
  try {
    await mapLimit(pendingList, REQUEST_CONCURRENCY, async image => {
      const res = await fetchSidecarData(image.key);
      if (res.definitive && res.kind) {
        bufferedKinds.set(image.key, res.kind);
        bufferedPrompts.set(image.key, res.prompt);
        if (bufferedKinds.size >= SIZE_PUBLISH_BATCH) flushBuffers();
      }
    });
  } finally {
    flushBuffers();
    pendingList.forEach(img => scanningKeys.delete(img.key));
    kindScanning.value--;
  }
}

function scanGroupKinds(folder: string): void {
  if (isStudioGalleryFolder(folder)) return;
  const grp = groups.value.find(g => g.folder === folder);
  if (grp) void scanImagesKinds(grp.images);
}

function scanExpandedGroupsKinds(): void {
  for (const folder of expanded.value) {
    scanGroupKinds(folder);
  }
}

/** 刷新后最多发 1 次轻量请求读集邮册索引，瞬间认出全部跨聊天已入册特典。 */
async function seedBonusKindsFromStampAlbum(): Promise<void> {
  const bonusPaths = await fetchStampAlbumBonusPaths();
  if (!bonusPaths.length) return;
  const updates = new Map<string, GalleryMediaKind>();
  for (const p of bonusPaths) updates.set(p, 'bonus');
  commitScannedKinds(updates);
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  partialFailed.value = 0;
  // 刷新时重扫当前聊天:期间可能又生成了几张图,也可能切了聊天
  seedPromptsFromChat();
  try {
    // 只列 /folders 报上来的目录:/api/images/list 对不存在的目录会 mkdir,
    // 凭空猜名字会在 user/images 下攒出空文件夹。
    const folders = (await listUserImageFolders()).filter(
      folder =>
        folder.startsWith(FOLDER_PREFIX) &&
        folder !== ARTIST_PREVIEW_FOLDER &&
        folder !== CHAR_PORTRAIT_FOLDER,
    );
    const settled = await Promise.allSettled(
      folders.map(async folder => ({ folder, files: await listUserImages(folder) })),
    );

    const next: GalleryGroup[] = [];
    settled.forEach((result, i) => {
      if (result.status !== 'fulfilled') {
        partialFailed.value++;
        console.warn('[柏宝绘] 读取图库目录失败', folders[i], result.reason);
        return;
      }
      const { folder, files } = result.value;
      if (!files.length) return; // 删空后的残留目录不占位
      const name = folder.slice(FOLDER_PREFIX.length) || '未命名角色';
      next.push({
        folder,
        name,
        images: files.map((file, serverIndex) => ({
          file,
          key: `user/images/${folder}/${file}`,
          src: imageSrc(folder, file),
          download: downloadName(name, file),
          createdAt: parseCreatedAtFromFileName(file),
          serverIndex,
        })),
      });
    });

    // 当前聊天角色排最前,其余按名字排序——刚生成的图不用翻着找。
    const current = getContext()?.name2?.trim() ?? '';
    const collator = new Intl.Collator('zh-Hans-CN');
    next.sort((a, b) => {
      const rank = Number(b.name === current) - Number(a.name === current);
      return rank || collator.compare(a.name, b.name);
    });
    groups.value = next;
    void seedBonusKindsFromStampAlbum();
    scanExpandedGroupsKinds();
    // ⚠ 暂时禁用分组体积统计:作者不满意当前方案——逐张 HEAD 读 Content-Length,
    // 请求数随图库规模线性增长,进一次图库就是几百上千个后台请求。
    // 体积相关的计算、模板、CSS 与测试全部原样保留,恢复时解注下面这一行即可。
    // void measureSizes(next);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

/* —— 体积统计(⚠ 暂时禁用:load() 里的 measureSizes 调用已注释,理由见该处) —— */

/**
 * 归一化路径 → 字节数。**逐张 HEAD 量出来的**。
 *
 * 为什么只能这样:`/api/images/list` 只返回文件名,既无 size 也无 mtime
 * (服务端 util.js getImages 只 map 出 dirent.name),没有任何现成接口报体积。
 * HEAD 走静态路由 res.sendFile,实测 1~2ms 且无 body——比缩略图本身(图库直接加载原图,
 * 一个组就是十几 MB)便宜得多。
 *
 * 不进 localStorage 缓存:文件可能被外部改动,缓存过期没法感知,而重量一遍也就几十个
 * HEAD。页面活着期间按路径缓存即可,刷新按钮会重量。
 */
const sizes = ref(new Map<string, number>());
/** 还在量体积的分组数:>0 时总计后面显示「计算中」,免得把半截数字当成最终值。 */
const measuring = ref(0);

/**
 * 后台量体积:限并发逐张 HEAD。**不 await、不阻塞首屏**——图已经能看了,
 * 体积是附加信息,慢慢填上来即可。
 *
 * 已量过的路径跳过(刷新时大部分图没变,只有新增的那几张要量)。
 *
 * 攒批发布而非逐张写回:groupSize 要遍历组内全部图才能算出合计,每量到一张就发布一次
 * 等于让每个分组把自己重算 n 遍——几千张图时是平方级空转。攒够一批再推一次,
 * 「慢慢填上来」的观感不变。
 */
async function measureSizes(list: GalleryGroup[]): Promise<void> {
  const pending = list.flatMap(group => group.images).filter(image => !sizes.value.has(image.key));
  if (!pending.length) return;
  measuring.value++;
  // 未发布的增量。发布时**合并进当前值**而非整份替换:连点两次刷新会有两轮
  // measureSizes 并行,各自持有快照替换会把对方量到的数抹掉。
  const buffered = new Map<string, number>();
  const publish = (): void => {
    if (!buffered.size) return;
    const next = new Map(sizes.value);
    for (const [key, size] of buffered) next.set(key, size);
    buffered.clear();
    sizes.value = next;
  };
  try {
    await mapLimit(pending, REQUEST_CONCURRENCY, async image => {
      const probe = await probeUserImage(image.src);
      // 只记确定的数:探不到(网络错误)就留空,由 groupSize 按「还没量全」处理
      if (probe?.exists && probe.size !== null) {
        buffered.set(image.key, probe.size);
        if (buffered.size >= SIZE_PUBLISH_BATCH) publish();
      }
    });
  } finally {
    publish();
    measuring.value--;
  }
}

/** 一组的体积合计与完整度。量全了才是准数,否则文案要带「≥」。 */
function groupSize(group: GalleryGroup): { bytes: number; complete: boolean } {
  let bytes = 0;
  let known = 0;
  for (const image of group.images) {
    const size = sizes.value.get(image.key);
    if (size === undefined) continue;
    bytes += size;
    known++;
  }
  return { bytes, complete: known === group.images.length };
}

/** 分组角标上的体积文案;一张都没量出来时返回空串(不显示,而非显示 0 B)。 */
function groupSizeText(group: GalleryGroup): string {
  const { bytes, complete } = groupSize(group);
  if (!bytes) return '';
  const text = formatBytes(bytes);
  return complete ? text : `≥ ${text}`;
}

const totalSizeText = computed(() => {
  let bytes = 0;
  for (const size of sizes.value.values()) bytes += size;
  return bytes ? formatBytes(bytes) : '';
});

const favoriteKeySet = computed(() => new Set(settings.favoriteImages));

/** 剧情主标签页顶部筛选状态：未进管理为单选看图栏，进管理后无缝切为多选排除栏。 */
const browseFilter = ref<GalleryBrowseFilter>('all');
const manageFilter = ref<GalleryManageFilter>({
  story: true,
  bonus: true,
  prop: true,
  favoriteMode: 'exclude',
});

/** 「剧情」主标签页未按子类型筛选前的原始分组（用于统计五类总数与判断图库是否真的为空）。 */
const storyRawGroups = computed<GalleryGroup[]>(() => {
  const order = sortOrder.value;
  return groups.value
    .filter(g => !isStudioGalleryFolder(g.folder))
    .map(g => ({ ...g, images: sortGalleryImages(g.images, order) }));
});

/** 剧情页各分类计数（全部 / 剧情 / 特典 / 收藏 / 道具卡）。 */
const storyKindCounts = computed(() => {
  const favSet = favoriteKeySet.value;
  let all = 0;
  let story = 0;
  let bonus = 0;
  let favorite = 0;
  let prop = 0;
  for (const g of storyRawGroups.value) {
    for (const img of g.images) {
      all++;
      const kind = imageKindOf(img.key);
      if (kind === 'bonus') bonus++;
      else if (kind === 'prop') prop++;
      else story++;
      if (favSet.has(img.key)) favorite++;
    }
  }
  return { all, story, bonus, favorite, prop };
});

/** 当前剧情页是否处于子筛选态（决定空态提示文案与重置按钮）。 */
const hasStoryFilterActive = computed(() => {
  if (subTab.value !== 'all') return false;
  return selecting.value ? isManageFilterActive(manageFilter.value) : browseFilter.value !== 'all';
});

/** 当前主标签页原本是否存在至少 1 张图（即使被子筛选滤空也不应禁用「管理」或误报无图）。 */
const hasAnyInCurrentTab = computed(() => {
  if (subTab.value === 'all') return storyRawGroups.value.length > 0;
  return tabGroups.value.length > 0;
});

/** 按当前副标签页（剧情 / 已收藏 / 绘台）、顶部筛选与时间排序（最新 / 最早）派生后的分组 */
const tabGroups = computed<GalleryGroup[]>(() => {
  const order = sortOrder.value;
  const favSet = favoriteKeySet.value;
  if (subTab.value === 'studio') {
    const collator = new Intl.Collator('zh-Hans-CN');
    return groups.value
      .filter(g => isStudioGalleryFolder(g.folder))
      .map(g => ({
        ...g,
        name: studioCategoryFromFolder(g.folder),
        images: sortGalleryImages(g.images, order),
      }))
      .sort((a, b) => {
        if (a.folder === STUDIO_GALLERY_FOLDER) return -1;
        if (b.folder === STUDIO_GALLERY_FOLDER) return 1;
        return collator.compare(a.name, b.name);
      });
  }
  if (subTab.value === 'all') {
    const isSel = selecting.value;
    const bFilter = browseFilter.value;
    const mFilter = manageFilter.value;
    return storyRawGroups.value
      .map(g => {
        const stats: GalleryGroupStats = {
          totalStory: 0,
          totalBonus: 0,
          totalProp: 0,
          totalFavorite: 0,
          shownStory: 0,
          shownBonus: 0,
          shownProp: 0,
          shownFavorite: 0,
        };
        const matched: GalleryImage[] = [];
        for (const img of g.images) {
          const kind = imageKindOf(img.key);
          const isFav = favSet.has(img.key);
          if (kind === 'bonus') stats.totalBonus++;
          else if (kind === 'prop') stats.totalProp++;
          else stats.totalStory++;
          if (isFav) stats.totalFavorite++;

          const ok = isSel
            ? matchesManageFilter(kind, isFav, mFilter)
            : matchesBrowseFilter(kind, isFav, bFilter);
          if (ok) {
            matched.push(img);
            if (kind === 'bonus') stats.shownBonus++;
            else if (kind === 'prop') stats.shownProp++;
            else stats.shownStory++;
            if (isFav) stats.shownFavorite++;
          }
        }
        return {
          ...g,
          images: matched,
          totalCount: g.images.length,
          stats,
        };
      })
      .filter(g => g.images.length > 0);
  }
  if (!favSet.size) return [];
  return groups.value
    .map(g => ({
      ...g,
      name: isStudioGalleryFolder(g.folder)
        ? `绘台 · ${studioCategoryFromFolder(g.folder)}`
        : g.name,
      images: sortGalleryImages(
        g.images.filter(img => favSet.has(img.key)),
        order,
      ),
    }))
    .filter(g => g.images.length > 0);
});

function selectBrowseFilter(next: GalleryBrowseFilter): void {
  browseFilter.value = next;
  if (next === 'story' || next === 'bonus' || next === 'prop') {
    scanExpandedGroupsKinds();
  }
}

function pruneHiddenSelection(): void {
  if (!selected.value.size) return;
  const visibleKeys = new Set<string>();
  for (const g of tabGroups.value) {
    for (const img of g.images) visibleKeys.add(img.key);
  }
  let changed = false;
  const next = new Set<string>();
  for (const key of selected.value) {
    if (visibleKeys.has(key)) next.add(key);
    else changed = true;
  }
  if (changed) {
    selected.value = next;
    if (next.size <= 1) exportMenuOpen.value = false;
  }
}

function toggleManageKind(kind: GalleryMediaKind): void {
  manageFilter.value = {
    ...manageFilter.value,
    [kind]: !manageFilter.value[kind],
  };
  scanExpandedGroupsKinds();
  pruneHiddenSelection();
}

function toggleManageExcludeFavorite(): void {
  const cur = manageFilter.value.favoriteMode;
  manageFilter.value = {
    ...manageFilter.value,
    favoriteMode: cur === 'exclude' ? 'all' : cur === 'only' ? 'all' : 'exclude',
  };
  pruneHiddenSelection();
}

function resetStoryFilter(): void {
  if (selecting.value) {
    manageFilter.value = { story: true, bonus: true, prop: true, favoriteMode: 'all' };
    pruneHiddenSelection();
  } else {
    browseFilter.value = 'all';
  }
}

function showFavMark(key: string): boolean {
  return subTab.value !== 'favorites' && isFavoriteImage(key);
}

function showMediaKindMark(key: string): 'bonus' | 'prop' | null {
  if (subTab.value === 'studio') return null;
  const kind = imageKindOf(key);
  return kind === 'bonus' || kind === 'prop' ? kind : null;
}

const totalStudioCount = computed(() =>
  groups.value
    .filter(item => isStudioGalleryFolder(item.folder))
    .reduce((sum, g) => sum + g.images.length, 0),
);

const totalFavoriteCount = computed(() => {
  const favSet = favoriteKeySet.value;
  if (!favSet.size) return 0;
  return groups.value.reduce(
    (sum, g) => sum + g.images.filter(img => favSet.has(img.key)).length,
    0,
  );
});

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return tabGroups.value;
  return tabGroups.value.filter(group => group.name.toLowerCase().includes(q));
});

const totalImages = computed(() => tabGroups.value.reduce((n, g) => n + g.images.length, 0));

/* 默认折叠,仅记录手动展开的分组。旧 collapsed 列表不能反推哪些组是手动展开的。 */
const EXPANDED_KEY = 'bbi.ui.galleryExpanded.v1';

function loadExpanded(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

const expanded = ref<Set<string>>(loadExpanded());

/**
 * 已挂载过内容的分组。**只进不出**——收起不卸载,再展开时图还在,零请求。
 *
 * 折叠容器改为常驻后,若内容也无条件渲染,一进页就要挂满所有角色的图(默认全折叠),
 * 比卸载更糟;故用它兜底:没手动展开过的分组一张图都不渲染,展开后永久留在 DOM 里。
 */
const mounted = ref<Set<string>>(new Set(expanded.value));

function persistExpanded(next: Set<string>): void {
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
  } catch {
    /* localStorage 不可用时仅本次会话生效 */
  }
}

function toggleFold(folder: string): void {
  const open = !expanded.value.has(folder);
  // 首次展开时才挂内容;之后收起不再卸载。
  // 不必分两帧「先挂内容、下一帧再展开」——.gal-fold-wrap 自页面加载起就常驻且停在 0fr,
  // 过渡的起点值早已落定,同帧插入内容不影响它从 0fr 过渡到 1fr。
  if (open) {
    mounted.value = new Set(mounted.value).add(folder);
    scanGroupKinds(folder);
  }

  const next = new Set(expanded.value);
  if (open) next.add(folder);
  else next.delete(folder);
  expanded.value = next;
  persistExpanded(next);
}

/* 已显示数量仅在本次页面内保留,收起后再展开无需从第一批重来。 */
const visibleCounts = ref(new Map<string, number>());

/** 绘台图库同词折叠单元：单张直接展示，同分类下完全同词 ≥ 2 张合并为一格 + 角标张数。 */
interface GalleryGridCell {
  id: string;
  cover: GalleryImage;
  items: GalleryImage[];
  promptHash: string | null;
}

function buildGroupCells(group: GalleryGroup): GalleryGridCell[] {
  // 仅在「绘台」浏览态启用同词折叠；管理多选态自动平铺单图以便逐张勾选下载/删除
  if (subTab.value !== 'studio' || selecting.value) {
    return group.images.map(image => ({
      id: image.file,
      cover: image,
      items: [image],
      promptHash: null,
    }));
  }
  const byHash = new Map<string, GalleryGridCell>();
  const out: GalleryGridCell[] = [];
  for (const image of group.images) {
    const hash = parseStudioPromptHashFromFile(image.file);
    if (!hash) {
      out.push({ id: image.file, cover: image, items: [image], promptHash: null });
      continue;
    }
    const existing = byHash.get(hash);
    if (existing) {
      existing.items.push(image);
    } else {
      const cell: GalleryGridCell = {
        id: `cluster:${hash}`,
        cover: image,
        items: [image],
        promptHash: hash,
      };
      byHash.set(hash, cell);
      out.push(cell);
    }
  }
  return out;
}

function visibleCells(group: GalleryGroup): { shown: GalleryGridCell[]; total: number } {
  const all = buildGroupCells(group);
  const limit = visibleCounts.value.get(group.folder) ?? PREVIEW_COUNT;
  return { shown: all.slice(0, limit), total: all.length };
}

function showMore(group: GalleryGroup): void {
  const count = visibleCounts.value.get(group.folder) ?? PREVIEW_COUNT;
  const total = buildGroupCells(group).length;
  visibleCounts.value.set(group.folder, Math.min(count + PREVIEW_COUNT, total));
}

/* —— 绘台同词折叠组弹窗（复用同槽挑图/对比样式） —— */
const activeCluster = ref<{ folder: string; categoryName: string; promptHash: string } | null>(null);
const clusterPromptText = ref('');
const clusterDeleting = ref(false);

const activeClusterItems = computed<GalleryImage[]>(() => {
  const cur = activeCluster.value;
  if (!cur) return [];
  const grp = tabGroups.value.find(g => g.folder === cur.folder);
  if (!grp) return [];
  return grp.images.filter(img => parseStudioPromptHashFromFile(img.file) === cur.promptHash);
});

const clusterModalOpen = computed({
  get: () => !!activeCluster.value && activeClusterItems.value.length > 0,
  set: v => {
    if (!v) activeCluster.value = null;
  },
});

async function openStudioCluster(group: GalleryGroup, cell: GalleryGridCell): Promise<void> {
  if (!cell.promptHash || cell.items.length < 2) {
    await open(cell.cover, group);
    return;
  }
  activeCluster.value = {
    folder: group.folder,
    categoryName: group.name,
    promptHash: cell.promptHash,
  };
  clusterPromptText.value = '';
  const prompt = await resolvePromptForKey(cell.cover.key);
  if (activeCluster.value?.promptHash === cell.promptHash) {
    clusterPromptText.value = prompt;
  }
}

async function handleClusterDeleteKeys(keys: string[]): Promise<void> {
  if (!keys.length || clusterDeleting.value) return;
  clusterDeleting.value = true;
  try {
    const results = await mapLimit(keys, REQUEST_CONCURRENCY, async key => {
      try {
        await deleteImageFileOnly(key);
        return { key, ok: true };
      } catch (err) {
        console.warn('[柏宝绘] 删除绘台同词图失败', key, err);
        return { key, ok: false };
      }
    });
    const done = new Set(results.filter(r => r.ok).map(r => r.key));
    const failed = results.length - done.size;
    if (done.size) {
      markImagesMissing(done);
      groups.value = groups.value
        .map(g => ({ ...g, images: g.images.filter(img => !done.has(img.key)) }))
        .filter(g => g.images.length > 0);
      const nextSizes = new Map(sizes.value);
      done.forEach(k => nextSizes.delete(k));
      sizes.value = nextSizes;
    }
    if (failed) toastr.error(`${failed} 张删除失败，详情见控制台`, '图库');
    else if (done.size) toastr.success(`已清理 ${done.size} 张图片`, '图库');
    // 删到只剩 1 张（或全删光）时自动关闭同词挑图窗，图库网格里即刻退回普通单图
    if (activeClusterItems.value.length <= 1) {
      activeCluster.value = null;
    }
  } finally {
    clusterDeleting.value = false;
  }
}

/* —— 多选删除 —— */

/**
 * 选择模式。独立开关而非「长按进入」:图库的主用途是浏览,点图=放大必须是默认行为;
 * 选择态下点图改为勾选,两种语义靠这个开关明确分开,不让用户在放大和勾选之间猜。
 */
const selecting = ref(false);
/** 已勾选的图(归一化路径 key,跨分组唯一)。 */
const selected = ref(new Set<string>());
const deleting = ref(false);
const verifying = ref(false);

const selectedCount = computed(() => selected.value.size);

function toggleSelecting(): void {
  const entering = !selecting.value;
  if (entering) {
    if (subTab.value === 'all') {
      manageFilter.value = browseToManageFilter(browseFilter.value);
      scanExpandedGroupsKinds();
    }
    selecting.value = true;
    return;
  }
  selecting.value = false;
  // 退出管理态一律清空:留着选中项,下次进来会对着一批不记得为何选中的图按删除
  selected.value = new Set();
  exportMenuOpen.value = false;
}

function toggleSelected(image: GalleryImage): void {
  const next = new Set(selected.value);
  if (next.has(image.key)) next.delete(image.key);
  else next.add(image.key);
  selected.value = next;
}

/** 本组是否整组选中(空组不算)。 */
function groupAllSelected(group: GalleryGroup): boolean {
  return group.images.length > 0 && group.images.every(image => selected.value.has(image.key));
}

function someSelected(group: GalleryGroup): boolean {
  return !groupAllSelected(group) && group.images.some(image => selected.value.has(image.key));
}

/**
 * 整组全选/取消。**作用于整组而非当前可见的那批**——懒加载只是渲染策略,
 * 用户说「全选这个角色」指的是这个角色的全部图片,不该因为没往下翻而少选。
 */
function toggleGroup(group: GalleryGroup): void {
  const next = new Set(selected.value);
  if (groupAllSelected(group)) group.images.forEach(image => next.delete(image.key));
  else group.images.forEach(image => next.add(image.key));
  selected.value = next;
}

/** 点图:选择态勾选；绘台同词折叠组打开挑图对比弹窗；否则放大并携带本组全部图片队列。 */
function onCellClick(cell: GalleryGridCell, group: GalleryGroup): void {
  if (selecting.value) {
    toggleSelected(cell.cover);
    return;
  }
  if (cell.items.length >= 2 && cell.promptHash) {
    void openStudioCluster(group, cell);
    return;
  }
  void open(cell.cover, group);
}

/**
 * 删除选中的图。**只删文件,不碰聊天记录**(理由见文件顶部注释)。
 *
 * 删完做三件事:标记缺失(让本会话里已打开的楼层卡片立刻降级,不必等它自己 404)、
 * 就地从列表摘掉(不重新 load,免得把用户的展开态和已加载批次全重置)、清理体积缓存。
 */
async function deleteSelected(): Promise<void> {
  if (!selectedCount.value || deleting.value || verifying.value) return;
  let targets = groups.value
    .flatMap(group => group.images)
    .filter(image => selected.value.has(image.key));
  if (!targets.length) return;

  // 删前最后一道防误删核验铁闸：当用户开启了排除特典或排除道具卡、且待删名单里存在
  // 未展开老角色中尚未核验过侧写的存量老图时，先并发读一次侧写，自动保护漏网特典/道具卡。
  let protectedSkipped: { bonus: number; prop: number } | undefined;
  if (
    subTab.value === 'all' &&
    (!manageFilter.value.bonus || !manageFilter.value.prop)
  ) {
    const unresolved = targets.filter(
      img => !isKindResolved(img.key) && Boolean(sidecarPathFor(img.key)),
    );
    if (unresolved.length) {
      verifying.value = true;
      try {
        await scanImagesKinds(unresolved);
      } finally {
        verifying.value = false;
      }
    }
    const favSetNow = favoriteKeySet.value;
    const mFilter = manageFilter.value;
    let skippedBonus = 0;
    let skippedProp = 0;
    const keptTargets: GalleryImage[] = [];
    const removedKeys = new Set<string>();
    for (const img of targets) {
      const kind = imageKindOf(img.key);
      const isFav = favSetNow.has(img.key);
      if (!matchesManageFilter(kind, isFav, mFilter)) {
        if (kind === 'bonus') skippedBonus++;
        else if (kind === 'prop') skippedProp++;
        removedKeys.add(img.key);
      } else {
        keptTargets.push(img);
      }
    }
    if (removedKeys.size) {
      selected.value = new Set([...selected.value].filter(k => !removedKeys.has(k)));
      if (selected.value.size <= 1) exportMenuOpen.value = false;
      targets = keptTargets;
      if (skippedBonus > 0 || skippedProp > 0) {
        protectedSkipped = { bonus: skippedBonus, prop: skippedProp };
      }
    }
    if (!targets.length) {
      const labels: string[] = [];
      if (skippedBonus > 0) labels.push(`${skippedBonus} 张特典盲盒`);
      if (skippedProp > 0) labels.push(`${skippedProp} 张剧情道具卡`);
      toastr.info(
        labels.length
          ? `核验后均为受保护图片（${labels.join('、')}），已自动跳过，未执行删除`
          : '当前所选图片已被保护条件排除，未执行删除',
        '图库',
      );
      return;
    }
  }

  const favSet = favoriteKeySet.value;
  let favoriteCount = 0;
  let bonusCount = 0;
  let propCount = 0;
  for (const img of targets) {
    if (favSet.has(img.key)) favoriteCount++;
    const kind = imageKindOf(img.key);
    if (kind === 'bonus') bonusCount++;
    else if (kind === 'prop') propCount++;
  }

  const ok = await confirmDialog({
    title: `删除 ${targets.length} 张图片`,
    text: buildGalleryDeleteConfirmText({
      count: targets.length,
      favoriteCount,
      bonusCount,
      propCount,
      protectedSkipped,
    }),
    confirmText: '删除',
    tone: 'danger',
  });
  if (!ok) return;

  deleting.value = true;
  try {
    // 逐张容错:一张失败不该中断其余的(mapLimit 会 reject 整体,故在回调里自己接住)
    const results = await mapLimit(targets, REQUEST_CONCURRENCY, async image => {
      try {
        // 传 key 而非 src:src 是给 <img> 用的逐段编码路径,而删除接口要的是解码后的
        // 磁盘路径(ST /api/images/delete 直接 path.join,不做 decodeURIComponent)。
        // key 与 markImagesMissing / sizes 同一口径,中文目录名不会打偏到 404。
        await deleteImageFileOnly(image.key);
        return { key: image.key, ok: true };
      } catch (e) {
        console.warn('[柏宝绘] 删除图片失败', image.key, e);
        return { key: image.key, ok: false };
      }
    });

    const done = new Set(results.filter(r => r.ok).map(r => r.key));
    const failed = results.length - done.size;

    if (done.size) {
      // 已打开的楼层卡片据此立刻降级(key 本就是归一化路径,与 missingImages 同口径)
      markImagesMissing(done);
      // 就地摘除:不 load(),否则用户的展开态与已加载批次全被重置
      groups.value = groups.value
        .map(group => ({ ...group, images: group.images.filter(image => !done.has(image.key)) }))
        .filter(group => group.images.length > 0);
      const nextSizes = new Map(sizes.value);
      done.forEach(key => nextSizes.delete(key));
      sizes.value = nextSizes;
      const nextKinds = new Map(kindCache.value);
      let kindChanged = false;
      done.forEach(key => {
        if (nextKinds.delete(key)) kindChanged = true;
      });
      if (kindChanged) {
        kindCache.value = nextKinds;
        saveKindScanCache(nextKinds);
      }
    }

    selected.value = new Set([...selected.value].filter(key => !done.has(key)));
    if (!selected.value.size) selecting.value = false;

    if (failed) toastr.error(`${failed} 张删除失败，详情见控制台`, '柏宝绘');
    else toastr.success(`已删除 ${done.size} 张图片`, '柏宝绘');
  } finally {
    deleting.value = false;
  }
}

function unfavoriteSelected(): void {
  if (!selectedCount.value || deleting.value || exporting.value) return;
  const count = removeFavoriteImages(selected.value);
  selected.value = new Set();
  exportMenuOpen.value = false;
  selecting.value = false;
  if (count) toastr.success(`已取消收藏 ${count} 张图片`, '图库');
}

/** 管理态导出：1 张直接下原图；多张在操作条内展开轻量两选一（打包 ZIP / 逐张原图）。 */
const exporting = ref(false);
const exportProgress = ref('');
const exportMenuOpen = ref(false);

interface SelectedExportItem {
  groupName: string;
  image: GalleryImage;
}

function collectSelectedForExport(): SelectedExportItem[] {
  const out: SelectedExportItem[] = [];
  for (const group of tabGroups.value) {
    for (const image of group.images) {
      if (selected.value.has(image.key)) {
        out.push({ groupName: group.name, image });
      }
    }
  }
  return out;
}

function sanitizeZipSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_');
  return cleaned || fallback;
}

function onDownloadButtonClick(): void {
  if (!selectedCount.value || deleting.value || exporting.value) return;
  const picked = collectSelectedForExport();
  if (!picked.length) return;
  if (picked.length === 1) {
    saveImageFile(picked[0].image.src, picked[0].image.download);
    toastr.success('已开始下载原图', '图库');
    return;
  }
  exportMenuOpen.value = !exportMenuOpen.value;
}

async function exportSelectedAsZip(): Promise<void> {
  if (exporting.value || deleting.value) return;
  const picked = collectSelectedForExport();
  if (!picked.length) return;

  exportMenuOpen.value = false;
  exporting.value = true;
  exportProgress.value = `0/${picked.length}`;
  try {
    const entries: Record<string, Uint8Array> = {};
    const usedPaths = new Set<string>();
    const groupNames = new Set<string>();
    let done = 0;
    let failed = 0;

    await mapLimit(picked, REQUEST_CONCURRENCY, async ({ groupName, image }) => {
      try {
        const resp = await fetch(image.src);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const folder = sanitizeZipSegment(groupName, '未分组');
        groupNames.add(folder);
        const baseName = sanitizeZipSegment(image.download || image.file, 'image.png');
        let relPath = `${folder}/${baseName}`;
        if (usedPaths.has(relPath)) {
          const dot = baseName.lastIndexOf('.');
          const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
          const ext = dot > 0 ? baseName.slice(dot) : '';
          let n = 2;
          while (usedPaths.has(`${folder}/${stem}_${n}${ext}`)) n++;
          relPath = `${folder}/${stem}_${n}${ext}`;
        }
        usedPaths.add(relPath);
        entries[relPath] = bytes;
      } catch (err) {
        failed++;
        console.warn('[柏宝绘] 打包图库图片失败', image.key, err);
      } finally {
        done++;
        exportProgress.value = `${done}/${picked.length}`;
      }
    });

    const packedCount = usedPaths.size;
    if (!packedCount) {
      toastr.error('所选图片均读取失败，未能生成压缩包', '图库');
      return;
    }

    // PNG/JPG 本身已压缩，level:0 零压缩既保持同样体积，手机打包几十张也能秒出不卡内存
    const zipBytes = zipSync(entries, { level: 0 });
    const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const today = new Date().toISOString().slice(0, 10);
    const label =
      groupNames.size === 1
        ? [...groupNames][0]
        : subTab.value === 'favorites'
          ? '已收藏'
          : subTab.value === 'studio'
            ? '绘台'
            : '剧情';
    const zipName = `柏宝绘_${label}_${today}.zip`;
    const link = document.createElement('a');
    link.href = url;
    link.download = zipName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);

    if (failed) {
      toastr.warning(`已打包下载 ${packedCount} 张图片（${failed} 张读取失败已跳过）`, '图库');
    } else {
      toastr.success(`已打包下载 ${packedCount} 张图片（${zipName}）`, '图库');
    }
  } finally {
    exporting.value = false;
    exportProgress.value = '';
  }
}

async function exportSelectedAsFiles(): Promise<void> {
  if (exporting.value || deleting.value) return;
  const picked = collectSelectedForExport();
  if (!picked.length) return;

  exportMenuOpen.value = false;
  exporting.value = true;
  exportProgress.value = `0/${picked.length}`;
  try {
    for (let i = 0; i < picked.length; i++) {
      saveImageFile(picked[i].image.src, picked[i].image.download);
      exportProgress.value = `${i + 1}/${picked.length}`;
      if (i + 1 < picked.length) {
        await new Promise(resolve => setTimeout(resolve, 220));
      }
    }
    toastr.success(`已依次触发 ${picked.length} 张原图下载`, '图库');
  } finally {
    exporting.value = false;
    exportProgress.value = '';
  }
}

/**
 * 在图库大图灯箱中边滑边删废片：二次确认（topLayer 盖在灯箱之上）→ 删磁盘 + 标记缺失 + 原地摘除列表。
 * 返回 true 让灯箱直接顺滑切到下一张，无需关闭重开。
 */
async function deleteSingleFromLightbox(item: LightboxItem): Promise<boolean> {
  const key = normalizeImagePath(item.favoritePath || item.src);
  const kind = imageKindOf(key);
  const ok = await confirmDialog({
    title: '删除这张图片',
    text: buildGalleryDeleteConfirmText({
      count: 1,
      favoriteCount: isFavoriteImage(key) ? 1 : 0,
      bonusCount: kind === 'bonus' ? 1 : 0,
      propCount: kind === 'prop' ? 1 : 0,
      single: true,
    }),
    confirmText: '删除',
    tone: 'danger',
  });
  if (!ok) return false;
  try {
    await deleteImageFileOnly(key);
    markImagesMissing([key]);
    groups.value = groups.value
      .map(group => ({ ...group, images: group.images.filter(image => image.key !== key) }))
      .filter(group => group.images.length > 0);
    if (selected.value.has(key)) {
      const nextSel = new Set(selected.value);
      nextSel.delete(key);
      selected.value = nextSel;
    }
    if (sizes.value.has(key)) {
      const nextSizes = new Map(sizes.value);
      nextSizes.delete(key);
      sizes.value = nextSizes;
    }
    if (kindCache.value.has(key)) {
      const nextKinds = new Map(kindCache.value);
      nextKinds.delete(key);
      kindCache.value = nextKinds;
      saveKindScanCache(nextKinds);
    }
    toastr.success('已删除这张图片', '图库');
    return true;
  } catch (err) {
    console.warn('[柏宝绘] 灯箱删除图片失败', key, err);
    toastr.error('删除图片失败，详情见控制台', '图库');
    return false;
  }
}

/** 正在取侧写的那张图(点击后到灯箱打开之间,给个转圈别让人以为没点上)。 */
const pending = ref('');

async function resolvePromptForKey(key: string): Promise<string> {
  const cached = promptCache.value.get(key);
  if (cached !== undefined) return cached ?? '';
  const fetched = await fetchSidecarPrompt(key);
  // null 也要落缓存:记住「这张确实没有」,免得每次点/滑图都再打一轮 404
  promptCache.value = new Map(promptCache.value).set(key, fetched);
  return fetched ?? '';
}

/**
 * 点图:先备好当前图的提示词再开灯箱，同时传入本组全部图片队列供左右滑图 / 键盘方向键切换，
 * 切到尚未拉过侧写的图片时经 resolvePrompt 按需异步补拉。
 */
async function open(image: GalleryImage, group: GalleryGroup): Promise<void> {
  let prompt: string;
  if (promptCache.value.get(image.key) === undefined) {
    pending.value = image.key;
    try {
      prompt = await resolvePromptForKey(image.key);
    } finally {
      pending.value = '';
    }
  } else {
    prompt = promptCache.value.get(image.key) ?? '';
  }

  const items: LightboxItem[] = group.images.map(img => {
    const cached = promptCache.value.get(img.key);
    return {
      src: img.src,
      favoritePath: img.key,
      filename: img.download,
      ...(cached !== undefined ? { prompt: cached ?? '' } : {}),
    };
  });
  const initialIndex = Math.max(
    0,
    group.images.findIndex(img => img.key === image.key),
  );

  openLightbox({
    src: image.src,
    favoritePath: image.key,
    filename: image.download,
    prompt,
    items,
    initialIndex,
    resolvePrompt: item => resolvePromptForKey(item.favoritePath || item.src),
    onDeleteItem: item => deleteSingleFromLightbox(item),
  });
}
</script>

<template>
  <section class="bbi-page">
    <div class="bbi-page-head">
      <div class="gal-head-tabs">
        <button
          type="button"
          class="gal-subtab"
          :class="{ 'is-on': subTab === 'all' }"
          @click="switchSubTab('all')"
        >
          剧情
        </button>
        <button
          type="button"
          class="gal-subtab"
          :class="{ 'is-on': subTab === 'favorites' }"
          @click="switchSubTab('favorites')"
        >
          <Icon :name="subTab === 'favorites' ? 'star-fill' : 'star'" :size="14" class="gal-subtab-star" />
          已收藏
          <span v-if="totalFavoriteCount" class="gal-subtab-badge">{{ totalFavoriteCount }}</span>
        </button>
        <button
          type="button"
          class="gal-subtab"
          :class="{ 'is-on': subTab === 'studio' }"
          @click="switchSubTab('studio')"
        >
          <Icon name="studio" :size="14" />
          绘台
          <span v-if="totalStudioCount" class="gal-subtab-badge">{{ totalStudioCount }}</span>
        </button>
      </div>
      <button class="gal-icon-btn" type="button" title="重新读取" :disabled="loading" @click="load">
        <Icon name="refresh" />
      </button>
    </div>
    <hr class="bbi-rule" />

    <!-- 工具条:剧情搜角色名，绘台搜分类名 -->
    <div class="gal-toolbar">
      <input
        v-model="query"
        class="bbi-input gal-search"
        :placeholder="subTab === 'studio' ? '搜索绘台分类名' : '搜索角色名'"
      />
      <div class="bbi-segmented gal-sort-seg" role="tablist" aria-label="图库时间排序">
        <button
          class="bbi-seg"
          :class="{ 'is-on': sortOrder === 'newest' }"
          type="button"
          role="tab"
          :aria-selected="sortOrder === 'newest'"
          title="最新生成的图片排在前面"
          @click="sortOrder = 'newest'"
        >
          最新
        </button>
        <button
          class="bbi-seg"
          :class="{ 'is-on': sortOrder === 'oldest' }"
          type="button"
          role="tab"
          :aria-selected="sortOrder === 'oldest'"
          title="最早生成的图片排在前面，方便清理早期旧图"
          @click="sortOrder = 'oldest'"
        >
          最早
        </button>
      </div>
      <button
        v-if="subTab === 'studio'"
        class="bbi-btn bbi-btn-sm"
        type="button"
        title="新增或移除绘台图库分类"
        @click="studioNewCatDraft = ''; studioCatManageOpen = true"
      >
        <Icon name="tag" :size="13" />
        管理分类
      </button>
      <button
        class="bbi-btn bbi-btn-sm gal-select-toggle"
        :class="{ 'is-on': selecting }"
        type="button"
        :disabled="!hasAnyInCurrentTab"
        :title="selecting ? '退出管理' : '管理图片（按分组或挑选下载 / 删除）'"
        @click="toggleSelecting"
      >
        <Icon :name="selecting ? 'close' : 'checklist'" />
        {{ selecting ? '退出管理' : '管理' }}
      </button>
      <span class="gal-count">
        {{ tabGroups.length }} {{ subTab === 'studio' ? '个分类' : '位角色' }} · {{ totalImages }} 张<template v-if="totalSizeText && subTab === 'all'">
          · {{ totalSizeText }}<span v-if="measuring" class="gal-measuring">+</span>
        </template>
      </span>
    </div>

    <!-- 浏览态顶部单选分类栏（仅剧情主标签页显示，统一作用于下方全部角色分组） -->
    <div
      v-if="!selecting && subTab === 'all' && storyRawGroups.length"
      class="gal-filterbar"
      role="tablist"
      aria-label="图库分类筛选"
    >
      <button
        type="button"
        class="gal-fchip"
        :class="{ 'is-on': browseFilter === 'all' }"
        role="tab"
        :aria-selected="browseFilter === 'all'"
        @click="selectBrowseFilter('all')"
      >
        全部
        <span class="gal-fchip-num">{{ storyKindCounts.all }}</span>
      </button>
      <button
        type="button"
        class="gal-fchip"
        :class="{ 'is-on': browseFilter === 'story' }"
        role="tab"
        :aria-selected="browseFilter === 'story'"
        @click="selectBrowseFilter('story')"
      >
        剧情
        <span class="gal-fchip-num">{{ storyKindCounts.story }}</span>
      </button>
      <button
        type="button"
        class="gal-fchip"
        :class="{ 'is-on': browseFilter === 'bonus' }"
        role="tab"
        :aria-selected="browseFilter === 'bonus'"
        @click="selectBrowseFilter('bonus')"
      >
        <Icon name="gift" :size="11" class="gal-fchip-ico is-bonus" />
        特典
        <span class="gal-fchip-num">{{ storyKindCounts.bonus }}</span>
      </button>
      <button
        type="button"
        class="gal-fchip"
        :class="{ 'is-on': browseFilter === 'favorite' }"
        role="tab"
        :aria-selected="browseFilter === 'favorite'"
        @click="selectBrowseFilter('favorite')"
      >
        <Icon name="star-fill" :size="11" class="gal-fchip-ico is-fav" />
        收藏
        <span class="gal-fchip-num">{{ storyKindCounts.favorite }}</span>
      </button>
      <button
        type="button"
        class="gal-fchip"
        :class="{ 'is-on': browseFilter === 'prop' }"
        role="tab"
        :aria-selected="browseFilter === 'prop'"
        @click="selectBrowseFilter('prop')"
      >
        <Icon name="card-shell" :size="11" class="gal-fchip-ico is-prop" />
        道具卡
        <span class="gal-fchip-num">{{ storyKindCounts.prop }}</span>
      </button>
      <span v-if="kindScanning > 0" class="gal-scan-hint">识别中…</span>
    </div>

    <!-- 管理态操作条:紧跟工具条、sticky 吸顶。按角色整组勾选或逐张挑选后可一键导出或删除。 -->
    <div v-if="selecting" class="gal-actionbar">
      <div class="gal-actionbar-main">
        <span class="gal-actionbar-count">已选 {{ selectedCount }} 张</span>
        <button
          class="bbi-btn bbi-btn-sm gal-clear-sel-btn"
          type="button"
          title="取消当前已勾选的图片（不会删除图片）"
          :disabled="!selectedCount || deleting || verifying || exporting"
          @click="selected = new Set(); exportMenuOpen = false"
        >
          取消
        </button>
        <button
          v-if="subTab === 'favorites'"
          class="bbi-btn bbi-btn-sm"
          type="button"
          :disabled="!selectedCount || deleting || verifying || exporting"
          @click="unfavoriteSelected"
        >
          <Icon name="star" />
          取消收藏
        </button>
        <button
          class="bbi-btn bbi-btn-sm gal-download-btn"
          :class="{ 'is-on': exportMenuOpen }"
          type="button"
          :disabled="!selectedCount || deleting || verifying || exporting"
          :title="selectedCount === 1 ? '直接下载这张原图' : '导出所选图片（打包 ZIP 或逐张原图）'"
          @click="onDownloadButtonClick"
        >
          <Icon name="download" />
          {{ exporting ? `导出中 ${exportProgress}` : '下载' }}
        </button>
        <button
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          :disabled="!selectedCount || deleting || verifying || exporting"
          @click="deleteSelected"
        >
          <Icon name="trash" />
          {{ verifying ? '核验中…' : deleting ? '删除中…' : '删除' }}
        </button>
      </div>
      <!-- 管理态多选排除栏（仅剧情页）：统一作用于下方所勾选角色卡，所见即所得防误删 -->
      <div v-if="subTab === 'all'" class="gal-manage-filter" role="group" aria-label="管理态筛选与保护">
        <button
          type="button"
          class="gal-mchip"
          :class="{ 'is-on': manageFilter.story }"
          :aria-pressed="manageFilter.story"
          title="勾选以包含普通剧情图，取消勾选则隐藏保护"
          @click="toggleManageKind('story')"
        >
          <span class="gal-mchip-box"><Icon v-if="manageFilter.story" name="check" :size="9" /></span>
          剧情
          <span class="gal-fchip-num">{{ storyKindCounts.story }}</span>
        </button>
        <button
          type="button"
          class="gal-mchip"
          :class="{ 'is-on': manageFilter.bonus }"
          :aria-pressed="manageFilter.bonus"
          title="勾选以包含特典盲盒，取消勾选则隐藏保护"
          @click="toggleManageKind('bonus')"
        >
          <span class="gal-mchip-box"><Icon v-if="manageFilter.bonus" name="check" :size="9" /></span>
          <Icon name="gift" :size="11" class="gal-fchip-ico is-bonus" />
          特典
          <span class="gal-fchip-num">{{ storyKindCounts.bonus }}</span>
        </button>
        <button
          type="button"
          class="gal-mchip"
          :class="{ 'is-on': manageFilter.prop }"
          :aria-pressed="manageFilter.prop"
          title="勾选以包含剧情道具卡，取消勾选则隐藏保护"
          @click="toggleManageKind('prop')"
        >
          <span class="gal-mchip-box"><Icon v-if="manageFilter.prop" name="check" :size="9" /></span>
          <Icon name="card-shell" :size="11" class="gal-fchip-ico is-prop" />
          道具卡
          <span class="gal-fchip-num">{{ storyKindCounts.prop }}</span>
        </button>
        <span class="gal-mchip-sep" aria-hidden="true" />
        <button
          type="button"
          class="gal-mchip gal-mchip-fav"
          :class="{
            'is-protect': manageFilter.favoriteMode === 'exclude',
            'is-only': manageFilter.favoriteMode === 'only',
          }"
          :aria-pressed="manageFilter.favoriteMode !== 'all'"
          :title="
            manageFilter.favoriteMode === 'only'
              ? '当前仅显示已收藏图片，点击取消'
              : manageFilter.favoriteMode === 'exclude'
                ? '已隐藏保护所有带星标收藏的图片，点击取消保护'
                : '勾选以隐藏并保护所有已收藏图片（含被收藏的特典与道具卡）'
          "
          @click="toggleManageExcludeFavorite"
        >
          <span v-if="manageFilter.favoriteMode !== 'only'" class="gal-mchip-box">
            <Icon v-if="manageFilter.favoriteMode === 'exclude'" name="check" :size="9" />
          </span>
          <Icon name="star-fill" :size="11" class="gal-fchip-ico is-fav" />
          {{ manageFilter.favoriteMode === 'only' ? '仅已收藏' : '排除已收藏' }}
          <Icon v-if="manageFilter.favoriteMode === 'only'" name="close" :size="10" />
        </button>
        <span v-if="kindScanning > 0" class="gal-scan-hint">识别中…</span>
      </div>
      <div v-if="exportMenuOpen && selectedCount > 1" class="gal-export-strip">
        <button
          class="bbi-btn bbi-btn-sm bbi-btn-primary"
          type="button"
          :disabled="exporting"
          @click="exportSelectedAsZip"
        >
          <Icon name="download" />
          打包 ZIP（推荐）
        </button>
        <button
          class="bbi-btn bbi-btn-sm"
          type="button"
          :disabled="exporting"
          @click="exportSelectedAsFiles"
        >
          逐张下载原图
        </button>
        <span class="gal-export-hint">按角色分文件夹打包；多张原图在手机端可能被浏览器拦截</span>
      </div>
    </div>

    <p v-if="partialFailed" class="gal-warn">
      有 {{ partialFailed }} 个角色目录读取失败，未在下方列出（详情见控制台）。
    </p>

    <!-- 读取中 / 出错 / 空 / 列表 -->
    <div v-if="loading && !groups.length" class="gal-state">
      <Icon name="refresh" :size="26" class="gal-spin" />
      <p class="gal-state-title">正在读取图库…</p>
    </div>

    <div v-else-if="error" class="gal-state">
      <Icon name="gallery" :size="34" />
      <p class="gal-state-title">读取失败</p>
      <p class="gal-state-hint">{{ error }}</p>
      <button class="bbi-btn bbi-btn-sm" type="button" @click="load"><Icon name="refresh" /> 重试</button>
    </div>

    <div v-else-if="!hasAnyInCurrentTab" class="gal-state">
      <Icon :name="subTab === 'favorites' ? 'star' : subTab === 'studio' ? 'studio' : 'gallery'" :size="34" />
      <p class="gal-state-title">
        {{ subTab === 'favorites' ? '还没有收藏的图片' : subTab === 'studio' ? '还没有存入绘台的图片' : '还没有图片' }}
      </p>
      <p class="gal-state-hint">
        {{
          subTab === 'favorites'
            ? '在聊天正文图片的操作菜单、绘台画布或点开大图后点击星标，即可按分组收藏到这里（仅存索引，不占额外空间）。'
            : subTab === 'studio'
              ? '在「绘台」生成或精修图片后，点击画布下方「存图库」即可归档到这里。'
              : '在聊天里生成图片后，会按角色自动归类到这里。'
        }}
      </p>
    </div>

    <div v-else-if="!tabGroups.length && hasStoryFilterActive" class="gal-state gal-state-compact">
      <p class="gal-state-title">当前筛选条件下没有图片</p>
      <p class="gal-state-hint">可调整上方筛选或保护选项，也可点下方按钮立即恢复显示全部图片。</p>
      <button class="bbi-btn bbi-btn-sm" type="button" @click="resetStoryFilter">恢复显示全部</button>
    </div>

    <p v-else-if="!filtered.length" class="gal-state-inline">没有匹配「{{ query }}」的角色。</p>

    <div v-else class="gal-groups">
      <section
        v-for="group in filtered"
        :key="group.folder"
        class="gal-group"
        :class="{ 'is-collapsed': !expanded.has(group.folder) }"
      >
        <!-- 标题行是「一个容器 + 内部若干独立控件」而非单个大按钮:选择态要在这一行里
             放整组全选的复选框,而 <button> 里不能嵌 <button>/<input>(HTML 非法且
             点击会双触发)。故折叠触发器单独是一颗按钮,复选框与它并排。 -->
        <div class="gal-fold-head">
          <label v-if="selecting" class="gal-group-check" :title="`全选${group.name}`">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="groupAllSelected(group)"
              :indeterminate="someSelected(group)"
              :aria-label="`全选${group.name}`"
              @change="toggleGroup(group)"
            />
          </label>
          <button
            class="gal-fold-trigger"
            type="button"
            :aria-expanded="expanded.has(group.folder)"
            :title="expanded.has(group.folder) ? `收起${group.name}` : `展开${group.name}`"
            @click="toggleFold(group.folder)"
          >
            <Icon name="chevron" class="gal-caret" :class="{ 'is-collapsed': !expanded.has(group.folder) }" />
            <div class="gal-fold-main">
              <div class="gal-fold-title-row">
                <span class="gal-name">{{ group.name }}</span>
                <span class="gal-badge">{{
                  group.totalCount !== undefined && group.totalCount !== group.images.length
                    ? `${group.images.length} / ${group.totalCount}`
                    : group.images.length
                }}</span>
                <span v-if="groupSizeText(group)" class="gal-size">{{ groupSizeText(group) }}</span>
              </div>
              <!-- 每张角色卡的分类型张数明细：折叠着也能一眼看出本卡剧情/特典/收藏/道具卡各有多少张 -->
              <div v-if="subTab === 'all' && group.stats" class="gal-group-stats">
                <template v-if="!selecting">
                  <span
                    v-if="group.stats.totalStory > 0"
                    class="gal-gstat"
                    :class="{ 'is-hit': browseFilter === 'story' }"
                  >
                    剧情 {{ group.stats.totalStory }}
                  </span>
                  <span
                    v-if="group.stats.totalBonus > 0"
                    class="gal-gstat"
                    :class="{ 'is-hit': browseFilter === 'bonus' }"
                  >
                    <Icon name="gift" :size="10" class="gal-fchip-ico is-bonus" />
                    特典 {{ group.stats.totalBonus }}
                  </span>
                  <span
                    v-if="group.stats.totalFavorite > 0"
                    class="gal-gstat"
                    :class="{ 'is-hit': browseFilter === 'favorite' }"
                  >
                    <Icon name="star-fill" :size="10" class="gal-fchip-ico is-fav" />
                    收藏 {{ group.stats.totalFavorite }}
                  </span>
                  <span
                    v-if="group.stats.totalProp > 0"
                    class="gal-gstat"
                    :class="{ 'is-hit': browseFilter === 'prop' }"
                  >
                    <Icon name="card-shell" :size="10" class="gal-fchip-ico is-prop" />
                    道具卡 {{ group.stats.totalProp }}
                  </span>
                </template>
                <template v-else>
                  <span v-if="group.stats.shownStory > 0" class="gal-gstat is-hit">
                    剧情 {{ group.stats.shownStory }}
                  </span>
                  <span v-if="group.stats.shownBonus > 0" class="gal-gstat is-hit">
                    <Icon name="gift" :size="10" class="gal-fchip-ico is-bonus" />
                    特典 {{ group.stats.shownBonus }}
                  </span>
                  <span v-if="group.stats.shownProp > 0" class="gal-gstat is-hit">
                    <Icon name="card-shell" :size="10" class="gal-fchip-ico is-prop" />
                    道具卡 {{ group.stats.shownProp }}
                  </span>
                  <span
                    v-if="manageFilter.favoriteMode === 'only' && group.stats.shownFavorite > 0"
                    class="gal-gstat is-hit"
                  >
                    <Icon name="star-fill" :size="10" class="gal-fchip-ico is-fav" />
                    仅收藏 {{ group.stats.shownFavorite }}
                  </span>
                  <span
                    v-else-if="manageFilter.favoriteMode === 'all' && group.stats.shownFavorite > 0"
                    class="gal-gstat"
                  >
                    <Icon name="star-fill" :size="10" class="gal-fchip-ico is-fav" />
                    含收藏 {{ group.stats.shownFavorite }}
                  </span>
                  <span
                    v-if="group.totalCount !== undefined && group.totalCount > group.images.length"
                    class="gal-gstat is-protected"
                  >
                    已保 {{ group.totalCount - group.images.length }}
                  </span>
                </template>
              </div>
            </div>
          </button>
        </div>

        <!-- 折叠容器常驻 DOM(grid 1fr→0fr 只把高度归零),<img> 不卸载:
             /user/images 静态路由 sendFile 不带 maxAge,默认 Cache-Control: max-age=0,
             重挂一次就是一张图一个条件请求(Firefox 更是 no-store,整份重下)。
             公网连 ST 时这些往返全压在延迟上,收起再展开会白屏一拍。同 floor/card.css。 -->
        <div class="gal-fold-wrap" :class="{ 'is-collapsed': !expanded.has(group.folder) }">
          <div class="gal-fold-inner">
            <div v-if="mounted.has(group.folder)" class="gal-fold-body">
              <ul class="gal-grid">
                <li v-for="cell in visibleCells(group).shown" :key="cell.id" class="gal-cell">
                  <button
                    class="gal-thumb"
                    :class="{
                      'is-busy': pending === cell.cover.key,
                      'is-selectable': selecting,
                      'is-selected': selecting && selected.has(cell.cover.key),
                      'is-stacked': !selecting && cell.items.length >= 2,
                    }"
                    type="button"
                    :title="
                      selecting
                        ? cell.cover.file
                        : cell.items.length >= 2
                          ? `同词共 ${cell.items.length} 张，点击挑图对比`
                          : `放大 ${cell.cover.file}`
                    "
                    :aria-pressed="selecting ? selected.has(cell.cover.key) : undefined"
                    @click="onCellClick(cell, group)"
                  >
                    <img class="gal-img" :src="cell.cover.src" :alt="`${group.name} 的生成图`" loading="lazy" />
                    <span
                      v-if="!selecting && cell.items.length >= 2"
                      class="gal-stack-badge"
                      :aria-label="`同词共 ${cell.items.length} 张`"
                    >
                      <Icon name="columns" :size="10" />
                      {{ cell.items.length }}
                    </span>
                    <span
                      v-if="showFavMark(cell.cover.key) || showMediaKindMark(cell.cover.key)"
                      class="gal-corner-marks"
                      aria-hidden="true"
                    >
                      <span
                        v-if="showFavMark(cell.cover.key)"
                        class="gal-corner-mark is-fav"
                        title="已收藏"
                      >
                        <Icon name="star-fill" :size="9" />
                      </span>
                      <span
                        v-if="showMediaKindMark(cell.cover.key) === 'bonus'"
                        class="gal-corner-mark is-bonus"
                        title="画集特典盲盒"
                      >
                        <Icon name="gift" :size="9" />
                      </span>
                      <span
                        v-else-if="showMediaKindMark(cell.cover.key) === 'prop'"
                        class="gal-corner-mark is-prop"
                        title="剧情道具卡"
                      >
                        <Icon name="card-shell" :size="9" />
                      </span>
                    </span>
                    <!-- 勾选角标:只在选择态出现,选中时填充主色 -->
                    <span v-if="selecting" class="gal-check" aria-hidden="true">
                      <Icon v-if="selected.has(cell.cover.key)" name="check" :size="13" />
                    </span>
                  </button>
                </li>
              </ul>
              <button
                v-if="visibleCells(group).total > visibleCells(group).shown.length"
                class="bbi-btn bbi-btn-sm gal-more"
                type="button"
                @click="showMore(group)"
              >
                <Icon name="plus" />
                再显示 {{ Math.min(PREVIEW_COUNT, visibleCells(group).total - visibleCells(group).shown.length) }} 项
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <StudioClusterModal
      v-model:open="clusterModalOpen"
      :category-name="activeCluster?.categoryName ?? '绘台'"
      :items="activeClusterItems"
      :prompt-text="clusterPromptText"
      :busy="clusterDeleting"
      @delete-keys="handleClusterDeleteKeys"
    />

    <ModalMask :open="studioCatManageOpen" @close="studioCatManageOpen = false">
      <div class="bbi-modal gal-cat-modal" role="dialog" aria-modal="true" aria-label="绘台图库分类管理">
        <div class="bbi-modal-head">
          <h3 class="bbi-modal-title">绘台图库分类管理</h3>
          <button class="bbi-icon-mini" type="button" aria-label="关闭" @click="studioCatManageOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <div class="gal-cat-add-row">
          <input
            v-model="studioNewCatDraft"
            class="bbi-input gal-cat-input"
            placeholder="输入新分类名（如：圣诞壁纸 / 立绘）"
            maxlength="32"
            @keydown.enter.prevent="handleGalleryAddStudioCat"
          />
          <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="handleGalleryAddStudioCat">
            <Icon name="plus" :size="12" /> 添加
          </button>
        </div>
        <div class="gal-cat-list">
          <div class="gal-cat-row">
            <Icon name="tag" :size="13" />
            <span class="gal-cat-name">{{ STUDIO_UNCLASSIFIED_LABEL }}</span>
            <span class="gal-badge">默认</span>
          </div>
          <div v-for="cat in allStudioCategoryNames" :key="cat" class="gal-cat-row">
            <Icon name="tag" :size="13" />
            <span class="gal-cat-name">{{ cat }}</span>
            <button
              class="bbi-icon-mini"
              type="button"
              title="从分类列表移除"
              @click="handleGalleryRemoveStudioCat(cat)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>
        </div>
        <p class="gal-cat-tip">
          绘台未选择分类时默认存入「未分类」；移除分类仅移出快捷列表，不会删除已存入图库的图片。
        </p>
      </div>
    </ModalMask>
  </section>
</template>

<style scoped>
/* —— 题首副标签页切换（图库 / 已收藏） —— */
.gal-head-tabs {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.gal-subtab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border: 1px solid transparent;
  border-radius: var(--bbi-radius-pill);
  background: transparent;
  color: var(--bbi-ink-muted);
  font-family: var(--bbi-font-sans);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease);
}
.gal-subtab:hover {
  color: var(--bbi-ink);
  background: var(--bbi-surface-2);
}
.gal-subtab.is-on {
  color: var(--bbi-ink);
  background: var(--bbi-surface);
  border-color: var(--bbi-line-strong);
}
.gal-subtab-star {
  color: #e6ad2b;
}
.gal-subtab-badge {
  padding: 0 6px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
/* 左上角迷你身份角标（最多 2 枚：收藏星标 + 特典礼盒或道具小卡），极小不遮画面、不跨屏 */
.gal-corner-marks {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: calc(100% - 28px);
  pointer-events: none;
}
.gal-corner-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: oklch(0 0 0 / 0.56);
  line-height: 1;
}
.gal-corner-mark.is-fav {
  color: #f6c453;
}
.gal-corner-mark.is-bonus {
  color: #f4a8d8;
}
.gal-corner-mark.is-prop {
  color: #7dd3fc;
}

/* —— 浏览态顶部单选分类条 & 管理态多选排除条 —— */
.gal-filterbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: -4px 0 12px;
}
.gal-fchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
  font-family: var(--bbi-font-sans);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease);
}
.gal-fchip:hover {
  color: var(--bbi-ink);
  border-color: var(--bbi-line-strong);
  background: var(--bbi-surface-2);
}
.gal-fchip.is-on {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  font-weight: 600;
}
.gal-fchip-num {
  font-family: var(--bbi-font-mono);
  font-size: 10.5px;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}
.gal-fchip-ico.is-fav {
  color: #e6ad2b;
}
.gal-fchip-ico.is-bonus {
  color: #d97cb8;
}
.gal-fchip-ico.is-prop {
  color: #3898c8;
}
.gal-scan-hint {
  font-size: 11px;
  color: var(--bbi-ink-muted);
  margin-left: 2px;
}

.gal-manage-filter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px dashed var(--bbi-line);
}
.gal-mchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-muted);
  font-family: var(--bbi-font-sans);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.45;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease),
    border-color var(--bbi-dur) var(--bbi-ease);
}
.gal-mchip:hover {
  border-color: var(--bbi-line-strong);
  color: var(--bbi-ink);
}
.gal-mchip.is-on {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-ink);
  font-weight: 600;
}
.gal-mchip.is-protect {
  border-color: #d8a229;
  background: color-mix(in srgb, #f6c453 16%, var(--bbi-surface));
  color: var(--bbi-ink);
  font-weight: 600;
}
.gal-mchip.is-only {
  border-color: #d8a229;
  background: color-mix(in srgb, #f6c453 20%, var(--bbi-surface));
  color: var(--bbi-ink);
  font-weight: 600;
}
.gal-mchip-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: 3px;
  background: var(--bbi-surface);
  color: #fff;
  flex: 0 0 auto;
}
.gal-mchip.is-on .gal-mchip-box {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent);
}
.gal-mchip.is-protect .gal-mchip-box {
  border-color: #d8a229;
  background: #d8a229;
}
.gal-mchip-sep {
  width: 1px;
  height: 14px;
  background: var(--bbi-line-strong);
  margin: 0 1px;
  flex: 0 0 auto;
}
.gal-state-compact {
  padding: 46px 16px;
}

/* —— 题首右侧刷新 —— */
.gal-icon-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-muted);
  cursor: pointer;
  transition:
    color 0.15s,
    background 0.15s;
}
.gal-icon-btn:hover:not(:disabled) {
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
}
.gal-icon-btn:disabled {
  cursor: default;
  opacity: 0.5;
}

/* —— 工具条 —— */
.gal-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.gal-sort-seg {
  flex: 0 0 auto;
  height: 32px;
}
.gal-search {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
}
.gal-count {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
/* 体积还在量:总计后跟一个「+」示意「至少这么多,还在加」。
   不用转圈——工具条里多一个动效太吵,而这个加号静态也读得懂。 */
.gal-measuring {
  margin-left: 1px;
  opacity: 0.6;
}

/* 选择模式开关。开启时用主色实心,与「正在选」的状态对齐。 */
.gal-select-toggle {
  flex: 0 0 auto;
}
.gal-select-toggle.is-on {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
}

.gal-warn {
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-warning-soft);
  color: var(--bbi-warning);
  font-size: 12px;
}

/* —— 空/错/载入态 —— */
.gal-state {
  display: grid;
  place-items: center;
  gap: 10px;
  padding: 80px 20px;
  color: var(--bbi-ink-soft);
  text-align: center;
}
.gal-state-title {
  margin: 0;
  font-size: 15px;
  color: var(--bbi-ink);
}
.gal-state-hint {
  margin: 0;
  max-width: 34em;
  font-size: 12.5px;
  word-break: break-word;
}
.gal-state-inline {
  margin: 0;
  padding: 40px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--bbi-ink-muted);
}
.gal-spin {
  animation: gal-rotate 0.9s linear infinite;
  color: var(--bbi-accent);
}
@keyframes gal-rotate {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .gal-spin {
    animation: none;
  }
}

/* —— 分组 —— */
/* —— 分组卡片 ——
   与设置页 .bbi-sections 同款节奏(gap 12px):每组一张有边框的卡,
   收起时仍是一条实体标题栏,不会塌成一行浮字。
   与角色页共用「无框折叠头」语汇的差别在于:那边组内是灰白表单,
   这边是彩色缩略图,不给围合就镇不住。 */
.gal-groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gal-group {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  /* 刻意不写 gap:.gal-fold-wrap 收成 0fr 后 gap 仍然占位,
     加了边框就会在卡片底部露出一条死白。间距一律由各自的 padding 给。 */
}

/* 标题行整体可点:左箭头 + 角色名 + 张数(与角色管理页同款折叠语汇)。
   卡片化之后头部自带 padding 并撑满圆角,hover 有底色反馈。
   选择态下这一行还要放整组全选的复选框,故外层是普通 div、折叠触发器是内部那颗按钮
   (<button> 里嵌 <input type=checkbox> 是非法嵌套,点击会双触发)。 */
.gal-fold-head {
  display: flex;
  align-items: center;
  /* 圆角与 hover 底色仍由本层给:它才是撑满卡片宽度的那一层 */
  border-radius: var(--bbi-radius) var(--bbi-radius) 0 0;
  transition: background var(--bbi-dur) var(--bbi-ease);
}
.gal-fold-head:hover {
  background: var(--bbi-surface-2);
}
/* 折叠触发器:占满标题行剩余宽度,自己不画背景(底色在父层,连复选框一起变) */
.gal-fold-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 10px 14px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font-family: var(--bbi-font-sans);
  text-align: left;
  cursor: pointer;
}
.gal-fold-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
}
.gal-fold-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gal-group-stats {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
}
.gal-gstat {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.gal-gstat.is-hit {
  color: var(--bbi-ink);
  font-weight: 600;
}
.gal-gstat.is-protected {
  color: var(--bbi-ink-muted);
  opacity: 0.78;
}
.gal-fold-trigger:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
}
/* 复选框在最左侧,与触发器共享这一行的 hover 底色;
   padding 只给左右,高度靠标题行自身撑开,免得比触发器矮一截。
   尺寸/配色一律由全局 .bbi-checkbox 给,这里只清 margin——
   粉彩主题把 .bbi-checkbox 改成了自绘(背景勾 14px 居中),自己再改小会把勾挤到边上。 */
.gal-group-check {
  display: inline-flex;
  align-items: center;
  align-self: stretch;
  flex: 0 0 auto;
  padding: 0 2px 0 12px;
  cursor: pointer;
}
.gal-group-check .bbi-checkbox {
  margin: 0;
}
/* 有复选框时触发器的左 padding 收窄,免得箭头被推得太靠右 */
.gal-group-check + .gal-fold-trigger {
  padding-left: 8px;
}
/* 圆角只在两端瞬时切换,不参与过渡:收起中途的「下两角正在变圆」会让 .gal-fold-body
   那条满宽 border-top 的线头戳出圆角外(hover 有底色时尤其明显)。
   展开时立刻恢复直角(0s 无延迟),收起时等高度收完再变圆(0s + --bbi-dur 延迟)。 */
.gal-group.is-collapsed > .gal-fold-head {
  border-radius: var(--bbi-radius);
  transition:
    background var(--bbi-dur) var(--bbi-ease),
    border-radius 0s var(--bbi-dur);
}
.gal-caret {
  flex: 0 0 auto;
  color: var(--bbi-ink-muted);
  transition:
    transform var(--bbi-dur) var(--bbi-ease),
    color 0.15s;
}
.gal-caret.is-collapsed {
  transform: rotate(-90deg);
}
.gal-fold-trigger:hover .gal-caret,
.gal-fold-trigger:focus-visible .gal-caret {
  color: var(--bbi-accent);
}
.gal-name {
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--bbi-ink);
  word-break: break-word;
}
.gal-badge {
  flex: 0 0 auto;
  padding: 2px 9px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
}
/* 体积:跟在张数角标右边,不给底色——它是附注不是标签,压过角色名就喧宾夺主了。
   margin-left:auto 把它推到行尾,与右侧留白对齐。 */
.gal-size {
  flex: 0 0 auto;
  margin-left: auto;
  padding-left: 8px;
  color: var(--bbi-ink-muted);
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gal-fold-wrap {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows var(--bbi-dur) var(--bbi-ease);
}
.gal-fold-wrap.is-collapsed {
  grid-template-rows: 0fr;
}
@media (prefers-reduced-motion: reduce) {
  .gal-fold-wrap {
    transition: none;
  }
}
.gal-fold-inner {
  min-height: 0;
  overflow: hidden;
}
/* padding 与分隔线都放这一层:它是 inner 的子级,收起时随 0fr 一并被裁掉,
   不会像挂在 inner 上那样留下一截撑开的残高(同 Collapsible.vue)。
   左 padding 12px + .gal-grid 自身 2px = 14px,正好与标题栏箭头左缘对齐。 */
.gal-fold-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-top: 1px solid var(--bbi-line);
}

/* —— 缩略图网格 —— */
.gal-grid {
  list-style: none;
  margin: 0;
  padding: 2px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  gap: 8px;
}
.gal-cell {
  min-width: 0;
}
.gal-thumb {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  cursor: zoom-in;
  overflow: hidden;
  transition:
    border-color var(--bbi-dur) var(--bbi-ease),
    box-shadow var(--bbi-dur) var(--bbi-ease),
    transform var(--bbi-dur) var(--bbi-ease);
}
.gal-thumb.is-stacked {
  cursor: pointer;
  box-shadow: 0 2px 0 -1px var(--bbi-surface), 0 4px 0 -2px var(--bbi-line-strong);
}
.gal-stack-badge {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: var(--bbi-radius-pill);
  background: rgba(18, 20, 26, 0.76);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  pointer-events: none;
}
.gal-thumb:hover {
  border-color: var(--bbi-accent);
  box-shadow: 0 8px 20px -12px var(--bbi-overlay);
  transform: translateY(-1px);
}
.gal-thumb:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 2px;
}
/* 取侧写提示词的那一小会儿:降透明度示意「在忙」,不改布局免得网格抖动 */
.gal-thumb.is-busy {
  opacity: 0.55;
  cursor: progress;
}
/* 选择态:光标改指针(点击不再是放大),选中时主色描边 + 轻微内缩示意「被拿起」 */
.gal-thumb.is-selectable {
  cursor: pointer;
  position: relative;
}
.gal-thumb.is-selected {
  border-color: var(--bbi-accent);
  box-shadow: 0 0 0 2px var(--bbi-accent) inset;
}
.gal-thumb.is-selected .gal-img {
  opacity: 0.72;
}
/* 勾选角标:右上角圆形。未选中时是半透明底的空圈(提示「这里可以点选」),
   选中后填主色显白勾。 */
.gal-check {
  position: absolute;
  top: 5px;
  right: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  border: 1.5px solid var(--bbi-surface);
  border-radius: 50%;
  background: var(--bbi-overlay);
  color: #fff;
}
.gal-thumb.is-selected .gal-check {
  background: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
/* 固定 3:4 竖构图:生图多为竖版,统一比例让整格网格对齐,溢出由 cover 裁切 */
.gal-img {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  object-fit: cover;
}

.gal-more {
  align-self: center;
}

/* —— 选择态操作条 ——
   紧跟工具条 + sticky 吸顶:呼出它的「选择」钮就在上一行,一按就看见;
   往下翻多久它都还在,不用滚回顶部才能删。
   top 给 calc(-1 * pad):滚动容器是 .bbi-body,它有 --bbi-page-pad 的内边距,
   滚动视口顶边落在内边距处;top:0 会让操作条停在内边距下沿、上方露出一条缝
   让缩略图从那里滚过去。抵消掉内边距才贴齐真实顶边(同 base.css 的 .bbi-modal-head)。 */
.gal-actionbar {
  position: sticky;
  top: calc(-1 * var(--bbi-page-pad));
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  /* 不透明底:下面是缩略图网格,半透明会把图透上来,数字读不清 */
  background: var(--bbi-surface);
  box-shadow: 0 6px 18px -14px var(--bbi-overlay);
}
.gal-actionbar-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.gal-download-btn.is-on {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
}
.gal-export-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--bbi-line);
}
.gal-export-hint {
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}
.gal-actionbar-count {
  flex: 1 1 auto;
  font-size: 12.5px;
  color: var(--bbi-ink-soft);
  font-variant-numeric: tabular-nums;
}
/* .bbi-btn-danger 只声明在 ConfirmDialog 的 scoped 块里(base.css 没有),
   本组件要用就得把 base 与 hover 两条整份复制过来——只补 hover 的话平时是默认墨色、
   鼠标一过才变红,静态截图完全看不出问题。 */
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover:not(:disabled) {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

@media (max-width: 640px) {
  .gal-grid {
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  }
  .gal-name {
    font-size: 13px;
  }
  .gal-corner-mark {
    width: 15px;
    height: 15px;
  }
  .gal-fchip,
  .gal-mchip {
    font-size: 11px;
    padding: 2.5px 7px;
  }
}

.gal-cat-modal {
  width: min(400px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gal-cat-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.gal-cat-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 9px;
}
.gal-cat-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 44dvh;
  overflow-y: auto;
}
.gal-cat-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  font-size: 13px;
  color: var(--bbi-ink);
}
.gal-cat-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gal-cat-tip {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  line-height: 1.5;
}
</style>
