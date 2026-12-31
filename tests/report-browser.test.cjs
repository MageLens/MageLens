// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const contract = require('@magelens/core/istanbul-coverage/v1/contract');
const {execFileSync, spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {createInstrumenter} = require('istanbul-lib-instrument');
const {prepare} = require(projectFile('bin/prepare.cjs'));
const {suiteReport: browserReport} = require('@magelens/core/coverage-command/v1/completion-contract');
const {suiteOutcome} = require(projectFile('bin/check-coverage-inputs.cjs'));
const {createMeasurer} = require(projectFile('bin/measure.cjs'));
const {writeAttribution} = require(projectFile('bin/report-attribution.cjs'));
const {newAttemptId, startAttempt, finishAttempt, recordJavascript, playwrightSnapshot} = require(projectFile('bin/test-attempts.cjs'));
const {sparseCounters} = require(projectFile('bin/javascript-attempts.cjs'));
const projectRoot = projectFile();

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-browser-report-'));
    const before = process.cwd();
    process.chdir(root);
    t.after(() => { process.chdir(before); fs.rmSync(root, {recursive: true, force: true}); });
    for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(`${projectRoot}/${file}`, file);
    fs.symlinkSync(path.dirname(path.dirname(require.resolve('nyc/package.json'))), 'node_modules', 'dir');
    fs.writeFileSync('README.md', '<!-- coverage-badges:start -->\n<!-- coverage-badges:end -->');
    const base = 'app/code/Acme/Blog';
    const write = (file, content) => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, content); };
    write(`src/${base}/etc/module.xml`, '<config><module name="Acme_Blog"/></config>');
    write(`src/${base}/Example.php`, '<?php echo 42;');
    for (const name of ['loaded', 'unvisited']) write(`src/${base}/view/frontend/web/js/${name}.js`, `window.${name} = true;`);
    write(`src/${base}/view/frontend/web/template/example.html`, '<span data-bind="text: title"></span>');
    prepare({themeRoots: []});
    fs.mkdirSync('.nyc_output', {recursive: true});
    return {base, write};
}

function coverage(file) {
    const instrumenter = createInstrumenter();
    instrumenter.instrumentSync('window.example = true;', path.resolve(file));
    return instrumenter.lastFileCoverage();
}

function browserResults(run, statuses = ['passed'], status = 0, {historical = false} = {}) {
    if (statuses.includes('passed') && !status) {
        const id = newAttemptId();
        startAttempt({id, runner: run.runner, spec: 'shop.js', test: ['opens the cart']});
        finishAttempt({id, outcome: 'passed'});
        if (run.runner === 'playwright') fs.writeFileSync(playwrightSnapshot(id), '{}');
    }
    fs.writeFileSync('coverage/suite-status.json', JSON.stringify({run: run.id, [run.runner]: status, cli: 0}));
    const file = '.runtime/browser-spec-selection.json';
    const descriptor = JSON.parse(fs.readFileSync('coverage/run.json'));
    const results = browserReport(run.id, run.runner, statuses);
    if (historical) {
        // Archived inputs stored only file names. Exercise the older reader
        // separately from the native, fingerprinted fixtures below.
        delete descriptor.executionSchema;
        delete run.executionSchema;
        fs.writeFileSync(file, JSON.stringify({schema: 1, runner: run.runner, specs: ['shop.js']}));
    } else {
        fs.writeFileSync('shop.js', 'throw Error("discovery must not execute a test")');
        fs.writeFileSync(run.runner + '.config.cjs', run.runner === 'cypress'
            ? "module.exports = {e2e: {specPattern: 'shop.js'}}" : "module.exports = {testMatch: '**/shop.js'}");
        fs.rmSync(file, {force: true});
        execFileSync(process.execPath, [projectFile('bin/project.cjs'), run.runner, '--write-selection', file]);
        const selection = JSON.parse(fs.readFileSync(file));
        descriptor.selectionId = run.selectionId = selection.id;
        results.projects = selection.projects;
        fs.writeFileSync('coverage/cli-results.json', JSON.stringify(browserReport(run.id, 'cli', [])));
    }
    fs.writeFileSync('coverage/run.json', JSON.stringify(descriptor));
    fs.writeFileSync(`coverage/${run.runner}-results.json`, JSON.stringify(results));
}

function phpReport(run, base, write) {
    write('coverage/php/coverage-summary.json', JSON.stringify({run: run.id, total: 1, covered: 1, percent: 100}));
    write('coverage/php/line-coverage.json', JSON.stringify({[base + '/Example.php']: {1: 1}}));
}

test('XML drift keeps independent browser results only for the original sources', t => {
    const {base} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    run.incomplete = {xml: 'XML configuration, scope or provenance changed during collection: database override added default/0 blog/display/title.'};
    fs.writeFileSync('coverage/run.json', JSON.stringify(run));
    browserResults(run);
    const report = () => execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')], {stdio: 'pipe'});
    report();
    assert.equal(JSON.parse(fs.readFileSync('coverage/javascript-summary.json')).run, run.id);
    assert.equal(JSON.parse(fs.readFileSync('coverage/templates/coverage-summary.json')).status, 'inventory_only');
    assert.equal(fs.existsSync('coverage/report.sqlite'), false);
    assert.throws(writeAttribution, /Incomplete coverage: .*database override added default\/0 blog\/display\/title/);
    fs.appendFileSync(`src/${base}/view/frontend/web/js/loaded.js`, 'window.changed = true;');
    assert.throws(report, error => error.stderr.toString().includes('Original sources changed'));
    for (const file of ['summary.json', 'js', 'javascript-summary.json', 'templates']) assert.equal(fs.existsSync('coverage/' + file), false);
    assert.match(JSON.parse(fs.readFileSync('coverage/run.json')).incomplete.browser, /Original sources changed/);
});

function executeChangedScript(script) {
    const edited = fs.readFileSync(script, 'utf8').replace('window.loaded = true;', 'window.loaded = false;');
    fs.writeFileSync(script, edited);
    const context = {window: {}};
    vm.runInNewContext(edited, context);
    assert.equal(context.window.loaded, false);
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify(context.window.__coverage__));
}

