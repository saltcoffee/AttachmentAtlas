import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Setting, type App, type PluginManifest, type WorkspaceLeaf } from 'obsidian';
import AttachmentAtlas from '../src/main';
import { ConfirmPlanModal } from '../src/ui/modals';
import { OrganizerView } from '../src/ui/organizer-view';
import { AtlasSettingsTab } from '../src/ui/settings-tab';
import { renderCoverageIssues } from '../src/ui/coverage-details';
import { t } from '../src/ui/i18n';
import { MemoryVault, PNG, mergePlan, recyclePlan, snapshot } from './helpers';
import { UiElement } from './ui-elements';
import { drawing } from './excalidraw-fixtures';
import { settingsFrom } from '../src/infrastructure/settings';
import type { Snapshot } from '../src/domain/model';
import { duplicateGroupKey } from '../src/application/organizer-selection';

const host = vi.hoisted(() => ({
  language: 'en',
  commands: [] as { id: string; name: string }[],
  ribbon: '',
  notices: [] as string[],
}));
vi.mock('obsidian', async () => {
  const { UiElement } = await import('./ui-elements');
  class Modal {
    contentEl = new UiElement();
    close() {}
  }
  class ItemView {
    contentEl = new UiElement();
    app: App;
    constructor(leaf: { app: App }) {
      this.app = leaf.app;
    }
  }
  class PluginSettingTab {
    containerEl = new UiElement();
  }
  class Setting {
    constructor(private el: UiElement) {}
    setName(text: string) {
      this.el.createEl('label', { text });
      return this;
    }
    setDesc(text: string) {
      this.el.createEl('p', { text });
      return this;
    }
    setHeading() {
      return this;
    }
    addText(callback: (input: object) => void) {
      this.addInput('input', callback);
      return this;
    }
    addTextArea(callback: (input: object) => void) {
      this.addInput('textarea', callback);
      return this;
    }
    private addInput(tag: string, callback: (input: object) => void) {
      const element = this.el.createEl(tag);
      const input = {
        setValue(value: string) {
          element.value = value;
          return input;
        },
        onChange(onChange: (value: string) => void) {
          element.onchange = () => onChange(element.value);
          return input;
        },
      };
      callback(input);
    }
    addButton(callback: (button: object) => void) {
      const element = this.el.createEl('button');
      const button = {
        setButtonText(text: string) {
          element.text = text;
          return button;
        },
        setCta() {
          return button;
        },
        onClick(onClick: () => void) {
          element.onclick = onClick;
          return button;
        },
      };
      callback(button);
      return this;
    }
  }
  class Plugin {
    constructor(readonly app: App) {}
    async loadData() {
      return null;
    }
    registerView() {}
    addSettingTab() {}
    addRibbonIcon(_icon: string, title: string) {
      host.ribbon = title;
    }
    addCommand(command: { id: string; name: string }) {
      host.commands.push(command);
    }
    registerEvent() {}
  }
  return {
    Modal,
    ItemView,
    PluginSettingTab,
    Setting,
    Plugin,
    Notice: class {
      constructor(text: string) {
        host.notices.push(text);
      }
    },
    FileSystemAdapter: class {},
    MarkdownView: class {},
    TFile: class {},
    getLanguage: () => host.language,
  };
});

function elements(element: HTMLElement): UiElement {
  return element as unknown as UiElement;
}
function acceptSnapshot(plugin: AttachmentAtlas, result: Snapshot): void {
  plugin.snapshot = null;
  const scanId = plugin.selection.beginScan();
  plugin.snapshot = result;
  plugin.selection.acceptSnapshot(scanId, result);
}
const settingsRenderers = ['legacy', 'declarative'] as const;
function renderSettings(
  tab: AtlasSettingsTab,
  renderer: (typeof settingsRenderers)[number] = 'declarative',
): UiElement {
  const container = elements(tab.containerEl);
  if (renderer === 'legacy') {
    tab.display();
    return container;
  }
  container.empty();
  for (const definition of tab.getSettingDefinitions()) {
    if (!('type' in definition) || definition.type !== 'group') continue;
    new Setting(container as unknown as HTMLElement).setName(definition.heading).setHeading();
    for (const item of definition.items ?? []) {
      if ('type' in item) continue;
      const setting = new Setting(container as unknown as HTMLElement).setName(item.name);
      if (typeof item.desc === 'string') setting.setDesc(item.desc);
      if ('render' in item) item.render?.(setting);
    }
  }
  return container;
}
const app = {
  vault: { adapter: { getResourcePath: (path: string) => path }, on: () => ({}) },
  workspace: { onLayoutReady: () => undefined },
} as unknown as App;

