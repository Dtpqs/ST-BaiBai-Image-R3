<script setup lang="ts">
import {
  CONCRETE_BONUS_BOX_OPTIONS,
  type ConcreteBonusBoxTheme,
} from '@/autoTag/bonusPresets';
import BackupSelectModal, {
  type BackupFilterTab,
  type BackupModalDupStrategy,
  type BackupModalImportMode,
  type BackupSelectableItem,
} from '@/components/BackupSelectModal.vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BuiltinBonusBox from '@/components/BuiltinBonusBox.vue';
import BuiltinOrnament from '@/components/BuiltinOrnament.vue';
import CustomThemeStage from '@/components/CustomThemeStage.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { confirmDialog } from '@/components/confirm';
import {
  buildStarterTemplateBundleJson,
  hasAppearancePackConflict,
  mergeImportedAppearancePacks,
  normalizeCustomAppearancePack,
  parseAppearanceImportFile,
  serializeAppearancePack,
} from '@/state/appearanceSanitizer';
import {
  APPEARANCE_SLOT_LABELS,
  BUILTIN_APPEARANCE_THEMES,
  findAppearanceSuiteByBonus,
  findAppearanceSuiteByOrnament,
  findCustomBundlePeers,
  getBuiltinAppearanceTheme,
  isBuiltinAppearanceTheme,
  type AppearanceSlot,
  type BuiltinAppearanceThemeId,
  type CustomAppearancePack,
} from '@/state/appearanceThemes';
import { ensureAppearanceSettings, ensureBonusSettings } from '@/state/settings';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
}>();

const previewTone = ref<'dark' | 'light'>('dark');
const appearance = computed(() => ensureAppearanceSettings());
const bonusCfg = computed(() => ensureBonusSettings());

/* ================= 统一预览选择下拉（内置套装 + 自定义样式合一，不拆多 Tab、不堆满屏按钮） ================= */
const selectedPreviewKey = ref<string>('builtin:snow-frost');

const PREVIEW_OPTIONS = computed(() => {
  const builtinOpts = BUILTIN_APPEARANCE_THEMES.map(t => ({
    value: `builtin:${t.id}`,
    label: t.pairedBonusName ? `${t.name} · ${t.pairedBonusName}` : t.name,
  }));
  const customOpts = appearance.value.customPacks.map(p => ({
    value: `custom:${p.id}`,
    label: `自定义 · ${p.name} [${APPEARANCE_SLOT_LABELS[p.slot]}]`,
  }));
  return [...builtinOpts, ...customOpts];
});

const inspectedBuiltinId = computed<BuiltinAppearanceThemeId | null>(() => {
  if (!selectedPreviewKey.value.startsWith('builtin:')) return null;
  const raw = selectedPreviewKey.value.slice('builtin:'.length);
  return isBuiltinAppearanceTheme(raw) ? raw : 'snow-frost';
});

const inspectedCustomPack = computed<CustomAppearancePack | null>(() => {
  if (!selectedPreviewKey.value.startsWith('custom:')) return null;
  const id = selectedPreviewKey.value.slice('custom:'.length);
  return appearance.value.customPacks.find(p => p.id === id) ?? null;
});

const inspectedMeta = computed(() =>
  inspectedBuiltinId.value ? getBuiltinAppearanceTheme(inspectedBuiltinId.value) : null,
);
const inspectedBonusSkin = computed<ConcreteBonusBoxTheme | null>(
  () => inspectedMeta.value?.pairedBonusTheme ?? null,
);

/* ================= 成套应用自动提醒（内置三件套 / 自定义多件合集通用） ================= */
interface SuitePromptState {
  title: string;
  desc: string;
  apply: () => void;
}
const suitePrompt = ref<SuitePromptState | null>(null);

function isBuiltinSuiteFullyActive(themeId: BuiltinAppearanceThemeId): boolean {
  const suite = findAppearanceSuiteByOrnament(themeId);
  if (!suite) {
    return (
      appearance.value.queueThemeId === themeId && appearance.value.foldBarThemeId === themeId
    );
  }
  return (
    appearance.value.queueThemeId === suite.themeId &&
    appearance.value.foldBarThemeId === suite.themeId &&
    !appearance.value.bonusCustomPackId &&
    bonusCfg.value.boxTheme === suite.bonusTheme
  );
}

function applyFullBuiltinSuite(themeId: BuiltinAppearanceThemeId): void {
  const suite = findAppearanceSuiteByOrnament(themeId);
  appearance.value.queueThemeId = themeId;
  appearance.value.foldBarThemeId = themeId;
  appearance.value.random.enabled = false;
  if (suite) {
    appearance.value.bonusCustomPackId = '';
    bonusCfg.value.boxTheme = suite.bonusTheme;
    toastr?.success?.(`已套用「${suite.name}」整套（挂件 + ${suite.bonusName}）`, '美化设置');
  } else {
    toastr?.success?.(`已套用「${getBuiltinAppearanceTheme(themeId).name}」挂件`, '美化设置');
  }
  suitePrompt.value = null;
}

function maybePromptBuiltinSuite(themeId: BuiltinAppearanceThemeId): void {
  const suite = findAppearanceSuiteByOrnament(themeId);
  if (!suite || isBuiltinSuiteFullyActive(themeId)) {
    suitePrompt.value = null;
    return;
  }
  suitePrompt.value = {
    title: `「${suite.name}」有完整成套样式`,
    desc: `含队列挂件、折叠挂件与 3D 盲盒「${suite.bonusName}」，是否一键应用全套？`,
    apply: () => applyFullBuiltinSuite(suite.themeId),
  };
}

function isCustomPackActive(pack: CustomAppearancePack): boolean {
  if (pack.slot === 'queue') return appearance.value.queueThemeId === pack.id;
  if (pack.slot === 'bar') return appearance.value.foldBarThemeId === pack.id;
  return appearance.value.bonusCustomPackId === pack.id;
}

