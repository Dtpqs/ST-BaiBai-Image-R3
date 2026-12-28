import { describe, expect, it } from 'vitest';

import {
  cleanHistoryText,
  cleanTargetText,
  prepareTargetText,
  resolveSafeInsertLine,
  stripCustomTags,
} from '@/autoTag/clean';
import { injectImageTags } from '@/autoTag/protocol';
import { rebaseImagePositions } from '@/autoTag/rebase';
import { injectSelectionTagsPreservingExisting } from '@/autoTag/selectionPlan';

describe('stripCustomTags', () => {
  it('配对块整删(含内部内容)', () => {
    expect(stripCustomTags('前文\n<snow>状态栏内容</snow>\n后文', ['snow'])).toBe('前文\n\n后文');
  });

  it('落单开/闭/自闭标签:只删标签本身', () => {
    expect(stripCustomTags('<snow>内容无闭合', ['snow'])).toBe('内容无闭合');
    expect(stripCustomTags('内容</snow>', ['snow'])).toBe('内容');
    expect(stripCustomTags('内容<snow/>', ['snow'])).toBe('内容');
  });

  it('中文标签名同样生效(前瞻而非词边界)', () => {
    expect(stripCustomTags('<雪>飘雪特效</雪>正文', ['雪'])).toBe('正文');
  });

  it('边界前瞻:不误吃同名前缀标签(<snow> 不吃 <snowball>)', () => {
    expect(stripCustomTags('<snowball>保留</snowball>', ['snow'])).toBe('<snowball>保留</snowball>');
  });

  it('带属性的开标签也整块删除', () => {
    expect(stripCustomTags('前<snow class="bar">内容</snow>后', ['snow'])).toBe('前后');
  });

  it('大小写不敏感', () => {
    expect(stripCustomTags('<SNOW>内容</SNOW>', ['snow'])).toBe('');
  });

  it('空名单 / 无匹配标签:原样返回', () => {
    const s = '<think>思维链</think>正文';
    expect(stripCustomTags(s, [])).toBe(s);
    expect(stripCustomTags(s, ['snow'])).toBe(s);
  });

  it('多个标签依次整删', () => {
    expect(stripCustomTags('<a>1</a>x<b>2</b>y', ['a', 'b'])).toBe('xy');
  });
});

