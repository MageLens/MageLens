// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const fs = require('node:fs');
const {test, expect} = require(process.env.SAMPLE_PLAYWRIGHT_ADAPTER);

test('a shopper adds and completes a task', async ({page}) => {
    await page.goto('/todo/');
    await expect(page.locator('[data-cy="todo"]')).toContainText('Tasks for today');
    if (fs.existsSync('src/var/magelens-warden-interrupt')) {
        fs.writeFileSync('coverage/warden-interrupt-ready', '');
        await new Promise(() => {});
    }
    await page.locator('[data-cy="todo-input"]').fill('Verify Warden coverage');
    await page.locator('[data-cy="todo-add"]').click();
    await expect(page.locator('[data-cy="todo-item"]')).toHaveText(/Verify Warden coverage/);
    await page.locator('[data-cy="todo-done"]').check();
    await expect(page.locator('[data-cy="todo-label"]')).toHaveClass(/completed/);
});
