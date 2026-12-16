<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

$root = require __DIR__ . '/project-root.php';
require "$root/docker/php/markshust-source.php";
require "$root/docker/php/markshust-env.php";

function check(bool $result, string $message): void
{
    if (!$result) throw new RuntimeException($message);
}

$enterprise = ['magento/product-enterprise-edition' => '2.4.8-p5'];
$community = ['magento/product-community-edition' => '2.4.8'];
foreach ([$enterprise, $community + $enterprise] as $versions) {
    check(installedProduct($versions) === ['magento', '2.4.8-p5', 'Adobe Commerce'], 'Adobe Commerce detection failed');
}
check(installedProduct($community) === ['magento', '2.4.8', 'Magento Open Source'], 'Magento detection failed');
check(installedProduct(['mage-os/product-community-edition' => '2.3.0']) === ['mageos', '2.3.0', 'Mage-OS'], 'Mage-OS detection failed');

$connection = ['host' => 'db', 'dbname' => 'shop'];
$env = [
    'db' => ['connection' => ['default' => $connection], 'table_prefix' => 'shop_'],
    'crypt' => ['key' => 'preserve'],
    'system' => ['stores' => ['fr' => [
        'design' => ['theme' => ['theme_id' => 17]],
        'web' => ['secure' => ['base_url' => 'https://previous.test/']],
        'catalog' => ['search' => ['opensearch_server_hostname' => 'previous']],
    ]]],
    'queue' => ['amqp' => ['host' => 'previous']],
    'cache' => ['frontend' => ['page_cache' => ['backend_options' => ['server' => 'previous']]]],
    'session' => ['redis' => ['host' => 'previous']],
];
$ip = '172.20.0.2';
check(localDatabase($env, 'shop', $ip, [$ip], []), 'Stock local database rejected');
foreach ([['other', [$ip], []], ['shop', [$ip, '172.20.0.3'], []], ['shop', false, []],
          ['shop', [$ip], ['MAGENTO_DC__DB__CONNECTION__DEFAULT__HOST' => 'other']]] as [$name, $addresses, $vars]) {
    check(!localDatabase($env, $name, $ip, $addresses, $vars), 'Ambiguous database accepted');
}
foreach ([['default' => ['host' => 'other']], ['default' => ['port' => 3307]], ['extra' => $connection]] as $override) {
    $unsafe = array_replace_recursive($env, ['db' => ['connection' => $override]]);
    check(!localDatabase($unsafe, 'shop', $ip, [$ip], []), 'External database accepted');
}
putenv('APPLICATION_DOMAIN=copy.test');
putenv('APPLICATION_HTTPS_PORT=18444');
$destination = ['host' => 'db', 'dbname' => 'copy'];
$copy = migratedEnvironment($env, $destination, ['websites' => ['base'], 'stores' => ['fr', 'en']]);
check($copy['db']['connection'] === ['default' => $destination] && $copy['db']['table_prefix'] === 'shop_', 'Wrong schema');
check($copy['crypt'] === $env['crypt'] && $copy['system']['stores']['fr']['design'] === $env['system']['stores']['fr']['design'], 'Lost key or theme');
check(!str_contains(json_encode($copy), 'previous') && $copy['session']['save'] === 'files', 'Retained a source service');
foreach ([$copy['system']['default'], $copy['system']['websites']['base'], ...array_values($copy['system']['stores'])] as $scope) {
    check($scope['web']['secure']['base_url'] === 'https://copy.test:18444/', 'Wrong scoped URL');
    check($scope['catalog']['search']['opensearch_server_hostname'] === 'opensearch', 'Wrong search host');
}
$custom = array_replace_recursive($env, [
    'db' => ['connection' => ['default' => ['driver_options' => [1002 => 'SET NAMES utf8mb4']]]],
    'queue' => ['consumers_wait_for_messages' => 0, 'amqp' => ['virtualhost' => '/store']],
    'cache' => ['frontend' => ['default' => ['id_prefix' => 'store_', 'backend_options' => ['compress_data' => 1]]]],
    'session' => ['save' => 'redis', 'redis' => ['max_concurrency' => 12]],
    'lock' => ['provider' => 'db', 'config' => ['prefix' => 'store']],
    'remote_storage' => ['driver' => 'file'],
    'extension' => ['enabled' => true],
]);
$runtime = migratedEnvironment($custom, $destination, []);
foreach (['extension', 'lock', 'remote_storage'] as $section) {
    check($runtime[$section] === $custom[$section], "Lost $section settings");
}
check($runtime['db']['connection']['default']['driver_options'] === $custom['db']['connection']['default']['driver_options']
    && $runtime['cache']['frontend']['default']['id_prefix'] === 'store_'
    && $runtime['cache']['frontend']['default']['backend_options']['compress_data'] === 1
    && $runtime['queue']['consumers_wait_for_messages'] === 0 && $runtime['queue']['amqp']['virtualhost'] === '/store'
    && $runtime['session']['redis']['max_concurrency'] === 12, 'Lost nested settings');
check($runtime['queue']['default_connection'] === 'db' && $runtime['session']['redis']['host'] === 'redis'
    && $runtime['cache']['frontend']['page_cache']['backend_options']['server'] === 'redis', 'Source services still active');
echo "PASS: local database validation and scoped migration settings.\n";

$config = ['resource' => ['catalog' => ['connection' => 'external']],
    'db' => ['connection' => ['external' => ['host' => 'external.invalid']]]];
foreach ([$config, ['db' => $config['db']], ['resource' => $config['resource']],
    ['db' => ['slave_connection' => ['default' => ['host' => 'external.invalid']]]]] as $unsafe) {
    check(!localDatabase($env, 'shop', $ip, [$ip], [], $unsafe), 'Source config.php escaped validation');
    check(!localDatabaseSettings($unsafe, $copy, 'copy', []), 'Destination config.php escaped validation');
}
check(localDatabaseSettings(['db' => ['connection' => ['default' => ['host' => 'old']]]], $copy, 'copy', []),
    'env.php must take precedence over config.php');
check(!localDatabaseSettings([], $copy, 'copy', ['MAGENTO_DC_RESOURCE__DEFAULT__CONNECTION' => 'external']), 'Resource override accepted');

$prod = ['name' => 'vendor/module', 'version' => 'dev-main', 'source' => ['reference' => 'abc'], 'dist' => ['reference' => 'abc']];
$dev = ['name' => 'vendor/test', 'version' => '1.0.0', 'dist' => ['reference' => 'def']];
$lock = ['packages' => [$prod], 'packages-dev' => [$dev]];
$installed = ['dev' => true, 'packages' => [$dev, $prod]];
check(matchesComposerLock($lock, $installed), 'Matching install rejected');
check(matchesComposerLock($lock, ['dev' => false, 'packages' => [$prod]]), 'Valid no-dev install rejected');
check(!matchesComposerLock($lock, ['dev' => true, 'packages' => [$prod]]), 'Missing development dependency accepted');
foreach (['source', 'dist'] as $type) {
    $changed = $installed;
    $changed['packages'][1][$type]['reference'] = 'another-commit';
    check(!matchesComposerLock($lock, $changed), 'Different dev-main reference accepted');
}
$installed['packages'][0]['version'] = '1.1.0';
check(!matchesComposerLock($lock, $installed), 'Different installed development version accepted');
echo "PASS: merged connection and resource configuration and locked Composer references.\n";
