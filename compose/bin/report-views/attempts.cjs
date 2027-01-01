// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {render} = require('@magelens/core/shared-coverage/v1');
const {metricCell} = require('./collectors.cjs');
const {writeTree} = require('../combined-report/index.cjs');
const {attemptFile} = require('../combined-report/data.cjs');

function collect(run, directory) {
    const indexFile = path.join(directory, 'attribution', 'index.json');
    if (!fs.existsSync(indexFile)) return null;
    const {readJson: read} = require('@magelens/core/shared-coverage/v1/data');
    const {run: current, attempts, schemaVersion} = read(indexFile);
    assert.equal(schemaVersion, 1, 'Unsupported test attribution schema');
    assert.equal(current, run.id, 'Test attribution belongs to another run');
    const byAttempt = new Map(attempts.map((attempt, index) => [String(index), {
        label: attempt.test.join(' › '), note: [attempt.runner, attempt.spec, attempt.project, `Attempt ${attempt.retry + 1}`].filter(Boolean).join(' · '),
        outcome: attempt.outcome || 'Incomplete', target: `tests/attempt-${index + 1}.html`, files: new Map()
    }]));
    const shared = {label: 'Shared or unattributed activity', note: '', outcome: '—', target: 'tests/unattributed.html', files: new Map()};
    byAttempt.set('unattributed', shared);
    for (const collector of ['php', 'javascript', 'templates', 'xml']) {
        const data = read(path.join(directory, 'attribution', collector + '.json'));
        assert.equal(data.schemaVersion, 1);
        assert.equal(data.run, run.id, `${collector} attribution belongs to another run`);
        for (const [file, units] of Object.entries(data.files)) {
            for (const [unit, owners] of Object.entries(units)) {
                for (const [id, hits] of Object.entries(owners)) {
                    const attempt = byAttempt.get(id);
                    assert.ok(attempt && hits > 0, `Invalid ${collector} test attribution`);
                    const observed = attempt.files.get(file) ?? {};
                    (observed[collector] ??= {})[unit] = hits;
                    attempt.files.set(file, observed);
                }
            }
        }
    }
    if (!shared.files.size) byAttempt.delete('unattributed');
    return [...byAttempt.values()];
}

function writeAttemptPages(run, directory, sources, readSource) {
    const attempts = collect(run, directory);
    if (!attempts) return render('overview', {intro: 'No per-test attribution was collected for this run.'});
    const inventory = new Map(sources.map(file => [file.path, file]));
    const rows = attempts.map(attempt => {
        const files = [...attempt.files].filter(([file]) => inventory.has(file)).sort(([a], [b]) => a.localeCompare(b))
            .map(([file, hits]) => attemptFile(inventory.get(file), hits));
        const tree = writeTree(files, readSource, {directory, target: attempt.target, title: attempt.label, mode: 'test', label: 'Coverage by test',
            intro: attempt.note, notes: [attempt.outcome !== '—' ? `Outcome: ${attempt.outcome}` : '',
                ...(!files.length ? ['No covered units were attributed to this attempt.'] : [])].filter(Boolean)});
        return {heading: {label: attempt.label, href: attempt.target, note: attempt.note},
            cells: [{text: attempt.outcome}, {text: files.length}, metricCell(tree.directories.get(''))]};
    });
    return render('table', {headings: [{label: 'Test', className: 'name'}, {label: 'Outcome'},
        {label: 'Files'}, {label: 'Line coverage', span: 3}], rows});
}

module.exports = {writeAttemptPages};