test('a successful PHP check cannot vouch for changed browser instrumentation', t => {
    const {base, write} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    assert.equal(run.incomplete, undefined);
    executeChangedScript(`.runtime/${base}/view/frontend/web/js/loaded.js`);
    browserResults(run);
    phpReport(run, base, write);
    for (const machine of [false, true]) {
        for (const report of ['coverage-final', 'coverage-summary']) write(`coverage/js/${report}.json`, '{"pct":100}');
        if (machine) write('coverage/raw/templates/invalid.mtc', '{}');
        const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'),
            ...(machine ? ['--include-machine-report'] : [])], {encoding: 'utf8'});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Browser instrumentation changed/);
        for (const file of ['js', 'javascript-summary.json', 'templates']) assert.equal(fs.existsSync('coverage/' + file), false);
    }
    const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
    t.after(() => db.close());
    assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'php'").get().covered, 1);
    for (const collector of ['js', 'template']) {
        assert.equal(db.prepare('SELECT status FROM manifest WHERE collector = ?').get(collector).status, 'not_collected');
        assert.equal(db.prepare('SELECT 1 FROM metric_totals WHERE source_type = ?').get(collector), undefined);
    }
});

for (const change of ['script', 'template', 'removed', 'added', 'symlink']) {
    test(`incomplete runs refuse changed browser instrumentation before reporting: ${change}`, t => {
        const {base} = fixture(t);
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        run.incomplete = {php: 'Deployment changed during the suite: source tree.'};
        fs.writeFileSync('coverage/run.json', JSON.stringify(run));
        const web = `.runtime/${base}/view/frontend/web`;
        const script = web + '/js/loaded.js';
        const template = web + '/template/example.html';
        if (change === 'script') executeChangedScript(script);
        if (change === 'template') fs.appendFileSync(template, '<span/>');
        if (change === 'removed') fs.unlinkSync(template);
        if (change === 'added') fs.writeFileSync(web + '/js/new.js', 'window.extra = true;');
        if (change === 'symlink') {
            fs.renameSync(template, 'copy.html');
            fs.symlinkSync(path.resolve('copy.html'), template);
        }
        assert.throws(() => execFileSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {stdio: 'pipe'}),
            error => /Browser instrumentation changed|Symlinked source/.test(error.stderr));
        for (const file of ['js', 'templates', 'report.sqlite']) assert.equal(fs.existsSync('coverage/' + file), false);
    });
}

for (const gate of ['php', 'phpCollection', 'xml', 'xmlCollection']) {
    test(`private database keeps only verified reports after ${gate} failure`, t => {
        const {base, write} = fixture(t);
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        const phpUnavailable = gate === 'php' || gate === 'phpCollection';
        const measured = gate !== 'xmlCollection';
        const writer = measured && createMeasurer();
        if (measured) writer.handle('prepared');
        run.incomplete = {[gate]: 'Failed validation.'};
        write('coverage/run.json', JSON.stringify(run));
        browserResults(run);
        if (gate === 'php') fs.appendFileSync(`.runtime/${base}/Example.php`, '\n');
        else {
            phpReport(run, base, write);
            write('coverage/raw/templates/empty.mtc', JSON.stringify({schemaVersion: 2, recordId: 'empty', ids: [], hits: {}}));
        }
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), context);
        write('.nyc_output/out.json', JSON.stringify(context.window.__coverage__));
        if (measured) writer.handle('start browser-report');
        execFileSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report', ...(measured ? ['--measure'] : [])]);
        if (measured) {
            writer.handle('end browser-report');
            writer.handle('finish 65');
        }
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        t.after(() => db.close());
        const statuses = Object.fromEntries(db.prepare('SELECT collector, status FROM manifest WHERE run_id = ?')
            .all(run.id).map(row => [row.collector, row.status]));
        assert.deepEqual(statuses, {js: 'collected', template: gate === 'php' ? 'inventory_only' : 'collected',
            php: phpUnavailable ? 'not_collected' : 'collected', xml: 'not_collected', 'test-attribution': 'not_collected',
            ...(measured ? {measurements: 'collected'} : {})});
        const totals = db.prepare('SELECT total, covered, percent FROM metric_totals WHERE source_type = ? AND metric = ?');
        assert.deepEqual({...totals.get('js', 'statements')}, {total: 2, covered: 1, percent: 50});
        assert.equal(totals.get('php', 'lines')?.covered, phpUnavailable ? undefined : 1);
        assert.equal(totals.get('template', 'statements').percent, gate === 'php' ? null : 0);
        assert.equal(totals.get('xml', 'lines'), undefined);
        if (measured) assert.equal(db.prepare("SELECT outcome FROM measurement_stages WHERE stage = 'run'").get().outcome, 'failed');
        for (const file of ['index.html', 'summary.json', 'badges', 'attribution']) assert.equal(fs.existsSync('coverage/' + file), false);
    });
}

test('only the prepared, zero-hit JavaScript baseline can contribute to a report', t => {
    const {base, write} = fixture(t);
    const asset = base + '/view/frontend/web/js/loaded.js';
    write('src/' + asset, contract.branchSources.browser);
    write('coverage.config.json', JSON.stringify({javascript: {requiredExecuted: [asset]}}));
    prepare({themeRoots: []});
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    browserResults(run);
    const original = fs.readFileSync('.runtime/js-baseline.json', 'utf8');
    const reject = (change, matchingHash, pattern) => {
        const baseline = JSON.parse(original);
        change(baseline[path.resolve('src', asset)]);
        const bytes = JSON.stringify(baseline);
        write('.runtime/js-baseline.json', bytes);
        const javascriptBaselineHash = matchingHash ? createHash('sha256').update(bytes).digest('hex') : run.javascriptBaselineHash;
        write('coverage/run.json', JSON.stringify({...run, javascriptBaselineHash, incomplete: {xml: 'Configuration drift'}}));
        const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs')], {encoding: 'utf8'});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, pattern);
        assert.equal(fs.existsSync('coverage/javascript-summary.json'), false);
    };
    reject(data => data.s[0]++, false, /JavaScript baseline/);
    reject(data => data.statementMap[0].start.line++, false, /JavaScript baseline changed/);
    // Even an internally consistent cache cannot supply execution evidence.
    for (const change of [data => data.s[0]++, data => data.f[0]++, data => data.b[0][0]++]) {
        reject(change, true, /JavaScript baseline.*non-zero/);
    }
    prepare({themeRoots: []});
    assert.equal(fs.readFileSync('.runtime/js-baseline.json', 'utf8'), original);
    const restored = JSON.parse(fs.readFileSync('coverage/run.json'));
    browserResults(restored);
    const context = {window: {}};
    vm.runInNewContext(fs.readFileSync('.runtime/' + asset, 'utf8'), context);
    write('.nyc_output/out.json', JSON.stringify(context.window.__coverage__));
    execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')]);
    assert.equal(JSON.parse(fs.readFileSync('coverage/javascript-summary.json')).groups.all.statements.covered, 1);
});

