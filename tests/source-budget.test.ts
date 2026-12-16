import { afterEach, expect, it, vi } from 'vitest';
import { scan } from '../src/application/scan';
import type { Text } from '../src/domain/messages';
import { DEFAULT_SETTINGS, digest, MAX_SOURCE } from '../src/domain/model';
import { diagnostic } from '../src/i18n';
import { planBuildInput } from '../src/infrastructure/plan-protocol';
import * as references from '../src/references';
import { MemoryVault, mergePlan, PNG, recyclePlan, snapshot } from './helpers';

afterEach(() => vi.restoreAllMocks());

function listedVault(entries: Record<string, string | ArrayBuffer>, sizes: Record<string, number>) {
  const vault = new MemoryVault(entries);
  const files = vault.list().map((file) => ({ ...file, size: sizes[file.path] ?? file.size }));
  vault.list = () => files;
  return vault;
}

function bilingual(detail: Text) {
  return [diagnostic('en', detail), diagnostic('zh', detail)];
}

it('prioritizes per-file limits and charges skipped listings to subsequent vault totals', async () => {
  const vault = listedVault(
    {
      'notes/00-prefill.md': '',
      'notes/01-large.md': '',
      'notes/02-small.md': '',
      'keep.png': PNG,
      'copy.png': PNG,
    },
    {
      'notes/00-prefill.md': 60 * 1024 * 1024,
      'notes/01-large.md': MAX_SOURCE + 1,
      'notes/02-small.md': 1024,
    },
  );
  const read = vi.spyOn(vault, 'readText');
  const parse = vi.spyOn(references, 'parseSource');
  const state = await snapshot(vault);
  expect(read).not.toHaveBeenCalled();
  expect(parse).not.toHaveBeenCalled();
  const request = planBuildInput.parse(
    structuredClone({
      version: 3,
      id: 1,
      snapshot: state,
      selection: { kind: 'recycle-unreferenced', retirePaths: ['copy.png'] },
    }),
  );
  const issues = request.snapshot.coverageIssues;
  expect(issues).toEqual(state.coverageIssues);
  expect(issues.map((issue) => issue.code)).toEqual(Array(3).fill('source-budget-exceeded'));
  expect(bilingual(issues[1]!.detail!)).toEqual([
    'notes/01-large.md exceeds the per-file limit for reference sources. The file listing shows 4194305 bytes. The limit is 4 MiB (4194304 bytes).',
    '「notes/01-large.md」超过单个引用来源处理上限。文件清单大小为 4194305 字节。上限为 4 MiB（4194304 字节）。',
  ]);
  expect(bilingual(issues[2]!.detail!)).toEqual([
    'Could not check notes/02-small.md. The estimated vault-wide reference source total is 67109889 bytes, above the limit of 64 MiB (67108864 bytes). Reference checks always cover the whole vault.',
    '无法检查「notes/02-small.md」。全库引用来源预计计入 67109889 字节，已超过 64 MiB（67108864 字节）的累计上限。引用检查始终覆盖全库。',
  ]);
  expect(() => mergePlan(state, ['copy.png'], 'keep.png')).toThrow(
    'Reference coverage is incomplete.',
  );
  expect(() => recyclePlan(state, ['copy.png'])).toThrow('Reference coverage is incomplete.');
});

it('uses actual UTF-8 length when the listing was exactly at the base limit', async () => {
  const vault = listedVault({ 'a.base': 'x'.repeat(262143) + 'é' }, { 'a.base': 262144 });
  const state = await snapshot(vault);
  expect(bilingual(state.coverageIssues[0]!.detail!)).toEqual([
    'a.base exceeds the per-file limit for reference sources. The UTF-8 size after reading is 262145 bytes. The limit is 256 KiB (262144 bytes).',
    '「a.base」超过单个引用来源处理上限。读取并编码后的大小为 262145 字节（UTF-8）。上限为 256 KiB（262144 字节）。',
  ]);
});

it('accepts exactly 64 MiB and rejects the corrected total two bytes above it', async () => {
  const vault = listedVault(
    { 'a.md': '', 'b.md': 'é', 'c.md': 'é' },
    { 'a.md': 67108862, 'b.md': 2, 'c.md': 0 },
  );
  const state = await snapshot(vault);
  expect(state.sources.map((s) => s.path)).toEqual(['b.md']);
  expect(bilingual(state.coverageIssues[1]!.detail!)).toEqual([
    'Could not check c.md. The accounted vault-wide reference source total is 67108866 bytes, above the limit of 64 MiB (67108864 bytes). Reference checks always cover the whole vault.',
    '无法检查「c.md」。全库引用来源已计入 67108866 字节，已超过 64 MiB（67108864 字节）的累计上限。引用检查始终覆盖全库。',
  ]);
});

it('reports the standalone size detail on cancellation', async () => {
  const vault = listedVault(
    { 'large.canvas': '', 'next.md': '' },
    { 'large.canvas': MAX_SOURCE + 1 },
  );
  const controller = new AbortController();
  await expect(
    scan(vault, digest, {
      settings: DEFAULT_SETTINGS,
      revision: 1,
      signal: controller.signal,
      progress: () => controller.abort(),
    }),
  ).rejects.toThrow(
    'large.canvas exceeds the per-file limit for reference sources. The file listing shows 4194305 bytes. The limit is 4 MiB (4194304 bytes).',
  );
});
