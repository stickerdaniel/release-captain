import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { MISSING_TOKEN } from '../src/github';
import { MODES } from '../src/main';
import type { GitObject, StubState } from './fixtures/gh-stub';
import { runAction } from './fixtures/github';

interface Step {
	id?: string;
	name?: string;
	run?: string;
	uses?: string;
	if?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
}

interface Job {
	if?: string;
	needs?: string | string[];
	uses?: string;
	with?: Record<string, unknown>;
	outputs?: Record<string, string>;
	permissions?: Record<string, string>;
	steps?: Step[];
}

const ROOT = path.resolve(import.meta.dirname, '..');
const STUB = path.join(import.meta.dirname, 'fixtures/gh-stub.ts');
const read = <T>(file: string): T => parseYaml(readFileSync(path.join(ROOT, file), 'utf8')) as T;
const workflow = read<{ concurrency: Record<string, unknown>; jobs: { release: { steps: Step[] } } }>('.github/workflows/github-release.yml');
const action = read<{ outputs: Record<string, { value: string }>; runs: { steps: Step[] } }>('action.yml');
const plainRelease = read<{ jobs: { notes: Job & { steps: Step[] }; 'github-release': Job; thanks: Job } }>('.github/workflows/release.yml');

const thanks = read<{
	on: { workflow_call: { inputs: Record<string, unknown> } };
	concurrency: Record<string, unknown>;
	jobs: { thanks: Job };
}>('.github/workflows/thanks.yml');
const releasePr = read<{ jobs: { prepare: Job; update: Job } }>('.github/workflows/release-pr.yml');

function script(steps: Step[], find: (step: Step) => boolean): string {
	const run = steps.find(find)?.run;
	if (run === undefined) throw new Error('A step is missing.');
	return run;
}

const STAGE = script(action.runs.steps, (step) => step.id === 'witness-stage');
const RECORD = script(action.runs.steps, (step) => step.id === 'witness');
const CHECK = script(workflow.jobs.release.steps, (step) => step.name === 'Check the inputs');
const CREATE = script(workflow.jobs.release.steps, (step) => step.name === 'Create the tag and the release');

const REPO = 'o/r';
const TAG = 'pkg@1.2.0';
const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOTES = '## Features\n\n- Ship a rule ([#1](https://github.com/o/r/pull/1)) by @someone\n';
const commit = (sha: string): GitObject => ({ type: 'commit', sha });

interface Witness {
	artifactId: string;
	sha256: string;
	summary: string;
}

type Layout = Record<string, string | { symlinkTo: string }>;

interface Options {
	layout?: (bytes: Buffer) => Layout;
	files?: Layout;
	filesArtifactId?: string;
	mode?: string;
	latest?: string;
	prerelease?: string;
	tag?: string;
	commit?: string;
}

let root: string;
let store: Map<string, Buffer>;
let downloads: string[];
let nextId: number;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'release-captain-release-'));
	mkdirSync(path.join(root, 'bin'));
	writeFileSync(path.join(root, 'bin/gh'), `#!/usr/bin/env bash\nexec node ${JSON.stringify(STUB)} "$@"\n`);
	chmodSync(path.join(root, 'bin/gh'), 0o755);
	save({ repository: REPO, refs: {}, tagObjects: {}, releases: [], log: [], faults: {}, reads: 0 });
	store = new Map();
	downloads = [];
	nextId = 1000;
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const stateFile = () => path.join(root, 'state.json');
const state = (): StubState => JSON.parse(readFileSync(stateFile(), 'utf8'));
function save(next: StubState) {
	writeFileSync(stateFile(), JSON.stringify(next));
}
function edit(change: (current: StubState) => void) {
	const current = state();
	change(current);
	save(current);
}

function bash(source: string, environment: Record<string, string>) {
	const file = path.join(root, 'step.sh');
	writeFileSync(file, source);
	return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], {
		cwd: root,
		encoding: 'utf8',
		env: {
			PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
			GH_STATE: stateFile(),
			...environment
		}
	});
}