function maybePromptCustomBundle(pack: CustomAppearancePack): void {
  const peers = findCustomBundlePeers(appearance.value.customPacks, pack);
  const missingPeers = peers.filter(p => !isCustomPackActive(p));
  if (!missingPeers.length) {
    suitePrompt.value = null;
    return;
  }
  const bundleLabel = pack.bundleName || pack.name;
  const slotsText = missingPeers.map(p => APPEARANCE_SLOT_LABELS[p.slot]).join('、');
  suitePrompt.value = {
    title: `同套装主题包「${bundleLabel}」`,
    desc: `还包含 ${slotsText}，是否一并应用整套？`,
    apply: () => {
      for (const item of [pack, ...peers]) {
        if (item.slot === 'queue') appearance.value.queueThemeId = item.id;
        else if (item.slot === 'bar') appearance.value.foldBarThemeId = item.id;
        else appearance.value.bonusCustomPackId = item.id;
      }
      suitePrompt.value = null;
      toastr?.success?.(`已一键应用「${bundleLabel}」整套样式`, '美化设置');
    },
  };
}

/* ================= 3D 盲盒交互倾角与试拆动效 ================= */
const bonusTiltStyle = ref<Record<string, string>>({});
const builtinBonusPhase = ref<'idle' | 'charging' | 'bursting'>('idle');
let builtinBonusTimers: ReturnType<typeof setTimeout>[] = [];

function clearBuiltinBonusTimers(): void {
  builtinBonusTimers.forEach(clearTimeout);
  builtinBonusTimers = [];
}

watch(
  () => props.open,
  opened => {
    if (opened) {
      const qId = appearance.value.queueThemeId;
      if (isBuiltinAppearanceTheme(qId)) {
        selectedPreviewKey.value = `builtin:${qId}`;
      } else if (appearance.value.customPacks.some(p => p.id === qId)) {
        selectedPreviewKey.value = `custom:${qId}`;
      } else {
        const byBonus = findAppearanceSuiteByBonus(bonusCfg.value.boxTheme);
        selectedPreviewKey.value = `builtin:${byBonus ? byBonus.themeId : 'snow-frost'}`;
      }
      editorOpen.value = false;
      suitePrompt.value = null;
      builtinBonusPhase.value = 'idle';
      bonusTiltStyle.value = {};
    }
  },
);

watch(selectedPreviewKey, () => {
  clearBuiltinBonusTimers();
  builtinBonusPhase.value = 'idle';
  bonusTiltStyle.value = {};
});

function onBonusStageMove(e: PointerEvent): void {
  if (builtinBonusPhase.value !== 'idle') return;
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
  const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
  bonusTiltStyle.value = {
    transform: `rotateX(${(-ny * 14).toFixed(1)}deg) rotateY(${(nx * 18).toFixed(1)}deg) scale(1.04)`,
  };
}

function onBonusStageLeave(): void {
  bonusTiltStyle.value = {};
}

function triggerBuiltinBonusAnim(): void {
  if (builtinBonusPhase.value !== 'idle') return;
  clearBuiltinBonusTimers();
  bonusTiltStyle.value = {};
  builtinBonusPhase.value = 'charging';
  builtinBonusTimers.push(
    setTimeout(() => {
      builtinBonusPhase.value = 'bursting';
    }, 420),
    setTimeout(() => {
      builtinBonusPhase.value = 'idle';
    }, 1100),
  );
}

function applyBuiltinQueue(themeId: BuiltinAppearanceThemeId): void {
  appearance.value.queueThemeId = themeId;
  toastr?.success?.(`队列挂件已切换为「${getBuiltinAppearanceTheme(themeId).name}」`, '美化设置');
  maybePromptBuiltinSuite(themeId);
}

function applyBuiltinBar(themeId: BuiltinAppearanceThemeId): void {
  appearance.value.foldBarThemeId = themeId;
  toastr?.success?.(`折叠挂件已切换为「${getBuiltinAppearanceTheme(themeId).name}」`, '美化设置');
  maybePromptBuiltinSuite(themeId);
}

function applyBuiltinBonus(skin: ConcreteBonusBoxTheme): void {
  appearance.value.bonusCustomPackId = '';
  bonusCfg.value.boxTheme = skin;
  const label = CONCRETE_BONUS_BOX_OPTIONS.find(t => t.value === skin)?.label ?? skin;
  toastr?.success?.(`盲盒外观已切换为「${label}」`, '美化设置');
  const suite = findAppearanceSuiteByBonus(skin);
  if (suite) maybePromptBuiltinSuite(suite.themeId);
}

function isBuiltinBonusActive(skin: ConcreteBonusBoxTheme | null): boolean {
  if (!skin) return false;
  return !appearance.value.bonusCustomPackId && bonusCfg.value.boxTheme === skin;
}

/* ================= 自定义样式预览示例与启用/删除 ================= */
const SAMPLE_QUEUE_TOKENS = {
  state: '绘图中',
  progress: '1/3',
  doneCount: 0,
  roundTotal: 3,
  label: '绘制 1 · 排队 2',
  running: 1,
  queued: 2,
  total: 3,
  detail: '#12楼 正在出图',
};

const SAMPLE_BAR_TOKENS = {
  title: '月下雪庭插画',
  status: '已生成',
  count: '3 张',
  badge: '插画',
  phase: 'ready',
};

const SAMPLE_BONUS_TOKENS = {
  status: '点击拆封 · 2 帧特典',
  count: 2,
  ready: 2,
  busy: 0,
  titles: '冬日恋歌、复古浪漫',
  phase: 'idle',
};

const customBonusPhase = ref<'idle' | 'charging' | 'bursting'>('idle');
let customBonusTimers: ReturnType<typeof setTimeout>[] = [];

