// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const warden = require('../warden/overlay.cjs');

// Debian PHP in DDEV reads /etc/php/<version>/<sapi>/conf.d instead of /etc/php.d. The Warden mount at
// /usr/local/etc/php/conf.d stays: manifest.php fingerprints the scope file at that path.
const wardenScope = new Set(['/etc/php.d/99-magelens-scope.ini']);
const mount = (source, target) => ({type: 'bind', source, target, read_only: true, bind: {create_host_path: false}});

// DDEV runs PHP-FPM and nginx in one web container and resolves the project hostname to
// its router, so the Warden services merge into `web` and the runner needs no host entry.
function overlay({workspace, source, runner, url, uid, gid, name, phpVersion, browser, inputs}, roots) {
    const {services} = warden.overlay({inputs, workspace, source, runner, php: '', url, address: '', uid, gid, browser}, roots);
    const scope = path.join(workspace, '.runtime/coverage.ini');
    const session = path.join(workspace, '.runtime/warden-session');
    const web = {volumes: [
        ...services['php-fpm'].volumes.filter(volume => !wardenScope.has(volume.target)).map(volume =>
            volume.source.startsWith(session + '/') ? {...volume, source: path.join(workspace, '.runtime/ddev-session', path.relative(session, volume.source))} : volume),
        ...['fpm', 'cli'].map(sapi => mount(scope, `/etc/php/${phpVersion}/${sapi}/conf.d/zzz-magelens-scope.ini`))
    ]};
    const {extra_hosts, labels, ...rest} = services.runner;
    return {services: {
        web,
        runner: {...rest, container_name: `ddev-${name}-runner`,
            labels: {'com.ddev.site-name': name, 'com.ddev.approot': source, 'org.magelens.workspace': workspace}}
    }};
}

if (require.main === module) {
    const [workspace, source, runner, url, uid, gid, name, phpVersion, stage, browser] = process.argv.slice(2);
    // As in Warden, the first overlay contains only the runner, which discovers the source roots.
    const prepared = stage === 'prepared';
    const roots = prepared ? JSON.parse(fs.readFileSync('.runtime/compose.sources.json')).services.app.volumes
        .map(volume => path.relative('/var/www/html', volume.target)) : [];
    const inputs = fs.readFileSync('.runtime/ddev-session/runner-inputs', 'utf8').split('\0').filter(Boolean);
    const result = overlay({inputs, workspace, source, runner, url, uid, gid, name, phpVersion, browser}, roots);
    if (!prepared) result.services = {runner: result.services.runner};
    process.stdout.write(JSON.stringify(result));
}
module.exports = {overlay};
