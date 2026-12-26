// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {playwrightResults} = require('@magelens/core/browser-suite/v1');

class CoverageReporter {
    onBegin(_config, suite) {
        this.tests = suite.allTests();
        // Playwright has applied project and title filters, but no test has run yet.
        if (process.env.MAGELENS_PLAYWRIGHT_GREP === '1') {
            const {id: run} = JSON.parse(fs.readFileSync('coverage/run.json'));
            const specs = [...new Set(suite.suites.flatMap(project => project.suites.map(file => file.location.file)))];
            fs.writeFileSync('coverage/playwright-selection.json', JSON.stringify({runner: 'playwright', run, specs}));
        }
    }
    onEnd(result) {
        const run = JSON.parse(fs.readFileSync('coverage/run.json'));
        const report = playwrightResults(run.id, result.status, this.tests || [], {annotation: 'magelens-browser', useOutcome: true});
        fs.writeFileSync('coverage/playwright-results.json', JSON.stringify(report, null, 2));
    }
}
module.exports = CoverageReporter;