describe('localized plugin surfaces', () => {
  beforeEach(() => {
    host.language = 'en';
    host.commands = [];
    host.ribbon = '';
    host.notices = [];
  });
  it.each([
    [
      'zh',
      '扫描库内图片',
      '扫描当前库',
      '完全重复',
      '保存设置',
      '合并 1 组并删除 1 张图片',
      '取消',
    ],
    [
      'en',
      'Scan vault images',
      'Scan vault',
      'Exact duplicates',
      'Save settings',
      'Merge 1 groups and delete 1 images',
      'Cancel',
    ],
    [
      'fr',
      'Scan vault images',
      'Scan vault',
      'Exact duplicates',
      'Save settings',
      'Merge 1 groups and delete 1 images',
      'Cancel',
    ],
  ])(
    'renders commands, settings, organizer and confirmation dialogs for %s',
    async (language, command, scan, category, save, recycle, cancel) => {
      host.language = language;
      const plugin = new AttachmentAtlas(app, {} as PluginManifest);
      await plugin.onload();
      expect(host.commands.find((item) => item.id === 'scan-vault')?.name).toBe(command);
      expect(host.commands.find((item) => item.id === 'scan-attachment-folder')?.name).toBe(
        language === 'zh'
          ? '扫描图片并将清理限定在当前附件文件夹'
          : 'Scan images with cleanup limited to the current attachment folder',
      );
      expect(host.commands.map((item) => item.id)).toEqual([
        'open-organizer',
        'scan-vault',
        'scan-attachment-folder',
      ]);
      expect(host.ribbon).toBe(
        language === 'zh' ? '打开 Attachment Atlas' : 'Open Attachment Atlas',
      );
      const settings = new AtlasSettingsTab(app, plugin);
      for (const renderer of settingsRenderers) {
        const panel = renderSettings(settings, renderer).contents();
        expect(panel).toContain(save);
        expect(panel).toContain(language === 'zh' ? '图片清理范围' : 'Image cleanup scope');
        expect(panel).toContain(
          language === 'zh'
            ? '留空时可清理全库中符合条件的图片。指定路径只限制可回收的图片。插件仍会扫描全库，范围外的完全重复图片可作为保留项。'
            : 'Leave empty to allow cleanup of eligible images in the whole vault. A path limits which images can be recycled. The plugin still scans the whole vault, and an exact duplicate outside the scope can be kept.',
        );
      }

      const vault = new MemoryVault({
        'Scan vault.png': PNG,
        'b.png': PNG,
        'note.md': '![[b.png]]',
      });
      const result = await snapshot(vault);
      const before = new Map(vault.files);
      const organizer = new OrganizerView({ app } as unknown as WorkspaceLeaf, plugin);
      await organizer.onOpen();
      expect(elements(organizer.contentEl).contents()).toContain(scan);
      acceptSnapshot(plugin, result);
      const content = elements(organizer.contentEl).contents();
      expect(content).toContain(language === 'zh' ? '重新扫描' : 'Scan again');
      expect(content).toContain(language === 'zh' ? '清理范围：全库' : 'Cleanup scope: whole vault');
      expect(content).toContain(category);
      expect(content).not.toContain(language === 'zh' ? '操作历史' : 'History');
      expect(content).toContain('Scan vault.png');

      const plan = mergePlan(result, ['b.png'], 'Scan vault.png');
      const confirm = vi.fn().mockResolvedValue(undefined);
      const modal = new ConfirmPlanModal(app, plan, confirm);
      modal.onOpen();
      const nodes = elements(modal.contentEl).all();
      const confirmationText = elements(modal.contentEl).contents();
      expect(confirmationText).toContain(language === 'zh' ? '废纸篓' : 'system trash');
      expect(confirmationText).toContain(
        language === 'zh'
          ? '永久删除的图片无法找回'
          : 'Permanently deleted images cannot be restored',
      );
      expect(confirmationText).toContain(
        language === 'zh'
          ? '我已核对文件路径，并了解 Obsidian 的设置可能导致这些图片被永久删除。'
          : 'I reviewed the file paths and understand that Obsidian’s setting may permanently delete these images.',
      );
      const button = nodes.find((node) => node.tag === 'button' && node.text === recycle)!;
      const consent = nodes.find((node) => node.attrs.type === 'checkbox')!;
      expect(button.disabled).toBe(true);
      button.onclick?.();
      expect(confirm).not.toHaveBeenCalled();
      consent.checked = true;
      consent.onchange?.();
      expect(button.disabled).toBe(false);
      button.onclick?.();
      expect(confirm).toHaveBeenCalledOnce();
      expect(nodes.some((node) => node.text === cancel)).toBe(true);

      expect(vault.files).toEqual(before);
      expect(vault.removed).toEqual([]);
      plugin.onunload();
    },
  );

  it.each(['zh', 'en'])(
    'confirms unreferenced recycling directly without a preview or consent checkbox in %s',
    async (language) => {
      host.language = language;
      const state = await snapshot(new MemoryVault({ 'unused.png': PNG })),
        confirm = vi.fn().mockResolvedValue(undefined),
        modal = new ConfirmPlanModal(app, recyclePlan(state, ['unused.png']), confirm);
      modal.onOpen();
      const root = elements(modal.contentEl),
        button = root.all().find((node) => node.dataset.focusKey === 'plan-confirm')!;
      expect(root.contents()).toContain(
        language === 'zh' ? '确认回收图片' : 'Confirm image recycling',
      );
      expect(root.contents()).toContain('unused.png');
      expect(root.all().some((node) => node.attrs.type === 'checkbox')).toBe(false);
      expect(root.contents()).not.toContain(language === 'zh' ? '引用改动' : 'Reference changes');
      expect(button.disabled).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      button.onclick?.();
      expect(confirm).toHaveBeenCalledOnce();
    },
  );

  it.each(settingsRenderers)(
    'indexes without side effects and saves a normalized draft using %s settings',
    async (renderer) => {
      const saved = settingsFrom({ scope: '', preferredFolder: '', protectedPaths: [] });
      const updateSettings = vi.fn().mockResolvedValue(undefined);
      const plugin = { settings: saved, updateSettings } as unknown as AttachmentAtlas;
      const tab = new AtlasSettingsTab(app, plugin);
      const definitions = tab.getSettingDefinitions();
      const group = definitions[0];
      expect(
        group && 'type' in group && group.type === 'group' && group.items?.map((item) => item.name),
      ).toEqual([
        '',
        'Image cleanup scope',
        'Preferred retained folder',
        'Protected paths',
        'Save settings',
      ]);
      expect(updateSettings).not.toHaveBeenCalled();
      expect(elements(tab.containerEl).all()).toHaveLength(1);

      const container = renderSettings(tab, renderer);
      const inputs = container
        .all()
        .filter((element) => ['input', 'textarea'].includes(element.tag));
      for (const [index, value] of [
        ' images ',
        ' images/retained ',
        ' important \n\n notes ',
      ].entries()) {
        inputs[index]!.value = value;
        inputs[index]!.onchange?.();
      }
      expect(plugin.settings).toEqual(saved);
      expect(updateSettings).not.toHaveBeenCalled();
      container
        .all()
        .find((element) => element.tag === 'button')!
        .onclick?.();
      await vi.waitFor(() => expect(host.notices).toContain('Attachment Atlas settings saved.'));
      expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
        scope: 'images',
        preferredFolder: 'images/retained',
        protectedPaths: ['important', 'notes'],
      });
    },
  );

  it.each(settingsRenderers)(
    'reports invalid drafts without changing persisted settings using %s',
    async (renderer) => {
      const saved = settingsFrom({ scope: '', preferredFolder: '', protectedPaths: [] });
      const updateSettings = vi.fn(async (value: unknown) => {
        settingsFrom(value);
      });
      const plugin = { settings: saved, updateSettings } as unknown as AttachmentAtlas;
      const container = renderSettings(new AtlasSettingsTab(app, plugin), renderer);
      const input = container.all().find((element) => element.tag === 'input')!;
      input.value = '../outside-vault';
      input.onchange?.();
      container
        .all()
        .find((element) => element.tag === 'button')!
        .onclick?.();
      await vi.waitFor(() => expect(host.notices.join('\n')).toContain('Invalid settings.'));
      expect(plugin.settings).toEqual(saved);
      expect(host.notices).not.toContain('Attachment Atlas settings saved.');
    },
  );
  it.each(['zh', 'en', 'fr'])(
    'renders identical loaded settings on old and new Obsidian in %s',
    (language) => {
      host.language = language;
      const settings = settingsFrom({
        scope: 'images',
        preferredFolder: 'images/keep',
        protectedPaths: ['notes', 'keep.png'],
      });
      const plugin = { settings, updateSettings: vi.fn() } as unknown as AttachmentAtlas;
      const legacy = renderSettings(new AtlasSettingsTab(app, plugin), 'legacy');
      const native = renderSettings(new AtlasSettingsTab(app, plugin), 'declarative');
      expect(legacy.contents()).toBe(native.contents());
      for (const view of [legacy, native])
        expect(
          view
            .all()
            .filter((node) => ['input', 'textarea'].includes(node.tag))
            .map((node) => node.value),
        ).toEqual(['images', 'images/keep', 'notes\nkeep.png']);
      expect(plugin.settings).toEqual(settings);
    },
  );
  it('reads language changes from Obsidian', () => {
    host.language = 'zh-TW';
    expect(t('Scan vault')).toBe('扫描当前库');
    host.language = 'de';
    expect(t('Scan vault')).toBe('Scan vault');
  });
  it.each(['en', 'zh'])(
    'names the cleanup scope when resetting invalid settings in %s',
    async (language) => {
      host.language = language;
      const plugin = new AttachmentAtlas(app, {} as PluginManifest);
      vi.spyOn(plugin, 'loadData').mockResolvedValue({ version: 1, settings: { scope: '../' } });
      await plugin.onload();
      expect(host.notices).toContain(
        language === 'zh'
          ? 'Attachment Atlas 已重置无效设置，请检查图片清理范围和受保护路径。'
          : 'Attachment Atlas reset invalid settings. Review your image cleanup scope and protected paths.',
      );
      plugin.onunload();
    },
  );

  it.each(['en', 'zh'])(
    'renders a budget alert, detail, next step and source button in %s',
    async (language) => {
      host.language = language;
      const vault = new MemoryVault({ 'catalog.base': ' '.repeat(262145) });
      const state = await snapshot(vault);
      const root = new UiElement();
      const open = vi.fn();
      renderCoverageIssues(root as unknown as HTMLElement, state.coverageIssues, open);
      const [title, detail, next, button] = root.children[0]!.children;
      expect(title?.attrs.role).toBe('alert');
      expect(title?.text).toBe(
        language === 'zh' ? '引用检查未完成。' : 'Reference checks are incomplete.',
      );
      expect(detail?.text).toContain(
        language === 'zh' ? '256 KiB（262144 字节）' : '256 KiB (262144 bytes)',
      );
      expect(next?.text).toBe(
        language === 'zh'
          ? '按详情检查该来源的大小或全库引用来源的总量，处理后重新扫描知识库。'
          : 'Review the file size or vault-wide reference source total indicated in the details, then scan the vault again after addressing the limit.',
      );
      expect(button?.tag).toBe('button');
      expect(button?.dataset.focusKey).toBe('coverage:catalog.base');
      button?.focus();
      expect(root.ownerDocument.activeElement).toBe(button);
      button?.onclick?.();
      expect(open).toHaveBeenCalledWith('catalog.base');
    },
  );

  it('explains incomplete coverage and links directly to the blocking issues', async () => {
    host.language = 'zh';
    const plugin = new AttachmentAtlas(app, {} as PluginManifest);
    plugin.snapshot = await snapshot(
      new MemoryVault({ 'a.png': PNG, 'b.png': PNG, 'map.base': 'filters: []' }),
    );
    const view = new OrganizerView({ app } as unknown as WorkspaceLeaf, plugin);
    view.render();
    const root = elements(view.contentEl);
    expect(root.contents()).toContain('疑似未引用');
    expect(root.contents()).toContain('请在“待检查”中处理阻塞问题');
    expect(root.all().find((node) => node.dataset.focusKey === 'preview:merge')?.disabled).toBe(
      true,
    );
    root
      .all()
      .find((node) => node.text === '疑似未引用')
      ?.onclick?.();
    expect(root.contents()).toContain('暂未检测到引用，但引用检查尚不完整');
    expect(
      root
        .all()
        .filter((node) => node.attrs.type === 'checkbox')
        .every((node) => node.disabled),
    ).toBe(true);
    root
      .all()
      .find((node) => node.text === '查看阻塞问题')
      ?.onclick?.();
    expect(root.contents()).toContain('map.base 中的 Bases 字段不受支持：filters');
  });
  it('retains the drawing-used copy by default and explains a different blocked choice', async () => {
    host.language = 'zh';
    const plugin = new AttachmentAtlas(app, {} as PluginManifest);
    plugin.snapshot = await snapshot(
      new MemoryVault({
        'a.png': PNG,
        'used.png': PNG,
        'map.excalidraw.md': drawing([], '## Embedded Files\nfile1: [[used.png]]\n'),
      }),
    );
    const preview = vi.spyOn(plugin, 'preview').mockResolvedValue(undefined);
    acceptSnapshot(plugin, plugin.snapshot!);
    const view = new OrganizerView({ app } as unknown as WorkspaceLeaf, plugin);
    await view.onOpen();
    const root = elements(view.contentEl);
    const key = duplicateGroupKey(plugin.snapshot!.duplicates[0]!);
    let select = root.all().find((node) => node.dataset.focusKey === `keep:${key}`)!;
    expect(select.value).toBe('used.png');
    expect(root.all().find((node) => node.dataset.focusKey === 'preview:merge')?.disabled).toBe(
      true,
    );
    plugin.selection.setGroupSelected(key, ['a.png'], true);
    const button = root.all().find((node) => node.dataset.focusKey === 'preview:merge')!;
    expect(button.disabled).toBe(false);
    button.onclick?.();
    expect(preview).toHaveBeenCalledWith(
      view,
      {
        scanId: plugin.selection.state.scanId,
        selectionRevision: plugin.selection.state.selectionRevision,
        selection: {
          kind: 'merge-exact',
          groups: [{ groupKey: key, keepPath: 'used.png', retirePaths: ['a.png'] }],
        },
      },
      true,
    );
    select = root.all().find((node) => node.dataset.focusKey === `keep:${key}`)!;
    select.value = 'a.png';
    select.onchange?.();
    expect(root.all().find((node) => node.dataset.focusKey === 'preview:merge')?.disabled).toBe(
      true,
    );
    root
      .all()
      .find((node) => node.dataset.focusKey === `expand:${key}`)!
      .onclick?.();
    expect(root.contents()).toContain('绘图引用仅支持读取');
    expect(root.all().find((node) => node.dataset.focusKey === 'image:used.png')?.disabled).toBe(
      true,
    );
  });
  it('allows immediate selection and drops stale selections after a new scan', async () => {
    host.language = 'zh';
    const plugin = new AttachmentAtlas(app, {} as PluginManifest);
    const vault = new MemoryVault({ 'unused.png': PNG });
    acceptSnapshot(plugin, await snapshot(vault));
    const preview = vi.spyOn(plugin, 'preview').mockResolvedValue(undefined);
    const view = new OrganizerView({ app } as unknown as WorkspaceLeaf, plugin);
    await view.onOpen();
    const root = elements(view.contentEl);
    root
      .all()
      .find((node) => node.text === '未引用')
      ?.onclick?.();
    const checkbox = root.all().find((node) => node.attrs.type === 'checkbox')!;
    expect(checkbox.disabled).toBe(false);
    expect(root.contents()).not.toContain('24 小时');
    checkbox.checked = true;
    checkbox.onchange?.();
    const button = root.all().find((node) => node.text === '回收所选图片（1）')!;
    expect(button.disabled).toBe(false);
    button.onclick?.();
    expect(preview).toHaveBeenCalledWith(
      view,
      {
        scanId: plugin.selection.state.scanId,
        selectionRevision: plugin.selection.state.selectionRevision,
        selection: { kind: 'recycle-unreferenced', retirePaths: ['unused.png'] },
      },
      true,
    );
    vault.files.set('note.md', new TextEncoder().encode('![[unused.png]]').buffer);
    acceptSnapshot(plugin, await snapshot(vault));
    expect(root.all().find((node) => node.text === '回收所选图片（0）')?.disabled).toBe(true);
  });
});
