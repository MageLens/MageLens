// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');

const currentRuntime = '11';
const runId = '0123456789abcdef0123456789abcdef';
function workflow(t, args = [], failure = '', interrupted = false, runner = 'cypress', installedVersion = currentRuntime, setup = () => {}) {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-workflow-')));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const name of ['bin', '.runtime', 'coverage']) fs.mkdirSync(path.join(directory, name));
    fs.copyFileSync(projectFile('dependencies.yaml'), path.join(directory, 'dependencies.yaml'));
    for (const file of ['common', 'dependencies', 'run-coverage', 'coverage-cleanup', 'project.cjs', 'public-report.cjs']) {
        fs.copyFileSync(projectFile('bin', file), path.join(directory, 'bin', file));
    }
    fs.writeFileSync(path.join(directory, '.runtime/installed'), installedVersion + '\n');
    if (!workflow.env?.MAGELENS_STORE_ADAPTER) {
        fs.writeFileSync(path.join(directory, '.runtime/install-profile'),
            `hyva ${runner} mageos 8.5 ${workflow.env?.TEST_MODE ?? 'fast'}\n`);
    }
    fs.writeFileSync(path.join(directory, '.runtime/coverage-profile'), '1 application ' + runner + ' managed\n' + directory + '\n');
    if (interrupted) fs.writeFileSync(path.join(directory, '.runtime/hooks-active'), '');
    fs.writeFileSync(path.join(directory, 'bin/cli-relay'), `#!/usr/bin/env bash
echo cli-relay >> calls
if [[ "$TEST_FAILURE" == cli-exit-* ]]; then exit "\${TEST_FAILURE##*-}"; fi
[[ "$TEST_FAILURE" != cli && "$TEST_FAILURE" != both ]]
`, {mode: 0o755});
    fs.appendFileSync(path.join(directory, 'bin/common'), `
preflight() { :; }
source_core compose-project/v1/index.sh
source_core coverage-command/v1/runner-stub.sh
adapter_test_selection() {
    # docker exec returns on an interrupt while the suite and its record stay in the runner;
    # an early interrupt can return before the record exists.
    case "$TEST_FAILURE" in interrupt|terminate|killed|signal|slow-cleanup|term-signal|stop|second-interrupt) echo '7 1' > .runtime/runner-suite ;; esac
    case "$TEST_FAILURE" in
        tests|both|tests+finalize|tests+publish) return 1 ;;
        browser-exit-*) return "\${TEST_FAILURE##*-}" ;;
        interrupt|stop|early-interrupt|second-interrupt) return 130 ;;
        terminate) return 143 ;;
        killed) return 137 ;;
        signal|slow-cleanup) kill -INT $$; return 1 ;;
        term-signal) sh -c 'echo $$ > term-child; sleep 0.2; kill -TERM $PPID; exec sleep 30' </dev/null >/dev/null 2>&1; return 1 ;;
    esac
}
say() { printf '%s\\n' \"$*\"; }
fail() { echo "$*" >&2; exit 1; }
[[ "$TEST_FAILURE" != mkfifo ]] || mkfifo() { return 1; }
dc() {
    printf '%s\\n' "$*" >> calls
    case "$*" in
        *project.cjs*)
            if [[ "$TEST_FAILURE" == empty-suite ]]; then
                echo "No ${runner === "playwright" ? "Playwright" : "Cypress"} tests available"; return 3
            fi
            if [[ "$1" == run ]]; then shift 5; else shift 3; fi
            if [[ "$4" == --write-selection && "$TEST_FAILURE" == invalid-selection ]]; then
                printf '{"schema":1,"runner":"%s","specs":[]}' "$3" > "$5"
                return
            fi
            if [[ "$4" == --read-selection && "$TEST_FAILURE" == unexpected-output ]]; then
                echo 'unexpected output'
                return
            fi
            NODE_PATH="$DISCOVERY_NODE_PATH" "$@" ;;
        *report-url.php) [[ "$TEST_FAILURE" != url ]] || return 1; echo 'http://custom.test:8080/shop/media/coverage/index.html' ;;
        *public-report.cjs) [[ "$TEST_FAILURE" != staging ]] || return 1; node bin/public-report.cjs ;;
        *project-hooks.php\\ cleanup) [[ "$TEST_FAILURE" != cleanup ]] || return 1; [[ "$TEST_FAILURE" != slow-cleanup ]] || sleep 1 ;;
        *refresh-assets.sh) [[ "$TEST_FAILURE" != refresh-assets ]] || return 1 ;;
        *bin/prepare.cjs*) rm -rf coverage; mkdir coverage; test ! -L src/pub/media/coverage
            printf '{"runner":"${runner}","sources":{},"id":"%s"}' "$RUN_ID" > coverage/run.json ;;
        exec\\ -T\\ runner\\ node\\ -p\\ *) [[ "$TEST_FAILURE" != run-id ]] || return 1; shift 3; NODE_PATH="$DISCOVERY_NODE_PATH" "$@" ;;
        # Like docker exec, cat forwards the FIFO through a pipe: on macOS Node misses the end of a FIFO read directly.
        *measure.cjs) [[ "$TEST_FAILURE" != writer ]] || return 1; cat | node "$MEASURE_SCRIPT" ;;
        *report-browser.cjs*) [[ "$TEST_FAILURE" != browser-report && "$TEST_FAILURE" != xml-report && "$TEST_FAILURE" != finalize && "$TEST_FAILURE" != tests+finalize ]] || return 1
            [[ "$TEST_FAILURE" != xml-drift+browser-report ]] || return 1
            if [[ "$TEST_FAILURE" == *-drift ]]; then touch coverage/browser-report; return; fi
            printf '<html>current</html>' > coverage/index.html; echo '{}' > coverage/summary.json ;;
        *theme-scope.php) echo '[]' ;;
        *application-mode.php) [[ "$TEST_FAILURE" != mode-read ]] || return 1
            echo "\${TEST_MAGENTO_MODE:-production}" ;;
        # These fakes stand in for bin/runner-suite, whose own behaviour tests/verify-runner-suite.cjs checks in the runner:
        # check fails while a suite still runs and removes a stale record; stop removes the record.
        *runner-suite\\ check) [[ "$TEST_FAILURE" != leftover ]] || { printf 'A suite from an earlier run is still running in the runner container:\\n  process 7: node bin/run-browser.cjs\\n' >&2; return 1; }
            rm -f .runtime/runner-suite ;;
        *runner-suite\\ stop) [[ "$TEST_FAILURE" != stop ]] || return 1
            [[ "$TEST_FAILURE" != second-interrupt ]] || kill -INT $$
            rm -f .runtime/runner-suite ;;
        *project-hooks.php\\ prepare) echo '{}' ;;
        *collection.php\\ start) touch coverage/.active-run ;;
        *collection.php\\ stop) rm -f coverage/.active-run ;;
        *report.php) [[ "$TEST_FAILURE" != php-report ]] || return 1
            [[ "$TEST_FAILURE" != deployment-drift ]] || return 65 ;;
        *xml-manifest.php\\ check) [[ "$TEST_FAILURE" != xml-provenance ]] || return 1
            [[ "$TEST_FAILURE" != xml-drift && "$TEST_FAILURE" != xml-drift+browser-report ]] || return 65 ;;
        *app\\ test*) [[ "$TEST_FAILURE" != publish && "$TEST_FAILURE" != tests+publish ]] || return 1 ;;
        *app\\ sh*) [[ "$TEST_FAILURE" != mount ]] || return 1 ;;
        *) core_test_browser "$*" || return $? ;;
    esac
}
`);
    setup(directory);
    if (!fs.existsSync(path.join(directory, 'src/app/code/MageOS/Blog/.magelens-demo'))) {
        fs.writeFileSync(path.join(directory, 'custom-spec.js'), 'throw Error("discovery evaluated the spec")');
        fs.writeFileSync(path.join(directory, runner + '.config.cjs'), runner === 'playwright'
            ? 'module.exports = {testMatch: "**/custom-spec.js"}' : 'module.exports = {e2e: {specPattern: "custom-spec.js"}}');
    }
    if (workflow.env?.MAGELENS_STORE_ADAPTER && ['cypress', 'playwright'].includes(workflow.env.MAGELENS_STORE_RUNNER)) {
        const probe = spawnSync(process.execPath, ['bin/project.cjs', runner, '--write-selection', '.runtime/browser-spec-selection.json'], {
            cwd: directory, encoding: 'utf8', env: {...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))}
        });
        assert.equal(probe.status, 0, probe.stderr);
    }
    const started = Date.now();
    const result = spawnSync('bash', ['bin/run-coverage', ...args], {
        cwd: directory, encoding: 'utf8', env: {...process.env, ...workflow.env, TEST_FAILURE: failure, RUN_ID: runId,
            MEASURE_SCRIPT: projectFile('bin/measure.cjs'),
            DISCOVERY_NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))},
    });
    const child = path.join(directory, 'term-child');
    // The suite child outlives a script ended by TERM; stop it.
    if (fs.existsSync(child)) try { process.kill(Number(fs.readFileSync(child, 'utf8'))); } catch {}
    const calls = fs.existsSync(path.join(directory, 'calls')) ? fs.readFileSync(path.join(directory, 'calls'), 'utf8') : '';
    // A store adapter's launcher owns its session lock and removes it after the run.
    assert.equal(fs.existsSync(path.join(directory, '.runtime/workflow.lock')), Boolean(workflow.env?.MAGELENS_STORE_ADAPTER));
    assert.equal(fs.existsSync(path.join(directory, 'coverage/.active-run')), false);
    // The success URL is printed exactly when the report is published, including after failed tests.
    const link = path.join(directory, 'src/pub/media/coverage');
    // Store adapters publish the local report file instead of a pub/media link.
    const published = workflow.env?.MAGELENS_STORE_ADAPTER ? result.stdout.includes(`Open the combined coverage report: ${directory}/coverage/index.html`)
        : fs.lstatSync(link, {throwIfNoEntry: false})?.isSymbolicLink() === true && fs.readlinkSync(link) === '../../../coverage/.site'
            && fs.readFileSync(path.join(link, 'index.html'), 'utf8') === '<html>current</html>';
    assert.equal(/Open the combined coverage report:|http:\/\/custom/.test(result.stdout), published);
    if (published) assert.ok(result.status === 0 || /Tests failed in the/.test(result.stderr), result.stderr);
    return {...result, calls, directory, duration: Date.now() - started};
}

