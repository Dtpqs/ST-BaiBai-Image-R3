import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  clampVibeStrength,
} from '@/backends/vibeStore';
import { bumpArtistPreview } from '@/pages/backend/panels/artistPreview';
import { ARTIST_PREVIEW_FOLDER, uploadUserImage } from '@/st/images';
import {
  captureNaiParams,
  MAX_ARTIST_TAGS,
  newNaiArtist,
  newNaiQuickVibeGroup,
  normalizeArtistTags,
  type NaiArtistPreset,
  type NaiBoundParams,
  type NaiQuickVibeGroup,
  type NaiQuickVibeItem,
  type NaiVibe,
} from '@/state/settings';
import { PLUGIN_VERSION } from '@/version';

/**
 * 画师串备份包（.zip）导入与导出。
 *
 * 包结构：
 * - manifest.json：备份版本、导出时间、画师串列表（含标签、绑定采样参数、绑定导演模式、绑定快捷 Vibe 组引用）
 * - previews/<index>.<ext>：对应的预览图二进制文件
 */

export interface BackupQuickVibeRefItem {
  vibeId: string;
  vibeFingerprint: string;
  vibeName: string;
  strength?: number;
}

export interface BackupQuickVibeGroup {
  id: string;
  name: string;
  items: BackupQuickVibeRefItem[];
}

export interface ArtistBackupEntry {
  name: string;
  prompt: string;
  quality: string;
  negative: string;
  tags?: string[];
  boundParams?: NaiBoundParams;
  boundDirectorMode?: string;
  boundQuickVibeGroup?: BackupQuickVibeGroup;
  sourceSeed?: string;
  /** ZIP 包内的相对路径，如 previews/0.jpg */
  previewFile?: string;
}

export interface ArtistBackupManifest {
  format: 'bbi-artist-backup';
  version: 1;
  pluginVersion: string;
  exportedAt: string;
  artists: ArtistBackupEntry[];
}

export interface ParsedArtistBackup {
  manifest: ArtistBackupManifest;
  /** previewFile -> base64 字符串（不含 data: 前缀）及扩展名 */
  previews: Map<string, { base64: string; ext: string }>;
  /** 存在同名冲突的条目数量（与当前自建库按 trim 后名字大小写精确匹配） */
  duplicateNames: string[];
}

export type ArtistDuplicateStrategy = 'skip' | 'overwrite' | 'copy';

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function guessExtFromPath(path: string): string {
  const m = path.split('?')[0].match(/\.([a-z0-9]+)$/i);
  const ext = m?.[1]?.toLowerCase() ?? 'jpg';
  return ext === 'jpeg' ? 'jpg' : ext;
}

async function fetchPreviewBytes(previewPath: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
  if (!previewPath) return null;
  try {
    const resp = await fetch(previewPath, { cache: 'no-store' });
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    if (!buf.byteLength) return null;
    return { bytes: new Uint8Array(buf), ext: guessExtFromPath(previewPath) };
  } catch {
    return null;
  }
}

/**
 * 构建选定画师串的备份 ZIP 二进制（Uint8Array）。
 */
export async function buildArtistBackupZip(
  presets: readonly NaiArtistPreset[],
  quickVibeGroups: readonly NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const vibeById = new Map(vibes.map(v => [v.id, v]));
  const groupById = new Map(quickVibeGroups.map(g => [g.id, g]));

  const entries: ArtistBackupEntry[] = [];
  for (let i = 0; i < presets.length; i++) {
    const p = presets[i];
    let previewFile: string | undefined;
    if (p.previewPath) {
      const fetched = await fetchPreviewBytes(p.previewPath);
      if (fetched) {
        previewFile = `previews/${i}.${fetched.ext}`;
        files[previewFile] = fetched.bytes;
      }
    }

    let boundQuickVibeGroup: BackupQuickVibeGroup | undefined;
    if (p.boundQuickVibeGroupId) {
      const qg = groupById.get(p.boundQuickVibeGroupId);
      if (qg) {
        boundQuickVibeGroup = {
          id: qg.id,
          name: qg.name,
          items: qg.items.map(it => {
            const v = vibeById.get(it.vibeId);
            return {
              vibeId: it.vibeId,
              vibeFingerprint: v?.fingerprint ?? '',
              vibeName: v?.name ?? '',
              ...(typeof it.strength === 'number' ? { strength: it.strength } : {}),
            };
          }),
        };
      }
    }

    entries.push({
      name: p.name,
      prompt: p.prompt,
      quality: p.quality,
      negative: p.negative,
      ...(p.tags?.length ? { tags: [...p.tags].slice(0, MAX_ARTIST_TAGS) } : {}),
      ...(p.boundParams ? { boundParams: { ...p.boundParams } } : {}),
      ...(p.boundDirectorMode ? { boundDirectorMode: p.boundDirectorMode } : {}),
      ...(boundQuickVibeGroup ? { boundQuickVibeGroup } : {}),
      ...(p.sourceSeed?.trim() ? { sourceSeed: p.sourceSeed.trim() } : {}),
      ...(previewFile ? { previewFile } : {}),
    });
  }

  const manifest: ArtistBackupManifest = {
    format: 'bbi-artist-backup',
    version: 1,
    pluginVersion: PLUGIN_VERSION,
    exportedAt: new Date().toISOString(),
    artists: entries,
  };
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(files, { level: 6 });
}

