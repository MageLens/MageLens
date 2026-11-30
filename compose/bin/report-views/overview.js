// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

'use strict';

const sections = Array.from(document.querySelectorAll('details[name="coverage-mode"]'));

function openRequestedMode() {
    const id = location.hash.slice(1).split('/')[0];
    const selected = sections.find(section => section.id === id);
    if (selected) selected.open = true;
}

for (const section of sections) {
    section.addEventListener('toggle', () => {
        if (section.open && location.hash.slice(1).split('/')[0] !== section.id) {
            history.replaceState(null, '', '#' + section.id);
            dispatchEvent(new HashChangeEvent('hashchange'));
        }
    });
}
addEventListener('hashchange', openRequestedMode);
openRequestedMode();
