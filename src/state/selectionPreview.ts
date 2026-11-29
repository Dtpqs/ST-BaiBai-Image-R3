import { computed, shallowRef } from 'vue';

interface SelectionPreview {
  label: string;
  resume: () => void;
}

// 仅存当前页面的临时入口，不持久化正文、草稿或请求凭据。
const pending = shallowRef<SelectionPreview | null>(null);
export const selectionPreviewLabel = computed(() => pending.value?.label ?? '');

export function parkSelectionPreview(resume: () => void, label: string): void {
  pending.value = { resume, label };
}

export function clearSelectionPreview(resume: () => void): void {
  if (pending.value?.resume === resume) pending.value = null;
}

export function selectionPreviewPending(): boolean {
  return pending.value !== null;
}

export function resumeSelectionPreview(): boolean {
  const current = pending.value;
  if (!current) return false;
  pending.value = null;
  current.resume();
  return true;
}
