# Changelog

## 1.2.1 (2026-12-30)

### Bug Fixes

- A rerun publishes a release after a failed upload left its draft behind. ([#14](https://github.com/stickerdaniel/release-captain/pull/14))

## 1.2.0 (2026-12-30)

### Features

- Attach files to a release before it is published, with the input `files-artifact-id`. ([#13](https://github.com/stickerdaniel/release-captain/pull/13))

### Bug Fixes

- Stop a release that would leave out the entries of a version without a tag. ([#11](https://github.com/stickerdaniel/release-captain/pull/11))

## 1.1.1 (2026-12-30)

### Bug Fixes

- Write one blank line above the older releases. ([#8](https://github.com/stickerdaniel/release-captain/pull/8))

## 1.1.0 (2026-12-30)

### Features

- Write the changelog without towncrier or Python in your project. ([#6](https://github.com/stickerdaniel/release-captain/pull/6))


## 1.0.0 (2026-12-29)

### Features

- Keep one release pull request, publish the GitHub Release and thank contributors. ([#1](https://github.com/stickerdaniel/release-captain/pull/1))
