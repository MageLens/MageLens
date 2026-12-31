// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {Config, HtmlValidate, Parser} = require('html-validate');
const {writeStyles} = require('@magelens/core/shared-coverage/v1');
const {projectFile} = require('./project-path.cjs');
const {controllerFiles} = require('./demo/coverage.cjs');
const {verifySampleRelease} = require('./demo/verify-sample-release.cjs');

const commit = 'a'.repeat(40);
const cases = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];

const pins = require(projectFile('docker/demo.lock.json'));
const revisions = {magelens: {repository: 'MageLens/MageLens', commit}, pins};

function journeys(theme, status = 'passed') {
    const titles = pins.journeys;
    return titles.map((title, index) => ({title, status: index === 1 ? status : 'passed'}));
}

function workspace(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-demo-check-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
}

const shopping = ['lets a guest reconsider a removal before clearing their comparison list',
    'lets a shopper remove one saved product and keep the other for later'];
const wishlist = 'Magento_Wishlist/templates/sidebar.phtml';
const comparison = 'Magento_Catalog/templates/product/compare/sidebar.phtml';

function templateReport(directory, hits = 2, theme = 'hyva') {
    const {createManifest, merge} = require('@magelens/magento-template-coverage');
    const root = 'app/design/frontend/Shopping/' + theme;
    const templates = theme === 'hyva' ? [
        '<template x-for="product in wishlistItems">\n<button @click.prevent="removeFromWishlist"></button></template>',
        '<template x-for="product in compareItems">\n<button @click.prevent="removeFromCompare"></button></template>\n<button @click.prevent="clearCompare"></button>'
    ] : [
        '<ol data-bind="foreach: wishlist().items">\n<li data-bind="text: product_name"></li></ol>',
        '<ol data-bind="foreach: compareProducts().items">\n<li data-bind="html: name"></li></ol>'
    ];
    for (const [index, file] of [wishlist, comparison].entries()) {
        const target = path.join(directory, root, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, templates[index] + '\n<script>window.ready = true;</script>');
    }
    const manifest = createManifest({source: directory, roots: [root]});
    const counters = Object.fromEntries(manifest.templates.map(({id, statements}) =>
        [id, Object.fromEntries(statements.map(item => [item.id, hits]))]));
    return {...merge(manifest, [{recordId: 'shopper', schemaVersion: 2, ids: Object.keys(counters), hits: counters}]), status: 'collected'};
}

const lumaReport = directory => templateReport(directory, 2, 'luma');

function writeTemplates(directory, data, covered = 2) {
    fs.mkdirSync(path.join(directory, 'templates'), {recursive: true});
    fs.mkdirSync(path.join(directory, 'combined'), {recursive: true});
    fs.writeFileSync(path.join(directory, 'templates/coverage-summary.json'), JSON.stringify(data));
    const tree = {directories: [{covered, total: 2}],
        files: data.templates.map(entry => ({path: entry.path, covered: 2, total: 5}))};
    fs.writeFileSync(path.join(directory, 'combined/language-template.html'),
        '<script type="application/json" id="coverage-data">' + JSON.stringify(tree) + '</script>');
}

test('Luma requires the original wishlist and comparison bindings, even with DOM and script hits', t => {
    const {verifyTemplates} = require('./demo/templates.cjs');
    const directory = workspace(t);
    const data = lumaReport(directory);
    const sources = Object.fromEntries(data.templates.map(entry => ['src/' + entry.path, entry.digest]));
    writeTemplates(directory, data);
    verifyTemplates(directory, 'luma', sources);
    for (const {path: file} of data.templates) {
        assert.throws(() => verifyTemplates(directory, 'luma', {...sources, ['src/' + file]: 'stale'}), /measured source/);
        writeTemplates(directory, {...data, templates: data.templates.filter(entry => entry.path !== file)});
        assert.throws(() => verifyTemplates(directory, 'luma', sources), /Missing/);
        writeTemplates(directory, data);
    }
    const expressions = data.templates.flatMap(entry => entry.statements
        .filter(item => item.syntax !== 'inline-script').map(item => [entry.path, item.id]));
    assert.equal(expressions.length, 4);
    for (const [file, id] of expressions) {
        for (const change of [
            (entry, statement) => { statement.hits = 0; },
            (entry, statement) => { entry.lineHits[statement.start.line].hits = 0; },
            (entry, statement) => { statement.syntax = 'inline-script'; },
            (entry, statement) => { statement.start.column++; }
        ]) {
            const altered = structuredClone(data);
            const entry = altered.templates.find(template => template.path === file);
            change(entry, entry.statements.find(item => item.id === id));
            writeTemplates(directory, altered);
            assert.throws(() => verifyTemplates(directory, 'luma', sources), /Missing execution/, file + ':' + id + ' ' + change);
        }
    }
});

test('the 40% template line target applies to each feature with its entire inventory', t => {
    const {verifyTemplates} = require('./demo/templates.cjs');
    const directory = workspace(t);
    const data = lumaReport(directory);
    writeTemplates(directory, data);
    const file = path.join(directory, 'combined/language-template.html');
    const original = fs.readFileSync(file, 'utf8');
    const tree = JSON.parse(original.match(/id="coverage-data">([^<]+)/)[1]);
    const write = files => fs.writeFileSync(file, original.replace(JSON.stringify(tree), JSON.stringify({...tree, files})));
    for (const entry of tree.files) {
        const other = tree.files.find(item => item !== entry);
        write([{...entry, covered: 1}, {...other, covered: 5}]);
        assert.throws(() => verifyTemplates(directory, 'luma'), /at least 40%/);
        write([other]);
        assert.throws(() => verifyTemplates(directory, 'luma'), /Incomplete template line inventory/);
    }
    write(tree.files.map(entry => ({...entry, covered: 5})));
    verifyTemplates(directory, 'luma');
});

test('both shopping journeys are required for every demo', () => {
    const {validateJourneys} = require('./demo/coverage.cjs');
    for (const title of shopping) {
        const incomplete = journeys('luma').filter(test => test.title !== title);
        assert.throws(() => validateJourneys(incomplete, false));
        assert.throws(() => validateJourneys(incomplete, true));
    }
});

