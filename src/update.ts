/**
 * 检测更新：从当前扩展实际部署目录下的 manifest.json 读取 homePage（支持用户自己的 GitHub Fork 仓库），
 * 仅当 homePage 明确指向自定义 GitHub 仓库（而非原作者 baibai-git 上游仓）时才检查远端 manifest.json；
 * 这样改版用户：
 * 1. 本地解压安装时不会误报上游原版更新、不会误把改版覆盖回原版；
 * 2. 上传到自己的 GitHub 仓库并把 manifest.json 的 homePage 改成自己的仓库地址后，
 *    使用者既能在酒馆「扩展 → 管理扩展」里一键更新，也能在柏宝绘设置页右上角正常检测并一键更新。
 */

import { getContext } from '@/st/context';
import { PLUGIN_VERSION } from '@/version';
import { reactive } from 'vue';

const CURRENT_VERSION = PLUGIN_VERSION;
const UPSTREAM_ORIGIN_REPO = 'baibai-git/st-baibai-image';

export const updateState = reactive({
  current: CURRENT_VERSION,
  latest: '',
  available: false,
  checking: false,
  updating: false,
});

let checkedThisSession = false;

export function isNewer(a: string, b: string): boolean {
  if (!a || !b) return false;
  const remote = a.split('.').map(part => Number.parseInt(part, 10) || 0);
  const current = b.split('.').map(part => Number.parseInt(part, 10) || 0);
  const length = Math.max(remote.length, current.length);
  for (let index = 0; index < length; index++) {
    const remotePart = remote[index] ?? 0;
    const currentPart = current[index] ?? 0;
    if (remotePart > currentPart) return true;
    if (remotePart < currentPart) return false;
  }
  return false;
}

/**
 * 将 GitHub 仓库主页 URL 转为 raw manifest.json 地址；
 * 若仍指向原作者 baibai-git 仓库（尚未改成改版自己的 GitHub 地址），返回空串跳过远端比对，
 * 防止改版用户被提示「更新」后意外拉取未同步改版逻辑的仓库。
 */
export function resolveRemoteManifestUrl(homePage: string, branch = 'main'): string {
  const trimmed = homePage.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const match = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)/i);
  if (!match) return '';
  const owner = match[1];
  const repo = match[2];
  if (`${owner}/${repo}`.toLowerCase() === UPSTREAM_ORIGIN_REPO) {
    return '';
  }
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/manifest.json`;
}

/**
 * 依据当前模块 URL 动态解析同扩展目录下的 manifest.json。
 * 刻意通过独立函数传参，避免直接把相对路径字面量与 import.meta.url 传给 URL 构造函数，
 * 防止 Vite 打包时将 manifest.json 静态内联成 data:application/json;base64，
 * 导致后续拼接防缓存参数 ?t= 时破坏 base64 并使更新检测静默失败。
 */
export function resolveLocalManifestUrl(baseUrl: string): string {
  return new URL('../manifest.json', baseUrl).href;
}

export function buildNoCacheUrl(rawUrl: string, timestamp = Date.now()): string {
  const url = new URL(rawUrl);
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    url.searchParams.set('t', String(timestamp));
  }
  return url.href;
}

async function readLocalHomePage(): Promise<{ homePage: string; branch?: string }> {
  try {
    const localManifestUrl = resolveLocalManifestUrl(import.meta.url);
    const resp = await fetch(buildNoCacheUrl(localManifestUrl), { cache: 'no-store' });
    if (!resp.ok) return { homePage: '' };
    const data = (await resp.json()) as { homePage?: string; branch?: string };
    return {
      homePage: typeof data.homePage === 'string' ? data.homePage : '',
      branch: typeof data.branch === 'string' && data.branch.trim() ? data.branch.trim() : 'main',
    };
  } catch {
    return { homePage: '' };
  }
}

async function readRemoteVersion(): Promise<string> {
  try {
    const { homePage, branch } = await readLocalHomePage();
    const remoteUrl = resolveRemoteManifestUrl(homePage, branch || 'main');
    if (!remoteUrl) return '';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(buildNoCacheUrl(remoteUrl), {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) return '';
      const manifest = (await response.json()) as { version?: string };
      return String(manifest.version ?? '').trim();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return '';
  }
}

export async function checkForUpdate(force = false): Promise<void> {
  if (updateState.checking || (checkedThisSession && !force)) return;
  updateState.checking = true;
  try {
    const latest = await readRemoteVersion();
    if (latest) {
      updateState.latest = latest;
      updateState.available = isNewer(latest, CURRENT_VERSION);
    } else {
      updateState.available = false;
    }
    checkedThisSession = true;
  } finally {
    updateState.checking = false;
  }
}

function extensionFolderName(): string {
  try {
    const path = new URL(import.meta.url).pathname;
    const marker = '/third-party/';
    const markerIndex = path.indexOf(marker);
    if (markerIndex >= 0) {
      const folder = path.slice(markerIndex + marker.length).split('/')[0];
      if (folder) return decodeURIComponent(folder);
    }
  } catch {
    // 解析失败时回退固定目录名。
  }
  return 'ST-BaiBai-Image';
}

async function discoverExtensionType(folder: string): Promise<'global' | 'local' | 'system' | null> {
  try {
    const headers = getContext()?.getRequestHeaders?.() ?? {};
    const response = await fetch('/api/extensions/discover', {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const extensions = (await response.json()) as Array<{ name?: string; type?: string }>;
    const extension = extensions.find(item => item.name === `third-party/${folder}`);
    return extension?.type === 'global' || extension?.type === 'local' || extension?.type === 'system'
      ? extension.type
      : null;
  } catch {
    return null;
  }
}

export async function performUpdate(): Promise<void> {
  if (updateState.updating) return;
  updateState.updating = true;
  try {
    const folder = extensionFolderName();
    const type = await discoverExtensionType(folder);
    const headers = getContext()?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
    const response = await fetch('/api/extensions/update', {
      method: 'POST',
      headers,
      body: JSON.stringify({ extensionName: folder, global: type === 'global' }),
    });
    if (!response.ok) {
      const message = await response.text().catch(() => '');
      throw new Error(message || response.statusText || `HTTP ${response.status}`);
    }
    updateState.available = false;
    setTimeout(() => location.reload(), 800);
  } finally {
    updateState.updating = false;
  }
}
