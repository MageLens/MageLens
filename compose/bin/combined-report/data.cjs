// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path').posix;
const {adapters} = require('@magelens/core/shared-coverage/v1');
const {isCoverageExcluded} = require('../project.cjs');

const types = {
    php: 'PHP executable lines',
    js: 'JavaScript mapped lines',
    template: 'Template executable lines',
    xml: 'XML configuration lines'
};

function addCounts(target, counts) {
    target.covered += counts.covered;
    target.total += counts.total;
}

function lineCounts(lines) {
    return {covered: [...lines.values()].filter(Boolean).length, total: lines.size};
}

function markLine(lines, number, hit) {
    lines.set(number, lines.get(number) || Boolean(hit));
}

function javascriptDimension(data, warnings) {
    if (!data) {
        warnings.push('JavaScript measurement is missing.');
        return {lines: new Map(), native: {}};
    }
    const {lines, metrics, unmapped} = adapters.javascript(data);
    if (unmapped) warnings.push(`${unmapped} JavaScript statements have no original starting line.`);
    return {
        lines: new Map([...lines].map(([line, counts]) => [line, counts.hits > 0])),
        native: Object.fromEntries(Object.entries(metrics).map(([label, counts]) => [`JavaScript ${label.toLowerCase()}`, counts]))
    };
}

function templateDimension(entry, records, warnings) {
    if (!entry) {
        warnings.push('Template measurement is missing.');
        return {lines: new Map(), native: {}};
    }
    const result = adapters.template(entry, records);
    warnings.push(...result.warnings);
    return {
        lines: new Map([...result.lines].map(([line, counts]) => [line, counts.hits > 0])),
        native: entry.instrumented && records ? {
            ...Object.fromEntries(Object.entries(result.metrics).filter(([label]) => label !== 'Lines')
                .map(([label, counts]) => [`Template ${label.toLowerCase()}`, counts])),
            'DOM presence': result.presence
        } : {}
    };
}

function xmlDimension(entry, warnings) {
    const lines = new Map();
    const unmeasured = new Set();
    for (const [line, {state}] of Object.entries(entry.lines)) {
        if (state === 'unmeasured') unmeasured.add(Number(line));
        if (state === 'covered' || state === 'uncovered') lines.set(Number(line), state === 'covered');
    }
    if (entry.reason) warnings.push(entry.reason);
    if (unmeasured.size) warnings.push(`${unmeasured.size} XML ${unmeasured.size === 1 ? 'line is' : 'lines are'} unmeasured.`);
    return {lines, unmeasured};
}

function buildCoverage({run, php, javascript, scope, templates, xml = []}) {
    const scripts = new Map(scope.included.map(entry => [entry.path, entry.coveragePath]));
    const templateEntries = new Map(templates.templates.map(entry => [entry.path, entry]));
    const xmlEntries = new Map(xml.map(entry => [entry.path, entry]));
    const excludedScripts = new Set((scope.excluded || []).map(entry => entry.path));
    const files = [];
    const totals = Object.fromEntries(Object.keys(types).map(type => [type, {covered: 0, total: 0}]));
    const directories = new Map([['', {path: '', covered: 0, total: 0, files: 0, partial: 0}]]);
    for (const source of Object.keys(run.sources).sort()) {
        const file = source.slice('src/'.length);
        const extension = path.extname(file).slice(1);
        const included = ['php', 'phtml', 'js', 'html'].includes(extension) || xmlEntries.has(file);
        if (!included || isCoverageExcluded(file) || excludedScripts.has(file)) continue;

        const dimensions = {};
        const warnings = [];
        if (extension === 'php' || extension === 'phtml') {
            const measured = Object.hasOwn(php, file);
            if (!measured) warnings.push('PHP line measurement is missing.');
            dimensions.php = {lines: new Map(Object.entries(measured ? php[file] : {}).map(([line, hit]) => [Number(line), hit]))};
        }
        if (extension === 'js') {
            const key = scripts.get(file);
            dimensions.js = javascriptDimension(key && javascript[key], warnings);
        }
        // PHP-only PHTML is intentionally absent from the template inventory.
        if (extension === 'html' || templateEntries.has(file)) {
            dimensions.template = templateDimension(templateEntries.get(file), templates.records, warnings);
        }
        if (xmlEntries.has(file)) dimensions.xml = xmlDimension(xmlEntries.get(file), warnings);
        const lines = new Map();
        for (const [type, dimension] of Object.entries(dimensions)) {
            dimension.counts = lineCounts(dimension.lines);
            addCounts(totals[type], dimension.counts);
            for (const [line, hit] of dimension.lines) markLine(lines, line, hit);
        }
        const counts = lineCounts(lines);
        files.push({path: file, extension, dimensions, warnings, ...counts});
        let directory = file;
        do {
            const separator = directory.lastIndexOf('/');
            directory = separator < 0 ? '' : directory.slice(0, separator);
            if (!directories.has(directory)) directories.set(directory, {path: directory, covered: 0, total: 0, files: 0, partial: 0});
            const entry = directories.get(directory);
            addCounts(entry, counts);
            entry.files++;
            entry.partial += Number(warnings.length > 0);
        } while (directory);
    }
    return {files, directories, totals, overall: directories.get('')};
}

module.exports = {buildCoverage, types};
