// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path').posix;
const {adapters, hierarchy} = require('@magelens/core/shared-coverage/v1');
const {isCoverageExcluded} = require('../project.cjs');

const types = {
    php: 'PHP lines', js: 'JavaScript lines', template: 'Template lines', xml: 'XML lines'
};

const attributionKeys = {php: 'php', js: 'javascript', template: 'templates', xml: 'xml'};
const emptyDimension = () => ({lines: new Map()});

function phpDimension(lines) {
    const mapped = new Map(Object.entries(lines).map(([line, hits]) => [Number(line), {hits}]));
    return {lines: mapped, select: hits => ({lines: new Map([...mapped.keys()].map(line => [line, {hits: Number(Boolean(hits[line]))}]))})};
}

function javascriptDimension(data, warnings) {
    if (!data) {
        warnings.push('JavaScript measurement is missing.');
        return emptyDimension();
    }
    const report = adapters.javascript(data);
    if (report.unmapped) warnings.push(`${report.unmapped} JavaScript statements have no original starting line.`);
    const select = hits => {
        const selectCounters = type => Object.fromEntries(Object.keys(data[type]).map(id => [id, hits[`${type}:${id}`] || 0]));
        const branches = Object.fromEntries(Object.entries(data.b).map(([id, paths]) => [id, paths.map((_, index) => hits[`b:${id}:${index}`] || 0)]));
        return adapters.javascript({...data, s: selectCounters('s'), f: selectCounters('f'), b: branches});
    };
    return {...report, select};
}

function templateLines(statements, baseline = {}) {
    const lines = Object.fromEntries(Object.keys(baseline).map(line => [line, {hits: 0, statements: 0, covered: 0}]));
    for (const statement of statements) {
        if (!statement.start?.line) continue;
        const line = lines[statement.start.line] ??= {hits: 0, statements: 0, covered: 0};
        line.hits += statement.hits;
        line.statements++;
        line.covered += Number(statement.hits > 0);
    }
    return lines;
}

function templateDimension(entry, records) {
    const report = adapters.template(entry, records);
    // An attempt can narrow observations, but cannot supply a missing baseline.
    if (!records) return {...report, inventoryOnly: true};
    const select = hits => {
        const counters = Object.fromEntries(['statements', 'functions', 'branches'].map(type => [type, (entry[type] || [])
            .map(item => ({...item, hits: hits[item.id] || 0}))]));
        return {...adapters.template({...entry, ...counters, lineHits: templateLines(counters.statements, entry.lineHits)}, records), presence: null};
    };
    return {...report, select};
}

function templateDimensions(entry, records, warnings) {
    if (!entry) {
        warnings.push('Template measurement is missing.');
        return {template: emptyDimension()};
    }
    warnings.push(...adapters.template(entry, records, false).warnings);
    const inline = item => item.id?.startsWith('script:');
    const types = ['statements', 'functions', 'branches'];
    const only = predicate => {
        const counters = Object.fromEntries(types.map(type => [type, (entry[type] || []).filter(predicate)]));
        return {...entry, ...counters, lineHits: templateLines(counters.statements)};
    };
    if (!types.some(type => entry[type]?.some(inline))) return {template: templateDimension(entry, records)};
    return {
        js: {...templateDimension(only(inline), records), presence: null, attribution: 'templates'},
        template: templateDimension(only(item => !inline(item)), records)
    };
}

