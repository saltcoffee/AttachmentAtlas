import { t, problem } from './ui/i18n';
import { Notice, Plugin } from 'obsidian';
import { DEFAULT_SETTINGS, type Plan, type Settings, type Snapshot } from './domain/model';
import { scan } from './application/scan';
import { buildPlan, validatePlan, type PlanRequest } from './application/plan';
import { OrganizerSelection } from './application/organizer-selection';
import { OperationService } from './application/execute';
import { ObsidianVault } from './infrastructure/obsidian-vault';
import { HashClient } from './infrastructure/hash-client';
import { loadState, settingsFrom } from './infrastructure/settings';
import { OrganizerView, VIEW_TYPE } from './ui/organizer-view';
import { AtlasSettingsTab } from './ui/settings-tab';
import { ConfirmPlanModal } from './ui/modals';
import { errorDetail, type Text } from './domain/messages';
import { PlanClient } from './infrastructure/plan-client';
import type { ExecutionResult } from './application/execution-result';
export default class AttachmentAtlas extends Plugin {
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  snapshot: Snapshot | null = null;
  readonly selection = new OrganizerSelection();
  status: Text = 'Ready to scan. All processing stays inside this vault.';
  lastError: Text = '';
  busy = false;
  previewing = false;
  previewError: Text = '';
  result: ExecutionResult | null = null;
  private revision = 0;
  private controller: AbortController | null = null;
  private hashes = new HashClient();
  private plans = new PlanClient();
  private vaultPort!: ObsidianVault;
  private operations!: OperationService;
  private refreshTimer: number | null = null;
  private previewToken = 0;
  private previewModal: ConfirmPlanModal | null = null;
  private previewSource: OrganizerView | null = null;
  private retryRequest: PlanRequest | null = null;
  private unsubscribeSelection: (() => void) | null = null;
  async onload(): Promise<void> {
    const loaded = loadState(await this.loadData());
    this.settings = loaded.settings;
    if (loaded.reset)
      new Notice(
        t(
          'Attachment Atlas reset invalid settings. Review your image cleanup scope and protected paths.',
        ),
      );
    this.vaultPort = new ObsidianVault(this.app);
    this.operations = new OperationService(this.vaultPort, this.hashes.hash);
    this.unsubscribeSelection = this.selection.subscribe(() => {
      this.invalidatePreview();
    });
    this.registerView(VIEW_TYPE, (leaf) => new OrganizerView(leaf, this));
    this.addSettingTab(new AtlasSettingsTab(this.app, this));
    this.addRibbonIcon('images', t('Open Attachment Atlas'), () => {
      void this.open();
    });
    this.addCommand({
      id: 'open-organizer',
      name: t('Open image organizer'),
      callback: () => {
        void this.open();
      },
    });
    this.addCommand({
      id: 'scan-vault',
      name: t('Scan vault images'),
      callback: () => {
        void this.open().then(() => this.scanVault());
      },
    });
    this.addCommand({
      id: 'scan-attachment-folder',
      name: t('Scan images with cleanup limited to the current attachment folder'),
      callback: () => {
        const source = this.app.workspace.getActiveFile();
        const folder = this.vaultPort.attachmentFolder(source?.path ?? '');
        void this.open().then(() => this.scanVault(folder));
      },
    });
    this.registerEvent(this.app.vault.on('create', () => this.invalidate()));
    this.registerEvent(this.app.vault.on('modify', () => this.invalidate()));
    this.registerEvent(this.app.vault.on('delete', () => this.invalidate()));
    this.registerEvent(this.app.vault.on('rename', () => this.invalidate()));
  }
  onunload(): void {
    this.cancel();
    this.unsubscribeSelection?.();
    this.invalidatePreview();
    this.hashes.dispose();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
  }
  private invalidate(): void {
    this.revision++;
    this.selection.invalidate();
    this.invalidatePreview();
    if (!this.busy && this.snapshot) {
      this.snapshot = null;
      this.status = 'Vault changed. Scan again before planning changes.';
      this.refresh();
    }
  }
  async open(): Promise<OrganizerView> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    return leaf.view as OrganizerView;
  }
  private refresh(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE))
      if (leaf.view instanceof OrganizerView) leaf.view.render();
  }
  private progress(message: Text): void {
    this.status = this.controller?.signal.aborted
      ? 'Stopping. Waiting for the current file action.'
      : message;
    if (this.refreshTimer === null)
      this.refreshTimer = window.setTimeout(() => {
        this.refreshTimer = null;
        this.refresh();
      }, 200);
  }
  private fail(error: unknown): void {
    this.lastError = errorDetail(error);
    this.status = 'Stopped. Review the error and scan again.';
    new Notice(problem(this.lastError), 8000);
    this.refresh();
  }
  async scanVault(scope?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.lastError = '';
    this.snapshot = null;
    const scanId = this.selection.beginScan();
    this.invalidatePreview();
    this.controller = new AbortController();
    this.refresh();
    const revision = this.revision;
    try {
      const result = await scan(this.vaultPort, this.hashes.hash, {
        revision,
        settings: scope === undefined ? this.settings : { ...this.settings, scope },
        signal: this.controller.signal,
        progress: (message) => this.progress(message),
      });
      if (revision !== this.revision) throw new Error('Vault changed during scanning. Scan again.');
      if (!this.selection.acceptSnapshot(scanId, result))
        throw new Error('Scan results expired. Scan again.');
      this.snapshot = result;
      this.status = 'Scan complete.';
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
      this.controller = null;
      this.refresh();
    }
  }
  cancel(): void {
    this.controller?.abort();
    if (this.controller) {
      this.status = 'Stopping. Waiting for the current file action.';
      this.refresh();
    }
  }
  async preview(view: OrganizerView, request: PlanRequest, queryValid = true): Promise<void> {
    let token = 0;
    try {
      if (!this.snapshot || this.busy) return;
      if (!queryValid || !view.canPreview()) return;
      if (!this.app.workspace.getLeavesOfType(VIEW_TYPE).some((leaf) => leaf.view === view))
        throw new Error('The organizer view that requested this preview is no longer open.');
      const snapshot = this.snapshot,
        state = this.selection.state;
      if (
        state.scanId <= 0 ||
        request.scanId !== state.scanId ||
        request.selectionRevision !== state.selectionRevision
      )
        throw new Error('Selection changed. Review the current selection before previewing.');
      if (!this.selectionMatches(request.selection, state.groups, state.unreferencedPaths))
        throw new Error('Selection changed. Review the current selection before previewing.');
      this.invalidatePreview();
      token = ++this.previewToken;
      const scanId = state.scanId,
        selectionRevision = state.selectionRevision;
      const independentRequest = structuredClone(request);
      this.previewSource = view;
      this.retryRequest = independentRequest;
      this.previewing = independentRequest.selection.kind === 'merge-exact';
      this.refresh();
      if (this.previewing)
        // Let the loading state paint before structured cloning the snapshot to the worker.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      const current = () =>
        token === this.previewToken &&
        this.snapshot === snapshot &&
        scanId === this.selection.state.scanId &&
        selectionRevision === this.selection.state.selectionRevision &&
        snapshot.revision === this.revision &&
        !this.busy &&
        view.canPreview() &&
        this.app.workspace.getLeavesOfType(VIEW_TYPE).some((leaf) => leaf.view === view);
      if (!current()) {
        if (token === this.previewToken) this.cancelPreview(false);
        return;
      }
      const plan =
        independentRequest.selection.kind === 'recycle-unreferenced'
          ? buildPlan(snapshot, independentRequest.selection)
          : await this.plans.build(snapshot, independentRequest.selection);
      if (!current()) {
        if (token === this.previewToken) this.cancelPreview(false);
        return;
      }
      const planSelection: PlanRequest['selection'] =
        plan.kind === 'merge-exact'
          ? {
              kind: 'merge-exact',
              groups: plan.groups.map((group) => ({
                groupKey: group.groupKey,
                keepPath: group.keep.path,
                retirePaths: group.retire.map((image) => image.path),
              })),
            }
          : { kind: 'recycle-unreferenced', retirePaths: plan.retire.map((image) => image.path) };
      if (
        plan.kind !== independentRequest.selection.kind ||
        !this.selectionMatches(planSelection, state.groups, state.unreferencedPaths)
      )
        throw new Error('Selection changed. Review the current selection before previewing.');
      validatePlan(snapshot, plan);
      const freeze = (value: unknown): void => {
        if (value && typeof value === 'object') {
          Object.values(value).forEach(freeze);
          Object.freeze(value);
        }
      };
      freeze(plan);
      this.previewing = false;
      this.previewModal = new ConfirmPlanModal(
        this.app,
        plan,
        () => this.confirmPreview(token, scanId, selectionRevision, plan, snapshot),
        (confirmed) => {
          if (this.previewToken === token && !confirmed) {
            const dismissedToken = ++this.previewToken;
            this.previewModal = null;
            this.previewSource = null;
            this.retryRequest = null;
            window.requestAnimationFrame(() => {
              if (dismissedToken === this.previewToken)
                view.focusPreview(independentRequest.selection);
            });
          }
        },
        plan.kind === 'merge-exact'
          ? Object.fromEntries(snapshot.media.map((image) => [image.path, [...image.reasons]]))
          : {},
      );
      this.refresh();
      this.previewModal.open();
    } catch (error) {
      if (token && token !== this.previewToken) return;
      if (!token && (this.previewing || this.previewModal)) {
        new Notice(problem(errorDetail(error)), 8000);
        return;
      }
      this.previewing = false;
      this.previewError = errorDetail(error);
      if (!token) {
        this.previewSource = view;
        this.retryRequest = structuredClone(request);
      }
      new Notice(problem(this.previewError), 8000);
      this.refresh();
    }
  }
  cancelPreview(returnFocus = true): void {
    const source = this.previewSource,
      request = this.retryRequest;
    this.invalidatePreview();
    this.refresh();
    if (returnFocus && source && request) source.focusPreview(request.selection);
  }
  previewQueryChanged(view: OrganizerView): void {
    if (this.previewSource === view && this.previewing && !view.canPreview())
      this.cancelPreview(false);
  }
  previewViewClosed(view: OrganizerView): void {
    if (this.previewSource === view) this.cancelPreview(false);
  }
  canRetryPreview(view: OrganizerView): boolean {
    return (
      this.previewSource === view && view.canPreview() && !!this.retryRequest && !!this.previewError
    );
  }
  retryPreview(view: OrganizerView): void {
    if (this.canRetryPreview(view) && this.retryRequest)
      void this.preview(view, this.retryRequest, view.canPreview());
  }
  private async confirmPreview(
    token: number,
    scanId: number,
    selectionRevision: number,
    plan: Plan,
    snapshot: Snapshot,
  ): Promise<void> {
    const state = this.selection.state;
    if (
      token !== this.previewToken ||
      scanId !== state.scanId ||
      selectionRevision !== state.selectionRevision ||
      plan.revision !== this.revision ||
      this.busy ||
      !this.previewModal
    ) {
      return;
    }
    this.previewToken++;
    this.previewModal = null;
    this.previewSource = null;
    this.retryRequest = null;
    await this.execute(plan, snapshot);
  }
  private async execute(plan: Plan, snapshot: Snapshot): Promise<void> {
    if (this.busy) return;
    if (plan.revision !== this.revision) {
      this.fail(new Error('Vault changed after preview. Scan again.'));
      return;
    }
    this.busy = true;
    this.result = null;
    this.selection.invalidate();
    this.lastError = '';
    this.controller = new AbortController();
    this.refresh();
    try {
      this.result = await this.operations.execute(
        plan,
        snapshot,
        this.controller.signal,
        (message) => this.progress(message),
      );
      if (this.result.outcome === 'completed')
        this.status =
          'Completed. Images were deleted according to Obsidian’s deleted-file setting.';
      else {
        this.status =
          this.result.outcome === 'cancelled'
            ? 'Cleanup cancelled. Applied changes are kept. Scan again before continuing.'
            : 'Cleanup stopped. Applied changes are kept. Scan again before continuing.';
        if (this.result.outcome === 'failed' && this.result.issue)
          this.lastError = this.result.issue.detail;
      }
    } catch (error) {
      this.fail(error);
      this.status = 'Cleanup stopped. Applied changes are kept. Scan again before continuing.';
    } finally {
      this.snapshot = null;
      this.busy = false;
      this.controller = null;
      this.refresh();
    }
  }
  private saveState(): Promise<void> {
    return this.saveData({ version: 1, settings: this.settings });
  }
  async updateSettings(value: unknown): Promise<void> {
    if (this.busy) throw new Error('Wait for the running task to finish.');
    this.settings = settingsFrom(value);
    await this.saveState();
    this.invalidate();
  }
  private invalidatePreview(): void {
    this.previewToken++;
    this.plans.cancel();
    this.previewing = false;
    this.previewError = '';
    this.previewSource = null;
    this.retryRequest = null;
    const modal = this.previewModal;
    this.previewModal = null;
    modal?.close();
  }
  private selectionMatches(
    request: PlanRequest['selection'],
    groups: Readonly<Record<string, { keepPath: string; retirePaths: readonly string[] }>>,
    unreferencedPaths: readonly string[],
  ): boolean {
    const samePaths = (left: readonly string[], right: readonly string[]) =>
      left.length === right.length &&
      new Set(right).size === right.length &&
      left.every((path) => right.includes(path));
    if (request.kind === 'merge-exact') {
      const selectedKeys = Object.keys(groups).filter((key) => groups[key]!.retirePaths.length);
      return (
        samePaths(
          selectedKeys,
          request.groups.map((group) => group.groupKey),
        ) &&
        request.groups.every((group) => {
          const current = groups[group.groupKey];
          return (
            !!current &&
            current.keepPath === group.keepPath &&
            samePaths(current.retirePaths, group.retirePaths)
          );
        })
      );
    }
    return samePaths(unreferencedPaths, request.retirePaths);
  }
}
