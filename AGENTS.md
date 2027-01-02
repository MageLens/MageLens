<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Maintain MageLens

## Pull request targets

- Base every non-release pull request on `release/next`. Start from the latest `origin/release/next` and explicitly select `release/next` as the PR base, including for fixes, dependency updates, documentation and CI changes.
- For dependent work, merge the prerequisite into `release/next` first, then rebase the follow-up onto the updated branch. Never target another feature branch.
- Only a release PR promoting `release/next` may target `main`. Follow the release qualification requirements below.
- Check the actual GitHub base and head when opening a PR and again before merging. If the target is wrong, correct it and review the resulting diff before proceeding.

## Test data and coverage

`./install.sh --demo` is a one-time showcase for a fresh, empty project. Demo reinstallation and use with copied or existing applications are outside the supported scope. When reviewing or testing the demo, use a separate empty project for each installation. Use `./bin/run-coverage` to repeat the tests in an installed demo.

SampleTests owns demo data. Each test prepares and verifies its fixtures before navigating. Keep fixture requests and commands outside measured traffic.

This guide is for contributors maintaining MageLens. The installable project is in [compose/](compose/); application development and LLM-to-TDD instructions live in [compose/AGENTS.md](compose/AGENTS.md).

Repository commands run from this directory. Run installation, application and coverage commands from `compose/`. Keep the standalone project usable after it is copied out of this repository: do not add dependencies on repository-level `tests/`, `.github/` or maintainer skills.

Follow the [engineering-discipline skill](.agents/skills/engineering-discipline/SKILL.md) for implementation, documentation updates, testing and releases.

## Shared tools

Load shared tools from the pinned Core package. When adopting a tool, delete the local implementation and any tracked copies or fallbacks. Keep only verified loading, project configuration and calls to the public API. Test the integration against the pinned release.

## Third-party Composer advisories

Keep local development working when an upstream advisory blocks every compatible version of a downloaded platform dependency. Reproduce the failure with the pinned Composer, check the upstream advisory and current releases, and prefer a compatible fix. Fix MageLens defects directly.

- If no compatible fix exists, allow only the blocking advisory IDs for the exact affected platform and version in [the download policy](compose/docker/php/configure-composer-advisories.sh). Record the package constraint and removal condition. Use the same installer locally and in CI. Keep `on-audit` false so `composer audit` still reports the risk. Leave global settings, user-supplied projects and unrelated Composer failures alone.
- Review **every** exception whenever an advisory blocks installation, when changing Composer, platform or dependency versions, and before each release. In fresh disposable downloads, run `composer update --no-install --no-plugins --no-scripts` without exceptions, then omit each remaining ID in turn. In the same PR, remove any ID that no longer blocks resolution, even if the platform pin has not changed. Never carry exceptions forward to a new platform version without reproducing the block.
- Update [download tests](tests/download.test.cjs) and user guidance together. Verify clean installs, audit visibility and rejection of unrelated advisories. Record the review date, tested versions and reasons for keeping or removing IDs in the PR. Users decide how to address findings in their own applications.

## Copyright notices

For first-party files owned by Vitalii Boiko, use `Copyright (c)  MageLens` (two spaces before `MageLens`, no years). Keep the existing license identifier and license reference. Apply this format to newly created files and files whose contents are already being changed for the task; leave untouched legacy notices valid. Never modify a file solely to replace its notice or introduce unrelated edits to make it eligible. Preserve third-party copyright notices, contributor credits, author metadata and license text. This attribution wording does not change ownership or licensing terms.

`npm run check:copyright` accepts legacy notices in untouched files and requires the new format for added or content-modified first-party files, including their notice sidecars. Local checks inspect staged and working-tree changes to tracked files; add new files to Git before checking. PR checks compare the full candidate against the target branch's merge base. If change detection fails, restore the required Git history or base reference; never replace notices repository-wide to pass a check.

## Validate changes

CI exists to expose real gaps and problems in the user journey: installation, daily commands, storefront and Admin flows, coverage collection, and recovery. Investigate failures and fix their root causes in the product or test harness. Do not add CI-only workarounds that hide defects, bypass real user paths, weaken assertions or coverage, skip required cases, suppress application errors, or retry away functional failures. Runner setup and resource adaptations must preserve those journeys and acceptance checks. If a supported journey cannot run under the allowed infrastructure constraints, report incomplete coverage and the demonstrated blocker.

For host-side integration checks, install the locked dependencies with `npm ci --ignore-scripts`, then run `npm run test:integration`. Target an existing relevant test first; use the full integration suite for shared orchestration changes. PHP checks live in `tests/*.test.php`; inspect their prerequisites before selecting host or container execution. Use `bash -n`, `node --check` and `php -l` for changed scripts.

