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
function fakeGitHub({
    state = 'open', assignees = [], assignable = ['contributor', 'rival'],
    beforeAssign, assignmentStatus, loseResponse = false, failVerification = false,
} = {}) {
    const issue = {number: 199, state, assignees: assignees.map(login => ({login}))};
    const calls = [];
    const request = async (method, url, body) => {
        calls.push({method, url, body});
        if (method === 'GET' && url === '/repos/MageLens/MageLens/issues/199') {
            if (failVerification && calls.length > 1) {
                throw new Error('Cannot read the issue');
            }
            return structuredClone(issue);
        }
        if (method === 'POST' && url === '/repos/MageLens/MageLens/issues/199/assignees') {
            beforeAssign?.(issue);
            if (assignmentStatus) {
                const error = new Error(`GitHub API POST ${url}: ${assignmentStatus}`);
                error.status = assignmentStatus;
                throw error;
            }
            if (!Array.isArray(body?.assignees)) {
                throw new Error('GitHub API POST /repos/MageLens/MageLens/issues/199/assignees: 422');
            }
            for (const login of body.assignees) {
                if (assignable.includes(login.toLowerCase()) && !issue.assignees.some(a => a.login.toLowerCase() === login.toLowerCase()) && issue.assignees.length < 10) {
                    // Put the claimant first so checking just the first login would miss a conflict.
                    issue.assignees.unshift({login});
                }
            }
            if (loseResponse) {
                throw new Error('Connection lost after saving the assignment');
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

function assertClaimCalls(calls, {verify, confirm = false}) {
    const issue = '/repos/MageLens/MageLens/issues/199';
    assert.deepEqual(calls.map(call => `${call.method} ${call.url}`), [
        `GET ${issue}`,
        `POST ${issue}/assignees`,
        ...(verify ? [`GET ${issue}`] : []),
        confirm ? 'POST /repos/MageLens/MageLens/issues/comments/7/reactions' : `POST ${issue}/comments`,
    ]);
}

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
    assertClaimCalls(github.calls, {verify: false, confirm: true});
    assert.deepEqual(writes(github.calls).map(call => [call.url, call.body]), [
        ['/repos/MageLens/MageLens/issues/199/assignees', {assignees: ['contributor']}],
        ['/repos/MageLens/MageLens/issues/comments/7/reactions', {content: '+1'}],
    ]);
});

for (const state of ['open', 'closed']) {
    test(`repeated claims by existing assignees are silent on ${state} issues`, async () => {
        for (const assignees of [['Contributor'], ['rival', 'Contributor']]) {
            const github = fakeGitHub({state, assignees});
            assert.equal(await claim(github.request, event()), 'unchanged');
            assert.deepEqual(writes(github.calls), []);
        }
    });
}

test('an incomplete initial issue cannot trigger an assignment', async () => {
    const github = fakeGitHub({state: null});
    await assert.rejects(claim(github.request, event()), /Cannot check/);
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
    assertClaimCalls(github.calls, {verify: false});
    assert.equal(writes(github.calls).some(call => call.url.endsWith('/reactions')), false);
    assert.match(replies(github.calls)[0], /^@contributor The assignment did not succeed/);
});

for (const loseResponse of [false, true]) {
    const source = loseResponse ? 'on verification' : 'in the assignment response';

    test(`a concurrent closure ${source} is reported without changing the issue again`, async () => {
        const github = fakeGitHub({loseResponse, beforeAssign(issue) { issue.state = 'closed'; }});
        assert.equal(await claim(github.request, event()), 'closed');
        assert.equal(github.issue.state, 'closed');
        assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
        assertClaimCalls(github.calls, {verify: loseResponse});
        assert.match(replies(github.calls)[0], /closed/);
    });

    test(`a concurrent assignment ${source} leaves both assignees for maintainer review`, async () => {
        const github = fakeGitHub({loseResponse, beforeAssign(issue) { issue.assignees.push({login: 'rival'}); }});
        assert.equal(await claim(github.request, event()), 'conflict');
        assert.deepEqual(github.issue.assignees, [{login: 'contributor'}, {login: 'rival'}]);
        assertClaimCalls(github.calls, {verify: loseResponse});
        assert.match(replies(github.calls)[0], /rival.*maintainer/);
    });
}

test('a sole assignee other than the claimant is a conflict', async () => {
    const github = fakeGitHub({assignable: [], beforeAssign(issue) { issue.assignees.push({login: 'rival'}); }});
    assert.equal(await claim(github.request, event()), 'conflict');
    assert.deepEqual(github.issue.assignees, [{login: 'rival'}]);
    assertClaimCalls(github.calls, {verify: false});
    assert.match(replies(github.calls)[0], /rival.*maintainer/);
});

test('a lost response after assignment is confirmed from one fresh read', async () => {
    const github = fakeGitHub({loseResponse: true});
    assert.equal(await claim(github.request, event()), 'assigned');
    assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
    assertClaimCalls(github.calls, {verify: true, confirm: true});
});

test('a rejected assignment is reported as a failure', async () => {
    const github = fakeGitHub({assignmentStatus: 422});
    assert.equal(await claim(github.request, event()), 'failed');
    assert.deepEqual(github.issue.assignees, []);
    assertClaimCalls(github.calls, {verify: false});
    assert.match(replies(github.calls)[0], /^@contributor The assignment did not succeed/);
});

test('verification can see an empty list before a disconnected assignment finishes', async () => {
    let finishAssignment;
    const github = fakeGitHub({beforeAssign(issue) {
        finishAssignment = () => issue.assignees.push({login: 'contributor'});
        throw new Error('Connection lost while GitHub is processing the assignment');
    }});
    const outcome = await claim(github.request, event());
    assert.deepEqual(github.issue.assignees, []);
    finishAssignment();
    assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
    assert.equal(outcome, 'unverified');
    assertClaimCalls(github.calls, {verify: true});
    assert.match(replies(github.calls)[0], /could not verify/i);
    assert.doesNotMatch(replies(github.calls)[0], /did not succeed/);
});

test('an empty verification after a timeout or server error is inconclusive', async () => {
    for (const assignmentStatus of [408, 500]) {
        const github = fakeGitHub({assignmentStatus});
        assert.equal(await claim(github.request, event()), 'unverified');
        assert.deepEqual(github.issue.assignees, []);
        assertClaimCalls(github.calls, {verify: true});
        assert.match(replies(github.calls)[0], /could not verify/i);
    }
});

test('a failed verification leaves the outcome unknown even when the assignment was saved', async () => {
    const github = fakeGitHub({loseResponse: true, failVerification: true});
    assert.equal(await claim(github.request, event()), 'unverified');
    assert.deepEqual(github.issue.assignees, [{login: 'contributor'}]);
    assertClaimCalls(github.calls, {verify: true});
    assert.match(replies(github.calls)[0], /could not verify/i);
    assert.doesNotMatch(replies(github.calls)[0], /did not succeed/);
});

test('an incomplete assignment response is checked once and incomplete verification stays unverified', async () => {
    const github = fakeGitHub();
    const request = async (method, url, body) => {
        const result = await github.request(method, url, body);
        if (url.endsWith('/assignees')) delete result.state;
        if (method === 'GET' && github.calls.length > 1) delete result.assignees;
        return result;
    };
    assert.equal(await claim(request, event()), 'unverified');
    assertClaimCalls(github.calls, {verify: true});
    assert.match(replies(github.calls)[0], /could not verify/i);
});

test('workflow runs only for new issue comments with issues: write and serialized claims', () => {
    assert.match(workflow, /^on:\n {2}issue_comment:\n {4}types: \[created\]\n/m);
    assert.match(workflow, /^permissions:\n {2}issues: write\n\n/m);
    assert.match(workflow, /^concurrency:\n {2}group: claim-issue-\$\{\{ github\.event\.issue\.number \}\}\n {2}cancel-in-progress: false\n {2}queue: max\n/m);
    assert.doesNotMatch(workflow, /github\.event\.comment\.body/);
    assert.doesNotMatch(workflow, /^\s+ref:/m);
    assert.match(workflow, /persist-credentials: false/);
});
