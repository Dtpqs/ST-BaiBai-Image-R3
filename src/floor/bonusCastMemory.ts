import { ref } from 'vue';
import type {
  BonusCastMember,
  BonusCastMode,
  BonusManualCastPick,
  BonusManualDrawPick,
} from '@/autoTag/bonusPresets';
import type { STContext } from '@/st/context';

const STORAGE_KEY = 'bbi_bonus_cast_memory_v1';
/** 楼层手动开盒专属独立记忆键：只保存手动开盒自用设置，绝不反写覆盖全局设置页名单与自动逻辑。 */
const MANUAL_DRAW_STORAGE_KEY = 'bbi_bonus_manual_draw_cast_v1';
const MAX_CHATS = 60;

/** 响应式版本号：设置页更新当前聊天的全局手动勾选白名单时触发刷新。 */
export const bonusCastVersion = ref(0);

export interface BonusCastMemoryEntry {
  selectedNames: string[];
  customCast: BonusCastMember[];
  /** 用户明确清空全员留空提交时记为 true，下次打开仍保持留空而不回退自动勾选 */
  explicitEmpty?: boolean;
  updatedAt: number;
}

export interface ManualBonusDrawCastEntry extends BonusCastMemoryEntry {
  /** 手动开盒弹窗内独立保留的出镜方式（含所选随机出镜 ai_pick，绝不覆盖全局设置） */
  castPickMode: BonusManualDrawPick;
}

/** 统一计算当前聊天的盲盒选人记忆键（设置页、手动开盒弹窗、自动同轮/单独轮共用同一口径）。 */
export function resolveBonusChatKey(
  ctx: Pick<STContext, 'getCurrentChatId' | 'groupId' | 'characterId'> | null | undefined,
): string {
  if (!ctx) return 'default';
  const rawChatId = ctx.getCurrentChatId?.();
  return (
    (typeof rawChatId === 'string' && rawChatId.trim()) ||
    (ctx.groupId
      ? `group:${ctx.groupId}`
      : ctx.characterId !== undefined && ctx.characterId !== ''
        ? `char:${String(ctx.characterId)}`
        : 'default')
  );
}

function matchesCharName(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  return Boolean(na && nb && na === nb);
}

type MemoryStore = Record<string, BonusCastMemoryEntry>;
type ManualDrawStore = Record<string, ManualBonusDrawCastEntry>;

/** 当宿主禁用 localStorage 或在无 DOM 环境运行时的会话级内存兜底 */
let memoryFallback: MemoryStore = {};
let manualDrawMemoryFallback: ManualDrawStore = {};

function normalizeManualDrawPickMode(
  v: unknown,
  fallback: BonusManualDrawPick = 'all',
): BonusManualDrawPick {
  return v === 'all' ||
    v === 'ai_pick' ||
    v === 'random_1_2' ||
    v === 'random_1' ||
    v === 'random_2'
    ? v
    : fallback;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'
      ? localStorage
      : null;
  } catch {
    return null;
  }
}

function readStore(): MemoryStore {
  const storage = getStorage();
  if (!storage) return { ...memoryFallback };
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { ...memoryFallback };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...memoryFallback };
    return parsed as MemoryStore;
  } catch {
    return { ...memoryFallback };
  }
}

function writeStore(store: MemoryStore): void {
  let finalStore = store;
  const entries = Object.entries(store);
  if (entries.length > MAX_CHATS) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    const trimmed: MemoryStore = {};
    for (const [k, v] of entries.slice(0, MAX_CHATS)) trimmed[k] = v;
    finalStore = trimmed;
  }
  memoryFallback = { ...finalStore };
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(finalStore));
  } catch {
    /* 静默忽略存储配额异常，内存兜底仍可生效 */
  }
}

function readManualDrawStore(): ManualDrawStore {
  const storage = getStorage();
  if (!storage) return { ...manualDrawMemoryFallback };
  try {
    const raw = storage.getItem(MANUAL_DRAW_STORAGE_KEY);
    if (!raw) return { ...manualDrawMemoryFallback };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...manualDrawMemoryFallback };
    return parsed as ManualDrawStore;
  } catch {
    return { ...manualDrawMemoryFallback };
  }
}