test('both Luma reports must match, including measurement warnings', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 2);
    const data = lumaReport(directory);
    data.templates[0].measurementLimitations.push('Unresolved expression');
    writeTemplates(path.join(directory, 'demo-report-luma-playwright-attempt-2'), data);
    assert.match(assemble(directory).stderr, /Luma template coverage differs/);
});

test('Hyvä reports must agree on measurement limitations regardless of warning order', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 2);
    const data = templateReport(directory);
    const warnings = data.templates[0].measurementLimitations;
    warnings.push('Late x-if marker', 'Late x-model marker');
    writeTemplates(path.join(directory, 'demo-report-hyva-playwright-attempt-2'), data);
    assert.match(assemble(directory).stderr, /Hyvä template coverage differs/);
    warnings.reverse();
    writeTemplates(path.join(directory, 'demo-report-hyva-cypress-attempt-2'), data);
    const result = assemble(directory);
    assert.equal(result.status, 0, result.stderr);
});

test('both Hyvä runners must cover the original shopping bindings and report measured template lines', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 2);
    const source = path.join(directory, 'demo-report-hyva-playwright-attempt-2');
    const templates = templateReport(directory, 4);
    const invalid = [
        data => { data.records = 0; },
        data => { data.lines.total = 0; },
        data => { data.lines.covered = 0; },
        data => { data.templates = []; },
        data => { data.templates[0].statements = []; },
        data => { data.templates[0].statements[0].hits = 0; },
        data => { data.templates[0].statements[1].hits = 0; },
        data => { data.templates[0].lineHits[1].hits = 0; },
        data => { data.templates[0].statements[0].syntax = 'inline-script'; },
        data => { data.templates[0].source = '<div @click="other"></div>'; }
    ];
    for (const change of invalid) {
        const data = structuredClone(templates);
        change(data);
        for (const runner of ['cypress', 'playwright']) {
            writeTemplates(path.join(directory, 'demo-report-hyva-' + runner + '-attempt-2'), data);
        }
        assert.notEqual(assemble(directory).status, 0, String(change));
    }
    writeTemplates(source, templates);
    const other = path.join(directory, 'demo-report-hyva-cypress-attempt-2');
    writeTemplates(other, templates, 0);
    assert.notEqual(assemble(directory).status, 0);
    const mismatch = structuredClone(templates);
    mismatch.templates[0].unsupportedDirectives = ['different warning'];
    writeTemplates(other, mismatch);
    assert.match(assemble(directory).stderr, /Hyvä template coverage differs/);
    writeTemplates(other, templateReport(directory));
    const result = assemble(directory);
    assert.equal(result.status, 0, result.stderr);
});

function report(directory, name, attempt, status = 'passed') {
    const [theme, runner] = name.split('-');
    const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
    fs.mkdirSync(source, {recursive: true});
    writeStyles(source);
    writeTemplates(source, theme === 'hyva' ? templateReport(directory) : lumaReport(directory));
    fs.writeFileSync(path.join(source, 'index.html'), '<h1>Coverage</h1>');
    const coverage = {covered: 0, total: 8, percent: '0.00',
        controllers: controllerFiles.map(file => ({file, covered: 0, total: 4}))};
    fs.writeFileSync(path.join(source, 'demo-result.json'), JSON.stringify({commit, theme, runner, run: name,
        browser: 'chrome', coverage, revisions, tests: journeys(theme, status)}));
    fs.writeFileSync(path.join(source, 'summary.json'), JSON.stringify({run: name}));
    return source;
}

function assemble(directory, matrixResult = 'success') {
    return spawnSync(process.execPath, [
        path.join(__dirname, 'demo/assemble-site.cjs'), directory, path.join(directory, 'site'), commit, '2', matrixResult
    ], {encoding: 'utf8'});
}

function landingPage(directory) {
    const site = path.join(directory, 'site');
    const html = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
    const dom = new Parser(Config.empty().resolve()).parseHtml(html);
    assert.equal(dom.querySelector('h1').textContent, 'MageLens demo coverage reports');
    assert.ok(!html.includes(commit));
    assert.doesNotMatch(html, /commit|demo-result\.json|test result/i);
    const stylesheet = dom.querySelector('link[rel="stylesheet"]').getAttributeValue('href');
    assert.ok(fs.existsSync(path.join(site, stylesheet)), stylesheet);
    const headings = new HtmlValidate({rules: {'heading-level': 'error'}}).validateStringSync(html);
    assert.equal(headings.valid, true, JSON.stringify(headings.results));
    return dom.querySelectorAll('section').map(section => [section.querySelector('h2').textContent,
        section.querySelectorAll('nav a').map(link => [link.textContent, link.getAttributeValue('href')])]);
}

function links(theme, ...runners) {
    const names = {cypress: 'Cypress', playwright: 'Playwright'};
    return runners.map(runner => [names[runner], `${theme}-${runner}/index.html`]);
}

test('successful demo publication requires all four reports from the current attempt', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 1);
    for (const name of cases.filter(name => name !== 'hyva-cypress')) report(directory, name, 2);
    const partial = assemble(directory);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /Successful demo matrix is missing reports from attempt 2: hyva-cypress\./);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);

    report(directory, 'hyva-cypress', 2);
    const complete = assemble(directory);
    assert.equal(complete.status, 0, complete.stderr);
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8'));
    assert.deepEqual(published, {commit, cases, matrixResult: 'success'});
    assert.deepEqual(landingPage(directory), [
        ['Luma', links('luma', 'cypress', 'playwright')],
        ['Hyvä CSP', links('hyva', 'cypress', 'playwright')]
    ]);
});

test('partial demo publication shows only the themes and runners of the current attempt', t => {
    const directory = workspace(t);
    report(directory, 'luma-cypress', 1);
    report(directory, 'hyva-playwright', 2);
    const result = assemble(directory, 'failure');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(landingPage(directory), [['Hyvä CSP', links('hyva', 'playwright')]]);
    assert.doesNotMatch(fs.readFileSync(path.join(directory, 'site/index.html'), 'utf8'), /Luma/);
});

