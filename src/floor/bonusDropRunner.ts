import type { BonusTagMeta, ParsedBonusCard } from '@/autoTag/bonusPresets';
import { hasPendingAutoGenerateForFloor } from '@/floor/autoGenerate';
import {
  addBonusDrop,
  appendBonusDropVersion,
  currentChatBonusDrops,
  type BonusDropItem,
} from '@/floor/bonusDropStore';
import { isPropPlanning } from '@/floor/propPlanState';
import {
  beginGen,
  clearGen,
  failGen,
  isCurrentGen,
  setGenPhase,
  setGenRetry,
  setQueueAhead,
} from '@/floor/genState';
import { saveBonusDropImage } from '@/floor/storage';
import {
  backendStatus,
  decideSeed,
  generateImage,
  resolveEffectiveNaiPlanForInput,
} from '@/generate';
import { notifyBonusImageGenerated } from '@/public/stampAlbumBridge';
import { getContext } from '@/st/context';
import {
  parseImageTagContent,
  serializeImageTag,
  type ImageTagContent,
} from '@/st/imageTagRegex';
import { beginImage, failImage, finishImage, safeHistory } from '@/state/history';
import {
  activeComfyPreset,
  activeNaiPlan,
  ensureBonusSettings,
  setFavoriteImage,
  settings,
  type NaiPlan,
} from '@/state/settings';

let dropJobCounter = 1;

function resolveCharacterName(floor: number): string {
  const ctx = getContext();
  const msgName = ctx?.chat?.[floor]?.name?.trim() || '';
  const charName = ctx?.name2?.trim() || '';
  const pick =
    msgName && msgName.toLowerCase() !== 'sillytavern system'
      ? msgName
      : charName && charName.toLowerCase() !== 'sillytavern system'
        ? charName
        : '未命名角色';
  return pick;
}

async function runSingleBonusDropJob(params: {
  chatId: string;
  floor: number;
  swipeId: number;
  seq: number;
  content: ImageTagContent;
  bonus: BonusTagMeta;
  tag: string;
  seedOverride?: number;
  naiPlanOverride?: NaiPlan;
  replaceDropId?: string;
}): Promise<BonusDropItem | null> {
  const status = backendStatus();
  if (!status.configured) {
    if (params.replaceDropId) {
      toastr.warning('出图渠道尚未配置，无法重绘特典', '画集特典');
    }
    return null;
  }

  const naiActive = settings.defaultBackend === 'nai';
  const genKey = `drop:${params.chatId}|${params.floor}|${params.swipeId}|${params.seq}`;
  const { signal, token } = beginGen(genKey, `drop:${dropJobCounter++}`, naiActive ? 'queued' : 'generating');
  let historyId: number | null = null;

  try {
    const routedNaiPlan = naiActive
      ? resolveEffectiveNaiPlanForInput({
          naiPlanOverride: params.naiPlanOverride,
          isBonus: true,
          hasPropCard: false,
        })
      : undefined;
    const explicitSeed =
      typeof params.seedOverride === 'number' && Number.isFinite(params.seedOverride) && params.seedOverride >= 0
        ? Math.floor(params.seedOverride)
        : undefined;
    const seed = decideSeed(settings.defaultBackend, explicitSeed, routedNaiPlan);

    historyId = safeHistory(() =>
      beginImage({
        backend: naiActive ? 'nai' : 'comfyui',
        model: naiActive ? (routedNaiPlan ?? activeNaiPlan()).model : activeComfyPreset().name,
        prompt: params.content.tag,
        nl: params.content.nl,
        negative: params.content.negative,
        characters: params.content.characters,
        seed,
        size: params.content.size,
        floor: params.floor,
        seq: params.seq,
      }),
    );

    const { result, meta } = await generateImage(
      {
        prompt: params.content.tag,
        nl: params.content.nl,
        negative: params.content.negative,
        characters: params.content.characters.map(c => ({ ...c })),
        size: params.content.size,
        seed,
        isBonus: true,
        hasPropCard: false,
        ...(params.naiPlanOverride ? { naiPlanOverride: params.naiPlanOverride } : {}),
      },
      signal,
      {
        onStart: () => setGenPhase(genKey, token, 'generating'),
        onQueue: ahead => setQueueAhead(genKey, token, ahead),
        onRetry: retry => setGenRetry(genKey, token, retry),
      },
    );

    if (!isCurrentGen(genKey, token)) {
      result.revoke();
      if (historyId !== null) safeHistory(() => failImage(historyId!, '', true));
      return null;
    }

    const character = resolveCharacterName(params.floor);
    const saved = await saveBonusDropImage(character, params.swipeId, params.tag, seed, result, meta);
    result.revoke();

    if (historyId !== null) safeHistory(() => finishImage(historyId!));
    clearGen(genKey, token);

    const autoCollect = !!ensureBonusSettings().autoFavorite;
    const handledByAlbum = notifyBonusImageGenerated({
      rawPath: saved.path,
      character,
      chatId: params.chatId,
      floor: params.floor,
      swipeId: params.swipeId,
      bonus: params.bonus,
      prompt: params.tag,
      seed,
      createdAt: saved.createdAt,
      meta: saved.meta,
      autoCollect,
    });
    if (!handledByAlbum && autoCollect) {
      setFavoriteImage(saved.path, true);
    }

    if (params.replaceDropId) {
      return appendBonusDropVersion(
        params.replaceDropId,
        {
          rawPath: saved.path,
          prompt: params.tag,
          seed,
          createdAt: saved.createdAt,
          ...(saved.meta ? { meta: saved.meta } : {}),
        },
        {
          tag: params.tag,
          bonus: params.bonus,
        },
      );
    }

    return addBonusDrop({
      chatId: params.chatId,
      floor: params.floor,
      swipeId: params.swipeId,
      rawPath: saved.path,
      tag: params.tag,
      bonus: params.bonus,
      seed,
      createdAt: saved.createdAt,
      character,
      ...(saved.meta ? { meta: saved.meta } : {}),
    });
  } catch (error) {
    const aborted =
      signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
    if (historyId !== null) {
      safeHistory(() => failImage(historyId!, aborted ? '' : error instanceof Error ? error.message : String(error), aborted));
    }
    if (aborted) {
      clearGen(genKey, token);
      return null;
    }
    const msg = error instanceof Error ? error.message : String(error);
    failGen(genKey, token, msg);
    // 后台掉落无头任务失败后清掉报错记录，以免长期滞留队列，并弹出可读提示
    setTimeout(() => clearGen(genKey, token), 1500);
    toastr.error(`画集特典「${params.bonus.title}」出图失败：${msg}`, '画集特典');
    return null;
  }
}

