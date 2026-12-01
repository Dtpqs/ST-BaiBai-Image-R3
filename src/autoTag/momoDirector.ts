import type { Orientation } from '@/backends/size';
import { parseImageTagContent, parseImageTags } from '@/st/imageTagRegex';

/**
 * 嬷系三档导演模式（`嬷嬷通用` / `嬷C专用` / `嬷U专用`）动态摄影、第一人称性别专属 POV 与局部身体特征防污染引擎（V6）。
 *
 * 核心物理铁律（100% 物理隔离，不影响默认模式与漫画分镜）：
 * 1. 针对性性别专属 POV：废除泛化裸 `pov` 与高危男向词 `pov crotch`，强制按第一人称观察者的真实性别使用 `female pov` 或 `male pov`；
 * 2. 局部角色块特征精准隔离（根治 NAI 外貌克隆拼接怪 & 根治画错发色/漏画纹身饰品）：
 *    - 无肢体接触时：`characters[]` 仅放被凝视主角 1 人（`solo`）；
 *    - 有手部/肢体/躯干/NSFW 接触时：被凝视主角完整放入 `characters[0]`，同时**必须在 `characters[1]` 为第一视角观察者建立「无脸局部特征隔离块」**：
 *      写明观察者真实性别（`girl`/`boy`）+ `faceless female`/`faceless male, head out of frame`，不写五官眼神（头完全在画外时不写发色以防硬长第二颗头，发丝/后脑入镜时必写准确发色），但**100% 照抄观察者入镜身体部位的一切真实设定特征**（肤色、手型肌肉、纹身、疤痕、痣、美甲、戒指、手表、衣袖/下装款式、以及所属生理性别的生殖器官）；
 * 3. NSFW 体位×视角防反转硬映射：封杀 `cowgirl position + from above` 等在 Danbooru 底模中必触发上下颠倒与性转嫁接的冲突组合。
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
    label: '第一人称俯视压迫 / 湿润仰眸 (Sex-Specific POV Looking Down + Upturned Eyes)',
    markerRegex: /\bfrom above\b/i,
    guide:
      '第一视角从上方低头俯视主体 (`female pov` 或 `male pov, from above, depth of field, bokeh`)，主体在下方正脸仰视镜头 (`looking at viewer, upturned eyes`)；若有触碰/骑乘压制，观察者在 `characters[1]` 用无脸局部块伸出手/跨部入镜（女上俯视男下时严禁写 `cowgirl position`，改用 `straddling` + 男方 `lying, on back`！）。',
  },
  {
    id: 'pov_low_angle',
    label: '第一人称仰视臣服 / 居高垂眸 (Sex-Specific POV Looking Up + Dominant/Restrained Gaze)',
    markerRegex: /\bfrom below\b/i,
    guide:
      '第一视角躺在下方往上仰望主体 (`female pov` 或 `male pov, from below, foreshortening, depth of field, bokeh`)，凸显上方主体的颈线、胸腹腰腿曲线与垂眸睨视镜头的神态 (`looking down, looking at viewer`)；主体骑在观察者身上时（女上用 `cowgirl position, girl on top`；男上严禁写 `cowgirl position`，用 `boy on top, upright straddle`）张力极强！',
  },
  {
    id: 'dutch_close_tension',
    label: '微倾呼吸感近景 (Dutch Angle Intimate Close-Up)',
    markerRegex: /\bdutch angle\b/i,
    guide:
      '打破死板水平线，采用失衡微倾近景 (`dutch angle, close-up` 或 `cowboy shot, depth of field, blurry background, bokeh`)，把主体的湿润眼神、微张唇瓣与锁骨/衣领/敏感触碰点框入极具呼吸感的斜向构图，严禁平庸正侧面 `from side`！',
  },
  {
    id: 'over_shoulder_back',
    label: '背后/越肩颈线回眸 (From Behind / Over-Shoulder Look-Back)',
    markerRegex: /\bfrom behind\b|\blooking back\b/i,
    guide:
      '仅当贴合动作时采用背后/斜后方视角 (`from behind, looking back, looking at viewer, depth of field, bokeh`)，拍出泛红耳根、后颈/蝴蝶骨/腰窝曲线与越过肩膀回望镜头的眼神（后入 `sex from behind` / 背后环抱 / 褪衣尤佳）。',
  },
  {
    id: 'cg_zoom_inset',
    label: 'CG主画面 + 1个微距细节浮窗 (80% Main CG + Single Macro Zoom Inset)',
    markerRegex: /\bzoom layer\b|\binset\b/i,
    guide:
      '女性向精修 CG 演出：80% 主画面完整呈现主体正脸神情与身姿，角落叠 1 个无台词特写小窗放大咬唇、泪痣眼尾、喉结汗珠或交合/触碰敏感点；Base.tag 前置 `1.15::multiple views::, zoom layer, white border`（不加漫画气泡！）。',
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

  const lines: string[] = ['【嬷系审美凝视 · 本轮最高优先级镜头、性别专属POV与局部特征防污染铁律】'];

  if (opts.variant === 'momo_u') {
    lines.push(
      `1. 【嬷U专用 = 角色以第一人称眼睛凝视主控「${userLabel}」】（绝对铁律，违反即作废）：`,
      `   - **正脸与焦点锁死主控**：画面唯一正脸主角永远是玩家主控「${userLabel}」（放 \`characters[0]\`；若「${userLabel}」尚未在【角色固定外貌库】建档，必须先在 \`changes\` 输出 \`field:"new"\` 建完整档案）！身为第一视角镜头的「${charLabel}」绝不能露出正脸（严禁双人左右 \`from side\` 侧面图）！`,
      `   - **无接触 vs 有接触/NSFW 的角色块物理隔离（严防外貌克隆与特征丢失）**：`,
      `     • 若正文中「${userLabel}」独处或未发生肢体接触：画面**严禁出现「${charLabel}」的任何部位**！Base 写 \`1girl, solo\`（或 \`1boy, solo\`），\`characters[]\` 严格只有 \`[{"name":"${userLabel}", ...}]\` 1 项！`,
      `     • 若「${charLabel}」的手、手臂、后脑发丝、躯干或下身入镜触碰/亲吻/与「${userLabel}」发生 NSFW 行为：`,
      `       ① **针对性性别 POV**：核对「${charLabel}」真实性别，在 \`Base.tag\` 计入双方人数并明确写 \`male pov\`（男观察者）或 \`female pov\`（女观察者）+ \`male/female out of frame\`，**严禁裸写泛化 \`pov\`，绝对禁止写 \`pov crotch\`**！`,
      `       ② **\`characters[1]\` 局部特征隔离块（必写！）**：必须在 \`characters[1]\` 为「${charLabel}」单独建一个无脸局部块——**写清性别（\`boy\`/\`girl\`）+ \`faceless male\`/\`faceless female, head out of frame\`**（不写眼神与表情；头完全在画外时不写发色瞳色，若埋颈/低头有发丝入镜则必须照抄「${charLabel}」的真实发色发型！），并**把「${charLabel}」入镜部位的一切人物特征写全**（肤色、大手/肌肉线条、手臂/手背纹身、疤痕、痣、戒指、手表、手套、当前衣袖款式，以及 NSFW 中属于「${charLabel}」自己生理性别的器官 \`penis, erection\` 或 \`pussy\` 与 \`source#/target#\`），绝不允许让 NAI 随机生成错发色或漏掉纹身的路人肢体，也绝不让「${userLabel}」的特征克隆到「${charLabel}」身上！`,
    );
  } else if (opts.variant === 'momo_c') {
    lines.push(
      `1. 【嬷C专用 = 主控「${userLabel}」以第一人称眼睛凝视角色】（绝对铁律，违反即作废）：`,
      `   - **正脸与焦点锁死核心角色**：画面唯一正脸主角锁死当前核心非玩家角色（如「${charLabel}」，放 \`characters[0]\`，剔除路人/无关 NPC 抢镜）！身为第一视角镜头的「${userLabel}」绝不能露出正脸（严禁双人左右 \`from side\` 侧面图）！`,
      `   - **无接触 vs 有接触/NSFW 的角色块物理隔离（严防特征克隆与性转拼接怪）**：`,
      `     • 若角色独处/无肢体接触：Base 写 \`1boy, solo\`（或 \`1girl, solo\`），\`characters[]\` 严格只有 \`[角色]\` 1 项，严禁凭空塞画外手！`,
      `     • 若「${userLabel}」的手、手臂、发梢、大腿或下身入镜触碰/压制/与角色发生 NSFW 行为：`,
      `       ① **针对性性别 POV**：核对「${userLabel}」真实性别（来自主角设定 Persona / 角色库 / 正文），在 \`Base.tag\` 计入双方人数并明确写 \`female pov\`（女主控）或 \`male pov\`（男主控）+ \`female/male out of frame\`，**严禁裸写泛化 \`pov\`，绝对禁止写 \`pov crotch\`**！`,
      `       ② **\`characters[1]\` 局部特征隔离块（必写！）**：若「${userLabel}」未建档先在 \`changes\` 建档，随后**必须在 \`characters[1]\` 为「${userLabel}」单独建一个无脸局部块**——**写清真实性别（\`girl\`/\`boy\`）+ \`faceless female\`/\`faceless male, head out of frame\`**（不写眼神与表情；头完全在画外时不写发色瞳色以防多长一颗头，若低头亲吻有发丝入镜则必须照抄「${userLabel}」的真实发色！），并**把「${userLabel}」入镜部位的人物特征一字不漏写全**（真实肤色、纤细/有力手型、手腕/身上纹身、疤痕、痣、美甲、戒指、手链、衣袖/裙摆/袜子款式，以及 NSFW 中属于「${userLabel}」自己性别的可见器官 \`pussy, thighs\` 或 \`penis\` 与 \`source#/target#\`），彻底切断角色外貌克隆到「${userLabel}」身上的通道！`,
    );
  } else {
    lines.push(
      `1. 【嬷嬷通用 · 单双人自由切换 & 性别专属POV防污染】：`,
      `   - 单人高光拍单人氛围特写（无接触绝不硬塞画外手）；双人亲密既可采用立体错位双人同框（坐腿上、背后环抱、高低差俯仰对视，严禁 \`from side\` 正侧面站桩），也可采用极具代入感的性别专属第一视角（\`female pov\` / \`male pov\`，严禁 \`pov crotch\`）——凡用第一视角局部入镜，必须为画外观察者在 \`characters[1]\` 建立带真实性别、\`head out of frame\` 及入镜部位全部特征（肤色/发色边缘/纹身/饰品/衣袖/所属器官）的局部隔离块！`,
    );
  }

  const avoidLine =
    recentIds.size > 0
      ? `2. 跨楼层镜头换新（上一楼已用过【${MOMO_CAMERA_FLAVORS.filter(f => recentIds.has(f.id))
          .map(f => f.label)
          .join('、')}】，本楼严禁重复同一视角！请结合正文真实体位优先从下方两款镜头语言中择一发挥）：`
      : `2. 本轮镜头语言推荐（告别千篇一律的平视侧面图，结合正文真实体位优先从下方两款视角中择一发挥；同楼多图必须张张不同视角）：`;

  lines.push(
    avoidLine,
    `   ① ${first.label}：${first.guide}`,
    `   ② ${second.label}：${second.guide}`,
    '3. 【NSFW 防上下颠倒 & 防器官错长硬红线】：① 在 Danbooru 中 `cowgirl position` / `girl on top` 强绑定「男在下仰视女上」，因此**当女方在上俯视（`from above`）躺在下方的男方时，绝对禁止写 `cowgirl position` 或 `girl on top`**！必须写 `Base: 1boy, 1girl, male focus, female pov, female out of frame, from above, straddling, vaginal` + 下方男角块 `boy, lying, on back, spread legs, penis, erection, target#vaginal` + 上方女观察者局部块 `girl, faceless female, head out of frame, straddling, thighs, pussy, source#vaginal`！反之男方骑在女方身上仰视男方（`from below, female pov`）时严禁写 `cowgirl position`，用 `boy on top, upright straddle`！② `Base.tag` 严禁放任何生殖器词（`penis / pussy / testicles / breasts` 必须 100% 锁进各自拥有者的 `characters[].tag` 块内）！',
  );

  return lines.join('\n');
}

/**
 * 按当前模式生成严格同构的 JSON 示例（嬷U/嬷C 接触示例强制演示「性别专属 POV + characters[0] 焦点主角 + characters[1] 带性别与肢体特征的无脸局部块」，单人示例演示纯 solo）。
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
        tag: '1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, rim lighting, shadow, bedroom, moonlight, hand on cheek, lifting chin, waist grab',
        ...(opts.nlOn
          ? {
              nl: 'First-person male POV looking down in moonlit shallow depth of field: a large tattooed hand reaches from out of frame to cradle her cheek while his other forearm steadies her waist.',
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
        tag: '1girl, solo, dutch angle, medium shot, depth of field, blurry background, bokeh, window light, shadow, indoors, leaning against wall',
        ...(opts.nlOn
          ? {
              nl: 'Tilted close medium shot with soft bokeh and window light tracing her silhouette, capturing her alone in an unguarded moment.',
            }
          : {}),
        characters: [
          {
            name: uName,
            tag: 'girl, long black hair, red eyes, unbuttoned shirt, collarbone, blush, half-closed eyes, biting lip, sideways glance, looking at viewer',
            ...(opts.nlOn
              ? {
                  nl: `${uName} leans back alone in soft shadow, biting her lower lip gently while glancing toward the camera.`,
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
        tag: '1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, moonlight, shadow, lying on bed, wrist grab, shirt pull',
        ...(opts.nlOn
          ? {
              nl: 'First-person female POV looking down onto rumpled sheets with shallow bokeh: slender hands reaching from out of frame tug his loosened collar and pin one wrist beside the pillow.',
            }
          : {}),
        characters: [
          {
            name: cName,
            tag: 'boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, lying on back, target#wrist grab',
            ...(opts.nlOn
              ? {
                  nl: `${cName} lies beneath the viewer's gaze with an open shirt and damp collarbone, looking straight up with flushed ears and trembling lashes.`,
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
        tag: '1boy, solo, male focus, from below, foreshortening, cowboy shot, depth of field, bokeh, chiaroscuro, dim lighting, loosening tie',
        ...(opts.nlOn
          ? {
              nl: 'Low-angle foreshortened shot in dramatic dim light with soft background bokeh, focusing solely on him from below.',
            }
          : {}),
        characters: [
          {
            name: cName,
            tag: 'boy, long silver hair, pale blue eyes, dark suit, unbuttoned collar, loosening tie, throat, blush, furrowed brows, half-closed eyes, looking down, looking at viewer',
            ...(opts.nlOn
              ? {
                  nl: `${cName} tugs his tie loose with one hand, gazing down directly into the lens with restrained tension.`,
                }
              : {}),
          },
        ],
        size: opts.lockedSize ?? 'portrait',
      },
    ];
    return cSamples[Math.floor(rng() * cSamples.length)] ?? cSamples[0];
  }

  // momo 通用：立体错位双人 / 性别专属 POV 局部隔离轮换（绝不用 from side）
  const generalSamples: Array<Record<string, unknown>> = [
    {
      position: 'P2',
      tag: '1girl, 1boy, from above, dutch angle, cowboy shot, depth of field, blurry background, bokeh, rim lighting, bedroom, moonlight, sitting on lap, hugging from behind, neck kiss, sweat',
      ...(opts.nlOn
        ? {
            nl: "High-angle tilted two-shot in moonlit bokeh: one figure sits in the other's lap embraced from behind, avoiding flat side profiles so both expressive faces remain visible toward the camera.",
          }
        : {}),
      characters: [
        {
          name: '小雪',
          tag: 'girl, long black hair, blue eyes, off-shoulder dress, bare shoulders, collarbone, blush, watery eyes, parted lips, arched back, looking at viewer, target#hugging from behind',
          ...(opts.nlOn
            ? {
                nl: '小雪 tilts her head back with damp lashes and parted lips in the foreground embrace.',
              }
            : {}),
        },
        {
          name: cName,
          tag: 'boy, long silver hair, pale blue eyes, unbuttoned shirt, blush, half-closed eyes, sideways glance, arms around waist, source#hugging from behind',
          ...(opts.nlOn
            ? {
                nl: `${cName} wraps his arms around her waist from behind, lips brushing near her neck while glancing darkly over her shoulder.`,
              }
            : {}),
        },
      ],
      size: opts.lockedSize ?? 'portrait',
    },
    {
      position: 'P2',
      tag: '1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, upper body, depth of field, blurry background, bokeh, window light, shadow, grabbing chin',
      ...(opts.nlOn
        ? {
            nl: 'Immersive first-person female POV looking down in soft window light as a slender ringed hand from out of frame lifts his chin.',
          }
        : {}),
      characters: [
        {
          name: cName,
          tag: 'boy, long silver hair, pale blue eyes, open shirt, collarbone, blush, red ears, upturned eyes, biting lip, looking at viewer, target#grabbing chin',
          ...(opts.nlOn
            ? {
                nl: `${cName} looks straight up at the viewer with upturned damp eyes while lightly biting his lip.`,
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