function triggerCustomBonusAnim(): void {
  customBonusTimers.forEach(clearTimeout);
  customBonusTimers = [];
  customBonusPhase.value = 'charging';
  customBonusTimers.push(
    setTimeout(() => {
      customBonusPhase.value = 'bursting';
    }, 520),
    setTimeout(() => {
      customBonusPhase.value = 'idle';
    }, 1150),
  );
}

onBeforeUnmount(() => {
  clearBuiltinBonusTimers();
  customBonusTimers.forEach(clearTimeout);
  customBonusTimers = [];
});

function activateCustomPack(pack: CustomAppearancePack): void {
  if (pack.slot === 'queue') appearance.value.queueThemeId = pack.id;
  else if (pack.slot === 'bar') appearance.value.foldBarThemeId = pack.id;
  else appearance.value.bonusCustomPackId = pack.id;
  toastr?.success?.(`已启用${APPEARANCE_SLOT_LABELS[pack.slot]}「${pack.name}」`, '美化设置');
  maybePromptCustomBundle(pack);
}

async function deleteCustomPack(pack: CustomAppearancePack): Promise<void> {
  const ok = await confirmDialog({
    title: '删除自定义样式',
    text: `确定要删除「${pack.name}」吗？若当前正在使用它，将自动回退到默认样式。`,
    confirmText: '确认删除',
    tone: 'danger',
  });
  if (!ok) return;
  appearance.value.customPacks = appearance.value.customPacks.filter(p => p.id !== pack.id);
  if (appearance.value.queueThemeId === pack.id) appearance.value.queueThemeId = 'snow-frost';
  if (appearance.value.foldBarThemeId === pack.id) appearance.value.foldBarThemeId = 'snow-frost';
  if (appearance.value.bonusCustomPackId === pack.id) appearance.value.bonusCustomPackId = '';
  selectedPreviewKey.value = 'builtin:snow-frost';
  toastr?.success?.(`已删除「${pack.name}」`, '美化设置');
}

/* ================= 跟随全局机制的导入 / 正常导出（BackupSelectModal）+ 独立导出模板 ================= */
const importInput = ref<HTMLInputElement | null>(null);
const backupModalOpen = ref(false);
const backupModalKind = ref<'export' | 'import'>('export');
const backupModalItems = ref<BackupSelectableItem[]>([]);
const backupModalFilters = ref<BackupFilterTab[]>([]);
const incomingImportPacks = ref<CustomAppearancePack[]>([]);

const BACKUP_SLOT_FILTERS: BackupFilterTab[] = [
  { value: 'all', label: '全部' },
  { value: 'queue', label: '队列挂件' },
  { value: 'bar', label: '折叠挂件' },
  { value: 'bonus', label: '盲盒外观' },
];

function downloadJsonFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 正常导出：跟随全局 BackupSelectModal 勾选导出自定义样式 */
function openExportBackupModal(): void {
  const list = appearance.value.customPacks;
  if (!list.length) {
    toastr?.info?.('暂无已安装的自定义样式可导出；如需制作请点击「导出模板」', '美化设置');
    return;
  }
  backupModalKind.value = 'export';
  backupModalFilters.value = BACKUP_SLOT_FILTERS;
  backupModalItems.value = list.map(p => ({
    key: p.id,
    name: p.name,
    badge: APPEARANCE_SLOT_LABELS[p.slot],
    subBadge: p.bundleName || (p.author ? `作者 · ${p.author}` : undefined),
    group: p.slot,
    defaultChecked: true,
  }));
  backupModalOpen.value = true;
}

/** 导出模板：直接导出三件套标准制作模板文件（含占位符参考） */
function downloadStarterTemplate(): void {
  downloadJsonFile('柏宝绘美化制作模板_三件套.json', buildStarterTemplateBundleJson());
  toastr?.success?.('已导出制作模板（按模板结构修改后导入即可）', '美化设置');
}

/** 导入：解析 .json / .html 后弹出全局 BackupSelectModal 让用户确认条目与合并/替换策略 */
async function onImportFileChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const parsed = parseAppearanceImportFile(await file.text(), file.name);
    if (!parsed.items.length) {
      toastr?.info?.('文件中没有可导入的美化样式条目', '美化导入');
      return;
    }
    incomingImportPacks.value = parsed.items;
    backupModalKind.value = 'import';
    backupModalFilters.value = parsed.items.length > 1 ? BACKUP_SLOT_FILTERS : [];
    backupModalItems.value = parsed.items.map((p, idx) => ({
      key: `${idx}:${p.id}`,
      name: p.name,
      badge: APPEARANCE_SLOT_LABELS[p.slot],
      subBadge: p.bundleName || undefined,
      group: p.slot,
      conflict: hasAppearancePackConflict(appearance.value.customPacks, p),
      defaultChecked: true,
    }));
    backupModalOpen.value = true;
  } catch (err) {
    toastr?.error?.(err instanceof Error ? err.message : '导入失败', '美化导入');
  }
}

