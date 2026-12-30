import { FRAGMENT, HEADINGS, sentence } from './fragment';
import { CheckError, shown } from './github';
import { changelogSections } from './release-notes';

const SECTION = /^## /mu;

export interface FoldInput {
	changelog: string;
	changelogPath: string;
	version: string;
	date: string;
	repository: string;
	highlights: string;
	fragments: readonly { name: string; text: string }[];
}

interface Entry {
	number: number;
	type: string;
	line: string;
}

function entry(name: string, text: string, repository: string): Entry {
	const { number, type } = FRAGMENT.exec(name)?.groups ?? {};
	if (number === undefined || type === undefined || !Object.hasOwn(HEADINGS, type)) {
		throw new CheckError(
			`${shown(name)} has no heading in the built-in changelog, which takes ${Object.keys(HEADINGS).join(', ')}. Fold the changelog and delete its fragments in the prepare command.`
		);
	}
	const line = `- ${sentence(text)} ([#${number}](https://github.com/${repository}/pull/${number}))`;
	return { number: Number(number), type, line };
}

export function fold(input: FoldInput): string {
	const { changelog, changelogPath, version } = input;
	if (changelogSections(changelog).some((section) => section.version === version)) {
		throw new CheckError(
			`${changelogPath} already has a section for ${version}, and fragments are left. A prepare command that folds the changelog deletes every fragment.`
		);
	}
	const entries = input.fragments
		.map(({ name, text }) => entry(name, text, input.repository))
		.sort((a, b) => a.number - b.number);
	const groups = Object.entries(HEADINGS).map(([type, heading]) => {
		const lines = entries.filter((each) => each.type === type).map(({ line }) => line);
		return [heading, lines.join('\n')];
	});
	const parts = [['Highlights', input.highlights], ...groups]
		.filter(([, text]) => text !== '')
		.map(([heading, text]) => `### ${heading}\n\n${text}\n`);
	const section = `## ${version} (${input.date})\n\n${parts.join('\n')}`;
	const start = changelog.search(SECTION);
	if (start === -1) return `${changelog.trimEnd()}\n\n${section}`;
	return `${changelog.slice(0, start)}${section}\n\n${changelog.slice(start)}`;
}