test('a successful matrix cannot publish a failed journey', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 2, name === 'luma-playwright' ? 'failed' : 'passed');
    const result = assemble(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /All demo journeys must pass/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);
});

test('verification reads an existing release and resolves both lightweight and annotated tags', () => {
    const {repository, commit, tag} = pins.samples;
    const ref = `refs/tags/${tag}`;
    const release = {tagName: tag, isDraft: false, publishedAt: '2026-12-12T12:00:00Z'};
    function verify(refs, metadata = release) {
        verifySampleRelease(pins.samples, (command, args) => {
            if (command === 'gh') {
                assert.deepEqual(args, ['release', 'view', tag, '--repo', repository, '--json', 'tagName,isDraft,publishedAt']);
                return JSON.stringify(metadata);
            }
            assert.equal(command, 'git');
            assert.deepEqual(args, ['ls-remote', '--exit-code', '--tags', `https://github.com/${repository}.git`, ref, `${ref}^{}`]);
            return refs;
        });
    }
    verify(`${commit}\t${ref}\n`);
    verify(`${'b'.repeat(40)}\t${ref}\n${commit}\t${ref}^{}\n`);
    assert.throws(() => verify(`${'b'.repeat(40)}\t${ref}\n`), /resolves to .* expected/);
    assert.throws(() => verify(`${commit}\t${ref}\n`, {...release, isDraft: true}), /Publish .* before qualifying/);
    assert.throws(() => verifySampleRelease(pins.samples, () => { throw new Error('release not found'); }), /release not found/);
    // SampleTests published v2.1.0 and then 3.0.0; both are exact release tags.
    for (const accepted of ['v2.1.0', '3.0.0']) {
        assert.throws(() => verifySampleRelease({repository, commit, tag: accepted}, () => { throw new Error('looked up'); }), /looked up/);
    }
    assert.throws(() => verifySampleRelease({repository, commit, tag: '3.0'}, () => { throw new Error('looked up'); }), /must match|did not match/);
});

test('a qualification retry records the same pinned release using only the new attempt reports', t => {
    const directory = workspace(t);
    function qualify(attempt) {
        const output = path.join(directory, `demo-combination-${attempt}.json`);
        const result = spawnSync(process.execPath, [path.join(__dirname, 'demo/qualify.cjs'),
            directory, output, commit, '42', String(attempt)], {encoding: 'utf8'});
        return {...result, output};
    }
    for (const name of cases) report(directory, name, 1);
    const initial = qualify(1);
    assert.equal(initial.status, 0, initial.stderr);
    const original = fs.readFileSync(initial.output, 'utf8');
    const manifest = JSON.parse(original);
    assert.deepEqual(manifest, {...revisions, qualification: {run: '42', attempt: 1, cases: cases.map(name => {
        const [theme, runner] = name.split('-');
        return {theme, runner, browser: 'chrome', passed: journeys(theme).length};
    })}});

    for (const name of cases.slice(0, -1)) report(directory, name, 2);
    const partial = qualify(2);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /missing reports from attempt 2: hyva-playwright\./);
    assert.equal(fs.existsSync(partial.output), false);

    report(directory, 'hyva-playwright', 2);
    const retry = qualify(2);
    assert.equal(retry.status, 0, retry.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(retry.output, 'utf8')),
        {...manifest, qualification: {...manifest.qualification, attempt: 2}});
    assert.equal(fs.readFileSync(initial.output, 'utf8'), original);
});