function handleBackupModalConfirm(payload: {
  selectedKeys: Set<string>;
  mode: BackupModalImportMode;
  duplicateStrategy: BackupModalDupStrategy;
}): void {
  if (backupModalKind.value === 'export') {
    const chosen = appearance.value.customPacks.filter(p => payload.selectedKeys.has(p.id));
    if (!chosen.length) {
      toastr?.info?.('请至少勾选一项要导出的样式', '美化设置');
      return;
    }
    const bundleName = chosen.length > 1 ? `柏宝绘美化合集_${chosen.length}件` : chosen[0].name;
    const json = serializeAppearancePack(chosen, { bundleName });
    const stamp = new Date().toISOString().slice(0, 10);
    const fname =
      chosen.length === 1
        ? `柏宝绘美化_${chosen[0].name.replace(/[\\/:*?"<>|]/g, '_')}.json`
        : `柏宝绘美化备份_${stamp}.json`;
    downloadJsonFile(fname, json);
    backupModalOpen.value = false;
    toastr?.success?.(`已导出 ${chosen.length} 件美化样式`, '美化设置');
    return;
  }

  const picked = incomingImportPacks.value.filter((p, idx) =>
    payload.selectedKeys.has(`${idx}:${p.id}`),
  );
  if (!picked.length) {
    toastr?.info?.('请至少勾选一项要导入的样式', '美化导入');
    return;
  }
  const merged = mergeImportedAppearancePacks(
    appearance.value,
    picked,
    payload.duplicateStrategy,
    payload.mode,
  );
  appearance.value.customPacks = merged.nextPacks;
  // 若替换模式清空了正在使用的旧自定义 ID，自动回退安全默认
  const validIds = new Set(merged.nextPacks.map(p => p.id));
  if (!isBuiltinAppearanceTheme(appearance.value.queueThemeId) && !validIds.has(appearance.value.queueThemeId)) {
    appearance.value.queueThemeId = 'snow-frost';
  }
  if (!isBuiltinAppearanceTheme(appearance.value.foldBarThemeId) && !validIds.has(appearance.value.foldBarThemeId)) {
    appearance.value.foldBarThemeId = 'snow-frost';
  }
  if (appearance.value.bonusCustomPackId && !validIds.has(appearance.value.bonusCustomPackId)) {
    appearance.value.bonusCustomPackId = '';
  }

  const changedIds = [...merged.addedIds, ...merged.overwrittenIds];
  if (changedIds[0]) {
    selectedPreviewKey.value = `custom:${changedIds[0]}`;
  }
  backupModalOpen.value = false;
  incomingImportPacks.value = [];

  const parts: string[] = [];
  if (merged.addedIds.length) parts.push(`新增 ${merged.addedIds.length} 项`);
  if (merged.overwrittenIds.length) parts.push(`覆盖 ${merged.overwrittenIds.length} 项`);
  if (merged.skippedCount) parts.push(`跳过 ${merged.skippedCount} 项`);
  toastr?.success?.(parts.join('，') || '导入完成', '美化导入');
}

/* ================= 在线新建 / 编辑自定义样式 ================= */
const editorOpen = ref(false);
const editingPackId = ref<string | null>(null);
const draftSlot = ref<AppearanceSlot>('bar');
const draftName = ref('');
const draftAuthor = ref('');
const draftDesc = ref('');
const draftHtml = ref('');
const draftCss = ref('');

const SLOT_OPTIONS: { value: AppearanceSlot; label: string }[] = [
  { value: 'queue', label: '队列挂件' },
  { value: 'bar', label: '折叠挂件' },
  { value: 'bonus', label: '盲盒外观' },
];

const draftSlotSel = computed<string>({
  get: () => draftSlot.value,
  set: v => {
    draftSlot.value = v as AppearanceSlot;
  },
});

const STARTER_BY_SLOT: Record<AppearanceSlot, { html: string; css: string }> = {
  queue: {
    html: `<div class="q-charm"><span class="q-orb">✦</span><span class="q-num">{{total}}</span></div>`,
    css: `.q-charm { position:relative; width:56px; height:56px; border-radius:50%; background:radial-gradient(circle at 35% 30%, #e4f2ff, #5c98e8); display:flex; align-items:center; justify-content:center; box-shadow:0 6px 16px rgba(60,112,188,0.35); color:#fff; font-size:20px; }
.q-num { position:absolute; top:-2px; right:-2px; min-width:18px; height:18px; padding:0 5px; border-radius:999px; background:#1c3556; color:#fff; font-size:10px; font-weight:700; display:flex; align-items:center; justify-content:center; }`,
  },
  bar: {
    html: `<div class="b-line"><span class="b-hair"></span><span class="b-gem">✦</span><span class="b-hair"></span><span class="b-cnt">{{count}}</span></div>`,
    css: `.b-line { position:relative; display:flex; align-items:center; gap:10px; width:100%; height:26px; }
.b-hair { flex:1; height:1px; background:linear-gradient(90deg, transparent, rgba(130,180,236,0.75), transparent); }
.b-gem { color:#7ab4f5; font-size:13px; }
.b-cnt { position:absolute; right:4px; font-size:10px; opacity:0.7; }`,
  },
  bonus: {
    html: `<div class="m-box"><div class="m-emblem">✦</div><div class="m-text">{{status}}</div></div>`,
    css: `.m-box { display:flex; flex-direction:column; align-items:center; gap:8px; padding:16px 24px; border-radius:16px; background:linear-gradient(145deg,#1d2238,#2a284c); border:1px solid rgba(190,174,255,0.45); color:#f2edff; transition:transform 0.35s ease; }
.m-emblem { font-size:28px; color:#ffe39e; }
.m-text { font-size:12px; font-weight:600; }
.bbi-ct-root[data-phase='charging'] .m-box { transform:scale(1.06); }`,
  },
};

function openPackEditor(pack: CustomAppearancePack | null): void {
  if (pack) {
    editingPackId.value = pack.id;
    draftSlot.value = pack.slot;
    draftName.value = pack.name;
    draftAuthor.value = pack.author ?? '';
    draftDesc.value = pack.description ?? '';
    draftHtml.value = pack.html;
    draftCss.value = pack.css;
  } else {
    editingPackId.value = null;
    draftSlot.value = 'bar';
    draftName.value = '';
    draftAuthor.value = '';
    draftDesc.value = '';
    draftHtml.value = STARTER_BY_SLOT.bar.html;
    draftCss.value = STARTER_BY_SLOT.bar.css;
  }
  editorOpen.value = true;
}

function loadStarterForDraftSlot(): void {
  draftHtml.value = STARTER_BY_SLOT[draftSlot.value].html;
  draftCss.value = STARTER_BY_SLOT[draftSlot.value].css;
}

