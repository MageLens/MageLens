<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

require_once __DIR__ . '/configure-env.php';

function migratedEnvironment(array $env, array $connection, array $scopes): array
{
    unset($env['queue'], $env['http_cache_hosts'], $env['remote_storage'], $env['cache'], $env['session'], $env['lock']);
    $env['db'] = ['table_prefix' => $env['db']['table_prefix'] ?? '', 'connection' => ['default' => $connection]];
    $env['session'] = ['save' => 'files'];
    $env['cache']['frontend']['default'] = [
        'backend' => 'Magento\\Framework\\Cache\\Backend\\Redis',
        'backend_options' => ['server' => 'redis', 'port' => '6379', 'database' => '0'],
    ];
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
$target = 'app/etc/env.php';
$existing = file_exists($target);
$env = $existing ? require $target : json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
$prefix = $env['db']['table_prefix'] ?? '';
if (!preg_match('/^[a-zA-Z0-9_]*$/D', $prefix) || empty($env['crypt']['key'])) throw new RuntimeException();
$connection = ['host' => 'db', 'dbname' => $schema, 'username' => 'magento', 'password' => 'magento', 'active' => '1'];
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
$temp = tempnam('app/etc', '.migration-');
try {
    $contents = "<?php\nreturn " . var_export($env, true) . ";\n";
    if (file_put_contents($temp, $contents) !== strlen($contents) || !link($temp, $target)) throw new RuntimeException();
} finally {
    unlink($temp);
}
