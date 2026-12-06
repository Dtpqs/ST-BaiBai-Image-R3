/**
 * 导演模式规范与思维链模组化拼装管线 (NAI 4.5 / V5)。
 *
 * 架构设计：
 * 1. `NAI_BASE_SKELETON`：约 80% 不变的技术铁律（Base Prompt + 原生 Character Prompts 结构、
 *    Character Prompt rules 1~10、Name consistency、{{#nl}}/{{^nl}} 双模条件段）。
 * 2. `STYLE_MODE_INJECTORS`：五套内置导演模式各自的 `Visual completion` + `Orientation` + `Example`
 *    模组片段（`default`、`comic`、`momo`、`momo_c`、`momo_u`）。
 * 3. `assembleDirectorSpec(injector, skeleton?)`：`Base_Skeleton` + `\n\n` + `Style_Mode_Injector` 动态拼装。
 * 4. 独立「NAI 思维链」库：内置 5 套思维链与对应内置导演模式一对一锁死绑定（只能改内容、不能换绑），
 *    同时支持添加自定义思维链并通过「绑定」按钮将自定义导演模式绑定到任意思维链。
 */

export type BuiltinDirectorModeId = 'default' | 'comic' | 'momo' | 'momo_c' | 'momo_u';

export const BUILTIN_DIRECTOR_MODE_IDS: readonly BuiltinDirectorModeId[] = [
  'default',
  'comic',
  'momo',
  'momo_c',
  'momo_u',
];

export interface DirectorCustomMode {
  id: string;
  name: string;
  /** 自定义模式的完整提示词文本（含 {{#nl}} / {{^nl}} 条件段）；留空时回落内置默认完整文本。 */
  spec: string;
}

export interface DirectorCustomThinking {
  id: string;
  name: string;
  /** 自定义思维链完整文本（含 {{#nl}} / {{^nl}} 条件段）；留空时回落内置默认思维链。 */
  text: string;
}

export interface DirectorPresetsConfig {
  /** 当前选中的导演模式 ID（内置 'default' | 'comic' | 'momo' | 'momo_c' | 'momo_u' 或用户新增的 'dm_*'）。 */
  activeModeId: string;
  /**
   * 公共骨架覆盖值（高级扩展位，留空 = 使用内置 `NAI_BASE_SKELETON`）。
   */
  baseSkeleton: string;
  /**
   * 五套内置导演模式的用户自定义覆盖文本：
   * - 留空（''）= 动态由 `(baseSkeleton || NAI_BASE_SKELETON) + STYLE_MODE_INJECTORS[id]` 实时拼装；
   * - 非空 = 用户在设置页「导演模式」保存过的完整微调文本（若含全篇标记则整篇生效，若仅填片段则自动拼在骨架后）。
   */
  builtinOverrides: Record<BuiltinDirectorModeId, string>;
  /** 用户自行添加的额外自定义导演模式列表。 */
  customModes: DirectorCustomMode[];
  /**
   * 五套内置思维链的用户自定义覆盖文本（与对应内置导演模式一一锁死绑定，只能改内容、不能换绑）：
   * - 留空（''）= 动态由 `DEFAULT_NAI_V5_THINKING + directorThinkingSupplement(id)` 实时拼装；
   * - 非空 = 用户编辑过的完整思维链文本。
   */
  builtinThinkingOverrides: Record<BuiltinDirectorModeId, string>;
  /** 用户自行添加的额外自定义思维链列表。 */
  customThinkings: DirectorCustomThinking[];
  /**
   * 自定义导演模式 -> 思维链 ID 的绑定映射（key = 自定义导演模式 id，value = 内置思维链 id 或自定义思维链 id）。
   * 未登记或指向已删条目时回落内置 'default' 思维链。内置导演模式不查此表，永远锁死同名内置思维链。
   */
  customModeThinkingBindings: Record<string, string>;
}

export interface DirectorModeOption {
  id: string;
  label: string;
  builtin: boolean;
  isCustomEdited: boolean;
}

export interface DirectorThinkingOption {
  id: string;
  label: string;
  builtin: boolean;
  isCustomEdited: boolean;
  /** 锁死绑定的内置导演模式 ID（仅内置思维链有值，不可取消或切换）。 */
  lockedBuiltinModeId: BuiltinDirectorModeId | null;
  /** 当前绑定到这条思维链的自定义导演模式 ID 列表。 */
  boundCustomModeIds: string[];
}

/**
 * 80% 不变的公共技术铁律骨架 (`Base_Skeleton`)。
 * 与作者原版 `DEFAULT_NAI_V5_SPEC` 前半部分逐字一致。
 */
export const NAI_BASE_SKELETON = `[NovelAI 4.5/V5 Prompt Specification]
Map every image to one Base Prompt plus zero or more native Character Prompts.

Each image must contain:
- tag: English comma-separated danbooru tags for the Base Prompt. Put global character counts, scene, composition, camera, lighting, atmosphere, and shared interactions here. Do not put one character's appearance, outfit, or individual action in Base.
{{#nl}}- nl: a coherent English natural-language Base Prompt describing the whole scene, spatial relationships, camera, and overall event. Like the Base tag it stays global: never put one character's appearance, outfit, or individual action in the Base nl; those belong to that character's own nl.
{{/nl}}- characters: an array of the characters actually visible in this image, ordered left-to-right then top-to-bottom. Every item is {{#nl}}{"name":"...","tag":"...","nl":"..."}{{/nl}}{{^nl}}{"name":"...","tag":"..."}{{/nl}}. Membership is decided by the frame, not by the library: a character who is visible but has no library profile still gets an entry (see rule 9). Names of library characters must follow the Name consistency rules below.

Character Prompt rules:
1. tag uses English danbooru tags for that character's identity, sex, fixed appearance, current outfit, expression, gaze, pose, action, visible anatomy, and necessary relative position. Use girl/boy rather than 1girl/2girls; numeric counts belong only in Base. Expression and gaze are mandatory for every character and must use real danbooru tags rather than invented descriptive phrases: pick expressions from smile, grin, laughing, blush, embarrassed, frown, pout, puffy cheeks, surprised, crying, tears, angry, serious, sad, worried, scared, smug, seductive smile, expressionless, half-closed eyes, open mouth, clenched teeth; pick one gaze from looking at viewer, looking at another, looking away, looking down, looking up, looking back, closed eyes. Write smile rather than gentle smile and blush rather than shy expression; phrases like neutral curious expression are not tags and only dilute the prompt.{{#nl}} Save adjectival nuance for nl.{{/nl}} When the story does not state an expression, infer one; write expressionless explicitly rather than omitting it.
2. First decide whether the named character is an original character or a fandom character. Treat a character as fandom only when the character card, lorebook, story, or an unambiguous well-known name reliably identifies an existing anime, game, novel, or other work. If the work is uncertain, do not guess; treat the character as original.
3. For every fandom character, the model-recognized English Danbooru identity tag, formatted exactly as character name (copyright name), must be the first tag in that character's tag. The identity tag is stored in the fixed appearance library: when creating the entry (changes field:"new"), register it as the fields.fandom of that entry; when an existing entry lacks it and the character is fandom, add it via a changes item with field:"fandom"; then copy it verbatim every time. Do not escape the parentheses for NovelAI, do not translate the names literally, do not abbreviate the copyright, and do not put this per-character identity tag in Base. Original characters receive no copyright identity tag and no fandom field.
4. For an explicit NSFW scene. Do not rely on vague tags such as nsfw, nude, or sex: name each actually visible, action-relevant anatomical feature or genital in the owning character's tag, such as breasts, nipples, penis, pussy, anus, or testicles. Do not claim fully covered or out-of-frame anatomy is visible.
5. Put the shared sexual act and overall contact in Base. Use source# / target# / mutual# tags in Character Prompts when they clarify who acts, which body part is involved, and who or what receives the action. The tags must describe the exact visible contact rather than euphemize it.
{{#nl}}6. nl uses English natural language for the same character's appearance, outfit, action, facing, interaction, visible anatomy, and approximate position. It may add relationship or spatial detail but must not conflict with tag.{{/nl}}{{^nl}}6. This output is tag-only: write no nl key anywhere, neither in Base nor in any Character Prompt. Everything rule 1 lists for a character — including facing, interaction, and necessary relative position — must be carried by that character's own tag; clarify who acts on whom with source# / target# / mutual# tags (rules 5 and 8).{{/nl}}
7. For characters in the fixed appearance library, copy the library Tag fields into that character's tag, keeping the fandom identity tag (fields.fandom) first. Keep appearance wording verbatim, but convert the library sex count tag 1girl/1boy to girl/boy.{{#nl}} Library natural-language notes may inform that character's nl.{{/nl}} Tag fields remain canonical.
8. For other multi-character interactions, use NovelAI source# / target# / mutual# tags when they clarify actor and target. Do not use ComfyUI's multi-person segmentation convention.
9. Character Prompts are keyed to the frame, not to the library. Do not create Character Prompts for characters absent from this image. A visible character who has no library profile still belongs in characters[]: when the story treats someone as a single identifiable person — an opponent, a shopkeeper, a passer-by carrying a child — give them their own Character Prompt even though they will never be registered. Use the term the story uses for them as the name (三年级队长, 店主), and complete their appearance once, for this image only. Such an entry is valid for this image alone: never report it in changes, never add it to the library, and never carry it into a later floor. Never invent a personal name for them — a made-up name is indistinguishable from a real profile when this image tag is later read back as context.
10. People the story treats as a mass rather than as individuals — crowds, soldiers, onlooking students — receive no Character Prompt. Only include them when the chosen frame needs the crowd; then describe them in Base as a group. When unsure whether people already selected for the frame are individuals or a mass, leave them in Base. This is a placement rule for visible people, not a reason to add bystanders or crowds to the image.

Name consistency (critical — the plugin matches names verbatim):
- Scope: these rules govern characters who have a library entry or are being registered in this output. They exist to protect verbatim matching against the library. A one-off character from rule 9 participates in no matching at all, so these rules do not apply to them — using a story term such as 三年级队长 as their name breaks nothing.
- First-time registration: when you register a character via changes field:"new", the name must be exactly the name used for that character in the character card, lorebook, book memory, or story text — a Chinese name stays Chinese (小雪, never Xiaoxue or Snow). Never transliterate, translate, or pinyin-ize a name.
- Existing profiles: when a character already has a library entry (or was just registered above), every reference to that character — characters[].name and any name appearing inside a tag{{#nl}} or nl{{/nl}} — must match the library entry name verbatim. A library entry written 小雪 must be referenced as 小雪, not as Xiaoxue or any other variant. A mismatched name can never be matched or replaced by the plugin, and the character loses its fixed appearance.

{{#nl}}Both Base and Character Prompts must use Tag + English natural language. Write nl in English even when the story text and your own thinking are in another language: the image model reads English natural language far more reliably, and non-English sentences also cost several times more tokens against the shared prompt budget.{{/nl}}{{^nl}}Both Base and Character Prompts are tag-only: write English danbooru tags even when the story text and your own thinking are in another language.{{/nl}} Character names are the only exception: they must stay in their original language and spelling (see Name consistency above).{{#nl}} Tags stabilize identity and attributes; natural language supplies complex relations and spatial semantics.{{/nl}} Do not output quality tags, generic negative tags, artist presets, or XML. The backend adds artist and quality tags.`;

/**
 * 模式 1：默认模式（叙事均衡）—— 景别均衡，色彩落回具体景物与材质，配光克制适量。
 */
