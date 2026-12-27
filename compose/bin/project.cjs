// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');

function readCoverageConfig() {
    return fs.existsSync('coverage.config.json') ? JSON.parse(fs.readFileSync('coverage.config.json', 'utf8')) : {};
}

function directories(directory) {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name)).filter(entry => {
        if (entry.isSymbolicLink()) throw new Error(`Symlinked source is unsupported: ${path.join(directory, entry.name)}`);
        return entry.isDirectory();
    }).map(entry => entry.name);
}

function discover(source = 'src') {
    const roots = ['app/code', 'app/design/frontend', 'app/design/adminhtml'].filter(root => {
        const directory = `${source}/${root}`;
        if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink()) throw new Error(`Symlinked source is unsupported: ${directory}`);
        return fs.existsSync(directory) && fs.statSync(directory).isDirectory();
    });
    const modules = directories(`${source}/app/code`).flatMap(vendor => directories(`${source}/app/code/${vendor}`).flatMap(name => {
        const root = `app/code/${vendor}`;
        const directory = `${root}/${name}`;
        const definition = `${source}/${directory}/etc/module.xml`;
        if (!fs.existsSync(definition)) return [];
        const moduleName = fs.readFileSync(definition, 'utf8').match(/<module\b[^>]*\bname=["']([A-Za-z][A-Za-z0-9_]+)["']/)?.[1];
        if (!moduleName) throw new Error(`Missing Magento module name: ${definition}`);
        return [{name: moduleName, root: directory}];
    }));
    for (const root of readCoverageConfig().vendorRoots || []) {
        if (typeof root !== 'string' || !/^vendor\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(root)
            || root.split('/').some(part => part === '.' || part === '..') || roots.some(existing => root === existing || root.startsWith(existing + '/') || existing.startsWith(root + '/'))) {
            throw new Error(`Invalid or overlapping vendor coverage root: ${root}`);
        }
        if (fs.existsSync(`${source}/${root}`)) {
            if (fs.realpathSync(`${source}/${root}`) !== path.resolve(source, root)) throw new Error(`Symlinked source is unsupported: ${root}`);
            roots.push(root);
        }
    }
    return {roots, modules};
}

function specPatterns() {
    return ['cypress/e2e/**/*.cy.js', ...discover().modules.map(module => `src/${module.root}/Test/Cypress/**/*.cy.js`)];
}

function playwrightSpecMatch() {
    const directories = ['playwright/e2e', ...discover().modules.map(module => `src/${module.root}/Test/Playwright`)];
    return directories.map(directory => {
        // Playwright's string patterns can also match copies nested beneath testDir.
        const prefix = (path.resolve(directory) + path.sep).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`^${prefix}.*\\.spec\\.(?:js|ts)$`);
    });
}

function cypressSpecFiles() {
    // Cypress uses Globby for spec discovery, including ordered negated patterns.
    const {sync: matchSpecs} = require('@magelens/cypress-globby');
    const {e2e = {}} = require(path.resolve('cypress.config.cjs'));
    const cwd = process.cwd();
    const prefix = path.join(cwd, path.sep);
    const patterns = [].concat(e2e.specPattern ?? 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}');
    const excludes = [].concat(e2e.excludeSpecPattern ?? '*.hot-update.js');
    if (!cwd.includes('node_modules') && !patterns.some(pattern => pattern.includes('node_modules'))) {
        excludes.push('**/node_modules/**');
    }
    const globs = patterns.map(pattern => {
        const relative = pattern.startsWith(prefix) ? pattern.slice(prefix.length) : pattern;
        return relative.split(path.sep).join('/');
    });
    const specs = matchSpecs(globs, {cwd, absolute: true, onlyFiles: true, ignore: excludes})
        .map(file => path.relative(cwd, file).split(path.sep).join('/'));
    return [...new Set(specs)].sort();
}

