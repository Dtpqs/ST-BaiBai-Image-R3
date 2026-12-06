import type { BonusCastMember } from '@/autoTag/bonusPresets';

const STORAGE_KEY = 'bbi_bonus_cast_memory_v1';
const MAX_CHATS = 60;

export interface BonusCastMemoryEntry {
  selectedNames: string[];
  customCast: BonusCastMember[];
  /** 用户明确清空全员留空提交时记为 true，下次打开仍保持留空而不回退自动勾选 */
  explicitEmpty?: boolean;
  updatedAt: number;
}

type MemoryStore = Record<string, BonusCastMemoryEntry>;

/** 当宿主禁用 localStorage 或在无 DOM 环境运行时的会话级内存兜底 */
let memoryFallback: MemoryStore = {};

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
}

/**
 * 计算打开手动开盒弹窗时的初始参演人物：
 * - 若当前聊天存在上次记忆：优先沿用（过滤已从角色库删除的名字；若用户上次明确留空则保持留空）；
 * - 否则（首次开盒或旧记忆的角色已全被删光）：按本楼正文匹配角色库，未命中则取前 2 位。
 */
export function resolveInitialBonusCast(params: {
  chatKey: string;
  libraryCast: readonly BonusCastMember[];
  floorText: string;
}): { selectedNames: string[]; customCast: BonusCastMember[]; fromMemory: boolean } {
  const { chatKey, libraryCast, floorText } = params;
  const libNameSet = new Set(libraryCast.map(c => c.name));
  const mem = loadBonusCastMemory(chatKey);

  if (mem) {
    const validSelected = mem.selectedNames.filter(n => libNameSet.has(n));
    const validCustom = mem.customCast;
    if (validSelected.length > 0 || validCustom.length > 0 || mem.explicitEmpty) {
      return { selectedNames: validSelected, customCast: validCustom, fromMemory: true };
    }
  }

  const mentioned = libraryCast
    .filter(c => floorText && floorText.includes(c.name))
    .map(c => c.name);
  const selectedNames = mentioned.length
    ? mentioned
    : libraryCast.slice(0, 2).map(c => c.name);
  return { selectedNames, customCast: [], fromMemory: false };
}

export function clearBonusCastMemoryForTest(): void {
  memoryFallback = {};
  const storage = getStorage();
  storage?.removeItem(STORAGE_KEY);
}
