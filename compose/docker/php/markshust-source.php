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

function installedProduct(array $versions): array
{
    // Commerce installations may also include the community metapackage.
    if (isset($versions['magento/product-enterprise-edition'])) {
        return ['magento', $versions['magento/product-enterprise-edition'], 'Adobe Commerce'];
    }
    if (isset($versions['mage-os/product-community-edition'])) {
        return ['mageos', $versions['mage-os/product-community-edition'], 'Mage-OS'];
    }
    return ['magento', $versions['magento/product-community-edition'] ?? '', 'Magento Open Source'];
}

function matchesComposerLock(array $lock, array $installed): bool
{
    $packages = array_column($installed['packages'], null, 'name');
    $required = array_column($lock['packages'], null, 'name');
    $development = array_column($lock['packages-dev'] ?? [], null, 'name');
    $locked = $required + $development;
    if ($installed['dev'] ?? false) $required = $locked;
    if (array_diff_key($required, $packages) || array_diff_key($packages, $locked)) return false;
    foreach ($packages as $name => $package) {
        if ($package['version'] !== $locked[$name]['version']) return false;
        foreach (['source', 'dist'] as $type) {
            if (($package[$type]['reference'] ?? null) !== ($locked[$name][$type]['reference'] ?? null)) return false;
        }
    }
    return true;
}

function localDatabaseSettings(array $config, array $env, string $database, array $environment): bool
{
    // Match Magento's DeploymentConfig reader without bootstrapping the store.
    $effective = array_replace_recursive($config, $env);
    foreach ($effective['resource'] ?? [] as $resource) {
        if (($resource['connection'] ?? '') !== 'default') return false;
    }
    $connections = $effective['db']['connection'] ?? [];
    $db = $connections['default'] ?? [];
    return array_keys($connections) === ['default'] && !isset($effective['db']['slave_connection'])
        && ($db['host'] ?? '') === 'db' && ($db['dbname'] ?? '') === $database
        && (string)($db['port'] ?? 3306) === '3306' && !isset($db['unix_socket']) && !isset($db['dsn'])
        && !preg_grep('/^MAGENTO_DC__?(DB|RESOURCE|OVERRIDE)/i', array_keys($environment));
}

function localDatabase(array $env, string $database, string $address, array|false $resolved, array $environment, array $config = []): bool
{
    // A JSON override confined to crypt/key cannot change database routing.
    if (isset($environment['MAGENTO_DC__OVERRIDE'])) {
        $override = json_decode($environment['MAGENTO_DC__OVERRIDE'], true);
        if (is_string($override['crypt']['key'] ?? null) && $override === ['crypt' => ['key' => $override['crypt']['key']]]) {
            unset($environment['MAGENTO_DC__OVERRIDE']);
        }
    }
    return filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) && $resolved === [$address]
        && localDatabaseSettings($config, $env, $database, $environment);
}

function resolvedEncryptionKey(mixed $key): bool
{
    return is_string($key) && trim($key) !== '' && !str_starts_with(trim($key), '#env(');
}

function sourceDeployment(): Magento\Framework\App\DeploymentConfig
{
    require_once 'vendor/autoload.php';
    $reader = new Magento\Framework\App\DeploymentConfig\Reader(
        new Magento\Framework\App\Filesystem\DirectoryList(getcwd()),
        new Magento\Framework\Filesystem\DriverPool(),
        new Magento\Framework\Config\File\ConfigFilePool()
    );
    return new Magento\Framework\App\DeploymentConfig($reader);
}

// Use the same lookup as Magento's Encryptor, including #env(...) and MAGENTO_DC_CRYPT__KEY.
function sourceEncryptionKey(Magento\Framework\App\DeploymentConfig $deployment): string
{
    $key = $deployment->get('crypt/key');
    if (!resolvedEncryptionKey($key)) {
        rejectSource('Cannot resolve the Magento encryption key. Check the source PHP container environment.');
    }
    return $key;
}

if ($argv[0] !== __FILE__) return;
set_exception_handler(static fn() => rejectSource('Cannot read the installed store. Check its configuration and Composer installation.'));
if (($argv[1] ?? '') === '--transfer-key') {
    // Only the private pipe to the destination receives this payload.
    if (stream_isatty(STDOUT)) rejectSource('The encryption key requires a private transfer pipe.');
    fwrite(STDOUT, json_encode(sourceEncryptionKey(sourceDeployment()), JSON_THROW_ON_ERROR));
    exit;
}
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
if (!matchesComposerLock($lock, $installed)) {
    rejectSource('Installed dependencies differ from composer.lock. Run Composer install in the source first.');
}
[$platform, $version, $product] = installedProduct($versions);
if (!preg_match('/^\d+\.\d+\.\d+(-p\d+)?$/D', $version)) {
    rejectSource('Expected Magento Open Source, Adobe Commerce or Mage-OS in the installed Composer lock.');
}
$deployment = sourceDeployment();
sourceEncryptionKey($deployment);
$env = $deployment->getConfigData();
if (!localDatabase($env, $database, $address, gethostbynamel('db'), getenv())) {
    rejectSource('Expected a single local database on this project’s db service. Remote, overridden or ambiguous connections cannot be migrated.');
}
if (($env['remote_storage']['driver'] ?? 'file') !== 'file' ||
    !preg_match('/^[a-zA-Z0-9_]*$/D', $env['db']['table_prefix'] ?? '')) {
    rejectSource('Expected local media storage and a standard table prefix.');
}
printf("%s %s %d.%d %s %s\n", $platform, $version, PHP_MAJOR_VERSION, PHP_MINOR_VERSION,
    hash_file('sha256', 'composer.lock'), $product);
