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
echo "PASS: local database validation and scoped migration settings.\n";
