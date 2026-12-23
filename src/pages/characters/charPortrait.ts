import { ref } from 'vue';

import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import { normalizeCharTagForPrompt } from '@/backends/naiOverride';
import { normalizeImagePath } from '@/floor/missingImages';
import { promptHash } from '@/floor/storage';

export type PortraitPresetId = 'upper' | 'full' | 'closeup';

export interface PortraitPresetOption {
  id: PortraitPresetId;
  label: string;
  baseTags: string;
  charFramingTags: string;
  baseNl: string;
  extraNegative: string;
}

export const PORTRAIT_PRESETS: readonly PortraitPresetOption[] = [
  {
    id: 'closeup',
    label: '特写',
    baseTags: '1.2::close-up, face focus, headshot::, solo, simple background, soft lighting, looking at viewer',
    charFramingTags: 'close-up, face focus',
    baseNl: 'A clear close-up official portrait focusing on the character face and eyes against a simple background.',
    extraNegative: 'full body, wide shot, cowboy shot',
  },
  {
    id: 'upper',
    label: '半身照',
    baseTags: '1.15::upper body, portrait::, solo, simple background, soft lighting, looking at viewer',
    charFramingTags: 'upper body',
    baseNl: 'A clean upper-body official character portrait against a simple softly lit background, looking at the viewer.',
    extraNegative: 'full body, wide shot',
  },
  {
    id: 'full',
    label: '全身照',
    // 高权重硬锚定 + 负面压制半身裁切，对抗高权重半身画师串惯性
    baseTags:
      '1.35::full body, wide shot, head to toe, shoes visible::, 1.2::standing, full-length portrait::, solo, simple background, soft lighting, looking at viewer',
    charFramingTags: '1.2::full body, standing, shoes::',
    baseNl:
      'A full-body head-to-toe standing official character reference portrait with full legs and shoes clearly visible against a simple background, looking at the viewer.',
    extraNegative: 'cropped legs, upper body, close-up, portrait, cowboy shot, bust, cut off',
  },
];

function detectCountTag(sexField: string, fullTag: string): string {
  const src = `${sexField}, ${fullTag}`.toLowerCase();
  if (/\b1girl\b/.test(src) || (/\bgirl\b/.test(src) && !/\bboy\b/.test(src))) return '1girl';
  if (/\b1boy\b/.test(src) || (/\bboy\b/.test(src) && !/\bgirl\b/.test(src))) return '1boy';
  return '';
}

export interface PortraitPromptInput {
  name: string;
  sexField?: string;
  tag: string;
  nl?: string;
  uc?: string;
  preset: PortraitPresetId;
  extraTags?: string;
  supportsCharacters: boolean;
}

export interface PortraitPromptResult {
  prompt: string;
  nl: string;
  characters: ImageCharacterPrompt[];
  extraNegative: string;
}

/**
 * 组装「角色公式照」试画提示词（纯函数）：
 * - 对支持 NAI 4.5/V5 多角色的方案，与正文出图同源拆分 Base + Character Prompt，
 *   并在全身构图下双端注入高权重全身锚点与防裁切负面，压制高权重半身画师串惯性；
 * - 对单串模型（NAI 3 / ComfyUI），合理合并去重。
 */
export function buildPortraitPrompt(input: PortraitPromptInput): PortraitPromptResult {
  const spec = PORTRAIT_PRESETS.find(p => p.id === input.preset) ?? PORTRAIT_PRESETS[0];
  const cleanTag = input.tag.trim();
  const cleanExtra = (input.extraTags ?? '').trim();
  const cleanNl = (input.nl ?? '').trim();
  const countTag = detectCountTag(input.sexField ?? '', cleanTag);

  if (input.supportsCharacters) {
    const baseParts = [countTag, spec.baseTags].filter(Boolean);
    const charTagParts = [normalizeCharTagForPrompt(cleanTag), spec.charFramingTags, cleanExtra].filter(Boolean);
    const cleanUc = (input.uc ?? '').trim();
    return {
      prompt: baseParts.join(', '),
      nl: spec.baseNl,
      characters: [
        {
          name: input.name.trim() || 'Character',
          tag: charTagParts.join(', '),
          nl: cleanNl,
          ...(cleanUc ? { uc: cleanUc } : {}),
        },
      ],
      extraNegative: spec.extraNegative,
    };
  }

  const combinedParts = [countTag, spec.baseTags, cleanTag, cleanExtra].filter(Boolean);
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const seg of combinedParts.join(', ').split(',')) {
    const t = seg.trim();
    if (!t) continue;
    const low = t.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    deduped.push(t);
  }
  return {
    prompt: deduped.join(', '),
    nl: [cleanNl, spec.baseNl].filter(Boolean).join(' '),
    characters: [],
    extraNegative: spec.extraNegative,
  };
}

/** 生成角色公式照索引 key：全局、本聊天与绘台独立隔离，避免同名角色互相串图。 */
export function charPortraitKey(scope: 'chat' | 'global' | 'studio', name: string, chatId: string): string {
  const cleanName = name.trim();
  if (!cleanName) return '';
  if (scope === 'global') return `global:${cleanName}`;
  if (scope === 'studio') return `studio:${cleanName}`;
  const cleanChat = chatId.trim();
  return cleanChat ? `chat:${cleanChat}:${cleanName}` : '';
}

/** 封面固定哈希文件名（兼容旧逻辑与单测）。 */
export function charPortraitFileName(key: string): string {
  return `cp_${promptHash(key)}`;
}

/** 每次更换封面生成带时间戳的唯一文件名，彻底避开浏览器同名强缓存（旧封面由调用方异步清理）。 */
export function charPortraitCoverFileName(key: string, stamp = Date.now()): string {
  return `cp_${promptHash(key)}_${Math.max(0, Math.floor(stamp)).toString(36)}`;
}

/** 试画历史独立文件名（与封面完全分离，按类型保留多张供滑动挑选）。 */
export function charPortraitTrialFileName(key: string, preset: PortraitPresetId, trialId: string): string {
  return `cpt_${promptHash(key)}_${preset}_${trialId}`;
}

const portraitVersions = ref<ReadonlyMap<string, number>>(new Map());

export function charPortraitSrc(path: string): string {
  if (!path) return '';
  const norm = normalizeImagePath(path);
  const src = path.startsWith('/') ? path : `/${path}`;
  const v = portraitVersions.value.get(norm);
  return v ? `${src}?v=${v}` : src;
}

export function bumpCharPortrait(path: string): void {
  const norm = normalizeImagePath(path);
  if (!norm) return;
  portraitVersions.value = new Map(portraitVersions.value).set(norm, Date.now());
}