/**
 * 解析画师串备份 ZIP 文件并检测与现有库的同名情况。
 */
export function parseArtistBackupZip(
  zipBytes: Uint8Array,
  existingPresets: readonly Pick<NaiArtistPreset, 'name'>[],
): ParsedArtistBackup {
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(zipBytes);
  } catch {
    throw new Error('无法解压备份包，请确认选择的是有效的 .zip 备份文件');
  }

  const manifestBytes = archive['manifest.json'];
  if (!manifestBytes) {
    throw new Error('备份包内缺少 manifest.json');
  }

  let parsed: Partial<ArtistBackupManifest>;
  try {
    parsed = JSON.parse(strFromU8(manifestBytes)) as Partial<ArtistBackupManifest>;
  } catch {
    throw new Error('manifest.json 格式损坏');
  }

  if (parsed.format !== 'bbi-artist-backup' || !Array.isArray(parsed.artists)) {
    throw new Error('不是柏宝绘画师串备份包');
  }

  const previews = new Map<string, { base64: string; ext: string }>();
  for (const entry of parsed.artists) {
    if (!entry || typeof entry !== 'object' || typeof entry.previewFile !== 'string') continue;
    const f = entry.previewFile;
    const raw = archive[f];
    if (raw && raw.byteLength > 0 && !previews.has(f)) {
      previews.set(f, { base64: uint8ToBase64(raw), ext: guessExtFromPath(f) });
    }
  }

  const existingNames = new Set(existingPresets.map(p => p.name.trim()).filter(Boolean));
  const dupSet = new Set<string>();
  for (const entry of parsed.artists) {
    const n = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (n && existingNames.has(n)) dupSet.add(n);
  }

  return {
    manifest: parsed as ArtistBackupManifest,
    previews,
    duplicateNames: [...dupSet],
  };
}

/** 在本地 Vibe 库中还原快捷 Vibe 组引用（优先匹配 ID，其次匹配指纹，找不到自动跳过不报错）。 */
function restoreQuickVibeGroup(
  refGroup: BackupQuickVibeGroup,
  quickVibeGroups: NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
): string | undefined {
  const vibeById = new Map(vibes.map(v => [v.id, v]));
  const vibeByFp = new Map<string, NaiVibe>();
  for (const v of vibes) {
    if (v.fingerprint && !vibeByFp.has(v.fingerprint)) vibeByFp.set(v.fingerprint, v);
  }

  const resolvedItems: NaiQuickVibeItem[] = [];
  const seen = new Set<string>();
  for (const item of refGroup.items ?? []) {
    const hit =
      vibeById.get(item.vibeId) ??
      (item.vibeFingerprint ? vibeByFp.get(item.vibeFingerprint) : undefined);
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    resolvedItems.push({
      vibeId: hit.id,
      ...(typeof item.strength === 'number' && Number.isFinite(item.strength)
        ? { strength: clampVibeStrength(item.strength) }
        : {}),
    });
  }
  if (!resolvedItems.length) return undefined;

  // 若本地已有同 ID 或同名同配置的快捷 Vibe 组则直接复用，否则新建一组
  const existingById = quickVibeGroups.find(g => g.id === refGroup.id);
  if (existingById) return existingById.id;

  const sameSig = (items: NaiQuickVibeItem[]) =>
    items.map(i => `${i.vibeId}:${i.strength ?? 'lib'}`).join('|');
  const targetSig = sameSig(resolvedItems);
  const existingSame = quickVibeGroups.find(
    g => g.name.trim() === (refGroup.name || '').trim() && sameSig(g.items) === targetSig,
  );
  if (existingSame) return existingSame.id;

  const created = newNaiQuickVibeGroup((refGroup.name || '导入的快捷 Vibe 组').trim());
  created.items = resolvedItems;
  quickVibeGroups.push(created);
  return created.id;
}

export interface ArtistBackupImportSummary {
  imported: number;
  overwritten: number;
  skipped: number;
  previewUploaded: number;
  previewFailed: number;
}

export type BackupImportMode = 'merge' | 'replace';

