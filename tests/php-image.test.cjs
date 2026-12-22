// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync, execFileSync} = require('node:child_process');
const root = projectFile();
const packages = ['redis-6.3.0', 'ssh2-1.5.0', 'swoole-6.2.1', 'imagick-3.8.1'];
const composerInstall = 'RUN curl -sS https://getcomposer.org/installer | php -- --version=2.9.8 --install-dir=/usr/local/bin --filename=composer';

const upstreamProbe = [
    'RUN version=$(php -r "echo PHP_MAJOR_VERSION.PHP_MINOR_VERSION;")',
    '    && architecture=$(uname -m)',
    '    && curl -A "Docker" -o /tmp/blackfire-probe.tar.gz -D - -L -s https://blackfire.io/api/v1/releases/probe/php/linux/$architecture/$version',
    '    && tar zxpf /tmp/blackfire-probe.tar.gz -C /tmp/blackfire',
    '    && rm -rf /tmp/blackfire /tmp/blackfire-probe.tar.gz',
].join(' \\\n');

function workspace(t, buildExit = 0) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-php-image-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/build-php-image']) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    const pins = fs.readFileSync(path.join(directory, 'dependencies.yaml'), 'utf8');
    const series = pins.match(/^PHP_IMAGE: "php:(\d+\.\d+)\./m)[1];
    const recipe = path.join(directory, '.runtime/docker-magento/images/php', series, 'Dockerfile');
    fs.mkdirSync(path.dirname(recipe), {recursive: true});
    fs.writeFileSync(recipe, `FROM php:${series}-fpm-bookworm AS base\n\nRUN pecl channel-update pecl.php.net && pecl install \\\n${packages.map(name => `    ${name} \\`).join('\n')}\n  && pecl clear-cache\n\n${upstreamProbe}\n\n${composerInstall}\n\nCOPY conf/php.ini $PHP_INI_DIR\nCOPY conf/php-fpm.conf /usr/local/etc/\nCOPY conf/blackfire.ini $PHP_INI_DIR/conf.d/blackfire.ini\nCOPY conf/www.conf /usr/local/etc/php-fpm.d/\nCOPY conf/msmtprc /etc/msmtprc\n\nFROM base AS xdebug\n`);
    const commands = path.join(directory, 'commands');
    fs.mkdirSync(commands);
    fs.mkdirSync(path.join(directory, 'extensions'));
    const mock = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const command = path.basename(process.argv[1]), args = process.argv.slice(2);
fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({command, args}) + '\\n');
if (command === 'docker') process.exit(${buildExit});
if (command === 'sleep') process.exit(1); // A build must never be retried.
if (command === 'php-config') console.log(process.env.MOCK_EXTENSIONS);
const cache = path.join(process.env.TMPDIR, 'pear', 'cache');
if (command === 'pecl' && args[0] === 'config-get' && args[1] === 'cache_dir') console.log(cache);
if (command === 'pecl' && args[0] === 'clear-cache' && fs.readdirSync(cache).length) process.exit(1);
if (command === 'pecl' && args[0] === 'install') {
    for (const archive of args.slice(1)) {
        const pin = path.basename(archive, '.tgz');
        if (fs.readFileSync(archive, 'utf8') !== pin) process.exit(1);
        const name = pin.replace(/-[0-9].*$/, '');
        if (name === 'imagick' && process.env.MOCK_PARSER_URL) {
            // PHP's gen_stub.php invokes curl while generating the Imagick headers.
            require('node:child_process').execFileSync('curl', ['-LO', process.env.MOCK_PARSER_URL]);
        }
        if (name === process.env.MOCK_FAIL_EXTENSION) process.exit(2);
        if (name !== process.env.MOCK_MISSING_EXTENSION) fs.writeFileSync(path.join(process.env.MOCK_EXTENSIONS, name + '.so'), 'extension');
    }
}
`;
    for (const name of ['docker', 'pecl', 'php-config', 'sleep']) fs.writeFileSync(path.join(commands, name), mock, {mode: 0o755});
    const env = {...process.env, TMPDIR: directory, PATH: `${commands}:${process.env.PATH}`, MOCK_LOG: path.join(directory, 'commands.jsonl'),
        MOCK_EXTENSIONS: path.join(directory, 'extensions')};
    const build = spawnSync('bash', ['bin/build-php-image'], {cwd: directory, env, encoding: 'utf8'});
    const calls = () => fs.readFileSync(env.MOCK_LOG, 'utf8').trim().split('\n').map(JSON.parse);
    const generated = fs.readFileSync(path.join(directory, '.runtime/php-base.Dockerfile'), 'utf8');
    for (const pin of packages) fs.writeFileSync(path.join(directory, pin + '.tgz'), pin);
    const archives = pathToFileURL(directory + path.sep).href;
    const script = generated.split('\n\n').find(block => block.startsWith('RUN pecl ')).replace(/^RUN /, '')
        .replaceAll('https://pecl.php.net/get/', archives);
    return {directory, env, build, calls, script, generated, archives};
}

test('PHP base replaces the Blackfire release endpoint with verified native Debian packages', t => {
    const {build, generated} = workspace(t);
    assert.equal(build.status, 0, build.stderr);
    assert.doesNotMatch(generated, /blackfire\.io\/api\/v1/);
    for (const arch of ['amd64', 'arm64']) assert.match(generated, new RegExp(arch + '\\) sha=[a-f0-9]{64}'));
    assert.match(generated, /sha256sum -c -/);
    assert.match(generated, /php -d extension=blackfire.so --ri blackfire/);
});

test('Blackfire download recovers from four consecutive resets but rejects missing and corrupt packages', async t => {
    const {directory, generated} = workspace(t);
    const {promisify} = require('node:util');
    const run = promisify(require('node:child_process').execFile);
    const body = 'probe package';
    const sha = require('node:crypto').createHash('sha256').update(body).digest('hex');
    let calls = 0, status = 200;
    const server = require('node:http').createServer((request, response) => {
        if (++calls <= 4) return request.socket.destroy();
        response.writeHead(status);
        response.end(body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const script = generated.split('\n\n').find(block => block.includes('packages.blackfire.io'))
        .split('dpkg-deb')[0].replace(/^RUN /, '').replace('$(dpkg --print-architecture)', 'amd64')
        .replace(/https:\/\/packages\.blackfire\.io\/[^"]+/, `http://127.0.0.1:${server.address().port}/probe`)
        .replaceAll('/tmp/blackfire.deb', 'probe.deb')
        .replace(/sha=[a-f0-9]{64}/g, 'sha=' + sha);
    const download = (command = script) => run('sh', ['-c', command], {cwd: directory});
    await download();
    assert.equal(calls, 5);
    status = 404;
    await assert.rejects(download());
    assert.equal(calls, 6);
    status = 200;
    await assert.rejects(download(script.replaceAll(sha, '0'.repeat(64))));
    assert.equal(calls, 7);
});

