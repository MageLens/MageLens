// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const {readJson: read} = require('@magelens/core/shared-coverage/v1/data');
const assert = require('node:assert/strict');
const fs = require('node:fs');
if (process.argv[2] === '--failed') {
    const result = read(process.argv[3]);
    assert.equal(result.totalFailed, 1);
    assert.equal(result.totalPassed, Number(process.argv[4]));
    return;
}

const browser = read(`coverage/${process.argv[3] || 'playwright'}-results.json`);
assert.equal(browser.totalPassed, 1);
assert.equal(browser.totalFailed, 0);
const prefix = '/var/www/html/app/code/Vitalii/TodoList/';
const controller = 'Controller/Index/Index.php';
const source = fs.readFileSync(process.argv[2] + '/' + controller, 'utf8').split('\n');
const executed = source.findIndex(line => line.includes('$page = $this->pages->create();')) + 1;
assert.ok(executed > 0);
const hits = read('coverage/php/merged-lines.json');
assert.equal(hits[prefix + controller][executed], 1, 'Expected a hit on the storefront controller line');
assert.ok(read('coverage/php/coverage-summary.json').undiscovered.includes(prefix + 'Model/Unvisited.php'));
const javascript = read('coverage/js/coverage-summary.json')['/workspace/src/app/code/Vitalii/TodoList/view/frontend/web/js/list.js'];
assert.ok(javascript?.statements.covered > 0, 'Expected executed statements in the storefront script');
assert.ok(fs.statSync('coverage/index.html').size > 0);