function demoInstallation(directory, runner, sample = true) {
    const profile = path.join(directory, '.runtime/coverage-profile');
    fs.writeFileSync(profile, fs.readFileSync(profile, 'utf8').replace('1 application ', '1 demo '));
    const module = path.join(directory, 'src/app/code/MageOS/Blog');
    const variant = runner === 'playwright' ? 'Playwright' : 'Cypress';
    const sampleSpec = runner === 'playwright' ? 'blog.spec.js' : 'blog.cy.js';
    fs.mkdirSync(path.join(module, 'Test', variant), {recursive: true});
    fs.mkdirSync(path.join(module, 'etc'), {recursive: true});
    fs.writeFileSync(path.join(module, 'etc/module.xml'), '<config><module name="MageOS_Blog"/></config>');
    fs.writeFileSync(path.join(module, '.magelens-demo'), '');
    const relay = path.join(directory, 'docker/demo');
    fs.mkdirSync(relay, {recursive: true});
    fs.writeFileSync(path.join(relay, 'run.sh'), 'echo "demo $*" >> calls\n');
    fs.writeFileSync(path.join(module, 'Test', variant, 'fixtures.cjs'), 'throw new Error("Discovery loaded fixture code");');
    if (sample) fs.writeFileSync(path.join(module, 'Test', variant, sampleSpec), 'throw new Error("Discovery loaded a spec");');
    if (runner === 'playwright') {
        fs.mkdirSync(path.join(directory, 'playwright'), {recursive: true});
        fs.copyFileSync(projectFile('playwright/reporter.cjs'), path.join(directory, 'playwright/reporter.cjs'));
        const config = fs.readFileSync(projectFile('playwright.config.cjs'), 'utf8');
        fs.writeFileSync(path.join(directory, 'playwright.config.cjs'), config +
            "\nprocess.once('beforeExit', () => console.log('Late Playwright config log'));\n");
    } else {
        fs.copyFileSync(projectFile('cypress.config.cjs'), path.join(directory, 'cypress.config.cjs'));
    }
    return module;
}

test('Playwright keeps project fixtures and ignores obsolete sample data despite late config output', t => {
    const result = workflow(t, [], '', false, 'playwright', currentRuntime, directory => {
        demoInstallation(directory, 'playwright');
        fs.writeFileSync(path.join(directory, '.runtime/demo-fixtures.json'), 'stale');
        const pins = require(projectFile('docker/demo.lock.json'));
        const install = {magelens: {repository: 'MageLens/MageLens', commit: 'a'.repeat(40)}, pins};
        fs.writeFileSync(path.join(directory, '.runtime/demo-install.json'), JSON.stringify(install));
        const common = path.join(directory, 'bin/common');
        fs.writeFileSync(common, fs.readFileSync(common, 'utf8').replace("echo '{}' ;;", "echo '{\"Other_Module\":{\"id\":12}}' ;;"));
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Late Playwright config log/);
    assert.match(result.stdout, /Demo revisions.*"repository":"MageLens\/MageLens"/);
    assert.deepEqual(readJson(path.join(result.directory, 'coverage/project-fixtures.json')), {
        Other_Module: {id: 12}
    });
    assert.match(result.calls, /demo Playwright bin\/run-playwright\.cjs/);
    assert.doesNotMatch(result.calls, /demo-fixtures/);
    assert.doesNotMatch(result.calls, /n98-magerun2|Test\/Playwright\/fixtures\.cjs/);
});

test('Playwright discovers project and installed module specs without their maintainer fixture copies', t => {
    const specs = ['playwright/e2e/project.spec.ts', 'src/app/code/MageOS/Blog/Test/Playwright/custom.spec.js'];
    const result = workflow(t, [], '', false, 'playwright', currentRuntime, directory => {
        demoInstallation(directory, 'playwright', false);
        for (const spec of specs) {
            const installed = path.join(directory, spec);
            fs.mkdirSync(path.dirname(installed), {recursive: true});
            fs.writeFileSync(installed, '');
            const fixture = path.join(directory, 'tests/fixtures/blog', spec);
            fs.mkdirSync(path.dirname(fixture), {recursive: true});
            fs.writeFileSync(fixture, 'throw new Error("Maintainer fixture cannot run directly");');
        }
    });
    assert.equal(result.status, 0, result.stderr);
    const selection = readJson(path.join(result.directory, '.runtime/browser-spec-selection.json'));
    assert.equal(selection.runner, 'playwright');
    assert.equal(selection.schema, 1);
    assert.deepEqual(selection.specs, specs);
});

for (const suite of ['empty', 'linked only', 'linked and regular', 're-included link']) {
    test('Playwright stops before startup, cleanup and publication for a suite with ' + suite + ' specs', t => {
        const result = workflow(t, ['--start', '--refresh-cache'], '', true, 'playwright', currentRuntime, directory => {
            const module = demoInstallation(directory, 'playwright', suite === 'linked and regular');
            fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
            if (suite === 'empty') return;
            const specs = path.join(module, 'Test/Playwright');
            if (suite === 're-included link') {
                fs.appendFileSync(path.join(directory, 'playwright.config.cjs'), '\nmodule.exports.respectGitIgnore = true;\n');
                fs.writeFileSync(path.join(module, 'Test/.gitignore'), 'Playwright/\n!Playwright/linked.spec.ts\n');
            }
            fs.writeFileSync(path.join(specs, 'failure.js'), 'throw Error("failing spec")');
            fs.symlinkSync('failure.js', path.join(specs, 'linked.spec.ts'));
        });
        assert.equal(result.status, suite === 'empty' ? 3 : 1, result.stderr);
        if (suite === 'empty') assert.match(result.stdout, /No Playwright tests available/);
        else assert.match(result.stderr, /Symlinked.*linked\.spec\.ts/);
        assert.equal(result.calls.trim().split('\n').length, 1, result.calls);
        assert.ok(fs.existsSync(path.join(result.directory, '.runtime/hooks-active')));
        assert.ok(!fs.existsSync(path.join(result.directory, '.runtime/browser-spec-selection.json')));
        assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
    });
}

function excludeCypressSample(directory) {
    demoInstallation(directory, 'cypress');
    fs.appendFileSync(path.join(directory, 'cypress.config.cjs'),
        "\nmodule.exports.e2e.excludeSpecPattern = '**/Test/Cypress/blog.cy.js';\n");
}

test('Cypress runs the configured custom spec while excluding the installed sample', t => {
    const result = workflow(t, [], '', false, 'cypress', currentRuntime, directory => {
        excludeCypressSample(directory);
        const custom = 'custom-tests/shop.cypress.js';
        fs.mkdirSync(path.join(directory, 'custom-tests'));
        fs.writeFileSync(path.join(directory, custom), '');
        fs.appendFileSync(path.join(directory, 'cypress.config.cjs'),
            "module.exports.e2e.specPattern.push('custom-tests/*.cypress.js');\n");
    });
    assert.equal(result.status, 0, result.stderr);
    const {digest, id, ...selection} = readJson(path.join(result.directory, '.runtime/browser-spec-selection.json'));
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.ok(id);
    assert.deepEqual(selection, {
        schema: 1, runner: 'cypress', specs: ['custom-tests/shop.cypress.js']
    });
    assert.match(result.calls, /run-browser\.cjs --selection \.runtime\/browser-spec-selection\.json/);
    assert.doesNotMatch(result.calls, /docker\/demo|demo (Cypress|Playwright)|demo-fixtures/);
});

test('Cypress negated specPattern skips the installed sample and needs no demo fixtures', t => {
    const result = workflow(t, [], '', false, 'cypress', currentRuntime, directory => {
        demoInstallation(directory, 'cypress');
        fs.mkdirSync(path.join(directory, 'cypress/e2e'), {recursive: true});
        fs.writeFileSync(path.join(directory, 'cypress/e2e/custom.cy.js'), '');
        fs.appendFileSync(path.join(directory, 'cypress.config.cjs'),
            "module.exports.e2e.specPattern = ['**/*.cy.js', '!**/MageOS/Blog/Test/Cypress/blog.cy.js'];\n");
    });
    assert.equal(result.status, 0, result.stderr);
    const {digest, id, ...selection} = readJson(path.join(result.directory, '.runtime/browser-spec-selection.json'));
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.ok(id);
    assert.deepEqual(selection, {
        schema: 1, runner: 'cypress', specs: ['cypress/e2e/custom.cy.js']
    });
    assert.match(result.calls, /run-browser\.cjs --selection \.runtime\/browser-spec-selection\.json/);
    assert.doesNotMatch(result.calls, /docker\/demo|demo (Cypress|Playwright)|demo-fixtures/);
});

test('Cypress directory exclusions stop discovery before service or report changes', t => {
    const result = workflow(t, ['--start', '--refresh-cache'], '', false, 'cypress', currentRuntime, directory => {
        demoInstallation(directory, 'cypress');
        fs.mkdirSync(path.join(directory, 'specs/omit'), {recursive: true});
        fs.writeFileSync(path.join(directory, 'specs/omit/cart.cy.js'), '');
        fs.writeFileSync(path.join(directory, 'cypress.config.cjs'),
            "module.exports = {e2e: {specPattern: ['specs/omit/*.cy.js'], excludeSpecPattern: ['specs/omit']}};");
        fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
    });
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stdout, /No Cypress tests available.*specs\/omit/);
    assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
    assert.equal(result.calls.trim().split('\n').length, 1, result.calls);
});

