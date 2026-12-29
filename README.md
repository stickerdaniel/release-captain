# Release Captain

GitHub Action and reusable workflows for changelog fragments, a release pull request, GitHub Releases and contributor thanks.

[![release](https://img.shields.io/github/v/release/stickerdaniel/release-captain?sort=semver)](https://github.com/stickerdaniel/release-captain/releases/latest)
[![ci](https://github.com/stickerdaniel/release-captain/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/release-captain/actions/workflows/ci.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Each pull request adds one changelog file. One release pull request stays open and current with the next version and the folded changelog. Merging it approves the release. After your publish job, Release Captain creates the tag and GitHub Release with author credits. It then thanks each outside contributor once on their pull request.

Every part works on its own. Configure only the parts your repository uses. Pin each action and workflow to a release commit SHA.

| Stage | Interface | Purpose |
| --- | --- | --- |
| [Changelog fragments](#changelog-fragments) | `check: fragment` | Requires one fragment on `feat`, `fix` and breaking pull requests |
| [Release pull request](#release-pull-request) | `release-pr.yml` | Keeps one release pull request current with the next version and folded changelog |
| [Release notes](#release-notes) | `check: release-notes` | Checks the changelog section and composes release notes with author credits |
| [Release without a registry](#release-without-a-registry) | `release.yml` | Tags, publishes the GitHub Release and thanks contributors on a changelog push |
| [GitHub release](#github-release) | `github-release.yml` | Creates or verifies the tag and publishes the GitHub Release after your publish job |
| [Contributor thanks](#contributor-thanks) | `thanks.yml` | Posts one comment on each credited pull request of an outside contributor |

The [action file](action.yml) lists every input and output, including the standalone `next-version`, `release-pr-body`, `unreleased-version` (outputs `release`, `version` and `tag`) and `release-comment` checks.

## Setup

1. Copy [`towncrier.toml`](towncrier.toml) into your repository root and replace `stickerdaniel/release-captain` in `issue_format` with your repository. It sets the `## {version} ({project_date})` heading, the `changelog.d` directory and the `breaking`, `feat` and `fix` categories.
2. Add the marker line `<!-- towncrier release notes start -->` to `CHANGELOG.md` above any existing sections.
3. For `release-pr.yml`, enable "Allow GitHub Actions to create and approve pull requests" in Settings under Actions > General.

## Changelog fragments

A `feat`, `fix` or breaking pull request adds `changelog.d/<PR number>.<type>.md` with one sentence of at most 90 characters, ending in a newline. The check reads the type from a conventional-commit title. Renovate pull requests are exempt unless they add a fragment.

<details>
<summary><strong>Workflow</strong></summary>

```yaml
on:
  pull_request:
    types: [opened, edited, reopened, synchronize]
permissions:
  contents: read
  pull-requests: read
jobs:
  fragment:
    runs-on: ubuntu-latest
    steps:
      - uses: stickerdaniel/release-captain@<commit-sha> # v1.0.0
        with:
          check: fragment
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `fragment-directory` | `changelog.d` | Fragment directory. In a monorepo, set `packages/<name>/changelog.d` per job. |
| `fragment-categories` | `""` | JSON map from `breaking` or a title type to a category name. Empty maps `breaking`, `feat` and `fix` to themselves. |
| `fragment-paths` | `""` | Directories, one per line. Limits title-required fragments to matching changes. |

</details>

To fold fragments by hand, run `pipx run towncrier==26.9.0 build --version <x.y.z> --yes`.

## Release pull request

`release-pr.yml` keeps one pull request titled `chore(release): Release <tag-prefix><x.y.z>` open with the next version and the folded changelog. Merging it starts your release workflow.

Checks on the release pull request start after "Approve workflows to run", or after a person closes and reopens it. Only closing and reopening starts `pull_request_target` checks.

<details>
<summary><strong>Workflow</strong></summary>

```yaml
on:
  push:
    branches: [main]
    paths: [changelog.d/**, CHANGELOG.md, package.json, .github/workflows/release-pr.yml]
  workflow_dispatch:
    inputs:
      version:
        description: Replaces the computed version
      dry-run:
        type: boolean
  pull_request:
    paths: [.github/workflows/release-pr.yml]
permissions:
  contents: read
jobs:
  release-pr:
    permissions:
      contents: write
      pull-requests: write
    uses: stickerdaniel/release-captain/.github/workflows/release-pr.yml@<commit-sha> # v1.0.0
    with:
      version: ${{ inputs.version }}
      dry-run: ${{ github.event_name == 'pull_request' || inputs.dry-run == true }}
      release-files: |
        package.json
        package-lock.json
      prepare: |
        npm version "$VERSION" --no-git-tag-version
        pipx run towncrier==26.9.0 build --version "$VERSION" --date "$RELEASE_DATE" --yes
```

</details>

<details>
<summary><strong>Version rules</strong></summary>

| Pending fragments | From `1.0.0` | Below `1.0.0` |
| --- | --- | --- |
| `breaking` | major | minor |
| `feat` | minor | minor |
| others | patch | patch |

Passing `version` replaces the computed version with any stable version higher than the last released one. The release pull request keeps that version until you merge or close it, or pass another version. Set `first-version` when the changelog has no released version yet. Pass `version` when the newest section is a prerelease.

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `prepare` | required | Shell command that updates version files and folds the changelog. Receives `VERSION`, `RELEASE_DATE` and a read-only `GH_TOKEN`. |
| `release-files` | required | Files `prepare` may change or delete besides `changelog` and deleted fragments, one path per line. An entry without a matching file is accepted. Changes outside this set fail the job. Pass `CHANGELOG.md` if no other file changes. |
| `changelog` | `CHANGELOG.md` | Changelog file. |
| `fragment-directory` | `changelog.d` | Fragment directory. |
| `fragment-categories` | `""` | Same mapping as `check: fragment`. |
| `tag-prefix` | `v` | Prefix before the version in the tag, such as `v` or `pkg@`. |
| `branch` | `release/next` | Branch of the release pull request. Give each package in a monorepo its own branch. |
| `version` | `""` | Replaces the computed version. |
| `first-version` | `""` | Stable version for a changelog without a released version. |
| `dry-run` | `false` | `true` prints the version, changed files and pull request body in the job summary without changing the repository. |

</details>

The next run overwrites the release branch, so make changes to the release on the default branch. Runs outside the default branch stay dry runs.

## Release notes

`check: release-notes` checks that `fragment-directory` has no pending fragments and that `changelog` has one non-empty section for `release-version`. The 90-character limit per entry excludes its trailing PR link. With `release-tag` set, it needs `contents: read` and writes the GitHub Release body with category headings, author credits (`by @<login>`), new contributors and an optional compare link. Logins in the changelog text stay silent in the GitHub Release, so only the author credits are live mentions. Bug fixes fold into `<details>` when other categories exist and `towncrier.toml` or `pyproject.toml` next to `fragment-directory` defines a `fix` type.

<details>
<summary><strong>Step</strong></summary>

```yaml
      - uses: stickerdaniel/release-captain@<commit-sha> # v1.0.0
        with:
          check: release-notes
          release-version: ${{ env.VERSION }}
          release-tag: v${{ env.VERSION }}
          previous-tag: auto
          notes-file: ${{ runner.temp }}/notes.md
```

</details>

<details>
<summary><strong>Inputs and outputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `release-version` | required | Version to extract from `changelog`, such as `1.2.3` or `1.2.3-rc.1`. |
| `notes-file` | required | Output path for the notes, workspace-relative or absolute. |
| `release-tag` | `""` | Tag with a non-empty prefix, such as `v1.2.3` or `pkg@1.2.3`. Empty writes the plain section with no API calls. |
| `previous-tag` | `""` | `auto` links the highest earlier ancestor tag with the same prefix (stable releases skip prereleases), or pass a tag. Needs `release-tag`. |
| `install-template` | `""` | File with a `## Install or update` heading appended after changes. Expands `$VERSION`, `${VERSION}` and `$$`. Needs `release-tag`. |
| `changelog` | `CHANGELOG.md` | Changelog file. |
| `fragment-directory` | `changelog.d` | Fragment directory checked for pending files. |
| `notes-artifact` | `""` | Uploads `notes-file` as `notes.md` for 90 days and sets `notes-artifact-id` and `notes-sha256` for `github-release.yml`. Needs `release-tag`. |

</details>

<details>
<summary><strong>Late fragment</strong></summary>

A pull request that merges between the last update of the release pull request and its merge leaves its fragment behind, and `check: release-notes` stops the release before anything publishes. Move the entry with its pull request link, as in the other entries, into the section of that version and delete the file in one pull request before the next release pull request merges. That push starts `release.yml` again. A release workflow with another trigger is started by hand.

</details>

## Release without a registry

Use `release.yml` when your release consists only of the tag and the GitHub Release, such as another GitHub Action. On a push to the default branch, it releases the newest version of `changelog`, including bracketed headings, unless its tag already names another commit. "Re-run all jobs" completes a release that stopped halfway. It composes the release notes, calls `github-release.yml` in `create` mode (marking versions containing `-` as prereleases) and calls `thanks.yml` when `project` is set. The caller job always grants `contents: write` and `pull-requests: write`.

<details>
<summary><strong>Workflow</strong></summary>

```yaml
on:
  push:
    branches: [main]
    paths: [CHANGELOG.md]
permissions:
  contents: read
jobs:
  release:
    permissions:
      contents: write
      pull-requests: write
    uses: stickerdaniel/release-captain/.github/workflows/release.yml@<commit-sha> # v1.0.0
    with:
      project: My project
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `project` | `""` | Project name for contributor thanks. Empty posts no comments. |
| `changelog` | `CHANGELOG.md` | Changelog file. A new version in its top section starts the release. |
| `fragment-directory` | `changelog.d` | Fragment directory checked for pending files. |
| `tag-prefix` | `v` | Prefix before the version in the tag, such as `v` or `pkg@`. |
| `install-template` | `""` | Same as the `install-template` input of `check: release-notes`. |

</details>

## GitHub release

Use `github-release.yml` when your workflow publishes to a registry first. It creates or verifies the tag at `commit` and publishes the GitHub Release from the uploaded `notes.md` artifact.

<details>
<summary><strong>Main-triggered release</strong></summary>

```yaml
on:
  push:
    branches: [main]
    paths: [CHANGELOG.md]
permissions:
  contents: read
jobs:
  pack:
    runs-on: ubuntu-latest
    outputs:
      version: ${{ steps.version.outputs.version }}
      notes-artifact-id: ${{ steps.notes.outputs.notes-artifact-id }}
      notes-sha256: ${{ steps.notes.outputs.notes-sha256 }}
    steps:
      # Checkout, read the version and build your package here.
      - id: notes
        uses: stickerdaniel/release-captain@<commit-sha> # v1.0.0
        with:
          check: release-notes
          release-version: ${{ steps.version.outputs.version }}
          release-tag: v${{ steps.version.outputs.version }}
          previous-tag: auto
          notes-file: ${{ runner.temp }}/notes.md
          notes-artifact: release-notes
  publish:
    needs: pack
    # Your publish job goes here.
  github-release:
    needs: [pack, publish]
    permissions:
      contents: write
    uses: stickerdaniel/release-captain/.github/workflows/github-release.yml@<commit-sha> # v1.0.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      commit: ${{ github.sha }}
      mode: create
      notes-artifact-id: ${{ needs.pack.outputs.notes-artifact-id }}
      notes-sha256: ${{ needs.pack.outputs.notes-sha256 }}
```

</details>

<details>
<summary><strong>Tag-triggered release</strong></summary>

```yaml
  github-release:
    needs: [pack, publish]
    permissions:
      contents: write
    uses: stickerdaniel/release-captain/.github/workflows/github-release.yml@<commit-sha> # v1.0.0
    with:
      tag: ${{ github.ref_name }}
      commit: ${{ github.sha }}
      mode: verify
      notes-artifact-id: ${{ needs.pack.outputs.notes-artifact-id }}
      notes-sha256: ${{ needs.pack.outputs.notes-sha256 }}
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `tag` | required | Release tag, such as `v1.2.3` or `pkg@1.2.3`. |
| `commit` | required | Full 40-character SHA the tag must point to, usually `${{ github.sha }}`. |
| `mode` | required | `create` creates the tag when absent. `verify` requires an existing tag. |
| `notes-artifact-id`, `notes-sha256` | required | Outputs from `check: release-notes`. |
| `latest` | `auto` | `auto` leaves the latest badge to GitHub; `true` or `false` sets it. |
| `prerelease` | `false` | Marks the release as a prerelease. Cannot be `true` together with `latest: true`. |

</details>

The job fails when the tag points to another commit, when `notes.md` differs from `notes-sha256` or when a draft release for the tag exists. An existing published release stays unchanged, with a warning when its body digest differs. When only the release job fails, rerun the failed jobs of the original run. GitHub refuses tag creation with HTTP 403 when a later commit on the default branch changed a workflow file. In that case, push the tag to the released commit by hand and rerun the failed job. A tag ruleset that blocks updates and deletion guarantees that the tag still names the released commit.

## Contributor thanks

`thanks.yml` (`check: release-comment`) posts one comment on each merged pull request of an outside contributor credited in parentheses at the end of a changelog entry:

```text
Hey @<login>, your change is live in [<tag>](<release URL>). Thanks for contributing to <project>!
```

<details>
<summary><strong>Workflow</strong></summary>

```yaml
  thanks:
    needs: [pack, github-release]
    permissions:
      contents: read
      pull-requests: write
    uses: stickerdaniel/release-captain/.github/workflows/thanks.yml@<commit-sha> # v1.0.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      version: ${{ needs.pack.outputs.version }}
      project: My project
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Default | Effect |
| --- | --- | --- |
| `tag` | required | Published tag with a non-empty prefix before the version. |
| `version` | required | Version of the changelog section, such as `1.2.3`. |
| `project` | required | Project name: letters, digits, spaces, `.`, `-` and `_`. |
| `changelog` | `CHANGELOG.md` | Changelog file at `tag`. |
| `skip-authors` | `""` | Comma-separated logins to skip besides the owner. `none` skips nobody, the owner included. |
| `dry-run` | `false` | `true` lists planned comments in the job summary and posts nothing. |

</details>

Bots, deleted accounts, locked or unmerged pull requests and merges outside `tag` receive no comment. A rerun posts only missing comments. More than 50 due comments stop the job before posting. A missing, draft or over-7-day-old release stops the job too.

## License

[Apache-2.0](LICENSE)
