import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MISSING_YOUTUBE_KEY, parseArgs, run } from '../src/cli.ts';
import { ROOT } from '../src/config.ts';

describe('command line', () => {
  it('parses options', () => {
    expect(
      parseArgs([
        '--dry-run',
        '--no-llm',
        '--force',
        '--taille',
        '20',
        '--data-dir',
        '/tmp/x',
        '--heuristic',
        '',
      ]),
    ).toEqual({
      dryRun: true,
      noLlm: true,
      force: true,
      heuristic: true,
      taille: 20,
      dataDir: '/tmp/x',
    });
    expect(parseArgs(['--taille=15']).taille).toBe(15);
    expect(() => parseArgs(['--taille', '30'])).toThrow(/15 et 24/);
    expect(() => parseArgs(['--publish'])).toThrow(/inconnue/);
  });

  describe('without YOUTUBE_API_KEY', () => {
    let logs: string[];
    beforeEach(() => {
      logs = [];
      vi.stubEnv('YOUTUBE_API_KEY', '');
      vi.stubEnv('ANTHROPIC_API_KEY', '');
      vi.stubEnv('GITHUB_OUTPUT', '');
      vi.stubEnv('GITHUB_STEP_SUMMARY', '');
      vi.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(line);
      });
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it('fails with a clear French message and writes nothing in a dry run', async () => {
      const latest = readFileSync(join(ROOT, 'data', 'latest.json'), 'utf8');
      const status = readFileSync(join(ROOT, 'data', 'status.json'), 'utf8');
      const code = await run(['--dry-run', '--no-llm', '--data-dir', join(tmpdir(), 'altitude-absent')]);
      expect(code).toBe(1);
      expect(logs.join('\n')).toContain(MISSING_YOUTUBE_KEY);
      expect(logs.join('\n')).toContain('passage sans retours');
      expect(readFileSync(join(ROOT, 'data', 'latest.json'), 'utf8')).toBe(latest);
      expect(readFileSync(join(ROOT, 'data', 'status.json'), 'utf8')).toBe(status);
    });

    it('reads feedback from --data-dir without writing to it in a dry run', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'altitude-fb-'));
      cpSync(join(import.meta.dirname, 'fixtures', 'data-repo'), dir, { recursive: true });
      const gouts = readFileSync(join(dir, 'gouts.md'), 'utf8');
      const code = await run(['--dry-run', '--data-dir', dir]);
      expect(code).toBe(1);
      expect(logs.some((l) => l.startsWith('Retours : 0 événements'))).toBe(true);
      expect(readFileSync(join(dir, 'gouts.md'), 'utf8')).toBe(gouts);
    });
  });
});
