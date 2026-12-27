// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {chromium} = require('@playwright/test');
const {warmupPlaywright, suitePassed} = require('@magelens/core/browser-suite/v1');
const {installPlaywrightAdminDependencies} = require('./browser-navigation.cjs');
const {playwrightSelection, readSelection, expectedSpecs} = require('@magelens/core/coverage-command/v1');
const {selectionOptions} = require('./project.cjs');

async function main() {
    if (process.argv.includes('--warmup')) {
        const report = await warmupPlaywright({
            chromium, baseURL: process.env.PLAYWRIGHT_BASE_URL || process.env.CYPRESS_BASE_URL,
            projectFixtures: JSON.parse(fs.readFileSync('coverage/project-fixtures.json')),
            async initialize(context) {
                const checkAdminDependencies = await installPlaywrightAdminDependencies(context);
                await require('@magelens/magento-template-coverage/playwright').installTemplateRuntime(context);
                return checkAdminDependencies;
            }
        });
        fs.writeFileSync('coverage/warmup-results.json', JSON.stringify(report));
        return;
    }
    const run = JSON.parse(fs.readFileSync('coverage/run.json'));
    const index = process.argv.indexOf('--selection');
    const selection = index === -1 ? await playwrightSelection() : readSelection(process.argv[index + 1], 'playwright');
    const result = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--config=playwright.config.cjs'], {
        stdio: 'inherit',
        env: {...process.env, MAGELENS_PLAYWRIGHT_GREP: selection.grepSpecs ? '1' : '0',
            SAMPLE_PLAYWRIGHT_ADAPTER: path.resolve('playwright/support.cjs')}
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Playwright failed. Inspect coverage/playwright-results.json and coverage/playwright-artifacts.');
    const tests = JSON.parse(fs.readFileSync('coverage/playwright-results.json'));
    if (tests.run !== run.id || !suitePassed(tests, expectedSpecs(selection, selectionOptions(selection, run.id)), {allowSkipped: true})) {
        throw new Error('The full Playwright suite did not pass.');
    }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