test('a sample marker in an application cannot trigger demo setup', t => {
    const result = workflow(t, ['--start'], '', false, 'cypress', currentRuntime, directory => {
        demoInstallation(directory, 'cypress');
        fs.writeFileSync(path.join(directory, '.runtime/coverage-profile'), '1 application cypress managed\n' + directory + '\n');
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Demo specs require a demo installation/);
    assert.doesNotMatch(result.calls, /--configure-store|up --wait|prepare\.cjs|collection\.php/);
});

test('coverage will not infer missing platform and mode settings from the runner', t => {
    const result = workflow(t, ['--start'], '', false, 'cypress', currentRuntime, directory => {
        fs.unlinkSync(path.join(directory, '.runtime/install-profile'));
        fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /install-profile/);
    assert.equal(result.calls, '');
    assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
});

test('a missing coverage profile distinguishes a current installation from a fresh checkout', t => {
    for (const installed of [true, false]) {
        const result = workflow(t, ['--start'], '', false, 'cypress', currentRuntime, directory => {
            fs.unlinkSync(path.join(directory, '.runtime/coverage-profile'));
            if (!installed) {
                fs.unlinkSync(path.join(directory, '.runtime/installed'));
                fs.unlinkSync(path.join(directory, '.runtime/install-profile'));
            }
        });
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stderr.includes('Run ./install.sh first.'), !installed, result.stderr);
        if (installed) assert.match(result.stderr, /coverage-profile/);
        assert.equal(result.calls, '');
    }
});

test('coverage refuses inconsistent profiles before accessing the runner', t => {
    for (const profile of ['1 application playwright managed', '1 application cypress external', '2 application cypress managed']) {
        const result = workflow(t, ['--start'], '', false, 'cypress', currentRuntime, directory => {
            fs.writeFileSync(path.join(directory, '.runtime/coverage-profile'), profile + '\n' + directory + '\n');
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /profile/i);
        assert.equal(result.calls, '');
    }
});

test('Cypress keeps the previous report when its config excludes every spec', t => {
    const result = workflow(t, ['--start'], '', false, 'cypress', currentRuntime, directory => {
        excludeCypressSample(directory);
        fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
    });
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stdout, /No Cypress tests available/);
    assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
    assert.doesNotMatch(result.calls, /up --wait|prepare\.cjs|collection\.php/);
});

for (const failure of ['invalid-selection', 'unexpected-output']) {
    test(`browser spec selection rejects ${failure} before touching coverage`, t => {
        const result = workflow(t, [], failure, false, 'playwright', currentRuntime, directory => {
            fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
        });
        assert.equal(result.status, 1, result.stderr);
        if (failure === 'invalid-selection') assert.match(result.stderr, /Invalid browser spec selection/);
        assert.match(result.stderr, /Cannot read the selected browser specs/);
        assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
        assert.doesNotMatch(result.calls, /prepare\.cjs|collection\.php/);
    });
}

for (const runner of ['cypress', 'playwright']) {

test(`${runner}: demo install with a removed sample reports an empty suite`, t => {
    const result = workflow(t, ['--start'], '', false, runner, currentRuntime, directory => {
        demoInstallation(directory, runner, false);
        const otherRunner = runner === 'playwright' ? 'cypress' : 'playwright';
        demoInstallation(directory, otherRunner);
        fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
    });
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stdout, new RegExp(`No ${runner === 'playwright' ? 'Playwright' : 'Cypress'} tests available`));
    assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
    assert.doesNotMatch(result.calls, /up --wait|prepare\.cjs|collection\.php/);
});

test(`${runner}: demo install with only a custom spec runs without sample data`, t => {
    const result = workflow(t, [], '', false, runner, currentRuntime, directory => {
        const module = demoInstallation(directory, runner, false);
        const custom = runner === 'playwright' ? 'Playwright/custom.spec.js' : 'Cypress/custom.cy.js';
        fs.writeFileSync(path.join(module, 'Test', custom), 'throw new Error("Discovery loaded a spec");');
    });
    assert.equal(result.status, 0, result.stderr);
    // DDEV reports any non-zero command status as a failure, even when the caller accepts it.
    const read = spawnSync(process.execPath, ['bin/project.cjs', runner, '--read-selection', '.runtime/browser-spec-selection.json'],
        {cwd: result.directory, encoding: 'utf8', env: {...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))}});
    assert.equal(read.status, 0, read.stderr);
    assert.match(result.calls, /collection\.php start/);
    assert.doesNotMatch(result.calls, /docker\/demo|demo (Cypress|Playwright)|demo-fixtures/);
    assert.deepEqual(readJson(path.join(result.directory, 'coverage/project-fixtures.json')), {});
});