function writeManualDrawStore(store: ManualDrawStore): void {
  let finalStore = store;
  const entries = Object.entries(store);
  if (entries.length > MAX_CHATS) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    const trimmed: ManualDrawStore = {};
    for (const [k, v] of entries.slice(0, MAX_CHATS)) trimmed[k] = v;
    finalStore = trimmed;
  }
  manualDrawMemoryFallback = { ...finalStore };
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(MANUAL_DRAW_STORAGE_KEY, JSON.stringify(finalStore));
  } catch {
    /* 静默忽略存储配额异常，内存兜底仍可生效 */
  }
}

/** 读取指定聊天的上次手动开盒人物选择；无记录返回 null。 */
export function loadBonusCastMemory(chatKey: string): BonusCastMemoryEntry | null {
  const key = chatKey.trim();
  if (!key) return null;
  const store = readStore();
  const entry = store[key];
  if (!entry || typeof entry !== 'object') return null;
  const selectedNames = Array.isArray(entry.selectedNames)
    ? entry.selectedNames.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const customCast: BonusCastMember[] = Array.isArray(entry.customCast)
    ? entry.customCast
        .filter((x): x is BonusCastMember => Boolean(x && typeof x === 'object' && typeof x.name === 'string' && x.name.trim()))
        .map(x => ({
          name: x.name.trim(),
          appearanceTag: typeof x.appearanceTag === 'string' ? x.appearanceTag : x.name.trim(),
          outfitTag: typeof x.outfitTag === 'string' ? x.outfitTag : '',
          fandomTag: typeof x.fandomTag === 'string' ? x.fandomTag : '',
          nl: typeof x.nl === 'string' ? x.nl : '',
        }))
    : [];
  return {
    selectedNames,
    customCast,
    explicitEmpty: Boolean(entry.explicitEmpty),
    updatedAt: Number(entry.updatedAt) || 0,
  };
}

/** 保存指定聊天的手动开盒人物选择（含勾选的角色库名单与临时加人）。 */
export function saveBonusCastMemory(
  chatKey: string,
  selectedNames: readonly string[],
  customCast: readonly BonusCastMember[],
): void {
  const key = chatKey.trim();
  if (!key) return;
  const store = readStore();
  const cleanNames = [...new Set(selectedNames.map(s => s.trim()).filter(Boolean))];
  const cleanCustom = customCast
    .filter(c => c.name.trim())
    .map(c => ({
      name: c.name.trim(),
      appearanceTag: c.appearanceTag || c.name.trim(),
      outfitTag: c.outfitTag || '',
      fandomTag: c.fandomTag || '',
      nl: c.nl || '',
    }));
  store[key] = {
    selectedNames: cleanNames,
    customCast: cleanCustom,
    explicitEmpty: cleanNames.length === 0 && cleanCustom.length === 0,
    updatedAt: Date.now(),
  };
  writeStore(store);
  bonusCastVersion.value += 1;
}

/** 读取指定聊天的楼层手动开盒独立记忆（含名单与手动出镜方式）；无记录返回 null。 */
export function loadManualBonusDrawMemory(chatKey: string): ManualBonusDrawCastEntry | null {
  const key = chatKey.trim();
  if (!key) return null;
  const store = readManualDrawStore();
  const entry = store[key];
  if (!entry || typeof entry !== 'object') return null;
  const selectedNames = Array.isArray(entry.selectedNames)
    ? entry.selectedNames.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const customCast: BonusCastMember[] = Array.isArray(entry.customCast)
    ? entry.customCast
        .filter((x): x is BonusCastMember => Boolean(x && typeof x === 'object' && typeof x.name === 'string' && x.name.trim()))
        .map(x => ({
          name: x.name.trim(),
          appearanceTag: typeof x.appearanceTag === 'string' ? x.appearanceTag : x.name.trim(),
          outfitTag: typeof x.outfitTag === 'string' ? x.outfitTag : '',
          fandomTag: typeof x.fandomTag === 'string' ? x.fandomTag : '',
          nl: typeof x.nl === 'string' ? x.nl : '',
        }))
    : [];
  return {
    selectedNames,
    customCast,
    castPickMode: normalizeManualDrawPickMode(entry.castPickMode, 'all'),
    explicitEmpty: Boolean(entry.explicitEmpty),
    updatedAt: Number(entry.updatedAt) || 0,
  };
}

/**
 * 仅保存到「楼层手动开盒」独立记忆，严禁覆写全局设置页白名单与自动盲盒配置。
 */
