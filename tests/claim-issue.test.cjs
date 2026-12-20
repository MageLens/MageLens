// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {isClaim, shouldHandle, claim} = require('../.github/scripts/claim-issue.cjs');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/claim-issue.yml'), 'utf8');

// Answers like the GitHub REST API: adding a user who cannot be assigned still
// returns 201, without that user in the returned assignees.
function fakeGitHub({state = 'open', assignees = [], assignable = ['contributor', 'rival'], failAssign = false} = {}) {
    const issue = {number: 199, state, assignees: assignees.map(login => ({login}))};
    const calls = [];
    const request = async (method, url, body) => {
        calls.push({method, url, body});
        if (method === 'GET' && url === '/repos/MageLens/MageLens/issues/199') {
            return structuredClone(issue);
        }
        if (method === 'POST' && url === '/repos/MageLens/MageLens/issues/199/assignees') {
            if (failAssign) {
                throw new Error('GitHub API POST /repos/MageLens/MageLens/issues/199/assignees: 500');
            }
            if (!Array.isArray(body?.assignees)) {
                throw new Error('GitHub API POST /repos/MageLens/MageLens/issues/199/assignees: 422');
            }
            for (const login of body.assignees) {
                if (assignable.includes(login.toLowerCase()) && !issue.assignees.some(a => a.login.toLowerCase() === login.toLowerCase()) && issue.assignees.length < 10) {
                    issue.assignees.push({login});
                }
            }
            return structuredClone(issue);
        }
        if (method === 'POST' && url === '/repos/MageLens/MageLens/issues/comments/7/reactions') {
            if (body?.content !== '+1') {
                throw new Error('GitHub API POST reactions: 422');
            }
            return {content: '+1'};
        }
        if (method === 'POST' && url === '/repos/MageLens/MageLens/issues/199/comments') {
            if (typeof body?.body !== 'string' || body.body === '') {
                throw new Error('GitHub API POST comments: 422');
            }
            return {id: 8};
        }
        throw new Error(`GitHub API ${method} ${url}: 404`);
    };
    return {issue, calls, request};
}

const event = (overrides = {}) => ({
    action: 'created',
    repository: {name: 'MageLens', owner: {login: 'MageLens'}},
    issue: {number: 199},
    comment: {id: 7, body: '@MageLens I am working on this', user: {login: 'contributor', type: 'User'}},
    ...overrides,
});
const writes = calls => calls.filter(call => call.method === 'POST');
const replies = calls => writes(calls).filter(call => call.url.endsWith('/comments')).map(call => call.body.body);

test('claim command matches the whole trimmed comment, case-insensitively', () => {
    for (const body of ['@MageLens I am working on this', '  @magelens i am working on this\n', '@MAGELENS I AM WORKING ON THIS']) {
        assert.equal(isClaim(body), true, body);
    }
    for (const body of ['@MageLens I am working on this.', '@MageLens I am working on this, thanks', '> @MageLens I am working on this',
        'Great! @MageLens I am working on this', '@MageLens I am working on this\n\nQuestions follow.', '@MageLens  I am working on this', '', null]) {
        assert.equal(isClaim(body), false, String(body));
    }
});

test('only newly created comments by people on issues are handled', () => {
    assert.equal(shouldHandle(event()), true);
    assert.equal(shouldHandle(event({action: 'edited'})), false);
    assert.equal(shouldHandle(event({action: 'deleted'})), false);
    assert.equal(shouldHandle(event({issue: {number: 199, pull_request: {url: 'x'}}})), false);
    assert.equal(shouldHandle(event({comment: {id: 7, body: '@MageLens I am working on this', user: {login: 'helper[bot]', type: 'Bot'}}})), false);
    assert.equal(shouldHandle(event({comment: {id: 7, body: 'I am working on this', user: {login: 'contributor', type: 'User'}}})), false);
});

test('an open unassigned issue is assigned to the comment author and confirmed', async () => {
    const github = fakeGitHub();
    assert.equal(await claim(github.request, event()), 'assigned');
    assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
    assert.deepEqual(writes(github.calls).map(call => [call.url, call.body]), [
        ['/repos/MageLens/MageLens/issues/199/assignees', {assignees: ['contributor']}],
        ['/repos/MageLens/MageLens/issues/comments/7/reactions', {content: '+1'}],
    ]);
});

test('a repeated claim by the assignee changes nothing', async () => {
    const github = fakeGitHub({assignees: ['Contributor']});
    assert.equal(await claim(github.request, event()), 'unchanged');
    assert.deepEqual(writes(github.calls), []);
});

test('a closed issue is left unchanged with brief feedback', async () => {
    const github = fakeGitHub({state: 'closed'});
    assert.equal(await claim(github.request, event()), 'closed');
    assert.deepEqual(github.issue.assignees, []);
    assert.deepEqual(writes(github.calls).map(call => call.url), ['/repos/MageLens/MageLens/issues/199/comments']);
    assert.match(replies(github.calls)[0], /^@contributor This issue is closed/);
});

test('competing claims: the second author is told who owns the issue', async () => {
    const github = fakeGitHub();
    assert.equal(await claim(github.request, event()), 'assigned');
    const second = event({comment: {id: 9, body: '@magelens i am working on this', user: {login: 'rival', type: 'User'}}});
    assert.equal(await claim(github.request, second), 'taken');
    assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
    assert.deepEqual(replies(github.calls), ['@rival This issue is already assigned to contributor.']);
});

test('an assignment GitHub silently ignores is reported, not confirmed', async () => {
    const github = fakeGitHub({assignable: []});
    assert.equal(await claim(github.request, event()), 'failed');
    assert.deepEqual(github.issue.assignees, []);
    assert.equal(writes(github.calls).some(call => call.url.endsWith('/reactions')), false);
    assert.match(replies(github.calls)[0], /^@contributor The assignment did not succeed/);
});

test('an assignment request that fails is reported', async () => {
    const github = fakeGitHub({failAssign: true});
    assert.equal(await claim(github.request, event()), 'failed');
    assert.match(replies(github.calls)[0], /^@contributor The assignment did not succeed/);
});

test('workflow runs only for new issue comments with issues: write and serialized claims', () => {
    assert.match(workflow, /^on:\n {2}issue_comment:\n {4}types: \[created\]\n/m);
    assert.match(workflow, /^permissions:\n {2}issues: write\n\n/m);
    assert.match(workflow, /^concurrency:\n {2}group: claim-issue-\$\{\{ github\.event\.issue\.number \}\}\n {2}cancel-in-progress: false\n {2}queue: max\n/m);
    assert.doesNotMatch(workflow, /github\.event\.comment\.body/);
    assert.doesNotMatch(workflow, /^\s+ref:/m);
    assert.match(workflow, /persist-credentials: false/);
});
