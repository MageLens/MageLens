// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {projectFile} = require('./project-path.cjs');

// Runs a browser suite script against stub runner packages, so only its exit status is under test.
function suite(t, script, stubs, args = [], env = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-suite-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const write = (file, content) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        fs.writeFileSync(path.join(root, file), content);
    };
    write(`bin/${script}`, fs.readFileSync(projectFile('bin', script)));
    write('bin/project.cjs', fs.readFileSync(projectFile('bin/project.cjs')));
    write('coverage/run.json', JSON.stringify({id: 'current-run'}));
    write('coverage/project-fixtures.json', '{}');
    for (const [file, content] of Object.entries(stubs)) write(file, content);
    if (script !== 'project.cjs' && !args.includes('--warmup')) {
        const runner = script === 'run-playwright.cjs' ? 'playwright' : 'cypress';
        if (runner === 'playwright') {
            write('playwright.config.cjs', 'module.exports = {testMatch: "playwright/e2e/**/*.spec.js"};');
            write('playwright/e2e/shop.spec.js', '');
        }
        const file = args[1] || 'selection.json';
        if (fs.existsSync(path.join(root, file))) {
            for (const spec of readJson(path.join(root, file)).specs) write(spec, '');
            fs.unlinkSync(path.join(root, file));
        }
        const discovery = spawnSync(process.execPath, ['bin/project.cjs', runner, '--write-selection', file], {
            cwd: root, encoding: 'utf8', env: {...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))}
        });
        assert.equal(discovery.status, 0, discovery.stderr);
        const {id: selectionId} = readJson(path.join(root, file));
        const run = readJson(path.join(root, 'coverage/run.json'));
        write('coverage/run.json', JSON.stringify({...run, runner, selectionId}));
        args = ['--selection', file];
    }
    return spawnSync(process.execPath, [`bin/${script}`, ...args], {cwd: root, encoding: 'utf8', env: {
        ...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json'))), ...env
    }});
}

function cypress(t, tests, args = []) {
    const counts = state => tests.filter(test => test.state === state).length;
    const results = {browserName: 'chrome-for-testing', browserVersion: '1', status: 'finished',
        totalTests: tests.length, totalPassed: counts('passed'), totalFailed: counts('failed'), totalPending: counts('pending'), totalSkipped: counts('skipped'),
        runs: [{spec: {relative: args.includes('--warmup') ? 'cypress/warmup/storefront.cy.js' : 'cypress/e2e/shop.cy.js'}, tests}]};
    return suite(t, 'run-browser.cjs', {
        'cypress/e2e/shop.cy.js': '',
        'cypress.config.cjs': 'module.exports = {e2e: {specPattern: "cypress/e2e/**/*.cy.js"}};',
        'node_modules/cypress/index.js': `module.exports = {run: async () => (${JSON.stringify(results)})};`,
        'node_modules/@magelens/core/browser-runner/v1.js': 'module.exports = {verifyInstalled: () => null};'
    }, args);
}

const attempt = (title, state) => ({title: [title], state});

test('Cypress: skipped and pending tests do not fail the suite', t => {
    const result = cypress(t, [attempt('passes', 'passed'), attempt('is skipped', 'pending'), attempt('follows a failed hook', 'skipped')]);
    assert.equal(result.status, 0, result.stderr);
});

test('Cypress: a failed test fails the suite', t => {
    const result = cypress(t, [attempt('passes', 'passed'), attempt('fails', 'failed')]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /The full Cypress suite did not pass/);
});

test('Cypress launches a large suite from its config and verifies the reported spec list', t => {
    const specs = Array.from({length: 1000}, (_, index) =>
        'src/app/code/Acme/Storefront' + String(index).padStart(4, '0') +
        '/Test/Cypress/' + 'extended-storefront-scenarios/'.repeat(5) + 'shop.cy.js');
    assert.ok(Buffer.byteLength(specs.join(',')) > 128 * 1024);
    function run(reported) {
        return suite(t, 'run-browser.cjs', {
            '.runtime/browser-spec-selection.json': JSON.stringify({schema: 1, runner: 'cypress', specs}),
            'reported-specs.json': JSON.stringify(reported),
            'cypress.config.cjs': 'module.exports = {e2e: {specPattern: "src/app/code/**/Test/Cypress/**/*.cy.js"}};',
            'node_modules/cypress/index.js': `
                const assert = require('node:assert/strict');
                const fs = require('node:fs');
                module.exports.run = async options => {
                    assert.ok(options.spec === undefined, 'Cypress must discover specs from its config');
                    assert.ok(options.config?.specPattern === undefined, 'Keep the configured spec patterns');
                    const specs = JSON.parse(fs.readFileSync('reported-specs.json', 'utf8'));
                    return {status: 'finished', totalTests: specs.length, totalPassed: specs.length,
                        totalSkipped: 0, totalPending: 0, totalFailed: 0,
                        runs: specs.map(relative => ({spec: {relative}, tests: [{title: ['passes'], state: 'passed'}]}))};
                };
            `,
            'node_modules/@magelens/core/browser-runner/v1.js': 'module.exports = {verifyInstalled: () => null};'
        }, ['--selection', '.runtime/browser-spec-selection.json']);
    }
    const matched = run([...specs].reverse());
    assert.equal(matched.status, 0, matched.stderr);

    const mismatched = run([...specs.slice(1), 'cypress/e2e/unexpected.cy.js']);
    assert.equal(mismatched.status, 1, mismatched.stderr);
    assert.match(mismatched.stderr, /The full Cypress suite did not pass/);
});

