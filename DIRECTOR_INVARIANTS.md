# 导演模式与 NAI 思维链红线清单（防回归档案）

> 本清单记录所有已经过实测排雷并定案的导演模式与思维链约束。后续任何版本迭代都不得回退下列条款，并由 `src/autoTag/directorModes.test.ts` 与 `src/winterSnowV5.test.ts` 的自动化断言强制守卫。

---

## 1. 漫画分镜（`comic`）红线

1. **禁止回流的生硬/错误词**：
   - `split screen`：在 Danbooru / NovelAI 中语义为「正中 50/50 对半分」，会直接毁掉斜切与不对称版式；**全链路禁用**。
   - `white border`、`panel layout`：`white border` 含义为「画布最外围套白色相框」，与 `panel layout` 叠加会造成粗大白边和呆板方框感；**全链路禁用**。
   - `1.15::comic` 强制前置加权：正面采用自然分格组合 `comic, multiple panels` + 自由版式词（`borderless panels, montage`、`diagonal split`、`overlapping panels`、`layered panels`、`asymmetrical layout`、`zoom layer`），不再强行包裹权重；`ensureComicPanelPositiveAnchor` **仅在副 API 漏写 `comic` 时做温和兜底**（补 `comic, multiple views`），已写 `comic` 时 100% 原样放行。
   - 空白文字气泡词（`speech bubble`、`dialogue bubble`、`narration box`）与空 `thought bubble`：因官方默认质量词自带 `no text`，文字气泡必然渲染为空框或乱码；**禁用空白文字气泡**，改用无字图标气泡与漫符（`spoken heart`、`spoken question mark`、`spoken exclamation mark`、`spoken ellipsis`、`sweatdrop`、`anger vein`、`emphasis lines`、`speed lines`、`motion lines`、`sound effects`）。
   - **Q 版二选一保底独立分格 + 位置自由不锁死最后一格**：凡触发 Q 版，只在 **① 纯独立 Q 版分格（无 `thought bubble`）** 与 **② 独立 Q 版分格 + 角落想法气泡 Q 同页双出（`chibi inset, thought bubble`）** 之间二选一——**独立 Q 版分格永远保底，绝不单独只画微小气泡 Q**；独立 Q 版格可自由放在开篇首格、中段插格、左上/右上斜格或收尾格，**绝不锁死在最后一格**；`thought bubble` 仅限配合双出方案装 Q 版或图标，绝不空放。
2. **必须保留的机制**：
   - 7 种切镜洗牌池**必须包含 `chibi_contrast`（自由 Q 版反差演出）**，且不影响其余 6 种切镜与 6 种版式/重心方向的公平洗牌；配备 **6 种真随机视觉重心方向（`COMIC_WEIGHT_DIRECTIONS`）** 打破固定的左大右小惯性；3 套轮换 JSON 协议示例必须方向各异、包含无硬框融合与双端 Q 版示范。
   - 副格重心保持**流动叙事（人物视角正反打、时间差推进、双人互动、独立 Q 版格）**，不把副格全部塞成纯静物/局部碎片。
   - 负面词自动剥离覆盖 `multiple views`、`multiple panels`、`split screen`、`comic`、`comic panels`、`manga`、`2/3/4koma`、`grid`、`collage`、`character/reference/ref sheet`、`screentone`、`halftone`、`dithering`；且仅当本图正向词实际含 `chibi` 时按需剥离负面 `chibi` / `super deformed` / `sd`。
   - 漫画微表情解封：`flustered`, `wavy mouth`, `widened eyes`, `sparkle eyes`, `panicked`, `sweatdrop`, `;d`, `>_<`, `puffed cheeks`, `sideways glance`, `blush stickers`。
   - 零色彩模式词与画风词干扰（兼容彩色、黑白、厚涂、Q 版画师串）。

---

## 2. 嬷系三档（`momo` / `momo_c` / `momo_u`）红线

1. **必须保留的核心出图体验**：
   - 多角度镜头轮换与跨楼层避重（高位俯视、低位仰视、`dutch angle`、`from behind / looking back`、CG 微距浮窗）；
   - `depth of field, blurry background, bokeh`；
   - **防避车铁律与全性向完整词表（只增不减）**：BG (`1boy, 1girl`) / BL (`2boys, yaoi`) / GL (`2girls, yuri`) / 四爱 (`pegging, strap-on`) / 双性与非常规设定全覆盖；完整保留上下半身独立衣着账本、感官词与具体性行为词表；所有解剖与穿戴道具 100% 锁进拥有者的 `characters[].tag`，Base 绝不放生殖器词；
   - **嬷C / 嬷U 分层视角**：轻手部触碰/口交俯视用性别专属 POV（`female pov` / `male pov`，严禁裸 `pov` 与 `pov crotch`；躺姿俯拍用 `medium shot` / `upper body`，不用 `cowboy shot`）；复杂全身交合（女上骑乘、BL/GL 互压、四爱 pegging、后入等）**不硬拗 `female pov + female out of frame`**，改用电影级斜俯/斜仰镜头 + 前景不露脸背影/腰臀大腿入画（仍锁死主角唯一正脸，且绝不翻成男上）；
   - **微表情按角色性别与人设气质分流**：男角色及隐忍/攻气人设优先 `furrowed brows, clenched teeth, biting lip, half-closed eyes, narrowed eyes, sharp gaze, sweat, red ears, parted lips, heavy breathing`（防画娘）；委屈/哭泣/柔美情境选用 `upturned eyes, watery eyes, tearing up, unfocused eyes, full-face blush, pleasure tears`。
2. **禁止回流的偏色与白框问题**：
   - CG 微距浮窗（`cg_zoom_inset`）**不得带 `white border` 或过重 `1.15::`**，统一用干净的 `multiple views, zoom layer`（且无 `comic` 词，不得误触发漫画锚点注入）。
   - 配光适量：日常室内/白天用 1 个干净物理光源，仅在剧情明确有月夜/烛火/戏剧逆光时适量叠 1 个辅助光；示例中不堆叠 3+ 层强光词，不在 Tag 或 NL 中施加全局暖黄/滤镜色偏。

---

## 3. 默认模式与公共思维链红线

1. **默认模式（`default`）**：彻底去除所有全局色调词（`warm colors`、`cold colors`、`cool colors`、`muted colors`、`golden hour`、`yellow tint`、`sepia` 等），色彩完全落回具体景物材质与用户的画师串本身，配光按场景适量。
2. **独立「NAI 思维链」库**：
   - 内置 5 套思维链分别与 5 套内置导演模式一对一锁死绑定（只能改内容，不可解绑或切换绑定）；
   - 自定义导演模式可通过「绑定」按钮自由绑定到任一内置或自定义思维链（未绑时回落 `[默认]` 思维链）；
   - 备份导入/导出 JSON 与「导演模式」一并打包，兼容旧版无思维链字段的备份。