for (const failure of ['xml-drift', 'finalize', 'interrupt', 'terminate', 'restore']) {
    test(runner + ' cleans up Show Author on ' + failure + ' and blocks publication on cleanup failure', t => {
        const result = workflow(t, ['--start'], failure, false, runner, currentRuntime, directory => {
            demoInstallation(directory, runner);
            fs.appendFileSync(path.join(directory, 'docker/demo/run.sh'), [
                'case "$2" in',
                '    --restore-show-author) [[ "$TEST_FAILURE" != restore ]] ;;',
                '    bin/*) mkdir -p src/var; touch src/var/sample-tests-show-author.json',
                '        case "$TEST_FAILURE" in interrupt) exit 130 ;; terminate) exit 143 ;; esac ;;',
                'esac'
            ].join('\n'));
        });
        assert.notEqual(result.status, 0);
        if (failure === 'interrupt' || failure === 'terminate') assert.equal(result.status, failure === 'interrupt' ? 130 : 143);
        assert.match(result.calls, /demo (Cypress|Playwright) bin\/run-[\s\S]*collection\.php stop[\s\S]*demo \1 --restore-show-author/);
        assert.doesNotMatch(result.calls, /public-report\.cjs/);
    });
}

for (const spec of ['blog', 'blog-admin', 'shopping/wishlist', 'shopping/compare', 'store/appStateMutation']) {
    test(`${runner}: ${spec} alone runs without pre-seeded data`, t => {
        const result = workflow(t, ['--start'], '', false, runner, currentRuntime, directory => {
            const module = demoInstallation(directory, runner, false);
            const file = runner === 'playwright' ? `Playwright/${spec}.spec.js` : `Cypress/${spec}.cy.js`;
            const target = path.join(module, 'Test', file);
            fs.mkdirSync(path.dirname(target), {recursive: true});
            fs.writeFileSync(target, '');
            if (spec === 'store/appStateMutation') {
                fs.appendFileSync(path.join(directory, 'docker/demo/run.sh'),
                    'if [[ "$2" == bin/* ]]; then mkdir -p src/var; touch src/var/sample-tests-show-author.json; fi\n');
            } else {
                // A changed storefront URL would fail shop verification on an unnecessary cleanup.
                fs.appendFileSync(path.join(directory, 'docker/demo/run.sh'), '[[ "$2" != --restore-show-author ]]\n');
            }
        });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.calls, /demo (Cypress|Playwright) --configure-store[\s\S]*xml-manifest\.php[\s\S]*collection\.php start[\s\S]*demo \1 bin\/run-(browser|playwright)\.cjs/);
        if (spec === 'store/appStateMutation') {
            assert.match(result.calls, /xml-manifest\.php check[\s\S]*finalize\.cjs[\s\S]*--restore-show-author[\s\S]*public-report\.cjs/);
        } else {
            assert.doesNotMatch(result.calls, /--restore-show-author/);
            assert.match(result.calls, /finalize\.cjs[\s\S]*public-report\.cjs/);
        }
        assert.doesNotMatch(result.calls, /demo-fixtures|--write\b(?!-selection)/);
        assert.equal(fs.existsSync(path.join(result.directory, '.runtime/demo-fixtures.json')), false);
    });
}

for (const options of [[], ['--start', '--refresh-assets', '--refresh-cache', '--restart-php', '--update-readme']]) {
    test(`${runner}: an empty selected suite preserves publication and services with ${options.join(' ') || 'default options'}`, t => {
        const result = workflow(t, options, 'empty-suite', false, runner, currentRuntime, directory => {
            fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'previous report');
            fs.mkdirSync(path.join(directory, 'src/pub/media'), {recursive: true});
            fs.symlinkSync('../../../coverage', path.join(directory, 'src/pub/media/coverage'));
        });
        assert.equal(result.status, 3, result.stderr);
        assert.match(result.stdout, new RegExp(`No ${runner === 'playwright' ? 'Playwright' : 'Cypress'} tests available`));
        assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'previous report');
        assert.equal(fs.readlinkSync(path.join(result.directory, 'src/pub/media/coverage')), '../../../coverage');
        const calls = result.calls.trim().split('\n');
        assert.equal(calls.length, 1, result.calls);
        assert.match(calls[0], new RegExp(`node bin/project\\.cjs ${runner} --write-selection `));
    });
}

test(`${runner}: README flag reaches preparation and finalization only when requested`, t => {
    const defaultRun = workflow(t, [], '', false, runner);
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    assert.doesNotMatch(defaultRun.calls, /--update-readme/);
    const optedIn = workflow(t, ['--update-readme', '--start'], '', false, runner);
    assert.equal(optedIn.status, 0, optedIn.stderr);
    assert.match(optedIn.calls, /prepare\.cjs --theme-roots \.runtime\/active-themes\.json --selection \.runtime\/browser-spec-selection\.json\n/);
    assert.doesNotMatch(optedIn.calls, /prepare\.cjs[^\n]*--update-readme/);
    assert.match(optedIn.calls, /finalize\.cjs "\$@".* sh --update-readme/);
});

test(`${runner}: the coverage database is requested from finalization only with its flag`, t => {
    const defaultRun = workflow(t, [], '', false, runner);
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    assert.doesNotMatch(defaultRun.calls, /--include-machine-report/);
    const optedIn = workflow(t, ['--include-machine-report', '--update-readme'], '', false, runner);
    assert.equal(optedIn.status, 0, optedIn.stderr);
    assert.match(optedIn.calls, /finalize\.cjs "\$@".* sh --update-readme --include-machine-report/);
    assert.doesNotMatch(optedIn.calls, /prepare\.cjs.*--include-machine-report/);
});

const stages = ['run', 'preparation', 'warm-up', 'browser-suite', 'cli-suite', 'php-report', 'xml-check', 'browser-report', 'xml-report', 'attribution-report', 'finalize'];
function measurements(result) {
    const database = new DatabaseSync(path.join(result.directory, 'coverage/report.sqlite'), {readOnly: true});
    try {
        return {
            stages: database.prepare('SELECT stage, outcome, duration_ms IS NOT NULL AS timed FROM measurement_stages ORDER BY sequence').all().map(row => ({...row})),
            manifest: Object.fromEntries(database.prepare('SELECT collector, status FROM manifest').all().map(row => [row.collector, row.status])),
            environment: Object.fromEntries(database.prepare('SELECT name, value FROM measurement_environment').all().map(row => [row.name, row.value])),
            sizes: database.prepare('SELECT name, bytes > 0 AS measured FROM measurement_sizes ORDER BY name').all().map(row => ({...row}))
        };
    } finally {
        database.close();
    }
}

test(`${runner}: --measure requires the coverage database and changes nothing without it`, t => {
    const refused = workflow(t, ['--measure'], '', false, runner);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--measure requires --include-machine-report/);
    assert.equal(refused.calls, '');
    const plain = workflow(t, ['--include-machine-report'], '', false, runner);
    assert.equal(plain.status, 0, plain.stderr);
    assert.doesNotMatch(plain.calls, /measure/);
    assert.match(plain.calls, /sh -c node bin\/report-browser\.cjs "\$@" && node bin\/report-xml\.cjs && node bin\/report-attribution\.cjs && node bin\/finalize\.cjs/);
    assert.equal(fs.existsSync(path.join(plain.directory, 'coverage/report.sqlite')), false);
});

test(`${runner}: --measure records every stage of a passing run in order`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], '', false, runner);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, /runner node bin\/finalize\.cjs --include-machine-report --measure\n/);
    assert.doesNotMatch(result.calls, /sh -c node bin\/report-browser/);
    const measured = measurements(result);
    assert.deepEqual(measured.stages, stages.map(stage => ({stage, outcome: 'passed', timed: 1})));
    // The stub finalization writes no coverage, so every coverage collector is marked as not collected.
    assert.deepEqual(measured.manifest, {measurements: 'collected', php: 'not_collected', js: 'not_collected', template: 'not_collected',
        xml: 'not_collected', 'test-attribution': 'not_collected'});
    assert.equal(measured.environment.platform, 'mageos');
    assert.equal(measured.environment.theme, 'hyva');
    assert.equal(measured.environment.runner, runner);
    assert.equal(measured.environment.commit, null);
    assert.deepEqual(measured.sizes, [{name: 'coverage', measured: 1}, {name: 'raw-collection', measured: null}]);
    assert.ok(result.calls.indexOf('measure.cjs') < result.calls.indexOf('prepare.cjs'));
});

test(`${runner}: --measure keeps the stages of a failed run and marks the failed one`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], 'tests', false, runner);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /Open the combined coverage report/);
    assert.deepEqual(measurements(result).stages, stages.map(stage => ({stage,
        outcome: stage === 'run' || stage === 'browser-suite' ? 'failed' : 'passed', timed: 1})));
});

