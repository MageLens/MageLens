<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Test your installation

Run the fast integration checks with `npm run test:integration`. Put the PHP CLI on your `PATH` so the copied-project tests can run the installer's platform detector.

The full E2E matrix and release qualification use **GitHub Actions**. Focused local browser reproductions, development and debugging are allowed with isolated resources and bounded RAM/disk use. Do not run the full CI suite or E2E matrix locally unless explicitly requested. Local results do not replace final CI qualification. Local syntax, PHP unit and Node integration checks remain available. After `npm ci --ignore-scripts`, `npm run test:integration` limits concurrency to two workers to bound RAM use.

## Repository paths

Run maintainer checks from the repository root. The installable project is in `compose/`; use `cd compose` before application commands. Runtime configuration and image build inputs live under `compose/`, while this test harness and release tooling remain in `tests/`. Isolated E2E runs copy the standalone project and the maintainer tests into a disposable installation.

## Run CI

[CI](https://github.com/MageLens/MageLens/actions/workflows/ci.yml) runs on pull requests when a maintainer applies the `run-ci` label. It is optional for merging. Remove and reapply the label to run CI again for an updated candidate. Merging and creating release tags do not rerun the matrix. The release qualification matrix is:

| Host | Platform | Theme | Runner | Cases |
| --- | --- | --- | --- | --- |
| `ubuntu-latest` | Magento Open Source | Luma, Hyvä CSP | Cypress, Playwright | 4 |
| `ubuntu-latest` | Mage-OS | Hyvä CSP | Cypress, Playwright | 2 |
| `ubuntu-latest` | Mage-OS | Luma | Playwright | 1 |
| `windows-latest` | Mage-OS | Luma | Cypress | 1 |

All eight cases run in Fast mode. The gate separately verifies a Debug report for Mage-OS/Luma/Playwright on Linux with PHP 8.4. The Warden and DDEV jobs (Playwright and Cypress each) must also pass.

The disposable cases use the installed Magento backend theme for Admin journeys. Mage-OS selects it through its Admin theme setting. Storefront coverage follows each case’s Luma or Hyvä CSP selection.

Magento Open Source/Luma/Playwright and Mage-OS/Hyvä CSP/Cypress use PHP 8.5. The other six cases use PHP 8.4.

The host probe records the actual runner image, architecture, Bash and Docker/Compose versions. It requires Linux containers, writable host mounts, symlinks, container DNS and a published port reachable from the host before installation. A failed probe leaves the required case incomplete; it never substitutes a Linux runner.

Apply the `run-ci` label to an open pull request to qualify its current merge candidate. Inspect the run and download its evidence with:

```bash
gh run list --workflow ci.yml --branch BRANCH
gh run view RUN_ID
gh run download RUN_ID --pattern 'case-*' --dir ci-artifacts
```

After fixing a failure, push the new candidate, then remove and reapply `run-ci`. Use **Re-run all jobs** when retrying the same candidate; the gate rejects evidence from an earlier attempt. A partial rerun is useful only for diagnosis.

The **Required CI gate** is not a required status check for merging; it remains the qualification gate for releases. Static syntax/workflow checks, integration/PHP unit checks, copyright/license notices, and native amd64/arm64 tooling image builds are separate jobs. Image builds run the PHP report checks for both PHP series and browser runner regressions on both architectures without publishing. The final gate requires all eight E2E cases, **64/64 browser and 24/24 CLI acceptance scenarios**, completed cleanup and all reports, then runs the complete eight-way comparison using the Windows report for Mage-OS/Luma/Cypress. Failed, skipped, pending, canceled, missing and stale results prevent success. When requested, pull requests, including forks, run the same matrix against their exact merge candidate.

## Marketplace credentials

Set the repository Actions variable **COMPOSER_AUTH** to the Composer `auth.json` JSON for `repo.magento.com`. This shared test account is used by CI, including fork pull requests.

## Reports and debugging

Each `case-OS-PLATFORM-THEME-RUNNER-attempt-N` artifact, and `case-ubuntu-latest-mageos-luma-playwright-debug-attempt-N` from the Debug job, contains `evidence.json` and sanitized `coverage/` JSON. Evidence records the mode, commit SHA, workflow run/attempt, OS image, architecture, memory, dependency pins, matrix case, step outcomes and test counts. Coverage includes the shared application counters needed for the original comparison, plus `equivalence.json.gz` and `xml/coverage-summary.json.gz` with complete outcomes and aggregate totals. Both projections are lossless gzip-compressed JSON. Private paths, source and warning text are represented by stable hashes. `qualification-N` contains `qualification.json`, `theme-report-comparison.json` and, when all eight reports exist, `matrix-comparison.json`.

The gate compares all four Luma reports with each other (including Windows) and all four Hyvä CSP reports with each other. It checks PHP lines, JavaScript statements/functions/branches, template statements/functions/branches, DOM observations, XML declaration outcomes, source fingerprints, generated-script links, inventories, warnings and totals. Host paths, line endings, ordering and per-run metadata are normalized. Hit counts become covered/uncovered outcomes because repeated event/render execution can vary; differing coverage outcomes still fail. Missing snapshots and any same-theme difference block qualification and release publishing. The comparison lists differing files and coordinates; diagnostics are bounded without limiting what is compared.

The pinned Core browser runner pins both Cypress and Playwright and owns the Cypress source patch and regression suite in `@magelens/core/browser-runner`. `coverage/installation.json` records its upstream commit and patch digest. Each Cypress case also runs eleven isolated regressions (nine cookie/authorization journeys, document initialization and a delayed-response check); `cypress-runner-results.json` is included in its sanitized artifact and required by the final gate. For focused local investigation in an isolated installed runner, use `./bin/runner node /opt/magelens/regressions/run.cjs`. This does not replace the final CI matrix. The source build runs upstream document-classifier, proxy and CDP unit tests and preserves Cypress's packaging and integrity checks; its build inputs and dependencies are discarded before the final image is produced.

Uploads run even after failures. Only explicitly selected counters and structured diagnostics leave the runner. Raw HTML/source reports, fixture payloads, auth files, private packages, databases, certificates, screenshots and raw service/install logs are excluded. Inspect the failed Actions step for additional diagnostics; never upload the temporary checkout or all of `.runtime/`. Artifacts expire after **one day**; download the sanitized evidence promptly. Each case and the qualification artifact are limited to **5 MiB**, for at most **45 MiB** of report payload per complete attempt. Oversized qualification reports block upload and fail the gate. Artifact names include the run attempt; the gate and publisher select that exact attempt so a rerun cannot reuse an older report. No dependency, image or result caches are uploaded. PR images are built on disposable runners and discarded with them; no image archives are stored as Actions artifacts. Release publication reuses the successful PR qualification when the released files are identical.

Every job runs one installation, with at most four Mage-OS and two Magento jobs in parallel on separate standard hosted VMs. Windows allows 160 minutes for the acceptance harness and 210 minutes for the entire job, including up to 25 minutes for WSL2 setup. Other E2E jobs allow 130 minutes for the harness and 150 minutes overall. These limits leave time for cleanup and uploads. CI stores installations under `MAGELENS_TEST_TMPDIR` on disk, avoiding Ubuntu 26’s RAM-backed `/tmp`. Disposable hosted Linux jobs remove unused Android/.NET/GHC/CodeQL SDK directories. Before installation, both the host and its Linux Docker engine must provide at least 25 GiB free disk and 6 GiB RAM; a sparse VM disk cannot hide an exhausted Windows host drive. Docker resources are never globally pruned. No local RAM or disk is consumed by installations. Cleanup addresses only the registered test project and volumes. Canceled/force-terminated jobs cannot qualify, and GitHub disposes of the hosted VM.

## Publish and promote a release

1. After an authorized release PR is merged to `main`, run **Publish prerelease** on `main` with the successful PR CI run ID and the full merged commit SHA. Start while the exact PR qualification artifact is still available.

   ```bash
   gh workflow run release.yml --ref main -f ci-run=RUN_ID -f release-sha=MERGED_COMMIT_SHA
   ```

   The publisher requires identical Git trees for the tested and merged commits. It builds and tests both PHP variants and both browser runner images for Linux amd64 and arm64. It pushes them to GHCR and publishes the final `vX.Y.Z` tag as a prerelease with `images.json` attached. The [Latest stable release](https://github.com/MageLens/MageLens/releases/latest) stays in place. The three GHCR packages must allow anonymous pulls and grant the repository admin access for cleanup. If GHCR first creates them as private, set them to **Public** in package settings and rerun publication.

2. Record the tag commit and download the prerelease’s `images.json` before verifying the installation. Save its SHA-256 checksum.

   ```bash
   gh release download vX.Y.Z --repo MageLens/MageLens --pattern images.json
   sha256sum images.json
   ```

   On macOS, use `shasum -a 256 images.json`. In a separate empty directory, [install the published prerelease](../README.md#docker-compose) with `MAGELENS_VERSION=vX.Y.Z`. Confirm it uses the pinned images from the manifest, run coverage with the profiles you are releasing, and open the results. Install without the pin in another empty directory to confirm it still selects the previous stable release.

3. Run **Promote release to stable** on `main` with that exact tag and the 64-character checksum you recorded when verifying it.

   ```bash
   gh workflow run promote-release.yml --ref main -f tag=vX.Y.Z -f manifest-sha256=VERIFIED_SHA256
   ```

   Promotion checks the downloaded manifest against your recorded checksum before checking the commit and both sets of GHCR images. It can run after Actions artifacts expire. It marks the existing release stable and Latest, preserving its tag, commit, asset, and image digests. Check that the tag commit and manifest checksum match the values you recorded and that an unpinned install now selects the promoted version. A repeat promotion of the same stable release leaves release metadata untouched.

If a published candidate fails verification, leave the current stable release in place. Fix the issue, bump the version, and qualify and publish a new candidate. Rerunning publication for the same published tag preserves its files. If the run failed before publication, rerun the entire publisher for the same qualified commit so it builds a complete image set in one attempt.

Registry cleanup runs before and after the release attempt. If cleanup cannot verify a previous release’s manifest or digests, it stops before deleting images. The cleanup step logs the failure, and a separately qualified replacement can still publish.

[Image retention](../README.md#docker-compose) protects published prereleases independently of the five newest stable releases. Cleanup removes unreferenced images from failed builds after 14 days. For an eligible stable release, cleanup marks its manifest expired and waits at least 14 more days before removing unshared images.

## Hosted runner feasibility and cost

Linux uses its native Docker engine. [Windows feasibility](https://github.com/MageLens/MageLens/actions/runs/41296912030) passed Linux Docker/Compose, mounts, symlinks, DNS, Windows filesystem access and Windows-side loopback forwarding through the actual Windows runner's local WSL2 VM. The WSL disk lives on the temporary drive; disk checks include the backing Windows filesystem.

Apple Silicon macOS support covers all eight platform, storefront and runner combinations. The current release qualification matrix does not schedule macOS jobs; native `linux/arm64` tooling images are built and checked separately. Intel macOS is not supported.

GitHub's [runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [container-job rules](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idcontainer) and [nested-virtualization caveat](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners) govern feasibility. [Actions terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions) permit developing/testing MageLens. Standard hosted compute for public repositories is free under [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions); storage remains subject to the account's allowance. [Limits](https://docs.github.com/en/actions/reference/limits) include six hours per hosted job and plan concurrency/storage limits. This configuration uses standard labels only, no schedules for E2E, short bounded artifacts and no paid storage/cache settings. It does not change billing, visibility or runner plans.

Dependabot checks GitHub Actions and npm weekly. Core manages Cypress, its coverage adapter and Playwright. Update those through the Core tag and archive checksum. Its npm proposals must keep `compose/dependencies.yaml`, both package manifests and both lockfiles synchronized; existing dependency tests enforce this. Dependabot cannot update the custom `compose/dependencies.yaml` format or Hyvä package manifest automatically. Review those pins against upstream security releases, then qualify updates in CI. Application Composer locks are generated inside isolated installations; installed `src/` locks are never committed by CI.

## Demo reports

For pull requests targeting `main` and pull requests that update the demo lockfile on `release/next`, the [demo preview workflow](../.github/workflows/demo-reports.yml) runs the sample journeys on four fresh Mage-OS installations: Luma and Hyvä CSP, each with Cypress and Playwright. The `run-ci` label controls qualification independently. Each demo case uploads its validated HTML coverage report and test summary. The case fails when a journey fails or either targeted storefront controller is missing from the PHP report. Both runners must execute the [Wishlist and Compare Products bindings](../compose/docs/coverage.md#prepare-browser-fixtures) in the corresponding shopper journeys. Each feature must cover at least 40% of its template lines. The denominator includes all templates in that feature’s local theme directory. The report counts inline JavaScript separately. Qualification compares the two runners’ template reports within each theme and attempt, including source, DOM observations, execution and warnings.

[Publish prerelease](../.github/workflows/release.yml) deploys validated HTML reports from the MageLens prerelease commit to [GitHub Pages](https://magelens.github.io/MageLens/). A successful matrix must provide all four reports from the same attempt. If a browser case fails, the workflow remains failed and publishes the validated reports available from that attempt. Re-run all jobs when retrying so the bundle can include all four cases.

The first deployment requires **Settings → Pages → Source → GitHub Actions**. The `github-pages` environment must allow deployments from `main`.

### Qualify a demo combination

1. Select a [published SampleTests release](https://github.com/MageLens/SampleTests/releases). Update `compose/docker/demo.lock.json` in a MageLens PR with its tag, the exact commit the tag resolves to, and the expected journeys. Review any Mage-OS Blog and Hyvä module version changes with their exact commits.
2. Push the pin update to the MageLens pull request. **Prepare demo reports** checks the published tag against the pinned commit, then runs the Cypress and Playwright journeys on Luma and Hyvä CSP against the PR merge candidate.
3. Download `demo-qualification-attempt-N` from the successful [MageLens Actions run](https://github.com/MageLens/MageLens/actions/workflows/demo-reports.yml). Its `demo-combination.json` records the MageLens commit, lockfile pins, run and attempt, and all four results. The `demo-report-*-attempt-N` artifacts contain the four detailed reports. Download the artifacts within seven days.

Use **Re-run all jobs** to retry the same candidate with the same SampleTests release. Each attempt writes its own MageLens artifacts. Push a fresh candidate when any pin changes. [GitHub Actions rerun instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs#re-running-all-the-jobs-in-a-workflow)

To reproduce a PR run, fetch its merge candidate from MageLens while it is available and check out `magelens.commit` from `demo-combination.json` in a separate project. For a prerelease run, check out its MageLens tag and confirm it matches `magelens.commit`. From `compose/`, run `./install.sh --mageos --demo --php PHP_SERIES` with `pins.qualificationPhp` from the manifest. Add `--playwright` for Playwright and `--hyva` for Hyvä CSP. Verify the report produced by the installer, including all 13 journeys on each theme and the duplicate-attribute HTML audit. Run `./bin/run-coverage` again to check that SampleTests can reuse its data.

## Existing harness

The workflow reuses `tests/e2e-isolated.sh` unchanged in its acceptance behavior. `npm run test:e2e` is available for focused local investigation; the full `npm run test:e2e:matrix` belongs in CI unless explicitly requested locally. Magento uses `MAGELENS_COMPOSER_AUTH_FILE` or `MAGELENS_COMPOSER_AUTH_VOLUME`; Mage-OS never copies those credentials.

Use `MAGELENS_E2E_MODE=production bash tests/e2e-isolated.sh` to run the same acceptance suite against a compiled deployment. The harness installs in Debug mode, stages its fixtures and runs its proofs, then deploys the disposable installation with `./bin/deploy-production`, which selects Fast mode, and exercises `./bin/run-coverage --refresh-assets`. CI and `npm run test:e2e:matrix` use production mode for the eight equivalence cases by default. CI also runs Mage-OS / Luma / Playwright in Debug mode.

To compare raw and compressed PHP records in the same Magento mode, set `MAGELENS_RECORDS=raw` or `MAGELENS_RECORDS=compressed` for `./bin/run-coverage`. By default, Fast mode compresses records and Debug mode keeps raw records.

By default, the test installs Luma with Cypress using the versions in `compose/dependencies.yaml`, runs the first-party fixture suites, and verifies PHP, JavaScript, template and XML coverage reports. It also checks that reports belong to the current run, original source files are unchanged, and test data is cleaned up. The installer uses `--container-only` to generate HTTPS inside Docker; it does not edit host DNS or certificate trust.

Each invocation has its own Compose project, image tags, database, credentials, and source. Ports default to **18080**, **18443**, and **16080**. Override `MAGELENS_TEST_PORT`, `MAGELENS_TEST_HTTPS_PORT`, and `MAGELENS_TEST_VIEW_PORT` when those ports are occupied or when running tests concurrently.

Reports, screenshots, and logs are retained under `compose/.runtime/e2e/<project>/`, including `coverage/index.html`. Containers, named volumes, images named after the test's Compose project, and temporary source are removed on success, failure, or a handled interruption. A failed Docker cleanup retains the temporary workspace and those images and reports the workspace location. Shared base and service images and the Docker build cache remain available for subsequent runs. Forced process termination may require manual cleanup of that test's project.

For focused local investigation, `MAGELENS_E2E_KEEP_ON_FAILURE=1` retains a failed test's workspace, running services and images. The failure output includes its location and the commands that stop its services and remove its volumes and images; remove that temporary directory afterwards.

Layout CLI proofs in a retained disposable workspace use the harness’s `-d auto_prepend_file=/application/docker/php/e2e/xml-layout-early-hooks.php` option. It installs native observers before application bootstrap; later collector subscribers use the shared dispatcher. The capability tests deliberately omit that prelude to verify that late installation blocks publication.

Use `MAGELENS_E2E_FOCUS=default-coverage bash tests/e2e-isolated.sh` to exercise the default Fast installation with Magento Open Source, Luma, Cypress and the first-party Blog fixture. Set `MAGELENS_E2E_MODE=developer` to check a Debug installation instead. The harness runs `./bin/run-coverage` twice with the installer-selected cache settings. Both runs verify report publication and check that the Blog layouts earn current-run block, template and argument coverage after warm-up.

The source-attribution fixtures disable block HTML and full-page caches. Dedicated block-cache and built-in full-page-cache fixtures temporarily enable their request-local cache state, use unique keys and remove those entries after cold/warm checks. The full-page fixture also removes its namespaced entries through the existing interruption cleanup lifecycle. Separate native processes also verify cold layout construction, warm package/handle/schedule caches and a stale programmatic provider. Those proofs use isolated native cache keys, remove their entries, and validate bounded source evidence through the report pipeline. Native registry proofs separately exercise cold inputs, warm-cache zero hits, equal-valued replacements and missing-hook failures. The instruction inventory and platform evidence are recorded in [the layout XML inventory](layout-xml-inventory.md).

These E2E checks validate fresh installations. The integration suite also checks upgrades of existing installations and recovery of patches left by interrupted runs.

## Both platforms, all storefronts and runners

CI runs the matrix using the published dependency versions in `compose/dependencies.yaml`, one isolated installation per job, and feeds all eight reports (seven Linux and one Windows) to `tests/compare-matrix.cjs`.

The matrix creates **eight independent installations**: Magento Open Source and Mage-OS, each with Luma and Hyvä CSP, using Cypress and Playwright. Each uses `--project-name` and the published coverage packages from npm, then runs subsequent commands using the saved name. Checks verify the installed platform and pinned version, active theme, selected runner, absence of the other runner's packages and tooling, and coverage generation with `./bin/run-coverage`. The checks also open the printed media URL and verify report pages, assets and exports against local files. Reports are saved at `compose/.runtime/e2e/<project>/<runner>/coverage/index.html`; your existing application stays untouched. `coverage/installation.json` identifies each report's platform, application version, PHP version, theme and runner.

The matrix also runs `bash tests/project-isolation.sh`: two lightweight checkouts use distinct project names, domains and dynamically assigned ports. Stopping and removing one project's services and volumes must leave the other project's service and data available.

Every combination also checks the shared `./bin/runner` command, the read-only viewer over HTTPS, and browser/desktop recovery after graceful and forced container stops. Both runners execute headed in Docker; host browsers and a host graphical desktop are not required. To run just the restart checks against a built runner image, use `bash tests/runner-container.sh IMAGE`.

Both runners disable page-change animations during scenarios and fail on uncaught application errors.

Cypress installations also verify Node-side certificate and hostname validation, script injection into HTTPS `x-gzip` responses, and separate screenshot artifacts from two concurrent runs. Their logs and screenshots are retained in `coverage/cypress-runtime/`.

All eight combinations check input updates, loops, navigation, and form submissions against the installed platform. Coverage checks require executed PHP, JavaScript, template and XML lines, along with uncovered branches and unvisited templates. Hyvä checks also cover Alpine model updates, PHP-generated event names, conditional listeners, modifier-only form prevention and unclicked event handlers. CSP runs include the original vendor theme templates and require the gallery, price and cancellation-modal directives to have no unsupported-directive warnings. The scoped configuration scenario also checks real observer dispatch and DI plugin callback chains, warm-up exclusion, and original XML line attribution. Each combination runs the same eight acceptance scenarios: six Blog scenarios covering publishing, moderation, image handling, validation, permissions, storefront interaction and scoped configuration consumption, plus two coverage probes. Inline PHTML scripts must execute normally and appear only in template coverage, with called functions, unused functions and both branch outcomes reported. PHP-rendered child scripts must link to their original template and keep unused child functions and branches uncovered. The second coverage probe also calls `mageLensValidateHtml` on a valid and an invalid page that require the test session's cookie; the checks require exactly those two audits, the findings for misnested tags that a browser would repair, and the separate report. Original source files and PHP line numbers must remain unchanged. Patch cleanup is checked against the original framework files on both platforms. After the compared report is saved, each combination replaces the acceptance specs with one passing and one deliberately failing test, then checks that `./bin/run-coverage` exits non-zero, still publishes the report and the `Failed` runner badge, and attributes the failed test's PHP coverage to its failed attempt.

Hyvä tests use the installer-selected default theme, with package versions pinned in [hyva-packages.json](../compose/docker/php/hyva-packages.json). CSP runs require an enforcing script policy and verify that unauthorized inline scripts and dynamic code are blocked. Licensed Hyvä Checkout is outside this installation matrix.

The matrix also compares covered and uncovered lines in the shared Blog PHP and Admin JavaScript across all eight installations. Within each platform and theme, Cypress and Playwright must produce the same Blog PHP and JavaScript line coverage and template statement coverage. The comparison is saved to `.runtime/e2e/matrix-comparison.json`. Missing or duplicate combinations fail the comparison. Overall percentages can differ between Luma and Hyvä because their storefront implementations differ and inactive application files remain uncovered.

The CI case workflow selects `MAGELENS_E2E_PLATFORM=magento|mageos`, `MAGELENS_E2E_THEME=luma|hyva` `MAGELENS_E2E_RUNNER=cypress|playwright` and `MAGELENS_E2E_PHP=8.4|8.5`. Keep all required cases for final qualification; an individual case cannot satisfy the gate.

Omitting these settings selects Magento Open Source/Luma/Cypress with PHP 8.5. The full matrix always checks all eight combinations, regardless of individual selection settings.

## Test a local template coverage package

### Dependent library PRs

Dependent MageLens drafts can include `.github/dependency-previews.json` with schema `1` and `templateCoverage` and/or `pcov` entries. Each entry contains the fixed upstream `repository`, source `pullRequest`, full 40-character `sha`, and planned stable `version` matching the template pin in `compose/dependencies.yaml` or the PCOV version required by the selected Core tag. Use `MageLens/MagentoTemplateCoverage` and `MageLens/PCOV`. Existing manifests using the previous repository names resolve to these canonical names.

When requested with `run-ci`, draft PRs run the existing complete CI matrix. In disposable Actions workspaces, template previews are packed from the exact source commit without package scripts and installed through the existing local-tarball path. PCOV previews compile that exact extension source in the normal PHP image and use report tools from the same tree. Windows prepares previews inside its own WSL2 checkout. The eight cases retain their existing acceptance checks, source preservation, report comparisons and required gate. Source commits, trees and archive digests are recorded and must match across all cases; missing or stale preview evidence fails the gate.

A preview pass is integration feedback, not release qualification. The publisher rejects qualification containing preview dependencies. After the library PR is merged and its version is actually published, remove its preview entry (and remove the file and license sidecar when empty), resolve the real version into all manifests and lockfiles, and rerun the entire matrix before publication. Concurrent dependent drafts share MageLens's single planned next version.

Test unpublished collector changes in a reviewed CI branch: pack the library in the runner workspace and pass `MAGELENS_TEMPLATE_COVERAGE_PACKAGE` to the existing harness. Record the tarball digest in the run evidence and do not replace the final published-pin qualification with an unpublished-package run. Local packing and focused browser debugging are permitted; the full matrix remains in CI.
