<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace Magento\Framework\App {
    // Scope identities and empty configuration rows returned by the database.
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
namespace {
    $hooks = dirname(getenv('MAGELENS_XML_HOOKS') ?: (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php');
    require $hooks . '/xml-data.php';
require $hooks . '/xml-recorder.php';

use Magento\Framework\App\ResourceConnection;
use MageLens\XmlCoverage\Recorder;

// A store or website created during collection is not in the run-start
// manifest (#139). Its reads are recorded as unmeasured, not as a failure.
$path = 'catalog/frontend/grid_per_page';
$key = 'stores/existing_store';
$manifest = [
    'run' => 'example',
    'id' => 'example',
    'paths' => ['catalog' => false, 'catalog/frontend' => false, $path => true],
    'scopes' => ['default' => ['' => ''], 'stores' => ['1' => 'existing_store'], 'websites' => ['1' => 'base']],
    'scopeCodes' => ['stores' => ['existing_store' => true], 'websites' => ['base' => true]],
    'originScopes' => [$key => [$path => 'example-origin']],
    'valueHashes' => [$key => [$path => hash('sha256', json_encode('12'))]],
];
$reset = static function () use ($manifest): void {
    foreach (['events', 'errors', 'addedScopes', 'addedLookups'] as $property) {
        // Before the fix the recorder has no addedScopes; the test then fails on the read itself.
        if (property_exists(Recorder::class, $property)) (new ReflectionProperty(Recorder::class, $property))->setValue(null, []);
    }
    (new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest);
};

$finish = static function (): array {
    \Magento\Framework\App\ObjectManager::$initialized = false;
    try { return Recorder::finish(true); } finally { \Magento\Framework\App\ObjectManager::$initialized = true; }
};

$reset();
Recorder::read('12', $path, 'store', 'existing_store');
Recorder::read('12', $path, 'store', 1);
Recorder::read('12', $path, 'store', new class { public function getCode(): string { return 'existing_store'; } });
$data = $finish();
if (count($data['events']) !== 1 || $data['events'][0]['hits'] !== 3 || $data['events'][0]['type'] !== 'config-read' || isset($data['addedScopes'])) {
    throw new RuntimeException('Reads in a run-start store by code, ID and object must stay config-read hits without added scopes');
}

$reset();
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read(['grid_per_page' => '12'], 'catalog/frontend', 'stores', 'added_during_test');
Recorder::read('12', $path, 'store', 7);
Recorder::read('12', $path, 'website', 'added_website');
Recorder::read('12', $path, 'website', '9');
Recorder::read('12', $path, 'store', new class { public function getCode(): string { return 'added_object'; } });
Recorder::read('12', $path, 'store', 'existing_store');
$data = $finish();
$expected = [
    ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_during_test']],
    ['path' => 'catalog/frontend', 'scope' => ['type' => 'stores', 'code' => 'added_during_test']],
    ['path' => $path, 'scope' => ['type' => 'stores', 'id' => '7']],
    ['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'added_website']],
    ['path' => $path, 'scope' => ['type' => 'websites', 'id' => '9']],
    ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_object']],
];
if (($data['addedScopes'] ?? null) !== $expected) {
    throw new RuntimeException('Reads in added scopes must be recorded once per path and scope: ' . json_encode($data['addedScopes'] ?? null));
}
if (count($data['events']) !== 1 || $data['events'][0]['requestedScope'] !== ['type' => 'stores', 'code' => 'existing_store']) {
    throw new RuntimeException('Added scopes must not hide the evidence of run-start scopes in the same request');
}

// Scope types outside default, websites and stores still fail the request.
$reset();
Recorder::read('12', $path, 'group', 'added_during_test');
try {
    $finish();
    throw new LogicException('An unknown scope type must fail XML collection');
} catch (RuntimeException $error) {
    if ($error->getMessage() !== 'Cannot attribute configuration read') throw $error;
}

// An added store found in the database is recorded with its code and website,
// and a website with its code. Each successful identity is reused for repeated reads.
ResourceConnection::$stores = [
    7 => ['code' => 'added_by_id', 'website' => 'base', 'website_id' => 1],
    8 => ['code' => 'added_during_test', 'website' => 'added_website', 'website_id' => 10],
];
ResourceConnection::$websites = [9 => ['code' => 'added_by_id_website'], 10 => ['code' => 'added_website']];
ResourceConnection::$queries = [];
$reset();
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read('12', $path, 'store', 7);
Recorder::read('12', $path, 'store', 'missing_store');
Recorder::read('12', $path, 'website', 'added_website');
Recorder::read('12', $path, 'website', 'added_website');
Recorder::read('12', $path, 'website', '9');
$data = $finish();
$expected = [
    ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_during_test', 'website' => 'added_website']],
    ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_by_id', 'website' => 'base']],
    ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'missing_store']],
    ['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'added_website']],
    ['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'added_by_id_website']],
];
if (($data['addedScopes'] ?? null) !== $expected) {
    throw new RuntimeException('Added stores must carry their code and website: ' . json_encode($data['addedScopes'] ?? null));
}
$storeLookup = 'SELECT store.store_id AS scope_id, store.website_id, store.code, website.code AS website FROM prefix_store store JOIN prefix_store_website website ON website.website_id = store.website_id WHERE store.';
$websiteLookup = 'SELECT website_id AS scope_id, code FROM prefix_store_website WHERE ';
if (ResourceConnection::$queries !== [
    [$storeLookup . 'code = ?', ['added_during_test']],
    [$storeLookup . 'store_id = ?', ['7']],
    [$storeLookup . 'code = ?', ['missing_store']],
    [$websiteLookup . 'code = ?', ['added_website']],
    [$websiteLookup . 'website_id = ?', ['9']],
]) {
    throw new RuntimeException('Added scopes must be looked up by the requested code or ID: ' . json_encode(ResourceConnection::$queries));
}

// An Admin field render does not fall back through scopes and its system.xml
// source is verified before rendering, so a render in an added store counts.
$field = 'catalog/frontend/grid_per_page';
$reset();
(new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest + ['fields' => [$field => ['field-id']], 'fieldHashes' => [$field => 'field-hash']]);
(new ReflectionProperty(Recorder::class, 'fieldSources'))->setValue(null, [$field => 'field-hash']);
foreach ([['stores', 'added_during_test'], ['stores', 7], ['stores', 'existing_store']] as [$type, $code]) {
    Recorder::render(new class($type, $code) {
        public function __construct(private string $type, private string|int $code) {}
        public function getFieldConfig(): array { return ['path' => 'catalog/frontend', 'id' => 'grid_per_page']; }
        public function getScope(): string { return $this->type; }
        public function getScopeId(): string|int { return $this->code; }
    });
}
$data = $finish();
$rendered = array_map(static fn(array $event) => [$event['type'], $event['requestedScope']['code']], $data['events']);
if ($rendered !== [['system-field-render', 'added_during_test'], ['system-field-render', 'added_by_id'], ['system-field-render', 'existing_store']]
    || isset($data['addedScopes'])) {
    throw new RuntimeException('Admin field renders in added stores must count as renders: ' . json_encode($data));
}
echo "Configuration reads in added store scopes passed.\n";
}
