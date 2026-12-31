// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readCoverageRun} = require('@magelens/core/browser-suite/v1');
const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {test: base, expect} = require('../../../../../../../playwright/support.cjs');
const {observeStorefrontReadiness, lumaMessagesReady} = require('../storefront-readiness.cjs');
// A shared module's beforeEach belongs only to its first importing spec.
// Extend the context fixture so every spec and every new page observes events.
const test = base.extend({
    context: async ({context}, use) => {
        await context.addInitScript(observeStorefrontReadiness);
        await use(context);
    }
});
const fixtures = () => readJson('coverage/project-fixtures.json').Application_Blog;
const headers = () => ({'x-application-coverage': readCoverageRun().id});
const get = (page, name) => page.locator(`[data-cy="${name}"]`);
const message = (page, type) => page.locator(`.message-${type}, [ui-id="message-${type}"]`);
async function waitForStorefront(page, {lumaMessages = false} = {}) {
    if (fixtures().themePaths[0] === 'Hyva/default-csp') {
        await expect.poll(() => page.evaluate(() => window.__magelensStorefrontReady),
            {message: 'Hyva cookie messages and private content initialized'}).toEqual({messages: true, privateContent: true});
    } else if (lumaMessages) {
        await page.waitForFunction(lumaMessagesReady);
    }
}
async function storefrontMessage(page, type, text) {
    // Locate the new response before checking readiness, so an old document's
    // completed initialization cannot satisfy a post-navigation assertion.
    await expect(message(page, type)).toContainText(text);
    await waitForStorefront(page);
    await expect(message(page, type)).toHaveCount(1);
    await expect(message(page, type)).toContainText(text);
}
async function waitForBlog(page) {
    await waitForStorefront(page);
    await expect(get(page, 'status')).toHaveText(/^[0-9]+ articles$/);
    await expect(get(page, 'search-submit')).toBeEnabled();
}
async function visitBlog(page, query = '') {
    await page.goto('/blog/' + (query ? '?q=' + encodeURIComponent(query) : ''));
    await waitForBlog(page);
}
async function search(page, query, category = '') {
    await get(page, 'search').fill('');
    // Match the keyboard search journey exercised by Cypress, including theme
    // shortcut listeners; fill alone does not emit keyboard events.
    if (query) await get(page, 'search').pressSequentially(query);
    await get(page, 'category').selectOption(category);
    const response = page.waitForResponse(response => response.url().includes('/blog/index/posts'));
    await get(page, 'search-submit').click();
    await response;
    await waitForBlog(page);
}
async function login(page, username = 'application', password = 'ApplicationOnly123456!') {
    // Unrelated subresources can continue loading after the login controls work.
    const response = await page.goto('/admin/', {waitUntil: 'domcontentloaded'});
    expect(response?.ok(), 'Admin login document returned a successful response').toBe(true);
    await page.locator('#username').fill(username);
    await page.locator('#login').fill(password);
    await page.locator('.action-login').click();
    await expect(page.locator('#nav')).toBeVisible();
}
async function navigateAdminMenu(page, parent, child) {
    // The sidebar HTML is visible before Magento binds its click handlers.
    await expect(page.locator('.admin__menu-overlay')).toBeAttached();
    await page.locator(parent).click();
    await page.locator(child).click();
}
async function section(page, name) {
    await navigateAdminMenu(page, '#menu-application-blog-manage > a', `[data-ui-id="menu-application-blog-${name}"] > a`);
    await expect(get(page, 'blog-admin')).toBeVisible();
}
async function findRecord(page, name) {
    await get(page, 'admin-search').fill(name);
    await get(page, 'admin-search-submit').click();
    await expect(get(page, 'admin-row')).toHaveCount(1);
    await get(page, 'admin-edit').click();
    await expect(get(page, 'blog-editor')).toBeVisible();
}
async function save(page) {
    await get(page, 'admin-save').click();
    await expect(message(page, 'success')).toContainText('Saved successfully.');
}
async function remove(page) {
    await get(page, 'admin-delete').click();
    await page.locator('.modal-popup._show .action-accept').click();
    await expect(message(page, 'success')).toContainText('Deleted successfully.');
}
async function fillPost(page, title, slug, category) {
    for (const [field, value] of Object.entries({title, slug, author: 'Editorial team',
        excerpt: 'An article written and published from Magento Admin.',
        body: 'A complete publishing workflow.\nReader input stays plain text: <script>alert(1)</script>.'})) {
        await page.locator('#blog-' + field).fill(value);
    }
    await page.locator('#blog-category').selectOption({label: category});
}
async function fillComment(page, name, email, body) {
    const form = get(page, 'comment-form');
    for (const [field, value] of Object.entries({name, email, body})) await form.locator(`[name="${field}"]`).fill(value);
}
module.exports = {test, expect, fixtures, headers, get, message, storefrontMessage, waitForStorefront, waitForBlog, visitBlog, search, login, navigateAdminMenu, section, findRecord, save, remove, fillPost, fillComment};
