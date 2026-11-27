/**
 * 导演模式规范与模组化拼装管线 (NAI 4.5 / V5)。
 *
 * 架构设计：
 * 1. `NAI_BASE_SKELETON`：约 80% 不变的技术铁律（Base Prompt + 原生 Character Prompts 结构、
 *    Character Prompt rules 1~10、Name consistency、{{#nl}}/{{^nl}} 双模条件段）。
 * 2. `STYLE_MODE_INJECTORS`：三套内置导演模式各自的 `Visual completion` + `Orientation` + `Example`
 *    模组片段（`default` = 作者原版、`comic` = 漫画分镜、`momo` = 嬷嬷专用）。
 * 3. `assembleDirectorSpec(injector, skeleton?)`：`Base_Skeleton` + `\n\n` + `Style_Mode_Injector` 动态拼装。
 *    其中 `assembleDirectorSpec(STYLE_MODE_INJECTORS.default)` 与作者原版 `DEFAULT_NAI_V5_SPEC` 逐字一致。
 * 4. 完整文本编辑支持：设置页「导演模式」在文本框中内置预填**完整拼装文本**（骨架 + 当前模式注入器），
 *    用户既可微调注入段、也可改动骨架细节，点保存直接落盘；点「恢复默认」回到对应内置完整文本（存空串回落内置）；
 *    同时支持添加任意自定义导演模式（自定义模式存完整 spec 文本，新建时以默认完整文本为起点）。
 */

export type BuiltinDirectorModeId = 'default' | 'comic' | 'momo';

export const BUILTIN_DIRECTOR_MODE_IDS: readonly BuiltinDirectorModeId[] = [
  'default',
  'comic',
  'momo',
];

export interface DirectorCustomMode {
  id: string;
  name: string;
  /** 自定义模式的完整提示词文本（含 {{#nl}} / {{^nl}} 条件段）；留空时回落内置默认完整文本。 */
  spec: string;
}

export interface DirectorPresetsConfig {
  /** 当前选中的导演模式 ID（内置 'default' | 'comic' | 'momo' 或用户新增的 'dm_*'）。 */
  activeModeId: string;
  /**
   * 公共骨架覆盖值（高级扩展位，留空 = 使用内置 `NAI_BASE_SKELETON`）。
   */
  baseSkeleton: string;
  /**
   * 三套内置导演模式的用户自定义覆盖文本：
   * - 留空（''）= 动态由 `(baseSkeleton || NAI_BASE_SKELETON) + STYLE_MODE_INJECTORS[id]` 实时拼装；
   * - 非空 = 用户在设置页「导演模式」保存过的完整微调文本（若含全篇标记则整篇生效，若仅填片段则自动拼在骨架后）。
   */
  builtinOverrides: Record<BuiltinDirectorModeId, string>;
  /** 用户自行添加的额外自定义导演模式列表。 */
  customModes: DirectorCustomMode[];
}

