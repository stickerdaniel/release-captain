import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fold } from './fold';
import { checkFragments, isRelativePath, parseCategories, parseDirectory, parsePaths } from './fragment';
import {
	type Environment,
	type Clock,
	type Fetch,
	GitHub,
	CheckError,
	SYSTEM_CLOCK,
	errorCommand,
	eventPullRequestNumber,
	isRecord
} from './github';
import {
	COMPOSE_BUDGET_MS,
	INVALID_TAG,
	INVALID_TEMPLATE,
	NEEDS_RELEASE_TAG,
	composeRelease,
	changelogSections,
	installBlock,
	parseSha,
	parseTag,
	parseVersion,
	releaseNotes,
	tagPrefix
} from './release-notes';
import { commentOnRelease, freshReleaseUrl, parseProject, parseSkipAuthors } from './release-comment';
import { INVALID_BRANCH, nextVersion, releasePrBody, releaseTitle } from './release-pr';
import { isRenovate } from './title';

export const MODES = [
	'fragment',
	'release-notes',
	'next-version',
	'fold',
	'release-pr-body',
	'unreleased-version',
	'release-comment'
] as const;
export type Mode = (typeof MODES)[number];

export const INPUT_NAMES = [
	'check',
	'fragment-directory',
	'fragment-categories',
	'fragment-paths',
	'highlights',
	'release-version',
	'changelog',
	'notes-file',
	'release-tag',
	'previous-tag',
	'install-template',
	'notes-artifact',
	'first-version',
	'tag-prefix',
	'release-branch',
	'release-entries',
	'release-pinned',
	'project',
	'skip-authors',
	'dry-run'
] as const;
export type InputName = (typeof INPUT_NAMES)[number];
export type Inputs = Readonly<Record<InputName, string>>;

export const INVALID_INPUTS = 'The action inputs could not be read.';
export const UNKNOWN_INPUT = 'The action received an input it does not define.';
export const INVALID_HIGHLIGHTS = 'highlights must be a repository-relative file such as .github/release-highlights.md.';
export const INVALID_MODE = `check must be one of ${MODES.join(', ')}.`;
export const MISSING_WORKSPACE = 'This check needs GITHUB_WORKSPACE.';
export const INVALID_CHANGELOG = 'changelog must be a repository-relative file such as CHANGELOG.md.';
export const MISSING_NOTES_FILE = 'This check needs notes-file.';
export const MISSING_CHANGELOG = 'The changelog could not be read.';
export const MISSING_TEMPLATE = 'The release-notes check could not read install-template.';
export const INVALID_NOTES_ARTIFACT = 'notes-artifact must be an artifact name without surrounding whitespace.';
export const NEEDS_COMPOSED_NOTES = 'notes-artifact needs check: release-notes with a release-tag.';
export const INVALID_ENTRIES = 'release-entries must be the entries output of the next-version check.';
export const INVALID_DRY_RUN = 'dry-run must be true or false.';
export const UNEXPECTED_FAILURE = 'release-captain failed unexpectedly.';

export interface Runtime {
	env: Environment;
	fetch: Fetch;
	clock: Clock;
	print: (line: string) => void;
}

interface Outcome {
	errors: string[];
	notes: string[];
	outputs?: Readonly<Record<string, string>>;
	summary?: readonly string[];
}

const errors = (messages: string[], notes: string[] = []): Outcome => ({ errors: messages, notes });

function parseInputs(env: Environment): Inputs {
	let value: unknown;
	try {
		value = JSON.parse(env.INPUT_INPUTS ?? '');
	} catch {
		throw new CheckError(INVALID_INPUTS);
	}
	if (!isRecord(value)) throw new CheckError(INVALID_INPUTS);
	const known = new Set<string>(INPUT_NAMES);
	if (Object.keys(value).some((key) => !known.has(key))) throw new CheckError(UNKNOWN_INPUT);
	const read = (name: InputName): string => {
		const input = value[name];
		if (typeof input !== 'string') throw new CheckError(INVALID_INPUTS);
		return input;
	};
	return {
		check: read('check'),
		'fragment-directory': read('fragment-directory'),
		'fragment-categories': read('fragment-categories'),
		'fragment-paths': read('fragment-paths'),
		highlights: read('highlights'),
		'release-version': read('release-version'),
		changelog: read('changelog'),
		'notes-file': read('notes-file'),
		'release-tag': read('release-tag'),
		'previous-tag': read('previous-tag'),
		'install-template': read('install-template'),
		'notes-artifact': read('notes-artifact'),
		'first-version': read('first-version'),
		'tag-prefix': read('tag-prefix'),
		'release-branch': read('release-branch'),
		'release-entries': read('release-entries'),
		'release-pinned': read('release-pinned'),
		project: read('project'),
		'skip-authors': read('skip-authors'),
		'dry-run': read('dry-run')
	};
}