Run the full E2E matrix and release qualification in GitHub Actions. Focused local browser reproductions, development and debugging are allowed; use isolated resources, bound RAM/disk use and preserve existing applications. Do not run the full CI suite or E2E matrix locally unless explicitly requested. Static and unit/integration checks remain available locally; `npm run test:integration` limits concurrency to two workers to bound memory use.

The CI workflow checks seven Linux combinations and Mage-OS/Luma/Cypress on `windows-latest`, covering all eight platform, storefront and runner combinations once. Apple Silicon macOS supports all eight combinations, but macOS is not included in the automated release qualification matrix. Intel macOS is not supported. Actual host feasibility is required; a Linux job cannot stand in for Windows. The eight cases run in Fast mode (Magento production); one more Debug job runs Mage-OS/Luma/Playwright in developer mode for the mode-sensitive proofs. The final `Required CI gate` requires all eight active Fast cases, 64 acceptance scenarios, every report, the complete eight-way coverage comparison and the Debug job. Missing, skipped, canceled and incomplete required checks block qualification.

Compare complete coverage outcomes within each theme across platforms, browser runners and operating systems: Luma with Luma and Hyvä CSP with Hyvä CSP. Include every measured application, theme and vendor file, PHP lines, JavaScript statements/functions/branches, template execution, DOM observations, XML declaration outcomes, source fingerprints and measurement warnings. Equal headline percentages are insufficient. Normalize only host paths, line endings, ordering, run metadata and repeated-hit frequencies; covered/uncovered outcomes, inventories and totals must match. Investigate discrepancies rather than excluding files or allowing a tolerance. Inspect `compose/coverage/equivalence.json.gz` and `theme-report-comparison.json` alongside the complete eight-way comparison before declaring CI complete.

Local development and CI use the same runner Dockerfile and harness. The pinned Core browser runner pins both Cypress and Playwright and owns the Cypress source patch and regression suite in `@magelens/core/browser-runner`; do not duplicate it in CI scripts or application code. Each Cypress case must pass the eleven runner regressions (nine cookie/authorization journeys, document initialization and a delayed-response check) and record matching source/patch provenance. Review the patch when updating Cypress; remove the source build after an upstream release passes the retained regressions. Existing installations must rerun installation with their saved selections to rebuild the runner.

CI runs on pull requests, including forks, against the exact merge candidate only when a maintainer applies the `run-ci` label. Remove and reapply the label to request a new run after changes. CI is optional for merging; release qualification remains mandatory for the final candidate. Merges and release tags do not rerun the matrix. Retrieve the `case-*-attempt-N` and `qualification-N` artifacts; see [tests/README.md](tests/README.md) for setup and diagnostics.

Fix failures, push a new candidate and request CI again. Rerun all jobs on the final candidate: artifacts from different attempts cannot be combined. The manually dispatched release publisher consumes the successful PR qualification and requires the release commit to have the same Git tree as the tested candidate. Identical files after merging do not require another CI run; changed files require a new qualified PR. Do not merge or publish unless requested.

## Preserve application data and report integrity

- Keep original source bytes and PHP line numbers unchanged during coverage. Instrument disposable copies and retain source-hash and symlink checks.
- Keep warm-up separate from collection. Fresh run IDs and zero-hit baselines must exclude stale and warm-up execution.
- Preserve fixture, collection and compatibility-patch cleanup after failures or interruptions on both platforms.
- Retain checks for matching run IDs and unchanged source before reports and badges are generated, and for stopped collection and fixture cleanup before the report is published. Failed tests do not block publication: run the remaining suites, report test outcomes separately from coverage, then exit non-zero. Skipped and pending tests are not counted. An interrupted run publishes nothing.
- Keep every value in the opt-in coverage database equal to what the corresponding report shows: totals, percentages with the report's own rounding, module names as registered in `etc/module.xml`, and collector status. Mark data that was not observed, such as a template inventory without observation records, instead of reporting it as uncovered, and carry measurement warnings into the manifest. Retain the check that compares the database with the reports before publication.
- Keep machine-readable evidence in that one database. New evidence, such as run measurements, adds tables to `coverage/report.sqlite` instead of a separate file, and its option fails without `--include-machine-report`. Write measurements while the run goes on, so a failed or interrupted run keeps them, and record a value that could not be measured as `NULL`, never 0.
- Never print or commit Composer auth, `.env`, installed `env.php`, certificates or credential volumes. Do not prune unrelated Docker resources or remove an existing application's volumes.
- Preserve dependency pins and lockfiles together. Do not publish a release unless requested.
- Exclude generated runtime files, coverage reports and incidental badge changes from unrelated work. Report which validation actually passed and any checks blocked by unavailable services, images, repositories or credentials.