test('a failed journey with zero coverage can be staged and published for the current attempt', t => {
    const directory = workspace(t);
    const coverage = path.join(directory, 'coverage');
    const output = report(directory, 'luma-playwright', 2);
    function write(file, value) {
        const target = path.join(coverage, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, JSON.stringify(value));
    }
    const luma = lumaReport(directory);
    writeTemplates(path.join(coverage, '.site'), luma);
    const attempts = shopping.map(title => ({test: [title], outcome: 'passed'}));
    const files = Object.fromEntries(luma.templates.map(entry => [entry.path,
        Object.fromEntries(entry.statements.map(item => [item.id, {[entry.path.endsWith(comparison) ? 0 : 1]: 2}]))]));
    write('attribution/templates.json', {run: 'demo', files});
    write('run.json', {id: 'demo', runner: 'playwright',
        sources: Object.fromEntries(luma.templates.map(entry => ['src/' + entry.path, entry.digest]))});
    write('.site/summary.json', {run: 'demo'});
    const receipt = path.join(directory, 'demo-install.json');
    fs.writeFileSync(receipt, JSON.stringify(revisions));
    function verify(counters, status = 'passed', coverageOutcome = 'success', theme = 'luma') {
        write('playwright-results.json', {run: 'demo', totalPassed: journeys(theme).length - Number(status !== 'passed'),
            totalTests: journeys(theme).length, tests: journeys(theme, status)});
        write('php/line-coverage.json', Object.fromEntries(controllerFiles.map(file => [file, counters])));
        return spawnSync(process.execPath, [
            path.join(__dirname, 'demo/verify-report.cjs'), coverage, output, 'playwright', theme, commit, coverageOutcome, receipt
        ], {encoding: 'utf8'});
    }
    const resultFile = path.join(output, 'demo-result.json');
    const noHits = [0, 0, 0, 0];
    write('html-validation/results.json', {run: 'demo', audits: []});
    write('attribution/index.json', {run: 'demo', attempts: [...attempts].reverse()});
    assert.match(verify(noHits).stderr, /Missing execution of foreach: .* by/);
    write('attribution/index.json', {run: 'demo', attempts});
    const missingAudit = verify(noHits);
    assert.notEqual(missingAudit.status, 0);
    assert.match(missingAudit.stderr, /Missing the demo duplicate attribute finding/);
    write('html-validation/results.json', {run: 'demo', audits: [
        {test: 'opens a published article with a duplicate HTML attribute', messages: [{rule: 'no-dup-attr'}]}
    ]});
    const setting = 'mageos_blog/general/show_author';
    write('raw/attempts/demo.json', {id: 'demo', run: 'demo', outcome: 'passed', spec: 'Playwright/store/appStateMutation.spec.js',
        test: ['hides the byline when Show Author is disabled for the store view']});
    const post = {run: 'demo', attempt: 'demo', method: 'GET', status: 200, uri: '/blog/magelens-demo-read-a-trail-map'};
    write('raw/php/demo/a.json', {...post, startedAt: '10:00'});
    write('raw/php/demo/b.json', {...post, startedAt: '10:01',
        xml: {externalReads: [{path: setting, scope: {type: 'stores'}}]}});
    const xmlReport = requests => write('xml/coverage.json', {complete: true, run: 'demo', files: [{declarations: [{
        family: 'config', path: setting, declaredScope: {type: 'default'}, hits: requests.length,
        evidence: requests.map(request => ({request, requestedScope: {type: 'stores'}}))
    }]}]});
    xmlReport(['a', 'b']);
    assert.match(verify(noHits).stderr, /A store override must not earn XML credit/);
    xmlReport(['a']);
    const passingJourney = verify(noHits);
    assert.equal(passingJourney.status, 0, passingJourney.stderr);

    const verifyHyva = () => verify(noHits, 'passed', 'success', 'hyva');
    const templates = templateReport(directory);
    function measure(digest) {
        write('run.json', {id: 'demo', runner: 'playwright', sources: Object.fromEntries(templates.templates.map((entry, index) =>
            ['src/' + entry.path, index ? entry.digest : digest]))});
        return verifyHyva();
    }
    write('attribution/templates.json', {run: 'demo', files: Object.fromEntries(templates.templates.map(entry => [entry.path,
        Object.fromEntries(entry.statements.map(item => [item.id, {[entry.path.endsWith(comparison) ? 0 : 1]: 2}]))]))});
    const digest = templates.templates[0].digest;
    assert.notEqual(measure(digest).status, 0, 'Missing template report');
    writeTemplates(path.join(coverage, '.site'), templates);
    assert.match(measure('stale').stderr, /differs from the measured source/);
    const hyva = measure(digest);
    assert.equal(hyva.status, 0, hyva.stderr);
    templates.templates[0].statements[0].hits = 0;
    writeTemplates(path.join(coverage, '.site'), templates);
    assert.match(verifyHyva().stderr, /Missing execution of x-for/);
    assert.equal(fs.existsSync(resultFile), false);

    fs.writeFileSync(receipt, JSON.stringify({...revisions, magelens: {...revisions.magelens, commit: 'b'.repeat(40)}}));
    const mismatchedRevision = verify(noHits);
    assert.notEqual(mismatchedRevision.status, 0);
    assert.equal(fs.existsSync(resultFile), false);
    fs.writeFileSync(receipt, JSON.stringify(revisions));

    const mismatchedOutcome = verify(noHits, 'failed');
    assert.notEqual(mismatchedOutcome.status, 0);
    assert.match(mismatchedOutcome.stderr, /All demo journeys must pass/);
    assert.equal(fs.existsSync(resultFile), false);

    const verified = verify(noHits, 'failed', 'failure');
    assert.equal(verified.status, 0, verified.stderr);
    fs.copyFileSync(path.join(coverage, '.site/summary.json'), path.join(output, 'summary.json'));
    report(directory, 'luma-cypress', 2);

    const publication = assemble(directory, 'failure');
    assert.equal(publication.status, 0, publication.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8')), {
        commit, cases: ['luma-cypress', 'luma-playwright'], matrixResult: 'failure'
    });
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/luma-playwright/demo-result.json'), 'utf8'));
    assert.equal(published.tests[1].status, 'failed');
    assert.equal(published.coverage.covered, 0);
    assert.equal(published.coverage.percent, '0.00');
    assert.match(fs.readFileSync(path.join(directory, 'site/index.html'), 'utf8'), /demo jobs failed/);
    assert.deepEqual(landingPage(directory), [['Luma', links('luma', 'cypress', 'playwright')]]);
});

