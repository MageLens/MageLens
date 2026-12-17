// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

describe('Cypress downloads on an adapter runner', () => {
    it('saves a CSV file exported by the page', () => {
        cy.visit('/todo/');
        cy.window().then(window => {
            const link = window.document.createElement('a');
            link.href = window.URL.createObjectURL(new window.Blob(['task,done\nExport,yes\n'], {type: 'text/csv'}));
            link.download = 'tasks.csv';
            window.document.body.append(link);
            link.click();
        });
        cy.readFile('cypress/downloads/tasks.csv').should('eq', 'task,done\nExport,yes\n');
    });
});
