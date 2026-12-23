// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {templateSnapshot} = require('../ci/report-equivalence.cjs');

const menu = 'vendor/hyva-themes/magento2-default-theme-csp/Magento_Customer/templates/header/customer-menu.phtml';
const positive = value => Number.isSafeInteger(value) && value > 0;

function verifyTemplates(site, sources) {
    // The collector includes inline JavaScript. By language counts only bindings as Template lines.
    const html = fs.readFileSync(path.join(site, 'combined/language-template.html'), 'utf8');
    const data = html.match(/<script type="application\/json" id="coverage-data">([^<]+)/);
    assert.ok(data, 'Missing Template lines report');
    const {directories: [lines]} = JSON.parse(data[1]);
    const report = JSON.parse(fs.readFileSync(path.join(site, 'templates/coverage-summary.json'), 'utf8'));
    assert.ok(report.status === 'collected' && positive(report.records), 'Missing template observations');
    for (const {covered, total} of [lines, report.lines]) {
        assert.ok(positive(covered) && positive(total) && covered <= total, 'Expected covered Hyvä template lines');
    }

    const entry = report.templates.find(item => item.path === menu);
    assert.ok(entry?.instrumented && entry.status === 'observed', 'Missing Hyvä customer menu');
    assert.equal(createHash('sha256').update(entry.source).digest('hex'), entry.digest);
    if (sources) assert.equal(entry.digest, sources['src/' + menu], 'Customer menu differs from the measured source');
    const source = entry.source.split(/\r?\n/);
    for (const [binding, syntax, expression] of [['@click', 'alpine:on', 'toggleOpen'], ['x-show', 'alpine:show', 'open']]) {
        const attribute = `${binding}="${expression}"`;
        const statement = entry.statements.find(item => item.binding === binding && item.syntax === syntax &&
            item.start.line === item.end.line && source[item.start.line - 1]?.slice(item.start.column, item.end.column) === attribute);
        assert.ok(positive(statement?.hits) && positive(entry.lineHits[statement.start.line]?.hits),
            'Missing execution of ' + attribute + ' in ' + menu);
        console.log(`${menu}:${statement.start.line} ${attribute} — ${statement.hits} hits`);
    }
    return {covered: lines.covered, total: lines.total, templates: templateSnapshot(report)};
}

module.exports = {verifyTemplates};
