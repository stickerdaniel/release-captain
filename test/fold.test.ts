import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INVALID_HIGHLIGHTS } from '../src/main';
import { runAction, virtualClock } from './fixtures/github';

const REPO = 'octo/hello';
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'release-captain-fold-'));
const link = (number: number) => `([#${number}](https://github.com/${REPO}/pull/${number}))`;
const OLDER = '## 1.0.0 (2026-11-02)\n\n### Features\n\n- Older.\n';
const FRAGMENTS = {
	'912.fix.md': 'Read the units of strokes.\n',
	'1002.fix.md': 'Leave out empty images.\n',
	'1001.feat.md': 'Keep `a_b` and *c*\nas they are.\n',
	'7.breaking.md': 'Drop the old name.\n',
	'8.docs.md': 'Show the setup.\n'
};

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

async function fold(changelog: string, fragments: Record<string, string> = FRAGMENTS, highlights = '') {
	const root = mkdtempSync(path.join(SCRATCH, 'workspace-'));
	mkdirSync(path.join(root, 'changelog.d'));
	for (const [name, text] of Object.entries({ 'README.md': 'Text.\n', ...fragments })) {
		writeFileSync(path.join(root, 'changelog.d', name), text);
	}
	writeFileSync(path.join(root, 'CHANGELOG.md'), changelog);
	writeFileSync(path.join(root, 'highlights.md'), '\n- **Faster.** One image takes 20 ms.\n\n');
	const run = await runAction({
		inputs: { check: 'fold', 'release-version': '1.1.0', highlights },
		clock: virtualClock(Date.parse('2026-12-30T23:59:59Z')),
		env: { GITHUB_WORKSPACE: root, GITHUB_REPOSITORY: REPO, INPUT_TOKEN: '' }
	});
	return {
		...run,
		changelog: readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'),
		left: readdirSync(path.join(root, 'changelog.d')),
		root: readdirSync(root)
	};
}

const SECTION = [
	'## 1.1.0 (2026-12-30)\n',
	`### Breaking Changes\n\n- Drop the old name. ${link(7)}\n`,
	`### Features\n\n- Keep \`a_b\` and *c* as they are. ${link(1001)}\n`,
	`### Bug Fixes\n\n- Read the units of strokes. ${link(912)}\n- Leave out empty images. ${link(1002)}\n`,
	`### Documentation\n\n- Show the setup. ${link(8)}\n`
].join('\n');

describe('fold', () => {
	it.each([
		['above the newest release', `# Changelog\n\nAll releases.\n\n${OLDER}`, `# Changelog\n\nAll releases.\n\n${SECTION}\n\n${OLDER}`],
		['below the text of a new changelog', '# Changelog\n', `# Changelog\n\n${SECTION}`]
	])('adds the release %s and deletes the fragments', async (_label, before, after) => {
		const run = await fold(before);
		expect(run.errors).toEqual([]);
		expect(run.changelog).toBe(after);
		expect(run.left).toEqual(['README.md']);
	});

	it('puts the highlights above the entries and deletes their file', async () => {
		const run = await fold(`# Changelog\n\n${OLDER}`, { '7.fix.md': 'One.\n' }, 'highlights.md');
		expect(run.changelog).toBe(
			`# Changelog\n\n## 1.1.0 (2026-12-30)\n\n### Highlights\n\n- **Faster.** One image takes 20 ms.\n\n### Bug Fixes\n\n- One. ${link(7)}\n\n\n${OLDER}`
		);
		expect(run.root).toEqual(['CHANGELOG.md', 'changelog.d']);
	});

	it.each(['', 'missing.md'])('takes no highlights from %j', async (highlights) => {
		const run = await fold(`# Changelog\n\n${OLDER}`, FRAGMENTS, highlights);
		expect(run.changelog).toBe(`# Changelog\n\n${SECTION}\n\n${OLDER}`);
		expect(run.root).toEqual(['CHANGELOG.md', 'changelog.d', 'highlights.md']);
	});

	it('refuses highlights outside the repository', async () => {
		const run = await fold(`# Changelog\n\n${OLDER}`, FRAGMENTS, '../highlights.md');
		expect([run.errors, run.changelog]).toEqual([[INVALID_HIGHLIGHTS], `# Changelog\n\n${OLDER}`]);
	});

	it('keeps the changelog that the prepare command folded', async () => {
		const run = await fold(`# Changelog\n\n${OLDER}`, {});
		expect([run.exitCode, run.changelog]).toEqual([0, `# Changelog\n\n${OLDER}`]);
	});

	it.each([
		[
			'a type without a heading',
			`# Changelog\n\n${OLDER}`,
			{ '7.fix.md': 'One.\n', '8.perf.md': 'Two.\n' },
			'8.perf.md has no heading in the built-in changelog, which takes breaking, feat, fix, docs. Fold the changelog and delete its fragments in the prepare command.'
		],
		[
			'a fragment that the prepare command left',
			`# Changelog\n\n${OLDER.replace('1.0.0', '1.1.0')}`,
			{ '7.fix.md': 'One.\n' },
			'CHANGELOG.md already has a section for 1.1.0, and fragments are left. A prepare command that folds the changelog deletes every fragment.'
		]
	])('changes nothing on %s', async (_label, before, fragments, message) => {
		const run = await fold(before, fragments);
		expect(run.errors).toEqual([message]);
		expect(run.changelog).toBe(before);
		expect(run.left).toEqual([...Object.keys(fragments), 'README.md']);
	});
});