for (const [filter, fails] of [['grep: /@cart/', false], ['projects: [{grepInvert: /@admin/}]', true]]) {
    test(`Playwright honors ${filter} during execution and report validation`, t => {
        const {write} = fixture(t);
        const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), runner: 'playwright'};
        write('coverage/run.json', JSON.stringify(run));
        write('playwright.config.cjs', `module.exports = {
            testMatch: '**/*.spec.js', workers: 1, ${filter},
            reporter: [[${JSON.stringify(projectFile('playwright/reporter.cjs'))}]]
        };`);
        write('cart.spec.js', `
            const {test} = require('@playwright/test');
            require('node:fs').readFileSync('coverage/project-fixtures.json');
            test('opens the cart', {tag: '@cart'}, () => { ${fails ? 'throw new Error("cart failure");' : ''} });
        `);
        write('admin.spec.js', `require('@playwright/test').test('logs in @admin', () => { throw new Error('filtered out'); });`);
        const selection = '.runtime/browser-spec-selection.json';
        execFileSync(process.execPath, [projectFile('bin/project.cjs'), 'playwright', '--write-selection', selection]);
        const original = fs.readFileSync(selection, 'utf8');
        assert.equal(JSON.parse(original).specs.length, 2);
        run.selectionId = JSON.parse(original).id;
        write('coverage/run.json', JSON.stringify(run));
        write('coverage/project-fixtures.json', '{}');
        const result = spawnSync(process.execPath, [projectFile('bin/run-playwright.cjs'), '--selection', selection],
            {encoding: 'utf8', timeout: 30000});
        assert.equal(result.status, Number(fails), result.stderr);
        assert.equal(fs.readFileSync(selection, 'utf8'), original);
        const report = JSON.parse(fs.readFileSync('coverage/playwright-results.json'));
        assert.deepEqual(report.specs, [path.resolve('cart.spec.js')]);
        const validate = results => suiteOutcome(run, 'playwright', results, {run: run.id, playwright: result.status}, {snapshots: ['cart']});
        assert.deepEqual(validate(report).failedTests, fails ? ['opens the cart'] : []);
        assert.throws(() => validate({...report, specs: [path.resolve('admin.spec.js')]}), /full Playwright suite/);
        fs.unlinkSync(selection);
        assert.throws(() => validate(report), /browser-spec-selection/);
    });
}

for (const declaration of ['test', 'test.fail']) test(`Playwright ${declaration} cannot collect JavaScript when Chrome fails to launch`, t => {
    const {base, write} = fixture(t);
    const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), runner: 'playwright', incomplete: {xml: 'Configuration drift'}};
    write('coverage/run.json', JSON.stringify(run));
    phpReport(run, base, write);
    write('launch.spec.js', `
        const {test} = require(${JSON.stringify(projectFile('playwright/support.cjs'))});
        ${declaration}('opens the storefront', async ({page}) => { require('node:fs').writeFileSync('executed', 'yes'); });
    `);
    write('playwright.config.cjs', 'module.exports = ' + JSON.stringify({
        testMatch: '**/launch.spec.js', workers: 1,
        reporter: [['json', {outputFile: 'launch.json'}], [projectFile('playwright/reporter.cjs')]],
        use: {channel: 'chrome', baseURL: 'https://magelens.test', launchOptions: {executablePath: path.resolve('missing-chrome')}}
    }));
    const file = '.runtime/browser-spec-selection.json';
    execFileSync(process.execPath, [projectFile('bin/project.cjs'), 'playwright', '--write-selection', file]);
    run.selectionId = JSON.parse(fs.readFileSync(file)).id;
    write('coverage/run.json', JSON.stringify(run));
    const launch = spawnSync(process.execPath, [projectFile('bin/run-playwright.cjs'), '--selection', file], {encoding: 'utf8', timeout: 30000});
    const expectedFailure = declaration === 'test.fail';
    assert.equal(launch.status, expectedFailure ? 0 : 1, launch.stderr);
    const actual = JSON.parse(fs.readFileSync('launch.json')).suites[0].specs[0].tests[0].results[0];
    assert.match(actual.error.message, /executable doesn't exist.*missing-chrome/i);
    assert.equal(fs.existsSync('executed'), false);
    const results = JSON.parse(fs.readFileSync('coverage/playwright-results.json'));
    assert.equal(results.totalFailed, expectedFailure ? 0 : 1);
    assert.equal(results.totalPassed, expectedFailure ? 1 : 0);
    assert.equal(results.browser, null);
    write('coverage/suite-status.json', JSON.stringify({run: run.id, playwright: launch.status, cli: 0}));
    write('coverage/cli-results.json', JSON.stringify(browserReport(run.id, 'cli', [])));
    const report = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
    assert.notEqual(report.status, 0);
    assert.match(report.stderr, /No Playwright test was executed/);
    assert.equal(fs.existsSync('coverage/js'), false);
    const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
    t.after(() => db.close());
    assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'js'").get().status, 'not_collected');
    assert.equal(db.prepare("SELECT 1 FROM metric_totals WHERE source_type = 'js'").get(), undefined);
    assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'php'").get().covered, 1);
});

