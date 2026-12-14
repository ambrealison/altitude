// Fails if an en dash (U+2013) or em dash (U+2014) appears anywhere we write text.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const BANNED = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
const SCANNED = [
  'app/src',
  'app/index.html',
  'data',
  'config',
  'docs',
  'pipeline',
  'shared',
  'scripts',
  'e2e',
  'test',
  'README.md',
  'CLAUDE.md',
  '.github',
];
const TEXT = /\.(ts|tsx|js|mjs|json|ya?ml|md|html|css|svg|webmanifest|txt)$/;

function walk(path: string, out: string[]): void {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) {
      if (name === 'node_modules' || name === 'captures') continue;
      walk(join(path, name), out);
    }
  } else if (TEXT.test(path)) {
    out.push(path);
  }
}

describe('typography', () => {
  it('contains no en dash or em dash in app, data, config, docs or pipeline', () => {
    const files: string[] = [];
    for (const p of SCANNED) walk(join(ROOT, p), files);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (BANNED.test(line)) offenders.push(`${relative(ROOT, f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
