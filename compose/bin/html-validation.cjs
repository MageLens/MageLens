// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const path = require('node:path');
const {adapters, render, writePage, writeStyles} = require('@magelens/core/shared-coverage/v1');
const localTemplate = require('./report-views/template.cjs');

const rawDirectory = 'coverage/raw/html-validation';
const reportDirectory = 'coverage/html-validation';
const preset = 'html-validate:standard';
// The audited document is the server response, before the browser parses and repairs it.
const target = 'source';
let validator;

// Admin URLs and forms carry per-session secrets; the report is published on the local web server.
function redact(text) {
    return text.replace(/\/(key|form_key)\/[^/?#"'\s]+/g, '/$1/[redacted]')
        .replace(/([?&](?:form_key|key|token|SID)=)[^&#"'\s]*/g, '$1[redacted]');
}

function auditedUrl(url) {
    const {origin, pathname, search} = new URL(url);
    return redact(origin + pathname + search);
}

function validateSource(html) {
    const {HtmlValidate} = require('html-validate');
    // root: ignore .htmlvalidate.json files so every project is audited with the same rules.
    validator ||= new HtmlValidate({root: true, extends: [preset]});
    // Findings carry no source text: captured pages can contain personal data and session secrets.
    return validator.validateStringSync(html).results.flatMap(result => result.messages).map(message => ({
        severity: message.severity === 2 ? 'error' : 'warning',
        rule: message.ruleId,
        message: redact(message.message),
        line: message.line,
        column: message.column,
        selector: message.selector ? redact(message.selector) : null,
        ruleUrl: message.ruleUrl || null
    }));
}

// Called by the Cypress task and the Playwright fixture for each mageLensValidateHtml invocation.
// Tests only capture the response; it is validated when the reports are generated, so
// findings and unsupported responses can never fail a test. `error` records a failed request.
function captureHtml({runner, spec, test, url, status, contentType, html, redirected, error}) {
    const run = readJson('coverage/run.json').id;
    fs.mkdirSync(rawDirectory, {recursive: true});
    // File names keep the order of the calls, including several within one millisecond.
    const name = `${Date.now()}-${String(process.hrtime.bigint()).padStart(20, '0')}.json`;
    fs.writeFileSync(path.join(rawDirectory, name), JSON.stringify({
        run, runner, spec, test, capturedAt: new Date().toISOString(), url: auditedUrl(url), status, contentType, html, redirected, error
    }));
    return null;
}

// A page that could not be validated must never read as a clean one.
function notValidatedReason({status, contentType, html, redirected, error}) {
    if (error) return `the request failed (${redact(String(error))})`;
    // A browser fetch reports a redirect without its status.
    if (redirected) return 'the server answered with a redirect';
    if (status >= 300 && status < 400) return `the server answered with an HTTP ${status} redirect`;
    if (typeof html !== 'string' || !/^(text\/html|application\/xhtml\+xml)\b/i.test(contentType || '')) {
        return `the response was ${contentType || 'sent without a content type'}, not an HTML document`;
    }
    return html.trim() ? null : 'the response was empty';
}

function auditCapture({html, redirected, error, ...capture}, file) {
    const notValidated = notValidatedReason({html, redirected, error, ...capture});
    const messages = notValidated ? [] : validateSource(html);
    const errorCount = messages.filter(message => message.severity === 'error').length;
    return {...capture, target, capture: path.posix.join('raw/html-validation', file), contentType: capture.contentType || null,
        status: capture.status ?? null, notValidated, errorCount, warningCount: messages.length - errorCount, messages};
}

// Returns the totals shown on the dashboard. Without mageLensValidateHtml invocations no report is
// written, so an unaudited run cannot look like a clean one.
function writeReport(run) {
    const files = fs.existsSync(rawDirectory) ? fs.readdirSync(rawDirectory).filter(file => file.endsWith('.json')).sort() : [];
    const captures = files.map(file => readJson(path.join(rawDirectory, file)));
    if (captures.some(capture => capture.run !== run.id)) throw new Error('HTML validation records belong to another run');
    const audits = captures.map((capture, index) => auditCapture(capture, files[index]));
    const sum = key => audits.reduce((total, audit) => total + audit[key], 0);
    const totals = {audits: audits.length, pages: new Set(audits.map(audit => audit.url)).size,
        errors: sum('errorCount'), warnings: sum('warningCount'), notValidated: audits.filter(audit => audit.notValidated).length};
    if (!audits.length) return totals;
    const engine = {name: 'html-validate', version: require('html-validate/package.json').version, preset};
    fs.mkdirSync(reportDirectory, {recursive: true});
    fs.writeFileSync(path.join(reportDirectory, 'results.json'), JSON.stringify({run: run.id, target, engine, ...totals, audits}, null, 2));
    writeStyles(reportDirectory);
    const allowedRuleLink = value => /^https?:\/\//i.test(value || '') ? value : null;
    const summary = `${totals.audits} audits · ${totals.pages} pages · ${totals.errors} errors · ${totals.warnings} warnings` +
        (totals.notValidated ? ` · ${totals.notValidated} not validated` : '');
    writePage(reportDirectory, 'index.html', {title: 'HTML validation', breadcrumbs: [{href: '../index.html', label: 'Coverage report'}],
        body: localTemplate('audit-intro', {}) + render('audit', {summary, audits: audits.map(audit => adapters.audit(audit, allowedRuleLink))}),
        footer: localTemplate('audit-footer', {run: run.id, engine})});
    return totals;
}

module.exports = {captureHtml, auditedUrl, validateSource, writeReport};
