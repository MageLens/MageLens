// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');
const {projectFile} = require('./project-path.cjs');

function configureCypress(processEnv, cypressEnv) {
    const configSource = readFileSync(projectFile('cypress.config.cjs'), 'utf8');
    const module = {exports: {}};
    const dependencies = {
        cypress: {defineConfig: config => config},
        './bin/project.cjs': {specPatterns: () => []},
        '@cypress/code-coverage/task': () => {},
        './bin/html-validation.cjs': {},
        './bin/test-attempts.cjs': {},
        './bin/xml-browser-evidence.cjs': {},
        './bin/xml-ui-browser-scope.cjs': {loadUiBrowserScope: () => []}
    };
    runInNewContext(configSource, {
        module,
        process: {env: processEnv},
        require: name => name.startsWith('node:') ? require(name) : dependencies[name]
    });
    const config = {env: cypressEnv, expose: {}};
    return module.exports.e2e.setupNodeEvents(() => {}, config);
}

test('passes literal Admin credentials through Cypress config without exposing them', () => {
    const resolved = configureCypress({
        MAGENTO_ADMIN_USER: '00123',
        MAGENTO_ADMIN_PASSWORD: '[Demo123]'
    }, {OTHER_SETTING: true});
    assert.deepEqual(resolved.env, {
        OTHER_SETTING: true,
        MAGENTO_ADMIN_USER: '00123',
        MAGENTO_ADMIN_PASSWORD: '[Demo123]'
    });
    assert.equal(Object.hasOwn(resolved.expose, 'MAGENTO_ADMIN_PASSWORD'), false);
});

test('restores legacy prefixed passwords after Cypress coerces them', () => {
    const resolved = configureCypress({CYPRESS_MAGENTO_ADMIN_PASSWORD: '[Demo123]'}, {
        MAGENTO_ADMIN_USER: 'editor',
        MAGENTO_ADMIN_PASSWORD: ['Demo123']
    });
    assert.deepEqual(resolved.env, {
        MAGENTO_ADMIN_USER: 'editor',
        MAGENTO_ADMIN_PASSWORD: '[Demo123]'
    });
});
