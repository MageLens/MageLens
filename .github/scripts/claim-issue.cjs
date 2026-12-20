// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Assigns an open, unassigned issue to the author of the comment "@MageLens I am working on this".
// The comment is read from the event file as data; nothing from it is executed.

const command = '@magelens i am working on this';

const isClaim = body => typeof body === 'string' && body.trim().toLowerCase() === command;

const shouldHandle = event => event.action === 'created' && !event.issue.pull_request &&
    event.comment.user.type !== 'Bot' && isClaim(event.comment.body);

async function claim(request, event) {
    const repository = `/repos/${event.repository.owner.login}/${event.repository.name}`;
    const issuePath = `${repository}/issues/${event.issue.number}`;
    const author = event.comment.user.login;
    const isAuthor = assignee => assignee.login.toLowerCase() === author.toLowerCase();
    const reply = body => request('POST', `${issuePath}/comments`, {body: `@${author} ${body}`});

    const issue = await request('GET', issuePath);
    if (issue.state !== 'open') {
        await reply('This issue is closed, so it cannot be claimed.');
        return 'closed';
    }
    if (issue.assignees.some(isAuthor)) {
        return 'unchanged';
    }
    if (issue.assignees.length > 0) {
        await reply(`This issue is already assigned to ${issue.assignees.map(assignee => assignee.login).join(', ')}.`);
        return 'taken';
    }
    let assigned = false;
    try {
        // GitHub answers 201 even when it cannot assign the user; only the returned assignees tell.
        assigned = (await request('POST', `${issuePath}/assignees`, {assignees: [author]})).assignees.some(isAuthor);
    } catch (error) {
        console.error(error.message);
    }
    if (!assigned) {
        await reply('The assignment did not succeed. A maintainer can assign the issue to you.');
        return 'failed';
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
        throw new Error(`GitHub API ${method} ${url}: ${response.status} ${await response.text()}`);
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
