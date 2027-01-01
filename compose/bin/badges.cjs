// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {testOutcome} = require('@magelens/core/browser-suite/v1');
const START = '<!-- coverage-badges:start -->';
const END = '<!-- coverage-badges:end -->';
const icons = {
    xml: {text: 'XML', color: '#a3a7d5', label: 'XML configuration lines'},
    php: {file: 'php', color: '#a3a7d5', label: 'PHP lines'},
    js: {file: 'javascript', color: '#f7df1e', label: 'JavaScript statements'},
    templates: {file: 'html5', color: '#e34f26', label: 'Template executable lines'},
    cypress: {file: 'cypress', color: '#69d3a7', label: 'Cypress'},
    playwright: {text: 'PW', color: '#69d3a7', label: 'Playwright'}
};
function replaceBadgeSection(readme, content) {
    if (readme.split(START).length !== 2 || readme.split(END).length !== 2 || readme.indexOf(START) > readme.indexOf(END)) {
        throw new Error('README must contain exactly one correctly ordered coverage badge marker pair');
    }
    return readme.slice(0, readme.indexOf(START) + START.length) + '\n' + content + '\n' + readme.slice(readme.indexOf(END));
}
function setBadgeSection(content) {
    const result = replaceBadgeSection(fs.readFileSync('README.md', 'utf8'), content);
    fs.writeFileSync('README.md.tmp', result);
    fs.renameSync('README.md.tmp', 'README.md');
}

const {createBadges, formatPercent} = require('@magelens/core/shared-coverage/v1');
const badges = createBadges({icons, directory: path.join(__dirname, '../assets/badge-icons'),
    denominator: 'executed', allowUnavailable: true});
module.exports = {...badges, cypressBadge: badges.suiteBadge, replaceBadgeSection, setBadgeSection, testOutcome, formatPercent};