function readSelection(file, runner) {
    const selection = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (selection?.runner !== runner || !Array.isArray(selection.specs) || !selection.specs.length ||
        selection.specs.some(spec => typeof spec !== 'string' || !spec.trim() || spec.includes('\0')) ||
        new Set(selection.specs).size !== selection.specs.length) {
        throw new Error('Invalid browser spec selection');
    }
    return selection;
}

function readSpecSelection(file, runner, run) {
    return expectedSpecs(readSelection(file, runner), run);
}

function expectedSpecs(selection, run) {
    if (run === undefined || selection.runner !== 'playwright' || selection.grepSpecs === undefined) return selection.specs;
    if (!Array.isArray(selection.grepSpecs)) throw new Error('Invalid Playwright grep selection');
    const plan = readSelection('coverage/playwright-selection.json', 'playwright');
    const discovered = new Set(selection.specs);
    const filtered = new Set(selection.grepSpecs);
    const planned = new Set(plan.specs);
    // Only a file still present and subject to grep in every project can be absent.
    const missing = selection.specs.filter(file => !planned.has(file));
    if (plan.run !== run || plan.specs.some(file => !discovered.has(file)) ||
        missing.some(file => !filtered.has(file) || !fs.existsSync(file))) {
        throw new Error('Invalid Playwright selection for this run');
    }
    return plan.specs;
}

function selectsDemo(runner, specs) {
    const demo = 'src/app/code/MageOS/Blog';
    const [directory, suffix] = runner === 'playwright' ? ['Playwright', '.spec.js'] : ['Cypress', '.cy.js'];
    const samples = ['blog', 'blog-admin', 'shopping/wishlist', 'shopping/compare', 'store/appStateMutation'].map(name => path.resolve(demo, 'Test', directory, name + suffix));
    return fs.existsSync(path.join(demo, '.magelens-demo')) && specs.some(file => samples.includes(path.resolve(file)));
}

async function playwrightSelection() {
    // Use the pinned Playwright runner's config and file matcher. Unlike test --list,
    // file discovery never evaluates a spec that may need prepared fixture data.
    const {configLoader, config: {defaultGrep}} = require('playwright/lib/common');
    const {projectUtils} = require('playwright/lib/runner');
    const config = await configLoader.loadConfigFromFile('playwright.config.cjs');
    const cache = new Map();
    const specs = new Set(), required = new Set();
    for (const project of config.projects) {
        const {grep, grepInvert} = project.project;
        for (const file of await projectUtils.collectFilesForProject(project, cache)) {
            specs.add(file);
            if (grep === defaultGrep && !grepInvert) required.add(file);
        }
    }
    // A file also selected by an unfiltered project must still run.
    const selection = {runner: 'playwright', specs: [...specs]};
    if (required.size !== specs.size) selection.grepSpecs = selection.specs.filter(file => !required.has(file));
    return selection;
}

async function playwrightSpecFiles() {
    return (await playwrightSelection()).specs;
}

function noSpecsMessage(runner) {
    return `No ${runner === 'playwright' ? 'Playwright' : 'Cypress'} tests available`;
}

function isCoverageExcluded(file) {
    const normalized = file.replaceAll('\\', '/');
    return /(?:^|\/)(?:Test|Setup|node_modules|tailwind)\//.test(normalized)
        || /\.[cm]?[jt]s$/.test(normalized) && (/\.(cy|spec)\.[cm]?[jt]s$/.test(normalized)
        || /(?:^|\/)(cypress|playwright)\//.test(normalized));
}

function withThemeRoots(project, themeRoots, source = 'src') {
    if (!Array.isArray(themeRoots)) throw new Error('Expected selected theme directories');
    for (const root of themeRoots) {
        if (typeof root !== 'string' || (!/^app\/design\/(frontend|adminhtml)\/[^/.][^/]*\/[^/.][^/]*$/.test(root) && !project.roots.includes(root))
            || !fs.existsSync(`${source}/${root}/theme.xml`)) {
            throw new Error(`Invalid selected theme directory: ${root}`);
        }
    }
    return {...project, roots: [...new Set([...project.roots.filter(root => root === 'app/code' || root.startsWith('vendor/') && !fs.existsSync(`${source}/${root}/theme.xml`)), ...themeRoots.sort()])]};
}

function files(root) {
    return fs.readdirSync(root, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
        const file = path.join(root, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`Symlinked source is unsupported: ${file}`);
        return entry.isDirectory() ? files(file) : [file];
    });
}

