// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const repository = path.resolve(__dirname, '..');
const projectRoot = (directory = repository) => fs.existsSync(path.join(directory, 'compose/install.sh')) ? path.join(directory, 'compose') : directory;
const root = projectRoot();
const projectFile = (...parts) => path.join(root, ...parts);
// Obtain the same checked mapping as standalone installation before npm is available.
function dependencyPins(directory = process.cwd()) {
    const lines = require('node:child_process').execFileSync('bash',
        ['-ec', 'source "$1"; load_dependencies "$2" --print-all', 'pins', projectFile('bin/dependencies'),
            path.join(projectRoot(directory), 'dependencies.yaml')], {encoding: 'utf8'});
    return Object.fromEntries(lines.trimEnd().split('\n').map(line => line.split('=')));
}
module.exports = {dependencyPins, projectFile, projectRoot, root, repository};
