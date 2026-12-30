import { h, render } from 'vue';

import Lightbox from '@/floor/Lightbox.vue';

/**
 * 命令式打开图片灯箱(供楼层卡片调用)。
 *
 * 挂载位置与 components/confirm.ts 同款:插件 host 的 shadow root——那里有 dist/index.css
 * 与 --bbi-* 主题变量,挂 document.body 会裸奔无样式。
 *
 * 特意**不**挂进卡片自己的 shadow root:灯箱是 fixed 全屏层,而卡片活在 .mes_text 内部,
 * 那里的层叠上下文与 overflow 会把它裁掉。
 */

// 与 index.ts 的 HOST_ID 一致
const HOST_ID = 'bbi-app-host';

export interface LightboxItem {
  src: string;
  favoritePath?: string;
  /** undefined = 尚未拉取，切到该图时可经 resolvePrompt 按需异步补齐；空串 = 确实无提示词。 */
  prompt?: string;
  filename?: string;
}

export interface LightboxOptions {
  src: string;
  favoritePath?: string;
  prompt?: string;
  filename?: string;
  /** 提供了才显示删除按钮(单图模式):点删除先关灯箱再回调。 */
  onDelete?: () => void;
  /**
   * 多图模式就地删除回调(图库滑图边删废片):
   * 返回 true 表示用户确认并已成功删除，灯箱会原地摘除该图并顺滑切到下一张(删光才自动关闭)；
   * 返回 false 表示取消或失败，灯箱保持当前画面不动。
   */
  onDeleteItem?: (item: LightboxItem, index: number) => Promise<boolean>;
  /** 可选多图浏览队列（图库传入当前分组/收藏列表，开启左右滑图、方向键与左上角翻页栏）。 */
  items?: readonly LightboxItem[];
  /** 队列初始下标（0-based）。 */
  initialIndex?: number;
  /** 切到尚未带提示词的项时按需异步解析提示词。 */
  resolvePrompt?: (item: LightboxItem) => Promise<string>;
  /** 灯箱关闭完成后的可选回调（供外层叠加弹窗恢复 Esc 监听等）。 */
  onClosed?: () => void;
}

/** 同一时刻只允许一个灯箱,重复调用先关旧的。 */
let closeCurrent: (() => void) | null = null;

export function openLightbox(options: LightboxOptions): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;
  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);

  const close = () => {
    if (closeCurrent !== close) return; // 已被后来者替换,不重复清理
    closeCurrent = null;
    render(null, container);
    container.remove();
    options.onClosed?.();
  };
  closeCurrent = close;

  render(
    h(Lightbox, {
      src: options.src,
      favoritePath: options.favoritePath,
      prompt: options.prompt,
      filename: options.filename,
      items: options.items,
      initialIndex: options.initialIndex,
      resolvePrompt: options.resolvePrompt,
      onDeleteItem: options.onDeleteItem,
      deletable: !!options.onDelete || !!options.onDeleteItem,
      onClose: close,
      onDelete: () => {
        close();
        options.onDelete?.();
      },
    }),
    container,
  );
}
