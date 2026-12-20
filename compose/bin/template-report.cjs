// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');

const inventoryNote = 'Template inventory only. No observation records were collected.';
const empty = {total: 0, covered: 0, uncovered: 0, percent: null};

// The collector supplies the full baseline even when no records arrived. Keep
// its unit locations and counters, but only count them in a collected run.
function templateReport(report) {
    assert.ok(Number.isSafeInteger(report.records) && report.records >= 0, 'Invalid template observation count');
    const status = report.records > 0 ? 'collected' : 'inventory_only';
    if (report.status !== undefined) {
        assert.equal(report.status, status, 'Inconsistent template collection status');
        return report;
    }
    if (status === 'collected') return {...report, status};

    // Older reports and the collector's merge() result still include inventory
    // in the denominators. Retain the counts for database validation.
    const inventory = {
        'dom-presence': report.summary.eligible, 'executable-lines': report.lines.total,
        statements: report.statements.total, functions: report.functions.total, branches: report.branches.total
    };
    for (const metric of [report.summary, report.lines, report.statements, report.functions, report.branches]) {
        assert.equal(metric.covered, 0, 'Template coverage without observation records');
    }
    const templates = report.templates.map(entry => ({
        ...entry, lineSummary: empty, statementSummary: empty, functionSummary: empty, branchSummary: empty
    }));
    return {...report, status, inventory, templates,
        lines: empty, statements: empty, functions: empty, branches: empty,
        summary: {...report.summary, eligible: 0, uncovered: 0, percent: null}};
}

module.exports = {templateReport, inventoryNote};
