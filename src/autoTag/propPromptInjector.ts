import { getContext } from '@/st/context';
import type { PropCardMode, PropCardTiming } from '@/state/settings';

/**
 * 剧情道具卡触发抽签与旧主对话注入残留清理器：
 * - 剧情道具卡统一交由写 tag API（跟随生图同轮并出 / 额外单独再出一轮）配合前端高定签筒完成，
 *   对正文主线 API 100% 零注入、零 token 负担、零预设冲突；
 * - 启动时主动清空历史测试版可能残留在 ST 内存中的 `bbi_prop_card_inject` 扩展提示词。
 */

export const BBI_PROP_EXT_PROMPT_KEY = 'bbi_prop_card_inject';
/** ST extension_prompt_types.IN_CHAT = 1, extension_prompt_roles.SYSTEM = 0 */
const ST_PROMPT_IN_CHAT = 1;
const ST_PROMPT_ROLE_SYSTEM = 0;

let bound = false;

/** 根据「叠加剧情道具卡」开关决定本楼是否触发（always=开启，off=关闭）。 */
export function shouldRollPropCard(mode: PropCardMode): boolean {
  return mode === 'always';
}

/** 剧情道具卡已全面切换为写 tag API 独立抽签机制，对主线正文 API 始终零注入。 */
export function shouldInjectMainApiProp(_mode: PropCardMode, _timing: PropCardTiming): boolean {
  return false;
}

/** 清空 ST 扩展提示词槽位，确保历史会话残留的主线注入彻底归零。 */
export function setExtensionPropInjection(_active = false): void {
  const ctx = getContext();
  if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return;
  ctx.setExtensionPrompt(
    BBI_PROP_EXT_PROMPT_KEY,
    '',
    ST_PROMPT_IN_CHAT,
    0,
    false,
    ST_PROMPT_ROLE_SYSTEM,
  );
}

/** 插件启动时执行一次旧注入残留清理，不挂主线生成拦截，彻底零开销。 */
export function bindPropPromptInjector(): void {
  if (bound) return;
  bound = true;
  setExtensionPropInjection(false);
}
