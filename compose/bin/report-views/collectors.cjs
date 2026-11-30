// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const nativePath = require('node:path');
const {posix: path} = nativePath;
const parent = file => path.dirname(file) === '.' ? '' : path.dirname(file);
const {createHash} = require('node:crypto');
const {adapters, link, metric, render, writePage, writeStyles} = require('@magelens/core/shared-coverage/v1');

const headings = labels => labels.map((label, index) => ({label, className: index === 0 ? 'name' : ''}));
const metricCell = ({covered, total, percent, pct}) => ({metric: metric(covered, total, total ? (percent ?? pct ?? covered / total * 100) : null)});
const countCells = metrics => Object.values(metrics).map(metricCell);
const coverageHeadings = labels => [{label: 'Name', className: 'name'}, ...labels.map(label => ({label, span: 3}))];

function sourceBody(source, lines) {
    return render('source', {columns: ['Hits'], lines: adapters.sourceLines(source, number => {
        const {state, hits} = adapters.lineState(lines.get(number));
        return {state, cells: [{state, text: hits ?? ''}]};
    })});
}

function counterDetails(counters) {
    if (!counters.length) return '';
    const rows = counters.map(({kind, label, line, column, hits}) => ({
        heading: {label: kind, note: label},
        cells: [{text: line ? [line, column ?? null].filter(value => value !== null).join(':') : 'Unmapped',
            href: line ? '#L' + line : null}, {text: hits}]
    }));
    return render('details', {title: 'Executable units', content: render('table', {headings: headings(['Unit', 'Original location', 'Hits']), rows})});
}

function directoryTree(files) {
    const directories = new Map([['', {children: new Set(), files: []}]]);
    for (const file of files) {
        const parts = file.path.split('/');
        parts.pop();
        const parents = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
        for (const [index, name] of parents.entries()) {
            directories.get(parents[index - 1] || '').children.add(name);
            if (!directories.has(name)) directories.set(name, {children: new Set(), files: []});
        }
        directories.get(parents.at(-1) || '').files.push(file);
    }
    return directories;
}

function writeCollector(output, report) {
    writeStyles(output);
    const directories = directoryTree(report.files);
    const breadcrumbs = (file, directory) => [
        {href: '../' + link(file, 'index.html') + '#by-language', label: 'Coverage report'},
        ...(file === 'index.html' ? [] : [{href: link(file, 'index.html'), label: report.title}]),
        ...directory.split('/').filter(Boolean).map((label, index, parts) => ({
            label, href: link(file, report.directoryFile(parts.slice(0, index + 1).join('/')))
        }))
    ];
    const totals = new Map();
    const directoryCounts = new Map();
    for (const [directory, {children, files}] of [...directories].reverse()) {
        const metrics = {};
        for (const values of [...files.map(file => file.metrics), ...[...children].map(child => totals.get(child))]) {
            for (const [label, {covered, total}] of Object.entries(values)) {
                const metric = metrics[label] ??= {covered: 0, total: 0};
                metric.covered += covered;
                metric.total += total;
            }
        }
        directoryCounts.set(directory, files.length + [...children].reduce((count, child) => count + directoryCounts.get(child), 0));
        totals.set(directory, Object.fromEntries(report.labels.map(label => [label, metrics[label] ?? {covered: 0, total: 0}])));
    }

    const table = (file, groups, files, values, allFiles = false) => render('table', {
        headings: coverageHeadings(report.labels),
        rows: [
            {heading: {label: 'Total'}, cells: countCells(values)},
            ...[...groups].sort().map(directory => ({heading: {label: path.basename(directory) + '/', href: link(file, report.directoryFile(directory))},
                cells: countCells(totals.get(directory))})),
            ...[...files].sort((a, b) => a.path.localeCompare(b.path)).map(entry => ({
                heading: {label: allFiles ? entry.path : path.basename(entry.path), href: entry.page && link(file, entry.page), note: entry.note},
                cells: countCells(entry.metrics)
            }))
        ]
    });
    for (const [directory, {children, files}] of directories) {
        const file = report.directoryFile(directory);
        writePage(output, file, {title: directory || report.title, heading: directory ? path.basename(directory) : report.title,
            breadcrumbs: breadcrumbs(file, directory ? parent(directory) : ''),
            body: table(file, children, files, directory ? totals.get(directory) : report.metrics) + (!directory ? report.notes : '')});
    }
    for (const entry of report.files.filter(file => file.page)) {
        const directory = parent(entry.path);
        writePage(output, entry.page, {title: entry.path, heading: path.basename(entry.path), breadcrumbs: breadcrumbs(entry.page, directory),
            body: table(entry.page, [], [], entry.metrics) + report.detail(entry)});
    }
    if (report.allFiles) {
        writePage(output, 'all.html', {title: 'All template files', breadcrumbs: breadcrumbs('all.html', ''),
            body: table('all.html', [], report.files, report.metrics, true) + report.notes});
    }
    return [...directories.keys()].sort((a, b) => a.localeCompare(b)).map(directory => ({
        path: directory, report: report.directoryFile(directory), metrics: totals.get(directory),
        unsupported: totals.get(directory)['DOM presence'] ? directoryCounts.get(directory) - totals.get(directory)['DOM presence'].total : 0
    }));
}

