import {
  assert,
  digest,
  type FileEntry,
  type Plan,
  type Reference,
  type Snapshot,
  type Source,
  type VaultFileChange,
  type VaultPort,
} from '../domain/model';
import { active, sourcePath } from '../domain/paths';
import { createReferenceResolver, parseSource } from '../references';
import { replacementTargets, retainedImages, retiringImages } from '../domain/operation-plan';
import { BaseReviewAccount, type BaseReviewBudget } from '../domain/operation-limits';
import { message } from '../domain/messages';
import { checkCancelled } from './cancellation';

const UTF8 = new TextEncoder();

// Overlap independent reads within one verification boundary only. Limit both the
// fan-out and the listed bytes, processing larger files on their own.
async function verifyBatches<T extends { readonly size: number }>(
  files: readonly T[],
  verify: (file: T) => Promise<void>,
): Promise<void> {
  const byteLimit = 4 * 1024 * 1024;
  let start = 0;
  while (start < files.length) {
    let end = start + 1;
    let bytes = files[start]!.size;
    while (end < files.length && end - start < 16 && bytes + files[end]!.size <= byteLimit) {
      bytes += files[end]!.size;
      end++;
    }
    // Drain all started work before releasing the verifier. Report errors in inventory order.
    const results = await Promise.allSettled(files.slice(start, end).map(verify));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
    start = end;
  }
}

/**
 * Recycles reuse checked sources until a source change; merges verify their rewrites each time.
 * Every deletion boundary rereads each `.base` source and re-checks participating images.
 */
export class ExecutionVerifier {
  private sourcesVerified = false;
  private changedSource = '';
  private changedImage = '';
  private expectedRemoval = '';
  private stopWatching?: () => void;
  private stopWatchingImages?: () => void;
  private readonly sources: Map<string, Source>;
  private readonly changes: Map<string, Plan['documents'][number]>;
  private readonly baselineNames: string[];
  private readonly baselineResolution: ReturnType<typeof createReferenceResolver>;
  private readonly replacements: Map<string, string>;
  private readonly account?: BaseReviewAccount;
  private readonly basePaths: string[];
  private readonly expectedTexts: Map<string, string>;
  private readonly parsedSources = new Map<
    string,
    { text: string; references: readonly Reference[] }
  >();

  constructor(
    private vault: VaultPort,
    private plan: Plan,
    snapshot: Snapshot,
    budget?: BaseReviewBudget,
  ) {
    this.sources = new Map(snapshot.sources.map((source) => [source.path, source]));
    this.expectedTexts = new Map(snapshot.sources.map((source) => [source.path, source.text]));
    this.changes = new Map(plan.documents.map((doc) => [doc.path, doc]));
    this.baselineNames = snapshot.files.map((file) => file.path);
    this.baselineResolution = createReferenceResolver(this.baselineNames);
    this.replacements = replacementTargets(plan);
    this.account = budget ? new BaseReviewAccount(budget) : undefined;
    this.basePaths = snapshot.sources.filter((source) => source.kind === 'base').map((source) => source.path);
    // The adapter attributes its own exact write notifications. Every other source change,
    // including a later edit to a document already rewritten by this plan, invalidates the proof.
    this.stopWatching = vault.watchSourceChanges((path) => {
      this.changedSource ||= path;
    });
    const participating = [...retiringImages(plan), ...retainedImages(plan)].map(
      (image) => image.path,
    );
    if (participating.length)
      this.stopWatchingImages = vault.watchFileChanges(participating, (change) =>
        this.onParticipantChange(change),
      );
  }

  dispose(): void {
    this.parsedSources.clear();
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.stopWatchingImages?.();
    this.stopWatchingImages = undefined;
  }

  private onParticipantChange(change: VaultFileChange): void {
    // The plugin's own single-path host removal is expected; anything else invalidates the proof.
    if (change.kind === 'delete' && change.path === this.expectedRemoval) return;
    this.changedImage ||= change.path;
  }

  private assertSourcesUnchanged(): void {
    assert(
      !this.changedSource,
      message('Document changed during execution: {path}', { path: this.changedSource }),
    );
  }

  /** Synchronous assertion used immediately before a host deletion is started. */
  assertParticipantProof(): void {
    assert(
      !this.changedImage,
      message('Participating image changed: {path}', { path: this.changedImage }),
    );
    this.assertSourcesUnchanged();
    this.vault.assertSourceContents(this.expectedTexts);
    this.vault.assertBaseContextsClosed(this.basePaths);
  }

  confirmRewrite(path: string): void {
    this.parsedSources.delete(path);
    this.expectedTexts.set(path, this.changes.get(path)!.after);
  }

  /** Register the single expected host removal after all synchronous checks passed. */
  beforeHostRemove(path: string): void {
    this.assertParticipantProof();
    this.expectedRemoval = path;
  }

  clearExpectedRemoval(): void {
    this.expectedRemoval = '';
  }

