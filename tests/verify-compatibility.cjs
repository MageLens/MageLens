// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const assert = require('node:assert/strict');
const read = file => JSON.parse(fs.readFileSync(file));
const php = read('coverage/php/coverage-summary.json');
const js = read('coverage/js/coverage-summary.json');
const templates = read('coverage/templates/coverage-summary.json');
const theme = process.argv[2];
assert.ok(php.requests.some(request => request.method === 'POST' && request.uri.includes('/coverageprobe/index/save')), 'Missing real Magento POST coverage');
assert.ok(php.covered > 0 && php.covered < php.total, 'PHP needs both covered and uncovered lines');
assert.ok(js.total.lines.covered > 0 && js.total.lines.covered < js.total.lines.total, 'JavaScript needs both covered and uncovered lines');
const suffix = theme === 'hyva' ? 'templates/probe-hyva.phtml' : 'web/template/probe.html';
const entry = templates.templates.find(entry => entry.path.endsWith(suffix));
assert.ok(entry && entry.status === 'observed' && entry.statementSummary.covered > 0, `Missing ${theme} execution: ${suffix}`);
const never = entry.source.split('\n').findIndex(line => line.includes('data-cy="probe-never"')) + 1;
assert.equal(entry.lineHits[never]?.hits, 0, 'A false template branch must stay uncovered');
assert.ok(templates.templates.some(entry => entry.path.endsWith('template/unused.html') && entry.status === 'unobserved' && entry.statementSummary.covered === 0));
if (theme === 'hyva') {
    assert.equal(entry.kind, 'browser-phtml');
    assert.ok(entry.statements.some(statement => statement.syntax === 'alpine:model' && statement.hits > 0));
    const unused = entry.statements.find(statement => statement.binding === '@click' && entry.source.split('\n')[statement.start.line - 1].includes('probe-unused'));
    assert.equal(unused.hits, 0, 'Unclicked Alpine events must stay uncovered');
    assert.deepEqual(entry.unsupportedDirectives || [], []);
    assert.ok(!entry.statements.some(statement => statement.binding === '@submit.prevent'));
    for (const prefix of ['@update-gallery-', '@update-prices-', '@unused-', '@missing-']) {
        const statement = entry.statements.find(statement => statement.binding.startsWith(prefix));
        assert.ok(statement?.binding.endsWith('?>.window'), `Incomplete event name: ${prefix}`);
        assert.ok(entry.source.split('\n')[statement.start.line - 1].includes(statement.binding), 'Event must map to its original PHTML line');
        assert.equal(statement.hits > 0, prefix.startsWith('@update-'), `Incorrect event execution: ${prefix}`);
    }
}
const javascript = read('coverage/js/coverage-final.json');
assert.ok(Object.keys(javascript).every(file => file.endsWith('.js')), 'Only whole .js files belong in JavaScript coverage');
const inlinePath = theme === 'hyva' ? 'templates/probe-hyva.phtml' : 'templates/probe.phtml';
const inline = templates.templates.find(entry => entry.path.endsWith(inlinePath));
assert.ok(inline?.scripts.some(script => script.status === 'instrumented'), 'Missing inline template instrumentation');
assert.ok(inline.statements.some(statement => statement.id.startsWith('script:') && statement.hits > 0), 'Missing executed inline statements');
assert.ok(inline.statements.some(statement => statement.id.startsWith('script:') && statement.hits === 0), 'Unused inline statements must stay uncovered');
assert.ok(inline.functions.find(fn => fn.name === 'renderInlineProbe')?.hits > 0, 'Called inline function must be covered');
assert.equal(inline.functions.find(fn => fn.name === 'unusedInlineProbe')?.hits, 0, 'Unused inline function must stay uncovered');
assert.ok(inline.branches.some(branch => branch.hits > 0) && inline.branches.some(branch => branch.hits === 0), 'Inline branches need both covered and uncovered outcomes');
console.log(`Verified ${theme} PHP, whole-file JavaScript and template execution, including inline scripts and untouched branches and templates.`);

const child = templates.templates.find(entry => entry.path.endsWith('templates/child-script.phtml'));
assert.ok(child?.statements.some(statement => statement.hits > 0), 'Missing child-template execution');
assert.ok(child.functions.find(fn => fn.name === 'childScriptValue')?.hits > 0);
assert.equal(child.functions.find(fn => fn.name === 'unusedChildScript')?.hits, 0);
assert.ok(child.branches.some(branch => branch.hits > 0) && child.branches.some(branch => branch.hits === 0));
const childReference = templates.scripts.references.find(reference => reference.path === inline.path);
assert.equal(childReference?.status, 'linked');
assert.ok(childReference.targets.some(target => target.id === child.id));
console.log('Verified PHP-rendered child source links and child counters without parent duplication.');

if (theme === 'hyva') {
    for (const suffix of ['Magento_Catalog/templates/product/list/image.phtml', 'Magento_Catalog/templates/product/price/amount/default.phtml', 'Magento_OrderCancellationUi/templates/cancel-order-modal.phtml']) {
        const vendor = templates.templates.find(entry => entry.path === `vendor/hyva-themes/magento2-default-theme-csp/${suffix}`);
        assert.ok(vendor, `Missing original Hyvä template: ${suffix}`);
        assert.deepEqual(vendor.unsupportedDirectives || [], [], `Unsupported Hyvä directives: ${suffix}`);
        if (suffix.includes('cancel-order-modal')) assert.ok(!vendor.statements.some(statement => statement.binding === '@submit.prevent'));
        else assert.ok(vendor.statements.some(statement => /^@update-(gallery|prices)-<\?=/.test(statement.binding) && statement.binding.endsWith('?>.window')));
    }
    const proof = read('coverage/csp-proof.json');
    assert.equal(proof.theme, 'Hyva/default-csp');
    assert.equal(proof.evalBlocked, true);
    assert.equal(proof.inlineBlocked, true);
    assert.equal(proof.inlineExecuted, false);
    console.log('Verified enforced CSP blocks dynamic code and unsigned inline scripts.');
}

