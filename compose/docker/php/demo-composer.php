<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

$version = $argv[1];
$root = '/var/www/html';
$read = static fn(string $file): array => json_decode(file_get_contents("$root/$file"), true, flags: JSON_THROW_ON_ERROR);
$composer = $read('composer.json');
$blog = $read('app/code/Magefan/Blog/composer.json');
$lock = $read('composer.lock');
$name = 'magefan/module-blog';
if ($blog['name'] !== $name || $blog['version'] !== $version) {
    throw new RuntimeException('Unexpected Magefan Blog package in app/code.');
}
$packages = array_column(array_merge($lock['packages'], $lock['packages-dev'] ?? []), null, 'name');
$installed = $packages[$name] ?? null;
$repository = [
    'type' => 'package',
    'package' => ['name' => $name, 'version' => $version, 'type' => 'metapackage', 'require' => $blog['require']],
];
// Composer resolves requirements and integrations without installing a second copy of the module.
if (($argv[2] ?? '') === '--check') {
    exit((int) !($installed && $installed['type'] === 'metapackage' && $installed['version'] === $version
        && ($composer['require'][$name] ?? null) === $version
        && ($composer['repositories']['magelens-demo-blog'] ?? null) === $repository));
}
if (($installed && $installed['type'] !== 'metapackage')
    || (isset($composer['require'][$name]) && !isset($composer['repositories']['magelens-demo-blog']))) {
    throw new RuntimeException('Composer already manages Magefan Blog. Use a separate MageLens project for --demo.');
}
$composer['repositories']['magelens-demo-blog'] = $repository;
$composer['require'][$name] = $version;
file_put_contents("$root/composer.json", json_encode($composer, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n");