export function saveManualBonusDrawMemory(
  chatKey: string,
  selectedNames: readonly string[],
  customCast: readonly BonusCastMember[],
  castPickMode: BonusManualDrawPick,
): void {
  const key = chatKey.trim();
  if (!key) return;
  const store = readManualDrawStore();
  const cleanNames = [...new Set(selectedNames.map(s => s.trim()).filter(Boolean))];
  const cleanCustom = customCast
    .filter(c => c.name.trim())
    .map(c => ({
      name: c.name.trim(),
      appearanceTag: c.appearanceTag || c.name.trim(),
      outfitTag: c.outfitTag || '',
      fandomTag: c.fandomTag || '',
      nl: c.nl || '',
    }));
  store[key] = {
    selectedNames: cleanNames,
    customCast: cleanCustom,
    castPickMode: normalizeManualDrawPickMode(castPickMode, 'all'),
    explicitEmpty: cleanNames.length === 0 && cleanCustom.length === 0,
    updatedAt: Date.now(),
  };
  writeManualDrawStore(store);
}

/**
 * 计算楼层手动开盒弹窗的初始人物与出镜方式：
 * - 若当前聊天已有手动开盒自身保存记录：优先恢复手动开盒上次保留的设置；
 * - 若从未手动开过盒：礼貌预载一次全局设置（手动勾选模式沿用全局勾选名单与出镜方式；AI 智能选人模式沿用全局已勾名单，无记录时按本楼正文/前 2 位预选、出镜方式默认所选随机出镜 ai_pick）。
 * 注意：弹窗内任何后续改动只会写回手动开盒独立记忆，绝不影响全局与自动盲盒。
 */
export function resolveManualBonusDrawInitial(params: {
  chatKey: string;
  libraryCast: readonly BonusCastMember[];
  charName?: string;
  userName?: string;
  floorText?: string;
  globalCastMode: BonusCastMode;
  globalPickMode: BonusManualCastPick;
}): {
  selectedNames: string[];
  customCast: BonusCastMember[];
  castPickMode: BonusManualDrawPick;
  fromMemory: boolean;
} {
  const { chatKey, libraryCast, charName, userName, floorText, globalCastMode, globalPickMode } = params;
  const libNameSet = new Set(libraryCast.map(c => c.name));
  const manualMem = loadManualBonusDrawMemory(chatKey);
  if (manualMem) {
    return {
      selectedNames: manualMem.selectedNames.filter(n => libNameSet.has(n)),
      customCast: manualMem.customCast,
      castPickMode: manualMem.castPickMode,
      fromMemory: true,
    };
  }
  if (globalCastMode === 'manual') {
    const globalInit = resolveInitialBonusCast({
      chatKey,
      libraryCast,
      charName,
      userName,
    });
    return {
      selectedNames: globalInit.selectedNames,
      customCast: globalInit.customCast,
      castPickMode: normalizeManualDrawPickMode(globalPickMode, 'all'),
      fromMemory: false,
    };
  }
  // 全局处于 AI 智能选人时：若用户已在设置页过滤过名单，优先沿用过滤后的名单；否则按当前库/本楼预选
  const globalMem = loadBonusCastMemory(chatKey);
  if (globalMem) {
    return {
      selectedNames: globalMem.selectedNames.filter(n => libNameSet.has(n)),
      customCast: globalMem.customCast,
      castPickMode: 'ai_pick',
      fromMemory: false,
    };
  }
  const mentioned = libraryCast
    .filter(c => floorText && floorText.includes(c.name))
    .map(c => c.name);
  const picked = mentioned.length ? mentioned : libraryCast.slice(0, 2).map(c => c.name);
  return {
    selectedNames: picked,
    customCast: [],
    castPickMode: 'ai_pick',
    fromMemory: false,
  };
}

/**
 * 计算当前聊天的「手动勾选」全局盲盒选人池（设置页 / 自动同轮 / 自动单独轮唯一口径）：
 * - 若当前聊天已有保存记录：严格按记忆勾选（自动剔除已从角色库删除的名字）；后续新入库的 NPC 绝不自动勾上；
 * - 若当前聊天从未保存过记录（新聊天首次）：仅默认勾选角色库里名字匹配 `{{char}}` 或 `{{user}}` 的主角，
 *   绝不扫描楼层正文把过场配角/路人 NPC 拉进选人池，也绝不把角色库随机前 2 名塞进去。
 */
