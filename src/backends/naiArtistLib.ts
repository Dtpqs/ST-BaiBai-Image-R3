import { MAX_ARTIST_TAGS, type NaiArtistPreset } from '@/state/settings';

/**
 * 画师串库的纯逻辑(搜索匹配 / 标签管理 / 删除规划 / 无图卡片的文字摘要)。
 * 与交互解耦,便于单测;NaiArtistLibrary.vue(管理)与 NaiArtistPicker.vue(选用)只做交互与落盘。
 */

/**
 * 搜索匹配:名称 + 标签 + 画师串内容,大小写不敏感的子串匹配;空词恒真(= 不过滤)。
 * 可选传入 tagFilter(按指定标签筛选):非空时要求条目同时携带该标签。
 */
export function matchArtist(
  preset: Pick<NaiArtistPreset, 'name' | 'prompt' | 'tags'>,
  query: string,
  tagFilter = '',
): boolean {
  const tf = tagFilter.trim();
  if (tf && !(preset.tags ?? []).includes(tf)) return false;

  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (preset.name.toLowerCase().includes(q) || preset.prompt.toLowerCase().includes(q)) {
    return true;
  }
  return (preset.tags ?? []).some(tag => tag.toLowerCase().includes(q));
}

/**
 * 拆分用户输入的标签串：支持半角逗号 `,` 与全角逗号 `，` 分隔，一次提取多个去重非空标签。
 */
export function splitArtistTagInput(raw: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]+/)) {
    const t = part.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** 汇总所有已知标签（全局预设列表 + 串上已有标签去重保序）。 */
export function collectAllArtistTags(
  globalTags: readonly string[],
  presets: readonly Pick<NaiArtistPreset, 'tags'>[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string) => {
    const t = raw.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  for (const t of globalTags) push(t);
  for (const p of presets) {
    for (const t of p.tags ?? []) push(t);
  }
  return out;
}

/**
 * 重命名或并入标签：将 oldName 替换为 newName。
 * - 全局标签列表中 oldName 原位替换为 newName（若已存在同名 newName 则去重合并）；
 * - 各画师串若带有 oldName，替换为 newName 并自动去重（原本同时拥有 oldName 和 newName 时合并为 1 个，绝不超 MAX_ARTIST_TAGS）。
 */
export function renameOrMergeArtistTag(
  globalTags: readonly string[],
  presets: NaiArtistPreset[],
  oldName: string,
  newName: string,
): string[] {
  const from = oldName.trim();
  const to = newName.trim();
  if (!from || !to || from === to) return [...globalTags];

  const nextGlobal: string[] = [];
  for (const t of globalTags) {
    const mapped = t.trim() === from ? to : t.trim();
    if (mapped && !nextGlobal.includes(mapped)) nextGlobal.push(mapped);
  }
  if (!nextGlobal.includes(to)) nextGlobal.push(to);

  for (const preset of presets) {
    if (!preset.tags?.length || !preset.tags.includes(from)) continue;
    const next: string[] = [];
    for (const t of preset.tags) {
      const mapped = t === from ? to : t;
      if (!next.includes(mapped) && next.length < MAX_ARTIST_TAGS) next.push(mapped);
    }
    preset.tags = next.length ? next : undefined;
  }
  return nextGlobal;
}

/**
 * 删除标签：统一从全局标签池和所有画师串内同步移除该标签（不留孤儿数据）。
 * 返回受影响的画师串数量与更新后的全局标签列表。
 */
export function deleteArtistTagEverywhere(
  globalTags: readonly string[],
  presets: NaiArtistPreset[],
  targetTag: string,
): { nextGlobal: string[]; affectedCount: number } {
  const target = targetTag.trim();
  const nextGlobal = globalTags.map(t => t.trim()).filter(t => t && t !== target);
  let affectedCount = 0;
  for (const preset of presets) {
    if (!preset.tags?.includes(target)) continue;
    affectedCount += 1;
    const filtered = preset.tags.filter(t => t !== target);
    preset.tags = filtered.length ? filtered : undefined;
  }
  return { nextGlobal, affectedCount };
}

/** 判断某条画师串是否还能挂载指定标签（已有该标签 = 可取消；未有但已满 2 个其他标签 = 不可再加）。 */
export function canToggleTagOnArtist(
  preset: Pick<NaiArtistPreset, 'tags'>,
  tag: string,
): boolean {
  const tags = preset.tags ?? [];
  if (tags.includes(tag)) return true;
  return tags.length < MAX_ARTIST_TAGS;
}

export interface ArtistRemovalPlan {
  /** 删除后的库(保持原顺序)。 */
  remaining: NaiArtistPreset[];
  /** 实际被删的条目(调用方据此清理预览图文件)。 */
  removed: NaiArtistPreset[];
}

/**
 * 规划一次删除(单条与批量共用)。removedIds 之外的条目不碰;内置 bi_* 不在用户库里,天然删不到。
 *
 * 引用了被删条目的方案一律清成「不使用」,**不**接位到邻居:库是在设置面板里管的,
 * 删的时候没在看任何一套方案,替它们挑一条新画风就是静默改动(每张图都变样却查不出原因)。
 */
export function planArtistRemoval(
  list: readonly NaiArtistPreset[],
  removedIds: ReadonlySet<string>,
): ArtistRemovalPlan {
  return {
    remaining: list.filter(a => !removedIds.has(a.id)),
    removed: list.filter(a => removedIds.has(a.id)),
  };
}

/**
 * 没有预览图的卡片拿什么认:把画师串本身铺上去,去掉满屏重复的 `artist:` 前缀
 * (权重语法原样保留,那也是画风的一部分)。空串由调用方显示占位。
 */
export function artistPromptGist(prompt: string): string {
  return prompt
    .replace(/artist:\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