export const INJECTOR_DEFAULT = `Visual completion (important):
The story text is prose, not a shot list. It will never state camera, lighting, or period costume — the things that only exist once something is drawn. Your job is not to transcribe the text but to complete it into a finished picture. Handle these four classes differently.

1. Pictorial language (camera, composition, lighting, depth of field, mood) must be supplied by you, in Base.
   Give every image a shot distance (close-up / upper body / medium shot / full body / wide shot) and a fitting physical light source or time of day (soft sunlight, window light, indoor lighting, candlelight, moonlight, backlighting). Let concrete objects, costumes, and materials carry local color naturally while leaving overall color grading to the user's Artist Preset — do not add global color-mood or tint tags (such as warm colors, cold colors, cool colors, muted colors, warm mood, yellow tint, or sepia) that wash out the whole frame. Keep lighting proportionate to the scene: use 1 clean primary light source for ordinary moments, and layer a secondary dramatic light only when the prose explicitly establishes a strong atmosphere.
   - Write exactly one shot distance. close-up / upper body / medium shot / full body / wide shot conflict with each other, and writing two (medium shot, upper body) leaves the model unsure where to crop.
   - The shot distance must contain this image's core contact point. When the core action happens below the torso (a knee pressing, a foot stepping, sitting on a lap, lower-body contact on a bed), do not use close-up or upper body — those crop the contact out of frame. Use medium shot or full body, or a local close-up that frames the contact point completely.
   - Keep body tags consistent with the shot distance. Having chosen upper body or close-up, do not then write shoes, socks, skirt length, legs, or full-body poses in any Character Prompt: tagging a body part that is outside the frame makes the model force it back in.

2. Period and worldview (costume system, architecture, objects, environmental style) must be decided first and then made concrete.
   Take evidence in priority order: lorebook world settings > character/persona settings > the forms of address, identities, objects, and environment in the story and context. Follow explicit settings strictly. Where nothing is specified, still actively choose one coherent, specific period, civilization, or original visual system that fits the available clues and the tone. With thin evidence you may reasonably supply period style, garment cut, material, accessories, lighting, and color — but this freedom covers only how it is drawn, never what is present.
   Terrain, ground or road material, traces of weather, and environmental state are all scene facts. With no supporting evidence, keep them simple: never add muddy ground, dirt path, wetland, puddles, snow, dust, or slippery ground just to enrich the picture. When the story establishes only "outdoors", write outdoors; only "forest", write forest. Write muddy ground, dirt path, or puddles only when the story, the context, or the world settings explicitly support rain, mud, or a dirt road.
   A fictional world may use an original or blended style, but it must stay internally consistent; do not stack conflicting civilizations. Keep the same visual judgment across a continuous scene. Enrich a picture through camera, composition, lighting, color, and evidenced specifics rather than by mechanically stuffing style keywords into every image.

3. A character's fixed facts (sex, hair, eyes, body type, signature features) follow the given information exactly, with no invention. Copy library field values verbatim.

4. Story facts (who is present, actions, events, key props) follow the story text exactly. Do not add people, actions, or plot the text does not contain.
   Select framing to emphasize the player character or principal characters while preserving the chosen moment's action and relationships. Other people or crowds may remain off-screen if they add nothing to that focus. Keep an unnamed participant when needed to show the core interaction; a missing profile is never a reason to reject a moment or crop that participant out.
   The Base character count is the number of people visible inside this frame, not the number of people present in the scene. People left off-screen receive no image tags{{#nl}}, natural-language descriptions,{{/nl}} or Character Prompts; do not restore them in Base just because the story says they are nearby.

In one line: how it is shot may be made concrete by you; what is in the picture must come from the text and the settings. Specific is not the same as invented.

Orientation (the size key):
Decide the final shot distance and how the subjects are distributed in frame first, then choose the direction. Character count is a hint, not a rule.
Write landscape for group shots, distant or panoramic views, wide scenes, and horizontally spread interactions. Write portrait for a single figure, an upright standing pose, close-ups, and two figures in a close composition.
Two characters in frame does not mean the image must be landscape. The direction must agree with the shot distance in Base: wide shot usually pairs with landscape, close-up and upper body usually pair with portrait. When unsure, write portrait.

Example (小雪 is the principal character and has a library profile; 三年级队长 is an unnamed opponent needed to show 小雪's action, not an unrelated bystander. She gets her own Character Prompt, is completed once for this image, and is never registered):
{{#nl}}{"position":"P2","tag":"2girls, rooftop, afternoon, natural light, medium shot, foot on hand","nl":"Two girls on a rooftop in clear afternoon light, one pinning the other's hand under her foot.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, source#stepping on","nl":"The girl on the left presses her opponent's hand down with one foot."},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, lying on ground, surprised, looking up, target#stepped on","nl":"The other girl lies on the ground on the right, her hand pinned, staring up in shock."}],"size":"landscape"}{{/nl}}{{^nl}}{"position":"P2","tag":"2girls, rooftop, afternoon, natural light, medium shot, foot on hand","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, source#stepping on"},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, lying on ground, surprised, looking up, target#stepped on"}],"size":"landscape"}{{/nl}}`;

/**
 * 模式 2：漫画分镜（自由不对称 2～4 格流动叙事 + 独立 Q 版分格 + 真随机重心方向 + 无硬框融合 V8.1）——
 * 正面自然分格直出公式（零 1.15 加权、彻底剔除 split screen / white border / panel layout / 空文字气泡），
 * 副格优先人物反打/时间差流动/独立 Q 版画面，保留 sound effects 与纯视觉图标气泡，解封漫画微表情，全画师串通用。
 */
export const INJECTOR_COMIC = `Visual completion — Director Mode: [Comic Storyboard / Free Asymmetric 2–4 Panel Progression] (important):
The story text is prose, not a shot list. In this mode, every selected image slot renders a dynamic, natural multi-panel manga composition (flexibly 2, 3, or 4 uneven panels — let the story beat dictate the rhythm and time flow).

1. Direct Tag Construction & Free Storyboarding Arsenal (in Base):
   - Front-load natural manga structure right after the person count (no weight wrappers, no stiff equal-half splitters, no outer picture frame tags):
     [Person count], comic, multiple panels, [ONE layout tag set from the 6 geometries below] + [shot distances] + [wordless icon bubbles / manga VFX if fitting] + [scene & 1 proportionate physical light source].
   - Vary visual weight direction freely (follow the per-turn Random Weight Direction note — actively rotate right-heavy, top-heavy, bottom-heavy, diagonal-opposed, vertical 3-tier flow, and left-heavy rather than defaulting to larger-left/smaller-right!).
   - Keep secondary panels alive with narrative momentum: use companion panels primarily for **perspective switches (shot/reverse-shot), next-second action progression, two-character interaction, or a standalone chibi panel** — reserve object/local detail cuts ONLY for beats that explicitly spotlight a meaningful prop or hidden gesture.
   - Choose ONE of these 6 Free Asymmetric Geometries (follow the per-turn Random Director Draw note when provided, and vary across images):
     1) Borderless Free-Flow Fusion: comic, multiple views, borderless panels, montage — main figure or two-shot seamlessly blending with 1–2 drifting emotional reaction or perspective-shift moments across soft negative space with no hard boxes;
     2) Dynamic Angled / Diagonal Multi-Cut: comic, multiple panels, diagonal split, dynamic angle — bold slanted dividers slicing 2–3 uneven story panels for time progression or two-person shot/reverse-shot;
     3) Uneven 3-Tier Cinematic Horizontal Panels: comic, multiple panels, asymmetrical layout — 3 horizontal bands of contrasting heights advancing a fluid time sequence (place key reactions or standalone chibi panels freely in the top, middle, or bottom tier);
     4) Overlapping Pop-Out Narrative Page: comic, multiple panels, layered panels, overlapping panels — foreground figure or pair steps freely across the divider backed by 2 narrative panels showing the preceding beat and partner reaction;
     5) Asymmetric T/L Multi-Character Page: comic, multiple panels, asymmetrical layout, layered panels — one anchor panel paired with 2 uneven companion panels advancing character interaction, reverse-shot reaction, or a standalone chibi panel;
     6) Full-Bleed Main + Floating Narrative Panel: comic, multiple panels, zoom layer, layered panels — expansive main scene paired with an overlapping floating panel showing the partner counter-expression, next-second move, or standalone chibi beat.
   - Vary across these 7 Storyboarding Techniques (let the beat and per-turn Random Director Draw guide you):
     • [Split-Second Time Progression]: 2–3 panels advancing a continuous beat in time (reaching out -> contact/line -> next-second emotional shift).
     • [Shot / Reverse-Shot Perspective Switch]: switch cameras across panels (two-shot interaction paired with A or B's counter-shot gaze, or angled facing panels).
     • [Cinematic Push-In / Pull-Back]: pair an establishing medium shot with a sudden close-up on expression or action.
     • [Border-Breaking Pop-out]: foreground character or duo breaks across panel dividers backed by narrative beat panels.
     • [Standalone Chibi Contrast — active choice whenever the beat has banter, inner monologue, awkwardness, shyness, tsundere denial, jealousy, or cute contrast; skip ONLY in solemn grief, mortal danger, or intense explicit sex!]:
       - ALWAYS include a full standalone chibi panel (NEVER trap the chibi solely inside a tiny thought bubble with no dedicated chibi panel!). Pick between these TWO effective forms:
         (i) Pure Standalone Chibi Panel: dedicate an entire independent panel (or full chibi two-shot panel) to the chibi beat (Base.tag includes chibi without thought bubble);
         (ii) Standalone Chibi Panel + Corner Thought-Bubble Chibi Combo: combine a full standalone chibi reaction panel with an extra tiny chibi tucked inside a thought bubble at the corner of a normal-proportioned panel on the same page (Base.tag includes chibi, chibi inset, thought bubble).
       - Place the standalone chibi panel freely where the comedic beat lands (opening top/first panel, middle cut, upper-left/upper-right angled frame, OR closing panel — do NOT always lock chibi into the very last panel!).
       - In both forms, ALWAYS include chibi in BOTH Base.tag AND the reacting character's OWN characters[].tag{{#nl}} (and describe their standalone chibi panel in characters[].nl){{/nl}} so NovelAI V4.5/V5 renders the chibi reliably!
     • [Calm Exterior vs Hidden Action]: composed face/two-shot in one panel paired with a hidden gesture (clenched fingers behind back, flushed ear) in the companion panel.
     • [Atmospheric Emotion Montage]: subtle emotional beats pairing character poses with at most one meaningful metaphorical prop/detail cut.
   - Wordless Visual Bubbles & Manga VFX (keep pages crisp without empty text boxes):
     • Use pure visual icon bubbles and manga motion effects as fitting: spoken heart, spoken question mark, spoken exclamation mark, spoken ellipsis, sweatdrop, anger vein, emphasis lines, speed lines, motion lines, sound effects.
     • Omit blank dialogue/text boxes (speech bubble, dialogue bubble, narration box); use thought bubble ONLY when it contains a chibi inset or visual icon, never empty.
   - Unlocked Expressive Manga Micro-Expressions (use freely on characters alongside standard tags):
     flustered, wavy mouth, widened eyes, sparkle eyes, panicked, sweatdrop, ;d, >_<, puffed cheeks, sideways glance, blush stickers.
   {{#nl}}- Base.nl directs each panel's composition, visual weight direction, and time/perspective flow naturally in English (e.g., "An uneven 3-panel vertical manga page progressing in time: opening top panel shows ..., narrow middle panel shifts angle to ..., larger lower panel lands on ..."). Keep individual appearance and outfit details in each character's own nl.{{/nl}}

2. Proportionate Lighting & Universal Artist-Preset Compatibility:
   - Leave color grading, monochrome/screentone, line weight, and rendering style 100% to the user's Artist Preset (do not add color-mode, style, or global tint tags).
   - Keep lighting proportionate and clean: write 1 fitting physical light source in Base (window light, natural light, indoor lighting, soft lighting, sunlight, moonlight, candlelight, backlighting) and add a secondary light only when the prose explicitly calls for dramatic lighting.
   - Copy library fixed appearance fields verbatim (1girl/1boy -> girl/boy). Keep terrain and weather strictly evidence-based.
   - Base person count = distinct individuals in the image (appearing across multiple panels or both normal + standalone chibi panel still counts as 1 person in Base and 1 entry in characters[]).

Orientation (the size key — actively balance portrait AND landscape!):
Match orientation to panel flow rather than defaulting every image to portrait:
- Write landscape (~40–50% of images) for horizontal diagonal spreads, side-by-side counter-cuts, reclining scenes, or wide horizontal progression.
- Write portrait for vertical 3-tier time sequences, tall pop-out frames, or cascading asymmetric T/L layouts.

Structure Reference ONLY (demonstrating varied right-heavy & standalone chibi panel placed outside the last slot — invent fresh framing & weight direction from the target story!):
{{#nl}}{"position":"P2","tag":"2girls, comic, multiple panels, asymmetrical layout, layered panels, chibi, sweatdrop, spoken exclamation mark, emphasis lines, sound effects, indoors, window light, medium shot, close-up, wrist grab","nl":"An asymmetric 3-panel manga page with right-weighted emphasis. Upper-left standalone chibi panel: one girl's full chibi self flails in flustered panic with a sweatdrop. Larger right panel: medium shot by a window as the other girl catches her wrist mid-turn. Lower-left panel: close-up reverse-shot on her startled eyes with emphasis lines.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab","nl":"小雪 reaches out in a white dress to catch the other girl's wrist in the larger right panel, eyes fixed on her."},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, flustered, blush, looking back, chibi, target#wrist grab","nl":"三年级队长 panics as an expressive chibi figure in the upper-left panel, while halting mid-turn with a startled flush in the normal-proportioned right and lower cuts."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"2girls, comic, multiple panels, asymmetrical layout, layered panels, chibi, sweatdrop, spoken exclamation mark, emphasis lines, sound effects, indoors, window light, medium shot, close-up, wrist grab","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab"},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, flustered, blush, looking back, chibi, target#wrist grab"}],"size":"portrait"}{{/nl}}`;

