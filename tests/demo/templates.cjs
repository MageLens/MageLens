// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {templateSnapshot} = require('../ci/report-equivalence.cjs');

const luma = 'app/code/MageLens/BlogLuma/view/frontend';
const examples = {
    luma: [
        {
            file: luma + '/web/template/show-password.html',
            journey: 'lets a shopper check and correct a password before signing in',
            statements: [['checked', 'magento-attribute:ko-checked', 'ko-checked="isPasswordVisible"']]
        },
        {
            file: luma + '/templates/reading-list.phtml',
            journey: 'lets a reader save an article for later and remove it after reading',
            statements: [
                ['if', 'jquery-tmpl:if', '{{if articles.length}}'],
                ['each', 'jquery-tmpl:each', '{{each articles}}'],
                ['interpolate', 'jquery-tmpl:=', '${$value.path}'],
                ['interpolate', 'jquery-tmpl:=', '${$value.title}'],
                ['else', 'jquery-tmpl:else', '{{else}}']
            ]
        }
    ],
    hyva: [{
        file: 'app/code/MageOS/BlogHyva/view/frontend/templates/header/customer-menu.phtml',
        statements: [
            ['@click', 'alpine:on', '@click="toggleOpen"'],
            ['x-show', 'alpine:show', 'x-show="open"']
        ]
    }]
};
const positive = value => Number.isSafeInteger(value) && value > 0;

function verifyExpressions(report, sources, {file, journey, statements}, attribution) {
    const entry = report.templates.find(item => item.path === file);
    assert.ok(entry?.instrumented && entry.status === 'observed', 'Missing observed template ' + file);
    assert.equal(createHash('sha256').update(entry.source).digest('hex'), entry.digest);
    if (sources) assert.equal(entry.digest, sources['src/' + file], file + ' differs from the measured source');
    const source = entry.source.split(/\r?\n/);
    for (const [binding, syntax, expression] of statements) {
        const statement = entry.statements.find(item => item.binding === binding && item.syntax === syntax &&
            item.start.line === item.end.line && source[item.start.line - 1]?.slice(item.start.column, item.end.column) === expression);
        assert.ok(positive(statement?.hits) && positive(entry.lineHits[statement.start.line]?.hits),
            'Missing execution of ' + expression + ' in ' + file);
        if (attribution) {
            const owners = attribution.files[file]?.[statement.id];
            const executed = attribution.attempts.some((attempt, index) => attempt.outcome === 'passed' &&
                attempt.test.at(-1) === journey && positive(owners?.[index]));
            assert.ok(executed, `Missing execution of ${expression} by "${journey}"`);
        }
        console.log(`${file}:${statement.start.line} ${expression} — ${statement.hits} hits`);
    }
}

function verifyTemplates(site, theme, sources, attribution) {
    // The collector includes inline JavaScript. By language counts only bindings as Template lines.
    const html = fs.readFileSync(path.join(site, 'combined/language-template.html'), 'utf8');
    const data = html.match(/<script type="application\/json" id="coverage-data">([^<]+)/);
    assert.ok(data, 'Missing Template lines report');
    const {directories: [lines]} = JSON.parse(data[1]);
    const report = JSON.parse(fs.readFileSync(path.join(site, 'templates/coverage-summary.json'), 'utf8'));
    assert.ok(report.status === 'collected' && positive(report.records), 'Missing template observations');
    for (const {covered, total} of [lines, report.lines]) {
        assert.ok(positive(covered) && positive(total) && covered <= total, 'Expected covered template lines');
    }

    for (const example of examples[theme]) {
        verifyExpressions(report, sources, example, attribution);
    }
    return {covered: lines.covered, total: lines.total, templates: templateSnapshot(report)};
}

module.exports = {verifyTemplates};