for (const runner of ['cypress', 'playwright']) {
    test(`${runner}: failed tests need a current browser attempt but can have zero JavaScript hits`, t => {
        const {base, write} = fixture(t);
        const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), runner, incomplete: {xml: 'Configuration drift'}};
        write('coverage/run.json', JSON.stringify(run));
        phpReport(run, base, write);
        browserResults(run, ['failed'], 1, {historical: true});
        const outcome = () => suiteOutcome(run, runner, JSON.parse(fs.readFileSync(`coverage/${runner}-results.json`)),
            JSON.parse(fs.readFileSync('coverage/suite-status.json')));
        const attempt = (which, status) => {
            const id = newAttemptId();
            startAttempt({id, runner: which, spec: 'shop.js', test: ['opens the cart']});
            if (status) finishAttempt({id, outcome: status});
            return id;
        };
        const selection = '.runtime/browser-spec-selection.json';
        write(selection, JSON.stringify({schema: 1, runner, specs: ['shop.js', 'missing.js']}));
        assert.throws(outcome, /The full .* suite did not run/);
        write(selection, JSON.stringify({schema: 1, runner, specs: ['shop.js']}));
        assert.throws(outcome, /No .* test was executed/);
        write('coverage/run.json', JSON.stringify({...run, id: 'previous'}));
        const stale = attempt(runner, 'failed');
        write('coverage/run.json', JSON.stringify(run));
        for (const id of [stale, attempt('cli', 'failed'), attempt(runner, 'skipped'), attempt(runner)]) {
            if (runner === 'playwright') write(`.nyc_output/playwright-${id}.json`, '{}');
        }
        assert.throws(outcome, /No .* test was executed/);
        const id = attempt(runner, 'failed');
        if (runner === 'playwright') {
            assert.throws(outcome, /No Playwright test was executed/);
            const previous = {window: {}};
            vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), previous);
            write(playwrightSnapshot(stale), JSON.stringify(previous.window.__coverage__));
            write(`.nyc_output/playwright-${id}.json`, '{}');
        }
        const resultsFile = `coverage/${runner}-results.json`;
        const results = JSON.parse(fs.readFileSync(resultsFile));
        const specs = runner === 'cypress' ? [{path: 'shop.js', tests: 2}] : ['shop.js', 'other.js'];
        write(selection, JSON.stringify({schema: 1, runner, specs: runner === 'cypress' ? ['shop.js'] : specs}));
        write(resultsFile, JSON.stringify({...results, specs}));
        assert.throws(outcome, /spec counts/);
        write(resultsFile, JSON.stringify(results));
        fs.unlinkSync(selection);
        assert.throws(outcome, /browser-spec-selection/);
        write(selection, JSON.stringify({schema: 1, runner, specs: ['shop.js']}));
        assert.deepEqual(outcome().failedTests, ['test 0']);
        execFileSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report']);
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        t.after(() => db.close());
        assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'js'").get().status, 'collected');
        assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'js' AND metric = 'statements'").get().covered, 0);
    });

    test(`${runner}: archived reports with absent, stale or unexecuted tests cannot produce collected JavaScript`, t => {
        const {base, write} = fixture(t);
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        run.runner = runner;
        run.incomplete = {xml: 'Configuration drift'};
        write('coverage/run.json', JSON.stringify(run));
        phpReport(run, base, write);
        for (const failure of ['startup', 'stale results', 'stale status', 'pending', 'exit mismatch']) {
            browserResults(run, failure === 'pending' ? ['pending'] : ['passed'], ['startup', 'exit mismatch'].includes(failure) ? 1 : 0, {historical: true});
            if (failure === 'stale results') write(`coverage/${runner}-results.json`, JSON.stringify(browserReport('previous', runner)));
            if (failure === 'startup') fs.unlinkSync(`coverage/${runner}-results.json`);
            if (failure === 'stale status') write('coverage/suite-status.json', JSON.stringify({run: 'previous', [runner]: 0}));
            const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
            assert.notEqual(result.status, 0, failure);
            assert.equal(fs.existsSync('coverage/js'), false);
            const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
            try {
                assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'js'").get().status, 'not_collected');
                assert.equal(db.prepare("SELECT 1 FROM metric_totals WHERE source_type = 'js'").get(), undefined);
                assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'php'").get().covered, 1);
                assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'template'").get().status, 'inventory_only');
            } finally { db.close(); }
        }
    });
}

test('reused instrumentation preserves required JavaScript and the full template inventory', t => {
    const {base, write} = fixture(t);
    const asset = base + '/view/frontend/web/js/loaded.js';
    write('coverage.config.json', JSON.stringify({javascript: {requiredExecuted: [asset]}}));
    prepare({themeRoots: []});
    const manifest = JSON.parse(fs.readFileSync('coverage/template-manifest.json'));
    assert.equal(manifest.templates.length, 1);
    write('.runtime/javascript-scope.json', JSON.stringify({requiredExecuted: []}));
    prepare({themeRoots: []});
    assert.deepEqual(JSON.parse(fs.readFileSync('coverage/javascript-scope.json')).requiredExecuted, [asset]);
    write('.runtime/template-manifest.json', JSON.stringify({...manifest, templates: []}));
    prepare({themeRoots: []});
    assert.deepEqual(JSON.parse(fs.readFileSync('coverage/template-manifest.json')), manifest);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    browserResults(run);
    const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs')], {encoding: 'utf8'});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Required JavaScript asset did not execute/);
});

test('shard checks identify browser collection failures without copying private record contents', t => {
    const {write} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    browserResults(run);
    write('coverage/raw/templates/invalid.mtc', 'private-store-value');
    const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs')], {encoding: 'utf8'});
    assert.notEqual(result.status, 0);
    const check = spawnSync(process.execPath, [projectFile('bin/check-coverage-inputs.cjs'), 'coverage'], {encoding: 'utf8'});
    assert.equal(check.status, 1);
    assert.match(check.stderr, /Failed to verify template coverage/);
    assert.doesNotMatch(check.stderr + fs.readFileSync('coverage/run.json'), /private-store-value|summary\.json/);
});

for (const file of ['template-manifest', 'javascript-scope']) {
    test(`a changed ${file} invalidates only its collector`, t => {
        const {base, write} = fixture(t);
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        browserResults(run);
        phpReport(run, base, write);
        const target = 'coverage/' + file + '.json';
        write(target, JSON.stringify({...JSON.parse(fs.readFileSync(target)), templates: [], requiredExecuted: []}));
        const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Template manifest changed|JavaScript scope changed/);
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        t.after(() => db.close());
        const status = name => db.prepare('SELECT status FROM manifest WHERE collector = ?').get(name).status;
        assert.equal(status('js'), file === 'javascript-scope' ? 'not_collected' : 'collected');
        assert.equal(status('template'), file === 'template-manifest' ? 'not_collected' : 'inventory_only');
        assert.equal(status('php'), 'collected');
    });
}

for (const [runner, outcome] of [['playwright', 'skipped'], ['cypress', 'pending'], ['cypress', 'skipped']]) {
    test(`a ${runner} ${outcome} attempt cannot block a completed test or add browser hits`, t => {
        const {base, write} = fixture(t);
        const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), runner};
        write('coverage/run.json', JSON.stringify(run));
        browserResults(run, ['passed', outcome]);
        const id = newAttemptId();
        const identity = {runner, spec: 'shop.js', test: ['skipped'], retry: 0};
        startAttempt({id, ...identity});
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), context);
        const raw = runner === 'cypress' ? '.nyc_output/out.json' : playwrightSnapshot(id);
        write(raw, JSON.stringify(context.window.__coverage__));
        recordJavascript({id, counters: sparseCounters(context.window.__coverage__)});
        finishAttempt({id, outcome});
        const [entry] = JSON.parse(fs.readFileSync('coverage/template-manifest.json')).templates;
        write('coverage/raw/templates/skipped.mtc', JSON.stringify({...identity, schemaVersion: 2, recordId: 'skipped',
            attempt: id, ids: [entry.id], hits: {[entry.id]: {[entry.statements[0].id]: 1}}}));
        write('coverage/php/line-coverage.json', '{}');
        write('coverage/php/attribution.json', JSON.stringify({tests: {}, lines: {}}));
        write('coverage/php/coverage-summary.json', JSON.stringify({requests: [], commands: []}));
        write('coverage/xml/coverage.json', JSON.stringify({files: [], requests: []}));
        execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')], {stdio: 'pipe'});
        assert.equal(JSON.parse(fs.readFileSync('coverage/javascript-summary.json')).groups.all.statements.covered, 0);
        assert.equal(JSON.parse(fs.readFileSync('coverage/templates/coverage-summary.json')).status, 'inventory_only');
        const {collectors} = writeAttribution();
        assert.equal(collectors.templates.records, 0);
        assert.equal(collectors.javascript.unattributedOnlyUnits, 0);
        assert.deepEqual(JSON.parse(fs.readFileSync('coverage/attribution/javascript.json')).files, {});
        assert.equal(fs.readFileSync(raw, 'utf8'), JSON.stringify(context.window.__coverage__));
    });
}

