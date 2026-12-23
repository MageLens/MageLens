// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomBytes} = require('node:crypto');
const {setBadgeSection} = require('./badges.cjs');
const {discover, files, writeRuntime, writeChanged, nginxConfig, withThemeRoots, isCoverageExcluded, readCoverageConfig} = require('./project.cjs');
const {createJavascriptScope} = require('./javascript-scope.cjs');
const digest = value => createHash('sha256').update(value).digest('hex');
const browserFile = file => /\.(js|html|phtml)$/.test(file) && !isCoverageExcluded(file);
const baselineFile = '.runtime/js-baseline.json';
const templateFile = '.runtime/template-manifest.json';
const scopeFile = '.runtime/javascript-scope.json';

function applicationFiles(roots = discover().roots) {
    return roots.flatMap(root => files(`src/${root}`));
}

function sourceHashes(roots) {
    return Object.fromEntries(applicationFiles(roots).map(file => [file, digest(fs.readFileSync(file))]));
}

function runtimeHashes(roots, include = () => true) {
    return Object.fromEntries(roots.flatMap(root => {
        const directory = `.runtime/${root}`;
        if (!fs.existsSync(directory)) return [];
        if (fs.realpathSync(directory) !== path.resolve(directory)) throw new Error(`Symlinked source is unsupported: ${directory}`);
        return files(directory).filter(include);
    })
        .map(file => [`src/${path.relative('.runtime', file)}`, digest(fs.readFileSync(file))]));
}

// Bind the prepared copies to this run independently of the reusable instrumentation cache.
function browserDigest(outputs) {
    return digest(JSON.stringify(Object.keys(outputs).sort().map(file => [file, outputs[file]])));
}

function checkBrowserRuntime(run) {
    if (browserDigest(runtimeHashes(run.roots, browserFile)) !== run.browserRuntimeHash) {
        throw new Error('Browser instrumentation changed during collection');
    }
}

function artifactBytes(file, label) {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return;
    if (!stat.isFile()) throw new Error(`Expected a regular ${label} file`);
    return fs.readFileSync(file);
}

function preparedJson(file, expected, label) {
    const bytes = artifactBytes(file, label);
    if (!bytes || digest(bytes) !== expected) throw new Error(`${label} changed during collection`);
    return JSON.parse(bytes);
}

function javascriptBaseline(run) {
    const baseline = preparedJson(baselineFile, run.javascriptBaselineHash, 'JavaScript baseline');
    const nonZero = count => count !== 0;
    const nonZeroBranch = counts => counts.some(nonZero);
    for (const {s, f, b, bT} of Object.values(baseline)) {
        if (Object.values(s).some(nonZero) || Object.values(f).some(nonZero) ||
            Object.values(b).some(nonZeroBranch) || Object.values(bT ?? {}).some(nonZeroBranch)) {
            throw new Error('JavaScript baseline contains non-zero counters');
        }
    }
    return baseline;
}

