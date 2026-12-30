import {
  formatPromptText,
  parseImageTagContent,
  parseImageTags,
  type ImageTagContent,
} from '@/st/imageTagRegex';

/** 单条已占用画面摘要的截断长度:清单只是给模型「别撞车」用的,不是让它照抄的提示词。 */
const MAX_SUMMARY = 160;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 某一槽位的展示口径摘要(压成单行);越界或无内容时返回空串。 */
function summarize(tags: string[], index: number, maxSummary: number): string {
  const raw = tags[index];
  if (raw === undefined) return '';
  const summary = formatPromptText(parseImageTagContent(raw)).replace(/\s*\n+\s*/g, ' / ').trim();
  return summary ? truncate(summary, maxSummary) : '';
}

/**
 * 单槽重写(autoTag/runner.ts 的 requestSlotTag)的任务备注。
 *
 * 语义是**重写提示词**,不是换画面:这一张画的还是原来那个瞬间,只是提示词重写一遍
 * (写得更准、更细、修掉与正文不符的地方)。写回侧本就钉死原位——runner 的 slot 分支
 * 直接 replaceImageTagAt(seq),模型返回的 position 压根不参与写回——所以这里的措辞
 * 是**唯一**决定它换不换画面的东西。旧版写的是「另选一个与它们明显不同的瞬间」,
 * 于是按钮写着「重写提示词」、模型收到的却是「换一个画面」,两头对不上。
 *
 * 为此要把该槽位**当前的提示词原样喂回去**当锚点:不给它,模型只能从整楼正文里猜
 * 「这一张画的是哪个瞬间」,猜偏了就又变成换画面。其余槽位仍然报上去,但用途变了——
 * 不是「别选中它们」,而是「别把本该属于它们的画面抢过来」。
 *
 * 槽位顺序只取一份数据:parseImageTags(与正文、卡片、水合同一口径)。
 * 摘要用展示口径 formatPromptText 压成单行并截断:给模型的是「已有什么」的索引,
 * 不是要它逐字对照的原文。目标槽位是唯一的例外,它要的就是逐字对照。
 *
 * 纯函数、无宿主依赖:runner 在发请求前拼好传进 buildAutoTagMessages 的 taskNote。
 */
