// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');

const command = require('@magelens/core/coverage-command/v1');
const {readConfig: readCoverageConfig, readSelection, playwrightSelection} = command;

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
    roots.push(...command.vendorRoots(source, readCoverageConfig()));
    return {roots, modules};
}

function specPatterns() {
    return command.specPatterns('cypress', {
        config: readCoverageConfig(),
        defaults: discover().modules.map(module => `src/${module.root}/Test/Cypress/**/*.cy.js`)
    });
}

function playwrightSpecMatch() {
    return command.playwrightSpecMatch({
        config: readCoverageConfig(),
        defaults: discover().modules.map(module => `src/${module.root}/Test/Playwright/**/*.spec.{js,ts}`)
    });
}

function cypressSelection() {
    const {e2e = {}} = require(path.resolve('cypress.config.cjs'));
    return command.discoverSpecs('cypress', {
        patterns: e2e.specPattern ?? 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}',
        exclude: e2e.excludeSpecPattern ?? '*.hot-update.js'
    });
}

function selectionOptions(selection, run) {
    const plan = selection.grepSpecs ? readSelection('coverage/playwright-selection.json', 'playwright') : undefined;
    return {run, plan};
}

function selectsDemo(runner, specs) {
    const demo = 'src/app/code/MageOS/Blog';
    const [directory, suffix] = runner === 'playwright' ? ['Playwright', '.spec.js'] : ['Cypress', '.cy.js'];
    const samples = ['blog', 'blog-admin', 'shopping/wishlist', 'shopping/compare', 'store/appStateMutation'].map(name => path.resolve(demo, 'Test', directory, name + suffix));
    return fs.existsSync(path.join(demo, '.magelens-demo')) && specs.some(file => samples.includes(path.resolve(file)));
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

module.exports = {discover, files, writeRuntime, writeChanged, nginxConfig, specPatterns, playwrightSpecMatch,
    cypressSelection, withThemeRoots, isCoverageExcluded, readCoverageConfig, selectionOptions};

async function main() {
    const [runner, mode, selectionFile] = process.argv.slice(2);
    if (!['cypress', 'playwright'].includes(runner)) throw new Error('Expected cypress or playwright');
    if (mode === '--read-selection') {
        // Read separately from config output. DDEV reports every non-zero exit as a failure.
        console.log(selectsDemo(runner, readSelection(selectionFile, runner).specs) ? 1 : 0);
        return;
    }
    await command.discoverForCommand(mode === '--write-selection' ? selectionFile : undefined,
        runner === 'playwright' ? playwrightSelection : cypressSelection);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
