// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {merge} = require(projectFile('bin/report-xml.cjs'));
const [mode, input, sourceRoot = 'src'] = process.argv.slice(2);
const data = readJson(input);
const manifest = {id: 'layout-cache-proof', run: 'layout-cache-proof', files: data.files, layoutSources: data.layoutSources};
const sources = Object.fromEntries(data.files.map(file => [file.path, fs.readFileSync(path.join(sourceRoot, file.path))]));
const {files, layoutSources, ...evidence} = data;
const report = merge(manifest, [{...evidence, manifest: manifest.id, run: manifest.run, request: 'layout-cache-proof', readHook: true}], sources);
assert.equal(report.files.length, 3, 'Retain complete original fixture inventory');
for (const file of data.files) {
    assert.equal(report.files.find(item => item.path === file.path).declarations.length, file.declarations.length);
}
const fixture = report.files.find(file => file.path.endsWith('/coverageprobe_packagemutation_native.xml'));
const target = fixture.declarations.filter(item => ['block', 'template', 'argument'].includes(item.layout.kind));
assert.equal(target.length, 4);
for (const item of target) {
    if (mode === 'cold') assert.equal(item.state, 'covered', item.node);
    else {
        assert.equal(item.hits, 0, item.node);
        assert.equal(item.state, 'unmeasured', item.node);
        assert.match(item.reason, /cache|confirmed trace/, item.node);
    }
}
const unvisited = report.files.find(file => file.path.endsWith('/coverageprobe_packagemutation_unused.xml'));
for (const item of unvisited.declarations.filter(item => item.supported)) {
    assert.equal(item.state, 'uncovered', item.node);
    assert.equal(item.reason, null, item.node);
}
const components = report.files.find(file => file.path.endsWith('/coverageprobe_component_index.xml'));
const rules = components.declarations.filter(item => item.layout.kind === 'visibility');
assert.equal(rules.length, 7);
assert.equal(rules.every(item => item.hits > 0), mode === 'cold', 'Cold decisions must retain original rule coverage');
if (mode !== 'cold') assert.ok(rules.every(item => item.hits === 0), 'Warm cache cannot infer original rule coverage');
if (mode !== 'cold') assert.ok(report.layout.limitations.length, 'Cache bypass lacks an explicit report limitation');
assert.throws(() => merge({...manifest, run: 'stale'}, [{...evidence, manifest: manifest.id, run: manifest.run, request: 'layout-cache-proof', readHook: true}], sources), /Stale XML request/);
console.log(`Verified native ${mode} cache evidence through report validation and complete zero-hit inventory.`);