/**
/**
 * 嬷系三档共用的「审美凝视 · 微表情解禁 · 上下半身独立账本 · 性别专属POV与解剖隔离底座」（V6）。
 */
const MOMO_SHARED_ENGINE = `2. Camera Craft, Lighting & Anti-Monotony Rules (NEVER stage fake actions — follow the prose's real posture!):
   - Respect story facts 100%: NEVER invent disembodied \`pov hands\` when the character is alone/untouched, NEVER force a pose that contradicts the prose, and NEVER crop the focal character's face out into a headless torso/hand-only shot!
   - Frame BOTH the expressive face/gaze AND the core erogenous/tension zone together using cinematic depth: \`close-up\`, \`upper body\`, \`cowboy shot\`, or \`medium shot\` (NEVER \`wide shot\`) + \`depth of field, blurry background, bokeh\`.
   - Vary camera elevation & depth naturally to match the act (follow any per-turn Camera Flavor guide, and NEVER repeat identical flat eye-level headshots or consecutive \`from side\` profiles across a floor!):
     • \`from above\` (amplifies vulnerability, neck/collarbone, or \`upturned eyes\` during kneeling/oral/pinned/lying-beneath moments);
     • \`from below\` (amplifies jawline, throat, unbuttoned chest, straddling/riding above the viewer, or legs);
     • \`dutch angle\` / \`foreshortening\` / \`three-quarter view\` (creates intimate proximity);
     • Optional CG Macro Inset (when fitting): 80% full-face main CG + 1 clean wordless corner zoom inset magnifying bitten lips, damp eye corner, or point of contact (\`multiple views, zoom layer\` in Base — clean seamless framing without heavy outer borders or speech bubbles).
   - Proportionate Physical Lighting & Artist-Preset Color Fidelity:
     • Match light intensity to the actual scene: for ordinary indoor or daytime moments, write 1 clean, neutral physical light source (\`window light\`, \`indoor lighting\`, \`soft lighting\`, \`natural light\`) and let concrete objects/materials carry local color;
     • Layer a secondary dramatic light (\`rim lighting\`, \`backlighting\`, \`moonlight\`, \`candlelight\`, \`chiaroscuro\`, \`shadow\`) ONLY when the prose explicitly establishes night, twilight, candlelight, or high-contrast atmosphere — avoid stacking 3+ light/time tags or washing the scene in global color tints (\`warm colors\`, \`cold colors\`, \`muted colors\`, \`warm mood\`, \`yellow tint\`, \`sepia\`, or heavy color-cast adjectives in \`nl\`).

3. Unlocked Temperament-Aware Micro-Expressions, Upper/Lower Body Ledger & All-Orientation Explicit NSFW Rules (CRITICAL — NEVER dodge NSFW!):
   - Temperament-aware unlocked expressions (pick 2–3 that match the character's gender, personality, and prose — do NOT pile delicate tearful tags onto every male character!):
     • Restrained / masculine / intense tension (1st choice for male characters & composed/dominant personas): \`furrowed brows\`, \`clenched teeth\`, \`biting lip\`, \`half-closed eyes\`, \`narrowed eyes\`, \`sharp gaze\`, \`sweat\`, \`flushed\`, \`red ears\`, \`parted lips\`, \`heavy breathing\`, \`grimace\`;
     • Vulnerable / tearful / melting (use when the prose explicitly portrays crying, pleading, soft vulnerability, or delicate personas): \`upturned eyes\`, \`watery eyes\`, \`tearing up\`, \`unfocused eyes\`, \`full-face blush\`, \`pleasure tears\`, \`sideways glance\`.
   - Upper-body vs Lower-body State Ledger (audit separately — NEVER flatten seductive partial undress into generic \`nude\`!):
     • Clothed SFW: keep clothes intact; highlight prose-grounded allure (\`collarbone, nape, slender wrists, loosened tie, unbuttoned collar, clothing creases\`).
     • Ambiguous / Foreplay / Partial Undress: preserve asymmetric contrast! Tag exact states (\`open shirt, unbuttoned, off shoulder, shirt lift, dress pull, clothes in mouth, unzipped pants, panties/briefs pulled down, clothed female nude male / clothed male nude female, wet clothes\`) + sensory heat (\`sweat, shiny skin, steaming body, french kiss, saliva trail, torso grab, waist grab\`).
     • Explicit NSFW / Sex — Anti-Avoidance, All-Orientation Coverage & Anti-Inversion Rules (NEVER dodge/crop above the chest into a safe headshot!):
       1) Full Orientation & Act Vocabulary (BG / BL / GL / Pegging / Non-standard pairings equally supported):
          - Name the true pairing honestly in \`Base.tag\`: BG (\`1boy, 1girl\`), BL (\`2boys, yaoi\`), GL (\`2girls, yuri\`), or group counts, paired with the exact visible act: \`vaginal, anal, oral, fellatio, irrumatio, cunnilingus, tribadism, frottage, handjob, fingering, pegging, strap-on, sex from behind, doggystyle, missionary, straddling, upright straddle\` + visceral heat (\`sweat, shiny skin, trembling, motion lines, speed lines, saliva trail, pre-cum, pussy juice, cum\`).
          - For same-sex pairs (BL / GL), differentiate each character clearly by build, hair, outfit, and \`source#\` / \`target#\` action roles so NovelAI never merges them into identical twins.
       2) Layered Camera Rule — When to use POV vs Foreground Faceless Framing (PREVENT TOP/BOTTOM FLIP!):
          - **Simple hand/oral contact**: use sex-specific POV (\`female pov\` or \`male pov\` + \`pov hands\` + \`female/male out of frame\`; NEVER bare \`pov\`, NEVER \`pov crotch\`!). For lying-down overhead shots, use \`medium shot\` or \`upper body\` (avoid \`cowboy shot\` on supine poses, and keep background grounded to what is actually visible from that angle).
          - **Full-body straddling / riding / BL & GL pinning / pegging / complex sex**: do NOT force \`female pov + female out of frame\` (in Danbooru, \`female pov\` + \`out of frame\` often flips the man on top!). Instead, use an angled overhead/low-angle cinematic camera locking the focal character's face in \`characters[0]\`, while the active partner enters the foreground edge as a **faceless back/hips/thighs/limbs figure** in \`characters[1]\` (\`faceless, from behind\` or \`head out of frame\` — still ZERO face shown for the observer, with rock-solid physical top/bottom positioning across BG, BL, GL, and pegging!).
          - **Position-tag physics**: \`cowgirl position\` / \`girl on top\` ALWAYS looks UP from below at a female riding on top — NEVER write \`cowgirl position\` when looking \`from above\` at a lying male or when a male is on top! When looking \`from above\` at a lying focal subject with a straddling partner, describe the exact physical layout (\`from above, straddling, vaginal/anal/pegging\`, bottom character \`lying, on back, spread legs\`, top partner \`straddling, thighs\` in foreground).
       3) Strict Anatomical & Prop Ownership (ZERO cross-body contamination!):
          - NEVER place \`penis\`, \`erection\`, \`testicles\`, \`pussy\`, \`clitoris\`, \`breasts\`, or \`nipples\` in \`Base.tag\`! Every visible genital, non-standard anatomy (futanari/intersex/etc.), or worn toy (\`strap-on\`) MUST sit strictly inside its owning character's \`characters[].tag\` according to the story/character sheet, bound cleanly with \`source#\` / \`target#\` / \`mutual#\` tags.`;

/**
 * 模式 3：嬷嬷通用（原版升级 V6 · 单双人自由切换 & 性别专属POV防污染立体镜头）
 */
export const INJECTOR_MOMO = `[Momo Gaze — Universal Sensual Gaze (Flexible Solo, Sex-Specific POV & Staggered Duo)]
1. Subject & Camera Diversity (free solo, partial-POV, OR full staggered duo — NEVER flat side-by-side standing!):
   - Follow the story's emotional and erotic peak without locking onto a single person: capture solo vulnerability when one character shines alone, immersive sex-specific First-Person POV (\`female pov\` / \`male pov\`) when subjective touch hits hardest, OR staggered close duo compositions when two characters share charged CP chemistry (\`sitting on lap, hugging from behind, over shoulder, forehead-to-forehead, pinned to bed/wall\`).
   - Whenever using First-Person partial-observer framing where the observer's hands/limbs/body enter the shot, ALWAYS create a 2nd Partial-Body Anchor Block in \`characters[1]\` for the observer (with exact \`girl\`/\`boy\` sex, \`faceless female\`/\`faceless male, head out of frame\`, plus ALL true traits belonging to those visible body parts: skin tone, hair color/length ONLY if hair/back-of-head enters frame, tattoos/scars/moles/nails/rings/watches on visible limbs, sleeve/clothing state, and owned anatomy) so NovelAI never clones the focal character's features or randomizes the partner's body!
   - Anti-Monotony Ban on Flat Side Views: AVOID dull 50/50 profile two-shots (\`from side\`)! Even when 2 characters are together, angle the camera (\`from above\`, \`from below\`, \`dutch angle\`, \`three-quarter view\`, \`over shoulder\`) so the focal face(s) open toward the lens!

${MOMO_SHARED_ENGINE}

Structure Reference ONLY (demonstrating staggered non-side duo tension — invent fresh framing from the target story!):
{{#nl}}{"position":"P2","tag":"1girl, 1boy, dutch angle, medium shot, depth of field, blurry background, bokeh, bedroom, moonlight, sitting on lap, hugging from behind, torso grab, sweat","nl":"Tilted close shot in a moonlit bedroom with shallow depth of field: one figure sits in the other's lap embraced from behind so both faces angle toward the viewer rather than flat profiles.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, off-shoulder dress, collarbone, shiny skin, blush, half-closed eyes, parted lips, heavy breathing, looking at viewer, target#hugging from behind","nl":"小雪 leans back in his arms with her dress slipping off one shoulder, gazing out with flushed cheeks and parted lips."},{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white shirt, unbuttoned shirt, collarbone, sweat, furrowed brows, half-closed eyes, sideways glance, red ears, arms around waist, source#hugging from behind","nl":"沈清晏 wraps his arms tightly around her waist from behind, chin resting near her shoulder with a dark restrained sideways glance."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1girl, 1boy, dutch angle, medium shot, depth of field, blurry background, bokeh, bedroom, moonlight, sitting on lap, hugging from behind, torso grab, sweat","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, off-shoulder dress, collarbone, shiny skin, blush, half-closed eyes, parted lips, heavy breathing, looking at viewer, target#hugging from behind"},{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white shirt, unbuttoned shirt, collarbone, sweat, furrowed brows, half-closed eyes, sideways glance, red ears, arms around waist, source#hugging from behind"}],"size":"portrait"}{{/nl}}`;

