<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace Magento\Framework\App {
    // The recorder can resolve a report scope without querying configuration rows.
    class ResourceConnection {
        public static ?array $stores = null;
        public static array $websites = [];
        public static array $queries = [];
        public function getTableName(string $table): string { return 'prefix_' . $table; }
        public function getConnection(): self { return $this; }
        public function fetchRow(string $sql, array $bind): array|false
        {
            self::$queries[] = [$sql, $bind];
            if (self::$stores === null) throw new \RuntimeException('No database');
            if (preg_match('~ FROM prefix_store_website WHERE (website_id|code) = \?$~D', $sql, $match)) {
                foreach (self::$websites as $id => $row) {
                    if ($bind[0] === ($match[1] === 'website_id' ? (string) $id : $row['code'])) return ['scope_id' => $id] + $row;
                }
                return false;
            }
            if (!preg_match('~ WHERE store\.(store_id|code) = \?$~D', $sql, $match)) throw new \LogicException('Unexpected scope lookup');
            foreach (self::$stores as $id => $row) {
                if ($bind[0] === ($match[1] === 'store_id' ? (string) $id : $row['code'])) return ['scope_id' => $id] + $row;
            }
            return false;
        }
        public function fetchAll(string $sql, array $bind): array { return []; }
    }
    class ObjectManager {
        // $finish() treats an uninitialized object manager as a CLI
        // command without DI hooks; the store lookup needs an initialized one.
        public static bool $initialized = true;
        public static function getInstance(): self
        {
            if (!self::$initialized) throw new \RuntimeException('ObjectManager isn\'t initialized');
            return new self();
        }
        public function get(string $class): object { return new $class(); }
    }
}
namespace Magento\Config\App\Config\Type { class System {} }
namespace {
    $hooks = dirname(getenv('MAGELENS_XML_HOOKS') ?: (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php');
    require_once $hooks . '/xml-config-cache.php';
    require $hooks . '/xml-recorder.php';

    use Magento\Config\App\Config\Type\System;
    use Magento\Framework\App\ResourceConnection;
    use MageLens\XmlCoverage\{ConfigCache, Recorder};

    $path = 'catalog/frontend/grid_per_page';
    $manifest = ['run' => 'example', 'id' => 'example', 'paths' => ['catalog/frontend' => false, $path => true],
        'scopes' => ['stores' => ['1' => 'existing_store'], 'websites' => ['1' => 'base']],
        'configProviders' => 'providers', 'modularOrigins' => ["default/$path" => 'example-origin']];
    (new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest);
    ResourceConnection::$stores = [7 => ['code' => 'added_store', 'website' => 'base']];
    ResourceConnection::$websites = [9 => ['code' => 'added_website']];
    $system = new System();
    $loaded = new WeakMap();
    $loaded[$system] = ['' => ['providers' => 'providers', 'origins' => [
        'stores' => ['existing_store' => ['catalog' => ['frontend' => ['grid_per_page' => "default/$path"]]],
            7 => ['catalog' => ['frontend' => ['grid_per_page' => "default/$path"]]]],
        'websites' => [9 => ['catalog' => ['frontend' => ['grid_per_page' => false]]]],
    ]]];
    (new ReflectionProperty(ConfigCache::class, 'loaded'))->setValue(null, $loaded);
    Recorder::read('12', $path, 'store', 1, $system, 'stores/existing_store');
    Recorder::read('12', $path, 'store', 7, $system, 'stores/7');
    Recorder::read('12', $path, 'website', 9, $system, 'websites/9');
    $opaque = new System();
    Recorder::read(['grid_per_page' => '12'], 'catalog/frontend', 'store', 7, $opaque, 'stores/7');
    Recorder::read('12', $path, 'store', 'added_store', $opaque, 'stores/added_store');
    Recorder::read('12', $path, 'website', 9, $opaque, 'websites/9');
    \Magento\Framework\App\ObjectManager::$initialized = false;
    $data = Recorder::finish(true);
    if (array_column(array_column($data['events'], 'requestedScope'), 'code') !== ['existing_store', 'added_store']
        || array_column($data['events'], 'id') !== ['example-origin', 'example-origin']) {
        throw new RuntimeException('Proven XML must be credited for existing and added scopes, and an external value must not earn credit');
    }
    if (($data['cacheReads'] ?? []) !== [
        ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_store', 'website' => 'base']],
        ['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'added_website']],
    ]) throw new RuntimeException('Incomplete cache proof keeps the precise added-scope alias and store fallback');
    if (count(ResourceConnection::$queries) !== 3 || !str_ends_with(ResourceConnection::$queries[0][0], 'store.store_id = ?')
        || !str_ends_with(ResourceConnection::$queries[1][0], 'website_id = ?') || !str_ends_with(ResourceConnection::$queries[2][0], 'store.code = ?')) {
        throw new RuntimeException('Added scopes must be looked up by the requested code or ID');
    }
    echo "Existing and added scopes share cache attribution, including numeric and code aliases.\n";
}
