// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path').posix;
const {adapters, link, metric, render, writePage, writeStyles} = require('@magelens/core/shared-coverage/v1');
const {familyOutcomes} = require('../xml-family-report.cjs');
const {layoutObservations} = require('../xml-report/layout/index.cjs');
const {headings, coverageHeadings, metricCell, sourceBody} = require('./collectors.cjs');
const localTemplate = require('./template.cjs');

const reportTitle = 'XML configuration coverage';
const lineLabel = ({startLine, endLine}) => startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`;
const coverageLabel = ({covered, total}) => total ? `${covered}/${total} (${metric(covered, total).text})` : 'N/A';
const areaText = (...parts) => parts.filter(Boolean).join(' · ');

function preferences(item, files, file, action) {
    return Object.entries(item.areas).map(([area, outcome]) => {
        const status = outcome.status === 'eligible'
            ? (outcome.hits ? action[0].toUpperCase() + action.slice(1) : 'Uncovered') : `Unmeasured · ${outcome.status}`;
        const entry = {state: outcome.state, label: areaText(area, status), effective: outcome.resolved, reason: outcome.reason};
        if (action === 'applied' && outcome.hits) {
            const types = [...new Set(item.evidence.filter(event => event.area === area).map(event => event.requested))].sort();
            if (types.length) entry.requests = {types, title: `Applied for ${types.length} requested ${types.length === 1 ? 'type' : 'types'}`};
        }
        const origin = outcome.origin;
        if (outcome.status === 'overridden' && origin) {
            const local = files.has(origin.path);
            entry.origin = {label: local ? 'Effective source' : 'Effective source outside this report',
                text: areaText(origin.path, lineLabel(origin)), href: local ? link(file, origin.path + '.html') + '#L' + origin.startLine : ''};
            if (outcome.effectiveReplacement !== outcome.resolved) entry.replacement = outcome.effectiveReplacement;
            entry.reason = '';
        }
        return entry;
    });
}

function configurationNotes(item) {
    const notes = [item.reason].filter(Boolean);
    if (item.hits) notes.push(item.effectiveAtStart === false
        ? 'Initially overridden or shadowed. Observed as the XML source during collection.'
        : 'Observed as the XML source during collection.');
    else if (item.supported) notes.push(item.effectiveAtStart ? 'Effective at the start' : 'Shadowed or externally overridden at the start');
    return notes;
}

function declarationRow(item, files, file, diFamilies) {
    const href = '#L' + item.startLine;
    const note = 'Original ' + lineLabel(item);
    const name = {text: item.path, href, note};
    if (item.effects) {
        const notes = [item.reason, ...familyOutcomes(item).map(({type, state, outcomes}) =>
            areaText(type, state, ...outcomes.map(outcome => areaText(outcome.area, outcome.outcome, outcome.reason))))].filter(Boolean);
        return {cells: [name, {text: areaText(item.state, item.outcome), html: localTemplate('xml-declaration', {notes})}]};
    }
    if (item.family === 'preferences' || Object.hasOwn(diFamilies, item.family)) {
        const binding = item.binding;
        const parameter = binding.declaringType && binding.argument
            ? '$' + binding.argument + (binding.items || []).map(key => `[${JSON.stringify(key)}]`).join('') : '';
        const lifetime = item.family === 'lifecycles' ? (binding.shared ? 'Shared instance' : 'New instance') : '';
        return {cells: [
            {html: localTemplate('xml-declaration', {binding: {href, type: binding.declaringType || binding.requested, parameter, lifetime,
                replacement: !binding.declaringType && binding.replacement, note}})},
            {html: localTemplate('xml-declaration', {areas: {entries: preferences(item, files, file, diFamilies[item.family]?.action || 'resolved')}})}
        ]};
    }
    if (item.family === 'layout') {
        const notes = item.evidence.map(event => areaText(event.type.replace(/^layout-/, '').replaceAll('-', ' '),
            layoutObservations.has(event.type) && 'observed fact', event.theme));
        if (item.reason) notes.push(item.reason);
        return {cells: [{...name, note: lineLabel(item)}, {text: item.state, html: localTemplate('xml-declaration', {notes})}]};
    }
    const notes = item.areas ? Object.entries(item.areas).flatMap(([area, outcome]) => {
        const callbacks = [...Object.values(outcome.callbacks || {}), ...Object.values(outcome.unmeasuredCallbacks || {})];
        return [areaText(area, outcome.status === 'eligible' ? outcome.state : outcome.status, outcome.reason),
            ...callbacks.map(callback => areaText(`${callback.subject}::${callback.method}`, callback.phase, callback.state,
                callback.ambiguousEntry && 'entry could not be confirmed for a TypeError', callback.reason))];
    }) : item.family === 'config' ? configurationNotes(item)
        : [item.reason || (item.effective ? 'effective' : 'shadowed or externally overridden')];
    const type = {events: 'Observer execution', plugins: 'Plugin execution'}[item.family] || item.state;
    return {cells: [{...name, note: `${item.declaredScope.type} ${item.declaredScope.code} · lines ${item.startLine}–${item.endLine}`},
        {text: type, html: localTemplate('xml-declaration', {notes})}]};
}

function reportDetails(result, diFamilies) {
    const metrics = [
        ['Layout declarations', result.layout],
        ['Observer registrations by area', result.observers],
        ['Plugin registrations by area', result.plugins],
        ['Preferences by area', result.preferences],
        ...Object.values(diFamilies).map(({key, title}) => [`${title} by area`, result[key]])
    ];
    const rows = metrics.filter(([, counts]) => counts?.total).map(([label, counts]) => ({heading: {label}, cells: [{text: coverageLabel(counts)}]}));
    const breakdown = rows.length ? render('details', {title: 'Coverage by declaration type',
        content: render('table', {headings: headings(['Type', 'Covered']), rows})}) : '';
    return breakdown + render('overview', {links: [{href: 'coverage.json', label: 'Coverage data (JSON)'}]});
}

function breadcrumbs(file, directory) {
    return [
        {href: '../' + link(file, 'index.html') + '#by-language', label: 'Coverage report'},
        ...(file === 'index.html' ? [] : [{href: link(file, 'index.html'), label: 'All XML files'}]),
        ...directory.split('/').filter(Boolean).map((label, index, parts) => ({
            label, href: link(file, path.join(...parts.slice(0, index + 1), 'index.html'))
        }))
    ];
}

function writeXmlPages(result, sources, directory, diFamilies) {
    writeStyles(directory);
    const directories = new Map();
    function getDirectory(name) {
        if (!directories.has(name)) directories.set(name, {entries: new Map(), covered: 0, total: 0, unmeasured: 0});
        return directories.get(name);
    }
    getDirectory('');
    const files = new Set(result.files.map(file => file.path));
    for (const file of result.files) {
        const reportFile = file.path + '.html';
        const parts = file.path.split('/');
        const filename = parts.pop();
        const parent = parts.join('/');
        const rows = file.declarations.filter(item => item.family !== 'layout' ||
            item.supported || !['file-selection', 'schema-hint', 'instruction'].includes(item.layout.kind))
            .map(item => declarationRow(item, files, reportFile, diFamilies));
        const details = rows.length ? render('details', {title: 'Declaration details',
            content: render('table', {headings: headings(['Declaration', 'Outcome']), rows})}) : '';
        const {lines, unmeasured} = adapters.xml(file);
        writePage(directory, reportFile, {title: file.path, heading: filename, breadcrumbs: breadcrumbs(reportFile, parent),
            body: localTemplate('xml-source', {coverage: coverageLabel(file), uncovered: file.total - file.covered, unmeasured,
                reason: file.reason, source: sourceBody(sources[file.path].toString(), lines), details})});
        getDirectory(parent).entries.set(reportFile, {label: filename, counts: {covered: file.covered, total: file.total, unmeasured}});
        for (;;) {
            const name = parts.join('/');
            const current = getDirectory(name);
            current.covered += file.covered;
            current.total += file.total;
            current.unmeasured += unmeasured;
            if (!parts.length) break;
            const child = parts.pop();
            getDirectory(parts.join('/')).entries.set(path.join(name, 'index.html'), {label: child + '/', counts: current});
        }
    }
    const tableHeadings = [...coverageHeadings(['Measured lines']), ...headings(['Uncovered', 'Unmeasured'])];
    for (const [name, totals] of directories) {
        const file = path.join(name, 'index.html');
        const row = (label, counts, href) => ({heading: {label, href}, cells: [metricCell(counts),
            {text: counts.total - counts.covered}, {text: counts.unmeasured}]});
        const rows = [row('Total', totals), ...[...totals.entries].sort(([, a], [, b]) => a.label.localeCompare(b.label))
            .map(([target, entry]) => row(entry.label, entry.counts, link(file, target)))];
        writePage(directory, file, {title: name || reportTitle, heading: name ? path.basename(name) : reportTitle,
            breadcrumbs: breadcrumbs(file, name ? path.dirname(name).replace(/^\.$/, '') : ''),
            body: render('table', {headings: tableHeadings, rows}) +
                render('overview', {intro: 'A line is covered when at least one declaration on it was observed. Unmeasured lines are outside the percentage. N/A means no measured lines.'}) +
                (name ? '' : reportDetails(result, diFamilies))});
    }
}

module.exports = {writeXmlPages};