const draftPreviewTokens = computed(() =>
  draftSlot.value === 'queue'
    ? SAMPLE_QUEUE_TOKENS
    : draftSlot.value === 'bar'
      ? SAMPLE_BAR_TOKENS
      : SAMPLE_BONUS_TOKENS,
);

function saveDraftPack(): void {
  const name = draftName.value.trim();
  if (!name) {
    toastr?.warning?.('请先填写样式名称', '美化设置');
    return;
  }
  const normalized = normalizeCustomAppearancePack({
    id: editingPackId.value || undefined,
    slot: draftSlot.value,
    name,
    author: draftAuthor.value.trim(),
    description: draftDesc.value.trim(),
    html: draftHtml.value,
    css: draftCss.value,
  });
  if (!normalized) {
    toastr?.warning?.('HTML 内容为空或无有效展示标签', '美化设置');
    return;
  }
  if (editingPackId.value) {
    const idx = appearance.value.customPacks.findIndex(p => p.id === editingPackId.value);
    if (idx >= 0) appearance.value.customPacks[idx] = normalized;
    else appearance.value.customPacks.push(normalized);
    selectedPreviewKey.value = `custom:${normalized.id}`;
    toastr?.success?.(`已更新「${normalized.name}」`, '美化设置');
  } else {
    const merged = mergeImportedAppearancePacks(appearance.value, [normalized], 'copy', 'merge');
    appearance.value.customPacks = merged.nextPacks;
    const savedId = merged.addedIds[0];
    if (savedId) {
      selectedPreviewKey.value = `custom:${savedId}`;
      if (normalized.slot === 'queue') appearance.value.queueThemeId = savedId;
      else if (normalized.slot === 'bar') appearance.value.foldBarThemeId = savedId;
      else appearance.value.bonusCustomPackId = savedId;
    }
    toastr?.success?.(`已保存并启用「${normalized.name}」`, '美化设置');
  }
  editorOpen.value = false;
}

const currentSummary = computed(() => {
  const rand = appearance.value.random;
  const suiteRand = rand.enabled && rand.mode === 'suite';
  const qId = appearance.value.queueThemeId;
  const bId = appearance.value.foldBarThemeId;
  const qName = suiteRand
    ? '随机套装'
    : rand.enabled && rand.mode === 'parts' && rand.parts.queue
      ? '随机'
      : isBuiltinAppearanceTheme(qId)
        ? getBuiltinAppearanceTheme(qId).name
        : appearance.value.customPacks.find(p => p.id === qId)?.name || '自定义';
  const bName = suiteRand
    ? '随机套装'
    : rand.enabled && rand.mode === 'parts' && rand.parts.bar
      ? '随机'
      : isBuiltinAppearanceTheme(bId)
        ? getBuiltinAppearanceTheme(bId).name
        : appearance.value.customPacks.find(p => p.id === bId)?.name || '自定义';
  const cid = appearance.value.bonusCustomPackId;
  const cBonus = cid ? appearance.value.customPacks.find(p => p.slot === 'bonus' && p.id === cid) : null;
  const mName = suiteRand
    ? '随机套装'
    : rand.enabled && rand.mode === 'parts' && rand.parts.bonus
      ? '随机'
      : cBonus
        ? cBonus.name
        : CONCRETE_BONUS_BOX_OPTIONS.find(t => t.value === bonusCfg.value.boxTheme)?.label || '冬雪水晶球';
  return { qName, bName, mName };
});

function closeModal(): void {
  editorOpen.value = false;
  backupModalOpen.value = false;
  suitePrompt.value = null;
  emit('update:open', false);
}
</script>

