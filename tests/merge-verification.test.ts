import { afterEach, expect, it, vi } from 'vitest';
import { OperationService } from '../src/application/execute';
import { scan } from '../src/application/scan';
import { DEFAULT_SETTINGS, digest, textBytes } from '../src/domain/model';
import { drawing } from './excalidraw-fixtures';
import * as references from '../src/references';
import { MemoryVault, mergePlan, PNG, snapshot } from './helpers';

afterEach(() => vi.restoreAllMocks());

it('rereads every source but parses each path and confirmed version only once after preflight', async () => {
  const vault = new MemoryVault({
    'keep.png': PNG,
    'a/copy.png': PNG,
    'b/copy.png': PNG,
    'drawing.excalidraw.md': drawing(),
    'a/note.md': '![](./copy.png)',
    'b/note.md': '![](./copy.png)',
    'board.canvas': JSON.stringify({ nodes: [{ id: '1', type: 'text', text: '![[b/copy.png]]' }] }),
    'empty.md': '',
    'catalog.base': 'views:\n  - type: table\n    name: Files\n    order:\n      - file.name\n',
  });
  const state = await snapshot(vault);
  const plan = mergePlan(state, ['a/copy.png', 'b/copy.png'], 'keep.png');
  expect(plan.documents).toHaveLength(3);
  const parse = vi.spyOn(references, 'parseSource');
  const read = vi.spyOn(vault, 'readText');
  const result = await new OperationService(vault, digest).execute(plan, state);
  expect(result.outcome).toBe('completed');
  // Preflight, each rewrite, reference verification, each removal, final verification.
  const passes = 1 + plan.documents.length + 1 + vault.removed.length + 1;
  expect(read.mock.calls.filter(([path]) => path === 'empty.md')).toHaveLength(passes);
  for (const source of state.sources) {
    if (source.kind === 'base') {
      expect(parse.mock.calls.filter(([path]) => path === source.path)).toHaveLength(passes);
      continue;
    }
    const doc = plan.documents.find((d) => d.path === source.path);
    expect(
      parse.mock.calls.filter(([path]) => path === source.path).map(([, text]) => text),
    ).toEqual([source.text, source.text, ...(doc ? [doc.after] : [])]);
  }
});

it('stops before the second removal on a silent same-size change to a cached source', async () => {
  const vault = new MemoryVault({
    'keep.png': PNG,
    'copy.png': PNG,
    'other.png': PNG,
    'note.md': 'xxxxxxxxxxxxx',
  });
  const state = await snapshot(vault);
  const plan = mergePlan(state, ['copy.png', 'other.png'], 'keep.png');
  vault.onRemove = () =>
    new Uint8Array(vault.files.get('note.md')!).set(new Uint8Array(textBytes('![[copy.png]]')));
  const result = await new OperationService(vault, digest).execute(plan, state);
  expect(result).toMatchObject({
    outcome: 'failed',
    stoppedAt: 'remove',
    issue: { path: 'note.md' },
    images: [{ state: 'verified' }, { state: 'not-started' }],
  });
  expect(vault.removed).toHaveLength(1);
});

it('keeps a duplicate outside cleanup scope and rewrites an outside note', async () => {
  const scope = 'Images/Inbox';
  const vault = new MemoryVault({
    'keep.png': PNG,
    'Images/Inbox/copy.png': PNG,
    'notes/note.md': '![[Images/Inbox/copy.png]]',
  });
  const state = await scan(vault, digest, {
    revision: 1,
    settings: { ...DEFAULT_SETTINGS, scope },
  });
  expect(mergePlan(state, ['Images/Inbox/copy.png'], 'keep.png').documents).toMatchObject([
    { path: 'notes/note.md', after: '![[keep.png]]' },
  ]);
  expect(() => mergePlan(state, ['keep.png'], 'Images/Inbox/copy.png')).toThrow();
});

