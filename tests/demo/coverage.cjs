// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');

const controllerFiles = ['Post/View.php', 'Category/View.php']
    .map(file => 'app/code/Magefan/Blog/Controller/' + file);

function validateCoverage(coverage) {
    const {controllers, covered, total, percent} = coverage;
    assert.deepEqual(controllers.map(item => item.file), controllerFiles);
    for (const item of controllers) {
        assert.ok(Number.isSafeInteger(item.total) && item.total > 0,
            'Both targeted storefront controllers must have line coverage');
        assert.ok(Number.isSafeInteger(item.covered) && item.covered >= 0 && item.covered <= item.total,
            'Invalid covered line count for ' + item.file);
    }
    assert.equal(covered, controllers.reduce((sum, item) => sum + item.covered, 0));
    assert.equal(total, controllers.reduce((sum, item) => sum + item.total, 0));
    assert.equal(percent, (100 * covered / total).toFixed(2));
    assert.ok(covered * 100 >= 75 * total, 'Magefan Blog post and category controllers must reach 75% combined PHP line coverage');
}

module.exports = {controllerFiles, validateCoverage};