export function resolveInitialBonusCast(params: {
  chatKey: string;
  libraryCast: readonly BonusCastMember[];
  charName?: string;
  userName?: string;
  floorText?: string;
  /** true=AI 智能选人模式下打开手动弹窗且无历史记忆时，沿用按本楼正文/前 2 位初选；false(默认)=严格按主角与主控 */
  autoMatchFloor?: boolean;
  /** true=AI 智能选人模式下尚未保存过名单时，默认勾选当前角色库全部已有成员以便随时取消不想出镜的角色 */
  defaultSelectAll?: boolean;
}): { selectedNames: string[]; customCast: BonusCastMember[]; fromMemory: boolean } {
  const { chatKey, libraryCast, charName, userName, floorText, autoMatchFloor, defaultSelectAll } = params;
  const libNameSet = new Set(libraryCast.map(c => c.name));
  const mem = loadBonusCastMemory(chatKey);

  if (mem) {
    const validSelected = mem.selectedNames.filter(n => libNameSet.has(n));
    return { selectedNames: validSelected, customCast: mem.customCast, fromMemory: true };
  }

  if (defaultSelectAll) {
    return {
      selectedNames: libraryCast.map(c => c.name),
      customCast: [],
      fromMemory: false,
    };
  }

  if (autoMatchFloor) {
    const mentioned = libraryCast
      .filter(c => floorText && floorText.includes(c.name))
      .map(c => c.name);
    const picked = mentioned.length
      ? mentioned
      : libraryCast.slice(0, 2).map(c => c.name);
    return { selectedNames: picked, customCast: [], fromMemory: false };
  }

  const defaults: string[] = [];
  for (const member of libraryCast) {
    if (
      (charName && matchesCharName(member.name, charName)) ||
      (userName && matchesCharName(member.name, userName))
    ) {
      defaults.push(member.name);
    }
  }
  return { selectedNames: defaults, customCast: [], fromMemory: false };
}

/** 构造以 `{{user}}`（U）保底的出镜角色条目：若角色库已有该主控档案则复用其完整外貌，否则给干净主控名。 */
export function buildUserFallbackMember(
  libraryCast: readonly BonusCastMember[],
  userName?: string,
): BonusCastMember {
  const cleanUser = (userName ?? '').trim();
  if (cleanUser) {
    const matched = libraryCast.find(c => matchesCharName(c.name, cleanUser));
    if (matched) return { ...matched };
  }
  return {
    name: cleanUser || '玩家主控',
    appearanceTag: '',
    outfitTag: '',
    fandomTag: '',
    nl: '',
  };
}

/** 若已选名单为空（用户主动清空或主角尚未建档），统一以 `{{user}}`（U）作为保底，绝不随机拉未选 NPC。 */
export function ensureBonusCastOrUserFallback(
  chosen: readonly BonusCastMember[],
  libraryCast: readonly BonusCastMember[],
  userName?: string,
): { cast: BonusCastMember[]; usedUserFallback: boolean } {
  if (chosen.length > 0) {
    return { cast: [...chosen], usedUserFallback: false };
  }
  return {
    cast: [buildUserFallbackMember(libraryCast, userName)],
    usedUserFallback: true,
  };
}

/** 一步算出当前聊天实际应送入副 API 的全局盲盒出镜白名单（手动勾选 / AI 智能选人过滤池 + 全清空时默认 U 保底）。 */
export function resolveEffectiveBonusCast(params: {
  chatKey: string;
  libraryCast: readonly BonusCastMember[];
  charName?: string;
  userName?: string;
  /** true=AI 智能选人模式下尚未手动保存名单时默认取当前全库成员 */
  defaultSelectAll?: boolean;
  /**
   * 仅同轮并出首次分析前使用：若当前聊天从未保存过手动名单（!fromMemory），且主角 `{{char}}`
   * 尚未入库（将在本楼同步建档），把主角名一并纳入默认主角池，避免首楼被误挡成纯 U 单人。
   */
  includeUnarchivedLead?: boolean;
}): {
  cast: BonusCastMember[];
  selectedNames: string[];
  customCast: BonusCastMember[];
  fromMemory: boolean;
  usedUserFallback: boolean;
} {
  const initial = resolveInitialBonusCast(params);
  const selectedSet = new Set(initial.selectedNames);
  const chosenLib = params.libraryCast.filter(c => selectedSet.has(c.name));
  const chosen: BonusCastMember[] = [...chosenLib, ...initial.customCast];
  if (!initial.fromMemory && params.includeUnarchivedLead) {
    const cleanChar = (params.charName ?? '').trim();
    const cleanUser = (params.userName ?? '').trim();
    if (cleanChar && !chosen.some(m => matchesCharName(m.name, cleanChar))) {
      chosen.push({
        name: cleanChar,
        appearanceTag: '',
        outfitTag: '',
        fandomTag: '',
        nl: '',
      });
    }
    if (cleanUser && !chosen.some(m => matchesCharName(m.name, cleanUser))) {
      chosen.push(buildUserFallbackMember(params.libraryCast, cleanUser));
    }
  }
  const { cast, usedUserFallback } = ensureBonusCastOrUserFallback(
    chosen,
    params.libraryCast,
    params.userName,
  );
  return {
    cast,
    selectedNames: initial.selectedNames,
    customCast: initial.customCast,
    fromMemory: initial.fromMemory,
    usedUserFallback,
  };
}