it('resolves previously parsed references again against each smaller inventory', async () => {
  const vault = new MemoryVault({
    'keep.png': PNG,
    'copy.png': PNG,
    'other.png': PNG,
    'unchanged.md': '![[keep.png]]',
  });
  const state = await snapshot(vault);
  const plan = mergePlan(state, ['copy.png', 'other.png'], 'keep.png');
  const resolver = references.createReferenceResolver;
  const inventories: number[] = [];
  vi.spyOn(references, 'createReferenceResolver').mockImplementation((files) => {
    const resolve = resolver(files);
    return (reference) => {
      if (files.length < state.files.length) inventories.push(files.length);
      return resolve(reference);
    };
  });
  const result = await new OperationService(vault, digest).execute(plan, state);
  expect(result.outcome).toBe('completed');
  expect(inventories).toEqual([3, 2]);
});

it('stops before removing any copies if the confirmed new version fails to parse', async () => {
  const vault = new MemoryVault({
    'keep.png': PNG,
    'copy.png': PNG,
    'note.md': '![[copy.png]]',
  });
  const state = await snapshot(vault);
  const plan = mergePlan(state, ['copy.png'], 'keep.png');
  const parse = references.parseSource;
  vi.spyOn(references, 'parseSource').mockImplementation((path, text) => {
    if (text === plan.documents[0]!.after) throw new Error('Cannot parse rewritten note.');
    return parse(path, text);
  });
  const result = await new OperationService(vault, digest).execute(plan, state);
  expect(result).toMatchObject({
    outcome: 'failed',
    stoppedAt: 'verify-references',
    documents: [{ state: 'verified' }],
    images: [{ state: 'not-started' }],
  });
  expect(vault.removed).toEqual([]);
});

it.each(['failed', 'cancelled'] as const)(
  'drains concurrent merge reads before returning %s and never starts the next batch',
  async (outcome) => {
    const notes = Array.from({ length: 50 }, (_, i) => `note-${i}.md`);
    const vault = new MemoryVault({
      'keep.png': PNG,
      'copy.png': PNG,
      ...Object.fromEntries(notes.map((path) => [path, ''])),
    });
    const state = await snapshot(vault);
    const plan = mergePlan(state, ['copy.png'], 'keep.png');
    const controller = new AbortController();
    const read = vault.readText.bind(vault);
    let calls = 0,
      pending = 0,
      peak = 0;
    vault.readText = async (path) => {
      if (++calls <= notes.length) return read(path);
      peak = Math.max(peak, ++pending);
      try {
        if (path === notes[0]) {
          await Promise.resolve();
          if (outcome === 'failed') throw new Error('Read failed.');
          controller.abort();
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
        return await read(path);
      } finally {
        pending--;
      }
    };
    const result = await new OperationService(vault, digest).execute(
      plan,
      state,
      controller.signal,
    );
    expect(result.outcome).toBe(outcome);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(16);
    expect(calls).toBe(notes.length + peak);
    expect(pending).toBe(0);
    expect(vault.removed).toEqual([]);
  },
);

it('limits parallel reads by listed size and reports failures in inventory order', async () => {
  const vault = new MemoryVault({
    'keep.png': PNG,
    'copy.png': PNG,
    'first.md': '',
    'second.md': '',
    'third.md': '',
  });
  const state = await snapshot(vault);
  const plan = mergePlan(state, ['copy.png'], 'keep.png');
  const list = vault.list.bind(vault);
  vault.list = () =>
    list().map((file) => (file.path.endsWith('.md') ? { ...file, size: 2 * 1024 * 1024 } : file));
  const read = vault.readText.bind(vault);
  const paths: string[] = [];
  let calls = 0;
  vault.readText = async (path) => {
    if (++calls <= 3) return read(path);
    paths.push(path);
    if (path === 'first.md') await new Promise((resolve) => setTimeout(resolve, 1));
    throw new Error(path);
  };
  const result = await new OperationService(vault, digest).execute(plan, state);
  expect(paths).toEqual(['first.md', 'second.md']);
  expect(result.issue?.detail).toBe('first.md');
  expect(vault.removed).toEqual([]);
});
