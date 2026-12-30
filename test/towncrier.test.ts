import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { REPOSITORY, runAction, virtualClock } from './fixtures/github';

const PROJECT = path.join(import.meta.dirname, 'fixtures/linkedin');
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'release-captain-towncrier-'));
const FRAGMENTS = {
	'912.fix.md': 'Read the units of strokes.\n',
	'9002.fix.md': 'Leave out `empty_images` and *others*.\n',
	'9001.feat.md': 'Keep an https://example.com link, a # and a 100% sign.\n',
	'9003.breaking.md': 'Drop the old name.\n'
};

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

function project(name: string): string {
	const root = path.join(SCRATCH, name);
	cpSync(PROJECT, root, { recursive: true });
	for (const [file, text] of Object.entries(FRAGMENTS)) writeFileSync(path.join(root, 'changelog.d', file), text);
	return root;
}

const changelog = (root: string) => readFileSync(path.join(root, 'docs/CHANGELOG.md'), 'utf8');

describe.runIf(process.env.TOWNCRIER === 'latest')('the newest towncrier', () => {
	it('folds a changelog into the same text', { timeout: 60_000 }, async () => {
		const theirs = project('theirs');
		const build = 'git init -q && git add -A && uvx towncrier@latest --version && uvx towncrier@latest build --yes --version 99.0.0 --date 2026-12-30';
		const { status, stdout, stderr } = spawnSync('bash', ['-c', build], { cwd: theirs, encoding: 'utf8' });
		expect(status, stdout + stderr).toBe(0);
		const ours = project('ours');
		const run = await runAction({
			inputs: { check: 'fold', 'release-version': '99.0.0', changelog: 'docs/CHANGELOG.md' },
			clock: virtualClock(Date.parse('2026-12-30T12:00:00Z')),
			env: { GITHUB_WORKSPACE: ours, GITHUB_REPOSITORY: REPOSITORY, INPUT_TOKEN: '' }
		});
		expect(run.errors).toEqual([]);
		expect(changelog(ours), stdout).toBe(changelog(theirs));
	});
});
