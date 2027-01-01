// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {configuration, verifyEvidence, pcovRecipe} = require('./ci/dependency-previews.cjs');
const source = {repository: 'MageLens/MagentoTemplateCoverage', pullRequest: 4, sha: 'a'.repeat(40), version: '1.5.5'};
test('preview configuration rejects floating refs, arbitrary repositories and untracked source PRs', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-preview-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.mkdirSync(path.join(root, '.github'));
    const write = value => fs.writeFileSync(path.join(root, '.github/dependency-previews.json'), JSON.stringify(value));
    assert.deepEqual(configuration(root), {});
    write({schema: 1, templateCoverage: source});
    assert.deepEqual(configuration(root), {templateCoverage: source});
    const pcov = {...source, repository: 'MageLens/PCOV'};
    for (const [templateRepo, pcovRepo] of [
        [source.repository, pcov.repository],
        ['MageLens/magento-template-coverage', 'MageLens/pcov'],
        ['VitaliyBoyko/magento-template-coverage', 'VitaliyBoyko/pcov']
    ]) {
        write({schema: 1, templateCoverage: {...source, repository: templateRepo}, pcov: {...pcov, repository: pcovRepo}});
        assert.deepEqual(configuration(root), {templateCoverage: source, pcov});
    }
    for (const patch of [{repository: pcov.repository}, {sha: 'main'}, {sha: 'a'.repeat(7)}, {repository: 'someone/another-package'}, {pullRequest: 0}, {version: 'latest'}]) {
        write({schema: 1, templateCoverage: {...source, ...patch}});
        assert.throws(() => configuration(root));
    }
    write({schema: 1, unexpectedLibrary: source});
    assert.throws(() => configuration(root));
    write({schema: 1});
    assert.throws(() => configuration(root));
});
test('the matrix rejects stale or missing dependency preview provenance', () => {
    const expected = {templateCoverage: source};
    const actual = {templateCoverage: {...source, tree: 'b'.repeat(40), archiveSha256: 'c'.repeat(64)}};
    assert.deepEqual(verifyEvidence(expected, actual), actual);
    assert.throws(() => verifyEvidence(expected, {}));
    assert.throws(() => verifyEvidence({}, actual));
    for (const patch of [{sha: 'd'.repeat(40)}, {version: '1.5.4'}, {archiveSha256: ''}, {tree: ''}]) {
        assert.throws(() => verifyEvidence(expected, {templateCoverage: {...actual.templateCoverage, ...patch}}));
    }
});

test('PCOV source previews preserve every unrelated PHP recipe installation', () => {
    // Preview preparation rewrites the worktree recipe before integration checks.
    const recipe = execFileSync('git', ['show', 'HEAD:compose/docker/php/Dockerfile'], {cwd: path.join(__dirname, '..'), encoding: 'utf8'});
    const preview = pcovRecipe(recipe);
    const blocks = [...recipe.matchAll(/^RUN [^\n]*(?:\n[ \t]+[^\n]*)*/gm)].map(match => match[0]);
    for (const block of blocks) {
        if (!block.includes('build-pcov.sh')) {
            assert.ok(preview.includes(block), 'Unrelated PHP recipe blocks must be preserved');
        }
    }
    assert.ok(preview.includes('OPENTELEMETRY_SHA256'));
    assert.ok(preview.includes('COPY docker/php/dependency-preview-pcov /tmp/pcov-preview'));
    assert.ok(preview.includes('cp -R modules/pcov.so LICENSE tools /opt/pcov/'));
    assert.ok(preview.includes('RUN sh /opt/php-coverage/enable-pcov.sh /opt/pcov'));
    assert.ok(preview.includes('RUN sh /opt/php-coverage/install-report.sh /opt/report'));
    assert.ok(!preview.includes('build-pcov.sh'));
    assert.throws(() => pcovRecipe(recipe.replace('build-pcov.sh', 'other.sh')));
    assert.throws(() => pcovRecipe(recipe + recipe));
});

test('template previews synchronize both locks before npm ci', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-preview-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    for (const file of ['tests/host-node', 'tests/project-path.cjs', 'tests/ci/with-dependency-previews.sh',
        'tests/ci/dependency-previews.cjs', 'compose/bin/dependencies', 'compose/bin/sync-dependencies.cjs',
        'compose/dependencies.yaml', 'compose/install.sh', 'package.json', 'package-lock.json',
        'compose/package.json', 'compose/package-lock.json']) {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.join(__dirname, '..', file), target);
    }
    const version = require('./project-path.cjs').dependencyPins(root).TEMPLATE_COVERAGE_VERSION;
    const name = '@magelens/magento-template-coverage';
    const repo = path.join(root, 'library');
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8'}).trim();
    git('init', '--quiet');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({name, version}));
    git('add', 'package.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'preview');
    fs.mkdirSync(path.join(root, '.github'));
    fs.writeFileSync(path.join(root, '.github/dependency-previews.json'), JSON.stringify({
        schema: 1, templateCoverage: {...source, sha: git('rev-parse', 'HEAD'), version}
    }));
    const env = {...process.env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request',
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.' + repo + '.insteadOf',
        GIT_CONFIG_VALUE_0: 'https://github.com/' + source.repository + '.git',
        GIT_ALLOW_PROTOCOL: 'file', npm_config_cache: path.join(root, 'cache'),
        npm_config_offline: 'true', MAGELENS_E2E_RUNNER: 'cypress'};
    execFileSync('bash', ['tests/ci/with-dependency-previews.sh'], {cwd: root, env});
    for (const directory of [root, path.join(root, 'compose')]) {
        const lock = JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json')));
        assert.equal(lock.packages['node_modules/' + name].resolved, 'file:.runtime/template-coverage.tgz');
        assert.equal(fs.existsSync(path.join(directory, 'node_modules')), false);
    }
});
