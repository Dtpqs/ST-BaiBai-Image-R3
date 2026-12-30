import { requestFloorTags } from '@/autoTag/runner';
import { confirmDialog } from '@/components/confirm';
import { openBonusDrawModal } from '@/floor/bonusDraw';
import { ensureChatObserver, onChatMutation } from '@/floor/chatObserver';
import { isCurrentChatExcluded, settings } from '@/state/settings';
import { getContext, isAiStoryMessage } from '@/st/context';
import { hasStoryImageTagTrace } from '@/st/imageTagRegex';

/**
 * 楼层「生成生图 tag」按钮注入。
 *
 * 每个剧情楼的 .extraMesButtons(ST 扩展按钮区,"⋯" 展开)追加一个调色板按钮
 * (与扩展菜单入口同款图标):
 * - 无 tag 的楼:直接分析并写入 tag;
 * - 已有 tag 的楼:先弹插件自绘确认窗,确认后剔除旧 tag、重新分析写入
 *   (旧图片保留在卡片历史里,新 tag 的卡片按 stale 机制展示旧图)。
 *
 * 给谁不给谁**只由 st/context.ts 的 isAiStoryMessage 说话**,与自动流程、与 runner
 * 的兜底闸门是同一个谓词:AI 楼给、用户楼与 ST 真系统楼不给,而被 /hide 隐藏的普通楼
 * 照给——它仍是剧情楼,runner 也放行。旧版这里直接读 DOM 的 is_system 属性,隐藏楼
 * 一律没有按钮(用户报的正是这个),而属性变更又不在 observer 的监听范围里,
 * 于是「隐藏前渲染过的楼留着按钮、隐藏后重渲染的楼没有按钮」同一条聊天两种样子。
 *
 * 按钮是纯 DOM(fa 图标与 ST 原生扩展按钮同款观感),不进 Vue 树。
 * ST 重渲染会重建楼层 DOM,共用的 #chat 观察器(floor/chatObserver.ts)负责幂等对账
 * (该有的补、该撤的撤)。
 */

const BUTTON_CLASS = 'bbi-tag-action';
// 与扩展菜单入口同款调色板图标
const ICON_CLASS = 'fa-palette';
const BONUS_BUTTON_CLASS = 'bbi-bonus-action';
const BONUS_ICON_CLASS = 'fa-gift';

let bound = false;
/** 正在后台生成盲盒的楼层集合（跨 ST 重渲染维持转圈状态并防止同楼重复连点） */
const runningBonusFloors = new Set<number>();
/** 正在执行「生成/重生成本楼 tag」的楼层集合（与悬浮快捷挂件同源共享状态） */
const runningTagFloors = new Set<number>();

export function isFloorBonusRunning(floor: number): boolean {
  return runningBonusFloors.has(floor);
}

export function isFloorTagRunning(floor: number): boolean {
  return runningTagFloors.has(floor);
}

function setRunning(button: HTMLElement, running: boolean): void {
  button.dataset.running = running ? '1' : '';
  button.classList.toggle(ICON_CLASS, !running);
  button.classList.toggle('fa-spinner', running);
  button.classList.toggle('fa-spin', running);
}

function syncTagFloorSpinner(floor: number): void {
  const running = runningTagFloors.has(floor);
  const btn = document.querySelector<HTMLElement>(`#chat .mes[mesid="${floor}"] .${BUTTON_CLASS}`);
  if (btn) setRunning(btn, running);
}

function setBonusRunning(button: HTMLElement, running: boolean): void {
  button.dataset.running = running ? '1' : '';
  button.classList.toggle(BONUS_ICON_CLASS, !running);
  button.classList.toggle('fa-spinner', running);
  button.classList.toggle('fa-spin', running);
  button.title = running
    ? '画集特典盲盒正在后台生成中…'
    : '画集特典盲盒（手动挑人/随机或指定样式生成特典）';
}

function syncBonusFloorSpinner(floor: number): void {
  const running = runningBonusFloors.has(floor);
  const btn = document.querySelector<HTMLElement>(`#chat .mes[mesid="${floor}"] .${BONUS_BUTTON_CLASS}`);
  if (btn) setBonusRunning(btn, running);
}

/**
 * 楼层「生成 / 重新生成生图 tag」统一执行入口（楼层编辑栏与悬浮快捷挂件共用）。
 */
export async function triggerFloorTagAction(floor: number): Promise<boolean> {
  if (!Number.isInteger(floor)) {
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '柏宝绘');
    return false;
  }
  if (runningTagFloors.has(floor)) {
    toastr.info(`第 ${floor} 楼的生图 tag 正在生成中，请稍候…`, '柏宝绘');
    return false;
  }
  const context = getContext();
  const message = context?.chat?.[floor];
  if (!context || !message) {
    console.warn('[柏宝绘] 楼层按钮找不到对应消息', { floor });
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '柏宝绘');
    return false;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '柏宝绘');
    return false;
  }
  if (isCurrentChatExcluded()) {
    toastr.warning('当前角色已在排除名单中，未触发生成', '柏宝绘');
    return false;
  }

  const hasTags = hasStoryImageTagTrace(message.mes ?? '');
  if (hasTags) {
    const ok = await confirmDialog({
      title: '重新生成 tag',
      text: '本楼已有正文生图 tag。重新生成会先删除原正文 tag 再写入新的；已生成的图片保留在卡片历史里，已开启的画集特典盲盒也会完整保留，不会丢失。',
      confirmText: '重新生成',
    });
    if (!ok) return false;
  }

  runningTagFloors.add(floor);
  syncTagFloorSpinner(floor);
  try {
    await requestFloorTags(floor, { replace: hasTags });
    return true;
  } finally {
    runningTagFloors.delete(floor);
    syncTagFloorSpinner(floor);
  }
}

