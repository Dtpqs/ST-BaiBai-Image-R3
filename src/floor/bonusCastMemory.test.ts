import { beforeEach, describe, expect, it } from 'vitest';
import type { BonusCastMember } from '@/autoTag/bonusPresets';
import {
  clearBonusCastMemoryForTest,
  resolveInitialBonusCast,
  saveBonusCastMemory,
} from '@/floor/bonusCastMemory';

const makeLib = (names: string[]): BonusCastMember[] =>
  names.map(name => ({ name, appearanceTag: `${name} tag`, outfitTag: '', fandomTag: '', nl: '' }));

describe('bonusCastMemory（手动开盒人物选择记忆）', () => {
  beforeEach(() => {
    clearBonusCastMemoryForTest();
  });

  it('无历史记忆时按本楼正文匹配角色，未命中则取前 2 位', () => {
    const lib = makeLib(['阿雪', '顾舟', '配角A']);
    const r1 = resolveInitialBonusCast({ chatKey: 'chat_1', libraryCast: lib, floorText: '顾舟递来一杯热茶。' });
    expect(r1.fromMemory).toBe(false);
    expect(r1.selectedNames).toEqual(['顾舟']);

    const r2 = resolveInitialBonusCast({ chatKey: 'chat_1', libraryCast: lib, floorText: '窗外下起了雪。' });
    expect(r2.fromMemory).toBe(false);
    expect(r2.selectedNames).toEqual(['阿雪', '顾舟']);
  });

  it('提交后按聊天会话独立记住勾选与临时加人，换聊天不串人', () => {
    const lib = makeLib(['阿雪', '顾舟', '配角A']);
    const guest: BonusCastMember = { name: '小猫', appearanceTag: 'white cat', outfitTag: '', fandomTag: '', nl: '' };
    saveBonusCastMemory('chat_1', ['阿雪', '配角A'], [guest]);

    // 同一聊天打开：自动沿用上次选择（即使本楼只提到了顾舟）
    const sameChat = resolveInitialBonusCast({ chatKey: 'chat_1', libraryCast: lib, floorText: '顾舟走进房间。' });
    expect(sameChat.fromMemory).toBe(true);
    expect(sameChat.selectedNames).toEqual(['阿雪', '配角A']);
    expect(sameChat.customCast.map(c => c.name)).toEqual(['小猫']);

    // 不同聊天打开：完全隔离，走智能初选
    const otherChat = resolveInitialBonusCast({ chatKey: 'chat_2', libraryCast: lib, floorText: '顾舟走进房间。' });
    expect(otherChat.fromMemory).toBe(false);
    expect(otherChat.selectedNames).toEqual(['顾舟']);
    expect(otherChat.customCast).toEqual([]);
  });

  it('用户明确清空全员提交时保持留空记忆；角色从库删除时自动过滤', () => {
    const lib = makeLib(['阿雪', '顾舟']);
    saveBonusCastMemory('chat_empty', [], []);
    const rEmpty = resolveInitialBonusCast({ chatKey: 'chat_empty', libraryCast: lib, floorText: '阿雪笑了。' });
    expect(rEmpty.fromMemory).toBe(true);
    expect(rEmpty.selectedNames).toEqual([]);

    // 记住已删角色 + 保留角色：只保留仍存在于角色库中的
    saveBonusCastMemory('chat_filter', ['已删配角', '顾舟'], []);
    const rFilter = resolveInitialBonusCast({ chatKey: 'chat_filter', libraryCast: lib, floorText: '阿雪笑了。' });
    expect(rFilter.fromMemory).toBe(true);
    expect(rFilter.selectedNames).toEqual(['顾舟']);
  });
});