<template>
  <ModalMask :open="props.open" @close="closeModal">
    <div class="asm-modal" role="dialog" aria-modal="true" aria-label="美化工坊">
      <!-- 顶栏 -->
      <header class="asm-head">
        <div class="asm-head-main">
          <Icon name="sparkles" :size="17" class="asm-head-ico" />
          <div class="asm-head-copy">
            <h3 class="asm-title">美化工坊</h3>
            <p class="asm-sub">
              队列：{{ currentSummary.qName }} · 折叠：{{ currentSummary.bName }} · 盲盒：{{ currentSummary.mName }}
            </p>
          </div>
        </div>
        <div class="asm-head-right">
          <div class="asm-tone-seg" title="切换预览背景深浅">
            <button
              type="button"
              class="asm-tone-btn"
              :class="{ 'is-on': previewTone === 'dark' }"
              @click="previewTone = 'dark'"
            >
              深底
            </button>
            <button
              type="button"
              class="asm-tone-btn"
              :class="{ 'is-on': previewTone === 'light' }"
              @click="previewTone = 'light'"
            >
              浅底
            </button>
          </div>
          <button type="button" class="asm-close" title="关闭" @click="closeModal">
            <Icon name="close" :size="16" />
          </button>
        </div>
      </header>

      <!-- 统一控制条：单一下拉切换（内置与自定义合一） + 导入 / 导出 / 导出模板 / 新建 -->
      <div v-if="!editorOpen" class="asm-control-bar">
        <div class="asm-picker-sel">
          <span class="asm-picker-label">预览样式</span>
          <BbiSelect v-model="selectedPreviewKey" :options="PREVIEW_OPTIONS" aria-label="选择预览样式" />
        </div>
        <div class="asm-control-acts">
          <button type="button" class="asm-mini-btn" @click="importInput?.click()">
            <Icon name="download" :size="12" /> 导入
          </button>
          <button
            type="button"
            class="asm-mini-btn"
            :disabled="!appearance.customPacks.length"
            title="按全局备份弹窗勾选导出已安装的自定义样式"
            @click="openExportBackupModal"
          >
            <Icon name="upload" :size="12" /> 导出
          </button>
          <button
            type="button"
            class="asm-mini-btn"
            title="导出标准三件套制作模板（含占位符参考）"
            @click="downloadStarterTemplate"
          >
            导出模板
          </button>
          <button type="button" class="asm-mini-btn" @click="openPackEditor(null)">
            <Icon name="plus" :size="12" /> 新建
          </button>
          <input
            ref="importInput"
            type="file"
            accept=".json,.html,application/json,text/html"
            hidden
            @change="onImportFileChange"
          />
        </div>
      </div>

      <!-- 成套自动联动提醒条 -->
      <div v-if="suitePrompt && !editorOpen" class="asm-suite-banner">
        <div class="asm-suite-copy">
          <strong>{{ suitePrompt.title }}</strong>
          <span>{{ suitePrompt.desc }}</span>
        </div>
        <div class="asm-suite-acts">
          <button type="button" class="bbi-btn bbi-btn-primary bbi-btn-sm" @click="suitePrompt.apply()">
            一键应用全套
          </button>
          <button type="button" class="asm-mini-btn" @click="suitePrompt = null">暂不需要</button>
        </div>
      </div>

      <!-- 主内容区 -->
      <div class="asm-body">
        <!-- 在线新建 / 编辑视图 -->
        <div v-if="editorOpen" class="asm-editor">
          <div class="asm-editor-head">
            <h4 class="asm-editor-title">
              {{ editingPackId ? '编辑自定义样式' : '新建自定义样式' }}
            </h4>
            <div class="asm-editor-head-acts">
              <button type="button" class="bbi-btn bbi-btn-sm" @click="loadStarterForDraftSlot">
                填入示例片段
              </button>
              <button type="button" class="bbi-btn bbi-btn-sm" @click="editorOpen = false">
                返回预览
              </button>
            </div>
          </div>

          <div class="asm-editor-stage" :class="`is-${previewTone}`">
            <CustomThemeStage
              :slot="draftSlot"
              :html="draftHtml"
              :css="draftCss"
              :tokens="draftPreviewTokens"
              :state-attrs="{ 'data-phase': draftSlot === 'bonus' ? 'idle' : 'running', 'data-busy': '1' }"
            />
          </div>

          <div class="asm-form-grid">
            <label class="asm-field">
              <span>样式名称 *</span>
              <input v-model="draftName" class="bbi-input" type="text" placeholder="如：霜蓝信笺·盲盒" maxlength="40" />
            </label>
            <label class="asm-field">
              <span>部位</span>
              <BbiSelect v-model="draftSlotSel" :options="SLOT_OPTIONS" :disabled="!!editingPackId" />
            </label>
            <label class="asm-field">
              <span>署名（可选）</span>
              <input v-model="draftAuthor" class="bbi-input" type="text" placeholder="作者" maxlength="32" />
            </label>
            <label class="asm-field">
              <span>备注（可选）</span>
              <input v-model="draftDesc" class="bbi-input" type="text" placeholder="简短备注" maxlength="160" />
            </label>
          </div>

          <label class="asm-field">
            <span>HTML</span>
            <textarea v-model="draftHtml" class="bbi-input asm-code-area" rows="5" spellcheck="false" />
          </label>

          <label class="asm-field">
            <span>CSS</span>
            <textarea v-model="draftCss" class="bbi-input asm-code-area" rows="7" spellcheck="false" />
          </label>

          <div class="asm-editor-foot">
            <button type="button" class="bbi-btn" @click="editorOpen = false">取消</button>
            <button type="button" class="bbi-btn bbi-btn-primary" @click="saveDraftPack">
              保存并启用
            </button>
          </div>
        </div>

        <!-- 预览 A：内置成套样式（真 3D 盲盒 + 队列挂件 + 折叠挂件） -->
        <section v-else-if="inspectedBuiltinId && inspectedMeta" class="asm-stage-card">
          <div class="asm-stage-head">
            <div class="asm-stage-title-row">
              <strong class="asm-stage-name">{{ inspectedMeta.name }}</strong>
              <span v-if="inspectedMeta.pairedBonusName" class="asm-pill is-slot">
                配对盲盒 · {{ inspectedMeta.pairedBonusName }}
              </span>
            </div>
            <button
              type="button"
              class="bbi-btn bbi-btn-primary bbi-btn-sm"
              @click="applyFullBuiltinSuite(inspectedBuiltinId)"
            >
              {{
                isBuiltinSuiteFullyActive(inspectedBuiltinId)
                  ? '全套生效中 ✓'
                  : inspectedBonusSkin
                    ? '一键套用全套（挂件 + 盲盒）'
                    : '套用原版极简挂件'
              }}
            </button>
          </div>

          <div class="asm-stage-grid" :class="`is-${previewTone}`">
            <!-- 左：真 3D 盲盒预览（100% 复用原版 CSS 与星晶渲染） -->
            <div class="asm-stage-box-col">
              <div class="asm-col-bar">
                <span class="asm-mini-cap">3D 盲盒外观</span>
                <button
                  v-if="inspectedBonusSkin"
                  type="button"
                  class="asm-ghost-btn"
                  @click="triggerBuiltinBonusAnim"
                >
                  试拆动效
                </button>
              </div>

              <div
                v-if="inspectedBonusSkin"
                class="asm-box-stage"
                :class="[
                  `bbi-bbx--${inspectedBonusSkin}`,
                  {
                    'is-charging': builtinBonusPhase === 'charging',
                    'is-bursting': builtinBonusPhase === 'bursting',
                  },
                ]"
                title="点击试触拆盒动效 · 移动鼠标体验 3D 视角"
                @pointermove="onBonusStageMove"
                @pointerleave="onBonusStageLeave"
                @click="triggerBuiltinBonusAnim"
              >
                <BuiltinBonusBox
                  :skin="inspectedBonusSkin"
                  :tilt-style="bonusTiltStyle"
                  :self-render-orrery="true"
                  :phase="builtinBonusPhase"
                />
              </div>
              <div v-else class="asm-box-empty">
                <span>原版极简无专属盲盒</span>
              </div>
            </div>

            <!-- 右：队列挂件 + 楼层折叠挂件 -->
            <div class="asm-stage-orn-col">
              <div class="asm-orn-block">
                <span class="asm-mini-cap">队列挂件</span>
                <div class="asm-orn-q-center">
                  <div v-if="inspectedBuiltinId === 'default'" class="asm-default-q">
                    <span class="asm-default-spin" />
                    <span>绘图中 · 1/3</span>
                  </div>
                  <BuiltinOrnament
                    v-else
                    mode="queue"
                    :theme-id="inspectedBuiltinId"
                    :count="3"
                    badge-text="1/3"
                    status-text="绘图中"
                    :busy="true"
                  />
                </div>
              </div>

              <div class="asm-orn-block">
                <span class="asm-mini-cap">楼层折叠挂件</span>
                <div class="asm-story-demo">
                  <p class="asm-story-txt">窗外落了细雪，廊灯把他的影子轻轻拉长。</p>
                  <div class="asm-story-fold">
                    <div v-if="inspectedBuiltinId === 'default'" class="asm-default-b">
                      <Icon name="generate" :size="13" />
                      <span>图片已折叠 · 点击展开</span>
                      <span class="asm-default-cnt">3 张</span>
                    </div>
                    <BuiltinOrnament
                      v-else
                      mode="bar"
                      :theme-id="inspectedBuiltinId"
                      :count="3"
                    />
                  </div>
                  <p class="asm-story-txt">「冷不冷？」他垂眸替你拢了拢围巾。</p>
                </div>
              </div>
            </div>
          </div>

          <div class="asm-stage-acts">
            <span class="asm-acts-label">单独应用：</span>
            <button
              type="button"
              class="asm-mini-btn"
              :class="{ 'is-on': appearance.queueThemeId === inspectedBuiltinId }"
              @click="applyBuiltinQueue(inspectedBuiltinId)"
            >
              {{ appearance.queueThemeId === inspectedBuiltinId ? '队列生效中 ✓' : '仅队列挂件' }}
            </button>
            <button
              type="button"
              class="asm-mini-btn"
              :class="{ 'is-on': appearance.foldBarThemeId === inspectedBuiltinId }"
              @click="applyBuiltinBar(inspectedBuiltinId)"
            >
              {{ appearance.foldBarThemeId === inspectedBuiltinId ? '折叠生效中 ✓' : '仅折叠挂件' }}
            </button>
            <button
              v-if="inspectedBonusSkin"
              type="button"
              class="asm-mini-btn"
              :class="{ 'is-on': isBuiltinBonusActive(inspectedBonusSkin) }"
              @click="applyBuiltinBonus(inspectedBonusSkin)"
            >
              {{ isBuiltinBonusActive(inspectedBonusSkin) ? '盲盒生效中 ✓' : '仅盲盒外观' }}
            </button>
          </div>
        </section>

        <!-- 预览 B：已导入或自建的自定义样式 -->
        <section v-else-if="inspectedCustomPack" class="asm-stage-card">
          <div class="asm-stage-head">
            <div class="asm-stage-title-row">
              <strong class="asm-stage-name">{{ inspectedCustomPack.name }}</strong>
              <span class="asm-pill is-slot">{{ APPEARANCE_SLOT_LABELS[inspectedCustomPack.slot] }}</span>
              <span v-if="inspectedCustomPack.bundleName" class="asm-pill">
                {{ inspectedCustomPack.bundleName }}
              </span>
              <span v-if="inspectedCustomPack.author" class="asm-pill">
                {{ inspectedCustomPack.author }}
              </span>
            </div>
            <button
              type="button"
              class="bbi-btn bbi-btn-primary bbi-btn-sm"
              @click="activateCustomPack(inspectedCustomPack)"
            >
              {{ isCustomPackActive(inspectedCustomPack) ? '生效中 ✓' : '启用此样式' }}
            </button>
          </div>

          <div
            class="asm-custom-stage"
            :class="[`is-${inspectedCustomPack.slot}`, `is-${previewTone}`]"
          >
            <CustomThemeStage
              :slot="inspectedCustomPack.slot"
              :html="inspectedCustomPack.html"
              :css="inspectedCustomPack.css"
              :tokens="
                inspectedCustomPack.slot === 'queue'
                  ? SAMPLE_QUEUE_TOKENS
                  : inspectedCustomPack.slot === 'bar'
                    ? SAMPLE_BAR_TOKENS
                    : { ...SAMPLE_BONUS_TOKENS, phase: customBonusPhase }
              "
              :state-attrs="
                inspectedCustomPack.slot === 'bonus'
                  ? { 'data-phase': customBonusPhase, 'data-busy': '0' }
                  : { 'data-phase': 'running', 'data-busy': '1' }
              "
            />
          </div>

          <div class="asm-stage-acts">
            <button
              v-if="inspectedCustomPack.slot === 'bonus'"
              type="button"
              class="asm-mini-btn"
              @click="triggerCustomBonusAnim"
            >
              试拆动效
            </button>
            <button type="button" class="asm-mini-btn" @click="openPackEditor(inspectedCustomPack)">
              编辑源码
            </button>
            <button
              type="button"
              class="asm-mini-btn is-danger"
              @click="deleteCustomPack(inspectedCustomPack)"
            >
              删除
            </button>
          </div>
        </section>
      </div>
    </div>

    <!-- 全局统一的备份勾选弹窗（正常导出 & 导入合并/覆盖/替换） -->
    <BackupSelectModal
      :open="backupModalOpen"
      :kind="backupModalKind"
      :title="backupModalKind === 'export' ? '导出自定义美化样式' : '导入美化样式'"
      :hint="
        backupModalKind === 'export'
          ? '勾选需要导出的自定义样式，导出为标准主题包文件。'
          : '自动识别单件与主题合集，选择合并或替换方式导入。'
      "
      replace-warning="将清空原有自定义美化样式后再导入，内置样式不受影响。"
      :items="backupModalItems"
      :filter-tabs="backupModalFilters"
      @close="backupModalOpen = false"
      @confirm="handleBackupModalConfirm"
    />
  </ModalMask>
