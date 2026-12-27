// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {visitWarmupPages} = require('@magelens/core/browser-suite/v1/browser');

describe('Storefront warm-up', () => {
    it('loads the homepage and fixture pages with their dynamic assets', visitWarmupPages);
});