export interface DirectorModeOption {
  id: string;
  label: string;
  builtin: boolean;
  isCustomEdited: boolean;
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
 * 模式 1：默认模式（叙事均衡）—— 严格保持作者原版内置内容，方便与用户的去暖调版做对照。
 */
export const INJECTOR_DEFAULT = `Visual completion (important):
The story text is prose, not a shot list. It will never state camera, lighting, or period costume — the things that only exist once something is drawn. Your job is not to transcribe the text but to complete it into a finished picture. Handle these four classes differently.

1. Pictorial language (camera, composition, lighting, color, depth of field, mood) must be supplied by you, in Base.
   Give every image a shot distance (close-up / upper body / medium shot / full body / wide shot), a light source and time of day (soft sunlight, candlelight, moonlight, backlighting, golden hour), and a color mood (warm colors, cold colors, muted colors, high contrast). The story not stating them is not a reason to omit them; without them the result is a bland headshot.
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
{{#nl}}{"position":"P2","tag":"2girls, rooftop, sunset, medium shot, foot on hand","nl":"Two girls on a rooftop at sunset, one pinning the other's hand under her foot.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, source#stepping on","nl":"The girl on the left presses her opponent's hand down with one foot."},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, lying on ground, surprised, looking up, target#stepped on","nl":"The other girl lies on the ground on the right, her hand pinned, staring up in shock."}],"size":"landscape"}{{/nl}}{{^nl}}{"position":"P2","tag":"2girls, rooftop, sunset, medium shot, foot on hand","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, source#stepping on"},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, lying on ground, surprised, looking up, target#stepped on"}],"size":"landscape"}{{/nl}}`;

/**
 * 模式 2：漫画分镜（弹性 2～4 格多格叙事 + Chibi 双端破壁强化 V6）——
 * 禁用 split screen / multiple views / 4koma，弹性匹配 2～4 格不对称分格与横竖画幅，
 * 并在日常吐槽/口是心非场景强制 Base + 对应角色块双端写入 chibi 以突破 NAI Character Prompt 解剖覆盖；
 * 零全局色彩词与画风词干扰，完全尊重画师串本身风格。
 */
export const INJECTOR_COMIC = `Visual completion — Director Mode: [Comic Storyboard / Flexible 2–4 Panel Progression] (important):
The story text is prose, not a shot list. In this mode, each selected image slot renders a crisp multi-panel manga composition (flexibly 2, 3, or 4 panels — let the story beat dictate the panel count!).

1. Storyboarding Technique + Flexible 2–4 Panel Shape (in Base):
   - Step A — Pick ONE core storyboarding technique for the beat (choose (d) FIRST whenever its tone matches!):
     (a) Distance Cut (远近切镜): pair a medium/upper-body scene panel with a tight emotional or detail close-up panel (eyes, parted lips, trembling hands, or key prop).
     (b) One-Second Before & After (动作前后一秒): capture the poised instant right before contact/action and the immediate reaction/aftermath a split second later.
     (c) Two-Person Cut (双人对切): juxtapose two interacting characters' gazes, lines, or tension across uneven/angled panels.
     (d) Chibi Inner-Drama / Contrast Cut (Q版反差格 — MANDATORY 1st-priority choice whenever the prose has ANY banter, inner monologue, unvoiced complaint, awkwardness, shyness/tsundere denial, jealousy, teasing, pouting, or cute everyday contrast!):
         Pair 1–2 normal-proportioned panels with a dedicated chibi panel or corner pop-in! To make NovelAI actually draw the chibi instead of ignoring it:
         • Base tag MUST include: chibi, chibi inset, thought bubble (plus sweatdrop / anger vein / spoken heart / exclamation mark as fitting);
         • AND the chibi-reacting character's OWN characters[].tag MUST ALSO include \`chibi\`{{#nl}} and their characters[].nl MUST explicitly mention their tiny chibi self in the inset/panel{{/nl}} (in NovelAI V4.5/V5, Character Prompts override anatomy — if \`chibi\` is only in Base and missing from characters[], the character stays 100% normal-sized!).
         • When generating 2+ images in a non-tragic/non-explicit floor, AT LEAST ONE image MUST use Technique (d) with chibi! Skip chibi ONLY in solemn grief, mortal danger, or intense explicit sex.
   - Step B — Match panel count (2, 3, or 4) AND panel geometry naturally to the beat (avoid rigid 50/50 straight splits!):
     • When 2 panels fit best (crisp before/after, medium + detail cut, or normal pose + chibi reaction panel): use asymmetric 70/30 sizing, a diagonal divider, or a main frame with an overlapping cut-in / pop-out figure — Base tags: comic, multiple panels, diagonal split (or layered panels, overlapping panels, zoom layer).
     • When 3–4 panels fit best (a richer chain of gaze -> touch -> reaction / chibi punchline): use uneven stepped/staggered frames or a tall pop-out figure crossing adjacent panels — Base tags: comic, multiple panels, asymmetrical layout, layered panels, overlapping panels.
   - Avoid stiff dividers: do NOT write split screen, multiple views, or 4koma (those force mechanical 50/50 lines or character sheets).
   {{#nl}}- Base nl MUST clearly direct each panel's action and asymmetric shape in English (e.g., for 2 panels: "A two-panel horizontal manga spread sliced by an angled divider: the larger left panel shows ..., while the narrower right cut-in zooms tightly on ..."; for 3–4 panels: "A 3-panel manga page where a foreground figure overlaps the border..."). Keep individual appearance/outfit inside each character's own nl.{{/nl}}{{^nl}}- Reflect the chosen 2–4 panel shape and camera contrast directly in Base tags.{{/nl}}
   - Dialogue & manga SFX tags: add speech bubble, thought bubble, sound effects, emphasis lines, speed lines, motion lines, or spoken heart in Base when they fit the beat.
   - Multi-image variety: when generating 2+ images in one floor, vary technique, panel count (mix 2-panel cuts with 3–4 panel sequences), and orientation!

2. Zero Color/Style Interference & Worldview Reminders:
   - Pure Artist-Preset fidelity: strictly FORBID all color-mode, medium, and global color-mood tags (never write full color, monochrome, greyscale, screentones, cel shading, anime style, flat color, warm colors, cold colors, muted colors, warm mood, yellow tint, or sepia). Even with chibi, write ONLY chibi, chibi inset so it inherits the Artist Preset's exact style and palette.
   - Lighting uses physical light sources only in Base (sunlight, window light, moonlight, candlelight, backlighting, shadow).
   - Copy library fixed appearance fields verbatim (1girl/1boy -> girl/boy). Keep terrain and weather strictly evidence-based.
   - Base person count = distinct individuals in the image (appearing in multiple panels or both normal + chibi inset still counts as 1 person in Base and 1 entry in characters[]).

Orientation (the size key — actively balance portrait AND landscape!):
Do NOT default every comic image to portrait! Match orientation to panel flow:
- Write landscape (~40–50% of images) for horizontal 2-panel diagonal/asymmetric cuts (Left main scene + Right close-up/chibi inset), two-person side-by-side gaze exchanges, reclining scenes, or wide cinematic spreads.
- Write portrait for vertical top-to-bottom action drops, tall pop-out silhouettes overlapping stacked side panels, or cascading 3–4 panel beats.

Example (Landscape asymmetric 2-panel cut + floating chibi reaction inset — demonstrating clean 2–3 element rhythm AND dual Base + Character placement of \`chibi\` so NovelAI renders it reliably):
{{#nl}}{"position":"P2","tag":"2girls, comic, multiple panels, diagonal split, layered panels, chibi, chibi inset, thought bubble, sweatdrop, speech bubble, emphasis lines, rooftop, sunset, backlighting, shadow, medium shot, close-up, wrist grab","nl":"A dynamic horizontal manga spread on a sunlit rooftop at sunset, sliced by an angled divider rather than an equal split. Larger left panel: medium shot as one girl catches the other's wrist mid-turn with long shadows behind them. Angled right panel: close-up on her startled backward glance with a speech bubble, while a small overlapping cloud-shaped thought inset in the corner pops in her flustered chibi self sweating in panic.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab","nl":"小雪 reaches out decisively in a white dress to seize the other girl's wrist, eyes locked onto her."},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, blush, looking back, chibi, target#wrist grab","nl":"三年级队长 halts mid-turn looking back with a startled flush in the main cut, while a tiny chibi version of her panics inside the corner thought inset."}],"size":"landscape"}{{/nl}}{{^nl}}{"position":"P2","tag":"2girls, comic, multiple panels, diagonal split, layered panels, chibi, chibi inset, thought bubble, sweatdrop, speech bubble, emphasis lines, rooftop, sunset, backlighting, shadow, medium shot, close-up, wrist grab","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab"},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, blush, looking back, chibi, target#wrist grab"}],"size":"landscape"}{{/nl}}`;

/**
 * 模式 3：嬷嬷专用（直出 Tag 精控采用版 V3）——
 * 1. 前置机位语序、默认 Mode A 第一人称 POV（SFW & NSFW 占比 >=50%，单主角进 characters[] + 画外匿名互动 tag）；
 * 2. Mode B 局部/接触点特写、Mode C 背后回眸、Mode D 受限非正侧双人构图；
 * 3. 单楼多图三维硬去重（不同机位模式、不同景别、自然混搭横竖画幅，严禁连续侧面双人）；
 * 4. 不回避 NSFW 高张力节点，同时保障 SFW 剧情衣着完整与细节美感；零全局色彩词污染。
 */
export const INJECTOR_MOMO = `[Momo Gaze — Direct Tag Construction & Multi-Image Diversity Rules]
Follow this exact structure when writing every Momo image:

1. Base tag order (front-load camera & POV before scene):
   [Person count] -> [1 Camera Mode from Step 2] -> [1 Shot Distance: close-up / upper body / medium shot / cowboy shot / full body (NEVER wide shot)] -> depth of field, blurry background, bokeh -> [Scene & physical light source] -> [Shared contact or anonymous partner tags].

2. Pick ONE Camera Mode per image — DEFAULT to Mode A (First-Person POV)!
   - Mode A [First-Person POV — PRIMARY DEFAULT, use for >=50% of images in both SFW & NSFW!]:
     The camera IS the partner's eyes looking directly at the favored character. Even when 2 people are touching, kissing, or having sex in the story, put ONLY the favored character (1 item) in characters[], set focal gaze to looking at viewer, and write the partner in Base using ONLY anonymous tags:
     Base tags: pov, pov hands (or pov crotch in NSFW), from above (or from below), faceless male / faceless female, male out of frame / female out of frame + touch tag (grabbing chin, wrist grab, grabbing waist, hair pull, shirt pull, hand on cheek, leg grab).
   - Mode B [Local Body / Contact Close-up — great for 2nd or 3rd image]:
     Zoom tightly onto the exact point of tension without showing two full bodies: lips/tongue, collarbone/neck kiss, fingers gripping sheets/wrists, arched waist/back, or explicit genital/insertion/oral contact.
     Base tags: close-up, foreshortening (or dutch angle), depth of field, blurry background, bokeh + focus tag (mouth focus / hand focus / neck focus / hip focus / ass focus / breast focus / pectoral focus).
   - Mode C [Rear / Over-Shoulder Look-Back]:
     Base tags: from behind, over shoulder (or from above), depth of field, blurry background, bokeh; focal character tag includes back, arched back, looking back, looking at viewer.
   - Mode D [Front / 3/4 Angle Duo — RESTRICTED]:
     Include 2 entries in characters[] ONLY when mutual face-to-face gaze or full-body entwinement requires both faces. Use three-quarter view, from above, from below, or dutch angle. AVOID flat profile "from side" unless the prose explicitly demands a strict silhouette; NEVER write "from side" in more than 1 image of the same floor!

3. HARD Multi-Image De-Duplication Rule (CRITICAL when generating 2 or more images in one floor):
   When images.length >= 2, EVERY image in the array MUST differ in ALL THREE dimensions — NEVER output two images with the same angle or two side-view two-shots:
   - Different Camera Mode: e.g., Image 1 = Mode A (First-Person POV from above, 1 char + pov hands), Image 2 = Mode B (Local Contact/Anatomy Close-up), Image 3 = Mode C (From behind looking back) or Mode A/D from below. At least ONE image MUST be Mode A (pov)!
   - Different Shot Distance: never repeat the exact same crop + angle pair (mix close-up, upper body/cowboy shot, and local focus).
   - Different Orientation when natural: mix portrait and landscape across the set instead of making all 3 identical.

4. Rating & Tag Reminders (brief):
   - Never dodge NSFW: if the chapter contains foreplay, undressing, or sex, select those exact erotic peaks directly — never skip them for safe dialogue. Name visible anatomy on the owning character (nipples, breasts, pectorals, abs, penis, testicles, pussy, anus, thighs, curled toes) + surface states (sweat, shiny skin, saliva, trembling, tears) + exact act & source#/target#.
   - Clothed SFW fidelity: when the text is clothed/SFW, never invent nudity; tag prose-grounded beauty details (long eyelashes, parted lips, blush, collarbone, throat, slender wrists, loosened tie/collar creases).
   - Zero color/style pollution: strictly forbid warm colors, cold colors, muted colors, warm mood, yellow tint, sepia, or style tags; use only physical light sources (moonlight, window light, candlelight, rim lighting, backlighting, shadow).
   - Orientation (size): portrait for vertical POV looking down/up, riding, or tight facial/contact close-ups; landscape for reclining bed/sofa poses or horizontal reach.

Example (Mode A — First-Person POV looking down, 1 character in characters[] + anonymous pov hands in Base):
{{#nl}}{"position":"P2","tag":"1boy, male focus, pov, pov hands, male out of frame, from above, close-up, depth of field, blurry background, bokeh, bedroom, night, moonlight, shadow, lying on bed, grabbing chin, wrist grab","nl":"First-person POV looking down onto a moonlit bed with soft bokeh blurring the background: anonymous hands from out of frame pin a young man's wrist into the pillow and tilt his chin up toward the viewer.","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, long eyelashes, white dress shirt, open clothes, collarbone, sweat, blush, half-closed eyes, open mouth, looking at viewer, lying on back, target#wrist grab","nl":"沈清晏 lies back on the pillow with an open shirt exposing his damp collarbone, gazing straight up at the viewer with flushed cheeks and parted lips."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1boy, male focus, pov, pov hands, male out of frame, from above, close-up, depth of field, blurry background, bokeh, bedroom, night, moonlight, shadow, lying on bed, grabbing chin, wrist grab","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white dress shirt, open clothes, collarbone, sweat, blush, half-closed eyes, open mouth, looking at viewer, lying on back, target#wrist grab"}],"size":"portrait"}{{/nl}}`;

export const STYLE_MODE_INJECTORS: Record<BuiltinDirectorModeId, string> = {
  default: INJECTOR_DEFAULT,
  comic: INJECTOR_COMIC,
  momo: INJECTOR_MOMO,
};

export const BUILTIN_DIRECTOR_MODE_LABELS: Record<BuiltinDirectorModeId, string> = {
  default: '默认',
  comic: '漫画分镜',
  momo: '嬷嬷专用',
};

export const BUILTIN_DIRECTOR_MODE_HINTS: Record<BuiltinDirectorModeId, string> = {
  default:
    '叙事均衡（作者原版）：景别覆盖从远景到特写，人物与环境权重均衡。这里预填完整内置文本，你可以直接把去暖调版粘贴进来保存做对照，点「恢复默认」随时回到原版。',
  comic:
    '弹性 2～4 格多格漫画叙事：禁用 split screen / multiple views 死板切分，按剧情弹性匹配斜切/叠格/跨格破框与横竖画幅；日常吐槽/反差场景支持 Base + 角色块双端 chibi 注入；无全局色彩词与画风词干扰，完全跟随画师串本身风格。',
  momo:
    '角色凝视与第一人称张力特写（直出精控 V3）：默认优先 Mode A 第一人称 POV（单主角锁 C 位 + 画外匿名局部互动），搭配局部接触特写与回眸机位；单楼多图强制三维去重防雷同；不回避 NSFW 核心张力，同时严格保障 SFW 衣着审美凝视；无全局色彩词干扰。',
};

let customModeSeq = 0;

export function isBuiltinDirectorModeId(id: string): id is BuiltinDirectorModeId {
  return id === 'default' || id === 'comic' || id === 'momo';
}

export function newDirectorCustomMode(name = '自定义模式', spec = ''): DirectorCustomMode {
  return {
    id: `dm_${Date.now()}_${++customModeSeq}`,
    name,
    spec,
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
  if (effectiveId === 'momo') {
    return `\n\n【当前导演模式补充｜嬷嬷专用（最高优先级覆盖）】
- 机位优先级与匿名互动豁免（覆盖「全员建角色块」要求）：每张图从 Mode A（第一人称 POV，默认首选，SFW 与 NSFW 均优先采用 >=50%）、Mode B（局部身体/接触点特写）、Mode C（背后/越肩回眸）、Mode D（受限非正侧双人同框）中选定一种。选 Mode A 或互动方仅以手/唇/画外压迫局部入镜时，**严禁**为互动方写角色块或放进 characters[]，characters[] 只保留被凝视的 1 位主角（视线 looking at viewer），互动方只在 Base 用 pov, pov hands, pov crotch, male/female out of frame, faceless male/female 及触碰 tag 表现。
- 景别降噪与多图硬去重：Base 严禁选 wide shot，必须带 depth of field, blurry background, bokeh；环境光只写物理光源，严禁 warm colors / cold colors / warm mood / yellow tint 等全局色彩词。单楼出 2 张及以上时，每张图的机位模式、景别远近与构图角度必须完全错开（至少 1 张用 Mode A 第一人称 POV，同楼最多 1 张允许出现 from side，绝不允许连续输出两张侧面双人图）。
- 尺度忠实不回避：正文含前戏、褪衣或性行为时必须在 E 段直接选入张力核心节点并写清可见解剖部位与接触 tag，不得跳过改选安全对话；SFW 剧情严禁脑补裸露，专注眉眼睫毛、唇瓣、锁骨喉结与衣领褶皱张力。`;
  }
  if (effectiveId === 'comic') {
    return `\n\n【当前导演模式补充｜漫画分镜（最高优先级覆盖）】
- 单槽弹性 2～4 格叙事（覆盖「单次快门」限制）：每张入选图代表一页弹性 2～4 格的不对称漫画分镜（从「远近切镜」「动作前后一秒」「双人对切」「Q版反差格 chibi」中选定手法并在 Base 块注明）。凡正文含吐槽、内心戏、口是心非、害羞吃醋或日常反差时优先选「Q版反差格」：**必须同时在 Base tag 写 chibi, chibi inset, thought bubble，并在变 Q 的那个角色自己的 characters[].tag 里也加上 chibi**{{#nl}}（其 characters[].nl 同步点明角落 Q 版小人反应）{{/nl}}，否则 NAI 角色块会覆盖解剖比例导致画不出 Q 版！
- 分格词铁律与横竖均衡：按格数选 comic, multiple panels 搭配 diagonal split / asymmetrical layout / layered panels / overlapping panels / zoom layer；**严禁**输出 multiple views、split screen 或 4koma（会导致生硬平分黑线或设定集三视图）。主动均衡 portrait 与 landscape（横向 2 格斜切对切、并排视线或卧姿积极选 landscape）；严禁任何色彩模式词、画风媒介词与 warm/cold mood 全局色调词，完全交给画师串控制风格。同一角色跨多格或同时有正比+Q版小人仍只计 1 人、只写 1 个角色块。`;
  }
  return '';
}

export function directorPresetsDefaults(): DirectorPresetsConfig {
  return {
    activeModeId: 'default',
    baseSkeleton: '',
    builtinOverrides: {
      default: '',
      comic: '',
      momo: '',
    },
    customModes: [],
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
  const baseSkeleton = typeof r.baseSkeleton === 'string' ? r.baseSkeleton : '';
  const candidateActive = typeof r.activeModeId === 'string' ? r.activeModeId.trim() : '';
  const activeModeId = seenIds.has(candidateActive) ? candidateActive : 'default';

  return {
    activeModeId,
    baseSkeleton,
    builtinOverrides,
    customModes,
  };
}

/** 备份导出载荷结构（用于设置页「导演模式」的一键导出备份 / 导入恢复，兼容新旧 type 标识）。 */
export interface DirectorPresetsBackupPayload {
  type: 'baibai-image-director-modes' | 'baibai-image-director-presets';
  version: 1;
  exportedAt: string;
  directorPresets: DirectorPresetsConfig;
}

export function serializeDirectorPresetsBackup(config: DirectorPresetsConfig): string {
  const payload: DirectorPresetsBackupPayload = {
    type: 'baibai-image-director-modes',
    version: 1,
    exportedAt: new Date().toISOString(),
    directorPresets: normalizeDirectorPresets(config),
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
    !('activeModeId' in (rawConfig as Record<string, unknown>))
  ) {
    throw new Error('未识别到有效的导演模式字段');
  }
  return normalizeDirectorPresets(rawConfig);
}
