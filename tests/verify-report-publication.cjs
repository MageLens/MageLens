// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');

const bundledBlog = process.argv[2] === 'bundled-blog';
const output = fs.readFileSync('.runtime/coverage-run.log', 'utf8');
const links = [...output.matchAll(/^Open the combined coverage report: (https?:\/\/\S+)$/gm)];
assert.equal(links.length, 1, 'Expected exactly one successful report URL');
const index = new URL(links[0][1]);
const base = new URL('./', index);
assert.equal(fs.readlinkSync('src/pub/media/coverage'), '../../../coverage/.site');

function request(url) {
    return new Promise((resolve, reject) => {
        const client = url.protocol === 'https:' ? https : http;
        const req = client.get(url, {rejectUnauthorized: false}, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => resolve({status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)}));
        });
        req.setTimeout(30000, () => req.destroy(new Error(`Timed out fetching ${url}`)));
        req.on('error', reject);
    });
}

const verified = new Set();
async function verify(file) {
    if (verified.has(file)) return;
    const url = new URL(file.split('/').map(encodeURIComponent).join('/'), base);
    const response = await request(url);
    assert.equal(response.status, 200, `Cannot open ${url}`);
    assert.match(response.headers['cache-control'], /no-store/, `Stale caching allowed: ${url}`);
    assert.deepEqual(response.body, fs.readFileSync(path.join('coverage', file)), `Published content differs: ${url}`);
    verified.add(file);
    return response.body.toString('utf8');
}

async function verifyPage(file) {
    const html = await verify(file);
    if (!html) return;
    for (const match of html.matchAll(/(?:href|src)=["']([^"']+)["']/g)) {
        const url = new URL(match[1].replaceAll('&amp;', '&'), new URL(file, base));
        if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) continue;
        const relative = decodeURIComponent(url.pathname.slice(base.pathname.length));
        if (!relative || relative.endsWith('/')) continue;
        // HTML links are checked through the entry point and one nested page per report.
        if (/\.html$/.test(relative)) continue;
        await verify(relative);
    }
}

async function main() {
    await verifyPage('index.html');
    await verifyPage('combined/index.html');
    await verifyPage('combined/source-1.html');
    await verifyPage('tests/attempt-1.html');
    for (const type of ['php', 'js', 'templates', 'xml']) {
        await verifyPage(`${type}/index.html`);
        const entries = fs.readdirSync(`coverage/${type}`, {recursive: true});
        const nested = entries.find(file => file.endsWith('.html') && file !== 'index.html' && !file.endsWith('/index.html'));
        assert.ok(nested, `Missing nested ${type} report`);
        await verifyPage(`${type}/${nested}`);
        for (const file of [`${type}/index.html`, `${type}/${nested}`]) {
            const title = fs.readFileSync(path.join('coverage', file), 'utf8');
            const href = title.match(/<a href="([^"]+)">Coverage report<\/a>/)?.[1];
            assert.ok(href, `Missing overview link in ${file}`);
            assert.equal(new URL(href, new URL(file, base)).href, new URL('index.html#by-language', base).href);
        }
    }
    if (!bundledBlog) {
        await verifyPage('html-validation/index.html');
        await verify('html-validation/results.json');
    }
    for (const file of ['summary.json', 'php/clover.xml', 'js/coverage-final.json', 'templates/coverage-summary.json']) await verify(file);
    // The default coverage run writes no database; the E2E coverage run asks for it with --include-machine-report.
    for (const file of ['report.sqlite', 'schema.sql']) {
        if (bundledBlog) assert.equal(fs.existsSync(path.join('coverage', file)), false, `${file} without --include-machine-report`);
        else await verify(file);
    }
    const run = readJson('coverage/run.json').id;
    const raw = path.posix.join('raw/php', run);
    const record = fs.readdirSync(path.join('coverage', raw)).find(file => file.endsWith('.json'));
    assert.ok(record, 'Expected a raw HTTP request record');
    for (const file of [path.posix.join(raw, record), 'php/coverage-summary.json', 'attribution/index.json', 'project-fixtures.json', 'run.json']) {
        assert.ok(fs.statSync(path.join('coverage', file)).isFile(), `Missing private test input: ${file}`);
        assert.equal((await request(new URL(file, base))).status, 404, 'Private report input is available over HTTP');
    }
    assert.equal((await request(new URL('obsolete-publication.txt', base))).status, 404, 'Obsolete report content remains public');
    console.log(`Verified ${verified.size} published report pages, assets and exports through ${index}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
