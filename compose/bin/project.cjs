// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');

function readCoverageConfig() {
    return fs.existsSync('coverage.config.json') ? JSON.parse(fs.readFileSync('coverage.config.json', 'utf8')) : {};
}

function warmupPaths(fixtures) {
    const paths = ['/'];
    for (const fixture of Object.values(fixtures)) {
        const extra = fixture?.warmupPaths ?? [];
        if (!Array.isArray(extra)) throw new Error('Fixture warmupPaths must be an array of application paths');
        for (const value of extra) {
            if (typeof value !== 'string' || !/^\/(?!\/)[^\\\s]*$/.test(value)) {
                throw new Error('Fixture warmupPaths must contain paths on the application origin');
            }
            paths.push(value);
        }
    }
    return [...new Set(paths)];
}

function readDemoBlog(file) {
    try {
        const blog = JSON.parse(fs.readFileSync(file, 'utf8'))?.Magefan_Blog;
        const paths = blog?.warmupPaths;
        if (Array.isArray(paths) && paths.includes(blog.path) && paths.includes(blog.invalidMarkup?.path) &&
            [blog.invalidMarkup.title, blog.invalidMarkup.body, blog.admin?.path, blog.admin?.username, blog.admin?.password]
                .every(value => typeof value === 'string' && value.trim())) {
            warmupPaths({Magefan_Blog: blog});
            return blog;
        }
    } catch {
        // JSON errors can include the fixture's Admin credentials.
    }
    throw new Error('Missing or invalid Blog sample data. Rerun ./install.sh --demo with the same installation options.');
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

function readSpecSelection(file, runner) {
    const selection = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (selection?.runner !== runner || !Array.isArray(selection.specs) || !selection.specs.length ||
        selection.specs.some(spec => typeof spec !== 'string' || !spec.trim() || spec.includes('\0')) ||
        new Set(selection.specs).size !== selection.specs.length) {
        throw new Error('Invalid browser spec selection');
    }
    return selection.specs;
}

function selectsDemo(runner, specs) {
    const demo = 'src/app/code/Magefan/Blog';
    const sample = path.resolve(demo, runner === 'playwright' ? 'Test/Playwright/blog.spec.js' : 'Test/Cypress/blog.cy.js');
    return fs.existsSync(path.join(demo, '.magelens-demo')) && specs.some(file => path.resolve(file) === sample);
}

async function playwrightSpecFiles() {
    // Use the pinned Playwright runner's config and file matcher. Unlike test --list,
    // file discovery never evaluates a spec that may need prepared fixture data.
    const {configLoader} = require('playwright/lib/common');
    const {projectUtils} = require('playwright/lib/runner');
    const config = await configLoader.loadConfigFromFile('playwright.config.cjs');
    const cache = new Map();
    const specs = new Set();
    for (const project of config.projects) {
        for (const file of await projectUtils.collectFilesForProject(project, cache)) specs.add(file);
    }
    return [...specs];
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
    writeChanged('.runtime/project.json', JSON.stringify(project, null, 2));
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

module.exports = {discover, files, writeRuntime, writeChanged, nginxConfig, specPatterns, playwrightSpecMatch, cypressSpecFiles, noSpecsMessage, withThemeRoots, isCoverageExcluded, readCoverageConfig, warmupPaths, readDemoBlog, playwrightSpecFiles, readSpecSelection};

async function main() {
    const [runner, mode, selectionFile] = process.argv.slice(2);
    if (!['cypress', 'playwright'].includes(runner)) throw new Error('Expected cypress or playwright');
    if (mode === '--read-selection') {
        // Exit 4 denotes a valid, non-demo selection. Config output never carries the decision.
        process.exitCode = selectsDemo(runner, readSpecSelection(selectionFile, runner)) ? 0 : 4;
        return;
    }
    const specs = runner === 'playwright' ? await playwrightSpecFiles() : cypressSpecFiles();
    if (!specs.length) {
        console.log(noSpecsMessage(runner));
        process.exitCode = 3;
        return;
    }
    if (mode === '--write-selection') fs.writeFileSync(selectionFile, JSON.stringify({runner, specs}), {flag: 'wx'});
}

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
