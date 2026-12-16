<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

// Streamed to the running PHP container. Never bootstrap Magento or modify the source.
function rejectSource(string $message): never
{
    fwrite(STDERR, "$message\n");
    exit(1);
}

function applicationMounts(string $mounts, string $root): array
{
    $paths = [];
    foreach (json_decode($mounts, true, flags: JSON_THROW_ON_ERROR) as $mount) {
        $path = $mount['Destination'];
        if (!str_starts_with("$path/", '/var/www/html/')) continue;
        $relative = substr($path, strlen('/var/www/html'));
        $sample = in_array($relative, ['/Gruntfile.js', '/grunt-config.json', '/nginx.conf', '/package.json'], true);
        $expected = "$root/src$relative";
        if ($mount['Type'] === 'bind' && ($mount['Source'] === $expected || ($sample && $mount['Source'] === "$expected.sample"))) {
            $paths[$relative] = $mount['Source'];
        } elseif ($mount['Type'] === 'volume' && in_array($relative, ['', '/pub/media', '/vendor', '/generated', '/var'], true)) {
            $paths[$relative] = $mount['Name'];
        } else {
            rejectSource("Unsupported application mount at $path. Use the standard src/ binds or application and media volumes.");
        }
    }
    if (!isset($paths[''])) rejectSource('Mount the Magento application at /var/www/html.');
    ksort($paths);
    return $paths;
}

function localDatabase(array $env, string $database, string $address, array|false $resolved, array $environment): bool
{
    $connections = $env['db']['connection'] ?? [];
    $db = $connections['default'] ?? [];
    return array_keys($connections) === ['default'] && !isset($env['db']['slave_connection'])
        && ($db['host'] ?? '') === 'db' && ($db['dbname'] ?? '') === $database
        && (string)($db['port'] ?? 3306) === '3306' && !isset($db['unix_socket']) && !isset($db['dsn'])
        && filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) && $resolved === [$address]
        && !preg_grep('/^MAGENTO_DC__(DB|OVERRIDE)/', array_keys($environment));
}

if ($argv[0] !== __FILE__) return;
set_exception_handler(static fn() => rejectSource('Cannot read the installed store. Check its configuration and Composer installation.'));
[$script, $root, $phpMounts, $appMounts, $address, $database] = $argv;
if (applicationMounts($phpMounts, $root) !== applicationMounts($appMounts, $root)) {
    rejectSource('The app and phpfpm application mounts differ. Use the same source in both services.');
}
foreach (['composer.json', 'composer.lock', 'vendor/autoload.php', 'vendor/composer/installed.json',
          'bin/magento', 'app/bootstrap.php', 'app/etc/config.php', 'app/etc/env.php', 'pub/media'] as $path) {
    if (realpath($path) !== getcwd() . "/$path" || !is_readable($path)) rejectSource("Missing or linked $path. Complete the local installation first.");
}
$lock = json_decode(file_get_contents('composer.lock'), true, flags: JSON_THROW_ON_ERROR);
$installed = json_decode(file_get_contents('vendor/composer/installed.json'), true, flags: JSON_THROW_ON_ERROR);
$versions = array_column($installed['packages'], 'version', 'name');
foreach ($lock['packages'] as $package) {
    if (($versions[$package['name']] ?? null) !== $package['version']) rejectSource('Installed dependencies differ from composer.lock. Run Composer install in the source first.');
}
$mageos = isset($versions['mage-os/product-community-edition']);
$version = $versions[$mageos ? 'mage-os/product-community-edition' : 'magento/product-community-edition'] ?? '';
if (!preg_match('/^\d+\.\d+\.\d+(-p\d+)?$/D', $version) || isset($versions['magento/product-enterprise-edition'])) {
    rejectSource('Expected Magento Open Source or Mage-OS in the installed Composer lock.');
}
$env = require 'app/etc/env.php';
if (!localDatabase($env, $database, $address, gethostbynamel('db'), getenv())) {
    rejectSource('Expected a single local database on this project’s db service. Remote, overridden or ambiguous connections cannot be migrated.');
}
if (empty($env['crypt']['key']) || ($env['remote_storage']['driver'] ?? 'file') !== 'file' ||
    !preg_match('/^[a-zA-Z0-9_]*$/D', $env['db']['table_prefix'] ?? '')) {
    rejectSource('Expected local media storage, a standard table prefix and an installed encryption key.');
}
printf("%s %s %d.%d %s\n", $mageos ? 'mageos' : 'magento', $version, PHP_MAJOR_VERSION, PHP_MINOR_VERSION,
    hash_file('sha256', 'composer.lock'));
