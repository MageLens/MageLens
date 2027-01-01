// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const {browserIdentityFixture, isCoverageId, observeApplicationErrors, withPlaywrightCoverage} = require('@magelens/core/browser-suite/v1');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {withTemplateCoverage} = require('@magelens/magento-template-coverage/playwright');
const playwright = require('@playwright/test');
const {installPlaywrightAdminDependencies, observeAdminMenuNavigation} = require('../bin/browser-navigation.cjs');
const {captureHtml} = require('../bin/html-validation.cjs');
const {recordXmlBrowserEvidence} = require('../bin/xml-browser-evidence.cjs');
const {installUiBrowserObserver} = require('../bin/xml-ui-browser.cjs');
const {loadUiBrowserScope} = require('../bin/xml-ui-browser-scope.cjs');
const {newAttemptId, projectPath, startAttempt, finishAttempt, recordJavascript, playwrightSnapshot} = require('../bin/test-attempts.cjs');
const {sparseCounters} = require('../bin/javascript-attempts.cjs');
const {failureHtmlFilename, failureSnapshotDocument, failureSnapshotUnavailable} = require('../cypress/support/failure-html.cjs');
const {observeTestFailures} = require('./failure-snapshot-hooks.cjs');
const {publisherOptions, recordUiSnapshot} = require('./coverage-snapshots.cjs');

const snapshotTimeoutMs = 1200;

function playwrightSpecPath(testInfo) {
    return projectPath(testInfo.file, testInfo.config.rootDir);
}

function snapshotMetadata(testInfo, pageIndex, phase, reason) {
    let runId = 'run-unknown';
    try { runId = readJson(path.resolve(testInfo.config.rootDir, 'coverage/run.json')).id || runId; }
    catch { /* Keep the diagnostic useful when collection metadata is unavailable. */ }
    const titlePath = testInfo.titlePath;
    const spec = playwrightSpecPath(testInfo);
    return {
        runner: 'playwright', runId, spec, test: titlePath.join(' > '),
        testId: testInfo.testId, attempt: testInfo.retry + 1, worker: testInfo.workerIndex,
        parallel: testInfo.parallelIndex, page: pageIndex + 1, phase, reason,
        capturedAt: new Date().toISOString()
    };
}

function recordSnapshotNote(testInfo, message) {
    try { testInfo.annotations.push({type: 'failure-html-snapshot', description: String(message).slice(0, 500)}); }
    catch { /* Snapshot diagnostics must not replace the test result. */ }
}

function writeSnapshot(testInfo, index, metadata, html) {
    try {
        const name = failureHtmlFilename(`failure-page-${index + 1}`, {
            attempt: testInfo.retry + 1,
            runId: metadata.runId,
            workerId: `w${testInfo.workerIndex}-p${testInfo.parallelIndex}`
        });
        const output = testInfo.outputPath(name);
        fs.mkdirSync(path.dirname(output), {recursive: true});
        fs.writeFileSync(output, html, {encoding: 'utf8', flag: 'wx'});
        return true;
    } catch (error) {
        if (error.code === 'EEXIST') return true;
        recordSnapshotNote(testInfo, `Could not save the HTML snapshot (${error.code || 'write error'}).`);
        return false;
    }
}

async function collectFailureSnapshots(context, testInfo, phase, reason) {
    try {
        let openPages;
        try { openPages = context?.pages() ?? []; }
        catch (error) {
            const metadata = snapshotMetadata(testInfo, 0, phase, reason);
            return [{metadata, html: failureSnapshotUnavailable(metadata, error?.message || 'The browser context was unavailable.')}];
        }
        const pages = openPages.slice(0, 4);
        if (openPages.length > pages.length) recordSnapshotNote(testInfo, 'Only the first four open pages were captured.');
        const targets = pages.length ? pages : [null];
        const deadline = Date.now() + snapshotTimeoutMs;
        // Submit every DOM read before user cleanup can navigate or close pages.
        return await Promise.all(targets.map(async (page, index) => {
            let metadata;
            try {
                metadata = snapshotMetadata(testInfo, index, phase, reason);
                let html;
                if (!page || page.isClosed()) {
                    html = failureSnapshotUnavailable(metadata, 'No accessible application page remained at capture time.');
                } else {
                    let timer;
                    try {
                        const remaining = Math.max(0, deadline - Date.now());
                        if (!remaining) throw new Error('The bounded capture window expired.');
                        html = await Promise.race([
                            page.evaluate(failureSnapshotDocument, metadata),
                            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The page did not respond to snapshot capture in time.')), remaining); })
                        ]);
                    } catch (error) {
                        html = failureSnapshotUnavailable(metadata, error?.message || 'The application page could not be captured.');
                    } finally { clearTimeout(timer); }
                }
                return {metadata, html};
            } catch (error) {
                metadata ||= snapshotMetadata(testInfo, index, phase, reason);
                return {metadata, html: failureSnapshotUnavailable(metadata, error?.message || 'Snapshot capture was unavailable.')};
            }
        }));
    } catch (error) {
        recordSnapshotNote(testInfo, `Could not capture the HTML snapshot (${error?.code || 'capture error'}).`);
        try {
            const metadata = snapshotMetadata(testInfo, 0, phase, reason);
            return [{metadata, html: failureSnapshotUnavailable(metadata, error?.message || 'Snapshot capture failed.')}];
        } catch { /* The snapshot path must never replace the original test result. */ }
        return [];
    }
}

