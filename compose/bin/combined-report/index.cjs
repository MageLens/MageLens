// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path').posix;
const {hierarchy, render, renderDirectory, writePage, writeStyles, writeTreeScript} = require('@magelens/core/shared-coverage/v1');
const {inventoryNote} = require('../template-report.cjs');
const {createSourceReader} = require('../share-report-source.cjs');
const {coverageHeadings, metricCell, sourceBody, counterDetails} = require('../report-views/collectors.cjs');
const {types, scopedFile} = require('./data.cjs');

const homeIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" style="display: block; transform: translateY(-1px)"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="m3 10 9-7 9 7 M5 9v11h14V9 M9 20v-7h6v7"/>
</svg>`;

function totalsTable(metrics) {
    return render('table', {headings: coverageHeadings(Object.keys(metrics)),
        rows: [{heading: {label: 'Total'}, cells: Object.values(metrics).map(metricCell)}]});
}

function sourceView(file, source, {listing, overview, style}) {
    const parts = file.path.split('/');
    const breadcrumbs = [{href: overview, label: 'Coverage report'}, {href: listing, label: 'Project root'},
        ...parts.slice(0, -1).map((label, index) => ({href: `${listing}#${encodeURIComponent(parts.slice(0, index + 1).join('/'))}`, label}))];
    const dimensions = Object.entries(file.dimensions);
    const notes = [...file.warnings];
    if (dimensions.length > 1) notes.push('Hit counts combine collector observations. PHP contributes one hit when a line executed.');
    if (file.dimensions.template?.presence) notes.push(`DOM presence: ${file.dimensions.template.presence}`);
    const metrics = dimensions.length === 1 ? {...dimensions[0][1].metrics, Lines: file}
        : {'Overall lines': file, ...Object.fromEntries(dimensions.map(([type, dimension]) => [types[type], hierarchy.lineTotals(dimension.lines)]))};
    const details = dimensions.map(([type, dimension]) => {
        const counters = counterDetails(dimension.counters || []);
        if (dimensions.length === 1 || !dimension.metrics) return counters;
        return render('details', {title: types[type].replace(/ lines$/, '') + ' metrics', content: totalsTable(dimension.metrics) + counters});
    }).join('');
    return {title: file.path, heading: parts.at(-1), breadcrumbs, style,
        body: totalsTable(metrics) + sourceBody(source, file.lines, notes) + details};
}

function directoryView(directories, files, {embedded = false, overviewHref = '../index.html#by-directory'} = {}) {
    return renderDirectory({embedded, overviewHref, directories: [...directories.values()],
        files: embedded ? files.map(file => ({...file, href: 'combined/' + file.href})) : files,
        guide: ['PHP uses executable lines. JavaScript uses the starting lines of mapped statements, including inline scripts. Templates use the starting lines of mapped bindings and expressions. XML uses measured configuration lines.',
            'Each original line counts once. A hit from any included collector covers it. Directory totals sum distinct descendant files. N/A means no measured lines. Limited results have missing or partial measurements.']})
        // Core v0.2.0 renders a text glyph inside this navigation span.
        .replace('<span id="back-home" aria-hidden="true">⌂</span>', `<span id="back-home" aria-hidden="true">${homeIcon}</span>`);
}

function writeTree(files, readSource, {directory, target, title, mode, intro, notes, links, label}) {
    const output = path.join(directory, path.dirname(target));
    const listing = path.basename(target);
    const prefix = listing === 'index.html' ? '' : listing.replace(/\.html$/, '') + '-';
    const overview = `../index.html#by-${mode}`;
    const style = path.dirname(target) === 'combined' ? 'report.css' : '../report.css';
    const viewFiles = files.map((file, index) => {
        const href = `${prefix}source-${index + 1}.html`;
        writePage(output, href, sourceView(file, readSource(file.path), {listing, overview, style}));
        const {path, extension, covered, total, warnings} = file;
        return {path, extension, covered, total, partial: Number(warnings.length > 0), href};
    });
    const directories = hierarchy.directoryTotals(files);
    if (files.some(file => file.dimensions.template?.inventoryOnly || file.dimensions.js?.inventoryOnly)) {
        notes = [...(notes || []), inventoryNote];
    }
    writePage(output, listing, {title, style, breadcrumbs: [{href: overview, label: label || 'Coverage report'}],
        body: render('overview', {intro, notes}) + directoryView(directories, viewFiles, {overviewHref: overview}) + render('overview', {links}),
        scripts: [path.dirname(target) === 'combined' ? 'tree.js' : '../combined/tree.js']});
    return {directories, files: viewFiles};
}

function writeCombinedReport(coverage, directory = 'coverage') {
    const readSource = createSourceReader(process.cwd(), directory);
    const output = path.join(directory, 'combined');
    writeStyles(output);
    writeTreeScript(path.join(output, 'tree.js'));
    return writeTree(coverage.files, readSource, {directory, target: 'combined/index.html', title: 'Coverage by directory', mode: 'directory'});
}

function writeLanguagePages(files, readSource, directory) {
    return [['php', 'php', 'PHP'], ['js', 'js', 'JavaScript'],
        ['template', 'templates', 'Templates'], ['xml', 'xml', 'XML']].map(([type, native, title]) => {
        const target = `combined/language-${type}.html`;
        const scoped = files.filter(file => file.dimensions[type]).map(file => scopedFile(file, {[type]: file.dimensions[type]}));
        const {directories} = writeTree(scoped, readSource, {directory, target, title: `${title} coverage`, mode: 'language',
            links: [{label: `Open native ${title} report`, href: `../${native}/index.html`}]});
        const {covered, total} = directories.get('');
        return {type, label: types[type], href: target, covered, total};
    });
}

module.exports = {writeCombinedReport, directoryView, writeTree, writeLanguagePages};