test('Cypress excludes pending page counters before checking required scripts and importing SQLite', t => {
    const {base, write} = fixture(t);
    const asset = base + '/view/frontend/web/js/loaded.js';
    const file = path.resolve('src', asset);
    write(file, contract.branchSources.browser);
    write('coverage.config.json', JSON.stringify({javascript: {requiredExecuted: [asset]}}));
    prepare({themeRoots: []});
    const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), incomplete: {php: 'Deployment changed'}};
    write('coverage/run.json', JSON.stringify(run));
    browserResults(run, ['passed', 'pending']);
    const id = newAttemptId();
    startAttempt({id, runner: 'cypress', spec: 'shop.cy.js', test: ['pending']});
    const source = fs.readFileSync('.runtime/' + asset, 'utf8');
    const context = {window: {}};
    vm.runInNewContext(source, context);
    context.window.run(true);
    const raw = context.window.__coverage__;
    recordJavascript({id, counters: sparseCounters(raw)});
    finishAttempt({id, outcome: 'pending'});
    write('.nyc_output/out.json', JSON.stringify(raw));
    const report = () => spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
    const rejected = report();
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Required JavaScript asset did not execute/);
    assert.equal(fs.existsSync('coverage/js'), false);
    const readTotals = () => {
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        try { return db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'js' AND metric = 'branches'").get()?.covered; }
        finally { db.close(); }
    };
    assert.equal(readTotals(), undefined);
    // Another page hits the same statements and function, but only the other branch.
    vm.runInNewContext(source, context);
    context.window.run(false);
    const combined = JSON.stringify(raw);
    write('.nyc_output/out.json', combined);
    for (let pass = 0; pass < 2; pass++) {
        const result = report();
        assert.equal(result.status, 0, result.stderr);
        const {s, f, b} = JSON.parse(fs.readFileSync('coverage/js/coverage-final.json'))[file];
        assert.deepEqual(s, {0: 1, 1: 1});
        assert.deepEqual(f, {0: 1});
        assert.deepEqual(b, {0: [0, 1]});
        assert.equal(readTotals(), 1);
        assert.equal(fs.readFileSync('.nyc_output/out.json', 'utf8'), combined);
    }
    for (const hit of [{s: {0: -1}}, {f: {0: 3}}, {b: {0: [1]}}]) {
        write(`coverage/raw/javascript-attempts/${id}.json`, JSON.stringify({[file]: hit}));
        const invalid = report();
        assert.notEqual(invalid.status, 0);
        assert.match(invalid.stderr, /Invalid skipped JavaScript counters/);
        assert.equal(readTotals(), undefined);
        assert.equal(fs.existsSync('coverage/js'), false);
    }
});

test('a template observation from an earlier run cannot supply execution hits', t => {
    const {base, write} = fixture(t);
    const previous = newAttemptId();
    startAttempt({id: previous, runner: 'playwright', spec: 'shop.js', test: ['opens the cart']});
    finishAttempt({id: previous, outcome: 'passed'});
    prepare({themeRoots: []});
    const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), runner: 'playwright', incomplete: {xml: 'Configuration drift'}};
    write('coverage/run.json', JSON.stringify(run));
    phpReport(run, base, write);
    const [template] = JSON.parse(fs.readFileSync('coverage/template-manifest.json')).templates;
    write('coverage/raw/templates/stale.mtc', JSON.stringify({schemaVersion: 2, recordId: 'stale', attempt: previous,
        ids: [template.id], hits: {[template.id]: {[template.statements[0].id]: 1}}}));
    for (const startup of [true, false]) {
        browserResults(run, [startup ? 'failed' : 'passed'], Number(startup));
        const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Template record.*current browser attempt/);
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        try {
            const status = name => db.prepare('SELECT status FROM manifest WHERE collector = ?').get(name).status;
            assert.equal(status('js'), startup ? 'not_collected' : 'collected');
            assert.equal(status('template'), 'not_collected');
            assert.equal(db.prepare("SELECT 1 FROM records WHERE source_type = 'template'").get(), undefined);
        } finally { db.close(); }
    }
});