/**
 * 礼让同楼正文图与剧情道具卡先水合并进入出图队列，确保严格按「正文图 → 道具卡 → 掉落盲盒」顺序出图。
 * - 若本楼有独立轮次道具卡正在构思配图（isPropPlanning），先等它落盘；
 * - 若本楼有刚写入的 autoGenerate 标记尚未被楼层 <Card> 消费，等它们全部消费入队后再放行；
 * - 设兜底超时防懒渲染或异常卡死，且仅在 deferAfterFloorAutoGen=true 时触发（手动抽盲盒 0ms 立即出图）。
 */
export async function waitForFloorPriorityEnqueue(
  chatId: string,
  floor: number,
  swipeId: number,
  opts?: { maxPropWaitMs?: number; maxFlagWaitMs?: number; settleDelayMs?: number },
): Promise<void> {
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const maxPropWaitMs = opts?.maxPropWaitMs ?? 25000;
  const maxFlagWaitMs = opts?.maxFlagWaitMs ?? 2500;
  const settleDelayMs = opts?.settleDelayMs ?? 60;

  let waitedFloorWork = false;
  const propDeadline = Date.now() + maxPropWaitMs;
  while (isPropPlanning(chatId, floor, swipeId) && Date.now() < propDeadline) {
    waitedFloorWork = true;
    await sleep(80);
  }

  const flagDeadline = Date.now() + maxFlagWaitMs;
  while (hasPendingAutoGenerateForFloor(chatId, floor, swipeId) && Date.now() < flagDeadline) {
    waitedFloorWork = true;
    await sleep(30);
  }

  // 给刚消费完标记的楼层 <Card>.generate() 留出一个微拍进入 genQueue/后端队列
  if (waitedFloorWork && settleDelayMs > 0) {
    await sleep(settleDelayMs);
  }
}

/**
 * 悬浮掉落模式：把写好的盲盒词条直接送进后台无头出图队列（复用 genQueue 并发闸门与 429 退避）。
 * 画好即落盘进图库 + 侧写 + 集邮册，并作为未拆掉落放进挂件掉落袋触发小礼盒晃动。
 */
export async function enqueueBonusDropGenerations(params: {
  chatId: string;
  floor: number;
  swipeId: number;
  cards: readonly ParsedBonusCard[];
  auto: boolean;
  /** 为 true 时礼让同楼正文图与剧情道具卡先水合入队，避免无头盲盒抢占队头先出。 */
  deferAfterFloorAutoGen?: boolean;
}): Promise<BonusDropItem[]> {
  if (!params.cards.length) return [];
  if (params.deferAfterFloorAutoGen) {
    await waitForFloorPriorityEnqueue(params.chatId, params.floor, params.swipeId);
  }
  const tasks = params.cards.map((card, idx) => {
    const tag = serializeImageTag(card);
    return runSingleBonusDropJob({
      chatId: params.chatId,
      floor: params.floor,
      swipeId: params.swipeId,
      seq: idx,
      content: card,
      bonus: card.bonus,
      tag,
    });
  });
  const settled = await Promise.all(tasks);
  return settled.filter((x): x is BonusDropItem => Boolean(x));
}

/**
 * 在「3D 拆盒大舞台」中原位重绘或按修改后的提示词重绘指定掉落记录。
 */
export async function regenerateBonusDrop(
  dropId: string,
  opts?: {
    contentOverride?: ImageTagContent;
    seedOverride?: number;
    naiPlanOverride?: NaiPlan;
  },
): Promise<BonusDropItem | null> {
  const existing = currentChatBonusDrops.value.find(item => item.id === dropId);
  if (!existing) {
    toastr.warning('找不到这条特典掉落记录', '画集特典');
    return null;
  }
  const baseContent = opts?.contentOverride ?? parseImageTagContent(existing.tag);
  const nextContent: ImageTagContent = {
    ...baseContent,
    bonus: existing.bonus,
  };
  const nextTag = serializeImageTag(nextContent);
  return runSingleBonusDropJob({
    chatId: existing.chatId,
    floor: existing.floor,
    swipeId: existing.swipeId,
    seq: 0,
    content: nextContent,
    bonus: existing.bonus,
    tag: nextTag,
    seedOverride: opts?.seedOverride,
    naiPlanOverride: opts?.naiPlanOverride,
    replaceDropId: existing.id,
  });
}