test('demo workflows verify failed runs without making CI successful', () => {
    const reports = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-reports.yml'), 'utf8');
    const coverageStep = reports.split('id: coverage')[1].split('id: verify')[0];
    assert.match(reports, /matrix:\n\s+theme: \[luma, hyva\]\n\s+runner: \[cypress, playwright\]\n    env:/);
    assert.match(reports, /name: Mage-OS · \$\{\{ matrix\.theme == 'hyva' && 'Hyvä CSP' \|\| 'Luma' \}\} · \$\{\{ matrix\.runner \}\}\n/);
    assert.match(reports, /\n      DEMO_CASE: \$\{\{ matrix\.theme \}\}-\$\{\{ matrix\.runner \}\}\n/);
    assert.match(reports, /\n      DEMO_THEME: \$\{\{ matrix\.theme \}\}\n/);
    assert.match(coverageStep, /\n\s+if \[\[ "\$DEMO_THEME" == hyva \]\]; then options\+=\(--hyva\); fi\n/);
    assert.equal(coverageStep.match(/--hyva/g).length, 1);
    assert.match(coverageStep, /"\$theme" == "\$DEMO_THEME"/);
    assert.match(reports, /verify-report\.cjs compose\/coverage "\$output" "\$DEMO_RUNNER" "\$DEMO_THEME" /);
    assert.match(coverageStep, /options=\(--demo /, 'The demo exercises the default platform');
    assert.equal(reports.match(/\.\/install\.sh/g).length, 1);
    assert.doesNotMatch(reports, /bin\/run-coverage/);
    assert.match(coverageStep, /exit "\$status"/);
    assert.doesNotMatch(coverageStep, /continue-on-error/);
    assert.match(reports, /\.\/install\.sh .*\n\s+read -r theme runner platform installed_php installed_mode/);
    assert.match(coverageStep, /"\$installed_php" == "\$php_series" && "\$installed_mode" == fast/);
    assert.doesNotMatch(reports, /fixtures\.cjs|demo-fixtures|SAMPLE_HTML_VALIDATION|n98-magerun2/);
    assert.match(reports, /if: .*steps\.coverage\.outcome == 'failure'/);
    assert.match(reports, /if: .*steps\.verify\.outcome == 'success'/);
    assert.match(reports, /\npermissions:\n  contents: read\n/);
    const qualificationJob = reports.split('\n  qualify:\n')[1];
    assert.match(qualificationJob, /needs: report/);
    assert.match(qualificationJob, /pattern: demo-report-\*-attempt-\$\{\{ github\.run_attempt \}\}/);
    assert.match(qualificationJob, /name: demo-qualification-attempt-\$\{\{ github\.run_attempt \}\}/);

    const publisher = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-publish.yml'), 'utf8');
    assert.match(publisher, /if: .*needs\.reports\.result == 'failure'/);
    assert.match(publisher, /on:\n  workflow_call:/);
    assert.doesNotMatch(publisher, /^  push:/m);
    assert.match(publisher, /release-sha: \$\{\{ inputs\.release-sha \}\}/);
    assert.match(publisher, /Verify the MageLens prerelease before deployment/);

    const release = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
    const demo = release.split('\n  demo:\n')[1];
    assert.match(demo, /needs: \[prepare, publish\]/);
    assert.match(demo, /needs\.publish\.outputs\.prerelease == 'true' \|\| needs\.prepare\.outputs\.prerelease == 'true'/);
    assert.match(demo, /uses: \.\/\.github\/workflows\/demo-publish\.yml/);
});

test('demo previews run for main and demo pin updates and ignore run-ci labels', () => {
    const {decide} = require('./demo/trigger.cjs');
    const pr = (action, base, extra = {}) => ({action, pull_request: {base: {ref: base}}, ...extra});
    const run = (event, eventName = 'pull_request', releaseSha, hasPinChange) => decide(eventName, event, releaseSha, hasPinChange).run;
    for (const action of ['opened', 'reopened', 'synchronize']) {
        assert.equal(run(pr(action, 'main')), true, `${action} to main`);
        assert.equal(run(pr(action, 'release/next')), false, `${action} to release/next without a pin update`);
        assert.equal(run(pr(action, 'release/next'), 'pull_request', undefined, () => true), true,
            `${action} to release/next with a pin update`);
    }
    for (const base of ['main', 'release/next']) {
        assert.equal(run(pr('labeled', base, {label: {name: 'run-ci'}})), false);
    }
    assert.equal(run(pr('synchronize', 'release/next', {
        pull_request: {base: {ref: 'release/next'}, labels: [{name: 'run-ci'}]}
    })), false, 'A saved run-ci label must not start demo previews on new commits');
    assert.equal(run(pr('edited', 'main', {changes: {base: {ref: {from: 'release/next'}}}})), true);
    assert.equal(run(pr('edited', 'release/next', {changes: {base: {ref: {from: 'main'}}}})), false);
    assert.equal(run(pr('edited', 'main', {changes: {title: {from: 'Old'}}})), false);
    assert.equal(run(pr('edited', 'release/next', {changes: {title: {from: 'Old'}}}),
        'pull_request', undefined, () => true), false);
    assert.equal(run(pr('closed', 'main')), false);
    assert.equal(run({ref: 'refs/heads/main'}, 'push'), false);
    assert.equal(run({}, 'workflow_dispatch'), false);
    assert.equal(run({}, 'workflow_dispatch', commit), true, 'Prepare reports for a published MageLens prerelease');
});

test('demo report trigger writes its decision for the report jobs', t => {
    const directory = workspace(t);
    const event = path.join(directory, 'event.json'), output = path.join(directory, 'output');
    fs.writeFileSync(event, JSON.stringify({action: 'synchronize', pull_request: {base: {ref: 'release/next'}}}));
    const git = (...args) => execFileSync('git', args, {cwd: directory, stdio: 'pipe'});
    git('init', '--quiet');
    git('config', 'user.name', 'MageLens');
    git('config', 'user.email', 'tests@example.com');
    git('commit', '--quiet', '--allow-empty', '-m', 'Base');
    git('commit', '--quiet', '--allow-empty', '-m', 'Unrelated change');
    const check = (expected, message) => {
        fs.writeFileSync(output, '');
        const result = spawnSync(process.execPath, [path.join(__dirname, 'demo/trigger.cjs')], {
            cwd: directory, encoding: 'utf8',
            env: {...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output}
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.readFileSync(output, 'utf8'), `run=${expected}\n`);
        assert.match(result.stdout, message);
    };
    check(false, /Skipping demo reports: .*without a qualifying change/);
    fs.mkdirSync(path.join(directory, 'compose/docker'), {recursive: true});
    fs.writeFileSync(path.join(directory, 'compose/docker/demo.lock.json'), JSON.stringify(pins));
    git('add', 'compose/docker/demo.lock.json');
    git('commit', '--quiet', '-m', 'Add demo pins');
    check(true, /Preparing demo reports: the pull request updates the demo pins/);

    const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-reports.yml'), 'utf8');
    const on = workflow.split('\non:\n')[1].split('\npermissions:')[0];
    assert.match(on, /branches: \[main, release\/next\]/);
    assert.doesNotMatch(on, /^  push:/m);
    assert.match(on, /types: \[opened, reopened, synchronize, edited\]/);
    assert.doesNotMatch(on, /paths/, 'a path filter would skip mandatory runs for pull requests to main');
    const triggerJob = workflow.split('\n  trigger:\n')[1].split('\n  report:\n')[0];
    assert.match(triggerJob, /outputs:\n\s+run: \$\{\{ steps\.decide\.outputs\.run \}\}/);
    assert.match(triggerJob, /sparse-checkout: \|\n\s+\/tests\/demo\/\n/, 'the trigger job checks out its script');
    assert.match(triggerJob, /- id: decide\n[\s\S]*run: node tests\/demo\/trigger\.cjs/);
    assert.match(triggerJob, /if: steps\.decide\.outputs\.run == 'true'[\s\S]*run: node tests\/demo\/verify-sample-release\.cjs/);
    const reportJob = workflow.split('\n  report:\n')[1];
    assert.match(reportJob, /needs: trigger\n\s+if: \$\{\{ needs\.trigger\.outputs\.run == 'true' \}\}/);
    // Only jobs that run may cancel a running preparation, and matrix jobs must not cancel each other.
    assert.equal(workflow.split('\njobs:')[0].includes('concurrency'), false);
    assert.match(reportJob, /concurrency:\n\s+group: .*-\$\{\{ matrix\.theme \}\}-\$\{\{ matrix\.runner \}\}\n\s+cancel-in-progress: true/);
});

test('Pages assembly rejects a receipt with invalid coverage counts', t => {
    const directory = workspace(t);
    const receipt = path.join(report(directory, 'luma-playwright', 2), 'demo-result.json');
    const resultData = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    resultData.coverage.controllers[0].covered = 5;
    fs.writeFileSync(receipt, JSON.stringify(resultData));
    const result = assemble(directory, 'failure');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid covered line count/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);
});

// A project directory where bin/install-demo downloads prepared archives instead of GitHub ones.
function demoProject(t) {
    const directory = workspace(t);
    const {samples, blog, blogHyva} = pins;
    function write(file, contents, options) {
        const target = path.resolve(directory, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, contents, options);
    }
    const archives = path.join(directory, 'archives');
    fs.mkdirSync(archives);
    fs.mkdirSync(path.join(directory, '.runtime'));
    function pack(name, files) {
        for (const [file, contents] of files) write(path.join(name, file), contents);
        execFileSync('tar', ['-czf', path.join(archives, `${name}.tar.gz`), '-C', directory, name]);
    }
    const imports = `// Copyright (c)  MageLens

const { test } = require('@playwright/test');
const { prepare: blog } = require('./fixtures.cjs');`;
    pack('SampleTests', [
        ['Test/Playwright/blog-admin.spec.js', imports + `
const { signInToAdmin } = require('./helpers/admin/sign-in');

test.describe('Mage-OS Blog Admin', () => {
    test.describe.configure({ timeout: 180000 });

});
`],
        ['Test/Playwright/blog.spec.js', imports + `
const { openBlog, seePageNotFound } = require('./helpers/blog/home');

    test('opens a published article with a duplicate HTML attribute', async ({ page }) => {
        const { path, invalidMarkup } = await blog('htmlAudit');

        await seeArticle(page, invalidMarkup);
    });
`],
        ...['compare', 'wishlist'].map(name => ['Test/Playwright/shopping/' + name + '.spec.js',
            imports.replace('./fixtures', '../fixtures').replace('prepare: blog', 'prepare') + `
const { openCategoryInListView, reloadCategory } = require('../helpers/shopping/catalog');
`]),
        ['Test/Playwright/store/appStateMutation.spec.js', imports.replace('./fixtures', '../fixtures') + `
const { seeArticle } = require('../helpers/blog/article');
`],
        ['Test/Playwright/playwright.config.cjs', 'sample config'],
        ['Test/Playwright/package.json', '{}'],
        ['Test/Playwright/package-lock.json', '{}'],
        ['Test/Playwright/fixtures.cjs', 'Playwright sample fixtures\n\nmodule.exports = { prepare, configureStore };\n'],
        ['Test/Playwright/fixtures/journeys.js', 'journey definitions\n\nmodule.exports = { prepareJourney };\n']
    ]);
    pack('module-blog', [['registration.php', 'blog registration'], ['composer.json', '{}']]);
    pack('module-blog-hyva', [['registration.php', 'hyva registration'], ['composer.json', '{}']]);
    write('src/vendor/mage-os/module-wishlist/view/frontend/templates/sidebar.phtml', 'wishlist');
    write('src/vendor/mage-os/module-catalog/view/frontend/templates/product/compare/sidebar.phtml', 'comparison');
    const themeRoot = 'src/vendor/hyva-themes/magento2-default-theme-csp/';
    write('commands/wget', `#!/bin/sh
url=$3
echo "$url" >> "$ARCHIVES/downloads"
name=\${url%/tar.gz/*}
cp "$ARCHIVES/\${name##*/}.tar.gz" "$2"
`, {mode: 0o755});
    const installer = fs.readFileSync(projectFile('bin/install'), 'utf8');
    const setup = installer.slice(installer.indexOf('mkdir -p src/app/code'),
        installer.indexOf('dc run --rm --no-deps runner node bin/prepare.cjs --plain'));
    const install = (theme = 'luma') => spawnSync('bash', ['-euc', `
        ROOT=$(dirname "$(dirname "$1")")
        demo=1 migrated=0 HYVA_VERSION=test
        dc() {
            case "$*" in
                *--pins) printf '%s\\n' "$PINS" ;;
                *--check) [[ -f '${themeRoot + wishlist}' ]] ;;
                *"composer update"*)
                    echo composer
                    for file in '${themeRoot + wishlist}' '${themeRoot + comparison}'; do
                        mkdir -p "$(dirname "$file")"
                        echo original > "$file"
                    done ;;
                *shopping-theme.php*)
                    php -r 'require $argv[1]; installShoppingTheme(getcwd() . "/src", $argv[2], "mageos");' \
                        "$ROOT/docker/php/shopping-theme.php" "$MAGELENS_THEME" ;;
            esac
        }
        say() { :; }
        download_with_retry() { "$@"; }
        fail() { echo "$*" >&2; exit 1; }
        ${setup}
    `, 'bash', projectFile('bin/install')], {
        cwd: directory, encoding: 'utf8',
        env: {...process.env, MAGELENS_PLATFORM: 'mageos', MAGELENS_RUNNER: 'playwright', MAGELENS_THEME: theme, ARCHIVES: archives,
            PINS: [samples.commit, blog.commit, blog.version, blogHyva.commit, blogHyva.version].join(' '),
            PATH: `${directory}/commands:${process.env.PATH}`}
    });
    const downloads = () => {
        const log = path.join(archives, 'downloads');
        return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    };
    return {directory, write, install, downloads,
        module: path.join(directory, 'src/app/code/MageOS/Blog'),
        hyva: path.join(directory, 'src/app/code/MageOS/BlogHyva')};
}

function contents(directory) {
    return Object.fromEntries(fs.readdirSync(directory, {recursive: true}).sort()
        .filter(file => fs.statSync(path.join(directory, file)).isFile())
        .map(file => [file, fs.readFileSync(path.join(directory, file), 'utf8')]));
}

test('demo reinstall restores a removed spec and preserves existing user files', t => {
    const {directory, module, write, install} = demoProject(t);
    write(path.join(module, '.magelens-demo'), pins.blog.commit + '\n');
    write(path.join(module, 'Test/Playwright/support.js'), 'user helper');
    write(path.join(module, 'Test/Playwright/custom.spec.js'), 'user spec');
    const result = install();
    assert.equal(result.status, 0, result.stderr);
    const spec = path.join(module, 'Test/Playwright/blog.spec.js');
    const installed = fs.readFileSync(spec, 'utf8');
    assert.match(installed, /playwright\/support\.cjs/);
    assert.match(installed, /await mageLensValidateHtml\(page\)/);
    assert.match(fs.readFileSync(path.join(module, 'Test/Playwright/store/appStateMutation.spec.js'), 'utf8'), /demo\/runner\.cjs/);
    assert.match(fs.readFileSync(path.join(module, 'Test/Playwright/blog-admin.spec.js'), 'utf8'), /demo\/runner\.cjs/);
    for (const name of ['shopping/compare', 'shopping/wishlist']) {
        assert.match(fs.readFileSync(path.join(module, 'Test/Playwright', name + '.spec.js'), 'utf8'), /playwright\/support\.cjs/);
    }
    fs.rmSync(spec);
    const reinstall = install();
    assert.equal(reinstall.status, 0, reinstall.stderr);
    assert.equal(fs.readFileSync(spec, 'utf8'), installed);
    for (const file of ['fixtures.cjs', 'fixtures/journeys.js']) {
        assert.deepEqual(fs.readFileSync(path.join(module, 'Test/Playwright', file)),
            fs.readFileSync(path.join(directory, 'SampleTests/Test/Playwright', file)));
    }
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/support.js'), 'utf8'), 'user helper');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/custom.spec.js'), 'utf8'), 'user spec');

    const fixture = path.join(module, 'Test/Playwright/fixtures.cjs');
    write(fixture, 'custom fixtures');
    for (const theme of ['luma', 'hyva']) {
        const changed = install(theme);
        assert.notEqual(changed.status, 0);
        assert.match(changed.stderr, /differs from SampleTests/);
        assert.doesNotMatch(changed.stdout, /composer/);
    }
    assert.equal(fs.readFileSync(fixture, 'utf8'), 'custom fixtures');
    assert.equal(fs.readdirSync(path.join(directory, '.runtime')).length, 0);
});

