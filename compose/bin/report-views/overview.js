// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

'use strict';

const switches = [...document.querySelectorAll('.tabs a')];

function showRequestedView() {
    const fragment = location.hash.split('/')[0];
    const selected = switches.find(link => link.hash === fragment) ?? switches[0];
    for (const link of switches) {
        const current = link === selected;
        document.getElementById('view-' + link.hash.slice(1)).hidden = !current;
        if (current) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
}

addEventListener('hashchange', showRequestedView);
showRequestedView();