function prepare({plain = false, runtimeOnly = false, updateReadme = false, themeRoots} = {}) {
    const discovered = discover();
    const project = themeRoots === undefined ? discovered : withThemeRoots(discovered, themeRoots);
    const inputs = sourceHashes(discovered.roots); // Reject symlinks before changing copies.
    const before = runtimeHashes(discovered.roots);
    const scoped = file => project.roots.some(root => file.startsWith(`src/${root}/`));
    const selectedBrowser = Object.keys(inputs).filter(file => scoped(file) && browserFile(file));
    const javascriptScope = createJavascriptScope(Object.keys(inputs).filter(scoped));
    const cachePath = '.runtime/instrumentation.json';
    const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath)) : null;
    const signature = digest(JSON.stringify({roots: project.roots, config: readCoverageConfig(),
        sources: selectedBrowser.map(file => [file, inputs[file]]),
        tools: [__filename, require.resolve('./project.cjs'), require.resolve('./javascript-scope.cjs'), 'package-lock.json',
            ...files(path.dirname(require.resolve('@magelens/magento-template-coverage'))).filter(file => file.endsWith('.js'))
        ].map(file => digest(fs.readFileSync(file)))}));
    const cachedBaseline = artifactBytes(baselineFile, 'JavaScript baseline');
    let javascriptBaselineHash = cachedBaseline && digest(cachedBaseline);
    let templateBytes = artifactBytes(templateFile, 'template manifest');
    const scope = JSON.stringify(javascriptScope, null, 2);
    const cachedScope = artifactBytes(scopeFile, 'JavaScript scope');
    const reuse = !plain && cache?.signature === signature && javascriptBaselineHash && cache.javascriptBaselineHash === javascriptBaselineHash
        && templateBytes && cache.templateManifestHash === digest(templateBytes) && cachedScope?.toString() === scope
        && selectedBrowser.every(file => before[file] === cache.outputs[file]);
    if (!plain && cache && JSON.stringify(cache.mountRoots) !== JSON.stringify(discovered.roots)) {
        throw new Error('Source mount directories changed. Run ./install.sh before running coverage.');
    }
    for (const root of discovered.roots) fs.mkdirSync(`.runtime/${root}`, {recursive: true});
    for (const file of Object.keys(before)) {
        if (!(file in inputs)) fs.rmSync(path.join('.runtime', path.relative('src', file)));
    }
    for (const [file, hash] of Object.entries(inputs)) {
        const expected = reuse && scoped(file) && browserFile(file) ? cache.outputs[file] : hash;
        if (before[file] !== expected) {
            const target = path.join('.runtime', path.relative('src', file));
            fs.mkdirSync(path.dirname(target), {recursive: true});
            fs.copyFileSync(file, target);
        }
    }
    writeRuntime(project, discovered.roots);
    if (fs.existsSync('docker/nginx.conf')) writeChanged('.runtime/nginx.conf', nginxConfig(fs.readFileSync('docker/nginx.conf', 'utf8')));
    if (plain) {
        fs.rmSync(cachePath, {force: true});
        return;
    }
    if (!project.roots.length) throw new Error('No source found in src/app/code or selected themes');
    if (!reuse) {
        const {createInstrumenter} = require('istanbul-lib-instrument');
        const {createManifest, instrument} = require('@magelens/magento-template-coverage');
        const manifest = createManifest({source: 'src', roots: project.roots});
        manifest.templates = manifest.templates.filter(entry => !isCoverageExcluded(entry.path));
        instrument({source: 'src', manifest, mappings: Object.fromEntries(project.roots.map(root => [root, `.runtime/${root}`]))});
        templateBytes = JSON.stringify(manifest, null, 2);
        fs.writeFileSync(templateFile, templateBytes);
        const baseline = {};
        for (const entry of javascriptScope.included) {
            const file = `src/${entry.path}`;
            const instrumenter = createInstrumenter({compact: false, preserveComments: true,
                coverageGlobalScope: 'window', coverageGlobalScopeFunc: false});
            const instrumented = instrumenter.instrumentSync(fs.readFileSync(file, 'utf8'), path.resolve(file));
            fs.writeFileSync(path.join('.runtime', path.relative('src', file)), instrumented);
            baseline[path.resolve(file)] = instrumenter.lastFileCoverage();
        }
        const bytes = JSON.stringify(baseline);
        fs.writeFileSync(baselineFile, bytes);
        javascriptBaselineHash = digest(bytes);
        fs.writeFileSync(scopeFile, scope);
    }
    const after = runtimeHashes(discovered.roots);
    const outputs = Object.fromEntries(selectedBrowser.map(file => [file, after[file]]));
    const templateManifestHash = digest(templateBytes);
    fs.writeFileSync(cachePath, JSON.stringify({signature, mountRoots: discovered.roots, outputs, javascriptBaselineHash, templateManifestHash}));
    console.log(reuse ? 'Reusing unchanged browser instrumentation.' : 'Prepared browser instrumentation.');
    if (runtimeOnly) return;

    fs.mkdirSync('coverage', {recursive: true});
    for (const name of fs.readdirSync('coverage')) fs.rmSync(`coverage/${name}`, {recursive: true, force: true});
    // Warden bind-mounts the JavaScript output directory and DDEV the Cypress screenshots into the runner.
    for (const directory of ['.nyc_output', 'cypress/screenshots']) {
        if (fs.lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) {
            for (const name of fs.readdirSync(directory)) fs.rmSync(path.join(directory, name), {recursive: true, force: true});
        } else {
            fs.rmSync(directory, {force: true});
        }
    }
    fs.rmSync('cypress/videos', {recursive: true, force: true});
    fs.mkdirSync('coverage/raw/templates', {recursive: true});
    const run = {id: randomBytes(16).toString('hex'), runner: process.env.MAGELENS_RUNNER || 'cypress',
        mode: {magelens: process.env.MAGELENS_MODE || null, magento: process.env.MAGENTO_MODE || null}, records: process.env.MAGELENS_RECORDS || null, startedAt: new Date().toISOString(), roots: project.roots,
        sources: Object.fromEntries(Object.entries(inputs).filter(([file]) => scoped(file))),
        browserRuntimeHash: browserDigest(outputs), javascriptBaselineHash, templateManifestHash};
    // The scope is already computed from this run's sources and configuration.
    const scopeBytes = JSON.stringify({run: run.id, ...javascriptScope}, null, 2);
    run.javascriptScopeHash = digest(scopeBytes);
    for (const collector of ['php', 'xml-ui']) {
        const directory = `coverage/raw/${collector}/${run.id}`;
        fs.mkdirSync(directory, {recursive: true, mode: 0o777});
        fs.chmodSync(directory, 0o777);
    }
    fs.writeFileSync('coverage/run.json', JSON.stringify(run, null, 2));
    fs.writeFileSync('coverage/javascript-scope.json', scopeBytes);
    fs.writeFileSync('coverage/template-manifest.json', templateBytes);
    if (updateReadme) setBadgeSection('Coverage has not completed for the current run.');
    console.log(`Prepared fresh coverage run ${run.id}.`);
    // Compose supplies the published port (including its default). Existing-store adapters publish none.
    const viewerPort = process.env.RUNNER_VIEW_PORT || process.env.CYPRESS_VIEW_PORT;
    if (process.env.APPLICATION_DOMAIN && viewerPort) console.log(`Watch tests at https://${process.env.APPLICATION_DOMAIN}:${viewerPort}/`);
}

if (require.main === module) {
    const themeOption = process.argv.indexOf('--theme-roots');
    prepare({plain: process.argv.includes('--plain'), runtimeOnly: process.argv.includes('--runtime-only'),
        updateReadme: process.argv.includes('--update-readme'),
        themeRoots: themeOption < 0 ? undefined : JSON.parse(fs.readFileSync(process.argv[themeOption + 1], 'utf8'))});
}
module.exports = {sourceHashes, checkBrowserRuntime, preparedJson, javascriptBaseline, prepare};
