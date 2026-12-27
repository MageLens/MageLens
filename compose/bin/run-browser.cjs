// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const cypress = require('cypress');
require('@magelens/core/browser-runner').verifyInstalled();
const {cypressSpecFiles, noSpecsMessage, readSpecSelection} = require('./project.cjs');
const {cypressWarmupOptions, cypressResults, suitePassed} = require('@magelens/core/browser-suite/v1');
const warmup = process.argv.includes('--warmup');
const run = JSON.parse(fs.readFileSync('coverage/run.json'));
const projectFixtures = JSON.parse(fs.readFileSync('coverage/project-fixtures.json'));
const selectionIndex = process.argv.indexOf('--selection');
const expectedSpecs = warmup ? ['cypress/warmup/storefront.cy.js'] :
    selectionIndex === -1 ? cypressSpecFiles() : readSpecSelection(process.argv[selectionIndex + 1], 'cypress');
if (!expectedSpecs.length) throw new Error(noSpecsMessage('cypress'));
// Regular runs use the configured patterns to keep large spec lists out of the command line.
const options = warmup ? cypressWarmupOptions({
    projectFixtures, specPattern: expectedSpecs, supportFile: 'cypress/support/warmup.js',
    screenshotsFolder: 'coverage/warmup-screenshots'
}) : {expose: {warmup: false, coverageRun: run.id, projectFixtures}};
const resultsFile = warmup ? 'coverage/warmup-results.json' : 'coverage/cypress-results.json';
// Fast mode leaves out the Runner UI; Debug keeps it for watching and debugging tests.
cypress.run({browser: 'chrome-for-testing', headed: true, runnerUi: run.mode?.magelens !== 'fast', ...options}).then(results => {
    const report = cypressResults(run.id, results);
    fs.writeFileSync(resultsFile, JSON.stringify(report, null, 2));
    if (!suitePassed(report, expectedSpecs, {allowSkipped: !warmup, allowPending: !warmup})) {
        throw new Error(warmup
            ? 'Browser warm-up did not pass. Inspect coverage/warmup-results.json, coverage/warmup-diagnostics.json and coverage/warmup-screenshots.'
            : 'The full Cypress suite did not pass. Inspect coverage/cypress-results.json and cypress/screenshots.');
    }
}).catch(error => { console.error(error); process.exitCode = 1; });
