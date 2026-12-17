// pnpm capabilities          → regenerate docs/capabilities/ from the registry
// pnpm capabilities:check    → fail if the docs drifted from the registry (run by `pnpm lint`)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capabilities, DOMAINS } from '../src/capabilities.ts';
import { renderCatalog } from '../src/capability-docs.ts';

const dir = join(import.meta.dirname, '../../../docs/capabilities');
const check = process.argv.includes('--check');

mkdirSync(dir, { recursive: true });
const existing: Record<string, string> = {};
for (const f of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
  existing[f] = readFileSync(join(dir, f), 'utf8');
}

const { files, errors } = renderCatalog(capabilities, DOMAINS, existing);
const stray = Object.keys(existing).filter((f) => !(f in files));
for (const f of stray) errors.push(`docs/capabilities/${f} belongs to no domain`);
if (errors.length) {
  console.error(errors.map((e) => `capabilities: ${e}`).join('\n'));
  process.exit(1);
}

const changed = Object.entries(files).filter(([f, text]) => existing[f] !== text);
if (check) {
  if (changed.length) {
    console.error(
      `capabilities: docs out of date — run \`pnpm capabilities\`:\n${changed.map(([f]) => `  ${f}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log(`capabilities: ${capabilities.length} in code, docs in sync`);
} else {
  for (const [f, text] of changed) writeFileSync(join(dir, f), text);
  console.log(`capabilities: wrote ${changed.length} file(s)`);
}
