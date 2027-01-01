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
const {createInstrumenter} = require('istanbul-lib-instrument');
const {createCoverageMap} = require('istanbul-lib-coverage');
const {installCoveragePublisher} = require('@magelens/core/browser-suite/v1');
const {publisherOptions, recordUiSnapshot} = require(projectFile('playwright/coverage-snapshots.cjs'));
const Reporter = require(projectFile('playwright/reporter.cjs'));
const {isCoverageExcluded} = require(projectFile('bin/project.cjs'));
const {observeStorefrontReadiness} = require('./fixtures/blog/src/app/code/Application/Blog/Test/storefront-readiness.cjs');

function documentWithCoverage(send) {
    const win = {
        crypto, send, __coverage__: {},
        setInterval(tick) { this.tick = tick; },
        addEventListener(name, listener) { this[name] = listener; }
    };
    installCoveragePublisher({...publisherOptions, binding: 'send'}, win);
    return win;
}

function instrument(file) {
    const instrumenter = createInstrumenter({reportLogic: true});
    instrumenter.instrumentSync('function check(a, b) { return a && b; } check(1, 2);', file);
    return structuredClone(instrumenter.lastFileCoverage());
}

test('Playwright transfers Istanbul maps once per document and reconstructs exact cumulative coverage', async () => {
    const snapshots = new Map(), ui = new Map(), messages = [];
    const send = payload => {
        assert.equal(typeof payload, 'string');
        messages.push(JSON.parse(payload));
        recordUiSnapshot(snapshots, ui, payload);
    };
    const page = documentWithCoverage(send);
    const first = page.__coverage__['first.js'] = instrument('first.js');
    page.__mageLensUiEffects = {snapshot: () => [{type: 'ui-rendered'}]};
    await page.tick();
    assert.deepEqual(messages[0].coverage, page.__coverage__);
    first.s[0] = 4;
    first.f[0] = 3;
    first.b[0] = [3, 2];
    first.bT[0] = [2, 1];
    page.__coverage__['late.js'] = instrument('late.js');
    await page.tick();
    assert.deepEqual(Object.keys(messages[1].coverage['first.js']), ['s', 'f', 'b', 'bT']);
    assert.deepEqual(messages[1].coverage['late.js'], page.__coverage__['late.js']);
    assert.deepEqual(snapshots.get(messages[0].id).coverage, page.__coverage__);
    first.s[0]++;
    await page.send_flush();
    assert.equal(messages[2].coverage['late.js'].statementMap, undefined);
    assert.deepEqual(snapshots.get(messages[0].id).coverage, page.__coverage__);
    assert.deepEqual([...ui.values()], [{type: 'ui-rendered'}]);

    const frame = documentWithCoverage(send);
    frame.__coverage__['first.js'] = instrument('first.js');
    frame.__coverage__['first.js'].s[0] = 7;
    await frame.send_flush();
    assert.deepEqual(messages[3].coverage, frame.__coverage__);
    const total = createCoverageMap({});
    for (const snapshot of snapshots.values()) total.merge(snapshot.coverage);
    assert.equal(total.fileCoverageFor('first.js').s[0], 12);
});

test('Playwright bounds periodic transfers while pagehide and explicit flush capture outstanding changes', async () => {
    const snapshots = new Map(), ui = new Map(), messages = [];
    const slow = Promise.withResolvers();
    const page = documentWithCoverage(async payload => {
        messages.push(JSON.parse(payload));
        if (messages.length === 1) await slow.promise;
        recordUiSnapshot(snapshots, ui, payload);
    });
    const file = page.__coverage__['test.js'] = instrument('test.js');
    const pending = page.tick();
    await page.tick();
    await page.tick();
    assert.equal(messages.length, 1);
    file.s[0] = 2;
    await page.pagehide();
    assert.deepEqual(messages[1].coverage, page.__coverage__, 'Maps still in flight must accompany pagehide');
    file.s[0] = 3;
    await page.send_flush();
    assert.equal(messages[2].coverage['test.js'].statementMap, undefined);
    slow.resolve();
    await pending;
    assert.deepEqual(snapshots.get(messages[0].id).coverage, page.__coverage__, 'Late snapshots cannot roll counters back');
});