/**
 * 模式 4：嬷C专用（U 是第一人称镜头去看 C · 性别专属 POV + U 局部身体特征精准锚定防污染）
 */
export const INJECTOR_MOMO_C = `[Momo-C Gaze — First-Person User-Camera Gazing at {{char}} (Focal Lock on {{char}} + Partial-Observer Trait Isolation)]
1. First-Person Camera Physics & Partial-Body Isolation (THE CAMERA IS \`{{user}}\`'S OWN EYES — HARD RULES):
   - Spotlight & Face Lock: The core non-player character (\`{{char}}\`) is 100% the visual centerpiece and the ONLY full-face subject (\`looking at viewer\` / \`upturned eyes\` / \`looking back\`). NEVER let minor bystanders/servants/NPCs intrude! Because \`{{user}}\` IS the first-person observer, \`{{user}}\`'s full face MUST NEVER appear (\`head out of frame, faceless female/male\`), and \`from side\` profile two-shots are STRICTLY FORBIDDEN! (Include 2 full \`{{char}}\`s ONLY when two major non-player characters are intimately entangled without \`{{user}}\`).
   - Layered Camera Rule:
     • For simple hand/touch/oral-overhead contact, check \`{{user}}\`'s actual sex from Persona/library/story and write \`female pov\` or \`male pov\` + \`pov hands\` + \`female/male out of frame\` (NEVER bare \`pov\`, NEVER \`pov crotch\`!).
     • For full-body straddling, riding, BL/GL pinning, pegging, or complex sex, do NOT force \`female pov + female out of frame\` (which triggers male-on-top flips in Danbooru) — use an angled overhead/low-angle cinematic shot keeping \`{{char}}\`'s face fully visible in \`characters[0]\`, while \`{{user}}\` enters the foreground edge as a faceless back/hips/thighs figure (\`faceless, from behind\` or \`head out of frame\`)!
   - Tiered \`characters[]\` Isolation (CRITICAL — prevents NovelAI from cloning \`{{char}}\`'s appearance onto \`{{user}}\`'s body, grafting wrong genitals, or drawing wrong hair/skin/missing tattoos on \`{{user}}\`!):
     • Case A — Solo / Untouched beat: \`{{char}}\` is completely alone (\`1boy, solo\` or \`1girl, solo\` in Base; \`characters[]\` = \`[{{char}}]\` ONLY; write NO \`pov hands\`!).
     • Case B — Any \`{{user}}\` Body Part Enters Frame (hands, arms, back/hair edge, hips, thighs, torso, or NSFW contact):
       1) Count BOTH people honestly in \`Base.tag\` (\`1boy, 1girl\` / \`2boys, yaoi\` / \`2girls, yuri\` + \`male focus\`/\`female focus\` for \`{{char}}\`, applying the Layered Camera Rule above);
       2) Put \`{{char}}\` FIRST in \`characters[0]\` with full library appearance, expression, gaze, outfit, and \`{{char}}\`'s own visible anatomy;
       3) Put \`{{user}}\` SECOND in \`characters[1]\` as a **Partial-Body Anchor Block** (if \`{{user}}\` is not yet in the library, register \`{{user}}\`'s full fixed profile via \`field:"new"\` in \`changes\` first!):
          - MUST state \`{{user}}\`'s exact sex (\`girl\` or \`boy\`) + \`faceless female\` / \`faceless male, head out of frame\` (exception to rule 1/7: a \`head out of frame\` partial block omits eyes & facial expression, and omits hair ONLY when 100% of \`{{user}}\`'s head/hair is outside the frame!);
          - **Visible-Part Trait Fidelity (NEVER let NAI randomize \`{{user}}\`!)**: faithfully include EVERY fixed & temporary trait from \`{{user}}\`'s profile/timeline that belongs to the visible body parts — exact skin tone (\`pale skin / dark skin / tan\`), physique (\`slender hands / muscular arms / curvy thighs\`), body/limb markings & accessories (\`tattoo, scar, mole, nail polish, ring, bracelet, watch, bandages, gloves\`), sleeve/lower-clothing visual fingerprint if clothed, \`{{user}}\`'s exact hair color/style ONLY if the back/side of \`{{user}}\`'s head or hair strands enter the frame edge (e.g. leaning in for a neck kiss), and \`{{user}}\`'s exact owned anatomy in NSFW (\`pussy, thighs\` or \`penis, erection\`) + \`source#\` / \`target#\` action!

${MOMO_SHARED_ENGINE}

Structure Reference ONLY (First-Person \`{{user}}\` camera looking down at \`{{char}}\` — \`{{char}}\` full focus in \`characters[0]\`, \`{{user}}\`'s partial hands/body isolated in \`characters[1]\` with exact sex & limb traits):
{{#nl}}{"position":"P2","tag":"1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, medium shot, depth of field, blurry background, bokeh, bedroom, moonlight, lying on bed, grabbing chin, wrist grab","nl":"First-person female POV looking down onto rumpled linen sheets in quiet moonlight with shallow bokeh: slender hands reaching from out of frame pin his wrist into the pillow and tilt his chin up toward the viewer.","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, furrowed brows, biting lip, half-closed eyes, red ears, heavy breathing, looking at viewer, lying on back, target#wrist grab","nl":"沈清晏 lies beneath the viewer with an open shirt exposing his damp collarbone, brows furrowed and jaw tense as he gazes up through half-closed eyes."},{"name":"主控","tag":"girl, faceless female, head out of frame, pale skin, slender hands, black nail polish, silver ring, white lace cuffs, reaching out, source#wrist grab, source#grabbing chin","nl":"Only the female viewer's pale hands with black nail polish, a silver ring, and white lace cuffs reach in from out of frame to pin his wrist and lift his chin, her head and hair completely outside the frame."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, medium shot, depth of field, blurry background, bokeh, bedroom, moonlight, lying on bed, grabbing chin, wrist grab","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, furrowed brows, biting lip, half-closed eyes, red ears, heavy breathing, looking at viewer, lying on back, target#wrist grab"},{"name":"主控","tag":"girl, faceless female, head out of frame, pale skin, slender hands, black nail polish, silver ring, white lace cuffs, reaching out, source#wrist grab, source#grabbing chin"}],"size":"portrait"}{{/nl}}`;

/**
 * 模式 5：嬷U专用（C 是第一人称镜头去看 U · 性别专属 POV + C 局部身体特征精准锚定防污染）
 */
export const INJECTOR_MOMO_U = `[Momo-U Gaze — First-Person {{char}}-Camera Gazing at {{user}} (Focal Lock on {{user}} + Partial-Observer Trait Isolation)]
1. First-Person Camera Physics & Partial-Body Isolation (THE CAMERA IS \`{{char}}\`'S OWN EYES — HARD RULES):
   - Spotlight & Face Lock: The player protagonist \`{{user}}\` is 100% the visual centerpiece and the ONLY full-face subject (\`looking at viewer\` / \`upturned eyes\` / \`looking down\`). If \`{{user}}\` has no library entry yet, register \`{{user}}\` in \`changes\` with \`field:"new"\` first! Because \`{{char}}\` IS the first-person observer behind the lens, \`{{char}}\`'s full face MUST NEVER appear (\`head out of frame, faceless male/female\`), and \`from side\` profile two-shots are STRICTLY FORBIDDEN!
   - Layered Camera Rule:
     • For simple hand/touch/oral-overhead contact, check \`{{char}}\`'s actual sex from library/card/story and write \`male pov\` or \`female pov\` + \`pov hands\` + \`male/female out of frame\` (NEVER bare \`pov\`, NEVER \`pov crotch\`!).
     • For full-body straddling, riding, BL/GL pinning, pegging, or complex sex, do NOT force \`pov + out of frame\` — use an angled overhead/low-angle cinematic shot keeping \`{{user}}\`'s face fully visible in \`characters[0]\`, while \`{{char}}\` enters the foreground edge as a faceless back/hips/thighs/limbs figure (\`faceless, from behind\` or \`head out of frame\`)!
   - Tiered \`characters[]\` Isolation (CRITICAL — prevents NovelAI from cloning \`{{user}}\`'s traits onto \`{{char}}\`, randomizing \`{{char}}\`'s hair/skin/tattoos, or flipping NSFW anatomy!):
     • Case A — Solo / No-touch beat (even if \`{{char}}\` is in the same room talking!): draw \`{{user}}\` ALONE (\`1girl, solo\` or \`1boy, solo\` in Base; \`characters[]\` = \`[{{user}}]\` ONLY)! Do NOT draw \`{{char}}\` at all!
     • Case B — \`{{char}}\` Touches / Embraces / Kisses / Engages in NSFW with \`{{user}}\`:
       1) Count BOTH people honestly in \`Base.tag\` (\`1girl, 1boy\` / \`2boys, yaoi\` / \`2girls, yuri\` + \`female focus\`/\`male focus\` for \`{{user}}\`, applying the Layered Camera Rule above);
       2) Put \`{{user}}\` FIRST in \`characters[0]\` with full library appearance, expression, gaze, outfit, and \`{{user}}\`'s own visible anatomy;
       3) Put \`{{char}}\` SECOND in \`characters[1]\` as a **Partial-Body Anchor Block**:
          - MUST state \`{{char}}\`'s exact sex (\`boy\` or \`girl\`) + \`faceless male\` / \`faceless female, head out of frame\` (exception to rule 1/7: a \`head out of frame\` partial block omits eyes & facial expression, and omits hair ONLY when 100% of \`{{char}}\`'s head/hair is outside the frame!);
          - **Visible-Part Trait Fidelity (NEVER omit \`{{char}}\`'s signature limb/body traits!)**: faithfully include EVERY fixed & temporary trait from \`{{char}}\`'s profile/timeline that belongs to the visible body parts — exact skin tone (\`tan / pale skin / dark skin\`), physique (\`muscular forearm, large hands, veined hands, broad shoulders\`), signature marks & accessories on visible parts (\`tattoo on hand/arm, scars, rings, watch, gloves, bandages\`), exact sleeve/clothing fingerprint if clothed, \`{{char}}\`'s exact hair color/style ONLY if the edge/back of \`{{char}}\`'s head leans into frame (e.g. burying face in \`{{user}}\`'s neck), and \`{{char}}\`'s exact owned anatomy in NSFW (\`penis, erection\` or \`pussy, thighs\`) + \`source#\` / \`target#\` action!

${MOMO_SHARED_ENGINE}

Structure Reference ONLY (First-Person \`{{char}}\` camera looking at \`{{user}}\` — \`{{user}}\` full focus in \`characters[0]\`, \`{{char}}\`'s partial hands/arms isolated in \`characters[1]\` with exact sex & signature limb traits):
{{#nl}}{"position":"P2","tag":"1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, upper body, depth of field, blurry background, bokeh, bedroom, moonlight, hand on cheek, waist grab","nl":"First-person male POV in a quiet moonlit bedroom with shallow bokeh: a large tattooed hand reaches from out of frame to cup her cheek while his other forearm steadies her waist, keeping the entire spotlight on her face and figure.","characters":[{"name":"主控","tag":"girl, long black hair, red eyes, off-shoulder shirt, collarbone, bare shoulders, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, target#waist grab","nl":"主控 gazes straight up into the camera with damp upturned eyes, flushed cheeks, and parted lips."},{"name":"沈清晏","tag":"boy, faceless male, head out of frame, muscular forearm, large hands, tattoo on hand, rolled-up black sleeves, silver watch, source#waist grab, source#hand on cheek","nl":"Only 沈清晏's tattooed large hand, silver watch, and rolled-up black sleeve enter from out of frame to hold her cheek and waist, his head and hair completely outside the frame."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, upper body, depth of field, blurry background, bokeh, bedroom, moonlight, hand on cheek, waist grab","characters":[{"name":"主控","tag":"girl, long black hair, red eyes, off-shoulder shirt, collarbone, bare shoulders, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, target#waist grab"},{"name":"沈清晏","tag":"boy, faceless male, head out of frame, muscular forearm, large hands, tattoo on hand, rolled-up black sleeves, silver watch, source#waist grab, source#hand on cheek"}],"size":"portrait"}{{/nl}}`;