for (const measured of [false, true]) {
    test(`changed sources and instrumentation invalidate previous reports and SQLite results (measured: ${measured})`, t => {
        const {base, write} = fixture(t);
        const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), incomplete: {php: 'Deployment changed'}};
        write('coverage/run.json', JSON.stringify(run));
        browserResults(run);
        const writer = measured && createMeasurer();
        if (writer) writer.handle('prepared');
        const options = ['--include-machine-report', ...(measured ? ['--measure'] : [])];
        const script = `.runtime/${base}/view/frontend/web/js/loaded.js`;
        const original = fs.readFileSync(script, 'utf8');
        const context = {window: {}};
        vm.runInNewContext(original, context);
        write('.nyc_output/out.json', JSON.stringify(context.window.__coverage__));
        const inspect = (failure, args = options) => {
            const valid = !failure;
            const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), ...args], {encoding: 'utf8'});
            assert.equal(result.status, valid ? 0 : 1, result.stderr);
            if (!valid) {
                assert.match(result.stderr, failure);
                assert.match(JSON.parse(fs.readFileSync('coverage/run.json')).incomplete.browser, failure);
            }
            const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
            try {
                const status = name => db.prepare('SELECT status FROM manifest WHERE collector = ?').get(name).status;
                assert.equal(status('js'), valid ? 'collected' : 'not_collected');
                assert.equal(status('template'), valid ? 'inventory_only' : 'not_collected');
                assert.equal(db.prepare('SELECT COUNT(*) AS hits FROM hits').get().hits, valid ? 1 : 0);
                if (!valid) assert.equal(db.prepare('SELECT 1 FROM records').get(), undefined);
                if (measured) assert.equal(status('measurements'), 'in_progress');
            } finally { db.close(); }
            for (const dir of ['js', 'js-application', 'js-libraries', 'templates']) {
                for (const file of ['index.html', 'coverage-summary.json']) {
                    assert.equal(fs.existsSync(`coverage/${dir}/${file}`), valid, dir + '/' + file);
                }
            }
            assert.equal(fs.existsSync('coverage/javascript-summary.json'), valid);
            assert.equal(fs.readFileSync('.nyc_output/out.json', 'utf8'), JSON.stringify(context.window.__coverage__));
            assert.ok(fs.existsSync('coverage/raw/attempts'));
        };
        try {
            inspect();
            for (const [file, failure] of [[script, /Browser instrumentation changed/],
                [`src/${base}/view/frontend/web/js/loaded.js`, /Original sources changed/]]) {
                const contents = fs.readFileSync(file, 'utf8');
                fs.appendFileSync(file, 'window.extra = true;');
                inspect(failure);
                write(file, contents);
                inspect();
            }
            assert.deepEqual(JSON.parse(fs.readFileSync('coverage/run.json')).incomplete, run.incomplete);
            // Even a recheck without the original flags must invalidate an existing
            // database, including when module discovery would now fail.
            const previous = ['.site/js/index.html', 'index.html', 'summary.json', 'combined/index.html',
                'badges/js.svg', 'attribution/javascript.json', 'tests/attempt-1.html'];
            for (const file of previous) write('coverage/' + file, 'stale');
            write(`src/${base}/etc/module.xml`, '<config/>');
            inspect(/Original sources changed/, []);
            for (const file of previous) assert.equal(fs.existsSync('coverage/' + file), false, file);
        } finally { if (writer) writer.handle('finish 65'); }
    });
}

test('a change confined to browser assets keeps verified PHP until a PHP source changes', t => {
    const {base, write} = fixture(t);
    const run = {...JSON.parse(fs.readFileSync('coverage/run.json')), incomplete: {xml: 'Configuration drift'}};
    write('coverage/run.json', JSON.stringify(run));
    browserResults(run);
    phpReport(run, base, write);
    const report = () => spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
    assert.equal(report().status, 0);
    for (const [asset, keepPhp] of [['view/frontend/web/js/loaded.js', true], ['Example.php', false]]) {
        fs.appendFileSync(`src/${base}/${asset}`, '\n');
        const result = report();
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Original sources changed/);
        const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
        try {
            const status = name => db.prepare('SELECT status FROM manifest WHERE collector = ?').get(name).status;
            assert.equal(status('js'), 'not_collected');
            assert.equal(status('template'), 'not_collected');
            assert.equal(status('php'), keepPhp ? 'collected' : 'not_collected');
            assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'php'").get()?.covered, keepPhp ? 1 : undefined);
        } finally { db.close(); }
    }
});

test('a rejected PHP import leaves valid browser data and no partial PHP rows', t => {
    const {base, write} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    write('coverage/run.json', JSON.stringify({...run, incomplete: {xml: 'Configuration drift'}}));
    browserResults(run);
    phpReport(run, base, write);
    write('coverage/php/line-coverage.json', JSON.stringify({[base + '/Example.php']: {1: 0}}));
    const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Coverage database differs from the php lines report/);
    const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
    t.after(() => db.close());
    assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'php'").get().status, 'not_collected');
    assert.equal(db.prepare("SELECT 1 FROM records WHERE source_type = 'php'").get(), undefined);
    assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'js'").get().status, 'collected');
    assert.equal(db.prepare("SELECT status FROM manifest WHERE collector = 'template'").get().status, 'inventory_only');
});

for (const failure of ['template', 'js']) {
    test(`a failed ${failure} report preserves every independently verified collector in SQLite`, t => {
        const {base, write} = fixture(t);
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        const id = newAttemptId();
        startAttempt({id, runner: run.runner, spec: 'shop.cy.js', test: ['opens the cart']});
        finishAttempt({id, outcome: 'failed'});
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), context);
        write('.nyc_output/out.json', JSON.stringify(context.window.__coverage__));
        for (const drift of [false, true]) {
            if (drift) run.incomplete = {xml: 'Configuration drift'};
            write('coverage/run.json', JSON.stringify(run));
            browserResults(run, ['failed'], 1);
            phpReport(run, base, write);
            write('coverage/raw/templates/record.mtc', JSON.stringify(failure === 'template' ? {} :
                {schemaVersion: 2, recordId: 'empty', ids: [], hits: {}}));
            for (const dir of ['js', 'js-application', 'js-libraries', 'templates']) write(`coverage/${dir}/index.html`, 'previous report');
            if (failure === 'js') write('.runtime/js-baseline.json', '{}');
            const writer = drift && createMeasurer();
            if (writer) writer.handle('prepared');
            const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report',
                ...(drift ? ['--measure'] : [])], {encoding: 'utf8'});
            if (writer) writer.handle('finish 1');
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, failure === 'template' ? /Invalid template hit record/ : /JavaScript baseline changed/);
            const check = spawnSync(process.execPath, [projectFile('bin/check-coverage-inputs.cjs'), 'coverage'], {encoding: 'utf8'});
            assert.equal(check.status, 1);
            assert.match(check.stderr, failure === 'template' ? /Invalid template hit record/ : /JavaScript baseline changed/);
            if (drift) assert.match(check.stderr, /Configuration drift/);
            assert.doesNotMatch(check.stderr, /summary\.json/);
            assert.equal(fs.existsSync('coverage/templates/index.html'), failure === 'js');
            for (const dir of ['js', 'js-application', 'js-libraries']) assert.equal(fs.existsSync(`coverage/${dir}/index.html`), failure === 'template');
            assert.ok(fs.existsSync('coverage/raw/templates/record.mtc'));
            assert.ok(fs.existsSync('coverage/php/coverage-summary.json'));
            const db = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
            try {
                const status = name => db.prepare('SELECT status FROM manifest WHERE collector = ? AND run_id = ?').get(name, run.id).status;
                assert.equal(status('php'), 'collected');
                assert.equal(status(failure), 'not_collected');
                assert.equal(status(failure === 'template' ? 'js' : 'template'), 'collected');
                assert.equal(status('xml'), 'not_collected');
                assert.equal(status('test-attribution'), 'not_collected');
                assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'php'").get().covered, 1);
                assert.equal(db.prepare("SELECT covered FROM metric_totals WHERE source_type = 'js' AND metric = 'statements'").get()?.covered,
                    failure === 'js' ? undefined : 1);
                if (writer) assert.equal(db.prepare("SELECT outcome FROM measurement_stages WHERE stage = 'run'").get().outcome, 'failed');
            } finally { db.close(); }
            assert.equal(fs.existsSync('coverage/summary.json'), false);
            fs.unlinkSync('coverage/report.sqlite');
        }
    });
}