function xmlDimension(entry, warnings) {
    const {lines, unmeasured} = adapters.xml(entry);
    if (entry.reason) warnings.push(entry.reason);
    if (unmeasured) warnings.push(`${unmeasured} XML ${unmeasured === 1 ? 'line is' : 'lines are'} unmeasured.`);
    const declarations = new Map();
    for (const item of entry.declarations) {
        if (item.state === 'unmeasured') continue;
        for (let number = item.startLine; number <= (item.highlightEndLine ?? item.endLine); number++) {
            const ids = declarations.get(number) ?? [];
            ids.push(item.id);
            declarations.set(number, ids);
        }
    }
    return {lines, select: hits => {
        const byDeclaration = new Map();
        for (const [unit, count] of Object.entries(hits)) {
            const id = unit.split('@')[0];
            byDeclaration.set(id, (byDeclaration.get(id) || 0) + count);
        }
        return {lines: new Map([...lines].map(([number, line]) => {
            if (line.state === 'unmeasured' || line.state === 'neutral') return [number, line];
            const counts = (declarations.get(number) || []).map(id => byDeclaration.get(id) || 0);
            const hits = counts.reduce((total, count) => total + count, 0);
            return [number, {hits, state: !hits ? 'uncovered' : counts.includes(0) ? 'partial' : 'covered'}];
        }))};
    }};
}

function scopedFile(file, dimensions) {
    const lines = hierarchy.combineLines(Object.values(dimensions).map(dimension => dimension.lines));
    return {...file, dimensions, lines, ...hierarchy.lineTotals(lines)};
}

function attemptFile(file, hits) {
    const dimensions = Object.fromEntries(Object.entries(file.dimensions).map(([type, dimension]) => [type,
        dimension.select?.(hits[dimension.attribution ?? attributionKeys[type]] || {}) ?? dimension]));
    return scopedFile(file, dimensions);
}

function buildCoverage({run, php, javascript, scope, templates, xml = [], xmlWarnings = []}) {
    const scripts = new Map(scope.included.map(entry => [entry.path, entry.coveragePath]));
    const templateEntries = new Map(templates.templates.map(entry => [entry.path, entry]));
    const xmlEntries = new Map(xml.map(entry => [entry.path, entry]));
    const xmlWarningsByFile = new Map();
    for (const {path: file, reason, area} of xmlWarnings) {
        if (!reason) continue;
        const warnings = xmlWarningsByFile.get(file) ?? [];
        warnings.push(area ? `${reason} (${area})` : reason);
        xmlWarningsByFile.set(file, warnings);
    }
    const excludedScripts = new Set((scope.excluded || []).map(entry => entry.path));
    const files = [];
    for (const source of Object.keys(run.sources).sort()) {
        const file = source.slice('src/'.length);
        const extension = path.extname(file).slice(1);
        const included = ['php', 'phtml', 'js', 'html'].includes(extension) || xmlEntries.has(file);
        if (!included || isCoverageExcluded(file) || excludedScripts.has(file)) continue;

        const dimensions = {};
        const warnings = [];
        if (extension === 'php' || extension === 'phtml') {
            if (!Object.hasOwn(php, file)) warnings.push('PHP line measurement is missing.');
            dimensions.php = phpDimension(php[file] || {});
        }
        if (extension === 'js') dimensions.js = javascriptDimension(javascript[scripts.get(file)], warnings);
        if (extension === 'html' || templateEntries.has(file)) {
            Object.assign(dimensions, templateDimensions(templateEntries.get(file), templates.records, warnings));
        }
        if (xmlEntries.has(file)) {
            dimensions.xml = xmlDimension(xmlEntries.get(file), warnings);
            warnings.push(...(xmlWarningsByFile.get(file) || []));
        }
        files.push(scopedFile({path: file, extension, warnings: [...new Set(warnings)]}, dimensions));
    }
    const totals = Object.fromEntries(Object.keys(types).map(type => [type, {covered: 0, total: 0}]));
    for (const file of files) for (const [type, {lines}] of Object.entries(file.dimensions)) {
        const counts = hierarchy.lineTotals(lines);
        totals[type].covered += counts.covered;
        totals[type].total += counts.total;
    }
    const directories = hierarchy.directoryTotals(files);
    return {files, directories, totals, overall: directories.get('')};
}

module.exports = {buildCoverage, scopedFile, attemptFile, types};