// interrupt: the suite exits 130; signal: INT reaches the script; term-signal: an untrapped TERM ends it at once.
for (const [failure, status] of [['interrupt', 130], ['killed', 137], ['signal', 130], ['term-signal', 143]]) {
    test(`${runner}: --measure marks a run ended by ${failure} as interrupted and still cleans up`, t => {
        const result = workflow(t, ['--include-machine-report', '--measure'], failure, false, runner);
        assert.ok(result.status === status || (failure === 'term-signal' && result.signal === 'SIGTERM'), `${result.status} ${result.signal} ${result.stderr}`);
        assert.doesNotMatch(result.stderr, /Measurements are incomplete/);
        assert.match(result.calls, /collection\.php stop\n(.|\n)*project-hooks\.php cleanup/);
        assert.deepEqual(measurements(result).stages, [{stage: 'run', outcome: 'interrupted', timed: 1},
            {stage: 'preparation', outcome: 'passed', timed: 1}, {stage: 'warm-up', outcome: 'passed', timed: 1}, {stage: 'browser-suite', outcome: 'interrupted', timed: 1}]);
    });
}

for (const [failure, gate] of [['deployment-drift', 'php-report'], ['xml-drift', 'xml-check']]) {
    test(`${runner}: ${failure} retains only independent reports and fails before publication`, t => {
        for (const options of [[], ['--include-machine-report', '--measure']]) {
            const result = workflow(t, options, failure, false, runner);
            assert.equal(result.status, 65, result.stderr);
            assert.match(result.stderr, /Coverage is incomplete/);
            assert.ok(fs.existsSync(path.join(result.directory, 'coverage/browser-report')));
            assert.ok(result.calls.includes(['node bin/report-browser.cjs', ...options].join(' ') + '\n'));
            assert.match(result.calls, /report-browser\.cjs[\s\S]*project-hooks\.php cleanup/);
            assert.doesNotMatch(result.calls, /report-xml|report-attribution|finalize\.cjs|public-report|report-url/);
            assert.equal(fs.existsSync(path.join(result.directory, 'src/pub/media/coverage')), false);
            if (options.length) {
                assert.doesNotMatch(result.stderr, /Measurements are/);
                const expected = [...stages.slice(0, stages.indexOf(gate) + 1), 'browser-report'];
                assert.deepEqual(measurements(result).stages, expected.map(stage => ({stage,
                    outcome: stage === 'run' || stage === gate ? 'failed' : 'passed', timed: 1})));
            }
        }
    });
}

test(`${runner}: browser reporting errors retain the original XML failure and fail both stages`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], 'xml-drift+browser-report', false, runner);
    assert.equal(result.status, 65, result.stderr);
    assert.match(result.stderr, /browser coverage could not be verified/);
    assert.match(result.stderr, /Coverage is incomplete/);
    assert.deepEqual(measurements(result).stages.filter(stage => stage.outcome === 'failed').map(stage => stage.stage),
        ['run', 'xml-check', 'browser-report']);
    assert.doesNotMatch(result.calls, /report-xml|report-attribution|finalize\.cjs|public-report|report-url/);
    assert.match(result.calls, /project-hooks\.php cleanup/);
});

// Other failed report steps stop the run there. Cleanup can fail after every stage passed.
for (const [failure, last] of [['php-report', 'php-report'], ['cleanup', 'finalize']]) {
    test(`${runner}: --measure fails the run stage when ${failure} fails`, t => {
        const result = workflow(t, ['--include-machine-report', '--measure'], failure, false, runner);
        assert.equal(result.status, 1, result.stderr);
        assert.deepEqual(measurements(result).stages, stages.slice(0, stages.indexOf(last) + 1).map(stage => ({stage,
            outcome: stage === 'run' || (stage === failure) ? 'failed' : 'passed', timed: 1})));
    });
}

test(`${runner}: a measurement writer that does not start leaves the coverage run unchanged`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], 'writer', false, runner);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Measurements are disabled for this run/);
    assert.match(result.stdout, /Open the combined coverage report/);
    assert.equal(fs.existsSync(path.join(result.directory, 'coverage/report.sqlite')), false);
});

test(`${runner}: FIFOs that cannot be created leave the coverage run unchanged`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], 'mkfifo', false, runner);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Measurements are disabled for this run: cannot create the measurement FIFOs/);
    assert.match(result.stdout, /Open the combined coverage report/);
    assert.doesNotMatch(result.calls, /measure\.cjs/);
});

test(`${runner}: --measure ends an interrupted stage before the cleanup`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure'], 'slow-cleanup', false, runner);
    assert.equal(result.status, 130, result.stderr);
    const database = new DatabaseSync(path.join(result.directory, 'coverage/report.sqlite'), {readOnly: true});
    t.after(() => database.close());
    const duration = Object.fromEntries(database.prepare('SELECT stage, duration_ms FROM measurement_stages').all().map(row => [row.stage, row.duration_ms]));
    assert.ok(duration.run >= 1000, `run ${duration.run}`);
    assert.ok(duration['browser-suite'] < 1000, `browser-suite ${duration['browser-suite']}`);
});

test(`${runner}: --measure keeps the measurements of a run whose asset refresh fails`, t => {
    const result = workflow(t, ['--include-machine-report', '--measure', '--refresh-assets'], 'refresh-assets', false, runner);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(measurements(result).stages, [{stage: 'run', outcome: 'failed', timed: 1}, {stage: 'preparation', outcome: 'failed', timed: 1}]);
});

test(`${runner}: publishes complete reports after cleanup`, t => {
    const result = workflow(t, [], '', false, runner);
    assert.equal(result.status, 0, result.stderr);
    const link = path.join(result.directory, 'src/pub/media/coverage');
    assert.equal(fs.readlinkSync(link), '../../../coverage/.site');
    assert.equal(fs.readFileSync(path.join(link, 'index.html'), 'utf8'), '<html>current</html>');
    assert.ok(fs.existsSync(path.join(link, 'summary.json')));
    assert.ok(fs.existsSync(path.join(result.directory, 'coverage/project-fixtures.json')));
    assert.equal(fs.existsSync(path.join(link, 'project-fixtures.json')), false);
    assert.match(result.stdout, /Open the combined coverage report: http:\/\/custom.test:8080\/shop\/media\/coverage\/index.html/);
    assert.doesNotMatch(result.stdout, /Local report:/);
    assert.ok(result.calls.lastIndexOf('project-hooks.php cleanup') < result.calls.indexOf('report-url.php'));
    assert.deepEqual(readJson(path.join(result.directory, 'coverage/suite-status.json')), {run: runId, [runner]: 0, cli: 0});
});

for (const failure of ['mount', 'warmup', 'interrupt', 'terminate', 'killed', 'signal', 'term-signal', 'run-id', 'php-report', 'xml-provenance', 'browser-report', 'xml-report', 'finalize', 'cleanup', 'url', 'staging', 'publish']) {
    test(`${runner}: ${failure} failure leaves no public report or success URL`, t => {
        const result = workflow(t, [], failure, false, runner, currentRuntime, directory => {
            fs.mkdirSync(path.join(directory, 'src/pub/media'), {recursive: true});
            fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'old report');
            fs.symlinkSync('../../../coverage', path.join(directory, 'src/pub/media/coverage'));
        });
        assert.notEqual(result.status, 0, result.stderr);
        assert.equal(fs.existsSync(path.join(result.directory, 'src/pub/media/coverage')), false);
        if (['cleanup', 'url', 'publish'].includes(failure)) assert.equal(result.status, 1, result.stderr);
        if (failure === 'cleanup') {
            assert.ok(fs.existsSync(path.join(result.directory, '.runtime/hooks-active')), 'Failed cleanup must retain the recovery marker');
            assert.doesNotMatch(result.calls, /report-url.php/, 'Failed cleanup must prevent publication');
        }
        if (['interrupt', 'terminate', 'killed', 'signal', 'term-signal'].includes(failure)) {
            // TERM is not trapped: it ends the run through the EXIT cleanup without waiting for the running suite.
            if (failure === 'term-signal') assert.ok(result.duration < 15000 && (result.status === 143 || result.signal === 'SIGTERM'), `${result.status} ${result.signal} ${result.duration}ms`);
            else assert.equal(result.status, failure === 'terminate' ? 143 : failure === 'killed' ? 137 : 130, result.stderr);
            assert.doesNotMatch(result.calls, /cli-relay|report.php|finalize.cjs/, 'An interrupted run must not continue');
            // The suite keeps running in the runner after docker exec returned; cleanup stops it before collection stops.
            assert.ok(result.calls.includes('exec -T runner bash bin/runner-suite stop\n'), 'An interrupted run must stop its suite');
            assert.ok(result.calls.indexOf('runner-suite stop') < result.calls.lastIndexOf('collection.php stop'));
            assert.equal(fs.existsSync(path.join(result.directory, '.runtime/runner-suite')), false);
        }
        if (failure === 'run-id') assert.match(result.stderr, /Cannot read the current run ID/);
        if (failure === 'url') assert.doesNotMatch(result.calls, /app test -r/, 'Invalid URL must stop publication');
    });
}

