import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildNoCacheUrl,
  isNewer,
  resolveLocalManifestUrl,
  resolveRemoteManifestUrl,
} from './update';

describe('isNewer', () => {
  it('compares numeric version segments', () => {
    expect(isNewer('0.1.3', '0.1.2')).toBe(true);
    expect(isNewer('0.1', '0.1.0')).toBe(false);
    expect(isNewer('1.0.0', '1.0.1')).toBe(false);
    expect(isNewer('0.0.6.1', '0.0.6')).toBe(true);
    expect(isNewer('0.0.7', '0.0.6.1')).toBe(true);
    expect(isNewer('0.0.7.1', '0.0.7')).toBe(true);
    expect(isNewer('0.0.8', '0.0.7.1')).toBe(true);
  });
});

describe('manifest update URL helpers', () => {
  it('resolves local manifest.json relative to dist/index.js regardless of query string', () => {
    expect(
      resolveLocalManifestUrl(
        'http://127.0.0.1:8000/scripts/extensions/third-party/ST-BaiBai-Image-R3/dist/index.js?ver=0.0.7',
      ),
    ).toBe('http://127.0.0.1:8000/scripts/extensions/third-party/ST-BaiBai-Image-R3/manifest.json');
  });

  it('appends cache-busting query param only to http/https URLs', () => {
    expect(buildNoCacheUrl('https://raw.githubusercontent.com/Dtpqs/ST-BaiBai-Image-R3/main/manifest.json', 12345)).toBe(
      'https://raw.githubusercontent.com/Dtpqs/ST-BaiBai-Image-R3/main/manifest.json?t=12345',
    );
    expect(buildNoCacheUrl('http://127.0.0.1:8000/manifest.json?ver=0.0.7', 999)).toBe(
      'http://127.0.0.1:8000/manifest.json?ver=0.0.7&t=999',
    );
    expect(buildNoCacheUrl('data:application/json;base64,e30=', 12345)).toBe(
      'data:application/json;base64,e30=',
    );
  });

  it('resolves fork GitHub homePage to raw manifest URL and skips upstream baibai-git', () => {
    expect(resolveRemoteManifestUrl('https://github.com/Dtpqs/ST-BaiBai-Image-R3')).toBe(
      'https://raw.githubusercontent.com/Dtpqs/ST-BaiBai-Image-R3/main/manifest.json',
    );
    expect(resolveRemoteManifestUrl('https://github.com/baibai-git/ST-BaiBai-Image')).toBe('');
  });

  it('does not use literal new URL("../manifest.json", import.meta.url) that Vite would inline as base64', () => {
    const source = readFileSync(new URL('./update.ts', import.meta.url), 'utf8');
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/new\s+URL\(\s*['"]\.\.\/manifest\.json['"]\s*,\s*import\.meta\.url\s*\)/);
  });
});
