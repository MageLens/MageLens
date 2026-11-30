// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {adapters, metric, render, versionReportData, writePage, writeStyles} = require('@magelens/core/shared-coverage/v1');
const {createSourceReader} = require('../share-report-source.cjs');
const localTemplate = require('../report-views/template.cjs');
const {types} = require('./data.cjs');

function sourceView(file, source) {
    const parts = file.path.split('/');
    const parent = parts.slice(0, -1);
    const breadcrumbs = [{href: '../index.html#by-directory', label: 'Coverage report'}, {href: 'index.html', label: 'Project root'},
        ...parent.map((label, index) => ({href: 'index.html#' + encodeURIComponent(parts.slice(0, index + 1).join('/')), label}))];
    const dimensions = Object.entries(file.dimensions);
    const metrics = [['Overall line coverage', file], ...dimensions.flatMap(([type, detail]) =>
        [[types[type], detail.counts], ...Object.entries(detail.native || {})])];
    const rows = metrics.map(([label, value]) => ({
        heading: {label}, cells: [typeof value === 'string' ? {text: value} : {text: `${value.covered} / ${value.total} (${metric(value.covered, value.total).text})`}]
    }));
    const lines = adapters.sourceLines(source, number => ({
        cells: dimensions.map(([, dimension]) => {
            if (dimension.unmeasured?.has(number)) return {text: 'Unmeasured', state: 'unmeasured'};
            if (!dimension.lines.has(number)) return {text: '—', state: 'neutral'};
            if (dimension.lines.get(number)) return {text: 'Covered', state: 'covered'};
            return {text: 'Uncovered', state: 'uncovered'};
        })
    }));
    return {title: file.path, heading: parts.at(-1), breadcrumbs, body: localTemplate('directory-source', {
        parent: 'index.html#' + encodeURIComponent(parent.join('/')),
        metrics: render('table', {headings: [{label: 'Coverage dimension', className: 'name'}, {label: 'Covered / measured'}], rows}),
        source: render('source', {columns: dimensions.map(([type]) => types[type]), lines, notes: file.warnings})
    })};
}

function directoryView(coverage, files, embedded) {
    const data = JSON.stringify(versionReportData({
        embedded, directories: [...coverage.directories.values()],
        files: [...files.values()].map(file => ({...file, href: embedded ? 'combined/' + file.href : file.href}))
    })).replaceAll('<', '\\u003c');
    return localTemplate('directory', {embedded, data, table: render('table', {
        label: 'Directory coverage', bodyId: 'entries',
        headings: [{label: 'Name', className: 'name'}, {label: 'Covered / eligible lines'}, {label: 'Coverage'}, {label: 'Measurement'}]
    })});
}

function writeCombinedReport(coverage, directory = 'coverage') {
    const output = path.join(directory, 'combined');
    const readSource = createSourceReader(process.cwd(), directory);
    writeStyles(output);
    const files = new Map(coverage.files.map((file, index) => {
        const href = `source-${index + 1}.html`;
        writePage(output, href, sourceView(file, readSource(file.path)));
        const {path, extension, covered, total, warnings} = file;
        return [path, {path, extension, covered, total, partial: Number(warnings.length > 0), href}];
    }));
    writePage(output, 'index.html', {title: 'Coverage by directory', breadcrumbs: [{href: '../index.html#by-directory', label: 'Coverage report'}],
        body: directoryView(coverage, files, false), scripts: ['tree.js']});
    fs.copyFileSync(path.join(__dirname, 'tree.js'), path.join(output, 'tree.js'));
    return files;
}

module.exports = {writeCombinedReport, directoryView};
