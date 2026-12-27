import { beforeEach, describe, expect, it } from 'vitest';
import type { BonusCastMember } from '@/autoTag/bonusPresets';
import {
  bonusCastVersion,
  clearBonusCastMemoryForTest,
  ensureBonusCastOrUserFallback,
  loadBonusCastMemory,
  loadManualBonusDrawMemory,
  pickBonusCastPerPreset,
  pickBonusCastSubset,
  resolveBonusChatKey,
  resolveEffectiveBonusCast,
  resolveInitialBonusCast,
  resolveManualBonusDrawInitial,
  saveBonusCastMemory,
  saveManualBonusDrawMemory,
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

  it('楼层手动开盒记忆与全局设置完全物理隔离：手动改动绝不覆盖全局名单，切换自动仍严格走全局', () => {
    const lib = makeLib(['角色1', '角色2', '角色3', '角色4']);
    // 1. 设置页配置全局 4 人池
    saveBonusCastMemory('chat_iso', ['角色1', '角色2', '角色3', '角色4'], []);
    const verAfterGlobal = bonusCastVersion.value;

    // 2. 首次打开手动开盒弹窗（全局处于手动勾选 + 随机 2 人）：礼貌预载全局 4 人与 random_2
    const firstManual = resolveManualBonusDrawInitial({
      chatKey: 'chat_iso',
      libraryCast: lib,
      charName: '角色1',
      userName: '角色2',
      globalCastMode: 'manual',
      globalPickMode: 'random_2',
    });
    expect(firstManual.fromMemory).toBe(false);
    expect(firstManual.selectedNames).toEqual(['角色1', '角色2', '角色3', '角色4']);
    expect(firstManual.castPickMode).toBe('random_2');

    // 3. 用户在手动开盒里改为仅选「角色3」+「全部出镜」并提交：仅写入手动独立记忆，全局名单与版本号纹丝不动
    saveManualBonusDrawMemory('chat_iso', ['角色3'], [], 'all');
    expect(bonusCastVersion.value).toBe(verAfterGlobal);
    expect(loadBonusCastMemory('chat_iso')?.selectedNames).toEqual(['角色1', '角色2', '角色3', '角色4']);
    expect(loadManualBonusDrawMemory('chat_iso')).toMatchObject({
      selectedNames: ['角色3'],
      castPickMode: 'all',
    });

    // 4. 再次打开手动开盒弹窗：保留手动自己的设置（角色3 + all）
    const secondManual = resolveManualBonusDrawInitial({
      chatKey: 'chat_iso',
      libraryCast: lib,
      charName: '角色1',
      userName: '角色2',
      globalCastMode: 'manual',
      globalPickMode: 'random_2',
    });
    expect(secondManual.fromMemory).toBe(true);
    expect(secondManual.selectedNames).toEqual(['角色3']);
    expect(secondManual.castPickMode).toBe('all');

    // 5. 自动触发（同轮/单独轮）只读全局：仍拿到完整 4 人池，完全不受手动开盒的「仅角色3」影响
    const autoEffective = resolveEffectiveBonusCast({
      chatKey: 'chat_iso',
      libraryCast: lib,
      charName: '角色1',
      userName: '角色2',
    });
    expect(autoEffective.cast.map(c => c.name)).toEqual(['角色1', '角色2', '角色3', '角色4']);
  });

  it('pickBonusCastPerPreset 逐张独立抽签：4 人池抽 2 张随机 2 人两张互不重叠，全部出镜则每张 4 人全员同框', () => {
    const pool = makeLib(['角色1', '角色2', '角色3', '角色4']);

    const allSlots = pickBonusCastPerPreset(pool, 2, 'all', { chatKey: 'c_per_all' });
    expect(allSlots).toHaveLength(2);
    expect(allSlots[0].map(c => c.name)).toEqual(['角色1', '角色2', '角色3', '角色4']);
    expect(allSlots[1].map(c => c.name)).toEqual(['角色1', '角色2', '角色3', '角色4']);

    const duoSlots = pickBonusCastPerPreset(pool, 2, 'random_2', { chatKey: 'c_per_duo', rng: () => 0.15 });
    expect(duoSlots).toHaveLength(2);
    expect(duoSlots[0]).toHaveLength(2);
    expect(duoSlots[1]).toHaveLength(2);
    const union = new Set([...duoSlots[0].map(c => c.name), ...duoSlots[1].map(c => c.name)]);
    expect(union.size).toBe(4);
  });

  it('同轮首楼 includeUnarchivedLead：未手动保存时兼容尚未建档的主角与主控；用户显式清空后仍严守 U 保底', () => {
    const firstFloor = resolveEffectiveBonusCast({
      chatKey: 'chat_brand_new',
      libraryCast: [],
      charName: '林雾',
      userName: '星辰',
      includeUnarchivedLead: true,
    });
    expect(firstFloor.cast.map(c => c.name)).toEqual(['林雾', '星辰']);

    saveBonusCastMemory('chat_explicit_clear', [], []);
    const cleared = resolveEffectiveBonusCast({
      chatKey: 'chat_explicit_clear',
      libraryCast: [],
      charName: '林雾',
      userName: '星辰',
      includeUnarchivedLead: true,
    });
    expect(cleared.usedUserFallback).toBe(true);
    expect(cleared.cast.map(c => c.name)).toEqual(['星辰']);
  });

  it('AI 智能选人默认显示全库便于取消不想出镜的角色，且手动开盒独立支持所选随机出镜 ai_pick', () => {
    const lib = makeLib(['主角A', '主控U', '配角B', '反派C']);
    // 1. AI 智能选人无保存记录时默认全选当前库，方便直接取消不想出镜的反派C
    const aiInit = resolveInitialBonusCast({
      chatKey: 'chat_ai_filter',
      libraryCast: lib,
      charName: '主角A',
      userName: '主控U',
      defaultSelectAll: true,
    });
    expect(aiInit.fromMemory).toBe(false);
    expect(aiInit.selectedNames).toEqual(['主角A', '主控U', '配角B', '反派C']);

    // 2. 用户在设置页取消反派C后落盘，此后新增路人D默认不勾选，且反派C被过滤出局
    saveBonusCastMemory('chat_ai_filter', ['主角A', '主控U', '配角B'], []);
    const expanded = makeLib(['主角A', '主控U', '配角B', '反派C', '路人D']);
    const afterFilter = resolveEffectiveBonusCast({
      chatKey: 'chat_ai_filter',
      libraryCast: expanded,
      charName: '主角A',
      userName: '主控U',
      defaultSelectAll: true,
    });
    expect(afterFilter.fromMemory).toBe(true);
    expect(afterFilter.cast.map(c => c.name)).toEqual(['主角A', '主控U', '配角B']);

    // 3. 手动开盒首次打开沿用过滤后的名单且支持保存 ai_pick（所选随机出镜），绝不污染全局名单
    const firstManual = resolveManualBonusDrawInitial({
      chatKey: 'chat_ai_filter',
      libraryCast: expanded,
      charName: '主角A',
      userName: '主控U',
      globalCastMode: 'auto',
      globalPickMode: 'all',
    });
    expect(firstManual.selectedNames).toEqual(['主角A', '主控U', '配角B']);
    expect(firstManual.castPickMode).toBe('ai_pick');

    saveManualBonusDrawMemory('chat_ai_filter', ['主角A', '配角B'], [], 'ai_pick');
    expect(loadManualBonusDrawMemory('chat_ai_filter')).toMatchObject({
      selectedNames: ['主角A', '配角B'],
      castPickMode: 'ai_pick',
    });
    // 全局名单纹丝不动
    expect(loadBonusCastMemory('chat_ai_filter')?.selectedNames).toEqual(['主角A', '主控U', '配角B']);
  });
});