export interface ArtistBackupImportOptions {
  /** 'merge'（默认）= 增量合并；'replace' = 清空本地画师串后用勾选项全量替换。 */
  mode?: BackupImportMode;
  /** 要导入的条目索引集合（对应 parsed.manifest.artists 下标）；省略 = 全部导入。 */
  selectedIndices?: ReadonlySet<number>;
}

/**
 * 执行画师串备份导入落盘（含上传预览图到 user/images/柏宝绘_画师串/、同步全局标签池与快捷 Vibe 组引用）。
 */
export async function applyArtistBackupImport(
  parsed: ParsedArtistBackup,
  strategy: ArtistDuplicateStrategy,
  targetPresets: NaiArtistPreset[],
  globalTags: string[],
  quickVibeGroups: NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
  isValidModeId?: (id: string) => boolean,
  opts: ArtistBackupImportOptions = {},
): Promise<ArtistBackupImportSummary> {
  const mode: BackupImportMode = opts.mode === 'replace' ? 'replace' : 'merge';
  const selectedIndices = opts.selectedIndices;
  const entriesToProcess = parsed.manifest.artists.filter(
    (entry, idx) => !!entry && typeof entry === 'object' && (!selectedIndices || selectedIndices.has(idx)),
  );
  if (mode === 'replace') {
    targetPresets.splice(0, targetPresets.length);
  }

  let imported = 0;
  let overwritten = 0;
  let skipped = 0;
  let previewUploaded = 0;
  let previewFailed = 0;

  const ensureUniqueCopyName = (baseName: string): string => {
    const used = new Set(targetPresets.map(p => p.name.trim()));
    if (!used.has(baseName)) return baseName;
    let n = 1;
    while (used.has(`${baseName} (${n})`)) n++;
    return `${baseName} (${n})`;
  };

  for (const entry of entriesToProcess) {
    const rawName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '导入画师串';
    const existing = mode === 'merge' ? targetPresets.find(p => p.name.trim() === rawName) : undefined;

    if (existing && strategy === 'skip') {
      skipped++;
      continue;
    }

    const tags = normalizeArtistTags(entry.tags);
    for (const t of tags) {
      if (!globalTags.includes(t)) globalTags.push(t);
    }

    const boundDirectorMode =
      typeof entry.boundDirectorMode === 'string' &&
      entry.boundDirectorMode.trim() &&
      (!isValidModeId || isValidModeId(entry.boundDirectorMode.trim()))
        ? entry.boundDirectorMode.trim()
        : undefined;

    const boundQuickVibeGroupId = entry.boundQuickVibeGroup
      ? restoreQuickVibeGroup(entry.boundQuickVibeGroup, quickVibeGroups, vibes)
      : undefined;

    const cleanBoundParams =
      entry.boundParams && typeof entry.boundParams === 'object'
        ? captureNaiParams(entry.boundParams as Parameters<typeof captureNaiParams>[0])
        : undefined;

    const cleanSourceSeed =
      typeof entry.sourceSeed === 'string' && entry.sourceSeed.trim()
        ? entry.sourceSeed.trim()
        : undefined;

    let target: NaiArtistPreset;
    if (existing && strategy === 'overwrite') {
      target = existing;
      target.prompt = typeof entry.prompt === 'string' ? entry.prompt : '';
      target.quality = typeof entry.quality === 'string' ? entry.quality : '';
      target.negative = typeof entry.negative === 'string' ? entry.negative : '';
      target.tags = tags.length ? tags : undefined;
      target.boundParams = cleanBoundParams;
      target.boundDirectorMode = boundDirectorMode;
      target.boundQuickVibeGroupId = boundQuickVibeGroupId;
      target.sourceSeed = cleanSourceSeed;
      overwritten++;
    } else {
      const finalName = existing && strategy === 'copy' ? ensureUniqueCopyName(`${rawName} 副本`) : rawName;
      target = {
        ...newNaiArtist(finalName),
        prompt: typeof entry.prompt === 'string' ? entry.prompt : '',
        quality: typeof entry.quality === 'string' ? entry.quality : '',
        negative: typeof entry.negative === 'string' ? entry.negative : '',
        tags: tags.length ? tags : undefined,
        boundParams: cleanBoundParams,
        boundDirectorMode,
        boundQuickVibeGroupId,
        sourceSeed: cleanSourceSeed,
      };
      targetPresets.push(target);
      imported++;
    }

    if (entry.previewFile) {
      const pic = parsed.previews.get(entry.previewFile);
      if (pic) {
        try {
          target.previewPath = await uploadUserImage(
            ARTIST_PREVIEW_FOLDER,
            target.id,
            pic.base64,
            pic.ext,
          );
          bumpArtistPreview(target.id);
          previewUploaded++;
        } catch {
          previewFailed++;
        }
      }
    }
  }

  return { imported, overwritten, skipped, previewUploaded, previewFailed };
}
