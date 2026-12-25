// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {templateSnapshot} = require('../ci/report-equivalence.cjs');

const features = [
    {
        directory: 'Magento_Wishlist/templates',
        journey: 'lets a shopper remove one saved product and keep the other for later',
        luma: [['foreach', 'data-bind', 'foreach: wishlist().items'], ['text', 'data-bind', 'text: product_name']],
        hyva: [
            ['x-for', 'alpine:for', 'x-for="product in wishlistItems"'],
            ['@click.prevent', 'alpine:on', '@click.prevent="removeFromWishlist"']
        ]
    },
    {
        directory: 'Magento_Catalog/templates/product/compare',
        journey: 'lets a guest reconsider a removal before clearing their comparison list',
        luma: [['foreach', 'data-bind', 'foreach: compareProducts().items'], ['html', 'data-bind', 'html: name']],
        hyva: [
            ['x-for', 'alpine:for', 'x-for="product in compareItems"'],
            ['@click.prevent', 'alpine:on', '@click.prevent="removeFromCompare"'],
            ['@click.prevent', 'alpine:on', '@click.prevent="clearCompare"']
        ]
    }
];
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
    const {directories: [lines], files} = JSON.parse(data[1]);
    const report = JSON.parse(fs.readFileSync(path.join(site, 'templates/coverage-summary.json'), 'utf8'));
    assert.ok(report.status === 'collected' && positive(report.records), 'Missing template observations');
    for (const {covered, total} of [lines, report.lines]) {
        assert.ok(positive(covered) && positive(total) && covered <= total, 'Expected covered template lines');
    }

    for (const feature of features) {
        const root = `app/design/frontend/Shopping/${theme}/${feature.directory}/`;
        verifyExpressions(report, sources, {
            file: root + 'sidebar.phtml', journey: feature.journey, statements: feature[theme]
        }, attribution);
        const inventory = files.filter(file => file.path.startsWith(root));
        assert.deepEqual(inventory.map(file => file.path).sort(),
            report.templates.filter(entry => entry.path.startsWith(root)).map(entry => entry.path).sort(),
            'Incomplete template line inventory for ' + root);
        for (const file of inventory) {
            assert.ok(Number.isSafeInteger(file.total) && Number.isSafeInteger(file.covered) &&
                file.covered >= 0 && file.covered <= file.total, 'Invalid template lines for ' + file.path);
        }
        const total = inventory.reduce((sum, file) => sum + file.total, 0);
        const covered = inventory.reduce((sum, file) => sum + file.covered, 0);
        assert.ok(positive(total) && positive(covered) && covered <= total, 'Missing template lines for ' + root);
        console.log(`${root} ${covered}/${total} template lines (${(100 * covered / total).toFixed(2)}%)`);
        assert.ok(covered * 100 >= 40 * total, 'Expected at least 40% template line coverage for ' + root);
    }
    return {covered: lines.covered, total: lines.total, templates: templateSnapshot(report)};
}

module.exports = {verifyTemplates};