test('a Luma demo reinstalled with Hyva adds the Hyva blog module and leaves the blog unchanged', t => {
    const {module, hyva, install, downloads, write, directory} = demoProject(t);
    const luma = install('luma');
    assert.equal(luma.status, 0, luma.stderr);
    assert.equal(fs.existsSync(hyva), false);
    assert.equal(fs.readFileSync(path.join(module, '.magelens-demo'), 'utf8'), pins.blog.commit + '\n');
    assert.equal(fs.readFileSync(path.join(module, 'registration.php'), 'utf8'), 'blog registration');
    const before = contents(module);
    const reinstall = install('hyva');
    assert.equal(reinstall.status, 0, reinstall.stderr);
    assert.match(reinstall.stdout, /composer/);
    assert.equal(fs.readFileSync(path.join(hyva, '.magelens-demo'), 'utf8'), pins.blogHyva.commit + '\n');
    assert.equal(fs.readFileSync(path.join(hyva, 'registration.php'), 'utf8'), 'hyva registration');
    assert.equal(fs.existsSync(path.join(hyva, 'view/frontend/layout/hyva_blog_post_view.xml')), false);
    assert.equal(fs.readFileSync(path.join(directory, 'src/app/design/frontend/Shopping/hyva', wishlist), 'utf8'), 'original\n');
    assert.deepEqual(contents(module), before);
    const url = (repository, {commit}) => `https://codeload.github.com/${repository}/tar.gz/${commit}`;
    assert.deepEqual(downloads(), [
        url('MageLens/SampleTests', pins.samples), url('mage-os-lab/module-blog', pins.blog),
        url('MageLens/SampleTests', pins.samples), url('mage-os-lab/module-blog-hyva', pins.blogHyva)
    ]);
});

