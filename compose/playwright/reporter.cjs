// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {playwrightResults} = require('@magelens/core/browser-suite/v1');

class CoverageReporter {
    onBegin(_config, suite) { this.tests = suite.allTests(); }
    onEnd(result) {
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        const report = playwrightResults(run.id, result.status, this.tests || [], {annotation: 'magelens-browser', useOutcome: true});
        fs.writeFileSync('coverage/playwright-results.json', JSON.stringify(report, null, 2));
    }
}
module.exports = CoverageReporter;