describe('prompt body cleaning', () => {
  const source = `状态栏
<think>不可见思维</think>
<bbs_start>2026/8/16 10:00</bbs_start>
第一段正文
<snow>自定义状态</snow>
<bbi_image>1girl, silver hair<size>portrait</size></bbi_image>
第二段正文
<bbs_end>2026/8/16 10:05</bbs_end>
<bbs_items>
- 不应发送的物品旁注
</bbs_items>
尾部状态`;

  it('cleans historical floors like BaiBai Book while preserving image tags', () => {
    expect(cleanHistoryText(source, ['snow', 'bbi_image'])).toBe(
      `(起始时间:2026/8/16 10:00)
第一段正文

<bbi_image>1girl, silver hair<size>portrait</size></bbi_image>
第二段正文
(结束时间:2026/8/16 10:05)`,
    );
  });

  it('removes target noise and time markers without changing retained prose', () => {
    expect(cleanTargetText(source, ['snow'])).toBe(
      `第一段正文

<bbi_image>1girl, silver hair<size>portrait</size></bbi_image>

第二段正文`,
    );
  });

  it('builds stable position IDs mapped to original physical lines', () => {
    expect(prepareTargetText(source, ['snow'])).toEqual({
      promptText: `第一段正文 ⟦P1⟧

<bbi_image>1girl, silver hair<size>portrait</size></bbi_image> ⟦P2⟧

第二段正文 ⟦P3⟧`,
      segments: [
        { id: 'P1', sourceLine: 3, text: '第一段正文' },
        {
          id: 'P2',
          sourceLine: 5,
          text: '<bbi_image>1girl, silver hair<size>portrait</size></bbi_image>',
        },
        { id: 'P3', sourceLine: 6, text: '第二段正文' },
      ],
    });
  });

  it('keeps inline prose on one mapped source line after removing a block', () => {
    expect(prepareTargetText('前文<snow>隐藏</snow>后文', ['snow'])).toEqual({
      promptText: '前文 后文 ⟦P1⟧',
      segments: [{ id: 'P1', sourceLine: 0, text: '前文 后文' }],
    });
  });

  it('removes a lone closing time tag from the target', () => {
    expect(prepareTargetText('正文\n</bbs_end>', [])).toEqual({
      promptText: '正文 ⟦P1⟧',
      segments: [{ id: 'P1', sourceLine: 0, text: '正文' }],
    });
  });

  it('crops draft format examples before removing real time tags', () => {
    const text = `<draft_notes>
format example: <bbs_start>/<bbs_end>
</draft_notes>
<bbs_start>1978/9/15 10:15</bbs_start>
first useful line
second useful line
<bbs_end>1978/9/15 11:05</bbs_end>
<diary>tail content</diary>`;

    expect(prepareTargetText(text, [])).toEqual({
      promptText: `first useful line \u27e6P1\u27e7

second useful line \u27e6P2\u27e7`,
      segments: [
        { id: 'P1', sourceLine: 4, text: 'first useful line' },
        { id: 'P2', sourceLine: 5, text: 'second useful line' },
      ],
    });
  });

  it('keeps source offsets stable when emoji appear before removed blocks', () => {
    expect(
      prepareTargetText(
        '😀状态<snow><bbs_start>伪时间</bbs_start></snow>\n<bbs_start>真实时间</bbs_start>\n正文',
        ['snow'],
      ),
    ).toEqual({
      promptText: '正文 ⟦P1⟧',
      segments: [{ id: 'P1', sourceLine: 2, text: '正文' }],
    });
  });

  it('supports square-bracket BBCode customStripTags like [备注]...[/备注] without touching prefix siblings', () => {
    const text = [
      '第一段正文',
      '',
      '第二段正文',
      '',
      '[备注]',
      '这是折叠模块里的尾部总结。',
      '[/备注]',
      '[备注2]保留这行[/备注2]',
      '<StatusPlaceHolderImpl/>',
    ].join('\n');

    const prepared = prepareTargetText(text, ['备注']);
    expect(prepared.segments.map(s => s.text)).toEqual([
      '第一段正文',
      '第二段正文',
      '[备注2]保留这行[/备注2]',
    ]);
    expect(stripCustomTags(text, ['备注'])).not.toContain('尾部总结');
    expect(stripCustomTags(text, ['备注'])).toContain('[备注2]保留这行[/备注2]');
  });

  it('never assigns P-segments to standalone closing/paired bracket tags, bare XML tags, or dividers', () => {
    const text = [
      '第一段正文',
      '---',
      '<details>',
      '第二段正文',
      '</details>',
      '[备注]',
      '折叠尾部说明',
      '[/备注]',
      '<StatusPlaceHolderImpl/>',
    ].join('\n');

    // 未配置剔除标签时，闭合/成对标签行、裸 HTML 标签与状态栏占位标签均不得分配 P 位置，
    // 防止生图 tag 掉到闭合标签后面紧贴楼底盲盒。
    const prepared = prepareTargetText(text, []);
    expect(prepared.segments.map(s => s.text)).toEqual([
      '第一段正文',
      '第二段正文',
      '折叠尾部说明',
    ]);
    expect(prepared.segments.some(s => s.text.includes('[/备注]'))).toBe(false);
    expect(prepared.segments.some(s => s.text.includes('StatusPlaceHolderImpl'))).toBe(false);
  });

  it('does not swallow prose when <Think> mentions bare customStripTags opening tags like [小冰块] or <branches>', () => {
    const text = [
      '## Start:',
      '<Think>',
      '## Step 格式确认：',
      '1. 已开启附加内容：顶栏、时间锚点（`<bbs_start>`与`<bbs_end>`）、剧情选项（`<branches>`）、`[小冰块]`工作日志。',
      '2. 顺序：顶栏 -> `<bbs_start>` -> 正文 -> `<bbs_end>` -> `<branches>` -> `[小冰块]`日志。',
      '</Think>',
      '<!-- End of The ECoT -->',
      '【顶栏状态行】',
      '<bbs_start>2026-12-12 08:00</bbs_start>',
      '红毯铺满商场中庭，花篮排成两列。',
      '剪彩仪式开始，金色剪刀咔嚓剪断红绸。',
      '<bbs_end>2026-12-12 09:00</bbs_end>',
      '<branches>',
      'A. 继续逛商场',
      '</branches>',
      '[小冰块]',
      '工作日志内容',
      '[/小冰块]',
    ].join('\n');

    const prepared = prepareTargetText(text, ['branches', '小冰块']);
    expect(prepared.segments).toEqual([
      { id: 'P1', sourceLine: 9, text: '红毯铺满商场中庭，花篮排成两列。' },
      { id: 'P2', sourceLine: 10, text: '剪彩仪式开始，金色剪刀咔嚓剪断红绸。' },
    ]);
  });

  it('uses nearest-open-tag stack matching so an earlier stray [小冰块] outside <Think> cannot swallow prose before the real block', () => {
    const text = [
      '## Start:',
      '顶栏提示：本楼启用 `[小冰块]` 日志与 `<branches>` 选项。',
      '正文第一段。',
      '正文第二段。',
      '[小冰块]',
      '底部工作日志',
      '[/小冰块]',
      '<branches>',
      '选项 A',
      '</branches>',
    ].join('\n');

    const prepared = prepareTargetText(text, ['小冰块', 'branches']);
    expect(prepared.segments.map(s => s.text)).toEqual([
      '## Start:',
      '顶栏提示：本楼启用 ` ` 日志与 ` ` 选项。',
      '正文第一段。',
      '正文第二段。',
    ]);
    expect(stripCustomTags(text, ['小冰块', 'branches'])).toContain('正文第一段。');
    expect(stripCustomTags(text, ['小冰块', 'branches'])).toContain('正文第二段。');
    expect(stripCustomTags(text, ['小冰块', 'branches'])).not.toContain('底部工作日志');
    expect(stripCustomTags(text, ['小冰块', 'branches'])).not.toContain('选项 A');
  });

  it('keeps image tags anchored in prose during rebase when trailing [小冰块] / <bbs_items> blocks are appended after analysis', () => {
    const before = [
      '## Start:',
      '<Think>',
      '1. 已开启 `<bbs_start>`、`<bbs_end>`、`[小冰块]` 工作日志。',
      '</Think>',
      '<!-- End of The ECoT -->',
      '【顶栏】',
      '<bbs_start>10:00</bbs_start>',
      '第一幕：红毯迎宾。',
      '第二幕：登台剪彩。',
      '<bbs_end>10:30</bbs_end>',
    ].join('\n');

    const after = [
      before,
      '[小冰块]',
      '后置追加的日志',
      '[/小冰块]',
      '<bbs_items>',
      '物品记录',
      '</bbs_items>',
    ].join('\n');

    const planned = prepareTargetText(before, ['小冰块']);
    const images = [
      { position: 'P1', sourceLine: planned.segments[0].sourceLine, tag: 'scene1', nl: '', negative: '', characters: [], size: 'portrait' as const },
      { position: 'P2', sourceLine: planned.segments[1].sourceLine, tag: 'scene2', nl: '', negative: '', characters: [], size: 'landscape' as const },
    ];
    const rebased = rebaseImagePositions(after, planned.segments, images, ['小冰块']);
    expect(rebased).not.toBeNull();
    expect(rebased!.images.map(i => i.sourceLine)).toEqual([7, 8]);

    const injected = injectImageTags(after, rebased!.images);
    const lines = injected.split('\n');
    expect(lines[0]).toBe('## Start:');
    expect(lines[1]).toBe('<Think>');
    expect(lines[lines.indexOf('第一幕：红毯迎宾。') + 1]).toContain('scene1');
    expect(lines[lines.indexOf('第二幕：登台剪彩。') + 1]).toContain('scene2');
  });

  it('automatically escapes <bbi_image> out of paired frontend markup blocks like <chat>...</chat> while keeping inner prose visible to the planner', () => {
    const text = [
      '窗外风雪呼啸，她低头解锁屏幕。',
      '<chat>',
      '[与Mori的聊天界面]',
      '{Mori|blct9w.png|那是发条纤维。|23:44}',
      '{Mori|5fs6a2.png|只要您手里握着这部手机，协议边界就会保护您。|23:46}',
      '{Mori|81mhjn.png|不过，请稍微抬高一点脚尖。|23:46}',
      '</chat>',
      '她把手机贴在胸口，轻轻舒了一口气。',
    ].join('\n');

    // 未配置 customStripTags=['chat'] 时，副 API 依然能完整看到聊天内容用于作画与生成道具卡
    const prepared = prepareTargetText(text, []);
    const targetSeg = prepared.segments.find(s => s.text.includes('只要您手里握着这部手机'));
    expect(targetSeg).toBeDefined();
    expect(targetSeg!.sourceLine).toBe(4);

    // 落盘插入时自动逃逸到 </chat> 所在行之后，绝不破坏 <chat>...</chat> 结构
    expect(resolveSafeInsertLine(text, 4)).toBe(6);
    const injected = injectImageTags(text, [
      {
        position: targetSeg!.id,
        sourceLine: targetSeg!.sourceLine,
        tag: '1girl, glowing smartphone',
        nl: '',
        negative: '',
        characters: [],
        size: 'portrait',
      },
      {
        position: targetSeg!.id,
        sourceLine: targetSeg!.sourceLine,
        tag: 'no humans, glowing smartphone screen',
        nl: '',
        negative: '',
        characters: [],
        size: 'portrait',
      },
    ]);

    const chatOpenIdx = injected.indexOf('<chat>');
    const chatCloseIdx = injected.indexOf('</chat>');
    const firstImgIdx = injected.indexOf('<bbi_image>1girl, glowing smartphone');
    const secondImgIdx = injected.indexOf('<bbi_image>no humans, glowing smartphone screen');
    expect(chatOpenIdx).toBeGreaterThan(-1);
    expect(chatCloseIdx).toBeGreaterThan(chatOpenIdx);
    // 整个 <chat>...</chat> 内部严禁夹杂任何 <bbi_image>
    expect(injected.slice(chatOpenIdx, chatCloseIdx)).not.toContain('<bbi_image>');
    // 两张图按先后顺序紧贴 </chat> 下方、后文段落之前
    expect(firstImgIdx).toBeGreaterThan(chatCloseIdx);
    expect(secondImgIdx).toBeGreaterThan(firstImgIdx);
    expect(injected.indexOf('她把手机贴在胸口')).toBeGreaterThan(secondImgIdx);

    // 划词精准生图选中 <chat> 内台词时同样自动逃逸至 </chat> 外部
    const selRes = injectSelectionTagsPreservingExisting(
      text,
      '只要您手里握着这部手机，协议边界就会保护您。',
      [{ tag: 'close-up, glowing phone', nl: '', negative: '', characters: [], size: 'portrait' }],
      [],
    );
    expect(selRes).not.toBeNull();
    const selChatBlock = selRes!.nextText.slice(
      selRes!.nextText.indexOf('<chat>'),
      selRes!.nextText.indexOf('</chat>'),
    );
    expect(selChatBlock).not.toContain('<bbi_image>');
    expect(selRes!.nextText.indexOf('<bbi_image>close-up, glowing phone')).toBeGreaterThan(
      selRes!.nextText.indexOf('</chat>'),
    );
  });

  it('handles nested protected widgets ([chat]/<phone>/code fences/HTML containers) while leaving unknown or custom tags untouched', () => {
    const nested = [
      '<content>',
      '外层正文第一段。',
      '<phone>',
      '<chat>',
      '消息一行',
      '</chat>',
      '</phone>',
      '[chat]',
      '聊天消息',
      '[/chat]',
      '```html',
      '<div class="card">前端渲染卡</div>',
      '```',
      '尾声正文，提到一个落单的 <chat> 标签。',
      '最后一行。',
      '</content>',
    ].join('\n');

    // <content>：默认放行，外层正文留在原地
    expect(resolveSafeInsertLine(nested, 1)).toBe(1);
    // 多层嵌套 <phone><chat>...</chat></phone>：直接逃逸到最外层 </phone>（行 6）
    expect(resolveSafeInsertLine(nested, 4)).toBe(6);
    // 成对方括号 [chat]...[/chat]：逃逸到 [/chat]（行 9）
    expect(resolveSafeInsertLine(nested, 8)).toBe(9);
    // 代码围栏 ```html...```：逃逸到闭合围栏（行 12）
    expect(resolveSafeInsertLine(nested, 11)).toBe(12);
    // 落单未闭合 <chat>：绝不误触发逃逸
    expect(resolveSafeInsertLine(nested, 13)).toBe(13);
    expect(resolveSafeInsertLine(nested, 14)).toBe(14);
  });

  it('never pushes story images out of <context>, multi-act custom tags, plain <div> wrappers, while still protecting tables/details/flex-divs and chat widgets', () => {
    // 1. 复现真实用户预设结构：<context><title>...</title><bbs_start>...\n</bbs_start> + 正文 + <span> + <bbs_end> + 尾部人物状态 + </context>
    const contextWrapped = [
      '<context><title>',
      'Chapter: 2',
      'Title: 雪夜长灯',
      '</title><bbs_start>冬月十五·亥时二刻',
      '</bbs_start>',
      '',
      '第一段正文：红烛摇曳，他抬手按住了桌案边缘。',
      '',
      '第二段正文：窗外寒风掠过廊檐，茶盏里升起细微白雾。',
      '',
      '<span style="color: var(--SmartThemeQuoteColor, #C5A059);">*第三段斜体心理描写。*</span>',
      '',
      '<bbs_end>冬月十五·亥时三刻</bbs_end>',
      '',
      '【所处】书房案前',
      '【衣饰】玄色暗纹长袍',
      '</context>',
    ].join('\n');

    const prepared = prepareTargetText(contextWrapped, []);
    const p1 = prepared.segments.find(s => s.text.includes('第一段正文'))!;
    const p2 = prepared.segments.find(s => s.text.includes('第二段正文'))!;
    expect(p1).toBeDefined();
    expect(p2).toBeDefined();
    expect(resolveSafeInsertLine(contextWrapped, p1.sourceLine)).toBe(p1.sourceLine);
    expect(resolveSafeInsertLine(contextWrapped, p2.sourceLine)).toBe(p2.sourceLine);

    const injected = injectImageTags(contextWrapped, [
      {
        position: p1.id,
        sourceLine: p1.sourceLine,
        tag: 'scene_first_para',
        nl: '',
        negative: '',
        characters: [],
        size: 'portrait',
      },
      {
        position: p2.id,
        sourceLine: p2.sourceLine,
        tag: 'scene_second_para',
        nl: '',
        negative: '',
        characters: [],
        size: 'landscape',
      },
    ]);
    expect(injected.indexOf('scene_first_para')).toBeGreaterThan(injected.indexOf('第一段正文'));
    expect(injected.indexOf('scene_first_para')).toBeLessThan(injected.indexOf('第二段正文'));
    expect(injected.indexOf('scene_second_para')).toBeGreaterThan(injected.indexOf('第二段正文'));
    expect(injected.indexOf('scene_second_para')).toBeLessThan(injected.indexOf('<bbs_end>'));
    expect(injected.indexOf('scene_second_para')).toBeLessThan(injected.indexOf('</context>'));

    // 2. 分幕自定义标签（<第一幕>/<第二幕>/<回忆>/普通 <div class="story">）：一律默认放行，绝不误推
    const splitActs = [
      '<div class="story">',
      '<第一幕>',
      '第一幕正文。',
      '<chat>',
      '{角色A|a.png|手机消息|23:40}',
      '</chat>',
      '</第一幕>',
      '<第二幕>',
      '第二幕正文。',
      '<div style="display: flex; gap: 8px">',
      '左右分栏内联卡片',
      '</div>',
      '<table>',
      '<tr><td>表格行</td></tr>',
      '</table>',
      '</第二幕>',
      '</div>',
    ].join('\n');

    expect(resolveSafeInsertLine(splitActs, 2)).toBe(2); // <第一幕> + 普通 <div> 放行
    expect(resolveSafeInsertLine(splitActs, 4)).toBe(5); // 内嵌 <chat> 严格逃逸至 </chat>
    expect(resolveSafeInsertLine(splitActs, 8)).toBe(8); // <第二幕> 放行
    expect(resolveSafeInsertLine(splitActs, 10)).toBe(11); // display:flex <div> 卡片严格逃逸
    expect(resolveSafeInsertLine(splitActs, 13)).toBe(14); // <table> 严格逃逸
  });
});