for (const theme of ['luma', 'hyva']) {
    test(theme + ' shopping templates are original, restorable and protected from overwrite', t => {
        const {directory, install} = demoProject(t);
        const copy = path.join(directory, 'src/app/design/frontend/Shopping', theme, wishlist);
        const first = install(theme);
        assert.equal(first.status, 0, first.stderr);
        fs.unlinkSync(copy);
        assert.equal(install(theme).status, 0);
        assert.equal(fs.readFileSync(copy, 'utf8'), theme === 'luma' ? 'wishlist' : 'original\n');
        fs.writeFileSync(copy, 'custom');
        assert.match(install(theme).stderr, /local changes/);
        assert.equal(fs.readFileSync(copy, 'utf8'), 'custom');
    });
}

test('demo theme installation rejects symlinked paths before writing', t => {
    const {directory, install} = demoProject(t);
    const target = path.join(directory, 'elsewhere');
    fs.mkdirSync(target);
    fs.mkdirSync(path.join(directory, 'src/app'), {recursive: true});
    fs.symlinkSync(target, path.join(directory, 'src/app/design'));
    assert.match(install().stderr, /symlink/);
    assert.deepEqual(contents(target), {});
});

for (const [link, marker] of [['MageOS'], ['MageOS/Blog', 'blog'], ['MageOS/BlogHyva', 'blogHyva']]) {
    test(`demo installation refuses a symlink at src/app/code/${link}`, t => {
        const {directory, write, install, downloads} = demoProject(t);
        const target = path.join(directory, 'elsewhere');
        fs.mkdirSync(target);
        // A matching marker leaves the symlink check as the only reason to refuse.
        if (marker) write(path.join(target, '.magelens-demo'), pins[marker].commit + '\n');
        const before = contents(target);
        const file = path.join(directory, 'src/app/code', link);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.symlinkSync(target, file);
        const result = install('hyva');
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Use a separate MageLens project/);
        assert.deepEqual(downloads(), []);
        assert.deepEqual(contents(target), before);
    });
}