const recentPickedCastByChat = new Map<string, string[]>();

function secureRandomUnit(): number {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] / 0x100000000;
    }
  } catch {
    /* 降级 Math.random */
  }
  return Math.random();
}

function shuffleCopy<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.min(0.999999999, Math.max(0, rng())) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 所见即所得模式「所选随机」前端抽人器（带按聊天会话的轻量冷却轮转，保证多人候选池雨露均沾）：
 * - `all`：全员同框，原样返回；
 * - `random_1` / `random_2` / `random_1_2`：仅从已勾选候选池中前端真随机抽取对应人数，
 *   优先抽近期未轮到过的成员，避免反复撞同一两位。
 */
export function pickBonusCastSubset(
  pool: readonly BonusCastMember[],
  pickMode: BonusManualCastPick,
  opts: { chatKey?: string; rng?: () => number; remember?: boolean } = {},
): BonusCastMember[] {
  if (pickMode === 'all' || pool.length <= 1) return [...pool];
  const rng = opts.rng ?? secureRandomUnit;
  const targetCount =
    pickMode === 'random_1'
      ? 1
      : pickMode === 'random_2'
        ? Math.min(2, pool.length)
        : pool.length >= 2 && rng() >= 0.5
          ? 2
          : 1;

  const chatKey = (opts.chatKey ?? 'default').trim() || 'default';
  const recent = recentPickedCastByChat.get(chatKey) ?? [];
  const recentRank = new Map<string, number>();
  recent.forEach((name, idx) => recentRank.set(name, idx));

  // 未被近期抽到过的成员排最前（内部随机洗牌），已抽过的按最久未抽优先补齐
  const fresh = shuffleCopy(
    pool.filter(m => !recentRank.has(m.name)),
    rng,
  );
  const cooled = shuffleCopy(
    pool.filter(m => recentRank.has(m.name)),
    rng,
  ).sort((a, b) => (recentRank.get(a.name) ?? 0) - (recentRank.get(b.name) ?? 0));

  const ordered = [...fresh, ...cooled];
  const picked = ordered.slice(0, targetCount);

  if (opts.remember !== false && picked.length > 0) {
    const cap = Math.max(1, pool.length - 1);
    const nextRecent = [...recent.filter(n => !picked.some(p => p.name === n)), ...picked.map(p => p.name)].slice(
      -cap,
    );
    recentPickedCastByChat.set(chatKey, nextRecent);
  }

  return picked;
}

/**
 * 为一轮中的多张盲盒逐张分配出镜名单：
 * - `all`：每张均全员同框（原样返回整个候选池）；
 * - `random_1` / `random_2` / `random_1_2`：每张独立调用一次 `pickBonusCastSubset`（共享轮转冷却），
 *   确保同楼多张盲盒自然轮换不同人物，不再全部撞死在同一个人身上。
 */
export function pickBonusCastPerPreset(
  pool: readonly BonusCastMember[],
  presetCount: number,
  pickMode: BonusManualCastPick,
  opts: { chatKey?: string; rng?: () => number; remember?: boolean } = {},
): BonusCastMember[][] {
  const count = Math.max(1, Math.floor(presetCount) || 1);
  const out: BonusCastMember[][] = [];
  for (let i = 0; i < count; i++) {
    out.push(pickBonusCastSubset(pool, pickMode, opts));
  }
  return out;
}

export function clearBonusCastMemoryForTest(): void {
  memoryFallback = {};
  manualDrawMemoryFallback = {};
  recentPickedCastByChat.clear();
  const storage = getStorage();
  storage?.removeItem(STORAGE_KEY);
  storage?.removeItem(MANUAL_DRAW_STORAGE_KEY);
  bonusCastVersion.value += 1;
}
