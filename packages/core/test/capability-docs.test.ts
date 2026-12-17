import { describe, expect, it } from 'vitest';
import { type Capability, capabilities, DOMAINS } from '../src/capabilities.ts';
import { renderCatalog } from '../src/capability-docs.ts';

const sample: Capability = {
  id: 'system.sample',
  domain: 'system',
  group: 'diagnostics',
  kind: 'read',
  purpose: 'Sample.',
  input: 'none',
  output: 'string',
  role: 'local-user',
  sideEffects: 'none',
  aiCallable: true,
  needsConfirmation: false,
  where: 'nowhere',
  verified: 'unit',
  status: 'built',
};

describe('renderCatalog', () => {
  it('emits INDEX plus one file per domain', () => {
    const { files, errors } = renderCatalog([sample], DOMAINS, {});
    expect(errors).toEqual([]);
    expect(Object.keys(files).sort()).toEqual(['INDEX.md', ...DOMAINS.map((d) => d.file)].sort());
    expect(files['00-system.md']).toContain('#### `system.sample`');
    expect(files['00-system.md']).toContain('kind: **read**');
    expect(files['INDEX.md']).toContain('`system.sample`');
  });

  it('preserves hand-written notes across regeneration', () => {
    const first = renderCatalog([sample], DOMAINS, {}).files;
    const edited = first['00-system.md']?.replace(
      '<!-- notes:system.sample -->\n_No notes yet._',
      '<!-- notes:system.sample -->\nCalled by the smoke test.\nTwo lines.',
    ) as string;
    const again = renderCatalog([{ ...sample, purpose: 'Changed.' }], DOMAINS, {
      ...first,
      '00-system.md': edited,
    });
    expect(again.errors).toEqual([]);
    expect(again.files['00-system.md']).toContain('Called by the smoke test.\nTwo lines.');
    expect(again.files['00-system.md']).toContain('purpose: Changed.');
  });

  it('is stable: rendering its own output changes nothing', () => {
    const first = renderCatalog([sample], DOMAINS, {}).files;
    expect(renderCatalog([sample], DOMAINS, first).files).toEqual(first);
  });

  it('fails on a docs entry whose capability left the code', () => {
    const first = renderCatalog([sample], DOMAINS, {}).files;
    const { errors } = renderCatalog([], DOMAINS, first);
    expect(errors).toContain('docs entry has no capability in code: system.sample');
  });

  it('fails on duplicate, malformed or mis-domained ids', () => {
    const { errors } = renderCatalog(
      [sample, sample, { ...sample, id: 'Bad' }, { ...sample, id: 'library.x' }],
      DOMAINS,
      {},
    );
    expect(errors).toContain('duplicate capability id: system.sample');
    expect(errors).toContain('capability id is not dotted lower-case: Bad');
    expect(errors).toContain('capability library.x must start with its domain "system."');
  });

  it('the real registry renders without errors', () => {
    expect(renderCatalog(capabilities, DOMAINS, {}).errors).toEqual([]);
  });
});
