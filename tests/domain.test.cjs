// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {domainContract} = require('@magelens/core/compose-project/v1/contract');

domainContract(projectFile('bin/compose-project'), 'magelens.test', 'SHOP.Magelens.test');