// One producer attempt of the action: stage, upload with overwrite, record.
function produce(notes: string, attempt: number): Witness {
	const temp = path.join(root, `producer-${attempt}`);
	mkdirSync(temp);
	writeFileSync(path.join(temp, 'composed.md'), notes);
	const output = path.join(temp, 'output');
	const staged = bash(STAGE, { RUNNER_TEMP: temp, GITHUB_WORKSPACE: temp, NOTES_FILE: 'composed.md', GITHUB_OUTPUT: output });
	expect(staged.status, staged.stderr).toBe(0);
	const file = /^file=(.+)$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
	expect(path.basename(file)).toBe('notes.md');
	store.clear();
	const artifactId = String(nextId++);
	store.set(artifactId, readFileSync(file));
	const summary = path.join(temp, 'summary');
	const recorded = bash(RECORD, {
		FILE: file,
		ARTIFACT_ID: artifactId,
		GITHUB_OUTPUT: output,
		GITHUB_STEP_SUMMARY: summary,
		GITHUB_RUN_ATTEMPT: String(attempt)
	});
	expect(recorded.status, recorded.stderr).toBe(0);
	const sha256 = /^sha256=([0-9a-f]{64})$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
	return { artifactId, sha256, summary: readFileSync(summary, 'utf8') };
}

// One run of the release job. The download writes nothing for an unknown id.
function release(witness: Pick<Witness, 'artifactId' | 'sha256'>, options: Options = {}) {
	const temp = mkdtempSync(path.join(root, 'release-'));
	const environment = {
		RUNNER_TEMP: temp,
		GITHUB_STEP_SUMMARY: path.join(temp, 'summary'),
		GH_REPO: REPO,
		TAG: options.tag ?? TAG,
		COMMIT: options.commit ?? COMMIT,
		MODE: options.mode ?? 'create',
		NOTES_ARTIFACT_ID: witness.artifactId,
		NOTES_SHA256: witness.sha256,
		FILES_ARTIFACT_ID: options.filesArtifactId ?? (options.files === undefined ? '' : '2000'),
		LATEST: options.latest ?? 'auto',
		PRERELEASE: options.prerelease ?? 'false'
	};
	const checked = bash(CHECK, environment);
	if (checked.status !== 0) return checked;
	downloads.push(witness.artifactId);
	const bytes = store.get(witness.artifactId);
	const notes = bytes === undefined ? {} : (options.layout?.(bytes) ?? { 'notes.md': bytes.toString('utf8') });
	unpack(temp, 'notes', notes);
	if (options.files !== undefined) unpack(temp, 'files', options.files);
	return bash(CREATE, environment);
}

function unpack(temp: string, folder: string, layout: Layout) {
	mkdirSync(path.join(temp, folder));
	for (const [name, content] of Object.entries(layout)) {
		const target = path.join(temp, folder, name);
		mkdirSync(path.dirname(target), { recursive: true });
		if (typeof content === 'string') writeFileSync(target, content);
		else symlinkSync(path.join(temp, content.symlinkTo), target);
	}
}

const releases = () => state().releases;
const creates = () => state().log.filter((call) => call.startsWith('release create'));
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('release notes witness', () => {
	it('records the staged notes.md, its digest and the run attempt', () => {
		const witness = produce(NOTES, 1);

		expect(witness.sha256).toBe(sha256(NOTES));
		expect(witness.summary).toBe(`Release notes: artifact ${witness.artifactId}, sha256 ${witness.sha256}, run attempt 1\n`);
	});
});

