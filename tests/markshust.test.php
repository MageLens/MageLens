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
require "$root/docker/php/theme-scope.php";

use function MageLens\Core\PhpCoverage\V1\assertContract as check;
require_once dirname(__DIR__) . '/node_modules/@magelens/core/php-coverage/v1/assert-contract.php';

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

$services = [
    'cache' => ['frontend' => [
        'default' => ['backend_options' => ['load_from_slave' => ['server' => 'external.invalid']]],
        'page_cache' => ['backend_options' => ['server' => 'external.invalid', 'port' => 6380, 'password' => 'old']],
        'other' => ['backend_options' => ['remote_backend_options' => ['server' => 'external.invalid']]],
    ]],
    'session' => ['save' => 'redis', 'redis' => ['host' => 'external.invalid', 'port' => '6381',
        'sentinel_master' => 'shop', 'sentinel_servers' => 'external.invalid:26379', 'max_concurrency' => 10]],
    'system' => ['websites' => ['extra' => ['web' => ['secure' => ['base_static_url' => 'https://previous.test/']]]]],
];
check(!localServiceSettings($services, [], []), 'External services accepted');
$initial = migratedEnvironment(['extension' => ['key' => 'keep']], $destination,
    ['websites' => ['base'], 'stores' => ['fr']], $services);
$effective = array_replace_recursive($services, $initial);
check(localServiceSettings($services, $initial, []) && !str_contains(json_encode($effective), 'external.invalid'),
    'Inherited Redis or Sentinel endpoint survived the deployment config merge');
check($effective['session']['save'] === 'redis' && $effective['session']['redis']['host'] === 'redis'
    && $effective['session']['redis']['max_concurrency'] === 10
    && $effective['cache']['frontend']['page_cache']['backend_options']['server'] === 'redis'
    && empty($effective['cache']['frontend']['page_cache']['backend_options']['password']), 'Inherited service settings incorrect');
foreach (['MAGENTO_DC_CACHE__FRONTEND__DEFAULT__BACKEND_OPTIONS__SERVER', 'MAGENTO_DC_SESSION__REDIS__HOST'] as $name) {
    check(!localServiceSettings($services, $initial, [$name => 'other']), 'Deployment service override accepted');
}
putenv('APPLICATION_DOMAIN=updated.test');
putenv('APPLICATION_HTTPS_PORT=19444');
$services['cache']['frontend']['added']['backend_options']['server'] = 'external.invalid';
$updated = migratedEnvironment($initial, $destination, ['stores' => ['en']], $services);
check(localServiceSettings($services, $updated, []) && $updated['extension'] === $initial['extension'], 'Maintenance lost settings');
foreach ([$updated['system']['default'], ...array_values($updated['system']['websites']), ...array_values($updated['system']['stores'])] as $scope) {
    foreach (['secure', 'unsecure'] as $type) {
        foreach (['base_url' => '', 'base_link_url' => '', 'base_static_url' => 'static/', 'base_media_url' => 'media/'] as $key => $suffix) {
            check($scope['web'][$type][$key] === "https://updated.test:19444/$suffix", "Stale $type $key after maintenance");
        }
    }
}
check(migratedEnvironment($updated, $destination, [], $services) === $updated, 'Repeated maintenance changed runtime settings');
echo "PASS: inherited service isolation and refreshed scoped URLs.\n";

function testTheme(string $path, ?object $parent = null): object
{
    return new class($path, $parent) {
        public function __construct(private string $path, private ?object $parent) {}
        public function getFullPath(): string { return $this->path; }
        public function getParentTheme(): ?object { return $this->parent; }
    };
}
$hyva = testTheme('frontend/Hyva/default-csp');
check(storefrontProfile($hyva) === 'hyva', 'Active Hyva CSP theme missed');
check(storefrontProfile(testTheme('frontend/Custom/child', $hyva)) === 'hyva', 'Inherited Hyva CSP theme missed');
check(storefrontProfile(testTheme('frontend/Custom/child', testTheme('frontend/Magento/luma'))) === 'luma', 'Incorrect Luma profile');
echo "PASS: storefront profiles use the active theme and its ancestors.\n";

$history = bin2hex(random_bytes(16)) . "\n" . bin2hex(random_bytes(16));
$override = ['crypt' => ['key' => $history]];
check(localDatabase($env, 'shop', $ip, [$ip], ['MAGENTO_DC__OVERRIDE' => json_encode($override)]),
    'Encryption-only override blocked');
foreach (['db', 'resource'] as $name) {
    check(!localDatabase($env, 'shop', $ip, [$ip], ['MAGENTO_DC__OVERRIDE' => json_encode($override + [$name => []])]),
        'Mixed deployment override bypassed database isolation');
}
foreach ([$env, ['crypt' => ['key' => '#env(STORE_KEY)']], []] as $source) {
    check(migratedEncryptionKey($source, 'copy', json_encode($history)) === $history,
        'Lost the effective key history during transfer');
}
check(migratedEncryptionKey($copy, 'copy', null) === $copy['crypt']['key'], 'Maintenance changed the local key');
foreach ([null, '', 'null', '""', '"  "', '"#env(STORE_KEY)"', '"truncated'] as $invalid) {
    try {
        migratedEncryptionKey($env, 'copy', $invalid);
    } catch (RuntimeException|JsonException) {
        continue;
    }
    throw new RuntimeException('Invalid transfer fell back to the stale source key');
}
echo "PASS: encryption key history, override isolation and missing transfer rejection.\n";