</template>

<style scoped>
.asm-modal {
  width: min(820px, 95vw);
  height: min(84dvh, 660px);
  display: flex;
  flex-direction: column;
  border-radius: var(--bbi-radius-lg, 16px);
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  box-shadow: 0 24px 60px oklch(0 0 0 / 0.34);
  color: var(--bbi-ink);
  overflow: hidden;
}

.asm-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--bbi-line);
}

.asm-head-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.asm-head-ico {
  flex: 0 0 auto;
  color: var(--bbi-accent);
}

.asm-head-copy {
  min-width: 0;
}

.asm-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}

.asm-sub {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.asm-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.asm-close {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  cursor: pointer;
}

.asm-close:hover {
  background: var(--bbi-line-strong);
  color: var(--bbi-ink);
}

.asm-tone-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 999px;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
}

.asm-tone-btn {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
}

.asm-tone-btn.is-on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}

.asm-control-bar {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}

.asm-picker-sel {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 260px;
  min-width: 200px;
}

.asm-picker-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
  white-space: nowrap;
}

.asm-control-acts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.asm-suite-banner {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 16px;
  background: color-mix(in srgb, var(--bbi-accent) 13%, var(--bbi-surface));
  border-bottom: 1px solid color-mix(in srgb, var(--bbi-accent) 36%, var(--bbi-line));
}

