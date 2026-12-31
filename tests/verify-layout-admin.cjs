// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const {readXmlJson} = require(projectFile('bin/xml-report/json.cjs'));

const theme = process.argv[3] || 'adminhtml/Magento/backend';
assert.ok(['adminhtml/Magento/backend', 'adminhtml/MageOS/m137-admin-theme'].includes(theme));
const report = readXmlJson(process.argv[2] || 'coverage/xml/coverage.json', {omit: ['requests']});
const screens = [['index', 'application.blog.manage']];
if (theme === 'adminhtml/Magento/backend') screens.push(['edit', 'application.blog.edit']);
else {
    const roots = readJson('.runtime/stock-admin-themes.json');
    assert.deepEqual(roots.filter(root => root.startsWith('vendor/')),
        ['vendor/mage-os/theme-adminhtml-backend', 'vendor/mage-os/theme-adminhtml-m137'],
        'The measured vendor roots include the Admin request theme and its parent');
}
for (const [handle, block] of screens) {
    const path = `app/code/Application/Blog/view/adminhtml/layout/application_blog_manage_${handle}.xml`;
    const file = report.files.find(item => item.path === path);
    assert.ok(file, `Missing Admin layout file ${path}`);
    for (const [kind, element, effects] of [
        ...(theme === 'adminhtml/Magento/backend' ? [['wireframe-selection', '', ['layout-wireframe-selected']]] : []),
        ['block', block, ['layout-block-created', 'layout-block-rendered']],
        ['template', block, ['layout-template-executed', 'layout-template-selected']],
    ]) {
        const matches = file.declarations.filter(item => item.layout?.kind === kind && item.layout.element === element);
        assert.equal(matches.length, 1, `${handle}/${kind}`);
        const [item] = matches;
        assert.equal(item.state, 'covered', `${handle}/${kind}`);
        assert.deepEqual([...new Set(item.evidence.map(event => event.type))].sort(), effects, `${handle}/${kind}`);
        assert.deepEqual([...new Set(item.evidence.map(event => `${event.area}:${event.theme}`))], [`adminhtml:${theme}`], `${handle}/${kind}`);
    }
}
console.log(`Verified original Blog Admin layout declarations in ${theme}.`);
