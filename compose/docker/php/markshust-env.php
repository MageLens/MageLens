<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

require_once __DIR__ . '/configure-env.php';
require_once __DIR__ . '/markshust-source.php';

// Empty arrays and unset keys would leave config.php values in Magento's recursive merge.
const REDIS_CONNECTION_OPTIONS = ['password', 'username', 'sentinel_master', 'sentinel_servers',
    'sentinel_password', 'sentinel', 'cluster', 'load_from_slave', 'load_from_slaves'];

function localRedisOverrides(array $options, string $hostKey, string $database): array
{
    $local = [$hostKey => 'redis', 'port' => '6379', 'database' => $database];
    foreach (['host', 'server'] as $key) {
        if (isset($options[$key])) $local[$key] = 'redis';
    }
    foreach (REDIS_CONNECTION_OPTIONS as $key) {
        if (isset($options[$key])) $local[$key] = null;
    }
    foreach (['remote_backend_options', 'local_backend_options'] as $key) {
        if (isset($options[$key]['server']) || isset($options[$key]['host'])) {
            $local[$key] = localRedisOverrides($options[$key], 'server', $database);
        }
    }
    return $local;
}

function localRedisSettings(array $options): bool
{
    foreach ($options as $key => $value) {
        if (in_array($key, ['server', 'host'], true) && $value !== 'redis') return false;
        if ($key === 'port' && (string)$value !== '6379') return false;
        if (in_array($key, REDIS_CONNECTION_OPTIONS, true) && !empty($value)) return false;
        if (is_array($value) && !localRedisSettings($value)) return false;
    }
    return true;
}

function localServiceSettings(array $config, array $env, array $environment): bool
{
    if (preg_grep('/^MAGENTO_DC__?(CACHE|SESSION|OVERRIDE)($|__)/i', array_keys($environment))) return false;
    $effective = array_replace_recursive($config, $env);
    foreach ($effective['cache']['frontend'] ?? [] as $frontend) {
        if (!localRedisSettings($frontend['backend_options'] ?? [])) return false;
    }
    return localRedisSettings($effective['session']['redis'] ?? []);
}

function migratedEnvironment(array $env, array $connection, array $scopes, array $config = []): array
{
    // Discover inherited services without copying unrelated config.php settings into env.php.
    $effective = array_replace_recursive($config, $env);
    $env['db']['connection']['default'] = array_replace($env['db']['connection']['default'] ?? [], $connection);
    $env['cache']['frontend']['default']['backend'] = 'Magento\\Framework\\Cache\\Backend\\Redis';
    $frontends = $effective['cache']['frontend'] ?? [];
    $frontends['default'] ??= [];
    foreach ($frontends as $name => $frontend) {
        $options = $frontend['backend_options'] ?? [];
        if ($name !== 'default' && !isset($options['server']) && !isset($options['host'])
            && !isset($options['remote_backend_options']) && !isset($options['local_backend_options'])
            && !isset($options['cluster'])) continue;
        $env['cache']['frontend'][$name]['backend_options'] = array_replace_recursive(
            $env['cache']['frontend'][$name]['backend_options'] ?? [],
            localRedisOverrides($options, 'server', $name === 'default' ? '0' : '1')
        );
    }
    $env['session']['save'] = $effective['session']['save'] ?? 'files';
    if ($env['session']['save'] === 'redis' || isset($effective['session']['redis'])) {
        $env['session']['redis'] = array_replace($env['session']['redis'] ?? [],
            localRedisOverrides($effective['session']['redis'] ?? [], 'host', '2'));
    }
    // MageLens provides database queues, without an external broker or reverse proxy.
    foreach (['amqp', 'stomp'] as $broker) {
        if (isset($effective['queue'][$broker])) {
            $env['queue']['default_connection'] = 'db';
            $env['queue'][$broker]['host'] = '127.0.0.1';
        }
    }
    foreach ($effective['http_cache_hosts'] ?? [] as $index => $host) {
        $env['http_cache_hosts'][$index] = array_replace($host, ['host' => 'app', 'port' => '80']);
    }
    if (($effective['lock']['provider'] ?? '') === 'zookeeper') $env['lock']['provider'] = 'db';

    $local = require __DIR__ . '/env.php.sample';
    $defaults = &$local['system']['default'];
    $defaults['catalog']['search'] = ['engine' => 'opensearch', 'opensearch_server_hostname' => 'opensearch',
        'opensearch_server_port' => 9200, 'opensearch_enable_auth' => 0];
    $defaults['admin']['url'] = ['use_custom' => 0, 'use_custom_path' => 0];
    foreach (['secure', 'unsecure'] as $type) {
        $base = $defaults['web'][$type]['base_url'];
        $defaults['web'][$type] += ['base_link_url' => $base, 'base_static_url' => $base . 'static/', 'base_media_url' => $base . 'media/'];
    }
    foreach (['websites', 'stores'] as $scope) {
        $scopes[$scope] = array_merge($scopes[$scope] ?? [], array_keys($config['system'][$scope] ?? []));
    }
    return coverageEnvironment($env, $local, $scopes);
}