function writeJavascript(output, coverage, summary, group, readSource) {
    const labels = ['Statements', 'Functions', 'Branches', 'Lines'];
    const metrics = totals => Object.fromEntries(labels.map(label => [label, totals[label.toLowerCase()]]));
    const files = coverage.files().map(absolute => {
        const source = nativePath.relative('src', absolute).split(nativePath.sep).join('/');
        const native = coverage.fileCoverageFor(absolute);
        return {path: source, page: source + '.html', data: native.data, metrics: metrics(native.toSummary().toJSON())};
    });
    const title = {all: 'JavaScript coverage', application: 'Application JavaScript coverage', libraries: 'Bundled library coverage'}[group];
    writeCollector(output, {title, labels, files, metrics: metrics(summary),
        directoryFile: directory => path.join(directory, 'index.html'),
        notes: render('overview', {intro: 'Statements are the headline metric. Source highlights show the starting lines of mapped statements.'}),
        detail: file => {
            const {lines, counters, unmapped} = adapters.javascript(file.data);
            const note = unmapped ? `${unmapped} statements have no original starting line.` : '';
            return render('overview', {intro: note}) + sourceBody(readSource(file.path), lines) + counterDetails(counters);
        }});
}

function templateDom(entries) {
    const eligible = entries.filter(entry => entry.instrumented);
    const covered = eligible.filter(entry => entry.status === 'observed').length;
    return {total: eligible.length, covered, percent: eligible.length ? Math.round(covered / eligible.length * 10000) / 100 : null};
}

function writeTemplates(output, report) {
    const labels = ['Lines', 'Statements', 'Functions', 'Branches', 'DOM presence'];
    const directoryFile = directory => directory
        ? `directories/${createHash('sha256').update(directory).digest('hex').slice(0, 32)}.html` : 'index.html';
    const fileMetric = entry => ({
        Lines: entry.lineSummary, Statements: entry.statementSummary, Functions: entry.functionSummary,
        Branches: entry.branchSummary, 'DOM presence': templateDom([entry])
    });
    const files = report.templates.map(entry => ({path: entry.path, page: entry.instrumented ? `files/${entry.id}.html` : null,
        entry, metrics: fileMetric(entry), note: [entry.engines?.join(', ') || entry.kind, entry.status,
            ...adapters.template(entry, report.records, false).warnings].filter(Boolean).join(' · ')}));
    const metrics = {Lines: report.lines, Statements: report.statements, Functions: report.functions, Branches: report.branches,
        'DOM presence': templateDom(report.templates)};
    const scripts = report.scripts;
    const notes = scripts ? [`Inline scripts: ${scripts.instrumented} instrumented · ${scripts.unsupported.length} unsupported · ${scripts.generated.length} PHP-generated fragments without a static map.`] : [];
    const directories = writeCollector(output, {title: 'Magento template coverage', labels, files, metrics, directoryFile, allFiles: true,
        notes: render('overview', {intro: report.records ? 'Execution covers the starting lines of measured expressions and inline scripts. DOM presence is separate.' :
            'Template inventory only. No observation records were collected.', notes, links: [{label: 'All template files', href: 'all.html'},
                {label: 'Template coverage data (JSON)', href: 'coverage-summary.json'}]}),
        detail: file => {
            const {entry} = file;
            const {lines, counters, warnings, presence, generated} = adapters.template(entry, report.records);
            const references = generated.map(fragment => ({
                heading: {label: fragment.status, note: fragment.reason},
                cells: [{text: fragment.line, href: '#L' + fragment.line},
                    {links: (fragment.targets || []).map(target => ({href: link(file.page, `files/${target.id}.html`), text: target.path}))}]
            }));
            return render('overview', {intro: `DOM presence: ${presence} · Engines: ${entry.engines?.join(', ') || entry.kind}`, notes: warnings}) +
                sourceBody(entry.source, lines) + counterDetails(counters) +
                (references.length ? render('details', {title: 'PHP-generated script references',
                    content: render('table', {headings: headings(['Status', 'Line', 'Target']), rows: references})}) : '');
        }});
    return directories.map(({path, report, metrics, unsupported}) => {
        const aggregate = label => {
            const {covered, total} = metrics[label];
            return {total, covered, uncovered: total - covered, percent: total ? Math.round(covered / total * 10000) / 100 : null};
        };
        const {covered, total, percent} = aggregate('DOM presence');
        return {path, report, lines: aggregate('Lines'), statements: aggregate('Statements'), functions: aggregate('Functions'),
            branches: aggregate('Branches'), dom: {covered, total, percent}, unsupported};
    });
}

module.exports = {headings, coverageHeadings, metricCell, sourceBody, writeJavascript, writeTemplates};
