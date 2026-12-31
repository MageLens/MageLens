// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Run inside the Playwright runner with node tests/warmup-playwright.cjs.
const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const execute = promisify(require('node:child_process').execFile);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-warmup-'));
const requests = [];
let fail = false;
const server = http.createServer((request, response) => {
    requests.push({url: request.url, cookie: request.headers.cookie});
    response.writeHead(200, {'content-type': 'text/html'});
    response.end(`<script>
        window.__coverage__ = {warmupOnly: {s: {0: 1}}};
        if (!document.adoptedStyleSheets.some(sheet => sheet.cssRules[0]?.cssText.includes('navigation: none')))
            throw new Error('Page transitions are still enabled');
        ${fail ? "throw new Error('broken application');" : ''}
    </script><style>@view-transition { navigation: auto; }</style>`);
});

async function main() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    fs.mkdirSync(path.join(root, 'coverage'));
    fs.writeFileSync(path.join(root, 'coverage/project-fixtures.json'), JSON.stringify({shop: {warmupPaths: ['/item']}}));
    const warmup = () => execute(process.execPath, [projectFile('bin/run-playwright.cjs'), '--warmup'], {
        cwd: root, timeout: 30000, env: {...process.env, PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.address().port}`}
    });
    await warmup();
    const results = path.join(root, 'coverage/warmup-results.json');
    const report = readJson(results);
    assert.equal(report.status, 'passed');
    assert.equal(report.browser.name, 'chrome');
    assert.equal(report.browser.version, process.env.CHROME_VERSION);
    assert.ok(requests.some(entry => entry.url === '/item'));
    fs.unlinkSync(results);
    fail = true;
    await assert.rejects(warmup(), /Uncaught warm-up application errors: broken application/);
    assert.ok(requests.every(entry => !entry.cookie));
    assert.deepEqual(fs.readdirSync(root), ['coverage']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'coverage')), ['project-fixtures.json']);
    console.log('Playwright warm-up leaves no coverage and fails on uncaught application errors.');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    server.close();
    fs.rmSync(root, {recursive: true, force: true});
});
