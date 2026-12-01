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
 * 模式 2：漫画分镜（弹性 2～4 格多格叙事 + 7 种切镜语法 + 5 种几何版式 + Chibi 双端破壁强化 V7）——
 * 强制注入 NAI 真正识别的高权重分格硬锚点（`1.15::comic, multiple views, split screen::` + `panel layout, white border`），
 * 由 `Base.nl` 空间边界描述控制不对称版式以避开机械平分；
 * 零全局色彩词与画风媒介词干扰，彩色、黑白、厚涂、Q 版画师串 100% 通用。
 */
export const INJECTOR_COMIC = `Visual completion — Director Mode: [Comic Storyboard / Flexible 2–4 Panel Progression] (important):
The story text is prose, not a shot list. In this mode, EVERY selected image slot renders a crisp multi-panel comic page (flexibly 2, 3, or 4 panels — let the story beat dictate the panel count!).

1. MANDATORY Panel-Splitting Anchors & Storyboarding Arsenal (in Base):
   - Front-loaded Panel Anchor Rule (CRITICAL — without these exact Danbooru anchors, NovelAI ignores multi-panel instructions and draws a single flat picture!):
     • Every image's \`Base.tag\` MUST start right after the person count with: \`1.15::comic, multiple views, split screen::, panel layout, white border\` (plus \`speech bubble\` / \`thought bubble\` / \`emphasis lines\` / \`speed lines\` / \`sound effects\` as fitting).
     • How to avoid stiff 50/50 grids: \`multiple views, split screen\` unlocks NovelAI's multi-panel engine, while your {{#nl}}\`Base.nl\` spatial layout sentence{{/nl}}{{^nl}}panel composition tags{{/nl}} shapes the frames into dynamic asymmetric proportions!
   - Storyboarding Technique Arsenal — actively vary across these 7 cinematic techniques (follow any per-turn Random Director Draw note when provided, and NEVER repeat the same technique or layout twice in one floor!):
     • [Sensory & Object Montage 蒙太奇情绪碎片格]: 1 main character emotion frame + 1–2 narrow detail cut-ins of metaphorical objects or micro-gestures (whitened knuckles, trembling teacup, sliding collar, rain on sill).
     • [Border-Breaking Pop-out 破框跨格立体演出]: foreground character's figure, hair, or reaching hand breaks out across the white panel border overlapping adjacent frames.
     • [Hidden Micro-Action Cut 表面镇定×暗处失控切]: main panel shows a calm profile/back with dialogue bubble, while a tight adjacent inset exposes unseen tension (trembling fingers behind back, hooked toes under table, flushed ear tip).
     • [Cinematic Push-In Cut 远近景推镜切]: pair a medium scene-establishing panel with a sudden extreme close-up (trembling pupils, parted lips, point of touch).
     • [Split-Second Progression 动作前后一秒]: capture the poised instant right before contact/change and the immediate reaction a split second later.
     • [Asymmetric Two-Person Counter-Cut 双人错位视线对切]: juxtapose two interacting characters' gazes and lines across angled or staggered panels.
     • [Chibi Inner-Drama Pop-in Q版内心戏反差浮窗 — 1st choice whenever the prose has banter, inner monologue, tsundere denial, awkwardness, jealousy, or cute contrast!]:
       - \`Base.tag\` MUST include: \`chibi, chibi inset, thought bubble\` (plus \`sweatdrop\` / \`anger vein\` / \`spoken heart\` as fitting);
       - AND the chibi-reacting character's OWN \`characters[].tag\` MUST ALSO include \`chibi\`{{#nl}} and their \`characters[].nl\` MUST mention their tiny chibi self in the corner inset{{/nl}} (in NovelAI V4.5/V5, Character Prompts override anatomy — omitting \`chibi\` from \`characters[]\` cancels the chibi!). Skip chibi ONLY in solemn grief, mortal danger, or intense explicit sex.
   - 6 Asymmetric Panel Geometries {{#nl}}(direct clearly in English inside \`Base.nl\` using explicit panel boundary sentences — do NOT cram two full people into the big main panel every time!){{/nl}}:
     1) Solo Hero Main Bleed (80% main panel dedicated to ONE character's striking close-up/upper-body expression, paired with 1–2 smaller side/corner panels showing the partner's eyes/hands or key detail — prevents every main panel from being a crowded two-shot!);
     2) Dominant 75% main bleed frame + 1–2 floating white-bordered corner/strip insets;
     3) Bold angled / diagonal panel borders slicing across a spread;
     4) Stepped 3-panel vertical/horizontal progression (wide -> narrow detail -> close-up);
     5) Asymmetric T-shape or L-shape layout (one tall vertical frame paired with two stacked smaller frames);
     6) Overlapping pop-out figure crossing clean white panel borders.
   {{#nl}}- \`Base.nl\` MUST explicitly name the multi-panel structure and direct each panel's content in English (e.g., "A multi-panel comic page divided by crisp white panel borders with a dominant main frame and a floating inset. Main panel: ... Floating inset panel: ..." or "Upper-left angled panel: ... Lower-right panel: ..."). Keep individual appearance/outfit inside each character's own \`nl\`.{{/nl}}

2. 100% Universal Artist-Preset Compatibility (Zero Color/Style Interference):
   - Works identically for full-color illustration presets, monochrome manga presets, painterly styles, and cute/chibi presets: strictly FORBID all color-mode, medium, and global color-mood tags (never write \`full color\`, \`monochrome\`, \`greyscale\`, \`screentones\`, \`cel shading\`, \`anime style\`, \`flat color\`, \`warm colors\`, \`cold colors\`, \`muted colors\`, \`warm mood\`, \`yellow tint\`, or \`sepia\`).
   - Lighting uses physical light sources only in Base (\`sunlight\`, \`window light\`, \`moonlight\`, \`candlelight\`, \`backlighting\`, \`shadow\`).
   - Copy library fixed appearance fields verbatim (\`1girl\`/\`1boy\` -> \`girl\`/\`boy\`). Keep terrain and weather strictly evidence-based.
   - Base person count = distinct individuals in the image (appearing across multiple panels or both normal + chibi inset still counts as 1 person in Base and 1 entry in \`characters[]\`).

Orientation (the size key — actively balance portrait AND landscape!):
Match orientation to panel geometry rather than defaulting every image to portrait:
- Write \`landscape\` (~40–50% of images) for horizontal angled spreads, side-by-side counter-cuts, reclining scenes, or wide main frame + side inset strips.
- Write \`portrait\` for vertical stepped 3–4 panel drops, tall T/L layouts, or vertical pop-out frames.

Structure Reference ONLY (demonstrating JSON schema & dual \`chibi\` placement — NEVER copy this scene or layout verbatim; invent fresh framing from the target story!):
{{#nl}}{"position":"P2","tag":"1.15::comic, multiple views, split screen::, 2girls, panel layout, white border, chibi, chibi inset, thought bubble, sweatdrop, speech bubble, indoors, window light, shadow, medium shot, close-up, wrist grab","nl":"A multi-panel comic spread divided by angled white panel borders with a floating thought inset. Larger left panel: medium shot by a bright window as one girl catches the other's wrist mid-turn. Angled right panel: close-up on her startled glance with a speech bubble, while a small cloud-bordered inset pops in her flustered chibi self sweating.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab","nl":"小雪 reaches out in a white dress to catch the other girl's wrist, eyes fixed on her."},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, blush, looking back, chibi, target#wrist grab","nl":"三年级队长 halts mid-turn with a startled flush in the main cut, while a tiny chibi version of her panics inside the floating thought inset."}],"size":"landscape"}{{/nl}}{{^nl}}{"position":"P2","tag":"1.15::comic, multiple views, split screen::, 2girls, panel layout, white border, chibi, chibi inset, thought bubble, sweatdrop, speech bubble, indoors, window light, shadow, medium shot, close-up, wrist grab","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, white dress, serious, looking at another, reaching out, source#wrist grab"},{"name":"三年级队长","tag":"girl, short brown hair, amber eyes, grey training uniform, turning around, surprised, blush, looking back, chibi, target#wrist grab"}],"size":"landscape"}{{/nl}}`;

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
     • Optional CG Macro Inset (when fitting): 80% full-face main CG + 1 clean wordless corner zoom inset magnifying bitten lips, damp eye corner, or point of contact (\`1.15::multiple views::, zoom layer, white border\` in Base — NO comic speech bubbles!).
   - Physical lighting & zero color pollution: use sculptural light (\`rim lighting, backlighting, dappled sunlight, window light, moonlight, candlelight, chiaroscuro, shadow\`); strictly FORBID \`warm colors\`, \`cold colors\`, \`muted colors\`, \`warm mood\`, \`yellow tint\`, \`sepia\`, or style tags.

3. Unlocked Micro-Expression, Upper/Lower Body Ledger & Explicit NSFW Anti-Inversion Taxonomy (CRITICAL):
   - Unlocked high-tension gaze & expression tags (use freely on the focal character's \`characters[].tag\` alongside standard tags): \`upturned eyes\`, \`sideways glance\`, \`watery eyes\`, \`tearing up\`, \`unfocused eyes\`, \`half-closed eyes\`, \`furrowed brows\`, \`biting lip\`, \`parted lips\`, \`heavy breathing\`, \`red ears\`, \`full-face blush\`, \`pleasure tears\`.
   - Upper-body vs Lower-body State Ledger (audit separately — NEVER flatten seductive partial undress into generic \`nude\`!):
     • Clothed SFW: keep clothes intact; highlight prose-grounded allure (\`collarbone, nape, slender wrists, loosened tie, unbuttoned collar, clothing creases\`).
     • Ambiguous / Foreplay / Partial Undress: preserve asymmetric contrast! Tag exact states (\`open shirt, unbuttoned, off shoulder, shirt lift, dress pull, clothes in mouth, unzipped pants, panties/briefs pulled down, clothed female nude male / clothed male nude female, wet clothes\`) + sensory heat (\`sweat, shiny skin, steaming body, french kiss, saliva trail, torso grab, waist grab\`).
     • Explicit NSFW / Sex — Anti-Inversion & Anatomical Isolation Rules (NEVER dodge/crop above the chest, and NEVER trigger Danbooru male-POV position/genital inversion!):
       1) Sex-Specific POV Tagging (BAN bare \`pov\` & STRICTLY BAN \`pov crotch\`!):
          - In Danbooru/NovelAI, bare \`pov\` defaults 90%+ to male-viewer perspective, and \`pov crotch\` forces an upward male penis at the bottom of the frame!
          - Whenever using first-person perspective, ALWAYS specify the observer's exact sex in \`Base.tag\`: \`female pov\` (female observer) or \`male pov\` (male observer). NEVER write \`pov crotch\`!
       2) Camera-Elevation vs Sexual-Position Consistency (PREVENT TOP/BOTTOM & GENITAL FLIP!):
          - Danbooru position tags carry rigid baked-in gender & camera biases: \`cowgirl position\` / \`girl on top\` ALWAYS means a female straddling on top of a male lying below (and with POV, looks UP from the bottom male at the top female!). Writing \`cowgirl position + from above\` when a female viewer is riding a male character beneath her WILL catastrophically flip their bodies and graft female genitals onto the character!
          - Match position tags strictly to WHO is physically on top and WHO is in focus:
            • Focal subject LYING BENEATH the observer (camera \`from above\` looking DOWN at focal subject on bed/surface):
              - Focal subject is male, female observer straddling/on top of him: STRICTLY FORBID \`cowgirl position\` and \`girl on top\`! Write \`1boy, 1girl, male focus, female pov, female out of frame, from above, straddling, vaginal\` (or \`anal\` / \`handjob\`) in Base; put \`boy, lying, on back, spread legs, penis, erection, target#vaginal\` on the focal male (\`characters[0]\`), and put \`girl, faceless female, head out of frame, straddling, thighs, pussy, source#straddling, source#vaginal\` (plus her visible limb/skin/hair/clothing traits) on the female observer's partial block (\`characters[1]\`)!
              - Focal subject is female, male observer on top pressing down: write \`1girl, 1boy, female focus, male pov, male out of frame, from above, missionary, boy on top, vaginal\` in Base; put \`girl, lying, on back, spread legs, pussy, target#vaginal\` on the focal female (\`characters[0]\`), and \`boy, faceless male, head out of frame, muscular arms, penis, erection, source#vaginal\` (plus his visible limb/skin/tattoo/sleeve traits) on the male observer's partial block (\`characters[1]\`)!
              - Same-sex (2boys / 2girls) observer on top looking down: \`2boys, male pov, from above, boy on top, anal\` or \`2girls, female pov, from above, girl on top, tribadism\`, keeping focal bottom in \`characters[0]\` and \`head out of frame\` top observer in \`characters[1]\`.
            • Focal subject ON TOP straddling/riding the observer lying below (camera \`from below\` looking UP at focal subject):
              - Focal subject is female riding male observer: \`1girl, 1boy, female focus, male pov, male out of frame, from below, cowgirl position, girl on top, straddling, vaginal\`.
              - Focal subject is male riding/topping female observer: STRICTLY FORBID \`cowgirl position\`! Write \`1boy, 1girl, male focus, female pov, female out of frame, from below, boy on top, straddling, upright straddle, vaginal\`.
            • Oral / Behind / Manual acts: \`from above\` for \`fellatio / irrumatio / cunnilingus / facial\` when focal subject kneels/lies below looking up (\`upturned eyes, looking at viewer\`); \`from behind, arched back, looking back\` for \`sex from behind / doggystyle / anal\`.
       3) Strict Genital & Trait Ownership (ZERO cross-body contamination!):
          - NEVER place \`penis\`, \`erection\`, \`testicles\`, \`pussy\`, \`clitoris\`, \`breasts\`, or \`nipples\` in \`Base.tag\`! Every genital and anatomical tag MUST sit strictly inside its owning character's \`characters[].tag\` (\`penis, erection, testicles\` ONLY in the male/futa character's block; \`pussy, clitoris, breasts\` ONLY in the female/intersex character's block), paired with \`sweat, shiny skin, trembling, motion lines, speed lines, saliva trail, pre-cum, pussy juice, cum\` and exact \`source#\` / \`target#\` role binding.`;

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
{{#nl}}{"position":"P2","tag":"1girl, 1boy, dutch angle, cowboy shot, depth of field, blurry background, bokeh, rim lighting, shadow, bedroom, night, moonlight, sitting on lap, hugging from behind, torso grab, sweat","nl":"Tilted close shot on a moonlit bed with shallow depth of field and rim lighting: one figure sits in the other's lap embraced from behind so both faces angle toward the viewer rather than flat profiles.","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, off-shoulder dress, collarbone, shiny skin, blush, watery eyes, half-closed eyes, parted lips, heavy breathing, looking at viewer, target#hugging from behind","nl":"小雪 leans back in his arms with her dress slipping off one shoulder, gazing out through damp lashes with parted lips."},{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white shirt, unbuttoned shirt, collarbone, sweat, blush, upturned eyes, furrowed brows, sideways glance, arms around waist, source#hugging from behind","nl":"沈清晏 wraps his arms tightly around her waist from behind, chin resting near her shoulder with a flushed gaze."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1girl, 1boy, dutch angle, cowboy shot, depth of field, blurry background, bokeh, rim lighting, shadow, bedroom, night, moonlight, sitting on lap, hugging from behind, torso grab, sweat","characters":[{"name":"小雪","tag":"girl, long black hair, blue eyes, off-shoulder dress, collarbone, shiny skin, blush, watery eyes, half-closed eyes, parted lips, heavy breathing, looking at viewer, target#hugging from behind"},{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white shirt, unbuttoned shirt, collarbone, sweat, blush, upturned eyes, furrowed brows, sideways glance, arms around waist, source#hugging from behind"}],"size":"portrait"}{{/nl}}`;

/**
 * 模式 4：嬷C专用（U 是第一人称镜头去看 C · 性别专属 POV + U 局部身体特征精准锚定防污染）
 */
export const INJECTOR_MOMO_C = `[Momo-C Gaze — First-Person User-Camera Gazing at {{char}} (Focal Lock on {{char}} + Partial-Observer Trait Isolation)]
1. First-Person Camera Physics & Partial-Body Isolation (THE CAMERA IS \`{{user}}\`'S OWN EYES — HARD RULES):
   - Spotlight & Face Lock: The core non-player character (\`{{char}}\`) is 100% the visual centerpiece and the ONLY full-face subject (\`looking at viewer\` / \`upturned eyes\` / \`looking back\`). NEVER let minor bystanders/servants/NPCs intrude! Because \`{{user}}\` IS the first-person observer, \`{{user}}\`'s full face MUST NEVER appear (\`head out of frame, faceless female/male\`), and \`from side\` profile two-shots are STRICTLY FORBIDDEN! (Include 2 full \`{{char}}\`s ONLY when two major non-player characters are intimately entangled without \`{{user}}\`).
   - Sex-Specific POV Tag: Check \`{{user}}\`'s actual sex from Persona/library/story and ALWAYS write \`female pov\` (if \`{{user}}\` is female) or \`male pov\` (if \`{{user}}\` is male) in \`Base.tag\` whenever \`{{user}}\` interacts! NEVER write bare \`pov\` alone and NEVER write \`pov crotch\`!
   - Tiered \`characters[]\` Isolation (CRITICAL — prevents NovelAI from cloning \`{{char}}\`'s appearance onto \`{{user}}\`'s body, grafting wrong genitals, or drawing wrong hair/skin/missing tattoos on \`{{user}}\`!):
     • Case A — Solo / Untouched beat: \`{{char}}\` is completely alone (\`1boy, solo\` or \`1girl, solo\` in Base; \`characters[]\` = \`[{{char}}]\` ONLY; write NO \`pov hands\`!).
     • Case B — Any \`{{user}}\` Body Part Enters Frame (hands, arms, shoulder/back-of-head edge, lap, thighs, torso, or NSFW genital contact):
       1) Count BOTH people honestly in \`Base.tag\` (\`1boy, 1girl\` / \`2boys\` / \`2girls\` + \`male focus\`/\`female focus\` for \`{{char}}\` + \`female pov\`/\`male pov\` + \`female/male out of frame\`);
       2) Put \`{{char}}\` FIRST in \`characters[0]\` with full library appearance, expression, gaze, outfit, and \`{{char}}\`'s own visible anatomy;
       3) Put \`{{user}}\` SECOND in \`characters[1]\` as a **Partial-Body Anchor Block** (if \`{{user}}\` is not yet in the library, register \`{{user}}\`'s full fixed profile via \`field:"new"\` in \`changes\` first!):
          - MUST state \`{{user}}\`'s exact sex (\`girl\` or \`boy\`) + \`faceless female\` / \`faceless male, head out of frame\` (exception to rule 1/7: a \`head out of frame\` partial block omits eyes & facial expression, and omits hair ONLY when 100% of \`{{user}}\`'s head/hair is outside the frame!);
          - **Visible-Part Trait Fidelity (NEVER let NAI randomize \`{{user}}\`!)**: faithfully include EVERY fixed & temporary trait from \`{{user}}\`'s profile/timeline that belongs to the visible body parts — exact skin tone (\`pale skin / dark skin / tan\`), physique (\`slender hands / muscular arms / curvy thighs\`), body/limb markings & accessories (\`tattoo, scar, mole, nail polish, ring, bracelet, watch, bandages, gloves\`), sleeve/lower-clothing visual fingerprint if clothed, \`{{user}}\`'s exact hair color/style ONLY if the back/side of \`{{user}}\`'s head or hair strands enter the frame edge (e.g. leaning in for a neck kiss), and \`{{user}}\`'s exact owned anatomy in NSFW (\`pussy, thighs\` or \`penis, erection\`) + \`source#\` / \`target#\` action!

${MOMO_SHARED_ENGINE}

Structure Reference ONLY (First-Person \`{{user}}\` camera looking down at \`{{char}}\` — \`{{char}}\` full focus in \`characters[0]\`, \`{{user}}\`'s partial hands/body isolated in \`characters[1]\` with exact sex & limb traits):
{{#nl}}{"position":"P2","tag":"1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, bedroom, night, moonlight, shadow, lying on bed, grabbing chin, wrist grab","nl":"First-person female POV looking down onto a moonlit bed with shallow bokeh: slender hands reaching from out of frame pin his wrist into the pillow and tilt his chin up toward the viewer.","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, blush, red ears, watery eyes, upturned eyes, parted lips, heavy breathing, looking at viewer, lying on back, target#wrist grab","nl":"沈清晏 lies beneath the viewer with an open shirt exposing his damp collarbone, gazing straight up into the lens with flushed ears and parted lips."},{"name":"主控","tag":"girl, faceless female, head out of frame, pale skin, slender hands, black nail polish, silver ring, white lace cuffs, reaching out, source#wrist grab, source#grabbing chin","nl":"Only the female viewer's pale hands with black nail polish, a silver ring, and white lace cuffs reach in from out of frame to pin his wrist and lift his chin, her head and hair completely outside the frame."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1boy, 1girl, male focus, female pov, pov hands, female out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, bedroom, night, moonlight, shadow, lying on bed, grabbing chin, wrist grab","characters":[{"name":"沈清晏","tag":"boy, long silver hair, messy hair, pale blue eyes, white dress shirt, unbuttoned shirt, pectorals, collarbone, sweat, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, lying on back, target#wrist grab"},{"name":"主控","tag":"girl, faceless female, head out of frame, pale skin, slender hands, black nail polish, silver ring, white lace cuffs, reaching out, source#wrist grab, source#grabbing chin"}],"size":"portrait"}{{/nl}}`;

/**
 * 模式 5：嬷U专用（C 是第一人称镜头去看 U · 性别专属 POV + C 局部身体特征精准锚定防污染）
 */
export const INJECTOR_MOMO_U = `[Momo-U Gaze — First-Person {{char}}-Camera Gazing at {{user}} (Focal Lock on {{user}} + Partial-Observer Trait Isolation)]
1. First-Person Camera Physics & Partial-Body Isolation (THE CAMERA IS \`{{char}}\`'S OWN EYES — HARD RULES):
   - Spotlight & Face Lock: The player protagonist \`{{user}}\` is 100% the visual centerpiece and the ONLY full-face subject (\`looking at viewer\` / \`upturned eyes\` / \`looking down\`). If \`{{user}}\` has no library entry yet, register \`{{user}}\` in \`changes\` with \`field:"new"\` first! Because \`{{char}}\` IS the first-person observer behind the lens, \`{{char}}\`'s full face MUST NEVER appear (\`head out of frame, faceless male/female\`), and \`from side\` profile two-shots are STRICTLY FORBIDDEN!
   - Sex-Specific POV Tag: Check \`{{char}}\`'s actual sex from library/card/story and ALWAYS write \`male pov\` (if \`{{char}}\` is male) or \`female pov\` (if \`{{char}}\` is female) in \`Base.tag\` whenever \`{{char}}\` touches/interacts with \`{{user}}\`! NEVER write bare \`pov\` alone and NEVER write \`pov crotch\`!
   - Tiered \`characters[]\` Isolation (CRITICAL — prevents NovelAI from cloning \`{{user}}\`'s traits onto \`{{char}}\`, randomizing \`{{char}}\`'s hair/skin/tattoos, or flipping NSFW anatomy!):
     • Case A — Solo / No-touch beat (even if \`{{char}}\` is in the same room talking!): draw \`{{user}}\` ALONE (\`1girl, solo\` or \`1boy, solo\` in Base; \`characters[]\` = \`[{{user}}]\` ONLY)! Do NOT draw \`{{char}}\` at all!
     • Case B — \`{{char}}\` Touches / Embraces / Kisses / Engages in NSFW with \`{{user}}\`:
       1) Count BOTH people honestly in \`Base.tag\` (\`1girl, 1boy\` / \`2boys\` / \`2girls\` + \`female focus\`/\`male focus\` for \`{{user}}\` + \`male pov\`/\`female pov\` + \`male/female out of frame\`);
       2) Put \`{{user}}\` FIRST in \`characters[0]\` with full library appearance, expression, gaze, outfit, and \`{{user}}\`'s own visible anatomy;
       3) Put \`{{char}}\` SECOND in \`characters[1]\` as a **Partial-Body Anchor Block**:
          - MUST state \`{{char}}\`'s exact sex (\`boy\` or \`girl\`) + \`faceless male\` / \`faceless female, head out of frame\` (exception to rule 1/7: a \`head out of frame\` partial block omits eyes & facial expression, and omits hair ONLY when 100% of \`{{char}}\`'s head/hair is outside the frame!);
          - **Visible-Part Trait Fidelity (NEVER omit \`{{char}}\`'s signature limb/body traits!)**: faithfully include EVERY fixed & temporary trait from \`{{char}}\`'s profile/timeline that belongs to the visible body parts — exact skin tone (\`tan / pale skin / dark skin\`), physique (\`muscular forearm, large hands, veined hands, broad shoulders\`), signature marks & accessories on visible parts (\`tattoo on hand/arm, scars, rings, watch, gloves, bandages\`), exact sleeve/clothing fingerprint if clothed, \`{{char}}\`'s exact hair color/style ONLY if the edge/back of \`{{char}}\`'s head leans into frame (e.g. burying face in \`{{user}}\`'s neck), and \`{{char}}\`'s exact owned anatomy in NSFW (\`penis, erection\` or \`pussy, thighs\`) + \`source#\` / \`target#\` action!

${MOMO_SHARED_ENGINE}

Structure Reference ONLY (First-Person \`{{char}}\` camera looking at \`{{user}}\` — \`{{user}}\` full focus in \`characters[0]\`, \`{{char}}\`'s partial hands/arms isolated in \`characters[1]\` with exact sex & signature limb traits):
{{#nl}}{"position":"P2","tag":"1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, rim lighting, moonlight, bedroom, hand on cheek, waist grab","nl":"First-person male POV in moonlit bokeh: a large tattooed hand reaches from out of frame to cup her cheek while his other forearm steadies her waist, keeping the entire spotlight on her face and figure.","characters":[{"name":"主控","tag":"girl, long black hair, red eyes, off-shoulder shirt, collarbone, bare shoulders, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, target#waist grab","nl":"主控 gazes straight up into the camera with damp upturned eyes, flushed cheeks, and parted lips."},{"name":"沈清晏","tag":"boy, faceless male, head out of frame, muscular forearm, large hands, tattoo on hand, rolled-up black sleeves, silver watch, source#waist grab, source#hand on cheek","nl":"Only 沈清晏's tattooed large hand, silver watch, and rolled-up black sleeve enter from out of frame to hold her cheek and waist, his head and hair completely outside the frame."}],"size":"portrait"}{{/nl}}{{^nl}}{"position":"P2","tag":"1girl, 1boy, female focus, male pov, pov hands, male out of frame, from above, cowboy shot, depth of field, blurry background, bokeh, rim lighting, moonlight, bedroom, hand on cheek, waist grab","characters":[{"name":"主控","tag":"girl, long black hair, red eyes, off-shoulder shirt, collarbone, bare shoulders, blush, red ears, watery eyes, upturned eyes, parted lips, looking at viewer, target#waist grab"},{"name":"沈清晏","tag":"boy, faceless male, head out of frame, muscular forearm, large hands, tattoo on hand, rolled-up black sleeves, silver watch, source#waist grab, source#hand on cheek"}],"size":"portrait"}{{/nl}}`;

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
    '叙事均衡（作者原版）：景别覆盖从远景到特写，人物与环境权重均衡。这里预填完整内置文本，你可以直接把去暖调版粘贴进来保存做对照，点「恢复默认」随时回到原版。',
  comic:
    '弹性 2～4 格多格漫画叙事（新增「单人霸屏主大格 + 小副格互动/特写」等 6 种版式 & 7 种切镜随机抽签 + 跨楼层避重）：自动注入高权重分格硬锚点并剥离反分格负面词；彩色、黑白、厚涂、Q 版全兼容。',
  momo:
    '嬷嬷通用（可单人可双人 · 磕 CP 与随心嬷）：不锁死某一人，单人高光拍单人，双人互动支持性别专属 POV 局部隔离或立体错位双人同框（严禁死板正侧面站桩），保证镜头多样性与 NSFW 防反转。',
  momo_c:
    '嬷C专用（U 第一人称凝视 C）：正脸与中心 100% 锁死核心角色 C；互动/NSFW 时自动使用性别专属 POV（female pov / male pov）并在 characters[1] 为 U 建立无脸局部特征隔离块（精准保留 U 的性别、肤色、手部纹身/饰品/衣袖与所属解剖特征），彻底杜绝特征克隆与上下体位反转。',
  momo_u:
    '嬷U专用（C 第一人称凝视 U）：正脸与中心 100% 锁死玩家主控 U（无接触时只画 U 单人）；互动/NSFW 时自动使用性别专属 POV 并在 characters[1] 为 C 建立无脸局部特征隔离块（精准保留 C 的性别、肤色、手臂纹身/疤痕/衣袖与所属解剖特征），彻底杜绝随机路人手与体位错乱。',
};

let customModeSeq = 0;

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
        ? `- 第一人称主体与局部角色块隔离铁律（最高优先级覆盖公共规范与上方思考清单）：镜头就是玩家 \`{{user}}\` 的第一人称眼睛！正脸与绝对中心 100% 锁死被凝视的那 1 位核心 \`{{char}}\`（放 \`characters[0]\`，剔除任何路人/侍从/无关 NPC 乱入，严禁 \`from side\` 双人并排侧面图）！
  · 无肢体接触时：拍 \`{{char}}\` 纯单人（Base 写 \`1boy, solo\` 或 \`1girl, solo\`，\`characters[]\` 只有 \`[{{char}}]\` 1 项，严禁凭空加手）。
  · 当 \`{{user}}\` 的手、手臂、肩颈发梢、腿部或下身进入画面与 \`{{char}}\` 触碰/亲吻/发生 NSFW 关系时：**绝不允许只写 1 个角色块（否则 NAI 会把 \`{{char}}\` 的发色五官克隆到 \`{{user}}\` 身体上并引发器官性转拼接！）**！必须在 Base 诚实计入双方人数并标明性别专属视角（按 \`{{user}}\` 真实性别写 \`female pov\` 或 \`male pov\` + \`female/male out of frame\`，**严禁单独写裸 \`pov\`，严禁写 \`pov crotch\`**），并在 \`characters[1]\` 为 \`{{user}}\` 建立**【无脸局部特征隔离块】**（若 \`{{user}}\` 未建档则先在 \`changes\` 输出 \`field:"new"\` 建全档）：
    1) 该局部块**覆盖常规全脸必填项**：必须写清 \`{{user}}\` 的准确性别（\`girl\`/\`boy\`）+ \`faceless female\`/\`faceless male, head out of frame\`，**免填且不写面部表情词与视线词**；当头部完全在画外时不写发色与瞳色（防止模型硬画第二颗头），仅当后脑/侧脸发丝贴近入镜（如埋颈亲吻）时才写出 \`{{user}}\` 档案中的真实发色发型！
    2) **入镜部位特征 100% 还原（严禁让 NAI 随机瞎编）**：凡是入镜身体部位在档案/人设/服装时间线里有的特征——真实肤色、手腕/手臂/腰腿体型、该部位的纹身/疤痕/痣/美甲/戒指/手链/腕表/手套/绷带、当前衣袖或下装视觉指纹、以及 NSFW 中属于 \`{{user}}\` 自己性别的可见器官与 \`source#/target#\` 动作——**必须一字不漏写进 \`characters[1].tag\`**！`
        : effectiveId === 'momo_u'
          ? `- 第一人称主体与局部角色块隔离铁律（最高优先级覆盖公共规范与上方思考清单）：镜头就是角色 \`{{char}}\` 的第一人称眼睛！正脸与绝对中心 100% 锁死玩家主控 \`{{user}}\`（放 \`characters[0]\`，若 \`{{user}}\` 未建档则立即按人设输出 \`field:"new"\` 建档；严禁 \`from side\` 双人并排侧面图）！
  · 无肢体接触时：哪怕 \`{{char}}\` 在同房间说话，画面也**严禁出现 \`{{char}}\`**（Base 写 \`1girl, solo\` 或 \`1boy, solo\`，\`characters[]\` 只有 \`[{{user}}]\` 1 项）。
  · 当 \`{{char}}\` 触碰/拥抱/亲吻/与 \`{{user}}\` 发生 NSFW 关系时：**绝不允许只写 1 个角色块（否则 NAI 会把 \`{{user}}\` 外貌克隆给 \`{{char}}\` 或画出毫无特征的随机路人手/错乱器官！）**！必须在 Base 诚实计入双方人数并按 \`{{char}}\` 真实性别写明 \`male pov\` 或 \`female pov\` + \`male/female out of frame\`（**严禁裸 \`pov\` 与 \`pov crotch\`**），并在 \`characters[1]\` 为 \`{{char}}\` 建立**【无脸局部特征隔离块】**：
    1) 该局部块**覆盖常规全脸必填项**：必须写清 \`{{char}}\` 的准确性别（\`boy\`/\`girl\`）+ \`faceless male\`/\`faceless female, head out of frame\`，**免填且不写面部表情词与视线词**；头部完全在画外时不写发色与瞳色，仅当额发/后脑边缘入镜（如埋首颈间）时才写 \`{{char}}\` 的真实发色发型！
    2) **入镜部位特征 100% 还原（严禁丢掉角色标志特征）**：必须把 \`{{char}}\` 档案与服装时间线中对应入镜部位的真实肤色、肌肉/青筋/骨节分明的大手或纤细手型、手臂/手背纹身、疤痕、戒指、腕表、手套、挽起的衬衫袖口/衣袖款式，以及 NSFW 中属于 \`{{char}}\` 自己性别的可见解剖器官与 \`source#/target#\` 动作，精准写进 \`characters[1].tag\`！`
          : `- 单双人自由与局部 POV 隔离：不锁死某一人，按剧情张力自由选择单人特写、性别专属第一人称（\`female pov\` / \`male pov\`，严禁 \`pov crotch\`）或双人完整同框的立体错位互动（坐腿上、背后环抱、高低差俯仰对视，严禁 \`from side\` 正侧面站桩）；若采用第一人称局部入镜互动，必须同样为画外观察者在 \`characters[1]\` 建立带真实性别、\`head out of frame\` 与入镜肢体全部特征（肤色/纹身/饰品/衣袖/所属器官）的局部角色块，绝不混进 Base！`;

    return `\n\n【当前导演模式补充｜${modeTitle}（最高优先级覆盖）】
${castRule}
- 词表解封与构图底线（覆盖公共基础表情限制）：允许并鼓励在主焦点角色块（\`characters[0]\`）中使用高张力微表情与视线真词（\`upturned eyes, sideways glance, watery eyes, tearing up, unfocused eyes, furrowed brows, biting lip, parted lips, heavy breathing, red ears, pleasure tears\`）；景别严禁选 \`wide shot\`，严禁把主焦点角色的正脸裁没！必须带 \`depth of field, blurry background, bokeh\` 与立体物理光影（严禁 \`warm/cold colors\` 等色调污染词）。单楼多图时每张必须错开俯仰角度与景别。
- 上下半身独立状态盘点与【NSFW 体位×视角×器官归属防反转硬核对】（重中之重，落笔前逐项核验）：
  1) 暧昧半脱场景分别核对上下半身衣着反差（\`open shirt, unbuttoned, off shoulder, shirt lift, unzipped pants, wet clothes\`），严禁一刀切写成全裸或全穿；
  2) 显式 NSFW 场景严禁上移裁成安全大头照，且**必须核对「谁在上、谁在下、镜头从哪往哪看、各自生理性别有什么器官」**：
     · **防男向体位词反转铁律**：在 Danbooru 中 \`cowgirl position\` / \`girl on top\` 强绑定「男在下仰视上方骑乘女」！因此**当女方在上骑乘/压制、镜头从上往下俯视（\`from above\`）躺在身下的男方时，绝对禁止写 \`cowgirl position\` 或 \`girl on top\`**！必须改写为：Base 填 \`1boy, 1girl, male focus, female pov, female out of frame, from above, straddling, vaginal\`（或对应性行为词），下方男方 \`characters[0]\` 填 \`boy, lying, on back, spread legs, penis, erection, target#vaginal\`，上方女方局部块 \`characters[1]\` 填 \`girl, faceless female, head out of frame, straddling, thighs, pussy, source#vaginal\`（附带其肤色/腿部特征）！反之，当女方骑在男方身上、从下往上仰视女方（\`from below, male pov\`）时才用 \`cowgirl position, girl on top\`；男方骑在女方身上、从下往上仰视男方（\`from below, female pov\`）时严禁写 \`cowgirl position\`，必须用 \`boy on top, upright straddle\`！
     · **器官物理隔离铁律**：\`Base.tag\` 严禁出现 \`penis, erection, testicles, pussy, clitoris, breasts\` 等任何性器官词！所有性器官词必须 100% 锁进真正拥有该生理器官的那个角色的 \`characters[].tag\` 内部，彻底杜绝男女生殖特征错长或扶她化污染！`;
  }
  if (effectiveId === 'comic') {
    return `\n\n【当前导演模式补充｜漫画分镜（最高优先级覆盖单帧限制）】
- 多格分镜覆盖「单次快门」与「单一景别」：本模式下每张入选图都是一页 2～4 格的不对称漫画分镜！在第二层 \`■ P<编号>｜Base\` 填槽时，必须额外明确**分格手法与版式几何**（优先从用户消息中【本轮动态导演抽签指令】给出的随机推荐切镜与几何版式中择一匹配，严禁每次机械重复同一版式！）。景别槽允许填写跨格组合（如 \`medium shot + close-up\`）。
- 正面分格硬锚点铁律（绝不可漏）：落最终 JSON 时，每张图的 \`Base.tag\` 最前端**必须包含** \`1.15::comic, multiple views, split screen::, panel layout, white border\`（没有这组词 NAI 根本不会分格！）；{{#nl}}\`Base.nl\` 必须用明确的英文面板划分句式逐格引导构图（如 \`A multi-panel comic page divided by crisp white panel borders... Main panel: ... Inset panel: ...\`），靠自然语言打破死板平分。{{/nl}}{{^nl}}搭配气泡与漫画表现词组织多格节奏。{{/nl}}
- Q版反差双端规则与零画风污染：凡选「Q版内心戏反差浮窗」时，**必须同时在 Base.tag 写 \`chibi, chibi inset, thought bubble\`，并在变 Q 角色自己的 \`characters[].tag\` 里也加上 \`chibi\`**{{#nl}}（其 \`characters[].nl\` 同步点明角落 Q 版小人）{{/nl}}！严禁输出任何色彩模式词（monochrome / full color / screentones）或全局色调词（warm/cold colors），100% 交给用户的彩色/黑白/Q版画师串决定画风；同一角色跨多格仍只计 1 人、只写 1 个角色块。`;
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
      momo_c: '',
      momo_u: '',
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
