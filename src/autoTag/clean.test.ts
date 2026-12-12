import { describe, expect, it } from 'vitest';

import {
  cleanHistoryText,
  cleanTargetText,
  prepareTargetText,
  stripCustomTags,
} from '@/autoTag/clean';
import { injectImageTags } from '@/autoTag/protocol';
import { rebaseImagePositions } from '@/autoTag/rebase';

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
});
