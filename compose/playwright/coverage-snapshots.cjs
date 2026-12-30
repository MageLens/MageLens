// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {recordCoverageSnapshot} = require('@magelens/core/browser-suite/v1');
const publisherOptions = {incremental: true, observer: '__mageLensUiEffects'};

function recordUiSnapshot(snapshots, uiCandidates, payload) {
    recordCoverageSnapshot(snapshots, payload, entry => uiCandidates.set(JSON.stringify(entry), entry));
}

module.exports = {publisherOptions, recordUiSnapshot};
