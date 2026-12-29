import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GitHub } from '../src/github';
import { actionDefaults } from './fixtures/github';

const FIXTURE = process.env.LIVE_FIXTURE ?? '';
const REPO = 'stickerdaniel/pr-guardrails';
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'release-captain-live-'));
const env = { ...process.env, GITHUB_REPOSITORY: REPO };

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

describe.runIf(FIXTURE !== '')('the GitHub API with the token of the job', () => {
	it.each(['auto', 'v1.1.0'])('composes the v1.2.0 notes of pr-guardrails with previous-tag %s', (previous) => {
		const workspace = path.resolve(FIXTURE);
		const notes = path.join(SCRATCH, `${previous}.md`);
		const inputs = {
			...actionDefaults(),
			check: 'release-notes',
			'release-version': '1.2.0',
			'release-tag': 'v1.2.0',
			'previous-tag': previous,
			'notes-file': notes
		};
		const sha = spawnSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
		const { status, stdout } = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../run/index.mjs')], {
			encoding: 'utf8',
			env: { ...env, GITHUB_WORKSPACE: workspace, GITHUB_SHA: sha, INPUT_INPUTS: JSON.stringify(inputs) }
		});

		expect(status, stdout).toBe(0);
		const body = readFileSync(notes, 'utf8');
		expect(body).toContain(`[#4](https://github.com/${REPO}/pull/4) by @stickerdaniel`);
		expect(body.split('\n').at(-2)).toBe(`**Full Changelog**: https://github.com/${REPO}/compare/v1.1.0...v1.2.0`);
	});

	it('finds merged pull requests by author', async () => {
		const merged = await new GitHub(env, fetch).mergedPullNumbers('stickerdaniel');

		expect(merged.incomplete).toBe(false);
		expect(merged.numbers).toContain(4);
	});
});
