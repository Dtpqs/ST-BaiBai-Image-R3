import type { Orientation } from '@/backends/size';
import { parseImageTagContent, parseImageTags } from '@/st/imageTagRegex';

/**
 * 嬷系三档导演模式（`嬷嬷通用` / `嬷C专用` / `嬷U专用`）动态摄影、分层视角、全性向 NSFW 与局部身体特征防污染引擎（V6.2）。
 *
 * 核心物理铁律（100% 物理隔离，不影响默认模式与漫画分镜）：
 * 1. 嬷C / 嬷U 机位智能分层（守死焦点主角正脸 + 绝不硬拗翻车）：
 *    - 轻互动（伸手捏下巴/按手腕/摸脸/口交俯视）：性别专属第一人称 POV（`female pov` / `male pov` + `pov hands`，严禁裸 `pov` 与 `pov crotch`）；
 *    - 复杂全身交合（女上骑乘、BL/GL 互压、四爱 pegging、后入等）：不硬写易触发男上翻车的 `female pov + out of frame`，
 *      改为电影级「前景不露脸背影/局部肢体入画 + 斜俯/斜仰聚焦主角正脸」（互动方仍放 `characters[1]` 无脸隔离块，不露正脸）；
 * 2. 全性向防避车与解剖隔离：BG / BL (`2boys, yaoi`) / GL (`2girls, yuri`) / 四爱 (`pegging, strap-on`) / 双性非常规设定全覆盖，
 *    完整保留防避车具体词表，所有器官与道具 100% 锁进拥有者的 `characters[].tag`；
 * 3. 微表情按角色性别与人设气质分流（隐忍硬朗失控 vs 委屈柔弱泪眼），防把男角色无脑画娘；
 * 4. 适量物理配光：日常给 1 个贴合环境的干净光源，仅在剧情明确有月夜/烛火/戏剧氛围时适量补 1 个辅助光。
 */

export type MomoModeVariant = 'momo' | 'momo_c' | 'momo_u';

export function isMomoModeId(id: string): id is MomoModeVariant {
  return id === 'momo' || id === 'momo_c' || id === 'momo_u';
}

interface MomoAngleFlavor {
  id: string;
  label: string;
  markerRegex: RegExp;
  guide: string;
}

const MOMO_CAMERA_FLAVORS: readonly MomoAngleFlavor[] = [
  {
    id: 'pov_high_angle',
    label: '高位俯视压迫 / 抬眼对视 (High-Angle Looking Down + Direct Gaze)',
    markerRegex: /\bfrom above\b/i,
    guide:
      '从上方俯视焦点主体（`from above, depth of field, bokeh`，躺姿用 `medium shot` / `upper body` 避免与 `cowboy shot` 透视打架）；轻手部触碰/口交俯视可用 `female pov` 或 `male pov, pov hands`；若是女上骑乘、BL/GL 互压等全身交合，改用斜上方镜头让前景互动方以不露脸背影/腰臀腿入画（不硬写 `female pov + female out of frame`，防止底模翻成男上）。',
  },
  {
    id: 'pov_low_angle',
    label: '低位仰视张力 / 居高垂眸 (Low-Angle Looking Up + Dominant/Restrained Gaze)',
    markerRegex: /\bfrom below\b/i,
    guide:
      '低机位往上仰望焦点主体（`from below, foreshortening, depth of field, bokeh`），凸显颈线、喉结、胸腹腰腿曲线与垂眸睨视镜头的神态（`looking down, looking at viewer`）；主体在上跨坐/压制时张力极强（女上仰视可用 `cowgirl position, girl on top`；男上仰视严禁 `cowgirl position`，用 `boy on top, straddling, upright straddle`）。',
  },
  {
    id: 'dutch_close_tension',
    label: '微倾呼吸感近景 (Dutch Angle Intimate Close-Up)',
    markerRegex: /\bdutch angle\b/i,
    guide:
      '打破死板水平线，采用失衡微倾近景（`dutch angle, close-up` 或 `medium shot, depth of field, blurry background, bokeh`），把主体的神情张力与锁骨/衣领/敏感触碰点框入极具呼吸感的斜向构图，避开平庸正侧面 `from side`！',
  },
  {
    id: 'over_shoulder_back',
    label: '背后/越肩颈线回眸 (From Behind / Over-Shoulder Look-Back)',
    markerRegex: /\bfrom behind\b|\blooking back\b/i,
    guide:
      '仅当贴合动作时采用背后/斜后方视角（`from behind, looking back, looking at viewer, depth of field, bokeh`），拍出泛红耳根、后颈/蝴蝶骨/腰窝曲线与越过肩膀回望镜头的眼神（后入 `sex from behind` / `doggystyle` / `pegging` / 背后环抱尤佳）。',
  },
  {
    id: 'cg_zoom_inset',
    label: 'CG主画面 + 1个微距细节浮窗 (80% Main CG + Single Macro Zoom Inset)',
    markerRegex: /\bzoom layer\b|\binset\b/i,
    guide:
      '精修 CG 演出：80% 主画面完整呈现主体正脸神情与身姿，角落叠 1 个无台词特写浮窗放大咬唇、眼尾、喉结汗珠或交合/触碰敏感点；Base.tag 写 `multiple views, zoom layer`（不加白边框 `white border`、不加漫画文字气泡）。',
  },
];

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function detectRecentMomoFlavorIds(recentRawMessages: readonly string[]): string[] {
  const found = new Set<string>();
  for (const mes of recentRawMessages) {
    if (!mes) continue;
    for (const raw of parseImageTags(mes)) {
      const content = parseImageTagContent(raw);
      const text = `${content.tag} ${content.nl}`;
      for (const f of MOMO_CAMERA_FLAVORS) {
        if (f.markerRegex.test(text)) found.add(f.id);
      }
    }
  }
  return [...found];
}