async function writeFailureSnapshots(testInfo, capture) {
    for (const [index, {metadata, html}] of (await capture).entries()) {
        writeSnapshot(testInfo, index, metadata, html);
    }
}

function withCoverage(base = playwright.test) {
    return withTemplateCoverage(base, {outputDir: 'coverage/raw/templates'}).extend({
        // Keep snapshot I/O outside the test body and user hooks' timeout slots.
        failureSnapshots: [async ({}, use, testInfo) => {
            let context;
            let pending;
            const capture = (phase, reason) => {
                pending ??= collectFailureSnapshots(context, testInfo, phase, reason);
            };
            const stopObserving = observeTestFailures(testInfo, capture);
            try { await use({capture, setContext: current => { context = current; }}); }
            finally {
                stopObserving();
                if (testInfo.status !== 'skipped' && testInfo.status !== testInfo.expectedStatus) {
                    capture('fixture-fallback', testInfo.error?.message || 'The test did not meet its expected status.');
                    await writeFailureSnapshots(testInfo, pending);
                }
            }
        }, {auto: 'all-hooks-included', timeout: snapshotTimeoutMs + 800}],
        recordXmlBrowserEvidence: async ({}, use) => { await use(recordXmlBrowserEvidence); },
        browserIdentity: browserIdentityFixture('magelens-browser'),
        applicationErrors: [async ({context, failureSnapshots}, use) => {
            failureSnapshots.setContext(context);
            await observeApplicationErrors(context, use, playwright.expect,
                error => failureSnapshots.capture('application-errors', error.message));
        }, {auto: true}],
        // Captures the HTML source of the page's current URL for the validation report; see docs/coverage.md#html-validation.
        mageLensValidateHtml: async ({}, use, testInfo) => {
            await use(async page => {
                // A capture problem must not fail the test that requested the audit.
                try {
                    const url = page.url();
                    const capture = {runner: 'playwright', url, spec: playwrightSpecPath(testInfo),
                        test: testInfo.titlePath.slice(1).join(' › ')};
                    try {
                        const response = await page.request.get(url, {headers: {accept: 'text/html'}, maxRedirects: 0, timeout: 60000});
                        captureHtml({...capture, status: response.status(), contentType: response.headers()['content-type'], html: await response.text()});
                    } catch (error) {
                        captureHtml({...capture, error: error.message.split('\n')[0]});
                    }
                } catch (error) {
                    console.error('HTML validation capture failed:', error.message);
                }
            });
        },
        // Each attempt, including a retry, has its own ID; see docs/coverage.md#test-attempts.
        coverageAttempt: [async ({}, use, testInfo) => {
            const id = newAttemptId();
            startAttempt({id, runner: 'playwright', spec: playwrightSpecPath(testInfo),
                test: testInfo.titlePath.slice(1), retry: testInfo.retry, project: testInfo.project.name, worker: testInfo.workerIndex});
            try { await use(id); }
            finally { finishAttempt({id, outcome: testInfo.status}); }
        }, {auto: true}],
        // Template records carry the attempt ID where the package keeps fixture metadata.
        templateCoverageOptions: async ({coverageAttempt}, use) => use({outputDir: 'coverage/raw/templates', metadata: {attempt: coverageAttempt}}),
        context: async ({context, baseURL, coverageAttempt, failureSnapshots}, use) => {
            failureSnapshots.setContext(context);
            const checkAdminDependencies = await installPlaywrightAdminDependencies(context);
            const uiCandidates = new Map();
            await withPlaywrightCoverage(context, baseURL, use, {
                attempt: coverageAttempt,
                output: playwrightSnapshot(coverageAttempt),
                async initialize(run) {
                    const scope = JSON.stringify(loadUiBrowserScope(run.id));
                    const menuBinding = '__magelensMenu' + randomUUID().replaceAll('-', '');
                    await context.exposeBinding(menuBinding, (_source, evidence) => { recordXmlBrowserEvidence(evidence); });
                    await context.addInitScript({content: `(() => {
                        const validId = ${isCoverageId};
                        (${installUiBrowserObserver})(JSON.parse(${JSON.stringify(scope)}), window, validId);
                        if (window === window.top && location.origin === ${JSON.stringify(new URL(baseURL).origin)}) {
                            (${observeAdminMenuNavigation})(window, () => '${menuBinding}', window.${menuBinding}, validId);
                        }
                    })();`});
                },
                publisherOptions,
                receive: (snapshots, payload) => recordUiSnapshot(snapshots, uiCandidates, payload),
                beforeMerge() {
                    for (const entry of uiCandidates.values()) recordXmlBrowserEvidence({...entry, candidate: true});
                },
                onCollected(coverage) {
                    checkAdminDependencies();
                    recordJavascript({id: coverageAttempt, counters: sparseCounters(coverage.toJSON())});
                },
                onError: error => failureSnapshots.capture('fixture-teardown', error?.message || 'A browser fixture failed during cleanup.')
            });
        }
    });
}

const test = withCoverage();
module.exports = {withCoverage, test, expect: playwright.expect};