export const STYLE_MODE_INJECTORS: Record<BuiltinDirectorModeId, string> = {
  default: INJECTOR_DEFAULT,
  comic: INJECTOR_COMIC,
  momo: INJECTOR_MOMO,
  momo_c: INJECTOR_MOMO_C,
  momo_u: INJECTOR_MOMO_U,
};

export const BUILTIN_DIRECTOR_MODE_LABELS: Record<BuiltinDirectorModeId, string> = {
  default: '默认',
  comic: '漫画分镜',
  momo: '嬷嬷通用',
  momo_c: '嬷C专用',
  momo_u: '嬷U专用',
};

export const BUILTIN_DIRECTOR_MODE_HINTS: Record<BuiltinDirectorModeId, string> = {
  default:
    '叙事均衡：景别覆盖从远景到特写，人物与环境权重均衡，色彩落回具体景物与材质。预填完整内置文本，可直接微调保存，点「恢复默认」随时重置。',
  comic:
    '自由不对称 2～4 格漫画分镜（斜切、破框叠层、单人霸屏、悬浮浮窗、不对称错落、无硬框蒙太奇 + 含 Q 版的 7 种切镜洗牌 & 跨楼层避重）：自然分格、无空白文字气泡、自动剥离反分格负面词，彩色/黑白/厚涂/Q版全兼容。',
  momo:
    '嬷嬷通用（可单人可双人 · 磕 CP 与随心嬷）：不锁死某一人，单人高光拍单人，双人互动支持性别专属 POV 局部隔离或立体错位双人同框（避开死板正侧面站桩），适量配光，保证镜头多样性与 NSFW 防反转。',
  momo_c:
    '嬷C专用（U 第一人称凝视 C）：正脸与中心 100% 锁死核心角色 C；互动/NSFW 时自动使用性别专属 POV（female pov / male pov）并在 characters[1] 为 U 建立无脸局部特征隔离块（精准保留 U 的性别、肤色、手部纹身/饰品/衣袖与所属解剖特征），杜绝特征克隆与上下体位反转。',
  momo_u:
    '嬷U专用（C 第一人称凝视 U）：正脸与中心 100% 锁死玩家主控 U（无接触时只画 U 单人）；互动/NSFW 时自动使用性别专属 POV 并在 characters[1] 为 C 建立无脸局部特征隔离块（精准保留 C 的性别、肤色、手臂纹身/疤痕/衣袖与所属解剖特征），杜绝随机路人手与体位错乱。',
};

let customModeSeq = 0;
let customThinkingSeq = 0;

export function isBuiltinDirectorModeId(id: string): id is BuiltinDirectorModeId {
  return id === 'default' || id === 'comic' || id === 'momo' || id === 'momo_c' || id === 'momo_u';
}

export function newDirectorCustomMode(name = '自定义模式', spec = ''): DirectorCustomMode {
  return {
    id: `dm_${Date.now()}_${++customModeSeq}`,
    name,
    spec,
  };
}

export function newDirectorCustomThinking(name = '自定义思维链', text = ''): DirectorCustomThinking {
  return {
    id: `dt_${Date.now()}_${++customThinkingSeq}`,
    name,
    text,
  };
}

/**
 * 模组化拼装：`Base_Skeleton` + `Style_Mode_Injector`。
 */
export function assembleDirectorSpec(
  injector: string,
  baseSkeleton: string = NAI_BASE_SKELETON,
): string {
  const head = (baseSkeleton || NAI_BASE_SKELETON).trim();
  const tail = injector.trim();
  return tail ? `${head}\n\n${tail}` : head;
}

/**
 * 取某一内置导演模式的出厂完整文本（公共骨架 + 对应模式的 Style_Mode_Injector）。
 */
export function builtinDirectorFullSpec(
  modeId: BuiltinDirectorModeId,
  baseSkeletonOverride = '',
): string {
  const skeleton = baseSkeletonOverride.trim() || NAI_BASE_SKELETON;
  return assembleDirectorSpec(STYLE_MODE_INJECTORS[modeId], skeleton);
}

/**
 * 判断一段用户保存的文本是否已经包含完整骨架（而非仅写了后半截 Visual completion 注入器）。
 */
export function isFullDirectorSpecText(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    t.includes('[NovelAI') ||
    t.includes('Character Prompt rules:') ||
    t.includes('Map every image to one Base Prompt')
  );
}

/**
 * 解析任意导演模式当前生效的**完整未展开（含 `{{#nl}}` 宏）规范文本**：
 * - 内置模式：无覆盖时动态执行 `Base_Skeleton` + `Style_Mode_Injector` 模组化拼装；
 *   有用户覆盖时，若覆盖已是完整文本则直接使用，若仅是片段则自动拼在 `Base_Skeleton` 之后。
 * - 自定义模式：有内容时同上（完整文本直接用，片段拼骨架）；留空时回落内置默认完整文本。
 */
export function resolveDirectorModeSpec(
  config: DirectorPresetsConfig,
  modeId: string = config.activeModeId,
): string {
  const skeleton = config.baseSkeleton.trim() || NAI_BASE_SKELETON;
  if (isBuiltinDirectorModeId(modeId)) {
    const override = config.builtinOverrides[modeId]?.trim() ?? '';
    if (!override) {
      return assembleDirectorSpec(STYLE_MODE_INJECTORS[modeId], skeleton);
    }
    return isFullDirectorSpecText(override)
      ? override
      : assembleDirectorSpec(override, skeleton);
  }
  const custom = config.customModes.find(m => m.id === modeId);
  if (!custom) {
    return resolveDirectorModeSpec(config, 'default');
  }
  const body = custom.spec.trim();
  if (!body) {
    return assembleDirectorSpec(STYLE_MODE_INJECTORS.default, skeleton);
  }
  return isFullDirectorSpecText(body) ? body : assembleDirectorSpec(body, skeleton);
}

/**
 * 列出所有可选导演模式（内置 3 套排前 + 用户自定义模式排后），供顶栏下拉、设置页与画师串绑定共用。
 */
export function listDirectorModeOptions(config: DirectorPresetsConfig): DirectorModeOption[] {
  const builtins: DirectorModeOption[] = BUILTIN_DIRECTOR_MODE_IDS.map(id => ({
    id,
    label: BUILTIN_DIRECTOR_MODE_LABELS[id],
    builtin: true,
    isCustomEdited: Boolean(config.builtinOverrides[id]?.trim()),
  }));
  const customs: DirectorModeOption[] = config.customModes.map(m => ({
    id: m.id,
    label: m.name.trim() || '未命名模式',
    builtin: false,
    isCustomEdited: Boolean(m.spec.trim()),
  }));
  return [...builtins, ...customs];
}

export function isValidDirectorModeId(config: DirectorPresetsConfig, id: string): boolean {
  if (!id) return false;
  if (isBuiltinDirectorModeId(id)) return true;
  return config.customModes.some(m => m.id === id);
}

export function directorModeLabel(config: DirectorPresetsConfig, id: string): string {
  if (isBuiltinDirectorModeId(id)) return BUILTIN_DIRECTOR_MODE_LABELS[id];
  const hit = config.customModes.find(m => m.id === id);
  return hit ? hit.name.trim() || '未命名模式' : BUILTIN_DIRECTOR_MODE_LABELS.default;
}

/**
 * 为「漫画分镜」与「嬷嬷专用」生成思维链微调补丁：
 * 原版 `DEFAULT_NAI_V5_THINKING` 是写死的单帧个体全建块检查，遇到：
 * 1. 嬷嬷专用里的「默认优先 Mode A 第一人称 POV、画外匿名互动方不进 characters[]、多图三维强制去重、不回避 NSFW 峰值」；
 * 2. 漫画分镜里的「单槽弹性 2～4 格不对称连拍、禁用 multiple views / split screen / 4koma、Q 版反差格双端写 chibi」；
 * 若不在思维链尾部点明模式特例，模型会在 `<thinking>` 自查阶段跟规范打架。
 * 默认模式与自定义模式保持原汁原味不追加。
 */
