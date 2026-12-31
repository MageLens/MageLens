// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const fs = require('node:fs');
const {temporaryCheckout} = require('@magelens/core/coverage-command/v1/contract');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function suite(t, run = 'a'.repeat(32)) {
    const root = temporaryCheckout(t, 'magelens-cli-tests-');
    for (const file of ['bin/cli-relay', 'bin/run-cli.cjs', 'bin/project.cjs', 'bin/test-attempts.cjs', 'bin/javascript-attempts.cjs', 'cli/support.cjs']) {
        fs.mkdirSync(path.join(root, path.dirname(file)), {recursive: true});
        fs.copyFileSync(projectFile(file), path.join(root, file));
    }
    fs.mkdirSync(path.join(root, 'coverage'));
    fs.writeFileSync(path.join(root, 'coverage/run.json'), JSON.stringify({id: run}));
    fs.writeFileSync(path.join(root, 'bin/common'), `
set -euo pipefail
ROOT=$PWD
source_core() {
    case "$1" in
        environment-adapter/v1/markshust.sh) source ${JSON.stringify(require.resolve('@magelens/core/environment-adapter/v1/markshust.sh'))} ;;
        coverage-command/v1/command.sh) source ${JSON.stringify(require.resolve('@magelens/core/coverage-command/v1/command.sh'))} ;;
        *) return 1 ;;
    esac
}
fail() { printf '%s\\n' "$*" >&2; exit 1; }
dc() {
    case "$*" in
        'exec -T runner bash bin/runner-suite run node bin/run-cli.cjs') node bin/run-cli.cjs ;;
        *'/cli-command.php '*) node bin/fixture.cjs ;;
        *) return 1 ;;
    esac
}
`);
    fs.writeFileSync(path.join(root, 'bin/fixture.cjs'), `
const request = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify({code: request.tool === 'magerun' ? 2 : 0, stderr: '', stdout: JSON.stringify(request)}));
`);
    const write = (file, contents) => {
        fs.mkdirSync(path.join(root, path.dirname(file)), {recursive: true});
        fs.writeFileSync(path.join(root, file), contents);
    };
    return {root, write, run: () => spawnSync('bash', ['bin/cli-relay'], {
        cwd: root, encoding: 'utf8', timeout: 5000,
        env: {...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('playwright/package.json')))},
    }), results: () => readJson(path.join(root, 'coverage/cli-results.json'))};
}

module.exports = {suite};
