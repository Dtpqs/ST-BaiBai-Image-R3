import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSelectionPreview,
  parkSelectionPreview,
  resumeSelectionPreview,
  selectionPreviewLabel,
} from '@/state/selectionPreview';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

describe('selectionPreview', () => {
  it('keeps a preview resumable after parking it', () => {
    let resumed = 0;
    const resume = () => { resumed += 1; };
    cleanups.push(() => clearSelectionPreview(resume));
    parkSelectionPreview(resume, 'Tag 生成中…');

    expect(selectionPreviewLabel.value).toBe('Tag 生成中…');
    expect(resumeSelectionPreview()).toBe(true);
    expect(resumed).toBe(1);
    expect(selectionPreviewLabel.value).toBe('');
    expect(resumeSelectionPreview()).toBe(false);
  });

  it('does not let an old preview clear a newer one', () => {
    let oldResumed = 0;
    let newResumed = 0;
    const oldResume = () => { oldResumed += 1; };
    const newResume = () => { newResumed += 1; };
    cleanups.push(() => clearSelectionPreview(oldResume), () => clearSelectionPreview(newResume));
    parkSelectionPreview(oldResume, '旧预览');
    parkSelectionPreview(newResume, '新预览');
    clearSelectionPreview(oldResume);

    expect(selectionPreviewLabel.value).toBe('新预览');
    expect(resumeSelectionPreview()).toBe(true);
    expect(oldResumed).toBe(0);
    expect(newResumed).toBe(1);
  });
});