const validation = read('coverage/html-validation/results.json');
assert.equal(validation.run, read('coverage/run.json').id);
const page = name => new URL(`/coverageprobe/index/markup/case/${name}`, process.env.PLAYWRIGHT_BASE_URL || process.env.CYPRESS_BASE_URL).href;
// Browsers repair the misnested tags of the invalid page, so these findings prove the response source was audited.
assert.deepEqual(validation.audits.map(audit => [audit.url, audit.status, audit.notValidated, audit.messages.map(message => [message.rule, message.line, message.column])]), [
    [page('valid'), 200, null, []],
    [page('invalid'), 200, null, [['close-order', 4, 8], ['close-order', 4, 17], ['close-order', 4, 25], ['close-order', 5, 2], ['close-order', 5, 9]]]
], 'Only the two requested pages are audited, with the session of the test');
// The runner's proxy must not have changed the audited document.
assert.equal(read(`coverage/${validation.audits[0].capture}`).html,
    '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>Markup probe</title></head><body>\n<p>First</p>\n<p><b><i>Second</i></b></p>\n</body></html>',
    'The capture is the unmodified server response');
assert.ok(validation.audits.every(audit => audit.test.includes('starts the next test with fresh state')));
assert.deepEqual(read('coverage/summary.json').htmlValidation, {audits: 2, pages: 2, errors: 5, warnings: 0, notValidated: 0});
assert.equal(validation.target, 'source');
assert.match(fs.readFileSync('coverage/index.html', 'utf8'), /<a href="html-validation\/index\.html">HTML validation/);
console.log('Verified opt-in HTML validation of a valid and an invalid session-protected page.');

const {DatabaseSync} = require('node:sqlite');
const database = new DatabaseSync('coverage/report.sqlite', {readOnly: true});
const query = sql => database.prepare(sql).all();
// The E2E harness runs Luma cases with --measure and Hyvä CSP cases without it.
const measured = theme === 'luma';
assert.deepEqual(query('SELECT collector, status FROM manifest ORDER BY collector').map(row => [row.collector, row.status]),
    [['js', 'collected'], ...measured ? [['measurements', 'collected']] : [], ['php', 'collected'], ['template', 'collected'], ['test-attribution', 'collected'], ['xml', 'collected']]);
const stages = query('SELECT stage, outcome, duration_ms FROM measurement_stages ORDER BY sequence');
if (measured) {
    assert.deepEqual(stages.map(row => [row.stage, row.outcome]), ['run', 'preparation', 'warm-up', 'browser-suite', 'cli-suite', 'php-report', 'xml-check',
        'browser-report', 'xml-report', 'attribution-report', 'finalize'].map(stage => [stage, 'passed']));
    assert.ok(stages.every(row => row.duration_ms > 0));
    assert.ok(stages.slice(1).reduce((total, row) => total + row.duration_ms, 0) <= stages[0].duration_ms, 'Stages must fit inside the run');
    const environment = Object.fromEntries(query('SELECT name, value FROM measurement_environment').map(row => [row.name, row.value]));
    assert.equal(environment.theme, theme);
    assert.equal(environment.runner, read('coverage/run.json').runner);
    assert.ok(['magento', 'mageos'].includes(environment.platform));
    assert.ok(Number(environment['container-cpus']) > 0 && Number(environment['container-memory-bytes']) > 0 && environment.PCOV_VERSION);
    const sizes = Object.fromEntries(query('SELECT name, bytes FROM measurement_sizes').map(row => [row.name, row.bytes]));
    assert.ok(sizes['raw-collection'] > 0 && sizes.coverage > sizes['raw-collection']);
    console.log(`Verified the run measurements: ${stages.map(row => `${row.stage} ${Math.round(row.duration_ms / 1000)}s`).join(', ')}.`);
} else {
    assert.deepEqual(stages, [], 'A run without --measure records no measurements');
}
const [phpTotals] = query("SELECT total, covered FROM metric_totals WHERE source_type = 'php' AND metric = 'lines'");
assert.deepEqual([phpTotals.total, phpTotals.covered], [php.total, php.covered], 'The coverage database and the PHP report must agree');
const [probe] = query("SELECT total, covered FROM module_totals WHERE module_name = 'MageLens_Compatibility' AND source_type = 'php'");
assert.ok(probe.covered > 0 && probe.covered < probe.total, 'The fixture module needs covered and uncovered PHP lines in the database');
// The markup probe rejects requests without the test session; that branch never runs.
assert.ok(query("SELECT start_line FROM uncovered_records WHERE file_path = 'app/code/MageLens/Compatibility/Controller/Index/Markup.php' AND metric = 'lines'").length > 0);
// Attribution in the database answers which test ran a file, here the late controller of the first compatibility test.
assert.equal(query('SELECT COUNT(*) AS attempts FROM attempts')[0].attempts, JSON.parse(fs.readFileSync('coverage/attribution/index.json', 'utf8')).attempts.length);
assert.deepEqual(query("SELECT DISTINCT test_name FROM record_attempts WHERE file_path = 'app/code/MageLens/Compatibility/Controller/Index/Late.php'")
    .map(row => row.test_name.split(' › ').at(-1)), ['collects real PHP, JavaScript and template execution']);
database.close();
console.log('Verified the coverage database against the reports and the test attribution.');
