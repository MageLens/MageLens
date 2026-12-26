// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');

// Run in the selected base image before building the browser runner image.
// Resolve in a temporary directory: a registry failure must not corrupt the
// project's current manifests or replace its installed node_modules.
function syncDependencies(root, env = process.env, execute = execFileSync, {contributor = false, runnerPeers} = {}) {
    const runner = env.MAGELENS_RUNNER || 'cypress';
    if (!['cypress', 'playwright'].includes(runner)) throw new Error(`Unknown browser runner: ${runner}`);
    const lockPath = path.join(root, 'package-lock.json');
    const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : null;
    const core = '@magelens/core';
    const peers = runnerPeers ?? lock?.packages?.['node_modules/@magelens/core']?.peerDependencies;
    const matcher = '@magelens/cypress-globby';
    const excluded = contributor ? [] : runner === 'cypress' ? ['@playwright/test', 'playwright', 'playwright-core'] : ['cypress', '@cypress/code-coverage', matcher];
    const requested = {
        ...(contributor || runner === 'cypress' ? {
            cypress: peers?.cypress,
            '@cypress/code-coverage': env.CYPRESS_CODE_COVERAGE_VERSION,
            [matcher]: env.CYPRESS_GLOBBY_VERSION
        } : {}),
        ...(contributor || runner === 'playwright' ? {'@playwright/test': peers?.['@playwright/test']} : {}),
        '@magelens/magento-template-coverage': env.TEMPLATE_COVERAGE_VERSION,
        'istanbul-lib-coverage': env.ISTANBUL_LIB_COVERAGE_VERSION,
        'istanbul-lib-instrument': env.ISTANBUL_LIB_INSTRUMENT_VERSION,
        'istanbul-lib-report': env.ISTANBUL_LIB_REPORT_VERSION,
        'istanbul-reports': env.ISTANBUL_REPORTS_VERSION,
        nyc: env.NYC_VERSION,
        'html-validate': env.HTML_VALIDATE_VERSION,
        mustache: env.MUSTACHE_VERSION
    };
    for (const [name, version] of Object.entries(requested)) {
        if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(version || '')) {
            throw new Error(`Missing or invalid configured version for ${name}`);
        }
    }
    if (contributor || runner === 'cypress') requested[matcher] = 'npm:globby@' + requested[matcher];
    const coreVersion = env.CORE_VERSION;
    if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(coreVersion || '')) {
        throw new Error('Missing or invalid configured Core version');
    }
    if (!/^[a-f0-9]{128}$/.test(env.CORE_SHA512 || '')) throw new Error('Missing or invalid Core archive checksum');
    const coreIntegrity = 'sha512-' + Buffer.from(env.CORE_SHA512, 'hex').toString('base64');
    requested[core] = 'https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v' + coreVersion;
    const localPackage = env.TEMPLATE_COVERAGE_PACKAGE;
    if (localPackage && localPackage !== '.runtime/template-coverage.tgz') throw new Error('Unexpected local template package path');
    const library = '@magelens/magento-template-coverage';
    const integrity = localPackage ? 'sha512-' + createHash('sha512').update(fs.readFileSync(path.join(root, localPackage))).digest('base64') : null;
    if (localPackage) requested[library] = `file:${localPackage}`;
    // Select runners in the manifest. Core's exact optional peers constrain npm resolution.
    const runners = ['cypress', '@playwright/test'].filter(name => Object.hasOwn(requested, name));
    for (const name of runners) requested[name] = '*';
    const matchesPackage = (lock, name, version) => {
        const resolved = lock?.packages?.[`node_modules/${name}`];
        if (name === matcher) return resolved?.name === 'globby' && 'npm:globby@' + resolved.version === version;
        if (name === core) return resolved?.resolved === version && resolved.version === coreVersion && resolved.integrity === coreIntegrity &&
            runners.every(runner => resolved.peerDependencies?.[runner] === peers[runner]);
        if (runners.includes(name)) return resolved?.version === peers[name];
        if (name === library && localPackage) return resolved?.integrity === integrity;
        return resolved?.version === version;
    };
    const manifestPath = path.join(root, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const matches = excluded.every(name => !manifest.devDependencies?.[name] && !manifest.dependencies?.[name] && !lock?.packages?.[`node_modules/${name}`]) && Object.entries(requested).every(([name, version]) =>
        manifest.devDependencies?.[name] === version &&
        lock?.packages?.['']?.devDependencies?.[name] === version &&
        matchesPackage(lock, name, version));
    if (matches) return false;

    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-dependencies-'));
    try {
        manifest.devDependencies = {...manifest.devDependencies, ...requested};
        for (const name of excluded) {
            delete manifest.devDependencies[name];
            if (manifest.dependencies?.[name]) throw new Error(`Remove conflicting runtime dependency ${name} before selecting ${runner}`);
        }
        if (localPackage) {
            fs.mkdirSync(path.join(temporary, '.runtime'));
            fs.copyFileSync(path.join(root, localPackage), path.join(temporary, localPackage));
        }
        fs.writeFileSync(path.join(temporary, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
        if (lock) fs.copyFileSync(lockPath, path.join(temporary, 'package-lock.json'));
        execute('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
            {cwd: temporary, stdio: 'inherit'});
        const resolved = JSON.parse(fs.readFileSync(path.join(temporary, 'package-lock.json'), 'utf8'));
        for (const [name, version] of Object.entries(requested)) {
            if (!matchesPackage(resolved, name, version) ||
                resolved.packages?.['']?.devDependencies?.[name] !== version) {
                throw new Error(`npm did not resolve the configured ${name} ${version}`);
            }
        }
        for (const name of excluded) if (resolved.packages?.[`node_modules/${name}`]) {
            throw new Error(`Another dependency still installs ${name}; ${runner} must be installed separately.`);
        }
        for (const file of ['package.json', 'package-lock.json']) {
            const target = path.join(root, file);
            fs.copyFileSync(path.join(temporary, file), `${target}.magelens-tmp`);
            fs.renameSync(`${target}.magelens-tmp`, target);
        }
        return true;
    } finally {
        fs.rmSync(temporary, {recursive: true, force: true});
    }
}

// Installation starts without node_modules. Verify the archive before reading
// the Dockerfile or selecting runner versions, including on a runner switch.
async function stageCore(root, env, request = fetch) {
    const {CORE_VERSION: version, CORE_SHA512: digest} = env;
    const response = await request('https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v' + version,
        {signal: AbortSignal.timeout(60000)});
    if (!response.ok) throw new Error(`Core download failed (HTTP ${response.status})`);
    const archive = Buffer.from(await response.arrayBuffer());
    if (createHash('sha512').update(archive).digest('hex') !== digest) throw new Error('Core archive checksum mismatch');
    const target = path.join(root, '.runtime/core');
    fs.rmSync(target, {recursive: true, force: true});
    fs.mkdirSync(target, {recursive: true});
    execFileSync('tar', ['xzf', '-', '--strip-components=1', '-C', target], {input: archive});
    const manifest = JSON.parse(fs.readFileSync(path.join(target, 'package.json')));
    if (manifest.name !== '@magelens/core' || manifest.version !== version) throw new Error('Unexpected Core package');
    return manifest.peerDependencies;
}

if (require.main === module) {
    stageCore(process.cwd(), process.env).then(runnerPeers => {
        console.log(syncDependencies(process.cwd(), process.env, execFileSync, {runnerPeers})
            ? 'Updated package.json and package-lock.json from dependencies.yaml.'
            : 'Browser dependency locks already match dependencies.yaml.');
    }).catch(error => {console.error(error); process.exitCode = 1;});
}
module.exports = {syncDependencies, stageCore};