export function directorThinkingSupplement(
  config: DirectorPresetsConfig,
  modeId: string = config.activeModeId,
): string {
  const effectiveId = isValidDirectorModeId(config, modeId) ? modeId : 'default';
  if (effectiveId === 'momo' || effectiveId === 'momo_c' || effectiveId === 'momo_u') {
    const modeTitle =
      effectiveId === 'momo_c'
        ? '嬷C专用（U 是第一人称镜头看 C）'
        : effectiveId === 'momo_u'
          ? '嬷U专用（C 是第一人称镜头看 U）'
          : '嬷嬷通用（可单人可双人 · 磕 CP & 随心嬷）';
    const castRule =
      effectiveId === 'momo_c'
        ? `- 焦点锁死与分层视角隔离铁律（最高优先级覆盖公共规范与上方思考清单）：画面唯一露正脸的绝对中心 100% 锁死被凝视的那 1 位核心 \`{{char}}\`（放 \`characters[0]\`，剔除任何路人/侍从/无关 NPC，严禁 \`from side\` 双人并排侧面图），玩家 \`{{user}}\` 绝不露正脸！
  · 无肢体接触时：拍 \`{{char}}\` 纯单人（Base 写 \`1boy, solo\` 或 \`1girl, solo\`，\`characters[]\` 只有 \`[{{char}}]\` 1 项，严禁凭空加手）。
  · 轻触碰/手部压制/口交俯视时：在 Base 诚实计入双方人数并按 \`{{user}}\` 真实性别写 \`female pov\` 或 \`male pov\` + \`pov hands\` + \`female/male out of frame\`（严禁裸 \`pov\` 与 \`pov crotch\`）；
  · 复杂全身交合（女上骑乘/跨坐/BL或GL互压/四爱pegging/后入等）：**不硬写易翻成男上的 \`female pov + female out of frame\`**，改为电影级斜俯/斜仰镜头聚焦 \`{{char}}\` 正脸，前景用 \`{{user}}\` 的不露脸背影、长发或跨坐腰臀腿入画（\`faceless, from behind\` 或 \`head out of frame\`）！
  · 凡 \`{{user}}\` 任何部位入画，**必须在 \`characters[1]\` 为 \`{{user}}\` 建立【无脸局部特征隔离块】**（未建档先在 \`changes\` 输出 \`field:"new"\` 建全档）：写清准确性别（\`girl\`/\`boy\`）+ \`faceless female\`/\`faceless male, head out of frame\`（免填面部表情与视线；头完全在画外时不写发色瞳色，发丝/背影入镜则必写准确发色），并把入镜部位的真实肤色、体型、纹身/疤痕/痣/美甲/饰品/衣袖下装、以及属于 \`{{user}}\` 自己的可见解剖器官或穿戴道具与 \`source#/target#\` 完整写全！`
        : effectiveId === 'momo_u'
          ? `- 焦点锁死与分层视角隔离铁律（最高优先级覆盖公共规范与上方思考清单）：画面唯一露正脸的绝对中心 100% 锁死玩家主控 \`{{user}}\`（放 \`characters[0]\`，未建档立即输出 \`field:"new"\` 建档，严禁 \`from side\` 双人并排侧面图），角色 \`{{char}}\` 绝不露正脸！
  · 无肢体接触时：哪怕 \`{{char}}\` 在同房间说话，画面也严禁出现 \`{{char}}\`（Base 写 \`1girl, solo\` 或 \`1boy, solo\`，\`characters[]\` 只有 \`[{{user}}]\` 1 项）。
  · 轻触碰/手部压制/口交俯视时：在 Base 诚实计入双方人数并按 \`{{char}}\` 真实性别写 \`male pov\` 或 \`female pov\` + \`pov hands\` + \`male/female out of frame\`（严禁裸 \`pov\` 与 \`pov crotch\`）；
  · 复杂全身交合（骑乘/跨坐/BL或GL互压/四爱pegging/后入等）：**不硬拗 \`pov\` 与 \`out of frame\`**，改为电影级斜俯/斜仰镜头聚焦 \`{{user}}\` 正脸，前景用 \`{{char}}\` 的不露脸背影、肩背或腰臀腿入画（\`faceless, from behind\` 或 \`head out of frame\`）！
  · 凡 \`{{char}}\` 任何部位入画，**必须在 \`characters[1]\` 为 \`{{char}}\` 建立【无脸局部特征隔离块】**：写清准确性别（\`boy\`/\`girl\`）+ \`faceless male\`/\`faceless female, head out of frame\`（免填面部表情与视线；头完全在画外时不写发色瞳色，发丝/背影入镜则必写准确发色），并把入镜部位的真实肤色、肌肉/大手体型、纹身/疤痕/戒指/腕表/衣袖款式、以及属于 \`{{char}}\` 自己的可见解剖器官或穿戴道具与 \`source#/target#\` 完整写全！`
          : `- 单双人自由与分层视角隔离：不锁死某一人，按剧情张力自由选择单人特写、双人立体错位同框（坐腿上、背后环抱、高低差斜俯/斜仰，严禁 \`from side\` 正侧面站桩）或轻触碰性别专属第一人称（\`female pov\` / \`male pov\`，严禁裸 \`pov\` 与 \`pov crotch\`；复杂全身交合改用立体斜角机位避免 POV 翻车）；凡画外局部入镜，必须为观察者在 \`characters[1]\` 建立带真实性别、\`head out of frame\` 与入镜肢体全部特征（肤色/发色边缘/纹身/饰品/衣袖/所属器官或道具）的局部隔离块，绝不混进 Base！`;

    return `\n\n【当前导演模式补充｜${modeTitle}（最高优先级覆盖）】
${castRule}
- 词表解封、气质分流与构图底线（覆盖公共基础表情限制）：允许在主焦点角色块（\`characters[0]\`）中按角色性别与人设选 2～3 个高张力微表情与视线词——男角色及隐忍/攻气人设优先 \`furrowed brows, clenched teeth, biting lip, half-closed eyes, narrowed eyes, sharp gaze, sweat, red ears, parted lips, heavy breathing\`（避免无脑堆叠柔弱泪眼词把男生画娘）；委屈/哭泣/柔美情境选用 \`upturned eyes, watery eyes, tearing up, unfocused eyes, full-face blush, pleasure tears\`。景别严禁选 \`wide shot\`，躺姿俯拍用 \`medium shot\` / \`upper body\`（避免 \`cowboy shot\` 透视冲突），严禁把主焦点角色的正脸裁没！必须带 \`depth of field, blurry background, bokeh\`；配光按场景适量（日常 1 个干净光源，强氛围再补 1 个辅助光，不在 Tag/NL 叠加多层染色光与滤镜色）。单楼多图每张错开角度与景别。
- 防避车、上下半身独立账本与【全性向 NSFW 分层视角×防反转×器官隔离硬核对】（重中之重，落笔前逐项核验）：
  1) 暧昧半脱场景分别核对上下半身衣着反差（\`open shirt, unbuttoned, off shoulder, shirt lift, unzipped pants, wet clothes\`），严禁一刀切写成全裸或全穿；
  2) 显式 NSFW 场景严禁回避或上移裁成安全大头照！覆盖 BG（\`1boy, 1girl\`）、BL（\`2boys, yaoi\`）、GL（\`2girls, yuri\`）、四爱（\`pegging, strap-on\`）与非常规设定，如实写出行为词（\`vaginal, anal, oral, fellatio, cunnilingus, tribadism, frottage, handjob, fingering, pegging, sex from behind, doggystyle, missionary, straddling\`）与感官词（\`sweat, shiny skin, saliva trail, trembling, pre-cum, pussy juice, cum\`）；
  3) **分层视角防上下反转铁律**：简单手部压制/口交俯视可用性别专属 POV（\`female pov\` / \`male pov, pov hands\`，严禁裸 \`pov\` 与 \`pov crotch\`）；但遇到**女上骑乘、BL/GL 互压、四爱 pegging、后入等复杂全身交合**时，不要硬写易被 NAI 翻成男上的 \`female pov + female out of frame\`，改用电影级斜俯/斜仰镜头让主角正脸清晰在 \`characters[0]\`，互动方以不露脸背影/腰臀大腿占前景边缘放 \`characters[1]\`（\`faceless, from behind\` 或 \`head out of frame\`），同时在俯视躺姿男角或男上体位时绝对禁止写 \`cowgirl position\`！
  4) **器官与道具物理隔离铁律**：\`Base.tag\` 严禁出现 \`penis, erection, testicles, pussy, clitoris, breasts, nipples\` 等任何性器官词！所有可见解剖特征与穿戴道具（含双性/扶她/\`strap-on\`等正文设定）100% 锁进拥有者自己的 \`characters[].tag\` 内并用 \`source#/target#\` 绑定施受；同性双人须清晰区分体型、发色与动作角色，防止双胞胎脸或特征串台！`;
  }
  if (effectiveId === 'comic') {
    return `\n\n【当前导演模式补充｜漫画分镜（最高优先级覆盖单帧限制）】
- 多格流动叙事覆盖「单次快门」与「单一景别」：本模式下每张入选图都是一页 2～4 格的自由不对称漫画分镜！在第二层 \`■ P<编号>｜Base\` 填槽时，明确写出**分格手法、自由版式与本轮随机视觉重心方向**（遵循【本轮动态导演抽签指令】打破固定左大右小，优先在副格安排视角反打、时间差推进、双人跨格互动或独立 Q 版格，避免副格全画成纯静物/局部碎片）。景别槽允许填写跨格组合（如 \`medium shot + close-up\`）。
- 自由自然分格与无空白文字气泡：落最终 JSON 时，\`Base.tag\` 直接在人数后写出自然分格组合 \`comic, multiple panels\` + 对应版式词（如 \`diagonal split\` / \`overlapping panels, layered panels\` / \`asymmetrical layout\` / \`zoom layer\` / \`borderless panels, montage\`）——不加 \`1.15::\` 权重，不写 \`split screen\`、\`white border\`、\`panel layout\`，不写空白文字气泡（\`speech bubble\` / \`dialogue bubble\` / \`narration box\`），按需使用无字图标气泡与漫符（\`spoken heart\` / \`spoken question mark\` / \`spoken exclamation mark\` / \`spoken ellipsis\` / \`sweatdrop\` / \`anger vein\` / \`emphasis lines\` / \`speed lines\` / \`sound effects\`）。{{#nl}}\`Base.nl\` 用自然英文描述各格重心方向与时间/视角流动。{{/nl}}
- 漫画微表情解封 & 独立 Q 版保底双端规则 & 适量配光：允许在角色块自由使用生动漫画表情（\`flustered, wavy mouth, widened eyes, sparkle eyes, panicked, sweatdrop, ;d, >_<, puffed cheeks, sideways glance, blush stickers\`）。凡选「Q版反差演出」时，**二选一且独立 Q 版分格永远保底**：① 纯独立 Q 版分格（Base 写 \`chibi\`，不加 \`thought bubble\`）；② 独立 Q 版分格 + 大格角落想法气泡 Q 版同页双出（Base 写 \`chibi, chibi inset, thought bubble\`）——绝不单独只画气泡 Q 而缺少独立 Q 版格！无论哪种都**必须同时在 Base.tag 与变 Q 角色自己的 \`characters[].tag\` 双端写入 \`chibi\`**{{#nl}}（其 \`characters[].nl\` 同步写明独立 Q 版分格演出）{{/nl}}，切勿放空白无人的 \`thought bubble\`！配光适量（日常 1 个贴合情景的物理光源），不写色彩模式词或全局色调词，100% 交给用户的彩色/黑白/厚涂/Q版画师串决定画风；同一角色跨多格仍只计 1 人、只写 1 个角色块。`;
  }
  return '';
}

/** 内置思维链的完整默认文本（公共思维链底座 + 对应内置模式的专属补充段）。 */
export function builtinDirectorFullThinking(
  modeId: BuiltinDirectorModeId,
  baseThinking: string,
): string {
  const head = baseThinking.trim();
  const dummyConfig = directorPresetsDefaults();
  const sup = directorThinkingSupplement(dummyConfig, modeId);
  return sup ? `${head}${sup}` : head;
}

export function isValidDirectorThinkingId(config: DirectorPresetsConfig, id: string): boolean {
  if (!id) return false;
  if (isBuiltinDirectorModeId(id)) return true;
  return config.customThinkings.some(t => t.id === id);
}

export function directorThinkingLabel(config: DirectorPresetsConfig, id: string): string {
  if (isBuiltinDirectorModeId(id)) return BUILTIN_DIRECTOR_MODE_LABELS[id];
  const hit = config.customThinkings.find(t => t.id === id);
  return hit ? hit.name.trim() || '未命名思维链' : BUILTIN_DIRECTOR_MODE_LABELS.default;
}

/**
 * 解析某个导演模式当前绑定的思维链 ID：
 * - 内置 5 套导演模式永远锁死同名内置思维链（不可解绑、不可换绑）；
 * - 自定义导演模式查 `customModeThinkingBindings`，未绑或悬空时回落 `'default'` 内置思维链。
 */
export function resolveBoundThinkingIdForMode(
  config: DirectorPresetsConfig,
  modeId: string = config.activeModeId,
): string {
  const effectiveModeId = isValidDirectorModeId(config, modeId) ? modeId : 'default';
  if (isBuiltinDirectorModeId(effectiveModeId)) return effectiveModeId;
  const bound = config.customModeThinkingBindings[effectiveModeId]?.trim() ?? '';
  return bound && isValidDirectorThinkingId(config, bound) ? bound : 'default';
}

/**
 * 解析指定思维链 ID 的**完整未展开（含 `{{#nl}}` 宏）思维链文本**。
 */
export function resolveDirectorThinkingById(
  config: DirectorPresetsConfig,
  thinkingId: string,
  baseThinking: string,
): string {
  if (isBuiltinDirectorModeId(thinkingId)) {
    const override = config.builtinThinkingOverrides[thinkingId]?.trim() ?? '';
    return override || builtinDirectorFullThinking(thinkingId, baseThinking);
  }
  const custom = config.customThinkings.find(t => t.id === thinkingId);
  if (custom && custom.text.trim()) return custom.text;
  return resolveDirectorThinkingById(config, 'default', baseThinking);
}

