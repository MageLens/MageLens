// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const mount = (source, target, read_only = true) => ({type: 'bind', source, target, read_only,
    bind: {create_host_path: false}});
function overlay({workspace, source, runner, php, nginx, url, address, uid, gid, browser = 'playwright', inputs = ['assets', 'bin', 'docker', 'cli', 'cypress', 'dependencies.yaml', 'playwright', 'playwright.config.cjs', 'cypress.config.cjs', 'coverage.config.json']}, roots) {
    const at = file => path.join(workspace, file);
    const copies = roots.map(root => mount(at('.runtime/' + root), '/var/www/html/' + root));
    const assets = ['pub/static', 'var/view_preprocessed'].map(root =>
        mount(at('.runtime/warden-session/assets/' + root), '/var/www/html/' + root, false));
    const host = new URL(url).hostname;
    const health = test => ({test, interval: '3s', timeout: '3s', retries: 30, start_period: '10s'});
    const scope = at('.runtime/coverage.ini');
    return {services: {
        'php-fpm': {image: php, pull_policy: 'never', working_dir: '/var/www/html',
            volumes: [...copies, ...assets, mount(source, '/source'), mount(at('docker'), '/application/docker'),
                mount(at('patches/cypress'), '/cypress-patches'), mount(at('.runtime/project.json'), '/application/project.json'),
                mount(scope, '/etc/php.d/99-magelens-scope.ini'), mount(scope, '/usr/local/etc/php/conf.d/zzz-magelens-scope.ini'),
                mount(at('coverage'), '/coverage', false), mount(at('.runtime/pcov'), '/pcov-state', false)],
            healthcheck: health(['CMD', 'php', '-r', "exit(fsockopen('127.0.0.1', 9000) ? 0 : 1);"])},
        nginx: {image: nginx, pull_policy: 'never', volumes: [...copies, ...assets], healthcheck: health(['CMD', 'nginx', '-t'])},
        runner: {image: runner, labels: {'org.magelens.warden.workspace': workspace}, pull_policy: 'never', init: true, user: uid + ':' + gid, working_dir: '/workspace', shm_size: '1gb',
            environment: {HOME: '/tmp', MAGELENS_RUNNER: browser, MAGELENS_THEME: 'luma', APPLICATION_DOMAIN: host, CYPRESS_BASE_URL: url, PLAYWRIGHT_BASE_URL: url},
            extra_hosts: {[host]: address}, volumes: [
                ...inputs.map(file => mount(at(file), '/workspace/' + file)),
                mount(source, '/workspace/src'), mount(source, '/source'),
                mount(at('.runtime'), '/workspace/.runtime', false), mount(at('coverage'), '/workspace/coverage', false),
                mount(at('.nyc_output'), '/workspace/.nyc_output', false),
                mount(at('cypress/screenshots'), '/workspace/cypress/screenshots', false),
                mount(at('cypress/downloads'), '/workspace/cypress/downloads', false)
            ]}
    }};
}
if (require.main === module) {
    const [workspace, source, runner, php, nginx, url, address, uid, gid, browser] = process.argv.slice(2);
    // The preliminary overlay contains only the runner. Discover the source
    // roots there before mounting prepared copies into the application services.
    const prepared = fs.existsSync('.runtime/compose.sources.json') && process.env.WARDEN_PREPARED === '1';
    const roots = prepared ? JSON.parse(fs.readFileSync('.runtime/compose.sources.json')).services.app.volumes
        .map(volume => path.relative('/var/www/html', volume.target)) : [];
    const inputs = fs.readFileSync('.runtime/warden-session/runner-inputs', 'utf8').split('\0').filter(Boolean);
    const result = overlay({inputs, workspace, source, runner, php, nginx, url, address, uid, gid, browser}, roots);
    if (!prepared) result.services = {runner: result.services.runner};
    process.stdout.write(JSON.stringify(result));
}
module.exports = {overlay};
