// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Playwright serializes this function into each document, including child frames.
function installCoveragePublisher(binding, win = window) {
    const id = win.crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
    let files = new Map();
    let sequence = 0;
    let periodic = false;

    async function publish() {
        const coverage = Object.create(null);
        const current = new Map();
        const pending = [];
        for (const [path, file] of Object.entries(win.__coverage__ || {})) {
            const {statementMap, fnMap, branchMap, hash, s, f, b, bT} = file;
            let entry = files.get(path);
            // A re-instrumented script must deliver its own maps for the report's stale-source check.
            if (entry?.file !== file || entry.hash !== hash || entry.statementMap !== statementMap
                || entry.fnMap !== fnMap || entry.branchMap !== branchMap) {
                entry = {file, hash, statementMap, fnMap, branchMap, acknowledged: false};
            }
            current.set(path, entry);
            if (!entry.acknowledged) pending.push(entry);
            coverage[path] = entry.acknowledged ? {s, f, b, bT} : file;
        }
        files = current;
        // A single string avoids Playwright serializing every Istanbul location as a binding argument.
        await win[binding](JSON.stringify({id, sequence: ++sequence, coverage, ui: win.__mageLensUiEffects?.snapshot() ?? []}));
        for (const entry of pending) entry.acknowledged = true;
    }

    win.setInterval(async () => {
        if (periodic) return;
        periodic = true;
        try { await publish(); }
        catch { /* A navigating document can lose its binding. Unacknowledged maps will be sent again. */ }
        finally { periodic = false; }
    }, 250);
    // Neither final capture can wait for a periodic transfer before reading the current counters.
    win.addEventListener('pagehide', () => publish().catch(() => {}));
    win[binding + '_flush'] = publish;
}

function recordCoverageSnapshot(snapshots, uiCandidates, payload) {
    const {id, sequence, coverage, ui} = JSON.parse(payload);
    for (const entry of ui) uiCandidates.set(JSON.stringify(entry), entry);
    const previous = snapshots.get(id);
    if (previous && previous.sequence >= sequence) return;
    for (const [path, data] of Object.entries(coverage)) {
        if (Object.hasOwn(data, 'statementMap')) continue;
        const original = previous?.coverage[path];
        if (!original) throw new Error('Missing Playwright coverage maps for ' + path);
        // Counters are cumulative within one document. Only separate documents are added together.
        coverage[path] = {...original, ...data};
    }
    snapshots.set(id, {sequence, coverage});
}

module.exports = {installCoveragePublisher, recordCoverageSnapshot};