function migratedEncryptionKey(array $env, string $schema, ?string $payload): string
{
    // A missing transfer must never fall back to a stale source file. Maintenance
    // can reuse only settings already bound to this workspace's imported schema.
    if ($payload === null && ($env['db']['connection']['default']['dbname'] ?? '') !== $schema) {
        throw new RuntimeException('Missing migrated encryption key.');
    }
    $key = $payload === null ? ($env['crypt']['key'] ?? null) : json_decode($payload, true, flags: JSON_THROW_ON_ERROR);
    if (!resolvedEncryptionKey($key)) {
        throw new RuntimeException('Missing or unresolved encryption key.');
    }
    return $key;
}

if (realpath($_SERVER['SCRIPT_FILENAME']) !== __FILE__) return;

// Only the destination sees the imported schema. Resolve scopes before the first Magento command.
set_exception_handler(static function () {
    fwrite(STDERR, "Cannot verify the imported database or its local configuration. Check the migration state before retrying.\n");
    exit(1);
});
$schema = $argv[1];
if (!preg_match('/^ml[a-f0-9]{16}$/D', $schema)) throw new RuntimeException();
$target = '/migration/env.php';
if (is_link($target) || !is_file($target) || fileinode($target) !== fileinode('app/etc/env.php')) throw new RuntimeException();
$existing = filesize($target) > 0;
$config = require 'app/etc/config.php';
// /source is the original, read-only tree. PHP sees a separate writable file at app/etc/env.php.
$env = require $existing ? 'app/etc/env.php' : '/source/app/etc/env.php';
$receiveKey = ($argv[2] ?? '') === '--receive-key';
if (($existing && $receiveKey) || getenv('MAGENTO_DC_CRYPT__KEY') !== false) throw new RuntimeException();
$env['crypt']['key'] = migratedEncryptionKey($env, $schema, $receiveKey ? stream_get_contents(STDIN) : null);
$prefix = $env['db']['table_prefix'] ?? $config['db']['table_prefix'] ?? '';
if (!preg_match('/^[a-zA-Z0-9_]*$/D', $prefix)) throw new RuntimeException();
$connection = ['host' => 'db', 'dbname' => $schema, 'username' => 'magento', 'password' => 'magento', 'active' => '1'];
$candidate = $env;
if (!$existing) $candidate['db']['connection']['default'] = array_replace($env['db']['connection']['default'] ?? [], $connection);
if (!localDatabaseSettings($config, $candidate, $schema, getenv())) {
    fwrite(STDERR, "Unsafe database connection or resource mapping in the destination. Check config.php and env.php before retrying.\n");
    exit(1);
}
$db = new PDO("mysql:host=db;dbname=$schema", 'magento', 'magento');
$scopes = [];
foreach (['websites' => 'store_website', 'stores' => 'store'] as $scope => $table) {
    $scopes[$scope] = $db->query("SELECT code FROM `$prefix$table`")->fetchAll(PDO::FETCH_COLUMN);
    if (!$scopes[$scope]) throw new RuntimeException();
}
if (!$db->query("SELECT COUNT(*) FROM `{$prefix}setup_module`")->fetchColumn()) throw new RuntimeException();
if ($existing) {
    // Never repair a changed database target by silently selecting another schema.
    $connections = $env['db']['connection'] ?? [];
    if (array_keys($connections) !== ['default'] || array_diff_assoc($connection, $connections['default'])) throw new RuntimeException();
}
$updated = migratedEnvironment($env, $connection, $scopes, $config);
if (!localServiceSettings($config, $updated, getenv())) {
    fwrite(STDERR, "Unsafe cache or session service in the destination. Check deployment settings before retrying.\n");
    exit(1);
}
if ($existing && $updated === $env) exit;
umask(0077);
$temp = tempnam('/migration', '.migration-');
try {
    $contents = "<?php\nreturn " . var_export($updated, true) . ";\n";
    if (file_put_contents($temp, $contents) !== strlen($contents) || !rename($temp, $target)) throw new RuntimeException();
} finally {
    if (is_file($temp)) unlink($temp);
}
