import { h, render } from 'vue';
import BonusDropStageModal from '@/floor/BonusDropStageModal.vue';
import { reloadBonusDropsForCurrentChat } from '@/floor/bonusDropStore';

const HOST_ID = 'bbi-app-host';
const LEAVE_MS = 160;

let closeCurrent: (() => void) | null = null;

/**
 * 命令式打开「画集特典盲盒掉落舞台」弹窗。
 */
export function openBonusDropStage(opts?: { dropId?: string }): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;

  reloadBonusDropsForCurrentChat();
  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);
  let closing = false;
  let closed = false;

  const close = () => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    closing = true;
    paint();
    setTimeout(() => {
      closed = true;
      render(null, container);
      container.remove();
    }, LEAVE_MS);
  };
  closeCurrent = close;

  const paint = () => {
    if (closed) return;
    render(
      h(BonusDropStageModal, {
        initialDropId: opts?.dropId,
        closing,
        onClose: close,
      }),
      container,
    );
  };

  paint();
}