test('real JavaScript reports omit stale Test, Setup, and Cypress records and retain unvisited application files', t => {
    const {base} = fixture(t);
    const context = {window: {}};
    vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), context);
    const raw = context.window.__coverage__;
    const baseline = JSON.parse(fs.readFileSync('.runtime/js-baseline.json'));
    const tests = [
        `src/${base}/Test/Cypress/support.js`,
        `src/${base}/Test/Cypress/helpers/navigation.js`,
        `src/${base}/Test/example.cy.js`,
        `src/${base}/Test/Unit/example.js`,
        `src/${base}/Setup/Patch/example.js`,
        `src/${base}/cypress/support/commands.js`,
        'src/app/design/frontend/Acme/shop/Test/example.js',
        'src/app/design/adminhtml/Acme/admin/Setup/example.js',
        'cypress/e2e/example.cy.js'
    ];
    for (const file of tests) {
        raw[path.resolve(file)] = coverage(file);
        baseline[path.resolve(file)] = coverage(file);
    }
    fs.writeFileSync('.runtime/js-baseline.json', JSON.stringify(baseline));
    // Simulate excluded entries already present at preparation time.
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    run.javascriptBaselineHash = createHash('sha256').update(JSON.stringify(baseline)).digest('hex');
    fs.writeFileSync('coverage/run.json', JSON.stringify(run));
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify(raw));
    execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {encoding: 'utf8'});
    const summary = JSON.parse(fs.readFileSync('coverage/js/coverage-summary.json'));
    const loaded = path.resolve(`src/${base}/view/frontend/web/js/loaded.js`);
    const unvisited = path.resolve(`src/${base}/view/frontend/web/js/unvisited.js`);
    assert.deepEqual(Object.keys(summary).sort(), [loaded, unvisited, 'total'].sort());
    assert.equal(summary.total.statements.total, 2);
    assert.equal(summary.total.statements.covered, 1);
    assert.equal(summary.total.statements.pct, 50);
    assert.equal(summary[unvisited].statements.covered, 0);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync('.nyc_output/out.json'))).sort(), [loaded, unvisited].sort());
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync('coverage/js/coverage-final.json'))).sort(), [loaded, unvisited].sort());

    // Verify nyc's own exclusions also protect reports made directly from raw counters.
    for (const file of tests) raw[path.resolve(file)] = coverage(file);
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify({...baseline, ...raw}));
    execFileSync('node_modules/.bin/nyc', ['report', '--reporter=json-summary', '--report-dir=direct'], {encoding: 'utf8'});
    const direct = JSON.parse(fs.readFileSync('direct/coverage-summary.json'));
    assert.deepEqual(Object.keys(direct).sort(), [loaded, unvisited, 'total'].sort());
    assert.equal(direct.total.statements.pct, 50);
});

test('reporting still rejects application coverage outside the discovered scope', t => {
    fixture(t);
    const file = path.resolve('src/vendor/unexpected.js');
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify({[file]: coverage(file)}));
    assert.throws(() => execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {encoding: 'utf8', stdio: 'pipe'}),
        error => error.status !== 0 && error.stderr.toString().includes(`Browser coverage outside the discovered scope: ${file}`));
});

test('native reports distinguish inventory from an eligible template with zero hits', t => {
    const {write} = fixture(t);
    const read = file => fs.readFileSync('coverage/templates/' + file, 'utf8');
    for (const collected of [false, true]) {
        if (collected) write('coverage/raw/templates/empty.mtc', JSON.stringify({schemaVersion: 2, recordId: 'empty', ids: [], hits: {}}));
        const output = execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')], {encoding: 'utf8'});
        const report = JSON.parse(read('coverage-summary.json'));
        const [entry] = report.templates;
        const expected = {total: Number(collected), covered: 0, uncovered: Number(collected), percent: collected ? 0 : null};
        assert.equal(report.status, collected ? 'collected' : 'inventory_only');
        assert.equal(entry.statements.length, 1);
        assert.deepEqual(report.lines, expected);
        assert.deepEqual(report.statements, expected);
        assert.deepEqual(entry.lineSummary, expected);
        assert.deepEqual(entry.statementSummary, expected);
        assert.equal(report.summary.percent, expected.percent);
        assert.equal(report.summary.uncovered, expected.uncovered);
        assert.equal(report.summary.unsupported, 0);
        for (const directory of report.directories) {
            assert.deepEqual(directory.lines, expected);
            assert.deepEqual(directory.statements, expected);
            assert.equal(directory.dom.total, expected.total);
            assert.equal(directory.dom.percent, expected.percent);
            assert.equal(directory.unsupported, 0);
        }
        const detail = 'files/' + entry.id + '.html';
        for (const page of ['all.html', detail, ...report.directories.map(directory => directory.report)]) {
            const html = read(page);
            if (collected) {
                assert.match(html, />0\.00%<\/td>/);
                assert.doesNotMatch(html, /inventory only/);
            } else {
                assert.match(html, /inventory only/i);
                assert.match(html, />N\/A<\/td>/);
                assert.doesNotMatch(html, /0\.00%|0 \/ 1|class="line uncovered"/);
            }
        }
        if (collected) {
            assert.match(read(detail), /class="line uncovered"/);
            assert.match(output, /Template execution: 0\/1 lines/);
        } else {
            assert.match(output, /Template execution: N\/A/);
            assert.match(output, /Template DOM coverage: N\/A/);
            assert.match(output, /inventory only/i);
        }
    }
});

