// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {render, writePage} = require('@magelens/core/shared-coverage/v1');
const {headings} = require('./collectors.cjs');

const collectors = {php: 'PHP lines', javascript: 'JavaScript counters', templates: 'Template counters', xml: 'XML declaration units'};

function collect(run, directory) {
    const indexFile = path.join(directory, 'attribution', 'index.json');
    if (!fs.existsSync(indexFile)) return null;
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    const {run: current, attempts, schemaVersion} = read(indexFile);
    assert.equal(schemaVersion, 1, 'Unsupported test attribution schema');
    assert.equal(current, run.id, 'Test attribution belongs to another run');
    const byAttempt = new Map(attempts.map((attempt, index) => [String(index), {
        label: attempt.test.join(' › '), note: [attempt.runner, attempt.spec, attempt.project, `Attempt ${attempt.retry + 1}`].filter(Boolean).join(' · '),
        outcome: attempt.outcome || 'Incomplete', target: `tests/attempt-${index + 1}.html`, files: new Map()
    }]));
    const shared = {label: 'Shared or unattributed activity', note: '', outcome: '—', target: 'tests/unattributed.html', files: new Map()};
    byAttempt.set('unattributed', shared);
    for (const collector of Object.keys(collectors)) {
        const data = read(path.join(directory, 'attribution', collector + '.json'));
        assert.equal(data.schemaVersion, 1);
        assert.equal(data.run, run.id, `${collector} attribution belongs to another run`);
        for (const [file, units] of Object.entries(data.files)) {
            for (const owners of Object.values(units)) {
                for (const [id, hits] of Object.entries(owners)) {
                    const attempt = byAttempt.get(id);
                    assert.ok(attempt && hits > 0, `Invalid ${collector} test attribution`);
                    const counts = attempt.files.get(file) || {};
                    counts[collector] = (counts[collector] || 0) + 1;
                    attempt.files.set(file, counts);
                }
            }
        }
    }
    if (!shared.files.size) byAttempt.delete('unattributed');
    return [...byAttempt.values()];
}

function writeAttemptPages(run, directory, sources) {
    const attempts = collect(run, directory);
    if (!attempts) return render('overview', {intro: 'No per-test attribution was collected for this run.'});
    const units = Object.keys(collectors);
    const fileHeadings = headings(['File', ...Object.values(collectors)]);
    const counts = totals => units.map(unit => ({text: totals[unit] || 0}));
    const rows = attempts.map(attempt => {
        const totals = {};
        const files = [...attempt.files].sort(([a], [b]) => a.localeCompare(b)).map(([file, hits]) => {
            for (const [unit, count] of Object.entries(hits)) totals[unit] = (totals[unit] || 0) + count;
            const source = sources.get(file);
            const href = source ? '../combined/' + source.href : '';
            return {heading: {label: file, href}, cells: counts(hits)};
        });
        writePage(directory, attempt.target, {
            title: attempt.label,
            breadcrumbs: [{href: '../index.html#by-test', label: 'Coverage by test'}],
            body: render('overview', {intro: attempt.note, notes: [`Outcome: ${attempt.outcome}`,
                files.length ? 'File links open source coverage for the full run.' : 'No covered units were attributed to this attempt.']}) +
                (files.length ? render('table', {headings: fileHeadings, rows: files}) : '')
        });
        return {heading: {label: attempt.label, href: attempt.target, note: attempt.note},
            cells: [{text: attempt.outcome}, {text: files.length}, ...counts(totals)]};
    });
    return render('overview', {intro: 'Counts show distinct covered units attributed to each test attempt. The same unit can be reached by several attempts.'}) +
        render('table', {headings: headings(['Test', 'Outcome', 'Files', ...Object.values(collectors)]), rows});
}

module.exports = {writeAttemptPages};
