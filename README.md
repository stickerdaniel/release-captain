# Release Captain

[![release](https://img.shields.io/github/v/release/stickerdaniel/release-captain?sort=semver)](https://github.com/stickerdaniel/release-captain/releases/latest)
[![ci](https://github.com/stickerdaniel/release-captain/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/release-captain/actions/workflows/ci.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

GitHub Action that turns changelog files into a release pull request, creates the tag and GitHub Release with author credits, and thanks each outside contributor once on their pull request. Each `feat`, `fix` or breaking pull request adds one changelog file. One release pull request stays open with the next version and folded changelog. Merging it approves the release. Each part works alone.

## Setup

1. Add `CHANGELOG.md` (`# Changelog` works). Releases go above the first `##` heading, with "Breaking Changes", "Features" and "Bug Fixes".
2. Enable "Allow GitHub Actions to create and approve pull requests" under Settings > Actions > General.

Write one sentence of at most 90 characters with a trailing newline in `changelog.d/<PR number>.<type>.md` (`feat`, `fix` or `breaking`), such as `changelog.d/42.feat.md`:

```markdown
Add support for custom tag prefixes.
```

Copy these three workflows, replacing `<commit-sha>` with a release commit SHA.

`.github/workflows/changelog.yml`:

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
      - uses: stickerdaniel/release-captain@<commit-sha> # v1.1.0
        with:
          check: fragment
```

`.github/workflows/release-pr.yml`:

```yaml
on:
  push:
    branches: [main]
    paths: [changelog.d/**, CHANGELOG.md, .github/workflows/release-pr.yml]
permissions:
  contents: read
jobs:
  release-pr:
    permissions:
      contents: write
      pull-requests: write
    uses: stickerdaniel/release-captain/.github/workflows/release-pr.yml@<commit-sha> # v1.1.0
    with:
      first-version: 0.1.0
```

`.github/workflows/release.yml`:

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
    uses: stickerdaniel/release-captain/.github/workflows/release.yml@<commit-sha> # v1.1.0
    with:
      project: My project
```

<details>
<summary>Publishing to a registry first</summary>

In `.github/workflows/release-pr.yml`, bump the package version (npm example):

```yaml
release-files: |
  package.json
  package-lock.json
prepare: npm version "$VERSION" --no-git-tag-version
```

Replace `.github/workflows/release.yml`:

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
        uses: stickerdaniel/release-captain@<commit-sha> # v1.1.0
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
    uses: stickerdaniel/release-captain/.github/workflows/github-release.yml@<commit-sha> # v1.1.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      commit: ${{ github.sha }}
      mode: create
      notes-artifact-id: ${{ needs.pack.outputs.notes-artifact-id }}
      notes-sha256: ${{ needs.pack.outputs.notes-sha256 }}
  thanks:
    needs: [pack, github-release]
    permissions:
      contents: read
      pull-requests: write
    uses: stickerdaniel/release-captain/.github/workflows/thanks.yml@<commit-sha> # v1.1.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      version: ${{ needs.pack.outputs.version }}
      project: My project
```
</details>

## Notes

- Checks on the release pull request start after "Approve workflows to run" or after a person closes and reopens it.
- The next update overwrites the release pull request branch, so edits go to the default branch.
- To add highlights, set `highlights: .github/release-highlights.md` in `.github/workflows/release-pr.yml`, add that file to `paths` and write a Markdown list in `.github/release-highlights.md` on the default branch. The release pull request moves the text under "Highlights" at the top of the release and deletes the file.
- A changelog file merged after the last release pull request update stops the release before publishing, so move its entry into that version's section by hand and delete the file.
- If `prepare` folds the changelog and deletes every changelog file, its format stays.

Inputs and outputs: [`action.yml`](action.yml), [`release-pr.yml`](.github/workflows/release-pr.yml), [`release.yml`](.github/workflows/release.yml), [`github-release.yml`](.github/workflows/github-release.yml) and [`thanks.yml`](.github/workflows/thanks.yml).

## License

[Apache-2.0](LICENSE)
