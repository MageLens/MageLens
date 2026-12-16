// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('@playwright/test');
const {createManifest, instrument, merge, readRecords} = require('@magelens/magento-template-coverage');
const {registerTemplateCoverage} = require('@magelens/magento-template-coverage/playwright');

async function verify(browser, temp) {
    const pinned = /^CHROME_VERSION: "([^"]+)"$/m.exec(fs.readFileSync('dependencies.yaml', 'utf8'))[1];
    assert.equal(browser.version(), pinned);
    const ui = fs.existsSync('src/vendor/mage-os/module-ui') ? 'mage-os' : 'magento';
    const root = `vendor/${ui}/module-ui/view/base/web`;
    const file = 'templates/block-loader.html';
    const source = path.join(temp, 'source');
    const copy = path.join(temp, 'copy');
    fs.mkdirSync(path.join(source, root, 'templates'), {recursive: true});
    fs.copyFileSync(path.join('src', root, file), path.join(source, root, file));
    const manifest = createManifest({source, roots: [root]});
    instrument({source, manifest, mappings: {[root]: copy}});

    const context = await browser.newContext();
    const outputDir = path.join(temp, 'hits');
    const coverage = await registerTemplateCoverage(context, {outputDir});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const assets = {
        '/require.js': 'lib/web/requirejs/require.js',
        '/text.js': 'lib/web/requirejs/text.js',
        '/jquery.js': 'lib/web/jquery.js',
        '/underscore.js': 'lib/web/underscore.js',
        '/ko.js': 'lib/web/knockoutjs/knockout.js',
        '/mage/template.js': 'lib/web/mage/template.js',
        '/Magento_Ui/js/block-loader.js': root + '/js/block-loader.js',
        '/Magento_Ui/js/lib/knockout/template/loader.js': root + '/js/lib/knockout/template/loader.js'
    };
    await page.route('**/*', route => {
        const url = new URL(route.request().url()).pathname;
        if (url === '/') return route.fulfill({contentType: 'text/html', body:
            '<section data-bind="blockLoader: busy"><input><select></select><input disabled></section><script src="/require.js"></script>'});
        if (url === '/ui/template/block-loader.html') return route.fulfill({path: path.join(copy, file)});
        if (assets[url]) return route.fulfill({path: path.join('src', assets[url])});
        return route.abort();
    });
    await page.goto('https://block-loader.test/');
    await page.evaluate(() => new Promise((resolve, reject) => {
        require(['ko', 'Magento_Ui/js/block-loader', 'Magento_Ui/js/lib/knockout/template/loader'], (ko, init, loader) => {
            init('data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=');
            // Wait for the same RequireJS text dependency used by block-loader.
            loader.loadTemplate('ui/block-loader').done(() => {
                window.busy = ko.observable(true);
                ko.applyBindings({busy: window.busy});
                resolve();
            }).fail(reject);
        }, reject);
    }));
    const state = () => page.locator('section').evaluate(element => ({
        masks: element.querySelectorAll('.loading-mask').length,
        loading: element.classList.contains('_block-content-loading'),
        disabled: [...element.querySelectorAll('input, select')].map(control => control.disabled)
    }));
    assert.deepEqual(await state(), {masks: 1, loading: true, disabled: [true, true, true]});
    await page.evaluate(() => { window.busy(false); });
    assert.deepEqual(await state(), {masks: 0, loading: false, disabled: [false, false, true]});
    assert.deepEqual(errors, []);
    await coverage.stop();
    const [template] = merge(manifest, readRecords(outputDir)).templates;
    assert.equal(template.status, 'observed');
    assert.equal(template.statements.length, 1);
    assert.ok(template.statements[0].hits > 0, 'Loader image interpolation must execute');
    console.log(`Verified ${ui} block-loader lifecycle and template coverage in Chrome for Testing ${browser.version()}.`);
}

async function main() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'block-loader-'));
    const browser = await chromium.launch({channel: 'chrome', headless: false});
    try {
        await verify(browser, temp);
    } finally {
        await browser.close();
        fs.rmSync(temp, {recursive: true, force: true});
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