function parseMode(check: string): Mode {
	const mode = MODES.find((candidate) => candidate === check.trim());
	if (mode === undefined) throw new CheckError(INVALID_MODE);
	return mode;
}

async function fragment(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const directory = parseDirectory(inputs['fragment-directory']);
	const categories = parseCategories(inputs['fragment-categories']);
	const paths = parsePaths(inputs['fragment-paths']);
	const github = new GitHub(runtime.env, runtime.fetch);
	const pullRequest = await github.pullRequest(eventPullRequestNumber(runtime.env));
	const files = await github.changedFiles(pullRequest);
	const messages = await checkFragments({
		number: pullRequest.number,
		title: pullRequest.title,
		exempt: isRenovate(pullRequest.author),
		files,
		directory,
		paths,
		categories,
		read: (file) => github.fileText(file, pullRequest.headSha)
	});
	return errors(messages, messages.length === 0 ? ['Changelog fragments passed.'] : []);
}

function readOptional(file: string): string | undefined {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

interface Changelog {
	workspace: string;
	changelogPath: string;
	changelog: string;
}

function readChangelog(inputs: Inputs, env: Environment): Changelog {
	const changelogPath = inputs.changelog.trim();
	if (!isRelativePath(changelogPath)) throw new CheckError(INVALID_CHANGELOG);
	const workspace = env.GITHUB_WORKSPACE ?? '';
	if (workspace === '') throw new CheckError(MISSING_WORKSPACE);
	const changelog = readOptional(path.join(workspace, changelogPath));
	if (changelog === undefined) throw new CheckError(MISSING_CHANGELOG);
	return { workspace, changelogPath, changelog };
}

function pendingFragments(workspace: string, directory: string): string[] {
	let entries: string[];
	try {
		entries = readdirSync(path.join(workspace, directory));
	} catch {
		entries = [];
	}
	return entries.filter((name) => name !== 'README.md' && !name.startsWith('.')).sort();
}

function notesFileOf(inputs: Inputs): string {
	const notesFile = inputs['notes-file'].trim();
	if (notesFile === '') throw new CheckError(MISSING_NOTES_FILE);
	return notesFile;
}

function releaseBranch(inputs: Inputs): string {
	const branch = inputs['release-branch'].trim();
	if (!isRelativePath(branch)) throw new CheckError(INVALID_BRANCH);
	return branch;
}

async function next(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const { workspace, changelog } = readChangelog(inputs, runtime.env);
	const fragments = pendingFragments(workspace, parseDirectory(inputs['fragment-directory']));
	const found = nextVersion({
		changelog,
		fragments,
		categories: parseCategories(inputs['fragment-categories']),
		requested: inputs['release-version'],
		first: inputs['first-version'],
		openBody: await new GitHub(runtime.env, runtime.fetch).releasePullBody(releaseBranch(inputs))
	});
	if (found === undefined) {
		return { ...errors([], ['No changelog fragment is pending, so there is no release.']), outputs: { release: 'false' } };
	}
	const { version, pinned } = found;
	const title = releaseTitle(inputs['tag-prefix'].trim(), version);
	return {
		...errors([], [`${title}, ${pinned ? 'a version set by hand' : 'computed'} for ${fragments.length} fragment(s).`]),
		outputs: { release: 'true', version, pinned: String(pinned), entries: String(fragments.length) }
	};
}

function foldChangelog(inputs: Inputs, runtime: Runtime): Outcome {
	const { workspace, changelogPath, changelog } = readChangelog(inputs, runtime.env);
	const directory = path.join(workspace, parseDirectory(inputs['fragment-directory']));
	const names = pendingFragments(workspace, parseDirectory(inputs['fragment-directory']));
	if (names.length === 0) return errors([], ['The prepare command folded the changelog.']);
	const highlightsPath = inputs.highlights.trim();
	if (highlightsPath !== '' && !isRelativePath(highlightsPath)) throw new CheckError(INVALID_HIGHLIGHTS);
	const highlights = highlightsPath === '' ? undefined : readOptional(path.join(workspace, highlightsPath));
	const folded = fold({
		changelog,
		changelogPath,
		version: parseVersion(inputs['release-version']),
		date: new Date(runtime.clock.now()).toISOString().slice(0, 10),
		repository: runtime.env.GITHUB_REPOSITORY ?? '',
		highlights: highlights?.trim() ?? '',
		fragments: names.map((name) => ({ name, text: readFileSync(path.join(directory, name), 'utf8') }))
	});
	writeFileSync(path.join(workspace, changelogPath), folded);
	for (const name of names) rmSync(path.join(directory, name));
	if (highlights !== undefined) rmSync(path.join(workspace, highlightsPath));
	return errors([], [`${changelogPath} has ${names.length} new changelog fragment(s).`]);
}

function releasePr(inputs: Inputs, runtime: Runtime): Outcome {
	const { env } = runtime;
	const { workspace, changelogPath, changelog } = readChangelog(inputs, env);
	const notesFile = notesFileOf(inputs);
	const entries = inputs['release-entries'].trim();
	if (!/^[1-9]\d*$/u.test(entries)) throw new CheckError(INVALID_ENTRIES);
	const body = releasePrBody({
		changelog,
		changelogPath,
		version: inputs['release-version'],
		tagPrefix: inputs['tag-prefix'].trim(),
		entries: Number(entries),
		pinned: inputs['release-pinned'].trim() === 'true',
		repository: env.GITHUB_REPOSITORY ?? '',
		base: env.GITHUB_BASE_REF || (env.GITHUB_REF_NAME ?? ''),
		branch: releaseBranch(inputs)
	});
	writeFileSync(path.resolve(workspace, notesFile), body);
	return errors([], [`The release PR body is in ${notesFile}.`]);
}

async function unreleased(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const { env } = runtime;
	const { changelogPath, changelog } = readChangelog(inputs, env);
	const skip = (reason: string): Outcome => ({ ...errors([], [reason]), outputs: { release: 'false' }, summary: [reason] });
	const version = changelogSections(changelog)[0]?.version;
	if (version === undefined) return skip(`${changelogPath} has no version section yet.`);
	const tag = parseTag(`${inputs['tag-prefix'].trim()}${version}`);
	const sha = parseSha(env.GITHUB_SHA);
	const github = new GitHub(env, runtime.fetch);
	if ((await github.tagExists(tag)) && (await github.compareStatus(tag, sha)) !== 'identical') {
		return skip(`${tag} already names another commit.`);
	}
	return { ...errors([], [`${tag} is ready to be released from ${sha}.`]), outputs: { release: 'true', version, tag } };
}

async function releaseComment(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const { env, clock } = runtime;
	const version = parseVersion(inputs['release-version']);
	const tag = parseTag(inputs['release-tag']);
	if (tag !== inputs['release-tag']) throw new CheckError(INVALID_TAG);
	tagPrefix(tag, version);
	const changelogPath = inputs.changelog.trim();
	if (!isRelativePath(changelogPath)) throw new CheckError(INVALID_CHANGELOG);
	const dryRun = inputs['dry-run'].trim();
	if (dryRun !== 'true' && dryRun !== 'false') throw new CheckError(INVALID_DRY_RUN);
	const github = new GitHub(env, runtime.fetch);
	const request = {
		tag,
		project: parseProject(inputs.project),
		skipAuthors: parseSkipAuthors(inputs['skip-authors'], github.repository.split('/')[0] ?? ''),
		dryRun: dryRun === 'true'
	};
	const url = await freshReleaseUrl(github, tag, clock.now());
	const changelog = await github.fileText(changelogPath, encodeURIComponent(`refs/tags/${tag}`));
	const sections = changelogSections(changelog ?? '').filter((section) => section.version === version);
	const [section] = sections;
	if (section === undefined || sections.length !== 1) {
		throw new CheckError(`${changelogPath} at ${tag} has ${sections.length} sections for ${version}; the comments need exactly one.`);
	}
	const result = await commentOnRelease(github, clock, section.rows, url, request);
	const notes = result.decisions.length === 0 ? [`The ${tag} section credits no pull request.`] : result.decisions;
	return { ...errors(result.errors, notes), summary: notes };
}

async function release(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const version = parseVersion(inputs['release-version']);
	const directory = parseDirectory(inputs['fragment-directory']);
	const notesFile = notesFileOf(inputs);
	const releaseTag = inputs['release-tag'].trim();
	const previousTag = inputs['previous-tag'].trim();
	const templatePath = inputs['install-template'].trim();
	if (releaseTag === '' && (previousTag !== '' || templatePath !== '')) throw new CheckError(NEEDS_RELEASE_TAG);
	if (templatePath !== '' && !isRelativePath(templatePath)) throw new CheckError(INVALID_TEMPLATE);
	const { workspace, changelogPath, changelog } = readChangelog(inputs, runtime.env);
	const pending = pendingFragments(workspace, directory);
	const result = releaseNotes({ version, changelog, changelogPath, directory, pending });
	if (!result.valid) return errors(result.errors);
	const passed = `The ${version} release notes passed and are in ${notesFile}.`;
	if (releaseTag === '') {
		writeFileSync(path.resolve(workspace, notesFile), result.notes);
		return errors([], [passed]);
	}
	const template = templatePath === '' ? undefined : readOptional(path.join(workspace, templatePath));
	if (templatePath !== '' && template === undefined) throw new CheckError(MISSING_TEMPLATE);
	const github = new GitHub(runtime.env, runtime.fetch, { clock: runtime.clock, budgetMs: COMPOSE_BUDGET_MS });
	const composed = await composeRelease(github, {
		section: result.notes,
		changelog,
		changelogPath,
		version,
		releaseTag,
		previousTag,
		sha: runtime.env.GITHUB_SHA,
		install: template === undefined ? undefined : installBlock(template, version)
	});
	github.requireTimeLeft();
	writeFileSync(path.resolve(workspace, notesFile), composed.body);
	return errors([], [...composed.notes, passed]);
}

async function outcome(runtime: Runtime): Promise<Outcome> {
	const inputs = parseInputs(runtime.env);
	const mode = parseMode(inputs.check);
	const artifact = inputs['notes-artifact'];
	if (artifact !== '') {
		if (artifact.trim() !== artifact) throw new CheckError(INVALID_NOTES_ARTIFACT);
		if (mode !== 'release-notes' || inputs['release-tag'].trim() === '') throw new CheckError(NEEDS_COMPOSED_NOTES);
	}
	switch (mode) {
		case 'fragment':
			return fragment(inputs, runtime);
		case 'release-notes':
			return release(inputs, runtime);
		case 'next-version':
			return next(inputs, runtime);
		case 'fold':
			return foldChangelog(inputs, runtime);
		case 'release-pr-body':
			return releasePr(inputs, runtime);
		case 'unreleased-version':
			return unreleased(inputs, runtime);
		case 'release-comment':
			return releaseComment(inputs, runtime);
	}
}

export async function run(runtime: Runtime): Promise<number> {
	let result: Outcome;
	try {
		result = await outcome(runtime);
	} catch (error) {
		result = errors([error instanceof CheckError ? error.message : UNEXPECTED_FAILURE]);
	}
	for (const note of result.notes) runtime.print(note);
	const outputFile = runtime.env.GITHUB_OUTPUT ?? '';
	if (outputFile !== '') {
		for (const [name, value] of Object.entries(result.outputs ?? {})) appendFileSync(outputFile, `${name}=${value}\n`);
	}
	const summaryFile = runtime.env.GITHUB_STEP_SUMMARY ?? '';
	if (summaryFile !== '' && result.summary !== undefined) {
		appendFileSync(summaryFile, `${result.summary.map((row) => `- ${row}`).join('\n')}\n`);
	}
	for (const message of result.errors) runtime.print(errorCommand(message));
	return result.errors.length === 0 ? 0 : 1;
}
