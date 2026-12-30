<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/php-coverage/index.php';
require_once '/opt/pcov-tools/pcov_manifest_tools.php';
require_once __DIR__ . '/project.php';

function applicationIdentity(): array
{
    $root = '/var/www/html';
    $sources = [];
    foreach (project()['roots'] as $source) $sources = array_merge($sources, Php\applicationFiles("$root/$source"));
    sort($sources, SORT_STRING);
    $scope = array_values(array_filter($sources,
        static fn(string $file): bool => (bool) preg_match('/\.(php|phtml)$/', $file)
            && !preg_match('~/(?:Test|Setup|node_modules|tailwind)/~', $file)));
    return Php\deploymentIdentity($root, $scope, $sources, [
        'modules_config' => ["$root/app/etc/config.php"],
        'environment_config' => ["$root/app/etc/env.php"],
        // First-use factories and interceptors are outside scope. Only compiled
        // dependency injection metadata is a deployment input.
        'generated_code' => Php\applicationFiles("$root/generated/metadata"),
        'coverage_config' => [__DIR__ . '/coverage.ini', __DIR__ . '/collect.php', __DIR__ . '/collection.php',
            __FILE__, '/application/project.json', '/usr/local/etc/php/conf.d/zzz-magelens-scope.ini'],
        'cypress_patches' => array_merge(applicationPatchFiles(), array_values(array_filter([
            "$root/vendor/magento/framework/Session/SessionManager.php",
            "$root/vendor/mage-os/framework/Session/SessionManager.php",
            "$root/lib/web/mage/adminhtml/form.js",
        ], 'is_file'))),
    ]);
}

function applicationPatchFiles(): array
{
    return array_values(array_filter(Php\applicationFiles('/cypress-patches'), static fn(string $file): bool => str_ends_with($file, '.patch')));
}

if (realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    $state = applicationIdentity();
    $state['records'] = json_decode(file_get_contents('/coverage/run.json'), true, flags: JSON_THROW_ON_ERROR)['records'] ?? null;
    Php\prepareManifest($state);
}