describe('create mode', () => {
	it('creates the tag at the commit and the release from the notes byte for byte', () => {
		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		expect(releases()).toEqual([{ tag_name: TAG, draft: false, body: NOTES, prerelease: false }]);
		expect(creates()).toHaveLength(1);
		expect(creates()[0]?.startsWith(`release create ${TAG} --verify-tag --title ${TAG} --notes-file `), creates()[0]).toBe(true);
		expect(creates()[0]?.endsWith('/notes/notes.md --prerelease=false'), creates()[0]).toBe(true);
	});

	it('passes latest and prerelease through', () => {
		const result = release(produce(NOTES, 1), { latest: 'false', prerelease: 'true' });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()[0]).toMatchObject({ prerelease: true, latest: 'false' });
	});

	it('publishes the notes of a producer retry under its new id and digest', () => {
		const first = produce(NOTES, 1);
		const retried = produce(`${NOTES}\n**New contributors 🎉** @someone\n`, 2);

		const result = release(retried);

		expect(retried.artifactId).not.toBe(first.artifactId);
		expect(retried.sha256).not.toBe(first.sha256);
		expect(retried.summary).toContain('run attempt 2');
		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()[0]?.body).toBe(`${NOTES}\n**New contributors 🎉** @someone\n`);
	});

	it('converges on a release-job-only retry after the tag was created and the release failed', () => {
		const witness = produce(NOTES, 1);
		edit((current) => {
			current.faults.releaseCreateFails = true;
		});
		expect(release(witness).status).not.toBe(0);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		edit((current) => {
			delete current.faults.releaseCreateFails;
		});

		const retry = release(witness);
		const again = release(witness);

		expect(retry.status, retry.stdout + retry.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
		expect(releases()[0]?.body).toBe(NOTES);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		expect(again.status).toBe(0);
		expect(again.stdout).toContain(`${TAG} already has a release`);
		expect(creates()).toHaveLength(2);
	});

	it('uses a tag that already names the commit', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(state().log.some((call) => call.includes('-X POST'))).toBe(false);
		expect(releases()).toHaveLength(1);
	});

	it('peels an annotated tag to its commit', () => {
		edit((current) => {
			current.refs[TAG] = { type: 'tag', sha: 'c'.repeat(40) };
			current.tagObjects['c'.repeat(40)] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it('refuses a tag that names another commit and creates nothing', () => {
		edit((current) => {
			current.refs[TAG] = commit(OTHER);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::The tag ${TAG} names ${OTHER}, not ${COMMIT}.`);
		expect(releases()).toEqual([]);
	});

	it('refuses an annotated tag that peels to another commit', () => {
		edit((current) => {
			current.refs[TAG] = { type: 'tag', sha: 'c'.repeat(40) };
			current.tagObjects['c'.repeat(40)] = commit(OTHER);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(releases()).toEqual([]);
	});

	it('fails on a tag lookup error other than 404', () => {
		edit((current) => {
			current.faults.refReadStatus = 502;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::Reading the tag ${TAG} failed.`);
		expect(state().log.some((call) => call.includes('-X POST'))).toBe(false);
	});

	it.each([409, 422])('accepts a conflicting create %i only when the tag names the commit', (status) => {
		edit((current) => {
			current.faults.createStatus = status;
			current.faults.createLeaves = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it.each([
		[409, commit(OTHER)],
		[422, commit(OTHER)],
		[409, undefined],
		[422, undefined]
	])('fails a conflicting create %i that leaves %o', (status, leaves) => {
		edit((current) => {
			current.faults.createStatus = status;
			if (leaves !== undefined) current.faults.createLeaves = leaves;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('after a conflicting create');
		expect(releases()).toEqual([]);
	});

	it('fails any other create status', () => {
		edit((current) => {
			current.faults.createStatus = 500;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::Creating the tag ${TAG} failed.`);
		expect(releases()).toEqual([]);
	});

	it('fails when the tag moves before the release', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
			current.faults.moveTagAfterReads = { reads: 1, to: commit(OTHER) };
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('before the release');
		expect(creates()).toEqual([]);
	});

	it.each([
		['moves', commit(OTHER)],
		['disappears', null]
	])('fails when the tag %s during the release', (_, to) => {
		edit((current) => {
			current.faults.moveTagOnRelease = to;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('after the release');
	});

	it('fails when the stored release body differs from the notes', () => {
		edit((current) => {
			current.faults.storedBody = NOTES.trimEnd();
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('body differs from the recorded notes');
		expect(result.stdout).not.toContain('Released');
	});
});

describe('verify mode', () => {
	it('releases an existing tag at the commit', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1), { mode: 'verify' });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it('never creates an absent tag', () => {
		const result = release(produce(NOTES, 1), { mode: 'verify' });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('verify mode never creates it');
		expect(state().refs).toEqual({});
		expect(releases()).toEqual([]);
	});
});

describe('existing releases', () => {
	beforeEach(() =>
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		})
	);

	it('keeps a release with other notes and warns with both digests', () => {
		const witness = produce(NOTES, 1);
		const other = '## Features\n\n- Different published notes.\n';
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: false, body: other }];
		});

		const result = release(witness);

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toEqual([{ tag_name: TAG, draft: false, body: other }]);
		expect(result.stdout).toContain(
			`::warning::The ${TAG} release body has sha256 ${sha256(other)}, the notes of this run ${witness.sha256}.`
		);
		expect(creates()).toEqual([]);
	});

	it('accepts a release with the same notes without a warning', () => {
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: false, body: NOTES }];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).not.toContain('::warning::');
		expect(creates()).toEqual([]);
	});

	it('finds a release past the first page', () => {
		edit((current) => {
			current.releases = [
				...Array.from({ length: 30 }, (_, index) => ({ tag_name: `pkg@1.0.${index}`, draft: false, body: '' })),
				{ tag_name: TAG, draft: false, body: NOTES }
			];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).toContain(`${TAG} already has a release`);
		expect(creates()).toEqual([]);
	});

	it('leaves a draft release alone and fails', () => {
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: true, body: NOTES }];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::A draft release for ${TAG} exists.`);
		expect(releases()).toEqual([{ tag_name: TAG, draft: true, body: NOTES }]);
		expect(creates()).toEqual([]);
	});

	it('fails when the release list fails', () => {
		edit((current) => {
			current.faults.listStatus = 502;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('::error::Listing the releases failed.');
		expect(creates()).toEqual([]);
	});
});

describe('files', () => {
	const files = { 'pkg-1.2.0.tgz': 'one', 'SHA256SUMS': 'two', 'pkg_1.2.0+linux.deb': 'three' };
	const attached = (layout: Record<string, string>) => Object.entries(layout).map(([name, text]) => ({ name, digest: `sha256:${sha256(text)}` }));

	it('attaches every file of the artifact', () => {
		const result = release(produce(NOTES, 1), { files });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
		expect(releases()[0]).toMatchObject({ draft: false, body: NOTES });
		expect(releases()[0]?.assets).toHaveLength(3);
		expect(releases()[0]?.assets).toEqual(expect.arrayContaining(attached(files)));
	});

	it.each<[string, Layout]>([
		['no file', {}],
		['a folder', { 'dist/pkg.tgz': 'one' }],
		['a hidden file', { 'pkg.tgz': 'one', '.env': 'x' }],
		['a symlink', { '../real.tgz': 'one', 'pkg.tgz': { symlinkTo: 'real.tgz' } }],
		['a name with a label', { 'pkg.tgz#Package': 'one' }],
		['a name with a pattern', { 'pkg-*.tgz': 'one' }],
		['a name with a space', { 'my pkg.tgz': 'one' }]
	])('refuses an artifact with %s before the tag', (_, layout) => {
		const result = release(produce(NOTES, 1), { files: layout });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('::error::The files artifact');
		expect(state().log).toEqual([]);
	});

	it('publishes the draft after the upload, with the latest badge', () => {
		const result = release(produce(NOTES, 1), { files, latest: 'false' });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(state().log.filter((call) => /^release (?:create|edit)/u.test(call))).toEqual([
			expect.stringMatching(/ --draft .*SHA256SUMS/u),
			`release edit ${TAG} --draft=false --latest=false`
		]);
		expect(releases()[0]).toMatchObject({ draft: false, latest: 'false' });
	});

	it.each<[string, StubState['faults']]>([
		['a file is stored with other bytes', { storedFile: 'half' }],
		['an upload fails', { uploadFails: true }],
		['the publication fails', { releaseEditFails: 'before' }],
		['the tag moves', { moveTagOnRelease: commit(OTHER) }]
	])('publishes nothing and leaves no draft when %s', (_, faults) => {
		edit((current) => {
			current.faults = faults;
		});

		const result = release(produce(NOTES, 1), { files });

		expect(result.status).not.toBe(0);
		expect(creates()).toHaveLength(1);
		expect(releases()).toEqual([]);
	});

	it('publishes on a rerun after the draft of the first run stayed', () => {
		const witness = produce(NOTES, 1);
		edit((current) => {
			current.faults = { uploadFails: true, releaseDeleteFails: true };
		});
		const first = release(witness, { files });
		const left = releases();
		edit((current) => {
			current.faults = {};
		});

		const again = release(witness, { files });

		expect(first.status).not.toBe(0);
		expect(left).toMatchObject([{ tag_name: TAG, draft: true }]);
		expect(again.status, again.stdout + again.stderr).toBe(0);
		expect(releases()).toMatchObject([{ tag_name: TAG, draft: false, assets: expect.arrayContaining(attached(files)) }]);
	});

	it('leaves a draft with other notes alone and fails', () => {
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: true, body: 'By hand' }];
		});

		const result = release(produce(NOTES, 1), { files });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::A draft release for ${TAG} exists.`);
		expect(releases()).toMatchObject([{ tag_name: TAG, draft: true, body: 'By hand' }]);
		expect(creates()).toEqual([]);
	});

	it('keeps a release that GitHub published with an error', () => {
		const witness = produce(NOTES, 1);
		edit((current) => {
			current.faults.releaseEditFails = 'after';
		});

		const first = release(witness, { files });
		const again = release(witness, { files });

		expect(first.status).not.toBe(0);
		expect(releases()).toMatchObject([{ tag_name: TAG, draft: false }]);
		expect(again.status, again.stdout + again.stderr).toBe(0);
		expect(creates()).toHaveLength(1);
	});

	it.each([
		['passes on a published release with the same files', files, 0],
		['fails on a published release with other bytes', { ...files, SHA256SUMS: 'other' }, 1],
		['fails on a published release with a file less', { SHA256SUMS: 'two' }, 1]
	])('%s', (_, published, status) => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
			current.releases = [{ tag_name: TAG, draft: false, body: NOTES, assets: attached(published) }];
		});

		const result = release(produce(NOTES, 1), { files });

		expect(result.status, result.stdout + result.stderr).toBe(status);
		expect(result.stdout.includes(`::error::The files of the published ${TAG} release differ`)).toBe(status === 1);
		expect(creates()).toEqual([]);
		expect(releases()).toHaveLength(1);
	});
});

describe('inputs and transport', () => {
	it.each([
		['an empty artifact id', { artifactId: '' }],
		['two artifact ids', { artifactId: '1000,1001' }],
		['an empty digest', { sha256: '' }],
		['a short digest', { sha256: 'abc' }]
	])('fails before the download on %s', (_, change) => {
		const result = release({ ...produce(NOTES, 1), ...change });

		expect(result.status).not.toBe(0);
		expect(downloads).toEqual([]);
		expect(state().log).toEqual([]);
	});

	it.each([
		['a short commit', { commit: 'abc' }],
		['a tag with ..', { tag: 'v1..2' }],
		['an unknown mode', { mode: 'replace' }],
		['two file artifact ids', { filesArtifactId: '2000,2001' }],
		['an unknown latest', { latest: 'yes' }],
		['a latest prerelease', { latest: 'true', prerelease: 'true' }]
	])('fails before the download on %s', (_, options) => {
		const result = release(produce(NOTES, 1), options);

		expect(result.status).not.toBe(0);
		expect(downloads).toEqual([]);
	});

	it('fails on a missing artifact', () => {
		const result = release({ ...produce(NOTES, 1), artifactId: '999' });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('exactly one regular file');
		expect(state().log).toEqual([]);
	});

	it.each<[string, (bytes: Buffer) => Layout]>([
		['an extra file', (bytes) => ({ 'notes.md': bytes.toString('utf8'), 'other.md': 'x' })],
		['a hidden file', (bytes) => ({ 'notes.md': bytes.toString('utf8'), '.extra': 'x' })],
		['a sole symlink to the right bytes', (bytes) => ({ '../real.md': bytes.toString('utf8'), 'notes.md': { symlinkTo: 'real.md' } })]
	])('fails on an artifact with %s', (_, layout) => {
		const result = release(produce(NOTES, 1), { layout });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('exactly one regular file');
		expect(state().log).toEqual([]);
	});

	it('fails on a digest mismatch and touches nothing', () => {
		const witness = produce(NOTES, 1);
		store.set(witness.artifactId, Buffer.from(`${NOTES}tampered\n`));

		const result = release(witness);

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('is not the release notes the producer recorded');
		expect(state().log).toEqual([]);
	});
});

describe('wiring', () => {
	it('checks the inputs, then downloads exactly the two artifact ids, then releases', () => {
		const [check, notes, files, create, ...rest] = workflow.jobs.release.steps;
		const download = { uses: 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333' };

		expect(check?.name).toBe('Check the inputs');
		expect(notes).toEqual({ ...download, with: { 'artifact-ids': '${{ inputs.notes-artifact-id }}', path: '${{ runner.temp }}/notes' } });
		expect(files).toEqual({
			...download,
			if: "inputs.files-artifact-id != ''",
			with: { 'artifact-ids': '${{ inputs.files-artifact-id }}', path: '${{ runner.temp }}/files' }
		});
		expect(create?.name).toBe('Create the tag and the release');
		expect(rest).toEqual([]);
	});

	it('hands the token to every check that asks GitHub', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'release-captain-token-'));
		writeFileSync(path.join(root, 'CHANGELOG.md'), '## 1.0.0 (2026-12-12)\n\n- One.\n');
		const inputs = {
			'release-version': '1.0.0',
			'release-tag': 'v1.0.0',
			'release-entries': '1',
			'notes-file': 'notes.md',
			project: 'pkg',
			'dry-run': 'true'
		};
		const needsToken = async (check: string, changed = {}) => {
			const env = { INPUT_TOKEN: '', GITHUB_WORKSPACE: root, GITHUB_REPOSITORY: REPO, GITHUB_SHA: COMMIT, GITHUB_REF_NAME: 'main' };
			return (await runAction({ inputs: { ...inputs, check, ...changed }, env })).errors.includes(MISSING_TOKEN);
		};
		const token = String(action.runs.steps.find((step) => step.id === 'check')?.with?.token);
		const always = new Set<string>(JSON.parse(/fromJSON\('([^']*)'\)/u.exec(token)?.[1] ?? '[]'));
		for (const mode of MODES) {
			expect(await needsToken(mode), mode).toBe(always.has(mode) || mode === 'release-notes');
		}
		expect(token).toContain("(inputs.check == 'release-notes' && inputs.release-tag != '')");
		expect(await needsToken('release-notes', { 'release-tag': '' })).toBe(false);
	});

	it('stages, uploads and records the witness only with a notes-artifact', () => {
		const witness = action.runs.steps.filter((step) => step.id?.startsWith('witness'));
		expect(witness.map((step) => step.id)).toEqual(['witness-stage', 'witness-upload', 'witness']);
		for (const step of witness) expect(step.if, step.id).toBe("inputs.notes-artifact != ''");
	});

	it('exposes the uploaded id and the recorded digest of the staged file', () => {
		const upload = action.runs.steps.find((step) => step.id === 'witness-upload');
		expect(upload?.with).toMatchObject({ path: '${{ steps.witness-stage.outputs.file }}', overwrite: true, 'retention-days': 90 });
		expect(action.runs.steps.find((step) => step.id === 'witness')?.run).toContain('sha256sum "$FILE"');
		expect(action.outputs['notes-artifact-id']?.value).toBe('${{ steps.witness-upload.outputs.artifact-id }}');
		expect(action.outputs['notes-sha256']?.value).toBe('${{ steps.witness.outputs.sha256 }}');
	});

	it.each([
		['refs/heads/main', 0],
		['refs/heads/topic', 1],
		['refs/tags/v1.0.0', 1]
	])('decides on a release from %s', (ref, status) => {
		const guard = plainRelease.jobs.notes.steps.find((step) => step.name === 'Require the default branch');
		expect(guard?.env).toEqual({ DEFAULT_REF: 'refs/heads/${{ github.event.repository.default_branch }}' });
		const run = spawnSync('bash', ['-e', '-c', guard?.run ?? ''], { env: { ...process.env, GITHUB_REF: ref, DEFAULT_REF: 'refs/heads/main' } });
		expect(run.status).toBe(status);
	});

	it('looks for the unreleased version of the package before it composes the notes', () => {
		const { steps } = plainRelease.jobs.notes;
		const version = steps.findIndex((step) => step.id === 'version');
		expect(steps[version]?.with).toEqual({
			check: 'unreleased-version',
			changelog: '${{ inputs.changelog }}',
			'tag-prefix': '${{ inputs.tag-prefix }}'
		});
		expect(steps[version + 1]).toMatchObject({ id: 'notes', if: "steps.version.outputs.release == 'true'" });
	});

	it('passes the notes witness and commit of release.yml to github-release.yml', () => {
		const { notes, 'github-release': job } = plainRelease.jobs;
		expect(notes.steps.find((step) => step.id === 'notes')?.with).toMatchObject({ 'notes-artifact': 'release-notes-${{ steps.version.outputs.version }}' });
		expect(notes.outputs).toMatchObject({
			'notes-artifact-id': '${{ steps.notes.outputs.notes-artifact-id }}',
			'notes-sha256': '${{ steps.notes.outputs.notes-sha256 }}'
		});
		expect(job).toMatchObject({
			needs: 'notes',
			if: "needs.notes.outputs.release == 'true'",
			permissions: { contents: 'write' },
			uses: './.github/workflows/github-release.yml',
			with: {
				tag: '${{ needs.notes.outputs.tag }}',
				commit: '${{ github.sha }}',
				mode: 'create',
				'notes-artifact-id': '${{ needs.notes.outputs.notes-artifact-id }}',
				'notes-sha256': '${{ needs.notes.outputs.notes-sha256 }}'
			}
		});
	});

	it('works on a tag in one run at a time', () => {
		expect(workflow.concurrency).toEqual({ group: 'github-release-${{ inputs.tag }}', 'cancel-in-progress': false, queue: 'max' });
	});

	it('hands every input of thanks.yml to the check, the dry run included', () => {
		const { on: triggers, concurrency, jobs } = thanks;
		const passed = Object.values(jobs.thanks.steps?.[0]?.with ?? {});
		for (const input of Object.keys(triggers.workflow_call.inputs)) expect(passed).toContain(`\${{ inputs.${input} }}`);
		expect(concurrency).toEqual({ group: 'thanks-${{ inputs.tag }}', 'cancel-in-progress': false, queue: 'max' });
	});

	it('gives write permissions only to the update job of release-pr.yml, which skips a dry run', () => {
		const { prepare, update } = releasePr.jobs;
		expect(prepare.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
		expect(update.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
		expect(update.if).toContain('!inputs.dry-run && ');
	});
});
