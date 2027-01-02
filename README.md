<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

<p align="center">
  <img src="compose/assets/magelens.svg" alt="MageLens logo" width="320">
</p>

# MageLens: Magento 2 and Mage-OS full stack coverage with Docker

**See which PHP, JavaScript and templates your tests execute, and which Magento XML declarations take effect.** MageLens collects full stack coverage from end-to-end and functional tests on Magento Open Source and Mage-OS. Create a local store with Docker Compose or connect to an existing Warden or DDEV store.

**[Website](https://magelens.dev/)** · [Real-world Magento E2E coverage guide](https://magelens.dev/guides/parallel-magento-e2e-coverage/)

> **[View the live demo reports](https://magelens.github.io/MageLens/)** to explore covered, uncovered and unmeasured lines on Luma and Hyvä CSP with Cypress and Playwright.

Run the installer, run the tests, and open one report to see which parts of your application executed. PHP, Composer, Node, the selected browser runner, and reporting tools run in containers.

To try Blog, Wishlist and Compare Products locally, [install the demo](#docker-compose) with `./install.sh --demo`. The command runs the tests and prints the coverage report URL. [Trace the demo actions to their template lines](compose/docs/coverage.md#prepare-browser-fixtures). See the [demo qualification instructions](tests/README.md#qualify-a-demo-combination) to reproduce an exact combination.

<!-- coverage-badges:start -->
<!-- coverage-badges:end -->

## Why MageLens?

MageLens grew out of a real-world Magento project with **600+ E2E tests**, where coverage helped uncover forgotten features, broken functionality, and legacy template overrides the tests never exercised.

The project observed **low coverage overhead and near-native performance** while measuring PHP, JavaScript and templates. MageLens also shows which XML declarations a scenario exercised, from a storefront layout block to an Admin ACL check.

Use the same browser-based flows for **functional testing** by mocking external integrations such as ERP, shipping and tax services. This keeps tests independent of those services and helps provide faster pull request feedback. For release testing, run end-to-end scenarios against the integrations you need to validate.

## Quick start

| Your setup | Start here |
| --- | --- |
| Create a local store with Docker Compose (Mark Shust) | [Docker Compose](#docker-compose) |
| Keep my existing Mark Shust project | [Copy a running store](#copy-a-running-mark-shust-project) |
| Keep your existing Warden store | [Warden](#warden) |
| Keep your existing DDEV store | [DDEV](#ddev) |

### Docker Compose

On Linux, Windows with WSL2, or macOS with Apple Silicon, choose one of the following commands.

For the **latest stable release**, run the bootstrap one-liner in an empty directory. The explicit `--mageos` flag avoids the Marketplace credential prompt on releases that default to Magento Open Source.

```bash
bash -c "$(wget -qO- https://raw.githubusercontent.com/MageLens/MageLens/main/bootstrap.sh)" -- --mageos
```

To **install the demo from this checkout**, run the following command from `compose/`. In a standalone installation, run it from the directory containing `install.sh`.

```bash
./install.sh --demo
```

The installer adds the pinned Mage-OS Blog and SampleTests, runs your selected browser suite and generates `coverage/index.html`. Each test prepares its own data. Use a disposable local shop. It uses Mage-OS and needs no Magento Marketplace keys. For Playwright, use `./install.sh --playwright --demo`. For Hyvä CSP, add `--hyva`; this also installs the Blog's Hyvä module and needs no Hyvä keys. For Magento Open Source, add `--magento`.

To run the demo on the [latest stable release](https://github.com/MageLens/MageLens/releases/latest), add `--demo` to the bootstrap command in an empty directory.

```bash
bash -c "$(wget -qO- https://raw.githubusercontent.com/MageLens/MageLens/main/bootstrap.sh)" -- --mageos --demo
```

To select a specific release or prerelease, prefix the command with `MAGELENS_VERSION=TAG`, replacing `TAG` with its published tag.

When upgrading an existing installation, repeat its platform, theme, runner and mode flags to install the PHP extension required for XML coverage.

New installations use PHP 8.5 by default. Add `--php 8.4` to select PHP 8.4. Reinstalling keeps the saved PHP series. For older profiles, MageLens checks the installed container and saved build inputs, with PHP 8.4 as the fallback. Use `--php 8.5` to switch an existing installation. PHP 8.6 is planned.

Installation pulls compatible, digest-pinned Cypress or Playwright and PHP/PCOV images from GHCR when the checkout matches a published release. PHP applies a small local UID/GID layer. Use `./install.sh --build-from-source` (with your platform, theme, runner and mode flags) to build everything locally. Unpublished or modified image inputs and unsupported architectures fall back to source builds; registry or provenance failures stop installation. Linux amd64 and arm64 images are published, including native images for Apple Silicon. GHCR retains prebuilt images for at least three years (1,096 days) after a MageLens release is published. The Latest stable release, the five most recent stable releases, pinned releases, and published prereleases keep their images beyond that window. Checkouts without published images or with modified inputs build from source. Application packages, credentials and databases remain local. Custom npm dependencies are installed when the project lock differs from the bundled dependencies.

In this checkout, `./install.sh` defaults to Mage-OS with Luma and Cypress. Add `--magento` to install Magento Open Source. The installer asks for your Magento Marketplace keys unless they are already saved. On Linux and Apple Silicon macOS, both platforms are tested with every storefront and browser runner combination:

| Mage-OS | Magento Open Source | Storefront | Browser runner |
| --- | --- | --- | --- |
| `./install.sh` | `./install.sh --magento` | Luma | Cypress |
| `./install.sh --hyva` | `./install.sh --magento --hyva` | Hyvä CSP | Cypress |
| `./install.sh --playwright` | `./install.sh --magento --playwright` | Luma | Playwright |
| `./install.sh --hyva --playwright` | `./install.sh --magento --hyva --playwright` | Hyvä CSP | Playwright |

In this checkout, `./install.sh` defaults to **Fast mode**. Magento compiles code and deploys static files in production mode. Cypress hides its Runner UI during warm-up and tests. Run `./bin/deploy-production` after code changes.

For development, add `--debug` to any installation command above. **Debug mode** keeps Magento in developer mode and shows the Cypress Runner UI. Repeat `--debug` when reinstalling to keep Debug mode. Omitting it or running `./bin/deploy-production` switches the installation to Fast mode.

On Windows, run the commands from Ubuntu 24.04 under WSL2 and keep the project in the Linux filesystem. Use `--mageos --container-only` after the bootstrap command’s `--` separator to select the Mage-OS, Luma, and Cypress profile tested in Windows CI.

On macOS with Apple Silicon (Intel Macs are not supported), run the commands with Docker (Docker Desktop or Colima with vz virtualization, e.g. `colima start --vm-type vz --cpu 4 --memory 8`). Compatible installations use the published native `linux/arm64` images, subject to the image selection and source-build conditions above. Keep the project within your user home directory so the Docker engine can mount workspace files.

Each installation includes its selected runner and browser, with the same live viewer for Cypress and Playwright. Both run entirely in Docker. The installer saves the platform, theme, runner and mode. `./bin/run-coverage` uses those selections and stops if Magento’s mode differs. Repeat the theme, runner and mode flags when reinstalling; without a platform flag, the installer keeps the saved platform. The defaults for new installations are Mage-OS, Luma, Cypress and Fast mode.

To switch runners or repair a runner mismatch, rerun `./install.sh` with `--runner=cypress` or `--runner=playwright` and the original installation options, including `--demo` for a demo. If the saved platform, installation kind or checkout is unclear, restore this checkout's verified profile backup first. Keep the existing Docker project and database.

Automated browser scenarios disable page-change animations for consistent navigation on both platforms.

Mage-OS is downloaded from its public Composer repository without Magento Marketplace keys. Use a separate directory and Docker project for each platform; `--mageos` and `--magento` do not convert an existing installation.

Hyvä replaces the active storefront theme. Magento's bundled Luma/Blank packages remain part of Magento; the installer does not remove core files. Hyvä is downloaded only for `--hyva`.

All eight combinations install their coverage dependencies from npm.

`--hyva` installs `Hyva/default-csp` and enforces its storefront script policy.
The bundled Luma fallback checkout keeps its existing script policy; licensed Hyvä Checkout is a separate product. CSP-aware template coverage
keeps bindings and inline scripts in the template report and whole `.js` files in
the JavaScript report. Cypress preserves script CSP directives and adds its own
nonce; Playwright tests the original policy. See [Cypress CSP behavior](https://docs.cypress.io/app/references/content-security-policy).

Legacy non-CSP Hyvä is no longer supported. `--nocsp` and saved `hyva-legacy` profiles stop with migration guidance before changing the environment. Back up the existing application and database, then migrate customizations to Hyvä CSP in a separate checkout using `--hyva`, the same platform flag, and a different Docker project, domain and ports. Keep the old profile, project name and data unchanged; use the previous MageLens release to manage that installation.

See the [release notes](CHANGELOG.md) for changes in this version.

To rerun the demo, or to generate coverage after adding your own browser specs, use the following command.

```bash
./bin/run-coverage
```

Coverage runs reuse the running environment and automatically warm the storefront homepage before starting tests in a fresh browser. Cache cleaning, asset refreshes and restarts are [optional arguments](compose/docs/coverage.md#run-lifecycle); use `--start` if services are stopped.

The installer asks for a test domain, defaulting to `magelens.test`, and saves it as `APPLICATION_DOMAIN` in `.env`. It downloads your selected platform, dependencies, and the runner’s browser; allow several minutes. To use an existing project, [copy its source before installing](#copy-a-complete-magento-project).

With the default domain and ports:

| Open | Location |
| --- | --- |
| Magento storefront | https://magelens.test/ |
| Magento Admin | https://magelens.test/admin/ |
| Blog with `--demo` | https://magelens.test/blog/ |
| Live test runner (Cypress or Playwright) | https://magelens.test:6080/ |
| Combined coverage report, after a coverage run | https://magelens.test/media/coverage/index.html |

Fresh installations create the Admin account `application` / `ApplicationOnly123456!`.

Open the live runner before starting `./bin/run-coverage` to watch either runner's browser through noVNC. The viewer is read-only. Use your selected domain in these URLs if you changed it during setup.

### Copy a running Mark Shust project

Leave the original store running. In an empty directory beside it, use the bootstrap command with a release that includes `--from-markshust`. Pass the Docker Magento root containing `compose.yaml`, one level above `src/`.

```bash
bash -c "$(wget -qO- https://raw.githubusercontent.com/MageLens/MageLens/main/bootstrap.sh)" -- --from-markshust ../my-shop
```

In a fresh MageLens workspace, run `./install.sh --from-markshust ../my-shop`. Add `--dry-run` to preview the detected store, destination, domain and ports. Add `--debug` for development or `--playwright` for Playwright. The installer detects PHP and the platform and keeps the configured storefront theme. Add `--magento` or `--mageos` to confirm the platform: the installer stops before copying if the store uses the other one.

Use a trusted local Magento Open Source, Adobe Commerce or Mage-OS installation with PHP 8.4 or 8.5, installed Composer dependencies matching the lock, and one running `app`, `phpfpm` and MariaDB `db` service. The web and PHP services must see the same application at `/var/www/html` through the standard `src/` binds or Docker volumes. Use local media and a single InnoDB database on `db`. The installer checks for stored procedures, functions and scheduled events using the local MariaDB root account. If the schema contains any of these objects, or the project uses remote services or custom mounts, [copy the project manually](#copy-a-complete-magento-project).

MageLens copies the running PHP container’s application tree, including uncommitted changes visible there, modules, themes, vendor packages, Composer lock and media. It skips Git history, Composer credentials and generated caches. It streams the database into a separate Docker project with its own volumes and ports. Avoid changing files or running schema upgrades during the copy.

MageLens preserves `src/app/etc/env.php` byte for byte. Magento runs with a separate, writable `.runtime/markshust/env.php` derived from that file, with local database, cache, search, queue, URL and coverage settings. The runtime file keeps the encryption keys resolved by the source PHP container, including keys supplied through environment variables. Keep both files private. Review external integrations before using the copy.

Open the printed HTTPS URL and edit the new `src/`. Run `./bin/run-coverage` after adding a first spec if needed. The two stores do not sync. Use `bin/mysql` in MageLens to query or import into the copied database. Stop the copy with `./bin/application-compose stop` in MageLens.

After migration you can stop the original store. For maintenance, including changes to `vendorRoots`, run `./install.sh` without `--from-markshust`. Repeat your runner, mode and `--container-only` flags as applicable. MageLens refreshes the scoped store URLs and detects Hyvä CSP from the default store view’s theme and parent themes. You can omit `--hyva` on migrated stores.

If migration is interrupted, keep the workspace and repeat the same options with `./install.sh`. Check for active runs before removing a stale `.runtime/workflow.lock`. MageLens reuses the copied source and completed import. An interrupted import uses a fresh schema on retry and leaves partial data in the destination volume. Repeating a completed migration leaves local edits and data alone. If you repeat the command with a platform flag and the installation profile is missing, restore `.runtime/install-profile` from backup first. Use a fresh directory for a new snapshot.

### Use an existing store

Warden and DDEV run Playwright or Cypress against an already installed local Magento or Mage-OS store. Download the source archive of a [MageLens release](https://github.com/MageLens/MageLens/releases) that includes the adapter and extract it outside the store. Run the adapter from the archive’s `compose/` directory. It prepares the coverage tools on the first run. CI exercises Warden 0.16.1 and DDEV 1.25.6 with Playwright and Cypress on Linux with PHP 8.4 and Luma.

Use a bind-mounted development store with a working HTTPS storefront. Set Magento to developer mode and disable the `full_page` and `block_html` caches, static file signing, and asset merging, minification, and bundling. Add your Playwright specs to `playwright/e2e/` in MageLens or `Test/Playwright/` in a store module. Import the [MageLens Playwright fixture](compose/docs/coverage.md#use-your-project) so the browser run collects coverage. For Cypress, add your specs to `cypress/e2e/` in MageLens or `Test/Cypress/` in a store module.

Both adapters temporarily restart the store’s services for coverage and restore them when the run finishes. Neither adapter exposes the live viewer. Open `coverage/index.html` in the MageLens directory. If a run is interrupted and restoration is incomplete, run the adapter command with only the store path and `--restore` after it stops.

### Warden

Start the local store with [Warden](https://docs.warden.dev/installing.html). Set `WARDEN_VARNISH=0` and stop any running Varnish service for this store. Have `flock` available and run as the same numeric user as Warden PHP. From MageLens’s `compose/` directory, pass the absolute path to the folder containing the store’s Warden `.env`.

```bash
./bin/warden-coverage /absolute/path/to/warden-store
```

Add `--cypress` to run the Cypress specs instead of Playwright.

```bash
./bin/warden-coverage /absolute/path/to/warden-store --cypress
```

### DDEV

Start the local store with `ddev start`. Use a bind-mounted project with Mutagen disabled and no existing Mutagen session or sync volume. Have `flock` or Perl available and run as the same user as DDEV. From MageLens’s `compose/` directory, pass the absolute path to the Magento root containing `.ddev/config.yaml`. [DDEV installation](https://docs.ddev.com/en/stable/users/install/ddev-installation/)

```bash
./bin/ddev-coverage /absolute/path/to/ddev-store
```

Add `--cypress` to run the Cypress specs instead of Playwright.

```bash
./bin/ddev-coverage /absolute/path/to/ddev-store --cypress
```

## Requirements

These requirements apply when MageLens creates the store with Docker Compose.
- Docker Engine/Desktop with Compose **2.24.4+**, running Linux containers; Git, Bash, wget, OpenSSL and tar. The first use of a Core host tool needs network access. Later runs verify and reuse the archive in `${XDG_CACHE_HOME:-$HOME/.cache}/magelens/core`.
- See the [wiki roadmap](https://github.com/MageLens/MageLens/wiki/Roadmap) for official host support and the configurations tested in CI.
- Allocate at least **6 GB RAM** to Docker (8 GB recommended) and roughly **15 GB free disk** for the first build.
- Internet access for container images, Composer/npm dependencies, and the selected browser download.
- Magento Marketplace public/private keys for `repo.magento.com` when installing Magento Open Source. Mage-OS does not require them. Copied projects may require credentials for their own private packages.
- Free local ports **80** and **443**, plus **6080** for the live test viewer. Configure `APPLICATION_PORT`, `APPLICATION_HTTPS_PORT`, and `RUNNER_VIEW_PORT` in `.env` to use different ports. Existing `CYPRESS_VIEW_PORT` settings still work for both runners; `RUNNER_VIEW_PORT` takes precedence when set.

Magento Open Source installation uses Mark Shust's `bin/setup-composer-auth`. It reuses Composer credentials from the container or host, or asks for **Username** (public key) and **Password** (private key). Credentials are stored in the local `composerdata` Docker volume. Mage-OS skips this step. To configure Marketplace credentials separately after the PHP service starts, run `bin/setup-composer-auth`.

Fresh Magento Open Source 2.4.9 downloads require Predis 2.x. For local development, the installer allows four advisories affecting [persistent connections](https://github.com/predis/predis/security/advisories/GHSA-76pm-m236-89rf), [client options](https://github.com/predis/predis/security/advisories/GHSA-wq5p-q267-q2qv), [TLS on discovered nodes](https://github.com/predis/predis/security/advisories/GHSA-694h-p8j6-pw4j) and [MONITOR parsing](https://github.com/predis/predis/security/advisories/GHSA-8hxw-46gv-qcm9). Keep persistent connections disabled and use trusted local Redis settings. Run `bin/composer audit` to review the risks for your application. MageLens leaves copied projects’ advisory settings unchanged.

By default, the installer adds the domain to your hosts file and uses Mark Shust's SSL tools to configure a trusted local HTTPS certificate. These steps request your system password when needed. With `--container-only`, the installer creates a self-signed certificate for the containers. The application and live viewer bind to `127.0.0.1`.

## Coverage reports

`./bin/run-coverage` runs the selected browser suite and any configured CLI tests. The combined index links to four reports.

| Coverage | What it measures | Local report |
| --- | --- | --- |
| PHP | Executable PHP lines in `.php` and `.phtml` files reached by Magento HTTP requests or CLI tests, shown against your original source | `coverage/php/index.html` |
| JavaScript | Statements in whole `.js` files, collected with Istanbul and the selected runner | `coverage/js/index.html` |
| Templates | HTML/PHTML bindings, template expressions and inline scripts, with script functions, branches and DOM presence reported separately | `coverage/templates/index.html` |
| [XML configuration](compose/docs/coverage.md#xml-configuration-coverage) | Original XML lines with observed effects, such as a configuration read, plugin callback, rendered layout block or selected route | `coverage/xml/index.html` |

PHP coverage excludes emitted HTML and inline JavaScript. Template warnings identify unsupported directives, scripts or PHP-generated output. When a warning is present, the template percentage covers only the parts MageLens can measure.

After a successful run, open the URL printed by `./bin/run-coverage` for the combined view. It uses your configured Magento storefront URL and serves the complete report through `pub/media/coverage`. You can also open `coverage/index.html` directly on your machine. A successful full run refreshes the test, PHP, JavaScript, template and XML SVG badges in `coverage/badges/`. Pass `--update-readme` to update the badge section in this README. The combined index and `coverage/summary.json` include the XML percentage. Completed suites with failed tests still publish the report and badges. `./bin/run-coverage` then exits with an error naming the failed suites. Interruptions, a broken CLI relay or inconsistent execution results prevent publication and leave the README unchanged.

To share coverage, run `./bin/export-coverage` and send only **`coverage/share.html`**. This standalone report contains coverage metrics and project-relative file paths. Keep the full `coverage/` directory private because it contains raw requests and test fixture data. [Export options](compose/docs/coverage.md#reports-and-artifacts)

MageLens scans application modules under `src/app/code/` and selected storefront and Admin themes and their local parents under `src/app/design/`. Composer packages can be included explicitly using `vendorRoots` in [coverage.config.json](compose/coverage.config.json). Directories named `Test`, `Setup`, `node_modules` or `tailwind`, browser specs and support directories are excluded. The theme scope is resolved from Magento on each run; unrelated inactive themes and vendor packages remain excluded. Unexecuted eligible files remain uncovered. A measured XML line counts as covered when at least one declaration on it has runtime evidence. Unmeasured lines are listed separately and excluded from the percentage.

For CI, scripts and coding agents working with a private repository, run `./bin/run-coverage --include-machine-report` to generate `coverage/report.sqlite`. Anyone with access to the installation’s report URL can download the database and, when per-test attribution was collected, query which tests reached a file. Add `--measure` to also record how long each stage of the run took. [Coverage database](compose/docs/coverage.md#coverage-database)

Tests can also call `mageLensValidateHtml` to audit the HTML source of selected pages. The findings appear in a separate **Reports** section of the combined view; see [HTML validation](compose/docs/coverage.md#html-validation).

Read the [coverage guide](compose/docs/coverage.md) for collector configuration, report semantics and test fixtures. The [XML coverage wiki](https://github.com/MageLens/MageLens/wiki/XML-Configuration-Coverage) summarizes supported Magento XML families.

## Magento environment

MageLens extends the Compose services from the selected [Mark Shust Docker Magento](https://github.com/markshust/docker-magento) release with local mounts and coverage tooling. That release selects the PHP build recipe, nginx, MariaDB, OpenSearch, and the cache service. PHP is built from the official base for the selected PHP series. A separate image supplies the selected runner and its live desktop.

The selected platform is installed through Composer. Its modules, framework, and themes live in `src/vendor/magento/` for Magento Open Source or `src/vendor/mage-os/` for Mage-OS; client modules live in `src/app/code/`. Fast mode runs them in production mode with compiled code and deployed static assets. Debug mode generates code and static assets on demand. Page and block caches are disabled for coverage collection in both modes.

The coverage configuration is explicit in [docker/php/env.php.sample](compose/docker/php/env.php.sample). Installation merges this fragment into `src/app/etc/env.php`, preserving credentials and unrelated settings. HTML/PHTML and browser assets run without minification.

Following Mark Shust's development setup, MageLens installs [DisableTwoFactorAuth](https://github.com/markshust/magento2-module-disabletwofactorauth) as a Composer development dependency and turns off Admin 2FA for this local environment. Your browser tests can sign in with the Admin username and password.

## Dependency versions

Edit **[dependencies.yaml](compose/dependencies.yaml)**, then rerun the installer with your platform, theme, runner and mode flags. For Luma/Cypress in Fast mode:

```bash
./install.sh
```

This is the single place to choose the main dependency versions:

| Component | YAML setting |
| --- | --- |
| Magento Open Source | `MAGENTO_VERSION` |
| Mage-OS | `MAGEOS_VERSION` |
| Mark Shust Docker Magento PHP recipe and service images | `MARKSHUST_DOCKER_MAGENTO_VERSION` |
| Official PHP 8.5 and 8.4 base images | `PHP_IMAGE`, `PHP_IMAGE_84` |
| Composer in the PHP image | `COMPOSER_VERSION` |
| [PCOV fork](https://github.com/MageLens/PCOV) and php-code-coverage | `CORE_VERSION` |
| OpenTelemetry PHP extension for XML runtime hooks | `OPENTELEMETRY_VERSION` / `OPENTELEMETRY_SHA256` |
| Cypress | `CORE_VERSION` (includes the compatible source build) |
| Playwright | `CORE_VERSION` |
| n98-magerun2 for CLI tests | `MAGERUN_VERSION` / `MAGERUN_SHA256` |
| Hyvä CSP theme | `HYVA_VERSION` |
| Cypress JavaScript coverage adapter | `CORE_VERSION` |
| Istanbul coverage data / instrumentation | `ISTANBUL_LIB_COVERAGE_VERSION` / `ISTANBUL_LIB_INSTRUMENT_VERSION` |
| Istanbul report CLI (nyc) | `NYC_VERSION` |
| [HTML validation](compose/docs/coverage.md#html-validation) engine (html-validate) | `HTML_VALIDATE_VERSION` |
| [Magento template coverage](https://github.com/MageLens/MagentoTemplateCoverage) | `TEMPLATE_COVERAGE_VERSION` |
| Cypress runner's Node and browser system dependencies | `RUNNER_IMAGE` |
| Playwright runner’s Node base image | `PLAYWRIGHT_RUNNER_IMAGE` |

Use exact release versions and keep values quoted. `RUNNER_IMAGE` is an image with a version tag. PHP images use `php:X.Y.Z-fpm-bookworm`, optionally pinned with `@sha256:<digest>`. Choose a PHP version supported by both the selected Mark Shust release and your platform. The defaults pair Magento Open Source 2.4.9 and Mage-OS 4.2.0, which share the same Magento foundation.

MageLens Core compiles PCOV from source during the PHP image build. The service update includes MariaDB 11.8. Back up your database and review the upgrade before rerunning the installer with your saved platform, theme, runner, PHP and mode selections.

The installer updates `package.json` and `package-lock.json` for your selected runner and coverage tools. You do not need to install Cypress or Playwright separately. Hyvä upgrades also require a matching package list in `docker/php/hyva-packages.json` for the selected `HYVA_VERSION`.

After changing versions, run `./bin/run-coverage` to check your tests and regenerate reports. For automated environments, `./install.sh --container-only [domain]` uses self-signed HTTPS without changing host DNS or certificate trust.

Select Playwright during installation with `./install.sh --playwright`, then use `./bin/run-coverage`. Import `test` and `expect` from `playwright/support.cjs` in project specs under `playwright/e2e/` or module `Test/Playwright/` directories. Cypress remains the default. Both runners produce the same four coverage reports and verify the original sources.

For installations created by MageLens, changing `MAGENTO_VERSION` updates Magento Open Source; changing `MAGEOS_VERSION` updates Mage-OS. Updates preserve client modules, configuration, media, and the database. Installation stops if an update conflicts with local edits. Back up the database before upgrading; application setup can change its schema. Downgrades and switching platforms require a separate checkout and database.

For a copied project, manage Magento dependencies through its own `composer.json` and `composer.lock`. Review the [Cypress compatibility patches](compose/patches/cypress/README.md) when changing Magento versions.

## Repository layout

The installable project lives in [`compose/`](compose/). For a fresh contributor checkout, run `cd compose` before `./install.sh`, `./bin/run-coverage` and other application commands. Bootstrap installations already place those files at the installed project root. If you installed from Git before the move, follow the migration below first.

Maintenance instructions and CI qualification stay at the repository root: see [AGENTS.md](AGENTS.md) and [tests/README.md](tests/README.md). For application development, use [compose/AGENTS.md](compose/AGENTS.md).

### Upgrade an installed Git checkout

Back up the database and local files, including ignored files. Record the project's exact name in `.env` before migrating. Finish any install or coverage run. Before updating Git, run `./bin/application-compose down` from the old checkout root. Use plain `down` to retain the named database and Composer volumes.

After updating Git, run the following from the repository root, before installing or running maintainer checks. The copy requires rsync and enough disk space for a second copy of the local application.

```bash
./migrate-checkout.sh && cd compose
```

If you already updated Git with containers present, the helper prints their IDs and owning directories. For the IDs belonging to this checkout, run `docker stop <ids>` and then `docker rm <ids>`, without volume flags. Rerun the helper. If another checkout owns the project, resolve that ownership before continuing.

The helper copies the Magento source, environment, runtime profile, generated commands, browser tests and coverage output. It pins the selected Compose project name. Moving files does not transfer volume ownership. If the database belongs to the old path or has no checkout label, keep it intact and restore your backup into a separate project before using the new layout. If a destination file differs, reconcile the listed paths and rerun. The originals stay at the repository root. Review custom files outside the copied directories, links to external paths and absolute host paths in local overrides. Confirm your existing storefront data, domain and test suite from `compose/` before removing old copies.

## Work with the source

After installation, Magento's full source is available in **`src/`** and bind-mounted into Docker, so your IDE can browse client modules in `app/code/` and core packages in `vendor/`. Custom module and theme namespaces are tracked; Composer dependencies remain ignored.

### Copy custom modules or themes

Copy them into their normal Magento locations, for example `src/app/code/YourVendor/YourModule` or `src/app/design/frontend/YourVendor/your-theme`, then run:

```bash
./install.sh # repeat your --hyva, --playwright and --debug selections
./bin/run-coverage
```

The installer enables newly discovered modules and preserves explicitly disabled modules. Add Cypress tests under `cypress/e2e/` or a module's `Test/Cypress/` directory; add Playwright tests under `playwright/e2e/` or a module's `Test/Playwright/` directory. See [adding scenarios](compose/docs/coverage.md#use-your-project) for the required Playwright coverage fixture.

Fresh installations select Luma by default and Hyvä CSP with `--hyva`. Installation applies the selected base theme. To select a custom child theme afterward, use **Content → Design → Configuration**; the next coverage run follows your selection.

### Copy a complete Magento project

Before the first installation, place your complete Magento or Mage-OS project in `src/`, including `composer.json`, `composer.lock`, `bin/magento`, and `app/bootstrap.php`. The installer detects the platform from `composer.json`. MageLens installs dependencies from your `composer.lock` and adds the development 2FA module if it is missing. Provide credentials for any private Composer repositories your project uses.

For a fresh local database, omit the copied `app/etc/env.php`. To use existing data, import your database into the local `db` service and configure `env.php` for the local services before running `./install.sh`. The database host must be `db`.

Rerun `./install.sh` with the same platform, theme, runner and mode flags after module or theme changes to refresh setup and static assets. See the [coverage guide](compose/docs/coverage.md#use-your-project) for adding scenarios and optional test fixtures.

## Everyday commands

Run these from the repository root. The test, viewer, and service commands work the same way with Cypress and Playwright:

```bash
./install.sh                              # install Mage-OS, Luma/Cypress in Fast mode
./install.sh --debug                      # install Mage-OS, Luma/Cypress in Debug mode
./bin/deploy-production                   # switch to Fast mode or redeploy changes
./install.sh shop.test                    # configure a different local domain with your usual flags
./bin/run-coverage                        # full suite, fresh reports, and badges
./bin/run-coverage --start                # start stopped services, then run the full suite
./bin/runner node --version               # use the selected runner's container tools
./bin/runner npm --version
./bin/runner bash                         # shell in the selected runner container
./bin/application-compose logs app phpfpm # inspect nginx and PHP logs
./bin/application-compose logs runner     # inspect browser runner startup
./bin/application-compose stop            # stop this project's services
bin/start                                 # start the installed environment
bin/magento cache:clean
bin/composer --version
bin/bash
bin/status
```

Use `./bin/run-coverage` for tests and reports, and `./bin/runner COMMAND` for commands in the selected runner container. Neither requires host Node, npm, browsers, or a graphical desktop. The live viewer is available at `https://magelens.test:6080/` with either runner.

Installation also makes Mark Shust's Magento tools available in `bin/`. Commands such as `bin/magento`, `bin/composer`, `bin/node`, and `bin/npm` operate on the Magento application in `src/`; use `./bin/runner node` or `./bin/runner npm` for the test workspace. If you already have npm on the host, `npm run coverage` is an optional alias for `./bin/run-coverage`; the older `npm run cy:coverage` alias remains supported with either runner.

The default Docker project name is `magelens`. To name a new installation, run `./install.sh --project-name client-shop client-shop.test`, adding your platform, theme, runner and mode flags as needed. Names must start with a lowercase letter or digit and contain only lowercase letters, digits, hyphens or underscores.

The installer selects the name from `--project-name`, then a nonempty `COMPOSE_PROJECT_NAME` environment variable, then the saved `.env` value, then `magelens`. It saves the selection in `.env` for installation reruns, coverage, runner and service commands. Existing installations reject a conflicting name; unset conflicting environment overrides and keep the saved name to reuse the same database volumes. Use a separate directory for another project.

For multiple copies, choose a different project name and domain for each and set non-conflicting `APPLICATION_PORT`, `APPLICATION_HTTPS_PORT` and `RUNNER_VIEW_PORT` values in each `.env` before installing. Commands check every Compose service and the database volume, even after the containers have been removed. Run commands from the owning checkout. Project naming does not change the domain or ports. Stopping or removing one project's services and volumes leaves the other projects running.

**Before upgrading an older installation**, record its actual Compose project name and back up the database. If the name was derived from the directory, set `COMPOSE_PROJECT_NAME` explicitly in `.env`. Volumes without a checkout label cannot be attached automatically. Keep the original volume and restore a verified backup into a separate project.

Rerun `./install.sh` with your platform, theme, runner and mode flags to resume interrupted setup or rebuild after Dockerfile changes. Existing database contents, configuration, and media are preserved.

Avoid changing application data while the tests run. See the [coverage guide](compose/docs/coverage.md#run-lifecycle) for optional refreshes and recovery.

`./bin/application-compose down -v` deletes this project's Docker volumes, including its database and stored Composer credentials. Source files remain in `src/`. For a fresh database, back up wanted data, run that command, remove `src/app/etc/env.php`, and rerun `./install.sh`.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/app/code/` | Client modules |
| `src/app/design/frontend/`, `src/app/design/adminhtml/` | Local themes |
| `src/vendor/` | Composer dependencies, including Magento core |
| `install.sh`, `compose.yaml`, `docker/` | Installation and Docker services |
| [dependencies.yaml](compose/dependencies.yaml) | Dependency version settings |
| `bin/run-coverage` | Run the selected browser suite and generate coverage |
| `cypress/`, module `Test/Cypress/` directories | Project scenarios and browser coverage collectors |
| `playwright/`, module `Test/Playwright/` directories | Playwright scenarios and coverage fixtures |
| `coverage/` | Generated reports and badges |
| [Coverage guide](compose/docs/coverage.md) | Collector details and customization |

## FAQ

### Do I need PHP, Composer or Node installed on my host?

The application, dependencies, selected test runner and report tools run in Docker. Install the host tools listed in [requirements](#requirements). Magento Open Source also needs Magento Marketplace credentials; Mage-OS does not.

### Does Hyvä work with Mage-OS?

Yes. Use `./install.sh --hyva` for Hyvä CSP. Add `--playwright` to use Playwright instead of Cypress. Hyvä Checkout remains a separate product.

### Can I use my own Magento modules and themes?

Yes. [Copy modules or themes](#copy-custom-modules-or-themes), or [copy a complete project before installation](#copy-a-complete-magento-project), then add scenarios for the selected runner. Coverage follows the configured theme scope; vendor packages require an explicit `vendorRoots` entry.

### Why do the four coverage percentages differ?

Each report has its own unit. PHP counts executable lines, JavaScript counts statements, templates count executable lines containing bindings or inline scripts, and XML counts measurable source lines with an observed declaration. Template DOM presence and per-declaration XML outcomes are available in the detailed reports.

### Is this a production deployment setup?

No. MageLens installs a local developer environment with coverage instrumentation, disabled caches and development authentication settings. Use it for testing and inspecting coverage.

## Related tools and support

Thank you to [Mark Shust](https://github.com/markshust) for creating and maintaining [Docker Magento](https://github.com/markshust/docker-magento), the Docker foundation that MageLens builds on.

- [Magento template coverage](https://github.com/MageLens/MagentoTemplateCoverage): the standalone Cypress/Playwright template collector used here.
- [PCOV fork](https://github.com/MageLens/PCOV): PHP line coverage with native export and manifest reuse, selected by `CORE_VERSION` in `dependencies.yaml`.
- [Magento 2 and Adobe Commerce PhpStorm plugin](https://github.com/VitaliyBoyko/magento2-phpstorm-plugin): code navigation, inspections, generators and Magento MCP tools for working with the source.

For reproducible setup or reporting problems, [open an issue](https://github.com/MageLens/MageLens/issues) with the MageLens version, platform, theme, runner and relevant diagnostics. See [releases](https://github.com/MageLens/MageLens/releases) and the [changelog](CHANGELOG.md) for version changes.

### Claim an issue

To work on an open issue that nobody is assigned to, post this as a comment of its own:

```text
@MageLens I am working on this
```

You don’t need write access. A thumbs-up confirms that the issue was open and you were its only assignee when MageLens checked. If you’re already assigned, repeating the command does nothing, even on a closed issue. Otherwise, you get a short reply if the issue is closed or assigned to someone else.

GitHub’s [assignment API](https://docs.github.com/en/rest/issues/assignees#add-assignees-to-an-issue) has no way to check availability and assign you in one step. If a maintainer closes the issue or assigns someone else during your claim, you may still appear as an assignee. MageLens reports the conflict and leaves the assignments for a maintainer to review.

If GitHub’s response is lost, MageLens checks the issue once without retrying the assignment. An empty assignee list at that point can mean GitHub is still processing the request. MageLens tells you it couldn’t verify the result.

## License

MageLens TM is owned by Vitalii Boiko; copyright notices naming MageLens refer to Vitalii Boiko.

MageLens is source-available under the [Elastic License 2.0](LICENSE). Commercial use, modification and redistribution are allowed under its terms, including agencies using MageLens to check clients' projects and deliver reports.

You may not offer MageLens to third parties as a hosted or managed service that gives users access to a substantial set of its features or functionality, including a SaaS offering of MageLens. Using MageLens internally to test your own SaaS application is allowed. Preserve licensing and copyright notices and do not bypass any license-key protections. See [LICENSE](LICENSE) for the complete terms.

Third-party dependencies and assets retain their own licenses, including the [badge icons](compose/assets/badge-icons/LICENSE.md).

## Repository navigation for AI agents

See [compose/AGENTS.md](compose/AGENTS.md) for application development with MageLens and [AGENTS.md](AGENTS.md) for contributor checks and release qualification.
