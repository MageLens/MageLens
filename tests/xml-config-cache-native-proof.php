<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/php-coverage/index.php';

$file = '/var/www/html/app/etc/config.php';
$backup = $file . '.magelens-cache-proof';
switch ($argv[1] ?? '') {
    case 'override-deployment':
        $config = require $file;
        if (is_file($backup) || isset($config['system']['default']['application_blog']['display']['heading'])) {
            throw new RuntimeException('Cache proof requires an unused deployment fixture path');
        }
        if (!copy($file, $backup)) throw new RuntimeException('Cannot back up the fixture configuration');
        $config['system']['default']['application_blog']['display']['heading'] = 'Journal';
        if (file_put_contents($file, '<?php return ' . var_export($config, true) . ';', LOCK_EX) === false) {
            throw new RuntimeException('Cannot set the fixture deployment override');
        }
        break;
    case 'restore-deployment':
        if (is_file($backup) && !rename($backup, $file)) throw new RuntimeException('Cannot restore the fixture configuration');
        break;
    case 'prime-deployment':
        require '/var/www/html/app/bootstrap.php';
        $om = \Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
        $system = $om->get(\Magento\Config\App\Config\Type\System::class);
        foreach (['default', 'stores/magelens_added_store'] as $scope) {
            if ($system->get("$scope/application_blog/display/heading") !== 'Journal') {
                throw new RuntimeException("Unexpected native configuration value for $scope");
            }
        }
        break;
    case 'remove-evidence':
        require '/var/www/html/app/bootstrap.php';
        require_once '/application/docker/php/xml-config-cache.php';
        $key = (new ReflectionClass(\MageLens\XmlCoverage\ConfigCache::class))->getConstant('PROVENANCE_KEY');
        $om = \Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
        $cache = $om->get(\Magento\Framework\App\Cache\Type\Config::class);
        if (!$cache->load('system_default') || !$cache->load($key) || !$cache->remove($key)) {
            throw new RuntimeException('Cannot remove the cache evidence while retaining the native entry');
        }
        break;
    case 'check-php':
        require_once '/opt/pcov-tools/pcov_manifest_tools.php';
        $run = $argv[2] ?? '';
        if (!Php\validId($run)) throw new InvalidArgumentException('Invalid fixture run ID');
        $uncertain = 0;
        foreach (glob("/coverage/raw/php/$run/*.json") as $file) {
            $request = Php\readJson($file);
            parse_str(parse_url($request['uri'] ?? '', PHP_URL_QUERY) ?? '', $query);
            if (($query['proof'] ?? null) !== 'uncertain') continue;
            $pcov = pcov_record_load(substr($file, 0, -5) . '.pcov');
            $hit = false;
            foreach ($pcov['records'] as $source => $lines) {
                if (str_ends_with($source, '/Application/Blog/Controller/Index/Configuration.php')
                    && array_filter($lines, static fn(int $hits): bool => $hits > 0)) $hit = true;
            }
            if (!$hit) throw new RuntimeException('An uncertain XML read lost its executed PHP controller lines');
            $uncertain++;
        }
        if ($uncertain !== 2) throw new RuntimeException('Expected an uncertain PHP coverage record in each tested scope');
        break;
    default:
        throw new InvalidArgumentException('Unknown XML configuration cache proof step');
}
