import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INVALID_SHA, INVALID_TAG } from '../src/release-notes';
import { runAction } from './fixtures/github';
import { ReleaseGitHub, type ReleaseState } from './fixtures/release-api';

const REPO = 'o/r';
const SHA = 'a'.repeat(40);
const NONE = { release: 'false' };
const ready = (version: string, tag = `v${version}`) => ({ release: 'true', version, tag });

async function unreleased(changelog: string, state: Partial<ReleaseState> = {}, inputs = {}, sha: string | undefined = SHA) {
	const root = mkdtempSync(path.join(tmpdir(), 'release-captain-unreleased-'));
	const output = path.join(root, 'output');
	writeFileSync(path.join(root, 'CHANGELOG.md'), changelog);
	writeFileSync(output, '');
	const run = await runAction({
		inputs: { check: 'unreleased-version', ...inputs },
		fetch: new ReleaseGitHub({ repository: REPO, authors: {}, ...state }).fetch,
		env: { GITHUB_WORKSPACE: root, GITHUB_REPOSITORY: REPO, GITHUB_SHA: sha, GITHUB_OUTPUT: output }
	});
	const rows = readFileSync(output, 'utf8').trim().split('\n').filter((row) => row !== '');
	return { ...run, outputs: Object.fromEntries(rows.map((row) => row.split('='))) };
}

describe('unreleased version', () => {
	it.each([
		['a dated heading', '# Changelog\n\n## 1.4.0 (2026-12-12)\n\n- A.\n\n## 1.3.0 (2026-12-01)\n\n- B.\n'],
		['a bracketed heading', '## [Unreleased]\n\n## [1.4.0] - 2026-12-12\n\n- A.\n\n## 1.3.0 (2026-12-01)\n\n- B.\n'],
		['CRLF line endings', '## 1.4.0 (2026-12-12)\r\n\r\n- A.\r\n']
	])('finds the newest version under %s', async (_label, changelog) => {
		expect((await unreleased(changelog, { tags: ['v1.3.0'] })).outputs).toEqual(ready('1.4.0'));
	});

	it('finds a prerelease', async () => {
		expect((await unreleased('## 2.0.0-rc.1 (2026-12-12)\n\n- A.\n')).outputs).toEqual(ready('2.0.0-rc.1'));
	});

	it('looks for the tag of its own prefix', async () => {
		const run = await unreleased('## 1.4.0 (2026-12-12)\n', { tags: ['v1.4.0'] }, { 'tag-prefix': 'pkg@' });
		expect(run.outputs).toEqual(ready('1.4.0', 'pkg@1.4.0'));
	});

	it('goes on with a tag on this commit, so a rerun of all jobs completes the release', async () => {
		const run = await unreleased('## 1.4.0 (2026-12-12)\n', { tags: ['v1.4.0'], status: { 'v1.4.0': 'identical' } });
		expect(run.outputs).toEqual(ready('1.4.0'));
	});

	it.each([
		['a tag on another commit', '## 1.4.0 (2026-12-12)\n', ['v1.4.0'], 'v1.4.0 already names another commit.'],
		['a changelog without a version', '# Changelog\n', [], 'CHANGELOG.md has no version section yet.']
	])('releases nothing for %s', async (_label, changelog, tags, reason) => {
		const run = await unreleased(changelog, { tags });
		expect([run.exitCode, run.outputs, run.lines]).toEqual([0, NONE, [reason]]);
	});

	it('fails when GitHub does not answer the tag lookup', async () => {
		const failures = [{ path: `/repos/${REPO}/git/ref/tags/`, status: 502 }];
		const run = await unreleased('## 1.4.0 (2026-12-12)\n', { failures });
		expect([run.exitCode, run.outputs]).toEqual([1, {}]);
	});

	it('fails without a commit and on a prefix that makes no tag', async () => {
		expect((await unreleased('## 1.4.0 (2026-12-12)\n', {}, {}, 'main')).errors).toEqual([INVALID_SHA]);
		expect((await unreleased('## 1.4.0 (2026-12-12)\n', {}, { 'tag-prefix': 'a b' })).errors).toEqual([INVALID_TAG]);
	});
});