.asm-suite-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
}

.asm-suite-copy strong {
  color: var(--bbi-ink);
  font-size: 12.5px;
}

.asm-suite-acts {
  display: flex;
  align-items: center;
  gap: 6px;
}

.asm-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.asm-stage-card {
  padding: 14px;
  border-radius: 14px;
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.asm-stage-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.asm-stage-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.asm-stage-name {
  font-size: 14.5px;
}

.asm-stage-grid {
  display: grid;
  grid-template-columns: 224px 1fr;
  gap: 12px;
  padding: 14px;
  border-radius: 12px;
  transition: background 0.2s ease, color 0.2s ease;
}

.asm-stage-grid.is-dark,
.asm-custom-stage.is-dark,
.asm-editor-stage.is-dark {
  background: linear-gradient(135deg, #171d2f 0%, #241f38 56%, #182736 100%);
  color: #edf2fb;
  --bbi-ink: #edf2fb;
  --bbi-surface: #171d2f;
}

.asm-stage-grid.is-light,
.asm-custom-stage.is-light,
.asm-editor-stage.is-light {
  background: linear-gradient(135deg, #f7f4ee 0%, #efe9df 100%);
  color: #2f2a24;
  --bbi-ink: #2f2a24;
  --bbi-surface: #f7f4ee;
  border: 1px solid rgba(40, 32, 24, 0.08);
}

.asm-stage-box-col,
.asm-orn-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(128, 128, 128, 0.08);
  border: 1px solid rgba(128, 128, 128, 0.14);
}

.asm-stage-orn-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.asm-col-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.asm-mini-cap {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.72;
}

.asm-ghost-btn {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  opacity: 0.78;
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.asm-ghost-btn:hover {
  opacity: 1;
}

.asm-box-stage {
  flex: 1 1 auto;
  min-height: 186px;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.asm-box-empty {
  flex: 1 1 auto;
  min-height: 186px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 12px;
  opacity: 0.78;
}

.asm-orn-q-center {
  min-height: 68px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.asm-story-demo {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.asm-story-txt {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  opacity: 0.74;
}

.asm-story-fold {
  display: flex;
  justify-content: center;
  padding: 2px 0;
}

.asm-default-q {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.24);
  font-size: 12px;
  font-weight: 600;
}

.asm-default-spin {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid rgba(130, 175, 240, 0.32);
  border-top-color: #7bb4ff;
  animation: asm-spin 0.9s linear infinite;
}

@keyframes asm-spin {
  to { transform: rotate(360deg); }
}

.asm-default-b {
  width: min(100%, 420px);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(128, 128, 128, 0.28);
  background: rgba(128, 128, 128, 0.1);
  font-size: 12px;
}

.asm-default-cnt {
  margin-left: auto;
  font-size: 11px;
  opacity: 0.72;
}

.asm-stage-acts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}

.asm-acts-label {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

.asm-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.asm-mini-btn:hover:not(:disabled) {
  border-color: var(--bbi-accent);
  color: var(--bbi-ink);
}

.asm-mini-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.asm-mini-btn.is-on {
  border-color: var(--bbi-accent);
  background: color-mix(in srgb, var(--bbi-accent) 16%, var(--bbi-surface));
  color: var(--bbi-accent);
}

.asm-mini-btn.is-danger:hover {
  border-color: #dc5b5b;
  color: #dc5b5b;
}

.asm-pill {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
  color: var(--bbi-ink-soft);
}

.asm-pill.is-slot {
  border-color: color-mix(in srgb, var(--bbi-accent) 42%, var(--bbi-line));
  color: var(--bbi-accent);
}

.asm-custom-stage {
  min-height: 110px;
  padding: 18px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.asm-custom-stage.is-bonus {
  min-height: 196px;
}

/* —— 在线编辑器 —— */
.asm-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.asm-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.asm-editor-title {
  margin: 0;
  font-size: 14px;
}

.asm-editor-head-acts,
.asm-editor-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.asm-editor-stage {
  min-height: 92px;
  padding: 14px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.asm-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.asm-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--bbi-ink-soft);
}

.asm-code-area {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
}

@media (max-width: 680px) {
  .asm-stage-grid,
  .asm-form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