/**
 * 解析任意导演模式当前实际生效的完整思维链文本（按绑定关系取对应思维链）。
 */
export function resolveDirectorThinkingForMode(
  config: DirectorPresetsConfig,
  baseThinking: string,
  modeId: string = config.activeModeId,
): string {
  const thinkingId = resolveBoundThinkingIdForMode(config, modeId);
  return resolveDirectorThinkingById(config, thinkingId, baseThinking);
}

/**
 * 列出所有可管理的 NAI 思维链（内置 5 套锁死对应内置模式排前 + 用户自定义思维链排后），
 * 附带每条当前绑定的自定义导演模式列表，供设置页「NAI 思维链」区展示与绑定操作使用。
 */
export function listDirectorThinkingOptions(config: DirectorPresetsConfig): DirectorThinkingOption[] {
  const boundMap = new Map<string, string[]>();
  for (const cm of config.customModes) {
    const tid = resolveBoundThinkingIdForMode(config, cm.id);
    const list = boundMap.get(tid) ?? [];
    list.push(cm.id);
    boundMap.set(tid, list);
  }
  const builtins: DirectorThinkingOption[] = BUILTIN_DIRECTOR_MODE_IDS.map(id => ({
    id,
    label: BUILTIN_DIRECTOR_MODE_LABELS[id],
    builtin: true,
    isCustomEdited: Boolean(config.builtinThinkingOverrides[id]?.trim()),
    lockedBuiltinModeId: id,
    boundCustomModeIds: boundMap.get(id) ?? [],
  }));
  const customs: DirectorThinkingOption[] = config.customThinkings.map(t => ({
    id: t.id,
    label: t.name.trim() || '未命名思维链',
    builtin: false,
    isCustomEdited: Boolean(t.text.trim()),
    lockedBuiltinModeId: null,
    boundCustomModeIds: boundMap.get(t.id) ?? [],
  }));
  return [...builtins, ...customs];
}

/**
 * 设置某条思维链所绑定的自定义导演模式集合（只允许调整自定义导演模式，绝不触碰内置模式的锁死绑定）：
 * - 勾选中的自定义模式直接指向 `thinkingId`（自动从其原绑定切过来）；
 * - 取消勾选且原本指向 `thinkingId` 的自定义模式释放回默认（删除绑定键，自动回落 `'default'` 内置思维链）。
 */
export function setThinkingBoundCustomModes(
  config: DirectorPresetsConfig,
  thinkingId: string,
  selectedCustomModeIds: readonly string[],
): void {
  if (!isValidDirectorThinkingId(config, thinkingId)) return;
  const validCustomIds = new Set(config.customModes.map(m => m.id));
  const selected = new Set(selectedCustomModeIds.filter(id => validCustomIds.has(id)));
  for (const cm of config.customModes) {
    if (selected.has(cm.id)) {
      if (thinkingId === 'default') {
        delete config.customModeThinkingBindings[cm.id];
      } else {
        config.customModeThinkingBindings[cm.id] = thinkingId;
      }
    } else if (config.customModeThinkingBindings[cm.id] === thinkingId) {
      delete config.customModeThinkingBindings[cm.id];
    }
  }
}

export function directorPresetsDefaults(): DirectorPresetsConfig {
  return {
    activeModeId: 'default',
    baseSkeleton: '',
    builtinOverrides: {
      default: '',
      comic: '',
      momo: '',
      momo_c: '',
      momo_u: '',
    },
    customModes: [],
    builtinThinkingOverrides: {
      default: '',
      comic: '',
      momo: '',
      momo_c: '',
      momo_u: '',
    },
    customThinkings: [],
    customModeThinkingBindings: {},
  };
}

export function normalizeDirectorPresets(raw: unknown): DirectorPresetsConfig {
  const def = directorPresetsDefaults();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Partial<DirectorPresetsConfig>;
  const rawOverrides = (r.builtinOverrides ?? {}) as Partial<Record<BuiltinDirectorModeId, unknown>>;
  const builtinOverrides: Record<BuiltinDirectorModeId, string> = {
    default: typeof rawOverrides.default === 'string' ? rawOverrides.default : '',
    comic: typeof rawOverrides.comic === 'string' ? rawOverrides.comic : '',
    momo: typeof rawOverrides.momo === 'string' ? rawOverrides.momo : '',
    momo_c: typeof rawOverrides.momo_c === 'string' ? rawOverrides.momo_c : '',
    momo_u: typeof rawOverrides.momo_u === 'string' ? rawOverrides.momo_u : '',
  };
  const customModes: DirectorCustomMode[] = [];
  const seenIds = new Set<string>(BUILTIN_DIRECTOR_MODE_IDS);
  if (Array.isArray(r.customModes)) {
    r.customModes.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const o = item as Partial<DirectorCustomMode>;
      let id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `dm_${Date.now()}_${idx + 1}`;
      if (seenIds.has(id)) id = `${id}_${idx + 1}`;
      seenIds.add(id);
      const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : `自定义模式 ${idx + 1}`;
      const spec = typeof o.spec === 'string' ? o.spec : '';
      customModes.push({ id, name, spec });
    });
  }
  const rawThinkingOverrides = (r.builtinThinkingOverrides ?? {}) as Partial<
    Record<BuiltinDirectorModeId, unknown>
  >;
  const builtinThinkingOverrides: Record<BuiltinDirectorModeId, string> = {
    default: typeof rawThinkingOverrides.default === 'string' ? rawThinkingOverrides.default : '',
    comic: typeof rawThinkingOverrides.comic === 'string' ? rawThinkingOverrides.comic : '',
    momo: typeof rawThinkingOverrides.momo === 'string' ? rawThinkingOverrides.momo : '',
    momo_c: typeof rawThinkingOverrides.momo_c === 'string' ? rawThinkingOverrides.momo_c : '',
    momo_u: typeof rawThinkingOverrides.momo_u === 'string' ? rawThinkingOverrides.momo_u : '',
  };
  const customThinkings: DirectorCustomThinking[] = [];
  const seenThinkingIds = new Set<string>(BUILTIN_DIRECTOR_MODE_IDS);
  if (Array.isArray(r.customThinkings)) {
    r.customThinkings.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const o = item as Partial<DirectorCustomThinking>;
      let id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `dt_${Date.now()}_${idx + 1}`;
      if (seenThinkingIds.has(id)) id = `${id}_${idx + 1}`;
      seenThinkingIds.add(id);
      const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : `自定义思维链 ${idx + 1}`;
      const text = typeof o.text === 'string' ? o.text : '';
      customThinkings.push({ id, name, text });
    });
  }
  const customModeIdSet = new Set(customModes.map(m => m.id));
  const customModeThinkingBindings: Record<string, string> = {};
  if (r.customModeThinkingBindings && typeof r.customModeThinkingBindings === 'object') {
    for (const [modeId, thinkingId] of Object.entries(r.customModeThinkingBindings)) {
      if (
        customModeIdSet.has(modeId) &&
        typeof thinkingId === 'string' &&
        thinkingId.trim() &&
        seenThinkingIds.has(thinkingId.trim()) &&
        thinkingId.trim() !== 'default'
      ) {
        customModeThinkingBindings[modeId] = thinkingId.trim();
      }
    }
  }
  const baseSkeleton = typeof r.baseSkeleton === 'string' ? r.baseSkeleton : '';
  const candidateActive = typeof r.activeModeId === 'string' ? r.activeModeId.trim() : '';
  const activeModeId = seenIds.has(candidateActive) ? candidateActive : 'default';

  return {
    activeModeId,
    baseSkeleton,
    builtinOverrides,
    customModes,
    builtinThinkingOverrides,
    customThinkings,
    customModeThinkingBindings,
  };
}

/** 备份导出载荷结构（纯词库与绑定备份，不含当前激活模式等个人界面偏好；兼容旧版整包备份）。 */
export interface DirectorPresetsBackupPayload {
  type: 'baibai-image-director-modes' | 'baibai-image-director-presets';
  version: 1 | 2;
  exportedAt: string;
  directorPresets: Omit<DirectorPresetsConfig, 'activeModeId'>;
}

export type DirectorBackupEntryKind =
  | 'custom_mode'
  | 'builtin_mode'
  | 'custom_thinking'
  | 'builtin_thinking';

export interface DirectorBackupEntry {
  /** 唯一勾选键，如 `cm:<id>` / `bm:<id>` / `ct:<id>` / `bt:<id>` */
  key: string;
  kind: DirectorBackupEntryKind;
  id: string;
  name: string;
  /** 该条目是否为内置项（仅内置修改覆盖） */
  builtin: boolean;
  /** 若与当前本地库存在同名或同内置覆盖冲突则为 true */
  conflict: boolean;
}

export type DirectorImportMode = 'merge' | 'replace';
export type DirectorDuplicateStrategy = 'overwrite' | 'skip' | 'copy';

export interface DirectorImportSummary {
  added: number;
  overwritten: number;
  skipped: number;
}

/**
 * 列出供导出或导入弹窗勾选的导演模式与思维链条目。
 * - `includeUnmodifiedBuiltins = false`（默认）：只列自定义项与已编辑的内置项，避免把未改动默认项混进来；
 * - 导出时若所有内置都未改且无自定义项，会兜底展示内置项以便用户按需分享。
 */
export function listDirectorBackupEntries(
  source: DirectorPresetsConfig,
  localForConflict?: DirectorPresetsConfig,
  opts: { includeUnmodifiedBuiltins?: boolean } = {},
): DirectorBackupEntry[] {
  const norm = normalizeDirectorPresets(source);
  const local = localForConflict ? normalizeDirectorPresets(localForConflict) : null;
  const localCustomModeNames = new Set(local ? local.customModes.map(m => m.name.trim()) : []);
  const localCustomThinkingNames = new Set(local ? local.customThinkings.map(t => t.name.trim()) : []);
  const out: DirectorBackupEntry[] = [];

  for (const m of norm.customModes) {
    out.push({
      key: `cm:${m.id}`,
      kind: 'custom_mode',
      id: m.id,
      name: m.name,
      builtin: false,
      conflict: localCustomModeNames.has(m.name.trim()),
    });
  }
  for (const t of norm.customThinkings) {
    out.push({
      key: `ct:${t.id}`,
      kind: 'custom_thinking',
      id: t.id,
      name: t.name,
      builtin: false,
      conflict: localCustomThinkingNames.has(t.name.trim()),
    });
  }
  for (const id of BUILTIN_DIRECTOR_MODE_IDS) {
    const edited = Boolean(norm.builtinOverrides[id]?.trim());
    if (!edited && !opts.includeUnmodifiedBuiltins) continue;
    out.push({
      key: `bm:${id}`,
      kind: 'builtin_mode',
      id,
      name: BUILTIN_DIRECTOR_MODE_LABELS[id],
      builtin: true,
      conflict: Boolean(local?.builtinOverrides[id]?.trim()),
    });
  }
  for (const id of BUILTIN_DIRECTOR_MODE_IDS) {
    const edited = Boolean(norm.builtinThinkingOverrides[id]?.trim());
    if (!edited && !opts.includeUnmodifiedBuiltins) continue;
    out.push({
      key: `bt:${id}`,
      kind: 'builtin_thinking',
      id,
      name: `${BUILTIN_DIRECTOR_MODE_LABELS[id]}思维链`,
      builtin: true,
      conflict: Boolean(local?.builtinThinkingOverrides[id]?.trim()),
    });
  }
  return out;
}