/** 当用户显式切换了临时导演模式时，剥离旧提示词中的分格/漫画排版硬锚点，防止模型惯性复读旧模式。 */
function stripOldModeStyleTags(text: string): string {
  return text
    .replace(/\b\d+(?:\.\d+)?::[^:]*\b(?:comic|multiple\s+views|split\s+screen|panels?|4koma|2koma)\b[^:]*::\s*,?/gi, '')
    .replace(/\b(?:comic|multiple\s+views|split\s+screen|borderless\s+panels?|overlapping\s+panels?|layered\s+panels?|manga\s+panels?|panel\s+layout)\b\s*,?/gi, '')
    .replace(/,\s*,+/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function buildSlotTaskNote(
  rawSource: string,
  seq: number,
  maxSummary = MAX_SUMMARY,
  userInstruction = '',
  directorModeLabel = '',
  currentDraft?: ImageTagContent,
  bonusThemePrompt = '',
): string {
  const tags = parseImageTags(rawSource ?? '');
  const occupied: string[] = [];
  for (let index = 0; index < tags.length; index += 1) {
    if (index === seq) continue;
    const summary = summarize(tags, index, maxSummary);
    occupied.push(`- 第 ${index + 1} 张：${summary || '（无提示词）'}`);
  }

  const origParsed = tags[seq] === undefined ? null : parseImageTagContent(tags[seq]);
  const bonusMeta = origParsed?.bonus ?? currentDraft?.bonus ?? null;
  const propMeta = origParsed?.prop ?? currentDraft?.prop ?? null;
  // 优先采用弹窗当前的实时草稿（含用户刚新加的角色或刚修改的画面词），避免 AI 重写把用户刚加的人顶掉
  const draftSource = currentDraft ?? origParsed;
  const rawCurrent = draftSource ? formatPromptText(draftSource).trim() : '';
  // 画集特典盲盒与剧情道具卡禁止切换正文导演模式：强制忽略任何传入模式名，避免退化成普通正文插图
  const switchedMode = bonusMeta || propMeta ? '' : directorModeLabel.trim();
  const current = switchedMode ? stripOldModeStyleTags(rawCurrent) : rawCurrent;
  const instruction = userInstruction.trim();
  const cleanBonusPrompt = bonusThemePrompt.trim();

  // 检测用户是否在当前草稿里手动调整了角色名单
  const origCharNames = (origParsed?.characters ?? []).map(c => c.name.trim()).filter(Boolean);
  const draftCharNames = (currentDraft?.characters ?? []).map(c => c.name.trim()).filter(Boolean);
  const draftCharsChanged =
    Boolean(currentDraft) &&
    (origCharNames.length !== draftCharNames.length ||
      origCharNames.some((name, idx) => name !== draftCharNames[idx]));

  const lines = [
    `【本次只重写第 ${seq + 1} 张的提示词】`,
    ...(bonusMeta
      ? [
          `【重要：本张是画集特典盲盒「${bonusMeta.title}」】重写时必须保留该特典主题的核心视觉媒介、服饰/变身设定与氛围调性，不要退化成普通正文插图，也不要套用正文漫画分格（除非该特典主题本身明确要求多格连拍）。`,
        ]
      : []),
    ...(propMeta && !bonusMeta
      ? [
          '【重要：本张是剧情道具卡（纯静物特写/实体媒介配图）】重写时必须保持该静物道具或实景媒介本身作为画面主角，不要退化成人物正文插图，也不要套用正文漫画分格。',
        ]
      : []),
    switchedMode
      ? `【最高优先级：本次已临时切换导演模式为「${switchedMode}」】仅保留原图对应的剧情瞬间，**彻底摒弃旧提示词原有的排版、漫画分格、多格视图或旧视角风格**，100% 按照当前系统提示里「${switchedMode}」导演模式的构图、机位与规范重新编写提示词！`
      : instruction
        ? '请以这张图原本对应的画面与设定为基础，**严格按照下方【用户的修改要求】调整并重写提示词**。'
        : draftCharsChanged
          ? '用户已在当前草稿中调整了本张图的出镜角色，请基于原本设定与下方【当前草稿】里的角色名单重新编排画面与互动。'
          : '这一张画的仍然是它原本的那个瞬间与主题：**不要另选画面、不要换构图主体、不要挪到正文别处**。',
    switchedMode
      ? '严禁保留旧词中的 comic、multiple views、panels、split screen 或旧模式风格词（除非新模式本身明确要求）；角色固定外貌与正文既定事实保持准确一致。'
      : instruction
        ? '除用户明确要求改动的机位、构图、表情、动作或细节外，角色固定外貌与既有主题特征保持准确一致。'
        : '你的任务是把这同一个画面的提示词重写一遍——把它写得更准确、更具体，补上漏掉的关键信息，修掉含糊或违和的部分。',
    'images 数组必须恰好返回 1 项。',
  ];
  if (bonusMeta && cleanBonusPrompt) {
    lines.push('', `【本张画集特典「${bonusMeta.title}」原始风格指引（重写时请继续遵守）】：`, cleanBonusPrompt);
  }
  if (draftCharsChanged && draftCharNames.length) {
    lines.push(
      '',
      `【用户已指定的出镜角色名单（必须全部保留在重写后的画面与 characters 中）】：${draftCharNames.join('、')}`,
    );
  }
  if (instruction) {
    lines.push('', '【用户的明确修改要求（最高优先级，必须落实到重写后的 tag 与 nl 中）】：', instruction);
  }
  if (current) {
    lines.push(
      '',
      switchedMode
        ? '这一张原本对应的画面参考（仅作剧情瞬间与角色锚点，构图与风格一律改按新导演模式重写）：'
        : currentDraft
          ? '这一张当前的编辑草稿（请以此草稿的内容与角色名单为基准进行重写）：'
          : '这一张当前的提示词（要重写的就是它，画面以它为基准）：',
      current,
    );
  }
  if (occupied.length) {
    lines.push('', '本楼其余画面（它们各自的提示词已经确定，不要把它们的画面抢过来，也不要改动它们）：', ...occupied);
  }
  return lines.join('\n');
}

/**
 * 悬浮掉落模式专用：脱离楼层正文的画集特典 AI 重写任务备注（不依赖楼层 seq，严格守护特典主题且禁用正文导演模式）。
 */
export function buildDetachedBonusRewriteNote(params: {
  origTag: string;
  userInstruction?: string;
  currentDraft?: ImageTagContent;
  bonusThemePrompt?: string;
}): string {
  const origParsed = parseImageTagContent(params.origTag ?? '');
  const bonusMeta = origParsed.bonus ?? params.currentDraft?.bonus ?? null;
  const draftSource = params.currentDraft ?? origParsed;
  const current = formatPromptText(draftSource).trim();
  const instruction = (params.userInstruction ?? '').trim();
  const cleanBonusPrompt = (params.bonusThemePrompt ?? '').trim();

  const origCharNames = (origParsed.characters ?? []).map(c => c.name.trim()).filter(Boolean);
  const draftCharNames = (params.currentDraft?.characters ?? []).map(c => c.name.trim()).filter(Boolean);
  const draftCharsChanged =
    Boolean(params.currentDraft) &&
    (origCharNames.length !== draftCharNames.length ||
      origCharNames.some((name, idx) => name !== draftCharNames[idx]));

  const lines = [
    '【本次只重写这张画集特典盲盒的提示词】',
    ...(bonusMeta
      ? [
          `【重要：本张是画集特典盲盒「${bonusMeta.title}」】重写时必须保留该特典主题的核心视觉媒介、服饰/变身设定与氛围调性，不要退化成普通正文插图，也不要套用正文漫画分格（除非该特典主题本身明确要求多格连拍）。`,
        ]
      : []),
    instruction
      ? '请以这张特典原本对应的画面与设定为基础，**严格按照下方【用户的修改要求】调整并重写提示词**。'
      : draftCharsChanged
        ? '用户已在当前草稿中调整了本张特典的出镜角色，请基于原本设定与下方【当前草稿】里的角色名单重新编排画面与互动。'
        : '请把这张特典的提示词重写得更准确、更细腻、更有画面氛围，同时保留它原有的特典主题设定。',
    '除用户明确要求改动的构图、表情、动作或细节外，角色固定外貌与既有主题特征保持准确一致。',
    'images 数组必须恰好返回 1 项。',
  ];

  if (bonusMeta && cleanBonusPrompt) {
    lines.push('', `【本张画集特典「${bonusMeta.title}」原始风格指引（重写时请继续遵守）】：`, cleanBonusPrompt);
  }
  if (draftCharsChanged && draftCharNames.length) {
    lines.push(
      '',
      `【用户已指定的出镜角色名单（必须全部保留在重写后的画面与 characters 中）】：${draftCharNames.join('、')}`,
    );
  }
  if (instruction) {
    lines.push('', '【用户的明确修改要求（最高优先级，必须落实到重写后的 tag 与 nl 中）】：', instruction);
  }
  if (current) {
    lines.push(
      '',
      params.currentDraft
        ? '这张特典当前的编辑草稿（请以此草稿的内容与角色名单为基准进行重写）：'
        : '这张特典当前的提示词（要重写的就是它，画面以它为基准）：',
      current,
    );
  }
  return lines.join('\n');
}
