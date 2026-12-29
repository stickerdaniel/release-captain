# Third-party notices

Release Captain is licensed under the Apache License 2.0 in [`LICENSE`](LICENSE). This file lists the code and packages it contains from other works.

## Bundled packages

`run/index.mjs` bundles these packages. Neither ships a NOTICE file.

| Package | Version | Author | License | License text |
| --- | --- | --- | --- | --- |
| [semver](https://github.com/npm/node-semver) | 7.8.6 | Isaac Z. Schlueter and Contributors | ISC | [`licenses/semver-LICENSE.txt`](licenses/semver-LICENSE.txt) |
| [smol-toml](https://github.com/squirrelchat/smol-toml) | 1.9.1 | Squirrel Chat et al. | BSD-3-Clause | [`licenses/smol-toml-LICENSE.txt`](licenses/smol-toml-LICENSE.txt) |

## PR Guardrails

`src/`, `test/`, `action.yml` and the reusable workflows come from [PR Guardrails](https://github.com/stickerdaniel/pr-guardrails) at commit `d631a1f5a18547e44e2c3afe3e91a03f761733bb`, licensed under the Apache License 2.0.

## SaaS Starter

These files contain code from [SaaS Starter](https://github.com/stickerdaniel/saas-starter) at commit `e1f66538416efadbbdea208e9ce388201e067217`, Copyright (c) 2025 Daniel Sticker, licensed under the MIT License in [`licenses/saas-starter-LICENSE.txt`](licenses/saas-starter-LICENSE.txt).

| File | Source |
| --- | --- |
| `src/title.ts` | `scripts/check-pr-title.ts` |
| `src/github.ts` | `scripts/english-policy/pr-metadata.ts` |

## LinkedIn MCP Server

These files contain code derived from [LinkedIn MCP Server](https://github.com/stickerdaniel/linkedin-mcp-server) at commit `0862f1a3c52e88284489ea6478cc7075acc9527e`, licensed under the Apache License 2.0. Its NOTICE file reads, for the parts that pertain to these files:

```text
mcp-server-linkedin
Copyright 2025-2026 Daniel Sticker

Licensed under the Apache License, Version 2.0.
```

Daniel Sticker changed each file listed below. Each change is a port from Python to TypeScript plus the listed behaviour change.

| File | Source | Changes |
| --- | --- | --- |
| `src/title.ts` | `scripts/check_pr_title.py` | Subjects must start with an uppercase letter and may have 50 code points. |
| `src/fragment.ts` | `scripts/check_changelog_fragment.py` | The caller supplies the fragment directory. The types are fixed to breaking, feat and fix. A pull request may keep one fragment of its own number. |
| `src/github.ts` | `scripts/check_changelog_fragment.py` | The file inventory reads pages by count and rechecks the head and base after pagination. |
