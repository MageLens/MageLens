// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {runnerContract} = require('@magelens/core/compose-project/v1/contract');
const {workspace, exposeTools} = require('./compose-workspace.cjs');

runnerContract(workspace, (f, runner) => {
    exposeTools(f);
    f.write('.runtime/install-profile', `luma ${runner}\n`);
});