test(`${runner}: a repeated run removes obsolete report files`, t => {
    const result = workflow(t, [], '', false, runner, currentRuntime, directory => {
        fs.mkdirSync(path.join(directory, 'src/pub/media'), {recursive: true});
        fs.symlinkSync('../../../coverage', path.join(directory, 'src/pub/media/coverage'));
        fs.writeFileSync(path.join(directory, 'coverage/obsolete.html'), 'old');
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(result.directory, 'src/pub/media/coverage/obsolete.html')), false);
});

for (const kind of ['file', 'directory', 'symlink']) test(`${runner}: preserves conflicting ${kind}`, t => {
    const result = workflow(t, [], '', false, runner, currentRuntime, directory => {
        const destination = path.join(directory, 'src/pub/media/coverage');
        fs.mkdirSync(path.dirname(destination), {recursive: true});
        if (kind === 'file') fs.writeFileSync(destination, 'keep');
        else if (kind === 'directory') fs.mkdirSync(destination);
        else fs.symlinkSync('unrelated', destination);
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Move it aside first/);
    assert.ok(fs.lstatSync(path.join(result.directory, 'src/pub/media/coverage')));
});

const browserScript = runner === 'cypress' ? 'run-browser.cjs' : 'run-playwright.cjs';
const browserSelection = ' --selection .runtime/browser-spec-selection.json';
test(`${runner}: default run preserves running services, configuration and caches`, t => {
    const result = workflow(t, [], '', false, runner);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.calls, /^(up|run|stop|restart) |cache:|config:set|refresh-assets|base-url/m);
    assert.equal((result.calls.match(/project-hooks.php cleanup/g) || []).length, 1);
    assert.match(result.calls, /report.php/);
    assert.match(result.calls, /finalize.cjs/);
    const ordered = ['prepare.cjs', 'project-hooks.php before', 'project-hooks.php prepare', 'xml-manifest.php\n',
        `timeout --signal=TERM --kill-after=10s 600s node bin/${browserScript} --warmup`,
        '/php/manifest.php', 'collection.php start', `runner bash bin/runner-suite run node bin/${browserScript}${browserSelection}\n`, 'cli-relay', 'report.php',
        'xml-manifest.php check', 'report-xml.cjs', 'finalize.cjs', 'project-hooks.php cleanup', 'report-url.php'];
    for (const command of ordered) assert.ok(result.calls.includes(command), `Missing command: ${command}`);
    assert.doesNotMatch(result.calls, /runner-suite (check|stop)/, 'A run without a leftover suite needs no extra runner commands');
    for (let index = 1; index < ordered.length; index++) {
        assert.ok(result.calls.indexOf(ordered[index - 1]) < result.calls.indexOf(ordered[index]), `${ordered[index - 1]} must precede ${ordered[index]}`);
    }
});

test(`${runner}: mode detection runs after recovery and fails before preparing a new run`, t => {
    const result = workflow(t, [], 'mode-read', true, runner);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot read the Magento application mode/);
    assert.match(result.calls, /collection\.php stop[\s\S]*project-hooks\.php cleanup[\s\S]*application-mode\.php/);
    assert.doesNotMatch(result.calls, /prepare\.cjs|collection\.php start|project-hooks\.php before/);
});

for (const [mode, magento, expected] of [['fast', 'production'], ['debug', 'developer'],
    ['fast', 'developer', 'Magento is not in production mode. Run ./bin/deploy-production, or reinstall with --debug for Debug mode.'],
    ['debug', 'production', 'Magento is not in developer mode. Run ./bin/deploy-production for Fast mode, or reinstall with your saved flags and --debug.'],
    ['fast', 'default', 'Magento is not in production mode. Run ./bin/deploy-production, or reinstall with --debug for Debug mode.']]) {
    test(`${runner}: ${mode} mode with Magento in ${magento} mode ${expected ? 'fails before coverage' : 'reaches preparation with both modes'}`, t => {
        workflow.env = {TEST_MODE: mode, TEST_MAGENTO_MODE: magento};
        t.after(() => { delete workflow.env; });
        const result = workflow(t, [], '', false, runner);
        if (expected) {
            assert.equal(result.status, 1);
            assert.equal(result.stderr.trim(), expected);
            assert.doesNotMatch(result.calls, /prepare\.cjs|collection\.php start|project-hooks\.php before/);
        } else {
            assert.equal(result.status, 0, result.stderr);
            assert.match(result.calls, new RegExp(`-e MAGELENS_MODE=${mode} -e MAGENTO_MODE=${magento} .*node bin/prepare\\.cjs`));
        }
    });
}

if (runner === 'playwright') {
    // The store preflight requires developer mode. Test the coverage command's independent profile handling here.
    for (const [adapter, magento] of [['warden', 'developer'], ['ddev', 'default'], ['ddev', 'production'], ['ddev', 'developer']]) {
        test(`${adapter} coverage records Magento ${magento} mode without a MageLens mode`, t => {
            // Existing-store runs have no install profile, so bin/common leaves MAGELENS_MODE unset.
            workflow.env = {TEST_MODE: '', TEST_MAGENTO_MODE: magento, MAGELENS_STORE_ADAPTER: adapter, MAGELENS_STORE_RUNNER: runner};
            t.after(() => { delete workflow.env; });
            const result = workflow(t, [], '', false, runner, currentRuntime, directory => {
                fs.appendFileSync(path.join(directory, 'bin/common'), `
source_core() {
    if [[ "$1" == coverage-command/v1/command.sh ]]; then
        source ${JSON.stringify(require.resolve('@magelens/core/coverage-command/v1/command.sh'))}
        return
    fi
    [[ "$1" == environment-adapter/v1/${adapter}.sh ]] || return 1
    source ${JSON.stringify(require.resolve('@magelens/core/environment-adapter/v1/markshust.sh'))}
}
`);
                fs.mkdirSync(path.join(directory, `.runtime/${adapter}-session/workflow.lock`), {recursive: true});
                fs.symlinkSync(`${adapter}-session/workflow.lock`, path.join(directory, '.runtime/workflow.lock'));
            });
            assert.equal(result.status, 0, result.stderr);
            assert.match(result.calls, new RegExp(`-e MAGELENS_MODE= -e MAGENTO_MODE=${magento} -e MAGELENS_RECORDS=raw runner node bin/prepare\\.cjs`));
        });
    }
}

for (const [mode, records, expected] of [['fast', undefined, 'compressed'], ['debug', undefined, 'raw'], ['fast', 'raw', 'raw'], ['debug', 'compressed', 'compressed']]) {
    test(`${runner}: ${mode} mode ${records ? `with MAGELENS_RECORDS=${records} ` : ''}stores ${expected} PHP records`, t => {
        workflow.env = {TEST_MODE: mode, TEST_MAGENTO_MODE: mode === 'fast' ? 'production' : 'developer', ...(records && {MAGELENS_RECORDS: records})};
        t.after(() => { delete workflow.env; });
        const result = workflow(t, [], '', false, runner);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.calls, new RegExp(`-e MAGELENS_RECORDS=${expected} .*node bin/prepare\\.cjs`));
    });
}

test(`${runner}: an unknown PHP record storage fails before services start`, t => {
    workflow.env = {MAGELENS_RECORDS: 'zip'};
    t.after(() => { delete workflow.env; });
    const result = workflow(t, ['--start', '--restart-php'], '', false, runner);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), 'MAGELENS_RECORDS must be raw or compressed.');
    assert.equal(result.calls, '');
});