export function buildMomoDirectorNote(opts: {
  variant: MomoModeVariant;
  charName: string;
  userName: string;
  recentRawMessages: readonly string[];
  rng?: () => number;
}): string {
  const rng = opts.rng ?? Math.random;
  const recentIds = new Set(detectRecentMomoFlavorIds(opts.recentRawMessages));
  const pool = MOMO_CAMERA_FLAVORS.filter(f => !recentIds.has(f.id));
  const candidates = shuffleWithRng(pool.length >= 2 ? pool : MOMO_CAMERA_FLAVORS, rng);
  const first = candidates[0];
  const second = candidates[1] ?? candidates[0];

  const charLabel = opts.charName.trim() || '角色';
  const userLabel = opts.userName.trim() || '玩家主控';

  const lines: string[] = ['【嬷系审美凝视 · 本轮最高优先级镜头、分层视角与防避车全性向铁律】'];

  if (opts.variant === 'momo_u') {
    lines.push(
      `1. 【嬷U专用 = 焦点与正脸 100% 锁死主控「${userLabel}」】（绝对铁律）：`,
      `   - **正脸唯一**：画面唯一露正脸的主角永远是玩家主控「${userLabel}」（放 \`characters[0]\`；未建档须先在 \`changes\` 输出 \`field:"new"\` 建档）！互动方「${charLabel}」绝不露正脸（严禁双人左右 \`from side\` 并排侧面图）！`,
      `   - **三档物理隔离**：`,
      `     • 无肢体接触时：哪怕「${charLabel}」同室说话，画面也严禁出现「${charLabel}」（Base 写 \`solo\`，\`characters[]\` 只有 \`[${userLabel}]\` 1 项）。`,
      `     • 轻触碰/手部压制/口交俯视：Base 计入双方人数并按「${charLabel}」真实性别写 \`male pov\` 或 \`female pov\` + \`pov hands\` + \`male/female out of frame\`（严禁裸 \`pov\` 与 \`pov crotch\`），同时在 \`characters[1]\` 为「${charLabel}」建无脸局部隔离块（写清性别 + \`faceless male/female, head out of frame\` 与入镜部位真实肤色、体型、纹身/疤痕/饰品/衣袖款式）。`,
      `     • 复杂全身交合（骑乘/跨坐/BL或GL互压/四爱pegging/后入等）：**不硬拗 \`pov\` 与 \`out of frame\`**（避免 NAI 翻成错误上下位或抹掉下半身）！改为电影级斜俯/斜仰镜头：焦点锁死「${userLabel}」正脸，前景用「${charLabel}」的**不露脸背影、腰臀腿或局部肢体**（放 \`characters[1]\`，写清性别 + \`faceless, head out of frame\` 或 \`from behind\` + 真实肤色/入镜发色/纹身/衣着与所属器官/道具 + \`source#/target#\`）稳稳完成物理互动！`,
    );
  } else if (opts.variant === 'momo_c') {
    lines.push(
      `1. 【嬷C专用 = 焦点与正脸 100% 锁死核心角色「${charLabel}」】（绝对铁律）：`,
      `   - **正脸唯一**：画面唯一露正脸的主角锁死当前核心非玩家角色（如「${charLabel}」，放 \`characters[0]\`，剔除路人/无关 NPC）！互动方「${userLabel}」绝不露正脸（严禁双人左右 \`from side\` 并排侧面图）！`,
      `   - **三档物理隔离**：`,
      `     • 独处/无肢体接触时：Base 写 \`solo\`，\`characters[]\` 只有 \`[角色]\` 1 项，严禁凭空加画外手！`,
      `     • 轻触碰/手部压制/口交俯视：Base 计入双方人数并按「${userLabel}」真实性别写 \`female pov\` 或 \`male pov\` + \`pov hands\` + \`female/male out of frame\`（严禁裸 \`pov\` 与 \`pov crotch\`），同时在 \`characters[1]\` 为「${userLabel}」建无脸局部隔离块（未建档先 \`field:"new"\` 建档；写清性别 + \`faceless female/male, head out of frame\` 与入镜部位真实肤色、手型、纹身/疤痕/美甲/饰品/衣袖款式）。`,
      `     • 复杂全身交合（女上骑乘/跨坐/BL或GL互压/四爱pegging/后入等）：**不硬拗 \`female pov + female out of frame\`**（极易被 NAI 翻成男上！）！改为电影级斜俯/斜仰镜头：焦点锁死「${charLabel}」仰躺或受制的正脸，前景用「${userLabel}」的**不露脸背影、长发或跨坐的腰臀大腿**（放 \`characters[1]\`，写清性别 + \`faceless, from behind\` 或 \`head out of frame\` + 真实肤色/入镜发色/纹身/下装与所属器官/道具 + \`source#/target#\`）稳稳完成物理互动！`,
    );
  } else {
    lines.push(
      `1. 【嬷嬷通用 · 单双人自由切换 & 分层视角防污染】：`,
      `   - 单人高光拍单人氛围特写（无接触不塞画外手）；双人亲密优先立体错位同框（坐腿上、背后环抱、高低差斜俯/斜仰，避开 \`from side\` 正侧面站桩）；轻手部互动可用性别专属 POV（\`female pov\` / \`male pov\`，严禁裸 \`pov\` 与 \`pov crotch\`），复杂全身交合采用立体斜角机位避免 POV 翻车；凡画外局部入镜均在 \`characters[1]\` 建带性别与真实肢体特征的无脸隔离块！`,
    );
  }

  const avoidLine =
    recentIds.size > 0
      ? `2. 跨楼层镜头换新（上一楼已用过【${MOMO_CAMERA_FLAVORS.filter(f => recentIds.has(f.id))
          .map(f => f.label)
          .join('、')}】，本楼换用下方新推荐镜头；同楼多图张张不同视角）：`
      : `2. 本轮镜头语言推荐（结合正文真实体位优先从下方两款视角中择一发挥；同楼多图张张不同视角）：`;

  lines.push(
    avoidLine,
    `   ① ${first.label}：${first.guide}`,
    `   ② ${second.label}：${second.guide}`,
    '3. 【防避车 & 全性向 NSFW 铁律（BG / BL / GL / 四爱 / 非常规设定全覆盖）】：正文含前戏、半脱或性爱时严禁回避或上移裁成安全大头照！① 诚实写出关系与行为词（BG `1boy, 1girl` / BL `2boys, yaoi` / GL `2girls, yuri` / 多人；行为词 `vaginal, anal, oral, fellatio, irrumatio, cunnilingus, tribadism, frottage, handjob, fingering, pegging, strap-on, sex from behind, doggystyle, missionary, straddling`）+ 感官热感（`sweat, shiny skin, saliva trail, trembling, pre-cum, pussy juice, cum`）；② 体位严格服从客观物理上下与相机高度（女上俯拍男下严禁写 `cowgirl position`，改用斜俯机位 + `straddling` + 明确谁躺谁跨坐）；③ `Base.tag` 严禁放生殖器词，所有解剖特征与道具（含双性/扶她/`strap-on`等正文设定）100% 锁进拥有者自己的 `characters[].tag` 并用 `source#/target#` 绑定施受；④ 微表情按角色性别与气质选 2～3 个（男角色/克制攻气优先 `furrowed brows, clenched teeth, biting lip, half-closed eyes, sharp gaze, red ears, heavy breathing`，避免无脑堆叠柔弱泪眼词把男生画娘）。',
    '4. 【适量配光】：日常场景写 1 个贴合环境的干净光源（`window light`、`indoor lighting`、`soft lighting`），仅在正文明确描写月夜、烛火或戏剧逆光时再适量补 1 个辅助光影；颜色落回具体景物与材质，不在 Tag 或 NL 中堆叠多层染色光。',
  );

  return lines.join('\n');
}