test('Playwright resends unacknowledged or replaced maps and propagates explicit flush failures', async () => {
    const messages = [];
    const page = documentWithCoverage(payload => {
        messages.push(JSON.parse(payload).coverage);
        if (messages.length <= 2) throw new Error('transfer failed');
    });
    const file = page.__coverage__['test.js'] = instrument('test.js');
    await page.tick();
    await assert.rejects(page.send_flush(), /transfer failed/);
    await page.tick();
    assert.deepEqual(messages[2], page.__coverage__);
    file.statementMap = {...file.statementMap, 99: file.statementMap[0]};
    await page.send_flush();
    assert.deepEqual(messages[3], page.__coverage__);
});

test('storefront readiness observes both real message sources in either order and resets for each document', () => {
    for (const order of [['messages-loaded', 'private-content-loaded'], ['private-content-loaded', 'messages-loaded']]) {
        const document = new EventTarget();
        observeStorefrontReadiness(document);
        document.dispatchEvent(new Event('load'));
        assert.deepEqual(document.__magelensStorefrontReady, {messages: false, privateContent: false});
        document.dispatchEvent(new Event(order[0]));
        assert.equal(Object.values(document.__magelensStorefrontReady).every(Boolean), false);
        document.dispatchEvent(new Event(order[1]));
        assert.deepEqual(document.__magelensStorefrontReady, {messages: true, privateContent: true});
    }
});

test('Playwright report counts outcomes, including expected failures, and distinguishes unexecuted tests', t => {
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-playwright-report-'));
    t.after(() => {process.chdir(cwd); fs.rmSync(root, {recursive: true, force: true});});
    process.chdir(root);
    fs.mkdirSync('coverage');
    fs.writeFileSync('coverage/run.json', JSON.stringify({id: 'a'.repeat(32)}));
    // [last result status, Playwright outcome, reported state]; test.fail() makes a failure expected.
    const states = [['passed', 'expected', 'passed'], ['failed', 'unexpected', 'failed'], ['timedOut', 'unexpected', 'failed'],
        ['interrupted', 'skipped', 'failed'], ['skipped', 'skipped', 'skipped'], [null, 'skipped', 'pending'],
        ['failed', 'expected', 'passed'], ['passed', 'unexpected', 'failed'], ['passed', 'flaky', 'passed']];
    const reporter = new Reporter();
    reporter.onBegin({projects: [], filteredProjects: []}, {suites: [], allTests: () => states.map(([status, outcome], index) => ({
        title: `scenario ${index}`, results: status ? [{status}] : [], outcome: () => outcome, location: {file: `spec-${index}.js`},
        annotations: [{type: 'magelens-browser', description: JSON.stringify({name: 'chrome', version: '156.0.8078.80'})}]
    }))});
    reporter.onEnd({status: 'failed'});
    const result = readJson('coverage/playwright-results.json');
    assert.equal(result.run, 'a'.repeat(32));
    assert.equal(result.runner, 'playwright');
    assert.deepEqual(result.browser, {name: 'chrome', version: '156.0.8078.80'});
    assert.equal(result.totalTests, 9);
    assert.equal(result.totalPassed, 3);
    assert.equal(result.totalFailed, 4);
    assert.equal(result.totalSkipped, 1);
    assert.equal(result.totalPending, 1);
    assert.deepEqual(result.tests, states.map(([, , state], index) => ({title: `scenario ${index}`, status: state})));
});

test('Playwright specs and support code cannot inflate application coverage', () => {
    for (const file of ['app/code/Client/Module/Test/Playwright/cart.spec.js', 'app/design/frontend/Client/shop/web/cart.spec.ts', 'app/design/frontend/Client/shop/web/playwright/support.js']) {
        assert.equal(isCoverageExcluded(file), true, file);
    }
    assert.equal(isCoverageExcluded('app/design/frontend/Client/shop/web/js/cart.js'), false);
});
