// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson: read} = require('@magelens/core/shared-coverage/v1/data');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const [scenario, directory] = process.argv.slice(2);
const run = read('coverage/run.json');
const manifest = read('coverage/xml-manifest.json');
const heading = manifest.files.flatMap(file => file.declarations).find(item => item.family === 'config'
    && item.path === 'application_blog/display/heading' && item.declaredScope.type === 'default');
const baseline = directory + '/control.json';
const inventory = {sources: run.sources, scope: read('coverage/collector.json').scope,
    xml: manifest.files.map(file => [file.path, file.sourceHash])};
const raw = 'coverage/raw/php/' + run.id;
const records = fs.readdirSync(raw).filter(file => file.endsWith('.json')).map(file => {
    assert.ok(fs.statSync(raw + '/' + file.replace(/\.json$/, '.pcov')).size);
    return read(raw + '/' + file);
});
assert.equal(records.length, 3);
assert.equal(records.filter(record => record.commandId).length, 1);
const hits = records.flatMap(record => record.xml.events).filter(event => event.id === heading.id);
const xmlOwned = ['control', 'source', 'revealed'].includes(scenario);
assert.equal(hits.length > 0, xmlOwned);
if (!xmlOwned) assert.ok(records.some(record =>
    record.xml.externalReads?.some(entry => entry.path === heading.path && entry.scope.type === 'default')));
const control = scenario === 'control' ? null : read(baseline);
if (control) assert.ok(isDeepStrictEqual(inventory, control.inventory), 'Source inventory differs from the stable control');
if (scenario !== 'locked' && scenario !== 'source') {
    const php = read('coverage/php/coverage-summary.json');
    assert.equal(php.run, run.id);
    assert.equal(php.requests.length, 2);
    assert.equal(php.commands.length, 1);
    const lines = read('coverage/php/line-coverage.json');
    assert.ok(Object.entries(lines).some(([file, hits]) =>
        file.endsWith('/Controller/Index/Configuration.php') && Object.values(hits).includes(1)));
    if (control) assert.ok(isDeepStrictEqual(lines, control.lines), 'PHP hits differ from the stable control');
    else fs.writeFileSync(baseline, JSON.stringify({inventory, lines}));
    const report = read('coverage/xml/coverage.json');
    assert.equal(report.run, run.id);
    assert.equal(report.complete, true);
    const file = report.files.find(file => file.declarations.some(item => item.id === heading.id));
    const item = file.declarations.find(entry => entry.id === heading.id);
    if (scenario === 'revealed') {
        assert.equal(item.effectiveAtStart, false);
        assert.equal(item.effective, true);
        assert.equal(item.state, 'covered');
        const html = fs.readFileSync('coverage/xml/' + file.path + '.html', 'utf8');
        assert.match(html, /Initially overridden or shadowed\. Observed as the XML source during collection\./);
    }
    assert.equal(item.hits, hits.reduce((sum, event) => sum + event.hits, 0));
}