test('PHP base makes pinned PHP and FPM configuration readable under restrictive checkout modes', t => {
    const {build, generated} = workspace(t);
    assert.equal(build.status, 0, build.stderr);
    for (const name of ['php.ini', 'php-fpm.conf', 'blackfire.ini', 'www.conf']) {
        assert.ok(generated.includes('COPY --chmod=0644 conf/' + name + ' '), name);
    }
    assert.ok(generated.includes('COPY conf/msmtprc /etc/msmtprc'));
});

test('PHP base installs every pinned extension before caching its layer', t => {
    const {directory, env, build, calls, script} = workspace(t);
    assert.equal(build.status, 0, build.stderr);
    const result = spawnSync('sh', ['-c', script], {cwd: directory, env, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls().filter(call => call.command === 'pecl' && call.args[0] === 'install')
        .map(call => call.args.slice(1).map(archive => path.basename(archive))), packages.map(pin => [pin + '.tgz']));
    assert.equal(calls().at(-1).args[0], 'clear-cache');
});

for (const failure of ['missing', 'failed']) {
    test(`PHP base rejects a ${failure} Redis extension before installing later packages`, t => {
        const {directory, env, build, calls, script} = workspace(t);
        assert.equal(build.status, 0, build.stderr);
        env[failure === 'missing' ? 'MOCK_MISSING_EXTENSION' : 'MOCK_FAIL_EXTENSION'] = 'redis';
        const result = spawnSync('sh', ['-c', script], {cwd: directory, env, encoding: 'utf8'});
        assert.notEqual(result.status, 0, 'A partially installed extension layer must fail');
        assert.deepEqual(calls().filter(call => call.command === 'pecl').map(call => call.args.map(arg => path.basename(arg))), [
            ['channel-update', 'pecl.php.net'], ['config-get', 'cache_dir'], ['install', packages[0] + '.tgz']
        ]);
    });
}

test('PHP image build failures are returned without rerunning the build', t => {
    const {build, calls} = workspace(t, 7);
    assert.equal(build.status, 7, build.stderr);
    assert.equal(calls().filter(call => call.command === 'docker').length, 1);
    assert.ok(calls().every(call => call.command !== 'sleep'));
});

test('a PECL HTTP 500 retries the download only, while a 404 stops before compilation', async t => {
    const {directory, env, script, archives, calls} = workspace(t);
    const run = require('node:util').promisify(require('node:child_process').execFile);
    const pin = packages[2];
    let requests = 0;
    const server = require('node:http').createServer((request, response) => {
        const status = [500, 200, 404][requests++] ?? 404;
        response.writeHead(status);
        response.end(status === 200 ? pin : 'unavailable');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const install = () => run('sh', ['-c', script.replace(archives + pin + '.tgz',
        'http://127.0.0.1:' + server.address().port + '/swoole.tgz')], {cwd: directory, env});
    const installs = () => calls().filter(call => call.command === 'pecl' && path.basename(call.args[1] || '') === pin + '.tgz');
    await install();
    assert.equal(requests, 2);
    assert.equal(installs().length, 1);
    await assert.rejects(install(), error => error.code === 22);
    assert.equal(requests, 3);
    assert.equal(installs().length, 1);
});

test('PHP artifact downloads retry HTTP 504 and fail immediately on HTTP 404', async t => {
    const http = require('node:http');
    const {execFile} = require('node:child_process');
    const {promisify} = require('node:util');
    // Exercise the release downloads even when a source preview replaces them in CI.
    const recipe = execFileSync('git', ['show', 'HEAD:compose/docker/php/Dockerfile'], {cwd: path.join(__dirname, '..'), encoding: 'utf8'});
    const commands = [...recipe.matchAll(/curl ([^\n]+?) "https:[^"]+" -o/g)].map(match => match[1].split(' '));
    assert.equal(commands.length, 2);
    let status, calls;
    const server = http.createServer((request, response) => {
        calls++;
        response.writeHead(status === 504 && calls > 1 ? 200 : status);
        response.end(status === 504 && calls > 1 ? 'verified download' : 'download failed');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/artifact`;
    const {directory, env, script} = workspace(t);
    const installImagick = () => promisify(execFile)('sh', ['-c', script], {
        cwd: directory, env: {...env, MOCK_PARSER_URL: url}
    });
    status = 504; calls = 0;
    await installImagick();
    assert.equal(calls, 2);
    assert.equal(fs.readFileSync(path.join(directory, 'artifact'), 'utf8'), 'verified download');
    status = 404; calls = 0;
    await assert.rejects(installImagick());
    assert.equal(calls, 1);

    for (const options of commands) {
        status = 504; calls = 0;
        const result = await promisify(execFile)('curl', [...options, url]);
        assert.equal(result.stdout, 'verified download');
        assert.equal(calls, 2);
        status = 404; calls = 0;
        await assert.rejects(promisify(execFile)('curl', [...options, url]), error => error.code === 22);
        assert.equal(calls, 1);
    }
});

test('the portable collector and its companion are readable by the FPM user', () => {
    const recipe = fs.readFileSync(path.join(root, 'docker/php/Dockerfile'), 'utf8');
    assert.ok(recipe.indexOf('install -d -m 0755 /opt/application') > 0);
    assert.ok(recipe.indexOf('install -d -m 0755 /opt/application') < recipe.indexOf('COPY --chmod=0644 docker/php/collect.php'));
    for (const name of ['collect.php', 'collection.php']) {
        assert.ok(recipe.includes('COPY --chmod=0644 docker/php/' + name + ' /opt/application/' + name), name);
    }
});
