<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace Magento\Config\App\Config\Type { class System {} }
namespace {
    $hooks = dirname(getenv('MAGELENS_XML_HOOKS') ?: (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php');
    require_once $hooks . '/xml-data.php';
    require_once $hooks . '/xml-config-cache.php';
    require $hooks . '/xml-recorder.php';

    use Magento\Config\App\Config\Type\System;
    use MageLens\XmlCoverage\{ConfigCache, Recorder};

    $path = 'catalog/frontend/grid_per_page';
    $manifest = ['run' => 'example', 'id' => 'example', 'paths' => ['catalog/frontend' => false, $path => true],
        'configProviders' => 'providers', 'modularOrigins' => ["default/$path" => 'default-origin']];
    (new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest);
    $loaded = new WeakMap();
    $system = new System();
    $external = new System();
    $stale = new System();
    $proof = ['providers' => 'providers', 'origins' => ['default' => ['catalog' => ['frontend' => ['grid_per_page' => "default/$path"]]]]];
    $loaded[$system] = ['' => $proof];
    $loaded[$external] = ['' => ['providers' => 'providers', 'origins' => ['default' => ['catalog' => ['frontend' => false]]]]];
    $loaded[$stale] = ['default' => array_replace($proof, ['providers' => 'old-providers'])];
    (new ReflectionProperty(ConfigCache::class, 'loaded'))->setValue(null, $loaded);
    Recorder::read('12', $path, 'default', '', $system, 'default');
    Recorder::mutation($path);
    Recorder::read('12', $path, 'default', '', $system, 'default');
    Recorder::read(null, $path, 'default', '', $system, 'default');
    Recorder::read(null, $path, 'default', '', $external, 'default');
    Recorder::read(['custom' => '1'], $path, 'default', '', $external, 'default');
    Recorder::read('36', $path, 'default', '', $stale, 'default');
    $record = Recorder::finish(true);
    if (count($record['events']) !== 1 || $record['events'][0]['hits'] !== 3 || ($record['cacheReads'] ?? []) !== [
        ['path' => $path, 'scope' => ['type' => 'default', 'code' => '']],
    ]) throw new RuntimeException('Only the serving cache determines provenance, and a stale source is unmeasured');
    Recorder::mutation('design/theme/theme_id');
    try {
        Recorder::finish(true);
        throw new LogicException('Expected the theme selection guard');
    } catch (RuntimeException $error) {
        if (!str_contains($error->getMessage(), 'Configuration changed during collection')) throw $error;
    }
    echo "Configuration attribution follows the cached source while theme mutations still fail integrity checks.\n";
}
