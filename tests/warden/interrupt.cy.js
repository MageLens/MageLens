// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Cypress 16 cannot check host files from a spec, so the Warden E2E adds this spec only for the interrupted run.
it('signals that coverage is running and holds the suite until the launcher is killed', () => {
    cy.writeFile('coverage/warden-interrupt-ready', '');
    cy.wait(3600000);
});