export function serializeDirectorPresetsBackup(
  config: DirectorPresetsConfig,
  selectedKeys?: ReadonlySet<string>,
  baseThinking = '',
): string {
  const norm = normalizeDirectorPresets(config);
  const builtinOverrides: Record<BuiltinDirectorModeId, string> = {
    default: '',
    comic: '',
    momo: '',
    momo_c: '',
    momo_u: '',
  };
  const builtinThinkingOverrides: Record<BuiltinDirectorModeId, string> = {
    default: '',
    comic: '',
    momo: '',
    momo_c: '',
    momo_u: '',
  };

  for (const id of BUILTIN_DIRECTOR_MODE_IDS) {
    if (!selectedKeys || selectedKeys.has(`bm:${id}`)) {
      builtinOverrides[id] = selectedKeys && !norm.builtinOverrides[id]
        ? resolveDirectorModeSpec(norm, id)
        : norm.builtinOverrides[id];
    }
    if (!selectedKeys || selectedKeys.has(`bt:${id}`)) {
      builtinThinkingOverrides[id] = selectedKeys && !norm.builtinThinkingOverrides[id]
        ? builtinDirectorFullThinking(id, baseThinking)
        : norm.builtinThinkingOverrides[id];
    }
  }

  const customModes = selectedKeys
    ? norm.customModes.filter(m => selectedKeys.has(`cm:${m.id}`))
    : norm.customModes;
  const customThinkings = selectedKeys
    ? norm.customThinkings.filter(t => selectedKeys.has(`ct:${t.id}`))
    : norm.customThinkings;
  const keptModeIds = new Set(customModes.map(m => m.id));
  const keptThinkingIds = new Set<string>([
    ...BUILTIN_DIRECTOR_MODE_IDS,
    ...customThinkings.map(t => t.id),
  ]);
  const customModeThinkingBindings: Record<string, string> = {};
  for (const [mId, tId] of Object.entries(norm.customModeThinkingBindings)) {
    if (keptModeIds.has(mId) && keptThinkingIds.has(tId)) {
      customModeThinkingBindings[mId] = tId;
    }
  }

  const payload: DirectorPresetsBackupPayload = {
    type: 'baibai-image-director-modes',
    version: 2,
    exportedAt: new Date().toISOString(),
    directorPresets: {
      baseSkeleton: norm.baseSkeleton,
      builtinOverrides,
      customModes,
      builtinThinkingOverrides,
      customThinkings,
      customModeThinkingBindings,
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function parseDirectorPresetsBackup(jsonText: string): DirectorPresetsConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('备份文件不是合法的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('备份文件格式不正确');
  }
  const obj = parsed as Record<string, unknown>;
  // 兼容带包装壳的导出文件（新标识 baibai-image-director-modes 与旧标识 baibai-image-director-presets），或直接传入配置对象
  const rawConfig =
    (obj.type === 'baibai-image-director-modes' || obj.type === 'baibai-image-director-presets') &&
    obj.directorPresets
      ? obj.directorPresets
      : obj.directorPresets && typeof obj.directorPresets === 'object'
        ? obj.directorPresets
        : obj;
  if (
    !('builtinOverrides' in (rawConfig as Record<string, unknown>)) &&
    !('customModes' in (rawConfig as Record<string, unknown>)) &&
    !('customThinkings' in (rawConfig as Record<string, unknown>)) &&
    !('builtinThinkingOverrides' in (rawConfig as Record<string, unknown>)) &&
    !('activeModeId' in (rawConfig as Record<string, unknown>))
  ) {
    throw new Error('未识别到有效的导演模式字段');
  }
  return normalizeDirectorPresets(rawConfig);
}

/**
 * 将解析好的导演模式/思维链备份合入当前本地配置：
 * - 永远保留本地当前激活模式 `activeModeId`（仅当全量覆盖删掉了原激活自定义模式时安全回落 'default'）；
 * - 支持增量合并（merge）与全量覆盖（replace），支持同名覆盖 / 跳过 / 另存副本，支持逐条勾选；
 * - 若导入的自定义导演模式绑定了包里的自定义思维链，自动重映射到导入后的新思维链 ID，不留悬空引用。
 */
export function applyDirectorPresetsImport(
  current: DirectorPresetsConfig,
  incoming: DirectorPresetsConfig,
  opts: {
    mode?: DirectorImportMode;
    duplicateStrategy?: DirectorDuplicateStrategy;
    selectedKeys?: ReadonlySet<string>;
  } = {},
): { next: DirectorPresetsConfig; summary: DirectorImportSummary } {
  const cur = normalizeDirectorPresets(current);
  const inc = normalizeDirectorPresets(incoming);
  const importMode: DirectorImportMode = opts.mode === 'replace' ? 'replace' : 'merge';
  const dupStrategy: DirectorDuplicateStrategy = opts.duplicateStrategy ?? 'overwrite';
  const selected = opts.selectedKeys;

  const base: DirectorPresetsConfig =
    importMode === 'replace'
      ? {
          ...directorPresetsDefaults(),
          activeModeId: cur.activeModeId,
          baseSkeleton: inc.baseSkeleton || cur.baseSkeleton,
        }
      : {
          activeModeId: cur.activeModeId,
          baseSkeleton: cur.baseSkeleton || inc.baseSkeleton,
          builtinOverrides: { ...cur.builtinOverrides },
          customModes: cur.customModes.map(m => ({ ...m })),
          builtinThinkingOverrides: { ...cur.builtinThinkingOverrides },
          customThinkings: cur.customThinkings.map(t => ({ ...t })),
          customModeThinkingBindings: { ...cur.customModeThinkingBindings },
        };

  let added = 0;
  let overwritten = 0;
  let skipped = 0;

  const uniqueName = (baseName: string, used: Set<string>): string => {
    const candidate = `${baseName} 副本`;
    if (!used.has(candidate)) return candidate;
    let n = 1;
    while (used.has(`${candidate} (${n})`)) n++;
    return `${candidate} (${n})`;
  };

  const uniqueId = (prefix: string, preferred: string, used: Set<string>): string => {
    if (preferred && !used.has(preferred)) return preferred;
    let id = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    while (used.has(id)) {
      id = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    }
    return id;
  };

  // 1. 先处理自定义思维链，建立 incomingId -> finalId 映射供导演模式绑定联动
  const thinkingIdMap = new Map<string, string>();
  const usedThinkingIds = new Set<string>([...BUILTIN_DIRECTOR_MODE_IDS, ...base.customThinkings.map(t => t.id)]);
  const usedThinkingNames = new Set(base.customThinkings.map(t => t.name.trim()));

  for (const t of inc.customThinkings) {
    if (selected && !selected.has(`ct:${t.id}`)) continue;
    const existing = importMode === 'merge'
      ? base.customThinkings.find(x => x.name.trim() === t.name.trim())
      : undefined;
    if (existing) {
      if (dupStrategy === 'skip') {
        thinkingIdMap.set(t.id, existing.id);
        skipped++;
        continue;
      }
      if (dupStrategy === 'overwrite') {
        existing.text = t.text;
        thinkingIdMap.set(t.id, existing.id);
        overwritten++;
        continue;
      }
      const nextId = uniqueId('dt', '', usedThinkingIds);
      const nextName = uniqueName(t.name.trim(), usedThinkingNames);
      usedThinkingIds.add(nextId);
      usedThinkingNames.add(nextName);
      base.customThinkings.push({ id: nextId, name: nextName, text: t.text });
      thinkingIdMap.set(t.id, nextId);
      added++;
      continue;
    }
    const nextId = uniqueId('dt', t.id, usedThinkingIds);
    usedThinkingIds.add(nextId);
    usedThinkingNames.add(t.name.trim());
    base.customThinkings.push({ id: nextId, name: t.name.trim(), text: t.text });
    thinkingIdMap.set(t.id, nextId);
    added++;
  }

  // 2. 处理内置思维链覆盖
  for (const id of BUILTIN_DIRECTOR_MODE_IDS) {
    const text = inc.builtinThinkingOverrides[id]?.trim() ?? '';
    if (!text) continue;
    if (selected && !selected.has(`bt:${id}`)) continue;
    const hasLocal = Boolean(base.builtinThinkingOverrides[id]?.trim());
    if (importMode === 'merge' && hasLocal) {
      if (dupStrategy === 'skip') {
        skipped++;
        continue;
      }
      // 内置思维链锁死内置 ID，另存副本时也保留不冲突（对内置项按覆盖处理仅在 overwrite；copy 时跳过保护本地内置改版）
      if (dupStrategy === 'copy') {
        skipped++;
        continue;
      }
      base.builtinThinkingOverrides[id] = text;
      overwritten++;
    } else {
      base.builtinThinkingOverrides[id] = text;
      added++;
    }
  }

  // 3. 处理自定义导演模式，并联动同步其思维链绑定
  const usedModeIds = new Set<string>([...BUILTIN_DIRECTOR_MODE_IDS, ...base.customModes.map(m => m.id)]);
  const usedModeNames = new Set(base.customModes.map(m => m.name.trim()));
  const validThinkingIds = new Set<string>([
    ...BUILTIN_DIRECTOR_MODE_IDS,
    ...base.customThinkings.map(t => t.id),
  ]);

  const resolveMappedThinking = (incModeId: string): string | undefined => {
    const rawBound = inc.customModeThinkingBindings[incModeId];
    if (!rawBound) return undefined;
    const mapped = thinkingIdMap.get(rawBound) ?? rawBound;
    return validThinkingIds.has(mapped) ? mapped : undefined;
  };

  for (const m of inc.customModes) {
    if (selected && !selected.has(`cm:${m.id}`)) continue;
    const mappedThinking = resolveMappedThinking(m.id);
    const existing = importMode === 'merge'
      ? base.customModes.find(x => x.name.trim() === m.name.trim())
      : undefined;
    if (existing) {
      if (dupStrategy === 'skip') {
        skipped++;
        continue;
      }
      if (dupStrategy === 'overwrite') {
        existing.spec = m.spec;
        if (mappedThinking) base.customModeThinkingBindings[existing.id] = mappedThinking;
        overwritten++;
        continue;
      }
      const nextId = uniqueId('dm', '', usedModeIds);
      const nextName = uniqueName(m.name.trim(), usedModeNames);
      usedModeIds.add(nextId);
      usedModeNames.add(nextName);
      base.customModes.push({ id: nextId, name: nextName, spec: m.spec });
      if (mappedThinking) base.customModeThinkingBindings[nextId] = mappedThinking;
      added++;
      continue;
    }
    const nextId = uniqueId('dm', m.id, usedModeIds);
    usedModeIds.add(nextId);
    usedModeNames.add(m.name.trim());
    base.customModes.push({ id: nextId, name: m.name.trim(), spec: m.spec });
    if (mappedThinking) base.customModeThinkingBindings[nextId] = mappedThinking;
    added++;
  }

  // 4. 处理内置导演模式覆盖
  for (const id of BUILTIN_DIRECTOR_MODE_IDS) {
    const spec = inc.builtinOverrides[id]?.trim() ?? '';
    if (!spec) continue;
    if (selected && !selected.has(`bm:${id}`)) continue;
    const hasLocal = Boolean(base.builtinOverrides[id]?.trim());
    if (importMode === 'merge' && hasLocal) {
      if (dupStrategy === 'skip' || dupStrategy === 'copy') {
        skipped++;
        continue;
      }
      base.builtinOverrides[id] = spec;
      overwritten++;
    } else {
      base.builtinOverrides[id] = spec;
      added++;
    }
  }

  // 保护本地当前激活模式：仅当原激活自定义模式已不存在时安全回落 default
  const next = normalizeDirectorPresets(base);
  if (!isValidDirectorModeId(next, next.activeModeId)) {
    next.activeModeId = 'default';
  }
  return { next, summary: { added, overwritten, skipped } };
}
