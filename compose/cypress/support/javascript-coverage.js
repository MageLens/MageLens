// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {installCypressCoverage} = require('@magelens/core/browser-suite/v1/browser');
const {sparseCounters} = require('../../bin/javascript-attempts.cjs');
const {currentAttempt} = require('./attempt');

installCypressCoverage({
    attempt: currentAttempt,
    onSnapshot(id, snapshot) {
        cy.task('mageLensAttemptJavascript', {id, counters: sparseCounters(snapshot)}, {log: false});
    }
});