for (const occupied of ['src/app/code/MageOS/Blog', 'src/app/code/MageOS/BlogHyva',
    'src/vendor/mage-os/module-blog', 'src/vendor/mage-os/module-blog-hyva']) {
    test(`demo installation refuses an existing ${occupied}`, t => {
        const {directory, write, install, downloads} = demoProject(t);
        write(path.join(occupied, 'registration.php'), 'user module');
        const before = contents(path.join(directory, 'src'));
        const result = install('hyva');
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Use a separate MageLens project/);
        assert.deepEqual(downloads(), []);
        assert.deepEqual(contents(path.join(directory, 'src')), before);
    });
}

test('demo installation refuses a project with the previous Magefan Blog demo', t => {
    const {directory, write, install, downloads} = demoProject(t);
    write('src/app/code/Magefan/Blog/.magelens-demo', 'previous\n');
    const result = install();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /previous Magefan Blog demo.*separate MageLens project for --demo/);
    assert.deepEqual(downloads(), []);
    assert.equal(fs.existsSync(path.join(directory, 'src/app/code/MageOS')), false);
});

test('the installer records the pinned demo revisions', t => {
    const directory = workspace(t);
    fs.mkdirSync(path.join(directory, '.runtime'));
    const {samples, blog, blogHyva} = pins;
    const helper = projectFile('docker/php/demo-pins.php');
    const printed = spawnSync('php', [helper, '--pins'], {encoding: 'utf8'});
    assert.equal(printed.stdout,
        `${samples.commit} ${blog.commit} ${blog.version} ${blogHyva.commit} ${blogHyva.version}\n`, printed.stderr);
    const result = spawnSync('bash', ['-euc', `
        ROOT=$(dirname "$(dirname "$1")")
        source "$1"
        dc() { shift 6; php "$ROOT\${1#/application}" "\${@:2}"; }
        say() { echo "$*"; }
        record_demo_revisions
    `, 'bash', projectFile('bin/install-demo')], {cwd: directory, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const receipt = fs.readFileSync(path.join(directory, '.runtime/demo-install.json'), 'utf8');
    assert.deepEqual(JSON.parse(receipt), {magelens: {repository: 'MageLens/MageLens', commit: null}, pins});
    assert.equal(result.stdout, `Demo revisions: ${receipt}`);
});

test('the demo runner relays each journey on demand, keeping returned data off the console', t => {
    const directory = workspace(t);
    const demo = path.join(directory, 'docker/demo');
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(demo, {recursive: true});
    fs.mkdirSync(bin);
    fs.symlinkSync(path.resolve(__dirname, '../node_modules'), path.join(directory, 'node_modules'), 'dir');
    for (const file of ['run.sh', 'runner.cjs']) fs.copyFileSync(projectFile('docker/demo', file), path.join(demo, file));
    fs.writeFileSync(path.join(bin, 'common'), `
set -euo pipefail
ROOT=$PWD
source_core() { source "$ROOT/bin/fake-adapter"; }
fail() { echo "$*" >&2; exit 1; }
`);
    fs.writeFileSync(path.join(bin, 'n98-magerun2'), '#!/bin/sh\ntest "$MAGELENS_MAGERUN_PREPARE" = 1 && touch prepared\n', {mode: 0o755});
    fs.writeFileSync(path.join(bin, 'fake-adapter'), `
runner_exec() { shift 3; "$@"; }
web_exec() { echo test-ca; }
php_exec() {
    if [[ "$1" == bash ]]; then echo https://shop.test/; return; fi
    [[ -e prepared && "$*" == *"MAGENTO_BASE_URL=https://shop.test/ -e MAGENTO_DB_HOST=db -e MAGENTO_ADMIN_USER=application"* ]] || return 1
    if [[ "\${@: -1}" == --restore-show-author ]]; then
        echo restored >> requests
        return
    fi
    if [[ "\${@: -1}" == Playwright ]]; then
        [[ "$*" != *MAGENTO_CA_FILE* ]] || return 1
        echo configured >> requests
        return
    fi
    read -r ca
    [[ "$ca" == test-ca ]] || return 1
    echo "\${@: -2}" >> requests
    [[ "\${@: -1}" != invalid ]] || return 1
    echo '{"value":"private-result"}'
}
`);
    fs.writeFileSync(path.join(directory, 'suite.cjs'), `
const {prepare} = require('./docker/demo/runner.cjs');
const assert = require('node:assert/strict');
(async () => {
    assert.equal((await prepare('article')).value, 'private-result');
    await assert.rejects(prepare('invalid'), /setup failed/);
    assert.equal((await prepare('htmlAudit')).value, 'private-result');
    process.exitCode = 23;
})();
`);
    const run = argument => spawnSync('bash', ['docker/demo/run.sh', 'Playwright', argument], {
        cwd: directory, encoding: 'utf8', timeout: 10000,
        env: {...process.env, TMPDIR: directory, MAGELENS_RUNNER: 'playwright', MAGENTO_ADMIN_USER: 'application'}
    });
    const setup = run('--configure-store');
    assert.equal(setup.status, 0, setup.stderr);
    const result = run('suite.cjs');
    assert.equal(result.status, 23, result.stderr);
    fs.writeFileSync(path.join(directory, 'terminate.cjs'), "process.kill(process.pid, 'SIGTERM');");
    const interrupted = run('terminate.cjs');
    assert.equal(interrupted.status, 143, interrupted.stderr);
    const cleanup = run('--restore-show-author');
    assert.equal(cleanup.status, 0, cleanup.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private-result/);
    assert.equal(fs.readFileSync(path.join(directory, 'requests'), 'utf8'),
        'configured\nPlaywright article\nPlaywright invalid\nPlaywright htmlAudit\nrestored\n');
    assert.ok(!fs.readdirSync(directory).some(file => file.startsWith('magelens-demo.')));
});
