<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

require_once __DIR__ . '/configure-env.php';
require_once __DIR__ . '/markshust-source.php';

function localRedis(array $options, string $hostKey, string $database): array
{
    unset($options['password'], $options['sentinel_master'], $options['sentinel_servers'], $options['sentinel_password']);
    return array_replace($options, [$hostKey => 'redis', 'port' => '6379', 'database' => $database]);
}

function migratedEnvironment(array $env, array $connection, array $scopes): array
{
    // Keep application and extension settings, including options inside service sections.
    $env['db']['connection']['default'] = array_replace($env['db']['connection']['default'] ?? [], $connection);
    $env['cache']['frontend']['default']['backend'] = 'Magento\\Framework\\Cache\\Backend\\Redis';
    foreach ($env['cache']['frontend'] as $name => $frontend) {
        $options = $frontend['backend_options'] ?? [];
        if ($name !== 'default' && !isset($options['server'])) continue;
        $env['cache']['frontend'][$name]['backend_options'] = localRedis($options, 'server', $name === 'default' ? '0' : '1');
    }
    $env['session']['save'] ??= 'files';
    if (isset($env['session']['redis'])) {
        $env['session']['redis'] = localRedis($env['session']['redis'], 'host', '2');
    }
    // MageLens provides database queues, without an external broker or reverse proxy.
    foreach (['amqp', 'stomp'] as $broker) {
        if (isset($env['queue'][$broker])) {
            $env['queue']['default_connection'] = 'db';
            $env['queue'][$broker]['host'] = '127.0.0.1';
        }
    }
    foreach ($env['http_cache_hosts'] ?? [] as $index => $host) {
        $env['http_cache_hosts'][$index] = array_replace($host, ['host' => 'app', 'port' => '80']);
    }
    if (($env['lock']['provider'] ?? '') === 'zookeeper') $env['lock']['provider'] = 'db';

    $local = require __DIR__ . '/env.php.sample';
    $defaults = &$local['system']['default'];
    $defaults['catalog']['search'] = ['engine' => 'opensearch', 'opensearch_server_hostname' => 'opensearch',
        'opensearch_server_port' => 9200, 'opensearch_enable_auth' => 0];
    $defaults['admin']['url'] = ['use_custom' => 0, 'use_custom_path' => 0];
    foreach (['secure', 'unsecure'] as $type) {
        $base = $defaults['web'][$type]['base_url'];
        $defaults['web'][$type] += ['base_link_url' => $base, 'base_static_url' => $base . 'static/', 'base_media_url' => $base . 'media/'];
    }
    return coverageEnvironment($env, $local, $scopes);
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
$env['crypt']['key'] ??= $config['crypt']['key'] ?? null;
$prefix = $env['db']['table_prefix'] ?? $config['db']['table_prefix'] ?? '';
if (!preg_match('/^[a-zA-Z0-9_]*$/D', $prefix) || empty($env['crypt']['key'])) throw new RuntimeException();
$connection = ['host' => 'db', 'dbname' => $schema, 'username' => 'magento', 'password' => 'magento', 'active' => '1'];
$candidate = $existing ? $env : migratedEnvironment($env, $connection, []);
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
    // A resumed install must never replace a destination file.
    $connections = $env['db']['connection'] ?? [];
    if (array_keys($connections) !== ['default'] || array_diff_assoc($connection, $connections['default'])) throw new RuntimeException();
    exit;
}
$env = migratedEnvironment($env, $connection, $scopes);
umask(0077);
$temp = tempnam('/migration', '.migration-');
try {
    $contents = "<?php\nreturn " . var_export($env, true) . ";\n";
    if (file_put_contents($temp, $contents) !== strlen($contents) || !rename($temp, $target)) throw new RuntimeException();
} finally {
    if (is_file($temp)) unlink($temp);
}