  /** Check the inventory and source-change notifications without yielding before a deletion. */
  assertUnchanged(removed: ReadonlySet<string>): FileEntry[] {
    const files = this.vault.list().filter((file) => active(file.path));
    const names = files.map((file) => file.path).sort();
    const expected = this.baselineNames.filter((path) => !removed.has(path)).sort();
    assert(
      names.length === expected.length && names.every((path, i) => path === expected[i]),
      'Active vault files changed during cleanup.',
    );
    if (this.plan.kind === 'recycle-unreferenced') this.assertSourcesUnchanged();
    return files;
  }

  private async verifyBaseSources(files: FileEntry[], signal?: AbortSignal): Promise<void> {
    const resolve = createReferenceResolver(files.map((file) => file.path));
    for (const file of files) {
      if (!sourcePath(file.path)) continue;
      const source = this.sources.get(file.path);
      if (!source || source.kind !== 'base') continue;
      checkCancelled(signal);
      this.account?.reserve(UTF8.encode(source.text).byteLength);
      const text = await this.vault.readText(file.path);
      assert(
        text === source.text,
        message('Document changed during execution: {path}', { path: file.path }),
      );
      const parsed = parseSource(file.path, text);
      assert(
        parsed.issues.length === 0,
        message('Reference coverage changed in {path}.', { path: file.path }),
      );
      assert(
        parsed.references.length === source.references.length,
        message('Reference coverage changed in {path}.', { path: file.path }),
      );
      for (const [index, ref] of parsed.references.entries()) {
        const before = this.baselineResolution(source.references[index]!);
        const current = resolve(ref);
        assert(
          !current.ambiguous && current.external === before.external && current.target === before.target,
          message('Reference target changed unexpectedly: {path}', { path: file.path }),
        );
      }
    }
  }

  async verify(
    completed: ReadonlySet<string>,
    removed: ReadonlySet<string>,
    signal?: AbortSignal,
    finalReferences = false,
  ): Promise<void> {
    checkCancelled(signal);
    this.assertSourcesUnchanged();
    this.vault.assertBaseContextsClosed(this.basePaths);
    const files = this.assertUnchanged(removed);
    const sources = files.filter((file) => sourcePath(file.path));
    assert(
      sources.length === this.sources.size && sources.every((file) => this.sources.has(file.path)),
      'Reference source inventory changed.',
    );
    await this.verifyBaseSources(files, signal);
    if (this.plan.kind === 'recycle-unreferenced') {
      if (!this.sourcesVerified) {
        for (const file of sources) {
          checkCancelled(signal);
          const source = this.sources.get(file.path)!;
          if (source.kind === 'base') continue;
          assert(
            (await this.vault.readText(file.path)) === source.text,
            message('Document changed during execution: {path}', { path: file.path }),
          );
          this.assertSourcesUnchanged();
        }
        checkCancelled(signal);
      }
      this.assertParticipantProof();
      this.sourcesVerified = true;
      return;
    }
    const resolve = createReferenceResolver(files.map((file) => file.path));
    const verifySource = async (file: FileEntry) => {
      checkCancelled(signal);
      const source = this.sources.get(file.path)!;
      const change = this.changes.get(file.path);
      const expectedText = change
        ? completed.has(file.path)
          ? change.after
          : change.before
        : source.text;
      const text = await this.vault.readText(file.path);
      assert(
        text === expectedText,
        message('Document changed during execution: {path}', { path: file.path }),
      );
      if (signal?.aborted) return;
      // Only syntax is reusable. Resolve every reference against this round's inventory.
      let parsed = this.parsedSources.get(file.path);
      if (parsed?.text !== expectedText) {
        parsed = { text: expectedText, references: parseSource(file.path, expectedText).references };
        this.parsedSources.set(file.path, parsed);
      }
      assert(
        parsed.references.length === source.references.length,
        message('Reference coverage changed in {path}.', { path: file.path }),
      );
      for (const [index, ref] of parsed.references.entries()) {
        const before = this.baselineResolution(source.references[index]!);
        const current = resolve(ref);
        const target = completed.has(file.path)
          ? (this.replacements.get(before.target) ?? before.target)
          : before.target;
        assert(
          !current.ambiguous && current.external === before.external && current.target === target,
          message('Reference target changed unexpectedly: {path}', { path: file.path }),
        );
        if (finalReferences)
          assert(
            !this.replacements.has(current.target),
            message('Reference target changed unexpectedly: {path}', { path: file.path }),
          );
      }
    };
    const mergeSources = this.basePaths.length
      ? sources.filter((file) => this.sources.get(file.path)!.kind !== 'base')
      : sources;
    await verifyBatches(mergeSources, verifySource);
    await verifyBatches(retainedImages(this.plan), async (image) => {
      checkCancelled(signal);
      const data = await this.vault.readBinary(image.path);
      if (signal?.aborted) return;
      assert(
        (await digest(data)) === image.digest,
        message('Retained image changed: {path}', { path: image.path }),
      );
    });
    checkCancelled(signal);
    this.assertParticipantProof();
  }
}
