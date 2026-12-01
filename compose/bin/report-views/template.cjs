// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const Mustache = require('mustache');
const {escapeHtml} = require('@magelens/core/shared-coverage/v1');
const templates = new Map();

module.exports = function template(name, view) {
    if (!templates.has(name)) templates.set(name, fs.readFileSync(path.join(__dirname, name + '.mustache'), 'utf8'));
    return Mustache.render(templates.get(name), view, {}, {escape: escapeHtml});
};
