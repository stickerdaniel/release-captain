import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { actionDefaults } from './fixtures/github';

const ACTION = path.resolve(import.meta.dirname, '../run');
const { runs }: { runs: { using: string; main: string } } = parse(readFileSync(path.join(ACTION, 'action.yml'), 'utf8'));

let workspace: string;

beforeEach(() => {
	workspace = mkdtempSync(path.join(tmpdir(), 'release-captain-bundle-'));
	mkdirSync(path.join(workspace, 'changelog.d'));
	writeFileSync(path.join(workspace, 'CHANGELOG.md'), '# Changelog\n\n## 1.2.0 (2026-12-12)\n\n### Features\n\n- One.\n');
});

afterEach(() => rmSync(workspace, { recursive: true, force: true }));

function start(version: string) {
	const inputs = { ...actionDefaults(), check: 'release-notes', 'release-version': version, 'notes-file': 'notes.md' };
	return spawnSync(process.execPath, [path.join(ACTION, runs.main)], {
		cwd: workspace,
		encoding: 'utf8',
		env: { PATH: process.env.PATH, GITHUB_WORKSPACE: workspace, INPUT_INPUTS: JSON.stringify(inputs), INPUT_TOKEN: '' }
	});
}

it('runs as GitHub starts it and writes the notes', () => {
	const { status, stdout, stderr } = start('1.2.0');

	expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
	expect(stdout).toBe('The 1.2.0 release notes passed and are in notes.md.\n');
	expect(readFileSync(path.join(workspace, 'notes.md'), 'utf8')).toBe('### Features\n\n- One.\n');
});

it('fails the step with an annotation', () => {
	const { status, stdout } = start('1.3.0');

	expect(status).toBe(1);
	expect(stdout).toBe('::error::CHANGELOG.md has 0 sections "## 1.3.0 (<date>)"; a release needs exactly one.\n');
});