test(`${runner}: refreshes run only when requested`, t => {
    const result = workflow(t, ['--start', '--refresh-assets', '--refresh-cache', '--restart-php'], '', false, runner);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, /^up /m);
    assert.match(result.calls, /^restart -t 60 phpfpm$/m);
    assert.match(result.calls, /refresh-assets.sh/);
    assert.ok(result.calls.indexOf('bin/prepare.cjs') < result.calls.indexOf('refresh-assets.sh'),
        'Production static deployment uses the current instrumented assets');
    assert.doesNotMatch(result.calls, /cache:clean/, 'Asset refresh already cleans caches');
    const cache = workflow(t, ['--refresh-cache'], '', false, runner);
    assert.match(cache.calls, /cache:clean/);
    assert.doesNotMatch(cache.calls, /refresh-assets.sh/);
});

for (const source of ['browser', 'cli']) {
    test(`${runner}: ${source} infrastructure exits stop publication and preserve cleanup`, t => {
        for (const code of require('@magelens/core/coverage-command/v1/completion-contract').unexpectedExits) {
            const result = workflow(t, ['--include-machine-report', '--update-readme'], `${source}-exit-${code}`, false, runner);
            assert.equal(result.status, code, result.stderr);
            assert.doesNotMatch(result.calls, /report.php|finalize.cjs|public-report.cjs/);
            assert.match(result.calls, /collection.php stop/);
            assert.match(result.calls, /project-hooks.php cleanup/);
            assert.doesNotMatch(result.stdout, /Open the combined/);
            assert.ok(!fs.existsSync(path.join(result.directory, '.runtime/workflow.lock')));
        }
    });
}

for (const [failure, suites] of [['tests', `the ${runner} suite`], ['cli', 'the CLI suite'], ['both', `the ${runner} suite and the CLI suite`]]) {
    test(`${runner}: failed tests in ${suites} still run every suite and publish reports, then fail the run`, t => {
        const result = workflow(t, ['--update-readme'], failure, true, runner);
        assert.equal(result.status, 1, result.stderr);
        assert.equal((result.calls.match(/project-hooks.php cleanup/g) || []).length, 2, 'Recover interrupted fixtures and clean current fixtures');
        assert.equal((result.calls.match(/collection.php stop/g) || []).length, 2);
        const ordered = [`runner bash bin/runner-suite run node bin/${runner === 'cypress' ? 'run-browser' : 'run-playwright'}.cjs\n`, 'cli-relay', 'report.php',
            'finalize.cjs "$@" sh --update-readme', 'project-hooks.php cleanup', 'report-url.php'];
        for (let index = 1; index < ordered.length; index++) {
            assert.ok(result.calls.lastIndexOf(ordered[index - 1]) < result.calls.lastIndexOf(ordered[index]), `${ordered[index - 1]} must precede ${ordered[index]}`);
        }
        assert.equal(fs.readlinkSync(path.join(result.directory, 'src/pub/media/coverage')), '../../../coverage/.site');
        assert.match(result.stdout, /Open the combined coverage report: http:\/\/custom.test:8080/);
        assert.match(result.stderr, new RegExp(`Tests failed in ${suites}\\. The reports include their results\\.`));
        assert.deepEqual(readJson(path.join(result.directory, 'coverage/suite-status.json')),
            {run: runId, [runner]: failure === 'cli' ? 0 : 1, cli: failure === 'tests' ? 0 : 1});
        assert.equal(fs.existsSync(path.join(result.directory, '.runtime/hooks-active')), false);
    });
}

for (const failure of ['tests+finalize', 'tests+publish']) test(`${runner}: ${failure} failure after failed tests says that no report was published`, t => {
    const result = workflow(t, [], failure, false, runner);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(fs.existsSync(path.join(result.directory, 'src/pub/media/coverage')), false);
    assert.match(result.stderr, /The (cypress|playwright) suite failed\. No report was published\./);
    assert.doesNotMatch(result.stderr, /include their results/);
});

test(`${runner}: a suite still running from an interrupted run blocks a new run before coverage is touched`, t => {
    const result = workflow(t, [], 'leftover', false, runner, currentRuntime, directory => {
        fs.writeFileSync(path.join(directory, '.runtime/runner-suite'), '7 1\n');
        fs.writeFileSync(path.join(directory, 'coverage/index.html'), 'old report');
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Coverage did not start\. See the message above\./);
    assert.match(result.calls, /exec -T runner bash bin\/runner-suite check\n/);
    assert.doesNotMatch(result.calls, /prepare.cjs|collection.php start|runner-suite stop|project-hooks.php/);
    assert.equal(fs.readFileSync(path.join(result.directory, 'coverage/index.html'), 'utf8'), 'old report');
    assert.ok(fs.existsSync(path.join(result.directory, '.runtime/runner-suite')), 'The record of the running suite stays');
});

test(`${runner}: a stale suite record does not block the run`, t => {
    const result = workflow(t, [], '', false, runner, currentRuntime, directory => {
        fs.writeFileSync(path.join(directory, '.runtime/runner-suite'), '7 1\n');
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.calls.indexOf('runner-suite check') < result.calls.indexOf('prepare.cjs'));
    assert.doesNotMatch(result.calls, /runner-suite stop/);
});

test(`${runner}: an interrupt before the suite wrote its record still stops the suite`, t => {
    const result = workflow(t, [], 'early-interrupt', false, runner);
    assert.equal(result.status, 130, result.stderr);
    assert.ok(result.calls.indexOf('runner-suite stop') > result.calls.indexOf('runner-suite run node'));
    assert.ok(result.calls.indexOf('runner-suite stop') < result.calls.lastIndexOf('collection.php stop'));
});

test(`${runner}: a run that fails before the warm-up does not touch the runner suites`, t => {
    const result = workflow(t, [], 'mount', false, runner);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /runner-suite/);
});

test(`${runner}: a second interrupt during the cleanup still stops collection and cleans fixtures`, t => {
    const result = workflow(t, [], 'second-interrupt', false, runner);
    assert.equal(result.status, 130, result.stderr);
    const stop = result.calls.indexOf('runner-suite stop');
    assert.ok(stop > 0);
    assert.ok(result.calls.indexOf('collection.php stop', stop) > stop, 'Collection must stop after the second interrupt');
    assert.ok(result.calls.indexOf('project-hooks.php cleanup', stop) > stop, 'Fixtures must be cleaned after the second interrupt');
    assert.equal(fs.existsSync(path.join(result.directory, '.runtime/hooks-active')), false);
});

test(`${runner}: a suite that cannot be stopped fails the cleanup and keeps its record`, t => {
    const result = workflow(t, [], 'stop', false, runner);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(fs.existsSync(path.join(result.directory, '.runtime/runner-suite')), 'The next run must still see the suite');
    assert.match(result.calls, /collection.php stop\n(.|\n)*project-hooks.php cleanup/, 'The remaining cleanup still runs');
});

test(`${runner}: warm-up timeout cleans hooks before collection and does not run tests or reports`, t => {
    const result = workflow(t, [], 'warmup', false, runner);
    assert.equal(result.status, 124, result.stderr);
    assert.match(result.stderr, /exceeded its 10-minute limit/);
    assert.match(result.stderr, /warmup-diagnostics.json/);
    assert.equal((result.calls.match(/project-hooks.php cleanup/g) || []).length, 1);
    assert.doesNotMatch(result.calls, /collection.php start|runner node bin\/run-(browser|playwright).cjs\n|\/php\/manifest.php|report.php|finalize.cjs/);
    assert.equal(fs.existsSync(path.join(result.directory, '.runtime/hooks-active')), false);
});

for (const version of ['7', '8', '9']) test(`${runner}: runtime ${version} keeps the previous report and gives mode-specific reinstall guidance`, t => {
    t.after(() => { delete workflow.env; });
    for (const mode of ['debug', 'fast']) {
        workflow.env = {TEST_MODE: mode};
        const result = workflow(t, ['--start'], '', false, runner, version, directory => {
            fs.unlinkSync(path.join(directory, '.runtime/coverage-profile'));
            fs.mkdirSync(path.join(directory, 'src/pub/media'), {recursive: true});
            fs.mkdirSync(path.join(directory, 'coverage/.site'));
            fs.writeFileSync(path.join(directory, 'coverage/.site/index.html'), 'previous report');
            fs.symlinkSync('../../../coverage/.site', path.join(directory, 'src/pub/media/coverage'));
        });
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Rerun \.\/install\.sh.*saved platform, theme and runner flags.*PHP image/);
        assert.doesNotMatch(result.stderr, /Run \.\/install\.sh first/);
        assert.equal(result.stderr.includes('--debug'), mode === 'debug', result.stderr);
        assert.equal(result.calls, '');
        const link = path.join(result.directory, 'src/pub/media/coverage');
        assert.equal(fs.readlinkSync(link), '../../../coverage/.site');
        assert.equal(fs.readFileSync(path.join(link, 'index.html'), 'utf8'), 'previous report');
    }
});