/**
 * 按当前模式生成严格同构的 JSON 示例（躺姿俯拍用 `medium shot` 不与 `cowboy shot` 冲突；男角表情克制硬朗不画娘；光线克制适量）。
 */
export function buildMomoSampleImage(opts: {
  variant: MomoModeVariant;
  userName?: string;
  charName?: string;
  nlOn: boolean;
  hasLibrary: boolean;
  lockedSize: Orientation | null;
  rng?: () => number;
}): Record<string, unknown> {
  const rng = opts.rng ?? Math.random;
  const uName = opts.userName?.trim() || '主控';
  const cName = opts.charName?.trim() || '沈清晏';

  if (opts.variant === 'momo_u') {
    const uSamples: Array<Record<string, unknown>> = [
      {
        position: 'P2',
        tag: '1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, upper body, depth of field, blurry background, bokeh, bedroom, moonlight, hand on cheek, lifting chin, waist grab',
        ...(opts.nlOn
          ? {
              nl: 'First-person male POV looking down in a quiet moonlit bedroom with shallow depth of field: a large tattooed hand reaches from out of frame to cradle her cheek while his other forearm steadies her waist.',
            }
          : {}),
        characters: [
          {
            name: uName,
            tag: 'girl, long black hair, red eyes, off-shoulder shirt, collarbone, blush, red ears, watery eyes, upturned eyes, parted lips, heavy breathing, looking at viewer, target#lifting chin, target#waist grab',
            ...(opts.nlOn
              ? {
                  nl: `${uName} gazes straight up at the viewer with damp upturned eyes, flushed cheeks, and slightly parted lips.`,
                }
              : {}),
          },
          {
            name: cName,
            tag: 'boy, faceless male, head out of frame, pale skin, muscular forearm, large hands, tattoo on hand, silver watch, rolled-up black shirt sleeves, source#lifting chin, source#waist grab',
            ...(opts.nlOn
              ? {
                  nl: `Only ${cName}'s pale tattooed hand, silver watch, and rolled-up black sleeve enter from out of frame to lift her chin and hold her waist, his head completely outside the frame.`,
                }
              : {}),
          },
        ],
        size: opts.lockedSize ?? 'portrait',
      },
      {
        position: 'P2',
        tag: '1girl, solo, dutch angle, medium shot, depth of field, blurry background, bokeh, window light, indoors, leaning against wall',
        ...(opts.nlOn
          ? {
              nl: 'Tilted close medium shot with shallow bokeh and clean window light across the interior wall, capturing her alone in an unguarded moment.',
            }
          : {}),
        characters: [
          {
            name: uName,
            tag: 'girl, long black hair, red eyes, unbuttoned shirt, collarbone, blush, half-closed eyes, biting lip, sideways glance, looking at viewer',
            ...(opts.nlOn
              ? {
                  nl: `${uName} leans back alone beside the wall, biting her lower lip gently while glancing toward the camera.`,
                }
              : {}),
          },
        ],
        size: opts.lockedSize ?? 'portrait',
      },
    ];
    return uSamples[Math.floor(rng() * uSamples.length)] ?? uSamples[0];
  }

  if (opts.variant === 'momo_c') {
    const cSamples: Array<Record<string, unknown>> = [
      {
        position: 'P2',
        tag: '1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, medium shot, depth of field, blurry background, bokeh, moonlight, lying on bed, wrist grab, shirt pull',
        ...(opts.nlOn
          ? {
              nl: 'First-person female POV looking down onto rumpled linen sheets in quiet moonlight with shallow bokeh: slender hands reaching from out of frame tug his loosened collar and pin one wrist beside the pillow.',
            }
          : {}),
        characters: [
          {
            name: cName,
            tag: 'boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, furrowed brows, biting lip, half-closed eyes, red ears, heavy breathing, looking at viewer, lying on back, target#wrist grab',
            ...(opts.nlOn
              ? {
                  nl: `${cName} lies back beneath the viewer with an open shirt and damp collarbone, brows furrowed and jaw tense as he gazes up through half-closed eyes.`,
                }
              : {}),
          },
          {
            name: uName,
            tag: 'girl, faceless female, head out of frame, pale skin, slender hands, black nail polish, silver ring, white lace cuffs, reaching out, source#wrist grab, source#shirt pull',
            ...(opts.nlOn
              ? {
                  nl: `Only ${uName}'s pale slender hands with black nail polish, a silver ring, and white lace cuffs enter from out of frame, her head and hair completely outside the frame.`,
                }
              : {}),
          },
        ],
        size: opts.lockedSize ?? 'portrait',
      },
      {
        position: 'P2',
        tag: '1boy, solo, male focus, from below, foreshortening, cowboy shot, depth of field, bokeh, indoor lighting, loosening tie',
        ...(opts.nlOn
          ? {
              nl: 'Low-angle foreshortened shot under clean indoor lighting with soft background bokeh, focusing solely on him from below.',
            }
          : {}),
        characters: [
          {
            name: cName,
            tag: 'boy, long silver hair, pale blue eyes, dark suit, unbuttoned collar, loosening tie, throat, furrowed brows, sharp gaze, half-closed eyes, looking down, looking at viewer',
            ...(opts.nlOn
              ? {
                  nl: `${cName} tugs his tie loose with one hand, gazing down directly into the lens with restrained intensity.`,
                }
              : {}),
          },
        ],
        size: opts.lockedSize ?? 'portrait',
      },
    ];
    return cSamples[Math.floor(rng() * cSamples.length)] ?? cSamples[0];
  }

  // momo 通用：立体错位双人 / 性别专属 POV 局部隔离轮换（绝不用 from side，配光克制适量，男角表情克制不画娘）
  const generalSamples: Array<Record<string, unknown>> = [
    {
      position: 'P2',
      tag: '1girl, 1boy, from above, dutch angle, medium shot, depth of field, blurry background, bokeh, bedroom, moonlight, sitting on lap, hugging from behind, neck kiss, sweat',
      ...(opts.nlOn
        ? {
            nl: "High-angle tilted two-shot in a moonlit bedroom with shallow bokeh: one figure sits in the other's lap embraced from behind, angling both expressive faces toward the camera.",
          }
        : {}),
      characters: [
        {
          name: '小雪',
          tag: 'girl, long black hair, blue eyes, off-shoulder dress, bare shoulders, collarbone, blush, half-closed eyes, parted lips, arched back, looking at viewer, target#hugging from behind',
          ...(opts.nlOn
            ? {
                nl: '小雪 tilts her head back with flushed cheeks and parted lips in the foreground embrace.',
              }
            : {}),
        },
        {
          name: cName,
          tag: 'boy, long silver hair, pale blue eyes, unbuttoned shirt, furrowed brows, half-closed eyes, sideways glance, red ears, arms around waist, source#hugging from behind',
          ...(opts.nlOn
            ? {
                nl: `${cName} wraps his arms around her waist from behind, lips brushing near her neck with a dark restrained sideways glance.`,
              }
            : {}),
        },
      ],
      size: opts.lockedSize ?? 'portrait',
    },
    {
      position: 'P2',
      tag: '1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, upper body, depth of field, blurry background, bokeh, window light, grabbing chin',
      ...(opts.nlOn
        ? {
            nl: 'Immersive first-person female POV looking down in clean window light as a slender ringed hand from out of frame lifts his chin.',
          }
        : {}),
      characters: [
        {
          name: cName,
          tag: 'boy, long silver hair, pale blue eyes, open shirt, collarbone, furrowed brows, biting lip, narrowed eyes, red ears, looking at viewer, target#grabbing chin',
          ...(opts.nlOn
            ? {
                nl: `${cName} looks straight up at the viewer with narrowed intense eyes while biting back a breath.`,
              }
            : {}),
        },
        {
          name: uName,
          tag: 'girl, faceless female, head out of frame, pale skin, slender hands, silver ring, reaching out, source#grabbing chin',
          ...(opts.nlOn
            ? {
                nl: `Only ${uName}'s pale ringed hand reaches from out of frame to tilt his chin up, her head completely outside the frame.`,
              }
            : {}),
        },
      ],
      size: opts.lockedSize ?? 'portrait',
    },
  ];
  return generalSamples[Math.floor(rng() * generalSamples.length)] ?? generalSamples[0];
}