for (const hits of [0, 2]) test(`browser and per-test reports agree on nested template records with ${hits} hits`, t => {
    const {write} = fixture(t);
    const json = (file, value) => write('coverage/' + file, JSON.stringify(value));
    const read = file => JSON.parse(fs.readFileSync('coverage/' + file));
    const id = newAttemptId();
    const identity = {spec: 'cypress/e2e/cart.cy.js', test: ['Cart', 'opens'], retry: 0};
    startAttempt({id, runner: 'cypress', ...identity});
    finishAttempt({id, outcome: 'passed'});
    json('php/line-coverage.json', {});
    json('php/attribution.json', {tests: {}, lines: {}});
    json('php/coverage-summary.json', {requests: [], commands: []});
    json('xml/coverage.json', {files: [], requests: []});
    const [entry] = read('template-manifest.json').templates;
    const [statement] = entry.statements;
    const record = {schemaVersion: 2, recordId: 'nested', ids: [], hits: {}};
    if (hits) Object.assign(record, {attempt: id, ...identity, hits: {[entry.id]: {[statement.id]: hits}}});
    json('raw/templates/shard/worker/cart.mtc', record);
    json('raw/templates/shard/worker/ignored.json', {...record, recordId: 'ignored'});
    if (hits) {
        json('raw/templates/cart.mtc', {...record, recordId: 'root', hits: {}});
        json('raw/templates/other/copy.mtc', record);
    }

    execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')]);
    const report = read('templates/coverage-summary.json');
    assert.equal(report.status, 'collected');
    assert.equal(report.records, hits ? 2 : 1);
    assert.equal(report.templates[0].statements[0].hits, hits);
    writeAttribution();
    const {templates} = read('attribution/index.json').collectors;
    assert.deepEqual([templates.status, templates.records], [report.status, report.records]);
    assert.equal(templates.unattributedRecords, hits ? 0 : 1);
    assert.deepEqual(read('attribution/templates.json').files, hits ? {[entry.path]: {[statement.id]: {0: hits}}} : {});
});

test('template scripts appear only in template coverage and unvisited JS files retain zeros', t => {
    const {base, write} = fixture(t);
    const file = `${base}/view/frontend/templates/example.phtml`;
    write(`src/${file}`, '<script>window.one = true;</script>\n<script>function unvisited() { window.two = true; }</script>');
    fs.writeFileSync('coverage.config.json', JSON.stringify({javascript: {libraries: [`${base}/view/frontend/web/js/loaded.js`]}}));
    prepare({themeRoots: []});
    const hits = {};
    const context = {window: {__mtcTemplateHit(id, statement) {const counters = hits[id] ||= {}; counters[statement] = (counters[statement] || 0) + 1;}}};
    for (const match of fs.readFileSync(`.runtime/${file}`, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInNewContext(match[1], context);
    assert.equal(context.window.__coverage__, undefined);
    write('coverage/raw/templates/script.mtc', JSON.stringify({schemaVersion: 2, recordId: 'script', ids: [], hits}));
    execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {encoding: 'utf8'});
    const summary = JSON.parse(fs.readFileSync('coverage/js/coverage-summary.json'));
    assert.ok(Object.keys(summary).every(key => key === 'total' || key.endsWith('.js')));
    const templates = JSON.parse(fs.readFileSync('coverage/templates/coverage-summary.json'));
    assert.equal(templates.status, 'collected');
    assert.equal(templates.summary.percent, 0, 'Executing an inline statement does not imply DOM presence');
    const template = templates.templates.find(entry => entry.path === file);
    assert.equal(template.statementSummary.total, 2);
    assert.equal(template.statementSummary.covered, 1);
    assert.equal(template.functionSummary.total, 1);
    assert.equal(template.functionSummary.covered, 0);
    const report = JSON.parse(fs.readFileSync('coverage/javascript-summary.json'));
    assert.equal(report.groups.application.statements.total, 1);
    assert.equal(report.groups.libraries.statements.total, 1);
    assert.equal(report.groups.all.statements.covered, 0);
    assert.equal(report.inline, undefined);
});

test('required runtime assets must execute and stale counter maps are rejected', t => {
    const {base} = fixture(t);
    const file = `${base}/view/frontend/web/js/loaded.js`;
    fs.writeFileSync('coverage.config.json', JSON.stringify({javascript: {requiredExecuted: [file]}}));
    prepare({themeRoots: []});
    assert.throws(() => execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {stdio: 'pipe'}), error => error.stderr.toString().includes('did not execute'));
    const raw = coverage(`src/${file}`);
    fs.mkdirSync('.nyc_output', {recursive: true});
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify({[raw.path]: raw}));
    assert.throws(() => execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {stdio: 'pipe'}), error => error.stderr.toString().includes('instrumentation is stale'));
});

test('rebuilding a Playwright report does not count its generated aggregate twice', t => {
    const {base} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    run.runner = 'playwright';
    fs.writeFileSync('coverage/run.json', JSON.stringify(run));
    const context = {window: {}};
    vm.runInNewContext(fs.readFileSync(`.runtime/${base}/view/frontend/web/js/loaded.js`, 'utf8'), context);
    fs.writeFileSync('.nyc_output/playwright-example.json', JSON.stringify(context.window.__coverage__));
    const report = () => execFileSync(process.execPath, [`${projectRoot}/bin/report-browser.cjs`], {stdio: 'pipe'});
    contract.checkRebuild(report);
});

for (const runner of ['cypress', 'playwright']) test(`${runner} preserves JavaScript group inventories and totals`, t => {
    const {base, write} = fixture(t);
    const dir = base + '/view/frontend/web/js/';
    const loaded = dir + 'loaded.js', unvisited = dir + 'unvisited.js', library = dir + 'lib.js';
    write('src/' + loaded, contract.loadedSource);
    write('src/' + unvisited, 'function lazy(x) { return x + 1; }');
    contract.writeGroupFixture(write, loaded, library);
    prepare({themeRoots: []});
    const read = file => JSON.parse(fs.readFileSync(file));
    write('coverage/run.json', JSON.stringify({...read('coverage/run.json'), runner}));
    const context = {window: {}};
    for (const file of [loaded, library]) vm.runInNewContext(fs.readFileSync('.runtime/' + file, 'utf8'), context);
    write(contract.browserInput(runner), JSON.stringify(context.window.__coverage__));
    execFileSync(process.execPath, [projectFile('bin/report-browser.cjs')]);

    contract.checkGroups({loaded, unvisited, library});
});

test('CLI transport failure blocks even a partial database before importing other collectors', t => {
    const {base, write} = fixture(t);
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    browserResults(run);
    phpReport(run, base, write);
    write('coverage/run.json', JSON.stringify({...run, incomplete: {xml: 'Configuration drift'}}));
    write('coverage/cli-results.json', JSON.stringify({...browserReport(run.id, 'cli', []), infrastructureError: 'transport'}));
    const result = spawnSync(process.execPath, [projectFile('bin/report-browser.cjs'), '--include-machine-report'], {encoding: 'utf8'});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CLI suite ended.*infrastructure/);
    for (const file of ['report.sqlite', 'summary.json', 'index.html', 'js', 'badges'])
        assert.equal(fs.existsSync('coverage/' + file), false);
});
