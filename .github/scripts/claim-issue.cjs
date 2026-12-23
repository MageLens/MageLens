// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Assigns an open, unassigned issue to the author of the comment "@MageLens I am working on this".
// The comment is read from the event file as data; nothing from it is executed.

const command = '@magelens i am working on this';

const isClaim = body => typeof body === 'string' && body.trim().toLowerCase() === command;

const shouldHandle = event => event.action === 'created' && !event.issue.pull_request &&
    event.comment.user.type !== 'Bot' && isClaim(event.comment.body);

const hasClaimDetails = issue => ['open', 'closed'].includes(issue?.state) && Array.isArray(issue.assignees) &&
    issue.assignees.every(assignee => typeof assignee?.login === 'string' && assignee.login.length > 0);

const assigneeNames = issue => issue.assignees.map(assignee => assignee.login).join(', ');

async function assignOnce(request, issuePath, author) {
    try {
        const updated = await request('POST', `${issuePath}/assignees`, {assignees: [author]});
        if (hasClaimDetails(updated)) {
            // GitHub can return 201 even when it silently ignores an ineligible user.
            return {updated, rejected: updated.state === 'open' && updated.assignees.length === 0};
        }
    } catch (error) {
        console.error(error.message);
        if (error.status >= 400 && error.status < 500 && error.status !== 408) {
            return {rejected: true};
        }
    }

    // This read can race a still-pending write. An empty list here cannot prove rejection.
    try {
        const updated = await request('GET', issuePath);
        if (hasClaimDetails(updated)) {
            return {updated};
        }
    } catch (error) {
        console.error(error.message);
    }
    return {};
}

async function claim(request, event) {
    const repository = `/repos/${event.repository.owner.login}/${event.repository.name}`;
    const issuePath = `${repository}/issues/${event.issue.number}`;
    const author = event.comment.user.login;
    const isAuthor = assignee => assignee.login.toLowerCase() === author.toLowerCase();
    const reply = body => request('POST', `${issuePath}/comments`, {body: `@${author} ${body}`});

    const issue = await request('GET', issuePath);
    if (!hasClaimDetails(issue)) {
        throw new Error('Cannot check whether this issue is available to claim.');
    }
    if (issue.assignees.some(isAuthor)) {
        return 'unchanged';
    }
    if (issue.state === 'closed') {
        await reply('This issue is closed, so it cannot be claimed.');
        return 'closed';
    }
    if (issue.assignees.length > 0) {
        await reply(`This issue is already assigned to ${assigneeNames(issue)}.`);
        return 'taken';
    }

    const {updated, rejected} = await assignOnce(request, issuePath, author);
    if (rejected) {
        await reply('The assignment did not succeed. A maintainer can assign the issue to you.');
        return 'failed';
    }
    // A maintainer can change the issue during the claim. Undoing the assignment could undo their work.
    if (updated?.state === 'closed') {
        await reply('This issue was closed during your claim. Please check with a maintainer before starting work.');
        return 'closed';
    }
    if (!updated || updated.assignees.length === 0) {
        await reply('I could not verify the assignment. Please check the assignee list or ask a maintainer.');
        return 'unverified';
    }
    if (updated.assignees.length !== 1 || !isAuthor(updated.assignees[0])) {
        await reply(`This issue is now assigned to ${assigneeNames(updated)}. Please check with a maintainer before starting work.`);
        return 'conflict';
    }
    await request('POST', `${repository}/issues/comments/${event.comment.id}/reactions`, {content: '+1'});
    return 'assigned';
}

async function request(method, url, body) {
    const response = await fetch(`${process.env.GITHUB_API_URL}${url}`, {
        method,
        headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
            'x-github-api-version': '2022-11-28',
            ...(body ? {'content-type': 'application/json'} : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
        const detail = await response.text().catch(() => response.statusText);
        const error = new Error(`GitHub API ${method} ${url}: ${response.status} ${detail}`);
        error.status = response.status;
        throw error;
    }
    return response.json();
}

if (require.main === module) {
    const event = JSON.parse(require('node:fs').readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    if (shouldHandle(event)) {
        claim(request, event).then(outcome => console.log(`Claim by ${event.comment.user.login}: ${outcome}`), error => {
            console.error(error.message);
            process.exitCode = 1;
        });
    }
}

module.exports = {isClaim, shouldHandle, claim};