/**
 * 楼层「手动开画集特典盲盒」统一执行入口（楼层编辑栏与悬浮快捷挂件共用）。
 */
export function triggerFloorBonusAction(floor: number): boolean {
  if (!Number.isInteger(floor)) {
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '画集特典');
    return false;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '画集特典');
    return false;
  }
  if (runningBonusFloors.has(floor)) {
    toastr.info(`第 ${floor} 楼的画集特典正在后台生成中，请稍候…`, '画集特典');
    return false;
  }
  openBonusDrawModal(floor, {
    onRunningChange: running => {
      if (running) runningBonusFloors.add(floor);
      else runningBonusFloors.delete(floor);
      syncBonusFloorSpinner(floor);
    },
  });
  return true;
}

async function onActivate(button: HTMLElement): Promise<void> {
  if (button.dataset.running === '1') return;
  const floor = Number(button.closest('.mes')?.getAttribute('mesid'));
  await triggerFloorTagAction(floor);
}

function createButton(): HTMLDivElement {
  const button = document.createElement('div');
  // mes_button 与 .extraMesButtons 里的 ST 原生扩展按钮同类(menu_button 是通用菜单按钮,样式不同)
  button.className = `mes_button fa-solid ${ICON_CLASS} ${BUTTON_CLASS}`;
  button.title = '生成生图 tag（已有 tag 时重新生成）';
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = () => void onActivate(button);
  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  return button;
}

function createBonusButton(): HTMLDivElement {
  const button = document.createElement('div');
  button.className = `mes_button fa-solid ${BONUS_ICON_CLASS} ${BONUS_BUTTON_CLASS}`;
  button.title = '画集特典盲盒（手动挑人/随机或指定样式生成特典）';
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = () => {
    const floor = Number(button.closest('.mes')?.getAttribute('mesid'));
    triggerFloorBonusAction(floor);
  };
  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  return button;
}

/**
 * 按钮与「谁该有按钮」对账(幂等、双向):该有的补,该撤的撤。
 *
 * 双向是必需的——只补不撤时,判据变了(排除名单里加了这个角色、/role 把楼改成系统楼)
 * 也只有等整段重渲染才生效,期间留着的按钮点了只会撞上 runner 的兜底闸门。
 * 正在跑的那颗不撤:它的 spinner 与 running 标记要留到本次请求收尾。
 */
function syncButtons(): void {
  const chat = getContext()?.chat;
  // 上下文还没就绪:什么都别做——此时「谁该有」无从判断,照着空 chat 对账会把按钮全撤掉
  if (!chat) return;
  // 排除角色:该聊天整条自动 tag 链路停用(与柏宝书同名单),手动按钮一并撤掉
  const excluded = isCurrentChatExcluded();
  for (const mesEl of document.querySelectorAll<HTMLElement>('#chat .mes')) {
    const extra = mesEl.querySelector('.extraMesButtons');
    if (!extra) continue;
    const floor = Number(mesEl.getAttribute('mesid'));
    // 判据吃 chat 里的消息对象,不吃 DOM 的 is_system 属性(见文件头注释)。
    // 顺带的好处:/hide 只翻属性、不动 DOM 树,本来就触发不了 observer,现在也无需触发。
    const wanted = !excluded && Number.isInteger(floor) && isAiStoryMessage(chat[floor]);
    const existing = extra.querySelector<HTMLElement>(`.${BUTTON_CLASS}`);
    if (wanted && !existing) {
      const btn = createButton();
      if (runningTagFloors.has(floor)) setRunning(btn, true);
      extra.appendChild(btn);
    } else if (wanted && existing) {
      setRunning(existing, runningTagFloors.has(floor));
    } else if (!wanted && existing && existing.dataset.running !== '1') {
      existing.remove();
    }

    const existingBonus = extra.querySelector<HTMLElement>(`.${BONUS_BUTTON_CLASS}`);
    if (wanted && !existingBonus) {
      const btn = createBonusButton();
      if (runningBonusFloors.has(floor)) setBonusRunning(btn, true);
      extra.appendChild(btn);
    } else if (wanted && existingBonus) {
      setBonusRunning(existingBonus, runningBonusFloors.has(floor));
    } else if (!wanted && existingBonus && existingBonus.dataset.running !== '1') {
      existingBonus.remove();
    }
  }
}

/** 绑定楼层按钮注入(幂等)。#chat 在 ST 静态模板里,绑定时不存在则说明环境异常,直接放弃。 */
export function bindTagActionButtons(): boolean {
  if (bound) return true;
  // 观察器与卡片自愈共用一个(floor/chatObserver.ts):同一棵树别观察两遍,
  // 开销在浏览器收集 MutationRecord 那一侧,不在回调侧。
  if (!ensureChatObserver()) return false;
  bound = true;
  onChatMutation(syncButtons);
  syncButtons();
  return true;
}
