<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace Magento\Framework\App {
    // Stored configuration rows as the runtime comparison reads them.
    class ResourceConnection {
        public static array $rows = [];
        public static array $queries = [];
        public static array $scopeRows = [];
        public function getTableName(string $table): string { return 'prefix_' . $table; }
        public function getConnection(): self { return $this; }
        public function fetchAll(string $sql, array $bind): array
        {
            self::$queries[] = [$sql, $bind];
            // Rows below the leaf name their own path.
            return array_map(static fn(array $row) => $row + ['path' => $bind[0]], self::$rows[$bind[0]] ?? []);
        }
        public function fetchRow(string $sql, array $bind): ?array { return self::$scopeRows[$bind[0]] ?? null; }
    }
    class ObjectManager {
        // $finish() treats an uninitialized object manager as a CLI
        // command without DI hooks; stored-value queries need an initialized one.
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
    require_once $hooks . '/xml-manifest.php';
    require_once $hooks . '/xml-recorder.php';

    use Magento\Framework\App\ResourceConnection;
    use MageLens\XmlCoverage\{Recorder, Xml};

    // A value a test changed during collection is unmeasured; a value that
    // differs while the stored rows are unchanged remains a stale cache (#139).
    $path = 'catalog/frontend/grid_per_page';
    $start = [['scope' => 'default', 'scope_id' => '0', 'value' => '12']];
    $values = static fn(array $rows): array => Xml::storedValues(array_map(static fn(array $row) => $row + ['path' => $path], $rows));
    $manifest = [
        'run' => 'example',
        'id' => 'example',
        'paths' => ['catalog' => false, 'catalog/frontend' => false, $path => true, 'design/theme' => true, 'design' => false],
        'scopes' => ['default' => ['' => ''], 'websites' => ['1' => 'base', '2' => 'second'], 'stores' => ['1' => 'existing_store', '2' => 'other_store']],
        'scopeCodes' => ['stores' => ['existing_store' => true, 'other_store' => true]],
        'storeWebsites' => ['1' => '1', '2' => '2'],
        'originScopes' => ['default' => [$path => 'example-origin'], 'stores/existing_store' => [$path => 'example-origin']],
        'valueHashes' => ['default' => [$path => hash('sha256', json_encode('12'))], 'stores/existing_store' => [$path => hash('sha256', json_encode('12'))]],
        'storedValues' => [$path => $values($start)],
    ];
    $reset = static function (array $manifest, array $rows): void {
        foreach (['events', 'errors', 'addedScopes', 'addedLookups', 'changedValues', 'writtenRows'] as $property) {
            if (property_exists(Recorder::class, $property)) (new ReflectionProperty(Recorder::class, $property))->setValue(null, []);
        }
        (new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest);
        ResourceConnection::$rows = $rows;
        ResourceConnection::$queries = [];
        ResourceConnection::$scopeRows = [];
    };
    $finish = static function (): array {
        \Magento\Framework\App\ObjectManager::$initialized = false;
        try { return Recorder::finish(true); } finally { \Magento\Framework\App\ObjectManager::$initialized = true; }
    };
    $check = static function (bool $condition, string $message): void { if (!$condition) throw new RuntimeException($message); };
    $fails = static function (string $expected, string $message) use ($finish): void {
        try {
            $finish();
            throw new LogicException($message);
        } catch (RuntimeException $error) {
            if ($error->getMessage() !== $expected) throw $error;
        }
    };
    $stale = static fn(string $message) => $fails('Cached configuration differs from current provenance; use --refresh-cache', $message);

    // Both reads of a matching value with unchanged stored rows keep their evidence.
    $reset($manifest, [$path => $start]);
    Recorder::read('12', $path, 'default', null);
    Recorder::read('12', $path, 'default', null);
    $data = $finish();
    $check(count($data['events']) === 1 && $data['events'][0]['hits'] === 2 && !isset($data['changedValues']),
        'A matching value must stay a config-read hit');
    $query = ['SELECT path, scope, scope_id, value FROM prefix_core_config_data WHERE path IN (?, ?, ?) OR path LIKE ?',
        [$path, 'catalog/frontend', 'catalog', 'catalog/frontend/grid_per_page/%']];
    $check(ResourceConnection::$queries === [$query, $query],
        'Each read checks the stored rows of the leaf, its ancestors and its descendants');

    // Direct database writes can add and remove overrides between reads without a Writer hook.
    foreach (['12', '24'] as $override) {
        $reset(['storedValues' => []] + $manifest, []);
        Recorder::read('12', $path, 'default', null);
        ResourceConnection::$rows[$path] = [['scope' => 'default', 'scope_id' => '0', 'value' => $override]];
        Recorder::read($override, $path, 'default', null);
        unset(ResourceConnection::$rows[$path]);
        Recorder::read('12', $path, 'default', null);
        $data = $finish();
        $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
            && count($data['events']) === 1 && $data['events'][0]['hits'] === 2,
            "The override of $override must be unmeasured, and reads before insertion and after removal must earn credit");
    }

    // A fixture stored the same value as XML: the database now supplies it.
    $reset($manifest, [$path => array_merge($start, [['scope' => 'stores', 'scope_id' => '1', 'value' => '12']])]);
    Recorder::read('12', $path, 'store', 'existing_store');
    Recorder::read('12', $path, 'default', null);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'existing_store']]]
        && count($data['events']) === 1, 'An equal value stored during collection is a changed value: ' . json_encode($data));

    // A row below the leaf can replace the scalar with a subtree.
    $reset($manifest, [$path => array_merge($start, [['path' => "$path/nested", 'scope' => 'default', 'scope_id' => '0', 'value' => '1']])]);
    Recorder::read(['grid_per_page' => ['nested' => '1']], 'catalog/frontend', 'default', null);
    $check(isset($finish()['changedValues']), 'A row stored below the leaf during collection is a change, not a stale cache');

    // Shape changes can hide the leaf in direct reads, parent reads and bulk reads.
    foreach ([
        [$path, ['nested' => '1'], "$path/nested"],
        ['catalog/frontend', '1', 'catalog/frontend'],
        ['catalog', ['frontend' => '1'], 'catalog/frontend'],
    ] as [$read, $result, $storedPath]) {
        $reset($manifest, [$path => array_merge($start, [['path' => $storedPath, 'scope' => 'default', 'scope_id' => '0', 'value' => '1']])]);
        Recorder::read($result, $read, 'default', null);
        $data = $finish();
        $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
            && !$data['events'], "A stored shape change observed at $read must be unmeasured");
    }

    // An absent leaf with unchanged rows does not earn credit or a warning.
    $reset($manifest, [$path => $start]);
    Recorder::read([], 'catalog/frontend', 'default', null);
    $data = $finish();
    $check(!$data['events'] && !isset($data['changedValues']), 'An absent leaf with unchanged rows must stay unobserved');

    // At run start an ancestor override hides the XML leaf. A temporary removal exposes it.
    $ancestor = 'catalog/frontend';
    $ancestorRow = ['scope' => 'default', 'scope_id' => '0', 'value' => 'masked'];
    $config = static fn(string $id, string $type, string $code = ''): array => [
        'id' => $id, 'path' => $path, 'family' => 'config', 'supported' => true, 'declaredScope' => compact('type', 'code'),
    ];
    $shared = array_intersect_key($manifest, array_flip(['run', 'scopes', 'scopeCodes', 'storeWebsites']));
    [, $masked] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [$config('default-origin', 'default')]]],
        'origins' => [], 'valueHashes' => [],
    ], [$ancestor => [$ancestorRow]]);
    $reset($masked, [$path => [$ancestorRow + ['path' => $ancestor]]]);
    Recorder::read('masked', $ancestor, 'default', null);
    $check(!isset($finish()['changedValues']), 'An unchanged ancestor override must leave the XML leaf unobserved');
    ResourceConnection::$rows = [];
    Recorder::read('12', $path, 'default', null);
    Recorder::read(['grid_per_page' => '12', 'store_specific' => '1'], $ancestor, 'store', 'existing_store');
    ResourceConnection::$rows = [$path => [$ancestorRow + ['path' => $ancestor]]];
    Recorder::read('masked', $ancestor, 'default', null);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [
        ['path' => $path, 'scope' => ['type' => 'default', 'code' => '']],
        ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'existing_store']],
    ]
        && !$data['events'], 'Removing a stored ancestor must mark the newly exposed XML leaf as changed');

    // A descendant row can hide the scalar at run start as well.
    $descendant = "$path/custom";
    [, $masked] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [$config('default-origin', 'default')]]],
        'origins' => [], 'valueHashes' => [],
    ], [$descendant => [$ancestorRow]]);
    $reset($masked, [$path => [$ancestorRow + ['path' => $descendant]]]);
    Recorder::read(['custom' => 'masked'], $path, 'default', null);
    $check(!isset($finish()['changedValues']), 'An unchanged descendant override must leave the XML scalar unobserved');
    ResourceConnection::$rows = [];
    Recorder::read('12', $path, 'default', null);
    ResourceConnection::$rows = [$path => [$ancestorRow + ['path' => $descendant]]];
    Recorder::read(['custom' => 'masked'], $path, 'default', null);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
        && !$data['events'] && ResourceConnection::$queries === [$query, $query, $query],
        'Removing a stored descendant must mark the newly exposed XML scalar as changed');

    // A website XML scalar hides the default leaf even though no stored row masks it.
    [, $shape] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [$config('default-origin', 'default')]]],
        'origins' => ["default/$path" => 'default-origin'],
        'valueHashes' => ["default/$path" => hash('sha256', json_encode('12'))],
    ], scopedConfiguration: ['websites' => ['base' => ['catalog' => ['frontend' => 'masked']]]]);
    $reset($shape, [$ancestor => [['path' => "$ancestor/other", 'scope' => 'default', 'scope_id' => '0', 'value' => '1']]]);
    Recorder::read(null, $path, 'website', 'base');
    $check(!isset($finish()['changedValues']) && !ResourceConnection::$queries,
        'A null read under a scalar ancestor must not treat a default sibling change as an exposed leaf');
    $reset($shape, []);
    Recorder::read('masked', $ancestor, 'website', 'base');
    $check(!isset($finish()['changedValues']), 'An unchanged XML scalar must leave the hidden leaf unobserved');
    ResourceConnection::$rows[$ancestor] = [['path' => "$ancestor/other", 'scope' => 'websites', 'scope_id' => '1', 'value' => '1']];
    Recorder::read(['grid_per_page' => '12', 'other' => '1'], $ancestor, 'website', 'base');
    Recorder::read('12', $path, 'store', 'existing_store');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [
        ['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'base']],
        ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'existing_store']],
    ] && !$data['events'], 'A stored sibling row that exposes a leaf hidden by XML must mark the read changed');
    $reset($shape, ResourceConnection::$rows);
    Recorder::read(['grid_per_page' => null, 'other' => '1'], $ancestor, 'website', 'base');
    $check(($finish()['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'base']]],
        'An explicit null key in a returned subtree shows that the leaf became visible');
    $reset($shape, []);
    Recorder::mutation("$ancestor/other", 'websites', '1');
    Recorder::read('12', $path, 'website', 'base');
    $check(($finish()['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'base']]],
        'A read of a cached exposed value must account for a sibling write even after restoration');

    // More specific XML stays effective despite parent writes. An inherited XML value can still be overridden.
    $scopedOrigins = [
        "default/$path" => 'default-origin', "websites/base/$path" => 'website-origin',
        "stores/existing_store/$path" => 'store-origin', "stores/other_store/$path" => 'website-origin',
    ];
    $scopedValues = array_combine(array_keys($scopedOrigins), ['12', '24', '36', '24']);
    $shared['storeWebsites']['2'] = '1';
    [, $scoped] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [
            $config('default-origin', 'default'),
            $config('website-origin', 'websites', 'base'),
            $config('store-origin', 'stores', 'existing_store'),
        ]]],
        'origins' => $scopedOrigins,
        'valueHashes' => array_map(static fn(string $value): string => hash('sha256', json_encode($value)), $scopedValues),
    ]);
    $reset($scoped, [$path => [$ancestorRow + ['path' => $ancestor]]]);
    Recorder::mutation($ancestor);
    Recorder::read('36', $path, 'store', 'existing_store');
    Recorder::read('24', $path, 'store', 'other_store');
    Recorder::read('24', $path, 'website', 'base');
    $data = $finish();
    $check(!isset($data['changedValues']) && array_column($data['events'], 'id') === ['store-origin', 'website-origin', 'website-origin'],
        'Store and website declarations must retain their hits after broader writes');
    ResourceConnection::$rows[$path][] = ['scope' => 'websites', 'scope_id' => '1', 'value' => '24'];
    Recorder::read('36', $path, 'store', 'existing_store');
    Recorder::read('24', $path, 'store', 'other_store');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'other_store']]]
        && $data['events'][0]['hits'] === 2, 'An equal website override must affect only the store inheriting its XML value');
    ResourceConnection::$rows[$path][] = ['scope' => 'stores', 'scope_id' => '1', 'value' => '36'];
    Recorder::read('36', $path, 'store', 'existing_store');
    $data = $finish();
    $check(($data['changedValues'][1] ?? null) === ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'existing_store']]
        && $data['events'][0]['hits'] === 2, 'An equal store database override must supersede store XML');

    // A case-insensitive collation can return a row of another path; it is not this leaf's.
    $reset($manifest, [$path => array_merge($start, [['path' => 'Catalog/frontend', 'scope' => 'default', 'scope_id' => '0', 'value' => 'x']])]);
    Recorder::read('12', $path, 'default', null);
    $data = $finish();
    $check(count($data['events']) === 1 && !isset($data['changedValues']), 'A row matched only by collation must not count as a change');

    // A LIKE wildcard in the leaf matches a row of another path; it is not this leaf's.
    $reset($manifest, [$path => array_merge($start, [['path' => 'catalog/frontend/gridXper_page/x', 'scope' => 'default', 'scope_id' => '0', 'value' => 'x']])]);
    Recorder::read('12', $path, 'default', null);
    $check(!isset($finish()['changedValues']), 'A row matched only by a LIKE wildcard must not count as a change');

    // A row on an ancestor path can replace the subtree with a scalar.
    $reset($manifest, [$path => array_merge($start, [['path' => 'catalog/frontend', 'scope' => 'default', 'scope_id' => '0', 'value' => 'x']])]);
    Recorder::read(null, $path, 'default', null);
    $check(isset($finish()['changedValues']), 'A row stored on an ancestor during collection is a change, not a stale cache');

    // A fixture stored a new value after the snapshot.
    $reset($manifest, [$path => [['scope' => 'default', 'scope_id' => '0', 'value' => '24']]]);
    Recorder::read('24', $path, 'default', null);
    Recorder::read('24', $path, 'default', null);
    Recorder::read(['grid_per_page' => '24'], 'catalog/frontend', 'store', 'existing_store');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [
        ['path' => $path, 'scope' => ['type' => 'default', 'code' => '']],
        ['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'existing_store']],
    ] && !$data['events'], 'Values changed during collection must be recorded once per path and scope: ' . json_encode($data));

    // A fixture added a row for a path that had none when the run started.
    $reset(['storedValues' => []] + $manifest, [$path => [['scope' => 'stores', 'scope_id' => '1', 'value' => '24']]]);
    Recorder::read('24', $path, 'store', 'existing_store');
    $check(isset($finish()['changedValues']), 'A row added during collection must count as a change');

    // Unchanged stored rows with a different value: the cache is stale. The
    // driver may return scope_id as an integer.
    $reset($manifest, [$path => [['scope' => 'default', 'scope_id' => 0, 'value' => '12']]]);
    Recorder::read('24', $path, 'default', null);
    $stale('A stale cache must still fail XML collection');

    // A store row added during collection cannot explain a different default value.
    $reset($manifest, [$path => array_merge($start, [['scope' => 'stores', 'scope_id' => '1', 'value' => '24']])]);
    Recorder::read('24', $path, 'default', null);
    $stale('A default read must compare only default rows');

    // A store row of another website cannot explain a different value in this store.
    $reset($manifest, [$path => array_merge($start, [['scope' => 'stores', 'scope_id' => '2', 'value' => '24'],
        ['scope' => 'websites', 'scope_id' => '2', 'value' => '24']])]);
    Recorder::read('24', $path, 'store', 'existing_store');
    $stale('A store read must compare only the rows it falls back through');

    // A database override removed during collection: the store now takes an XML value (#139).
    $external = $manifest + ['externalValueHashes' => ['stores/other_store' => [$path => hash('sha256', json_encode('30'))]]];
    $external['storedValues'][$path] = $values(array_merge($start, [['scope' => 'stores', 'scope_id' => '2', 'value' => '30']]));
    $reset($external, [$path => array_merge($start, [['scope' => 'stores', 'scope_id' => '2', 'value' => '30']])]);
    Recorder::read('30', $path, 'store', 'other_store');
    $data = $finish();
    $check(!isset($data['changedValues']) && !$data['events'], 'An unchanged database value is neither XML evidence nor a change');
    $reset($external, [$path => $start]);
    Recorder::read('12', $path, 'store', 'other_store');
    $check(($finish()['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'other_store']]],
        'A removed database override is a changed value');
    $reset($external, [$path => array_merge($start, [['scope' => 'stores', 'scope_id' => '2', 'value' => '30']])]);
    Recorder::read('31', $path, 'store', 'other_store');
    $check(!isset($finish()['changedValues']), 'A different database value with unchanged rows is not attributed to XML');

    // A store added during collection falls back to default here (its website is
    // unknown): a changed default row can expose another XML declaration.
    $reset($manifest, [$path => [['scope' => 'default', 'scope_id' => '0', 'value' => '24']]]);
    Recorder::read('24', $path, 'store', 'added_store');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
        && ($data['addedScopes'] ?? null) === [['path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_store']]],
        'A read in an added store records a changed parent value: ' . json_encode($data));
    $reset($manifest, [$path => $start]);
    Recorder::read('24', $path, 'store', 'added_store');
    $check(!isset($finish()['changedValues']), 'An unchanged parent adds no changed value');

    // A new website, store, or store's new website can supply its own value.
    $localValue = ['catalog' => ['frontend' => ['grid_per_page' => '36']]];
    $scopedConfiguration = [
        'websites' => [
            'own_website' => $localValue,
            'masked_website' => ['catalog' => ['frontend' => 'masked']],
            'sibling_website' => ['catalog' => ['frontend' => ['other' => '1']]],
        ],
        'stores' => ['own_store' => $localValue],
    ];
    [, $added] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [
            $config('default-origin', 'default'),
            $config('added-website-origin', 'websites', 'own_website'),
            $config('added-store-origin', 'stores', 'own_store'),
        ]]],
        'origins' => ["default/$path" => 'default-origin'],
        'valueHashes' => ["default/$path" => hash('sha256', json_encode('12'))],
    ], [$path => $start], [], $scopedConfiguration);
    $changedDefault = [$path => [['scope' => 'default', 'scope_id' => '0', 'value' => '24']]];
    $reset($added, $changedDefault);
    ResourceConnection::$scopeRows = [
        '7' => ['code' => 'own_website'],
        '8' => ['code' => 'inherits_website', 'website' => 'own_website'],
        'own_store' => ['code' => 'own_store', 'website' => 'base'],
    ];
    Recorder::read('36', $path, 'website', 'OWN_WEBSITE');
    Recorder::read('36', $path, 'website', 7);
    Recorder::read(['grid_per_page' => '36'], $ancestor, 'store', 8);
    Recorder::read('36', $path, 'store', 'own_store');
    Recorder::read('masked', $ancestor, 'website', 'masked_website');
    $data = $finish();
    $check(count($data['addedScopes'] ?? []) === 5 && !isset($data['changedValues']) && !$data['events'],
        'Added scopes that supply their own value must not report a changed parent');
    Recorder::read(['grid_per_page' => '24', 'other' => '1'], $ancestor, 'website', 'sibling_website');
    $check(($finish()['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]],
        'A sibling in the added scope must not hide a changed inherited leaf');

    // A matching local row can establish provenance while the parent is unchanged.
    $websiteRow = ['scope' => 'websites', 'scope_id' => '9', 'value' => '36'];
    $xmlParent = array_replace($added, ['storedValues' => []]);
    $reset($xmlParent, [$path => [$websiteRow]]);
    ResourceConnection::$scopeRows = [
        'local_db' => ['code' => 'local_db', 'scope_id' => '9'],
        9 => ['code' => 'local_db', 'scope_id' => '9'],
        8 => ['code' => 'inherits_db', 'scope_id' => '8', 'website' => 'local_db', 'website_id' => '9'],
    ];
    Recorder::read('36', $path, 'website', 'local_db');
    Recorder::read('36', $path, 'store', 8);
    ResourceConnection::$rows = [$path => $start];
    Recorder::read('12', $path, 'website', 9);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
        && array_column($data['addedScopes'], 'storedOverrides') === [[$path], [$path]]
        && count($data['addedScopes']) === 3 && !$data['events'],
        'The added website and its store must distinguish the local override from the unchanged parent');

    // Removing the original default override exposes an XML value equal to a later website row.
    [, $externallyMasked] = xmlManifestPayloads($shared, [
        'files' => [['declarations' => [$config('default-origin', 'default')]]],
        'origins' => [], 'valueHashes' => [],
    ], [$path => $start], ["default/$path" => hash('sha256', json_encode('12'))]);
    $reset($externallyMasked, []);
    ResourceConnection::$scopeRows = ['local_db' => ['code' => 'local_db', 'scope_id' => '9']];
    Recorder::read('36', $path, 'website', 'local_db');
    ResourceConnection::$rows = [$path => [$websiteRow]];
    Recorder::read('36', $path, 'website', 'local_db');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
        && ($data['addedScopes'] ?? null) === [['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'local_db']]]
        && !$data['events'], 'A matching local row must not hide cached XML exposed by a parent change');

    // The website cached XML while the default override was absent. The recorder
    // first sees the read after both the default and matching local rows exist.
    foreach ([$start, [...$start, $websiteRow]] as $restored) {
        $reset($externallyMasked, [$path => $restored]);
        ResourceConnection::$scopeRows = ['local_db' => ['code' => 'local_db', 'scope_id' => '9']];
        Recorder::read('36', $path, 'website', 'local_db');
        $data = $finish();
        $check(($data['addedScopes'] ?? null) === [[
            'path' => $path, 'scope' => ['type' => 'websites', 'code' => 'local_db'], 'ambiguousLeaves' => [$path],
        ]] && !isset($data['changedValues']) && !$data['events'],
            'Restoring the parent row must preserve the warning for a cached fallback with or without a matching local row');
    }

    $reset($shape, [
        $ancestor => [['path' => "$ancestor/other", 'scope' => 'websites', 'scope_id' => '1', 'value' => '1']],
        $path => [['scope' => 'stores', 'scope_id' => '8', 'value' => '12']],
    ]);
    ResourceConnection::$scopeRows = [8 => ['code' => 'local_store', 'scope_id' => '8', 'website' => 'base', 'website_id' => '1']];
    Recorder::read('12', $path, 'store', 8);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'base']]]
        && !isset($data['addedScopes'][0]['storedOverrides']),
        'A matching store row must not hide fallback XML exposed by a website sibling write');

    // The new website's XML scalar hides the leaf until a local sibling row restores the branch.
    $reset($added, [$path => $start]);
    ResourceConnection::$scopeRows = ['masked_website' => ['code' => 'masked_website', 'scope_id' => '10']];
    Recorder::read(null, $path, 'website', 'masked_website');
    $scope = ['type' => 'websites', 'code' => 'masked_website'];
    $hidden = $finish();
    $check(!isset($hidden['changedValues'])
        && ($hidden['addedScopes'] ?? null) === [['path' => $path, 'scope' => $scope, 'maskedLeaves' => [$path]]],
        'An added scope must keep a still-hidden leaf out of the parent warning');
    ResourceConnection::$rows[$ancestor] = [['path' => "$ancestor/other", 'scope' => 'websites', 'scope_id' => '10', 'value' => '1']];
    Recorder::read(['grid_per_page' => '12', 'other' => '1'], $ancestor, 'website', 'masked_website');
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]]
        && ($data['addedScopes'][1] ?? null) === ['path' => $ancestor, 'scope' => $scope]
        && !$data['events'], 'A local branch write must account for the inherited leaf it exposes in an added scope');
    $reset($added, [$path => $start]);
    ResourceConnection::$scopeRows = ['masked_website' => ['code' => 'masked_website', 'scope_id' => '10']];
    Recorder::mutation("$ancestor/other", 'websites', '10');
    Recorder::read('12', $path, 'website', 'masked_website');
    $check(($finish()['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]],
        'A cached exposed leaf must remain unmeasured after restoration of the added website branch');

    foreach (['36', '12'] as $storedValue) {
        $reset($xmlParent, [$path => [['scope' => 'websites', 'scope_id' => '9', 'value' => $storedValue]]]);
        ResourceConnection::$scopeRows = ['local_db' => ['code' => 'local_db', 'scope_id' => '9']];
        Recorder::read('12', $path, 'website', 'local_db');
        $data = $finish();
        $check(($data['addedScopes'] ?? null) === [['path' => $path, 'scope' => ['type' => 'websites', 'code' => 'local_db']]]
            && !isset($data['changedValues']) && !$data['events'],
            "The inherited value must remain unmeasured with a stored override of $storedValue");
    }

    // Without the object manager the stored rows cannot be read: even a matching
    // value cannot be credited, because the database may supply it now.
    foreach (['24', '12'] as $value) {
        $reset($manifest, [$path => $start]);
        \Magento\Framework\App\ObjectManager::$initialized = false;
        try { Recorder::read($value, $path, 'default', null); } finally { \Magento\Framework\App\ObjectManager::$initialized = true; }
        $fails('Cannot compare stored configuration with the run start', "A read of $value without stored rows must fail XML collection");
    }

    // A write of another tracked path leaves these reads as XML evidence.
    $reset(array_replace_recursive($manifest, ['paths' => ['catalog/frontend/other' => true]]), [$path => $start]);
    Recorder::read('12', $path, 'default', null);
    Recorder::mutation('catalog/frontend/other');
    Recorder::read('12', $path, 'default', null);
    $data = $finish();
    $check(count($data['events']) === 1 && $data['events'][0]['hits'] === 2 && !isset($data['changedValues']),
        'An unrelated write must not affect evidence for this leaf');

    // Manifests without a snapshot keep the stale-cache failure.
    $old = $manifest;
    unset($old['storedValues']);
    $reset($old, [$path => [['scope' => 'default', 'scope_id' => '0', 'value' => '24']]]);
    Recorder::read('24', $path, 'default', null);
    $stale('A manifest without a stored-value snapshot must not accept changed values');

    // A Writer save in the same request: later reads may still return the old cached value.
    $reset($manifest, [$path => $start]);
    Recorder::mutation('catalog/frontend/grid_per_page/');
    Recorder::read('12', $path, 'default', null);
    $data = $finish();
    $check(($data['changedValues'] ?? null) === [['path' => $path, 'scope' => ['type' => 'default', 'code' => '']]] && !$data['events'],
        'A read after a Writer save of its path must not credit the XML origin');
    $reset($manifest, [$path => $start]);
    Recorder::mutation($path, 'stores', '2');
    Recorder::read('12', $path, 'store', 'existing_store');
    $data = $finish();
    $check(!isset($data['changedValues']) && count($data['events']) === 1, 'A write to another store leaves this store\'s read XML evidence');
    $reset($manifest, [$path => $start]);
    Recorder::mutation($path, 'websites', '1');
    Recorder::read('12', $path, 'store', 'existing_store');
    $check(isset($finish()['changedValues']), 'A write to the store\'s website marks its read changed');
    $reset($manifest, [$path => $start]);
    Recorder::mutation('catalog');
    Recorder::mutation('unrelated/path');
    Recorder::read('12', $path, 'default', null);
    $check(isset($finish()['changedValues']), 'A Writer delete of an ancestor marks its leaves changed');

    // Theme selection decides layout and source scope, so changing it, or writing
    // an ancestor of it, still fails.
    $manifest['paths'] += ['admin' => false, 'admin/system_admin_design' => false, 'admin/system_admin_design/active_theme' => true];
    foreach (['design/theme/theme_id', 'design', 'admin/system_admin_design', 'admin/system_admin_design/active_theme'] as $theme) {
        $reset($manifest, [$path => $start]);
        Recorder::mutation($theme);
        try {
            $finish();
            throw new LogicException("A write of $theme during collection must fail XML collection");
        } catch (RuntimeException $error) {
            if ($error->getMessage() !== 'Configuration changed during collection') throw $error;
        }
    }
    echo "Configuration values changed during collection passed.\n";
}
