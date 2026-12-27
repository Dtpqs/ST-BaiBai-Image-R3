import { h, render } from 'vue';
import { requestFloorBonus } from '@/autoTag/runner';
import { resolveBonusChatKey } from '@/floor/bonusCastMemory';
import BonusDrawModal from '@/floor/BonusDrawModal.vue';
import { getContext } from '@/st/context';
import { stripImageTags } from '@/st/imageTagRegex';
import { charTagsBeforeFloor } from '@/state/charTags';
import { settings } from '@/state/settings';

const HOST_ID = 'bbi-app-host';
const LEAVE_MS = 160;
let closeCurrent: (() => void) | null = null;

export interface OpenBonusDrawOptions {
  /** 后台生成状态变化回调（供楼层礼盒按钮同步显示转圈进度） */
  onRunningChange?: (running: boolean) => void;
  /** 预选指定的特典词条 id（由联动集邮册发起「补抽这一款」时传入） */
  initialPresetId?: string;
}

/** 命令式挂载楼层「画集特典盲盒」开盒弹窗到主插件 shadow root，隔离 ST 全局样式。 */
export function openBonusDrawModal(floor: number, opts: OpenBonusDrawOptions = {}): void {
  const ctx = getContext();
  const message = ctx?.chat?.[floor];
  if (!ctx || !message) {
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '画集特典');
    return;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '画集特典');
    return;
  }

  closeCurrent?.();

  const shadow = document.getElementById(HOST_ID)?.shadowRoot;
  if (!shadow) {
    toastr.error('插件界面尚未初始化，无法打开画集特典窗口', '画集特典');
    return;
  }

  const container = document.createElement('div');
  shadow.appendChild(container);

  const entries = charTagsBeforeFloor(floor + 1);
  const floorText = stripImageTags(message.mes ?? '');
  const chatKey = resolveBonusChatKey(ctx);
  const charName = ctx.name2 ?? '';
  const userName = ctx.name1 ?? '';
  let closing = false;
  let submitted = false;

  const unmount = () => {
    render(null, container);
    container.remove();
    if (closeCurrent === close) closeCurrent = null;
  };

  const close = () => {
    if (closing) return;
    closing = true;
    paint();
    setTimeout(unmount, LEAVE_MS);
  };

  const paint = () => {
    render(
      h(BonusDrawModal, {
        floor,
        chatKey,
        charName,
        userName,
        entries,
        floorText,
        busy: false,
        closing,
        initialPresetId: opts.initialPresetId,
        onClose: close,
        onSubmit: payload => {
          if (submitted) return;
          submitted = true;
          // 立即关闭弹窗转入后台异步生成，绝不锁死界面
          close();
          const wantCount = payload.drawMode === 'pick' ? payload.pickedPresets.length : payload.count;
          toastr.info(`第 ${floor} 楼已提交 ${wantCount} 张盲盒至后台生成，完成后将自动出现在楼底…`, '画集特典');
          opts.onRunningChange?.(true);
          void requestFloorBonus(floor, {
            presets: payload.drawMode === 'pick' ? payload.pickedPresets : undefined,
            count: payload.count,
            category: payload.category,
            castMembers: payload.castMembers,
            castPickMode: payload.castPickMode,
            useStoryMood: payload.useStoryMood,
            channelId: payload.channelId || undefined,
            auto: false,
          })
            .catch(err => {
              console.warn(`[柏宝绘] 第 ${floor} 楼后台生成画集特典异常`, err);
            })
            .finally(() => {
              opts.onRunningChange?.(false);
            });
        },
      }),
      container,
    );
  };

  closeCurrent = close;
  paint();
}
