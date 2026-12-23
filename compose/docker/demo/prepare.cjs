// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Execute SampleTests beside Magento and MageRun, outside the browser's
// coverage session. Only the disposable editor needs a persistent password.
const fs = require('node:fs');
const {randomBytes} = require('node:crypto');
const [variant, journey] = process.argv.slice(2);
process.env.MAGENTO_ROOT = '/var/www/html';
const suite = `/source/app/code/MageOS/Blog/Test/${variant}/fixtures.cjs`;
if (journey === '--restore-show-author') {
    // Older installed suites have no Show Author journey or cleanup hook.
    require(suite).restoreShowAuthor?.();
} else if (journey) {
    const editor = '/bootstrap/demo-editor';
    if (!fs.existsSync(editor)) {
        fs.writeFileSync(editor, randomBytes(18).toString('hex') + 'Aa1!', {mode: 0o600, flag: 'wx'});
    }
    process.env.MAGENTO_EDITOR_PASSWORD = fs.readFileSync(editor, 'utf8');
    require(suite).prepare(journey).then(data => console.log(JSON.stringify(data)));
} else {
    require(suite).configureStore();
}