test('Cypress: the warm-up still requires every test to pass', t => {
    const result = cypress(t, [attempt('warms', 'passed'), attempt('is skipped', 'pending')], ['--warmup']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Browser warm-up did not pass/);
});

test('Playwright preflight distinguishes discovered files, an empty suite and config errors', t => {
    const config = {'playwright.config.cjs': 'module.exports = {testDir: "playwright", testMatch: "**/*.spec.js"};'};
    const list = files => suite(t, 'project.cjs', files, ['playwright'], {
        NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))
    });
    const withSpec = list({...config, 'playwright/e2e/.hidden/demo.spec.js':
        'require("node:fs").readFileSync("coverage/not-prepared.json");'});
    assert.equal(withSpec.status, 0, withSpec.stderr);

    const empty = list(config);
    assert.equal(empty.status, 3, empty.stderr);
    assert.match(empty.stdout, /No Playwright tests available/);

    const error = list({'playwright.config.cjs': 'throw new Error("Cannot load config");'});
    assert.equal(error.status, 1);
    assert.match(error.stderr, /Cannot load config/);
});

function playwright(t, results, status) {
    return suite(t, 'run-playwright.cjs', {
        'playwright/e2e/shop.spec.js': '',
        'bin/browser-navigation.cjs': 'module.exports = {};',
        'node_modules/@playwright/test/index.js': 'module.exports = {chromium: null};',
        'node_modules/@playwright/test/cli.js': `require('node:fs').writeFileSync('coverage/playwright-results.json', ${JSON.stringify(JSON.stringify(results))});
process.exitCode = ${status};`
    });
}

function playwrightReport(status, ...states) {
    const {playwrightResults} = require('@magelens/core/browser-suite/v1');
    const cases = states.map((state, index) => ({
        title: 'scenario ' + index, location: {file: 'playwright/e2e/shop.spec.js'},
        results: state === 'pending' ? [] : [{status: state}]
    }));
    return {...playwrightResults('current-run', status, cases, {annotation: 'magelens-browser'}),
        projects: [{name: '', specs: ['playwright/e2e/shop.spec.js']}]};
}

test('Playwright exposes the project coverage adapter to DDEV and Warden specs', t => {
    const result = suite(t, 'run-playwright.cjs', {
        'bin/browser-navigation.cjs': 'module.exports = {};',
        'node_modules/@playwright/test/index.js': 'module.exports = {chromium: null};',
        'playwright/support.cjs': 'exports.test = title => console.log(title);',
        'ddev.spec.js': fs.readFileSync(path.join(__dirname, 'ddev/todo.spec.js')),
        'warden.spec.js': fs.readFileSync(path.join(__dirname, 'warden/todo.spec.js')),
        'node_modules/@playwright/test/cli.js': `
            require('../../../ddev.spec.js');
            require('../../../warden.spec.js');
            require('node:fs').writeFileSync('coverage/playwright-results.json',
                JSON.stringify(${JSON.stringify(playwrightReport('passed', 'passed', 'passed'))}));
        `
    }, [], {SAMPLE_PLAYWRIGHT_ADAPTER: undefined});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 2);
});

test('Playwright: skipped tests do not fail the suite', t => {
    const result = playwright(t, playwrightReport('passed', 'passed', 'passed', 'skipped'), 0);
    assert.equal(result.status, 0, result.stderr);
});

test('Playwright rejects a missing selected spec even after a successful exit', t => {
    const result = playwright(t, {...playwrightReport('passed', 'passed'), specs: ['other.spec.js']}, 0);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /The full Playwright suite did not pass/);
});

test('Playwright rejects a failed test hidden by passing totals', t => {
    const report = playwrightReport('passed', 'passed');
    report.tests[0].status = 'failed';
    const result = playwright(t, report, 0);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /The full Playwright suite did not pass/);
});

test('Playwright: a failed test or an unfinished run fails the suite', t => {
    assert.equal(playwright(t, playwrightReport('failed', 'passed', 'failed', 'skipped'), 1).status, 1);
    assert.equal(playwright(t, playwrightReport('timedout', 'passed', 'passed', 'pending'), 0).status, 1);
});

for (const [mode, runnerUi] of [['fast', false], ['debug', true], [null, true]]) {
    for (const args of [[], ['--warmup']]) {
        test(`Cypress ${args.length ? 'warm-up' : 'suite'} in ${mode ?? 'an unselected'} mode runs ${runnerUi ? 'with' : 'without'} the Runner UI`, t => {
            const spec = args.length ? 'cypress/warmup/storefront.cy.js' : 'cypress/e2e/shop.cy.js';
            const result = suite(t, 'run-browser.cjs', {
                'coverage/run.json': JSON.stringify({id: 'current-run', mode: {magelens: mode, magento: null}}),
                'cypress/e2e/shop.cy.js': '',
                'cypress.config.cjs': 'module.exports = {e2e: {specPattern: "cypress/e2e/**/*.cy.js"}};',
                'node_modules/cypress/index.js': `module.exports = {run: async options => {
                    require('node:assert/strict').deepEqual([options.runnerUi, options.headed], [${runnerUi}, true]);
                    return {browserName: 'chrome-for-testing', browserVersion: '1', status: 'finished', totalTests: 1, totalPassed: 1,
                        totalFailed: 0, totalPending: 0, totalSkipped: 0, runs: [{spec: {relative: ${JSON.stringify(spec)}}, tests: [{title: ['passes'], state: 'passed'}]}]};
                }};`,
                'node_modules/@magelens/core/browser-runner/v1.js': 'module.exports = {verifyInstalled: () => null};'
            }, args);
            assert.equal(result.status, 0, result.stderr);
        });
    }
}