function writeRuntime(project, mountRoots = project.roots) {
    fs.mkdirSync('.runtime', {recursive: true});
    // Theme discovery needs the configured vendor roots even if the previous run selected another theme.
    writeChanged('.runtime/project.json', JSON.stringify({...project, mountRoots}, null, 2));
    const escape = value => value.replace(/[.*+?^${}()|[\]\\~]/g, '\\$&');
    // Keep PHP's startup filter stable. Each request exports only the selected
    // files, so changing themes does not require restarting PHP-FPM.
    const allowed = mountRoots.map(root => escape(`/var/www/html/${root}/`)).join('|') || '(?!)';
    writeChanged('.runtime/coverage.ini', `pcov.directory=/var/www/html\npcov.exclude="~^(?!(?:${allowed}))|/(?:Test|Setup|node_modules|tailwind)/~"\n`);
    const mount = (source, target) => ({type: 'bind', source, target, read_only: true});
    const sources = mountRoots.map(root => mount(`./.runtime/${root}`, `/var/www/html/${root}`));
    // Magento publishes static assets as symlinks in developer mode. Nginx must
    // resolve those links to the same copies PHP used for the first response.
    writeChanged('.runtime/compose.sources.json', JSON.stringify({services: {
        app: {volumes: sources},
        phpfpm: {volumes: [...sources,
            mount('./.runtime/project.json', '/application/project.json'),
            mount('./.runtime/coverage.ini', '/usr/local/etc/php/conf.d/zzz-magelens-scope.ini')
        ]}
    }}, null, 2));
}

function writeChanged(file, content) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) {
        // These files can be bind-mounted: retain their inodes.
        fs.writeFileSync(file, content);
    }
}

function nginxConfig(template, environment = process.env) {
    const defaults = {APPLICATION_PORT: '80', APPLICATION_HTTPS_PORT: '443', RUNNER_VIEW_PORT: environment.CYPRESS_VIEW_PORT || '6080'};
    const ports = Object.entries(defaults).map(([key, fallback]) => [key, environment[key] || fallback]);
    for (const [key, value] of ports) {
        if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error(`Invalid ${key}`);
    }
    if (new Set(ports.map(([, value]) => Number(value))).size !== ports.length) throw new Error('Application and viewer ports must be different');
    return ports.reduce((config, [key, value]) => config.replaceAll(`__${key}__`, String(Number(value))), template);
}

module.exports = {discover, files, writeRuntime, writeChanged, nginxConfig, specPatterns, playwrightSpecMatch, cypressSpecFiles, noSpecsMessage, withThemeRoots, isCoverageExcluded, readCoverageConfig,
    playwrightSpecFiles, playwrightSelection, readSelection, readSpecSelection, expectedSpecs};

async function main() {
    const [runner, mode, selectionFile] = process.argv.slice(2);
    if (!['cypress', 'playwright'].includes(runner)) throw new Error('Expected cypress or playwright');
    if (mode === '--read-selection') {
        // Read separately from config output. DDEV reports every non-zero exit as a failure.
        console.log(selectsDemo(runner, readSpecSelection(selectionFile, runner)) ? 1 : 0);
        return;
    }
    const selection = runner === 'playwright' ? await playwrightSelection() : {runner, specs: cypressSpecFiles()};
    if (!selection.specs.length) {
        console.log(noSpecsMessage(runner));
        process.exitCode = 3;
        return;
    }
    if (mode === '--write-selection') fs.writeFileSync(selectionFile, JSON.stringify(selection), {flag: 'wx'});
}

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
