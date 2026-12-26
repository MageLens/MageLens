<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Release notes

## 1.12.1 - Unreleased

- Restore fresh local Magento Open Source 2.4.9 installs after Composer blocked all compatible Predis 2.x versions. The installer allows PKSA-hqv4-17sz-1xjt and PKSA-9dc3-9gw5-3ypy only for this Magento version. `composer audit` still reports the affected dependencies.
- Measure Hyvä CSP template execution in the Blog demo. SampleTests 3.1.0 opens and closes My Account while reading a published article. The Cypress and Playwright reports now show which Alpine bindings ran in the original customer menu template. ([#234](https://github.com/MageLens/MageLens/issues/234))

## 1.12.0 - Prerelease

- Move the `--demo` installation to Mage-OS Blog 2.0.0 and SampleTests 3.0.0 on Luma and Hyvä CSP, and add Hyvä CSP to the published [demo reports](https://magelens.github.io/MageLens/). An installation with the previous Magefan Blog demo cannot be converted; use a separate MageLens project. ([#183](https://github.com/MageLens/MageLens/issues/183))
- Identify configuration drift during PHP and XML validation, accept restored overrides with new row IDs or timestamps, and keep independent reports available when a run is incomplete. ([#229](https://github.com/MageLens/MageLens/issues/229))
- Update Mage-OS to 4.2.0 and Mark Shust Docker Magento to 54.1.0 so fresh installs resolve supported predis dependencies without bypassing Composer security checks. The upstream stack also updates Mailcatcher for its dependency security fixes.
- Remove the Blackfire profiler and its helper from the PHP installation. Source builds no longer depend on the Blackfire package server. PHP coverage continues to use PCOV.
- Update HTML-validate to 11.30.0 to decode character references and compare enumerated attribute values case-insensitively, avoiding false findings on valid server-rendered form controls.
- Show N/A for template execution and DOM presence when no observation records arrive. SQLite schema version 2 keeps the inventory queryable and excludes unmeasured units from coverage totals and missed code. ([#220](https://github.com/MageLens/MageLens/issues/220))
- Update Cypress to 16.6.0 for per-command timeout resets, cross-origin parent-domain cookie visibility and native-network page-loading fixes. Retain the complete source patch, all eleven runner regressions and verified Electron packaging.
- Update Composer to 2.11.4 and PIE to 1.5.9 for project-autoloader execution, VCS and archive path security fixes.
- Update the PHP 8.5 and 8.4 FPM bases to 8.5.14 and 8.4.29 with verified multiarch digests for the December OPcache, MySQLnd, SOAP and request-cleanup security fixes.
- Update Chrome for Testing to 159.0.8154.112 for the critical FileAPI use-after-free and other December security fixes, with verified amd64 and arm64 archives.
- Update the Node.js 24 runner and Cypress build runtime to 24.24.0 for HTTP/2, TLS identity validation and proxy credential-redaction security fixes.
- Update the locked glob, minimatch, semver and ws security fixes while preserving existing dependency major-version boundaries and coverage assertions.
- Update Mark Shust Docker Magento to 54.0.0 for the supported Nginx 1.30 security line. The upstream service set also advances MariaDB to 11.8, OpenSearch to 3-1 and RabbitMQ to 4.3-0; back up existing databases before adopting the service upgrade. MageLens keeps its pinned PHP bases and Composer overrides.
- Update MagentoTemplateCoverage to 2.1.7 for corrected optional-property and following-division parsing in template bindings. Keep both browser runners available to contributor checks during source previews.
- Install in Fast mode by default with Magento in production mode and the Cypress Runner UI hidden. Use `./install.sh --debug` for development. Reinstalling without `--debug` switches existing installations to Fast mode. `./bin/run-coverage` checks the Magento mode against the saved selection and records both in `coverage/run.json`. ([#138](https://github.com/MageLens/MageLens/issues/138))
- Fast mode now compresses PHP coverage records and reads them one at a time for reports. Debug mode keeps raw records. Set `MAGELENS_RECORDS=raw|compressed` to override the default. Existing installations must rerun `./install.sh` with their saved flags to rebuild the PHP image with the new collector. ([#138](https://github.com/MageLens/MageLens/issues/138))
- Record REST handler entry when production mode resolves a service to its generated interceptor. Previously these calls were reported as displaced.
- Run Cypress specs on an existing DDEV or Warden store with `--cypress`, for example `./bin/ddev-coverage /absolute/path/to/ddev-store --cypress`. Without the flag both adapters run Playwright as before. ([#172](https://github.com/MageLens/MageLens/issues/172))
- `./bin/ddev-coverage` and `./bin/warden-coverage` now refuse to run when `coverage` is a symlink. Previously preparing a run deleted everything in the directory it pointed to.
- Update MagentoTemplateCoverage to 2.1.6 so checkout loading masks clear and form controls work again when coverage includes the Magento UI templates. ([#185](https://github.com/MageLens/MageLens/issues/185))
- Update Hyvä CSP to 1.5.7 and its order cancellation web API to 1.0.2 for the December 2026 security fixes. New `--hyva` installations failed because Composer blocks the previous versions (PKSA-8x6y-6bhb-xvvx, PKSA-dz4z-n5vm-jx7g). Existing installations must rerun `./install.sh` with their saved flags to update.
- Install Mage-OS by default, so `./install.sh` and `./install.sh --demo` need no Magento Marketplace keys. Use `--magento` for a new Magento Open Source installation. Without a platform flag, existing installations keep their platform and a project copied into `src/` selects its own. Scripts that create Magento Open Source installations must add `--magento`. ([#192](https://github.com/MageLens/MageLens/issues/192))

## 1.11.1 - 2026-12-14

- Run `./install.sh --demo` to install SampleTests v2.1.0, run the tests and generate coverage in one command. Each test prepares its own data. Use `./bin/run-coverage` for subsequent runs. ([#175](https://github.com/MageLens/MageLens/pull/175))
- Restore Playwright coverage in DDEV and Warden. Hide the viewer link when no viewer is configured and avoid a spurious command failure during normal DDEV runs. ([#182](https://github.com/MageLens/MageLens/pull/182))
- Group the [demo reports](https://magelens.github.io/MageLens/) by theme and browser runner. The published showcase includes Luma with Cypress and Playwright. ([#181](https://github.com/MageLens/MageLens/pull/181))
- Update Cypress to 16.5.1, HTML-validate to 11.27.0 and PHP code coverage to 14.6.1.

## 1.11.0 - 2026-12-12

- Update Cypress to 16.5.0 for Chromium interception and large-response fixes, browser console and reporter fixes, faster startup and lower memory use, retaining source fixes and all eleven runner regressions.
- Update Playwright to 1.65.2.
- Pin the MageLens PCOV extension and coverage tools to 2.1.4, which adds Linux NTS support for PHP 8.6.
- Update Chrome for Testing to 158.0.8127.88 for the critical Variations input-validation security fix, with verified amd64 and arm64 archives.
- Update Composer in the PHP image to 2.11.3 for code-execution, console-markup and credential-redaction security fixes.
- Restore local installs of Mage-OS 4.0.0 and Magento 2.4.9. The downloaded project allows advisories PKSA-b567-hr8h-6y87 and PKSA-f9j7-4qg7-xnh7 for `predis/predis` until the platforms accept predis 3.7.1 or later.
- Allow new local Mage-OS and Magento installations to resolve `laminas/laminas-filter` 2.x while the pinned platforms require it. Composer still reports [GHSA-322h-373j-vqfm](https://github.com/laminas/laminas-filter/security/advisories/GHSA-322h-373j-vqfm) in audits.
- Update MagentoTemplateCoverage to 2.1.5 to decode interrupted HTML attribute references consistently with parse5.
- Update HTML-validate to 11.24.0, including the fix for catastrophic backtracking when auditing HTML with validation directives and corrected handling of SVG and MathML elements in HTML audits.
- Add `./bin/run-coverage --include-machine-report`, which writes `coverage/report.sqlite`, a versioned SQLite database of every eligible PHP, JavaScript, template and XML unit with its observations, the test attempts that reached each unit when per-test attribution was collected, views for run, module and file totals and uncovered units, the formal `coverage/schema.sql`, and a coverage-database skill for coding agents. Existing exports are unchanged, and runs without the flag write no database. ([#68](https://github.com/MageLens/MageLens/issues/68))
- Add `--measure` to `./bin/run-coverage --include-machine-report`, which records the duration and outcome of each run stage, the runner environment and the size of the collected data in `coverage/report.sqlite` while the run goes on, so failed and interrupted runs keep what was measured. Runs without the flag are unchanged. ([#96](https://github.com/MageLens/MageLens/issues/96))

## 1.10.0 - 2026-11-24

### XML configuration coverage

Open **XML** in the combined coverage report to see which Magento declarations your tests exercised. Each source file shows measured lines and the observed effect of individual declarations. A line counts as covered when at least one declaration on it was exercised. Amber marks lines with both covered and missed declarations. Unmeasured lines are excluded from the percentage. [Explore the demo report](https://magelens-coverage-demo.vitaliyboykostarkon.chatgpt.site/)

| XML source | What the report can show |
| --- | --- |
| `config.xml` and `system.xml` | Scoped configuration values read at runtime and fields rendered in Admin. |
| `events.xml` and `di.xml` | Observer and plugin callbacks reached, preferences selected, virtual types constructed, constructor arguments applied and object lifetimes used, with configuration areas and original source lines. |
| Layout and page layout XML | Handles and instructions that affected page structure, blocks, containers or rendered output. The report identifies limits such as full-page cache responses. |
| `acl.xml` and `menu.xml` | Native ACL decisions and Admin menu items rendered or followed. |
| `routes.xml` and `webapi.xml` | Storefront and Admin controller selection and entry, plus route selection, authorization and service entry for synchronous REST requests. |
| Admin UI component XML | Component creation, preparation and data-provider execution, with separate browser evidence for rendering, actions and AJAX reloads. |
| `crontab.xml` | Schedule evaluation, handler entry and completion. Running a job directly can exercise its handler independently of the schedule. |

Opening or merging an XML file alone earns no coverage. Source details distinguish missed declarations from effects that cannot be attributed. For production DI coverage, run `./bin/deploy-production` to record the compiled configuration before collection. [Coverage guide](https://github.com/MageLens/MageLens/blob/v1.10.0/docs/coverage.md)

### Running tests and sharing reports

- Add CLI tests under `cli/e2e/` or a module’s `Test/Cli/`. Both browser runners run these specs after the browser suite. Use the Magento and pinned n98-magerun2 command helpers to exercise application PHP and supported XML from the command line.
- Inspect per-test attribution for PHP, JavaScript, templates and XML in `coverage/attribution/`. Each retry has its own attempt, and shared setup is recorded as unattributed. These files stay in the local run. ([#72](https://github.com/MageLens/MageLens/issues/72))
- Share an offline report with `./bin/export-coverage`. The default `coverage/share.html` contains metrics and project-relative paths. Add `--include-source` to generate a separate copy with source code. Raw requests and fixture data stay private. README badge updates are opt-in with `--update-readme`.
- Audit selected pages, including signed-in pages, with `mageLensValidateHtml` in Cypress or Playwright. The combined report links findings under **Reports**. Findings do not change the test result. ([#67](https://github.com/MageLens/MageLens/issues/67))

### Compatibility and fixes

- Preserve Hyvä CSP bindings during template collection with MagentoTemplateCoverage 2.1.4. Template execution shows N/A when there are no measurable counters.
- Correct XML source attribution on live requests and after layout warm-up. Large XML exports and runner files with restrictive permissions are now handled.
- Use Chrome for Testing 158.0.8127.36 and PHP 8.4.28. Prebuilt release images are retained for at least three years.
- Restore the missing Prototype dependency on Braintree Admin pages and fix host-side checks with the macOS system Bash 3.2.

**Upgrading an existing installation:** Back up your application data and rerun `./install.sh` with your saved platform, theme and runner flags to install the XML collector and update the runner. Then run `./bin/run-coverage` and open the combined report.

## 1.9.4 - 2026-11-16

- Open the combined coverage report from the URL printed after a successful run. MageLens publishes it through Magento's `pub/media`. ([#52](https://github.com/MageLens/MageLens/pull/52))
- Retain prebuilt images for the latest release, releases from the last 90 days, the five most recent releases, and pinned releases. Installers supporting the expiration protocol fall back to a source build when a release is confirmed expired. ([#45](https://github.com/MageLens/MageLens/pull/45))
- Update Composer in the PHP image to 2.11.2 for archive extraction and credential-handling security fixes.
- Update browser runner runtimes to Node.js 24.22.3 with the November security fixes; install Cypress’s required system libraries on the official multiarch Node base.
- Update the shared Chrome for Testing browser to 157.0.8103.78 with verified x64 and ARM64 archives and the latest security fixes.
- Update PHP code coverage to 14.5.2 to correct nested match executable lines and merged match coverage.
- Update Cypress to 16.3.0 for cookie interception fixes and faster runner startup, retaining source fixes and all eleven runner regressions.

For an existing installation, back up application data and rerun `./install.sh` with your saved platform, theme and runner flags to update dependencies and enable report publication, then run `./bin/run-coverage`.

## 1.9.3 - 2026-11-09

- Publish native PHP/PCOV, Cypress and Playwright images for Linux amd64 and arm64, including Apple Silicon installations.
- Validate all six native images before release and preserve both architectures during registry cleanup.
- Clarify macOS setup and make pull request CI opt-in with the `run-ci` label; full release qualification remains mandatory.

## 1.9.2 - 2026-11-08

- Support Apple Silicon (`darwin/arm64` hosts running `linux/arm64` containers) across all eight Magento Open Source and Mage-OS storefront and browser runner combinations.
- Build Cypress 16.2.1 from source on Linux arm64 with `DISABLE_SNAPSHOT_REQUIRE=1` packaging, Electron arm64 distribution verification, and test fixture pre-fetching to prevent network timeouts.
- Handle Bash 3.2 empty array expansion on macOS in `bin/common` and E2E runner scripts.
- Normalize `linux/aarch64` and `linux/arm64` architecture tags during prebuilt image resolution.
- Update template coverage to 2.0.0 for parse5 security fixes in HTML/PHTML analysis, using the existing Node.js 24 runners.
- Update Cypress code coverage to 4.1.3 and pin patched glob/minimatch dependencies in the coverage toolchain.
- Recover from temporary PIE and Electron download failures during image builds, and verify snapshot tools before packaging Cypress.
- Use stable Chrome for Testing 157.0.8103.38 for Cypress, Playwright and browser recovery checks, with verified Linux x64 and ARM64 archive checksums.

Rerun installation with your saved platform, theme and runner selections to rebuild the browser runner, then regenerate coverage reports.

## 1.9.1 - 2026-11-07

- Update template coverage to 1.5.5 for Acorn 8.19 parsing fixes and Unicode 17/18 identifiers in Alpine, Knockout and template expressions.
- Exercise unpublished template coverage and PCOV changes from pinned source commits in the full draft-PR CI matrix, with matching source provenance and a separate published-package release gate.

Rerun installation with your saved platform, theme and runner selections to update the runner dependencies, then regenerate reports with `./bin/run-coverage`.

## 1.9.0 - 2026-11-06

- Install compatible, digest-pinned Cypress, Playwright and PHP/PCOV images from GHCR, with Cypress patch verification and local PHP user mapping. Use `--build-from-source` to compile locally; older releases and modified image inputs also build from source.
- Reuse bundled runner dependencies when the project lock matches, avoiding a second npm installation.
- Publish images only during releases and retain only the latest successful release. PR builds are discarded, and small CI reports expire after one day.
- Add a one-line bootstrap command that downloads the latest stable MageLens release into an empty directory.

For an existing installation, back up application data and rerun installation with your saved platform, theme and runner flags, then regenerate reports with `./bin/run-coverage`.

## 1.8.2 - 2026-11-06

- Update Playwright to 1.65.0 and template coverage to 1.5.4, with compatibility checks for inert controls, accessible names and authenticated CSP fixtures on Chrome for Testing 156.0.8078.80.

Rerun installation with your saved platform, theme and runner selections to update the runner dependencies, then regenerate reports with `./bin/run-coverage`.

## 1.8.1 - 2026-11-05

### Fixed

- Update PHP code coverage to 14.5.1 so executable statements sharing the opening or closing line of a multiline `match` remain in PHP, HTML and Clover reports.
- Verify both boundaries with real PCOV hits in every E2E installation. Rerun installation with your saved platform, theme and runner selections to rebuild the PHP image.

## 1.8.0 - 2026-11-04

- Use Mage-OS 4.0.0 for new Mage-OS installations. It retains the Magento Open Source 2.4.9 foundation and supports the existing PHP 8.4 image.
- Restore the original session handling source after Cypress coverage runs on both platforms.
- Update Cypress code coverage to 4.1.2 and PHP code coverage to 14.5.0, with compatible HTML, Clover, and PHP line reports.
- Document the tested Windows WSL2 setup for Mage-OS, Luma, and Cypress.
- Simplify CI configuration and run the full matrix for fork pull requests.

For an existing installation, back up application data and rerun `./install.sh` with your saved platform, theme and runner flags. The existing application's Composer lock continues to control its platform dependencies.

## 1.7.0 - 2026-11-02

- Update Magento Open Source to 2.4.9 and Mage-OS to 3.6.0, including the platform security updates.
- Use the same pinned Chrome for Testing build for Cypress, Playwright, warm-up and browser recovery.
- Fix Cypress cookie preservation across navigation and redirects, initialization before application scripts, and configured response timeouts. Local development and CI use the same repaired runner.
- Qualify releases with nine CI installations: all eight Linux combinations plus Mage-OS/Luma/Cypress on Windows. Require complete same-theme report equality, source preservation, isolation and recovery checks before automatic publication. macOS qualification remains deferred.
- Add Dependabot updates for GitHub Actions, npm and PHP report dependencies.

Back up application data before updating. Rerun `./install.sh` with your saved platform, theme and runner flags to rebuild the images, then regenerate reports with `./bin/run-coverage`. An existing application's Composer lock continues to control its platform dependencies.

## 1.6.1 - 2026-10-31

- Update PIE to 1.5.5, fixing unsafe temporary-file handling of failed build output ([GHSA-4538-pqqf-mv67](https://github.com/php/pie/security/advisories/GHSA-4538-pqqf-mv67)). PCOV remains pinned to 2.1.2.
- Include the Elastic License 2.0 and usage guidance already added to the repository.

After updating, rerun `./install.sh` with your existing platform, theme and runner flags to rebuild the PHP image, then run `./bin/run-coverage`.

## 1.6.0 - 2026-10-30

- Remove legacy non-CSP Hyvä support, its package selection and coverage example. `--hyva` continues to install Hyvä CSP.
- Reject `--nocsp` and saved `hyva-legacy` profiles before changing the environment. Back up the application and database, then migrate customizations to CSP in a separate checkout on the same platform with a different Docker project, domain and ports. Keep the old profile and data unchanged; use the previous MageLens release to manage that installation.
- Reduce the complete E2E matrix to eight combinations: Magento Open Source and Mage-OS, Luma and Hyvä CSP, Cypress and Playwright. Retain shared Alpine coverage, CSP enforcement, source preservation and viewer recovery checks.
- Keep the runner display ready between startup checks and desktop clients, preventing intermittent window-manager startup failures.
- Retry temporary Git and Docker download failures during installation; persistent failures still stop setup.

## 1.5.1 - 2026-10-29

- Update Cypress to 16.2.1 for TLS verification, compressed HTTPS responses and test reliability fixes.
- Update the Docker Magento foundation to 53.2.0, retaining the patched PHP 8.4.27 base.
- Update template coverage to 1.5.3, with Node.js 24 and 26 compatibility checks. MageLens runners continue to use Node.js 24.22.1.
- Prepare Admin login assets before Blog scenarios, avoiding cold asset-generation timeouts on fresh installations.

After updating, rerun `./install.sh` with your platform, theme and runner flags, then `./bin/run-coverage`.

## 1.5.0 - 2026-10-27

- Choose an isolated Docker project during installation with `--project-name NAME`. The saved name is used by installation, coverage and service commands; existing installations reject name changes that would select different application data.
- Measure Hyvä Alpine listeners with PHP-generated event names, including gallery and price updates, at their original PHTML lines.
- Preserve modifier-only listeners such as `@submit.prevent` without unsupported-directive warnings or invented expression coverage.

After updating, rerun `./install.sh` with your platform, theme and runner flags, then `./bin/run-coverage` to regenerate coverage reports. Keep the existing Docker project name when reusing application data.

## 1.4.2 - 2026-10-23

- Update both Cypress and Playwright runners to Node.js 24.22.1, including the October security fixes for Brotli, TLS and DNS.

After updating, rerun `./install.sh` with your platform, theme and runner flags, then `./bin/run-coverage`.

## 1.4.1 - 2026-10-22

- Update PHP to 8.4.27, with its base image selected through `PHP_IMAGE` in `dependencies.yaml`.

After updating, rerun `./install.sh` with your platform, theme and runner flags, then `./bin/run-coverage`.

## 1.4.0 - 2026-10-20

- Install Mage-OS with `./install.sh --mageos`, without Magento Marketplace credentials. Magento Open Source remains the default.
- Combine `--mageos` with Luma, Hyvä CSP or legacy Hyvä, using Cypress or Playwright. Coverage reports and the live viewer work the same way on either platform.
- Retry interrupted Composer package downloads automatically, reusing packages already downloaded.
- Keep page-change animations disabled in both browser suites for consistent navigation, including Mage-OS Admin pages.
- Keep Blog Admin navigation working with Mage-OS's fixed sidebar in Cypress scenarios.
- Check all twelve platform, storefront and browser runner combinations with `npm run test:e2e:matrix`, including source preservation, coverage reports and viewer recovery after restarts.

After updating, rerun `./install.sh` with your platform, theme and runner flags, then `./bin/run-coverage`. For a new Mage-OS environment with Hyvä CSP and Playwright, use `./install.sh --mageos --hyva --playwright` in a separate directory with its own Docker project and ports. Changing an existing installation between Magento and Mage-OS is not supported.

## 1.3.3 - 2026-10-20

- Watch both Cypress and Playwright through the same read-only noVNC viewer. Warm-up and tests run with a visible browser inside Docker, using the same start, stop, and coverage commands.
- Use `./bin/runner COMMAND` for tools in the selected test container, and `npm run coverage` as an optional host-side alias for `./bin/run-coverage`. The existing `npm run cy:coverage` alias still works.
- Configure the viewer with `RUNNER_VIEW_PORT`. Existing `CYPRESS_VIEW_PORT` settings remain supported for either runner.
- Check viewer access and browser recovery after container restarts in all six theme/runner E2E flows.

After updating, rerun `./install.sh` with your existing theme and runner flags (for example, `./install.sh --hyva --playwright`), then run `./bin/run-coverage`. This rebuilds the runner with the shared viewer and preserves existing application data.

## 1.3.2 - 2026-10-18

- PHP coverage now counts executable PHP lines without counting emitted HTML or inline JavaScript as PHP execution.
- PHP source reports display the original files and reject sources changed since collection. Unvisited PHP files remain included.
- The coverage overview and JSON summary identify unsupported template directives and other measurement gaps.
- PHP report labels identify the selected browser runner.

## 1.3.1 - 2026-10-18

- Add `withCoverage(test)` to preserve existing Playwright fixtures while collecting PHP, JavaScript and template coverage.
- Keep external suite selection explicit in the project configuration. External test directories do not change MageLens’s default fixture or path aliases.

## 1.3.0 - 2026-10-18

- Make `--hyva` install the CSP theme with enforced storefront script policy. Use `--hyva --nocsp` for the legacy theme with either runner.
- Support CSP-compatible Blog flows, Alpine bindings and inline template coverage. Keep script policies enabled during Cypress checks.
- Keep instrumented templates functional during unmeasured warm-up in both runners.
- Update template coverage to 1.5.0, linking PHP-rendered JavaScript to child template source files and distinguishing empty, unresolved and unobserved output.
- Verify child-template source attribution, executed functions and uncovered branches in all six Luma/Hyvä CSP/legacy Hyvä and Cypress/Playwright installation checks.

## 1.2.0 — 2026-10-18

- Updated Magento template coverage to 1.3.0. HTML/PHTML bindings, template expressions and inline scripts now share the template report, with script functions and branches mapped to original source lines. PHP executable lines remain in the PHP report.
- JavaScript reports contain whole `.js` files and use statement percentages, with separate application and bundled-library views.
- Added optional vendor coverage roots and explicit JavaScript distribution selection in `coverage.config.json`, including a Hyvä example and checks for required runtime assets.
- Rebuilding Playwright reports no longer counts previously merged hits twice. Stale JavaScript instrumentation is rejected.

After updating, rerun `./install.sh` with your selected theme and runner flags, then `./bin/run-coverage` to regenerate instrumentation and reports. Remove the retired `javascript.inline` option from existing coverage configurations.

## 1.1.0 — 2026-10-17

- Added four exclusive installation modes: Luma/Cypress by default, `--hyva` for Hyvä, `--playwright` for Playwright, or both flags together.
- Each installation includes only its selected runner, browser cache, and tooling. Playwright installations omit the Cypress desktop viewer.
- `./bin/run-coverage` uses the saved runner selection and generates PHP, JavaScript, and template reports with either runner.
- Added execution coverage for regular Hyvä/Alpine directives in PHTML while preserving original PHP source lines.
- `npm run test:e2e:matrix` checks all four combinations in separate temporary installations, including Playwright coverage probes and generated coverage reports.
- The bundled Blog supports Hyvä and provides equivalent publishing, moderation, validation, permissions, and storefront scenarios in both browser runners.
- The installation matrix verifies all seven scenarios in every mode and compares coverage for shared application code.
- Updated Magento template coverage to 1.2.0 from npm.

When updating from v1.0.14, replace the MageLens project files and rerun `./install.sh` to refresh dependencies and assets, then run `./bin/run-coverage`. The default remains Luma/Cypress. Add `--hyva`, `--playwright`, or both flags to select another combination, and repeat those flags whenever you rerun the installer.

## 1.0.14 — 2026-10-17

- Updated Cypress to 16.2.0, the Node 24 runner image to 24.22.0, PIE to 1.5.2, and PHP code coverage to 11.0.12.
- Updated Magento template coverage to 1.1.2, preserving Prototype DOM extensions on Admin pages. Retired the Admin form patch while retaining automatic recovery for interrupted older runs.
- Centralized the Cypress coverage adapter, Istanbul libraries, and nyc versions in `dependencies.yaml`, alongside the existing browser dependencies.
- Added `npm run test:e2e` for a clean temporary Magento install, real Cypress execution, and validation of all generated coverage reports, using container-only HTTPS.

When updating from v1.0.13, replace the project files and rerun `./install.sh` to install the updated dependencies and refresh published assets, then run `./bin/run-coverage`.

## 1.0.13 — 2026-10-11

- PHP, JavaScript, and HTML template coverage now excludes directories named `Test` or `Setup` from report totals.

When updating from v1.0.12, replace the project files and run `./bin/run-coverage` directly; rerunning the installer is unnecessary. The next run refreshes the coverage scope and browser instrumentation automatically.

## 1.0.12 — 2026-10-09

- Updated Magento template coverage to 1.1.1 so instrumented Underscore and Magento literal templates render safely while the execution collector is unavailable.
- Cypress reconnects restore a deleted template execution helper in retained documents.

When updating from v1.0.11, replace the project files and rerun `./install.sh` once to install the updated template coverage dependency, then use `./bin/run-coverage` as usual.

## 1.0.11 — 2026-10-06

- JavaScript coverage excludes Cypress specs and support directories from instrumentation and report totals, including stale records from older releases.
- Unvisited application JavaScript still contributes zero-hit coverage, and source integrity checks still include test files.

When updating from v1.0.10, replace the project files and run `./bin/run-coverage` directly; rerunning the installer is unnecessary. The next run rebuilds instrumentation automatically.

## 1.0.10 — 2026-10-06

- Homepage warm-up no longer times out because Magento initialization markers remain after assets have finished loading. Unfinished browser requests and RequireJS modules still block preparation and produce diagnostics.

When updating from v1.0.9, replace the project files and run `./bin/run-coverage` directly; rerunning the installer is unnecessary.

## 1.0.9 — 2026-10-06

- Reinstalling recreates PHP-FPM before Composer setup, allowing recovery from unhealthy containers and stale source mounts.
- Installation failures now show Docker health-check results and PHP socket connection errors alongside container logs.

If installation failed at PHP-FPM startup, replace the project files and rerun `./install.sh`. Existing source, Composer credentials and database volumes are retained.

## 1.0.8 — 2026-10-06

- `./bin/run-coverage` automatically warms the storefront homepage and its dynamic assets before testing, reducing first-run timeouts after installation or an asset refresh.
- Warm-up has bounded timeouts and reports unfinished requests and RequireJS modules when preparation fails.
- Coverage starts afterward in a fresh browser session, with the existing test timeouts and two-command workflow.

When updating from v1.0.7, replace the project files and run `./bin/run-coverage` directly; rerunning the installer is unnecessary.

## 1.0.7 — 2026-09-27

- Demo tests wait for asynchronous storefront and theme templates to render before checking the page.
- An interrupted Admin scenario no longer changes the storefront scenario's expected article count.

When updating from v1.0.6, replace the project files and run `./bin/run-coverage` directly; rerunning the installer is unnecessary.

## 1.0.6 — 2026-09-27

- Coverage runs reuse running services and unchanged browser instrumentation. They no longer restart containers, rewrite Magento configuration, or clear caches and static assets automatically.
- Use `--start`, `--refresh-cache`, `--refresh-assets`, and `--restart-php` when needed. Options can be combined.
- Coverage settings are explicit in `docker/php/env.php.sample` and merged into Magento's `env.php` during installation. HTML/PHTML and browser assets run without minification.
- Cypress uses your configured HTTPS domain. Source edits and selected theme changes are picked up without restarting PHP.

For an existing installation, rerun `./install.sh` once after updating, then use `./bin/run-coverage` as usual.

## 1.0.5 — 2026-09-27

- The Cypress runner recovers after an interrupted container shutdown, including during installation's SSL restart.
- Installation and coverage commands print service logs when a required container fails to start.

## 1.0.4 — 2026-09-27

- The bundled demo now selects its real storefront theme when no theme is configured. Reinstalling preserves your theme choices.
- PHP, JavaScript, and template reports follow the selected local themes and their parents. Inactive themes and `vendor` are excluded.
- Theme-specific demo content no longer prevents using another storefront theme.
- Static assets retain coverage instrumentation across repeated requests, fixing missing JavaScript and template hits.
- Magento's first-use generated classes no longer invalidate an otherwise valid PHP report.
- The storefront CSRF test now checks the rejection redirect without consuming its error message.
- Setup and patch documentation is shorter, and installation archives omit maintainer tests and release automation.
