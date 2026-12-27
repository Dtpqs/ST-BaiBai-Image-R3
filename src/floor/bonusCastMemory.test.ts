import { beforeEach, describe, expect, it } from 'vitest';
import type { BonusCastMember } from '@/autoTag/bonusPresets';
import {
  bonusCastVersion,
  clearBonusCastMemoryForTest,
  ensureBonusCastOrUserFallback,
  pickBonusCastSubset,
  resolveBonusChatKey,
  resolveEffectiveBonusCast,
  resolveInitialBonusCast,
  saveBonusCastMemory,
} from '@/floor/bonusCastMemory';

const makeLib = (names: string[]): BonusCastMember[] =>
  names.map(name => ({ name, appearanceTag: `${name} tag`, outfitTag: '', fandomTag: '', nl: '' }));

describe('bonusCastMemory（严格所见即所得选人池 + 默认 U 保底）', () => {
  beforeEach(() => {
    clearBonusCastMemoryForTest();
  });

  it('新聊天无记忆时：仅默认勾选 {{char}} 与 {{user}}，绝不扫正文把过场配角或随机前 2 位塞进选人池', () => {
    const lib = makeLib(['配角甲', '主角A', '主控U', '配角乙']);
    const r1 = resolveInitialBonusCast({
      chatKey: 'chat_1',
      libraryCast: lib,
      charName: '主角A',
      userName: '主控U',
      floorText: '配角甲和配角乙在走廊上大声说话。',
    });
    expect(r1.fromMemory).toBe(false);
    expect(r1.selectedNames).toEqual(['主角A', '主控U']);

    // 即使后续角色库里又新加入了 NPC，也绝不自动勾选
    const libWithNewNpc = makeLib(['配角甲', '主角A', '主控U', '配角乙', '新来NPC']);
    const r2 = resolveInitialBonusCast({
      chatKey: 'chat_1',
      libraryCast: libWithNewNpc,
      charName: '主角A',
      userName: '主控U',
    });
    expect(r2.selectedNames).toEqual(['主角A', '主控U']);
  });

  it('已保存选人池后严格所见即所得：新入库 NPC 默认不勾选，换聊天完全独立隔离，且递增响应式版本号', () => {
    const lib = makeLib(['主角A', '主控U', '配角甲']);
    const guest: BonusCastMember = { name: '小猫', appearanceTag: 'white cat', outfitTag: '', fandomTag: '', nl: '' };
    const beforeVer = bonusCastVersion.value;
    saveBonusCastMemory('chat_1', ['主角A'], [guest]);
    expect(bonusCastVersion.value).toBe(beforeVer + 1);

    // 同一聊天后续新增 NPC：绝对保持未勾选，仅保留已选主角A + 临时小猫
    const expandedLib = makeLib(['主角A', '主控U', '配角甲', '新NPC']);
    const sameChat = resolveInitialBonusCast({
      chatKey: 'chat_1',
      libraryCast: expandedLib,
      charName: '主角A',
      userName: '主控U',
    });
    expect(sameChat.fromMemory).toBe(true);
    expect(sameChat.selectedNames).toEqual(['主角A']);
    expect(sameChat.customCast.map(c => c.name)).toEqual(['小猫']);

    // 不同聊天完全隔离
    const otherChat = resolveInitialBonusCast({
      chatKey: 'chat_2',
      libraryCast: expandedLib,
      charName: '主角A',
      userName: '主控U',
    });
    expect(otherChat.fromMemory).toBe(false);
    expect(otherChat.selectedNames).toEqual(['主角A', '主控U']);
    expect(otherChat.customCast).toEqual([]);
  });

  it('全部取消清空或主角未建档时：严格以 {{user}} (U) 作为保底出镜，绝不拉未选 NPC', () => {
    const libWithUser = makeLib(['配角甲', '主角A', '主控U']);
    saveBonusCastMemory('chat_empty', [], []);

    const effWithLibUser = resolveEffectiveBonusCast({
      chatKey: 'chat_empty',
      libraryCast: libWithUser,
      charName: '主角A',
      userName: '主控U',
    });
    expect(effWithLibUser.fromMemory).toBe(true);
    expect(effWithLibUser.selectedNames).toEqual([]);
    expect(effWithLibUser.usedUserFallback).toBe(true);
    expect(effWithLibUser.cast).toHaveLength(1);
    expect(effWithLibUser.cast[0].name).toBe('主控U');
    expect(effWithLibUser.cast[0].appearanceTag).toBe('主控U tag');

    // 库里只有无关 NPC 且尚未建档主控U：仍以 userName 构造干净 U 保底，绝不拉配角甲
    const npcOnlyLib = makeLib(['配角甲', '路人乙']);
    const effNpcOnly = resolveEffectiveBonusCast({
      chatKey: 'chat_npc_only',
      libraryCast: npcOnlyLib,
      charName: '主角A',
      userName: '星辰',
    });
    expect(effNpcOnly.usedUserFallback).toBe(true);
    expect(effNpcOnly.cast.map(c => c.name)).toEqual(['星辰']);
    expect(effNpcOnly.cast[0].appearanceTag).toBe('');

    // 手动传入空阵容也统一走 U 保底
    const manualEmpty = ensureBonusCastOrUserFallback([], npcOnlyLib, '星辰');
    expect(manualEmpty.usedUserFallback).toBe(true);
    expect(manualEmpty.cast.map(c => c.name)).toEqual(['星辰']);
  });

  it('角色从库删除后自动过滤，且 resolveBonusChatKey 统一收口聊天键', () => {
    const lib = makeLib(['主角A', '主控U']);
    saveBonusCastMemory('chat_filter', ['已删配角', '主角A'], []);
    const rFilter = resolveInitialBonusCast({
      chatKey: 'chat_filter',
      libraryCast: lib,
      charName: '主角A',
      userName: '主控U',
    });
    expect(rFilter.fromMemory).toBe(true);
    expect(rFilter.selectedNames).toEqual(['主角A']);

    expect(resolveBonusChatKey({ getCurrentChatId: () => 'chat-abc' })).toBe('chat-abc');
    expect(resolveBonusChatKey({ getCurrentChatId: () => '', groupId: 'g1' })).toBe('group:g1');
    expect(resolveBonusChatKey({ getCurrentChatId: () => '', characterId: 7 })).toBe('char:7');
    expect(resolveBonusChatKey(null)).toBe('default');
  });

  it('所选随机抽人（pickBonusCastSubset）：支持全部/1~2人/1人/2人，且多人候选池带轮转冷却雨露均沾', () => {
    const pool = makeLib(['角色1', '角色2', '角色3', '角色4', '角色5', '角色6']);

    // 1. all 原样返回全部
    expect(pickBonusCastSubset(pool, 'all').map(c => c.name)).toEqual(pool.map(c => c.name));

    // 2. random_1 连续抽 6 次，6 位候选角色雨露均沾全部轮到 1 次，0 连续撞人
    const seenSolo = new Set<string>();
    let prevSolo = '';
    for (let i = 0; i < 6; i++) {
      const picked = pickBonusCastSubset(pool, 'random_1', { chatKey: 'c_solo', rng: () => 0.1 });
      expect(picked).toHaveLength(1);
      expect(picked[0].name).not.toBe(prevSolo);
      prevSolo = picked[0].name;
      seenSolo.add(picked[0].name);
    }
    expect(seenSolo.size).toBe(6);

    // 3. random_2 每次严格出 2 位不重复，且连续 3 轮覆盖 6 位不同角色
    const seenDuo = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const picked = pickBonusCastSubset(pool, 'random_2', { chatKey: 'c_duo', rng: () => 0.2 });
      expect(picked).toHaveLength(2);
      expect(picked[0].name).not.toBe(picked[1].name);
      picked.forEach(p => seenDuo.add(p.name));
    }
    expect(seenDuo.size).toBe(6);

    // 4. random_1_2 根据随机值在 1 人与 2 人之间切换，且单人池不会越界
    expect(pickBonusCastSubset(pool, 'random_1_2', { chatKey: 'c_mix', rng: () => 0.2 })).toHaveLength(1);
    expect(pickBonusCastSubset(pool, 'random_1_2', { chatKey: 'c_mix', rng: () => 0.8 })).toHaveLength(2);
    expect(pickBonusCastSubset(makeLib(['唯一主角']), 'random_2')).toHaveLength(1);

    // 5. autoMatchFloor=true 时（AI 智能选人模式下首次打开手动弹窗）恢复按本楼正文匹配初选
    const autoInit = resolveInitialBonusCast({
      chatKey: 'c_auto_modal',
      libraryCast: makeLib(['配角甲', '主角A', '主控U']),
      charName: '主角A',
      userName: '主控U',
      floorText: '配角甲递来一把伞。',
      autoMatchFloor: true,
    });
    expect(autoInit.selectedNames).toEqual(['配角甲']);
  });
});