test(`${runner}: old installations require an update before launching a headed browser`, t => {
    for (const version of ['2', '3', '4', '5', '6', '7', '8', '9']) {
        const result = workflow(t, [], '', false, runner, version);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /saved platform, theme and runner flags/);
        assert.match(result.stderr, /current browser runner/);
        assert.equal(result.calls, '');
    }
});
}

test('a v0.13 installation must rebuild before using the shared collector and runner APIs', t => {
    const result = workflow(t, ['--start'], '', false, 'cypress', '10');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Rerun/);
    assert.equal(result.calls, '');
});

test('the XML hook extension requires rebuilding an older Playwright installation', t => {
    const result = workflow(t, [], '', false, 'playwright', '4');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Rerun/);
});

test('offline help needs no archive and the verified cache rejects invalid requests without Docker or network', t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-offline-'));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    fs.mkdirSync(path.join(cwd, 'bin'));
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/run-coverage', 'bin/coverage-cleanup']) {
        fs.copyFileSync(projectFile(file), path.join(cwd, file));
    }
    for (const name of ['docker', 'wget', 'curl']) {
        fs.writeFileSync(path.join(cwd, 'bin', name), '#!/bin/sh\necho "$0" >> calls\nexit 1\n', {mode: 0o755});
    }
    const bootstrap = spawnSync('bash', ['-c', 'source bin/dependencies; load_dependencies dependencies.yaml; verified_core_archive'], {cwd, encoding: 'utf8'});
    assert.equal(bootstrap.status, 0, bootstrap.stderr);
    let cache = cwd;
    const run = (...args) => spawnSync('bash', ['bin/run-coverage', ...args], {
        cwd, encoding: 'utf8', env: {HOME: cwd, XDG_CACHE_HOME: cache, PATH: path.join(cwd, 'bin') + path.delimiter + process.env.PATH}
    });
    for (const flag of ['--help', '-h']) {
        const result = run(flag);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /--runner=cypress\|playwright/);
    }
    cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    for (const flag of ['--unknown', '--playwright', '--runner=other']) {
        const result = run('--start', flag);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Unknown option/);
    }
    assert.equal(fs.existsSync(path.join(cwd, '.runtime')), false);
    fs.mkdirSync(path.join(cwd, '.runtime'));
    const profile = path.join(cwd, '.runtime/install-profile');
    for (const [installed, requested] of [['cypress', 'playwright'], ['playwright', 'cypress']]) {
        const saved = `luma ${installed} mageos 8.4 debug\n`;
        fs.writeFileSync(profile, saved);
        const result = run('--start', '--runner=' + requested);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /not installed/);
        assert.equal(fs.readFileSync(profile, 'utf8'), saved);
    }
    assert.deepEqual(fs.readdirSync(path.join(cwd, '.runtime')), ['install-profile']);
    assert.equal(fs.existsSync(path.join(cwd, 'calls')), false);
    assert.equal(fs.existsSync(path.join(cwd, '.cache')), false);
});

test('help and invalid options do not touch the environment', t => {
    const help = workflow(t, ['--help']);
    assert.equal(help.calls, '');
    assert.match(help.stdout, /--update-readme/);
    assert.match(help.stdout, /--include-machine-report/);
    assert.match(help.stdout, /--measure +Also record stage durations/);
    const result = workflow(t, ['--unknown']);
    assert.equal(result.status, 1);
    assert.equal(result.calls, '');
});


test('coverage uses the installed Playwright runner without a command-line override', t => {
    const result = workflow(t, [], '', false, 'playwright');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, /run-playwright.cjs --warmup/);
    assert.match(result.calls, /runner bash bin\/runner-suite run node bin\/run-playwright.cjs --selection \.runtime\/browser-spec-selection\.json\n/);
    assert.doesNotMatch(result.calls, /run-browser.cjs/);
});

test('coverage refuses an uninstalled runner before touching services or collection', t => {
    workflow.env = {TEST_MODE: 'debug'};
    t.after(() => { delete workflow.env; });
    for (const [installed, requested] of [['cypress', 'playwright'], ['playwright', 'cypress']]) {
        const result = workflow(t, ['--runner=' + requested], '', false, installed);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /not installed/);
        assert.match(result.stderr, /install\.sh --debug/);
        assert.equal(result.calls, '');
    }
});

test('Cypress keeps raw counters and leaves all JavaScript exports to the verified report', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-cypress-report-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.copyFileSync(projectFile('package.json'), path.join(root, 'package.json'));
    const source = path.join(root, 'src/app/code/Application/Blog/view/example.js');
    fs.mkdirSync(path.dirname(source), {recursive: true});
    fs.writeFileSync(source, 'const covered = true;\n');
    const result = spawnSync(process.execPath, ['-e', `
        const [instrumentPath, taskPath, source] = process.argv.slice(1);
        const instrumenter = require(instrumentPath).createInstrumenter();
        instrumenter.instrumentSync('const covered = true;', source);
        const coverage = instrumenter.lastFileCoverage();
        coverage.s[0] = 1;
        require(taskPath)((event, tasks) => {
            if (event !== 'task') return;
            tasks.combineCoverage(JSON.stringify({[source]: coverage}));
            tasks.coverageReport().catch(error => { console.error(error); process.exitCode = 1; });
        }, {expose: {}});
    `, require.resolve('istanbul-lib-instrument'), require.resolve('@cypress/code-coverage/task'), source],
    {cwd: root, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const counters = readJson(path.join(root, '.nyc_output/out.json'));
    assert.equal(counters[source].s[0], 1);
    const exports = path.join(root, 'coverage/js');
    assert.deepEqual(fs.existsSync(exports) ? fs.readdirSync(exports) : [], []);
    assert.doesNotMatch(result.stdout, /Statements\s*:/);
});

test('local web report stages only presentation files and never follows input symlinks', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-public-report-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const coverage = path.join(root, 'coverage');
    const expected = ['index.html', 'overview.js', 'report.css', 'tests/attempt-1.html', 'combined/index.html', 'combined/source-1.html', 'combined/tree.js', 'combined/report.css',
        'report.sqlite', 'schema.sql', 'summary.json', 'php/clover.xml', 'php/_js/source-view.js',
        'js/report.css', 'js-application/index.html', 'templates/files/view.html', 'xml/coverage.json', 'badges/php.svg', 'badges/xml.svg',
        'html-validation/index.html', 'html-validation/results.json'];
    const privateFiles = ['attribution/index.json', 'raw/php/private.json', 'raw/templates/private.html', 'raw/html-validation/private.json', 'project-fixtures.json',
        'php/coverage-summary.json', 'playwright-artifacts/trace.zip', 'share-with-source.html'];
    for (const file of [...expected, ...privateFiles]) {
        const fullPath = path.join(coverage, file);
        fs.mkdirSync(path.dirname(fullPath), {recursive: true});
        fs.writeFileSync(fullPath, file);
    }
    fs.symlinkSync('../project-fixtures.json', path.join(coverage, 'js/leak.html'));
    fs.symlinkSync('../raw', path.join(coverage, 'php/linked'));
    const run = spawnSync(process.execPath, [projectFile('bin/public-report.cjs')], {cwd: root, encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    for (const file of expected) assert.equal(fs.readFileSync(path.join(coverage, '.site', file), 'utf8'), file);
    for (const file of [...privateFiles, 'js/leak.html', 'php/linked']) {
        assert.equal(fs.existsSync(path.join(coverage, '.site', file)), false, file);
    }
});

test('the standalone installer and coverage entry points follow the shared command contract', () => {
    require('@magelens/core/coverage-command/v1/contract').checkAdapter(projectFile());
});
