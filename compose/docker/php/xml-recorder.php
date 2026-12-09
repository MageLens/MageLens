<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

final class Recorder
{
    private static ?array $manifest = null;
    private static array $events = [];
    private static array $menuLinks = [];
    private static array $errors = [];
    private static array $addedScopes = [];
    private static array $addedLookups = [];
    private static array $changedValues = [];
    private static array $cacheReads = [];
    private static array $writtenRows = [];
    private static array $pendingDeletes = [];
    private static array $fieldSources = [];
    private static array $accessors = [];
    private static bool $busy = false;
    private static bool $readHook = false;
    private static bool $renderHook = false;
    private static ?LayoutCoverage $layout = null;
    private static int $layoutEventCount = 0;
    private static ?LayoutReferenceCoverage $references = null;
    private static ?LayoutArgumentNames $argumentNames = null;

    public static function start(string $run): void
    {
        self::$manifest = json_decode(file_get_contents('/coverage/xml-collector.json'), true, flags: JSON_THROW_ON_ERROR);
        if (self::$manifest['run'] !== $run) throw new \RuntimeException('Stale XML manifest');
    }
    public static function familyTargets(): array
    {
        return self::$manifest['familyTargets'] ?? [];
    }

    public static function familyFailure(): void
    {
        self::$errors[] = 'Cannot attribute native XML family effect';
    }

    public static function familyEvidence(
        string $id,
        string $type,
        string $area,
        string $outcome = 'observed',
        ?string $reason = null
    ): void {
        $limited = in_array($outcome, FamilyEvidence::LIMITATIONS, true);
        if (!in_array($type, self::$manifest['familyContracts'][$id] ?? [], true)
            || !in_array($area, Xml::AREAS, true)
            || ($limited ? $reason === null || trim($reason) === '' : $reason !== null)
            || !$limited && !in_array($outcome, FamilyEvidence::OBSERVATIONS, true)) {
            throw new \RuntimeException('Invalid XML family evidence');
        }
        $key = implode("\0", [$id, $type, $area, $outcome, $reason]);
        self::$events[$key] ??= compact('id', 'type', 'area', 'outcome', 'reason') + ['hits' => 0];
        self::$events[$key]['hits']++;
    }

    public static function menuLink(string $id, string $selector, string $targetHash): void
    {
        $link = compact('selector', 'targetHash');
        // A declaration with differing emissions in one response cannot be
        // assigned a unique native destination by the browser observer.
        self::$menuLinks[$id] = array_key_exists($id, self::$menuLinks) && self::$menuLinks[$id] !== $link ? null : $link;
    }

    public static function observerTargets(): array
    {
        return self::$manifest['observers'] ?? [];
    }
    public static function observer(string $id, string $area, string $event, string $observer): void
    {
        $key = "$id\0observer-execute\0$area";
        self::$events[$key] = ['id' => $id, 'type' => 'observer-execute', 'area' => $area,
            'registration' => ['event' => $event, 'observer' => $observer], 'hits' => (self::$events[$key]['hits'] ?? 0) + 1];
    }
    public static function pluginTargets(): array
    {
        return self::$manifest['plugins'] ?? [];
    }
    public static function plugin(string $id, string $area, string $name, array $callback): void
    {
        $key = "$id\0plugin-execute\0$area\0" . PluginManifest::callbackKey($callback);
        self::$events[$key] = ['id' => $id, 'type' => 'plugin-execute', 'area' => $area, 'name' => $name,
            'callback' => $callback, 'hits' => (self::$events[$key]['hits'] ?? 0) + 1];
    }
    public static function preferenceTargets(): array
    {
        return self::$manifest['preferences'] ?? [];
    }
    public static function preference(string $id, string $area, string $requested): void
    {
        self::diUsage($id, 'preference-resolved', $area, $requested);
    }
    public static function diUsage(string $id, string $type, string $area, string $requested): void
    {
        $key = "$id\0$type\0$area\0$requested";
        self::$events[$key] ??= ['id' => $id, 'type' => $type, 'area' => $area,
            'requested' => $requested, 'hits' => 0];
        self::$events[$key]['hits']++;
    }
    public static function layoutHooks(): array
    {
        [self::$layout, $hooks] = LayoutCoverage::register(self::$manifest['layoutSources'] ?? []);
        return array_map(static fn(array $hook): array => [$hook[0], $hook[1],
            LayoutRuntimeHooks::wrap($hook[2]), LayoutRuntimeHooks::wrap($hook[3])], $hooks);
    }

    public static function layout(string $id, string $type, array $context): void
    {
        self::layoutEvent($id, $type, $context);
        $name = self::$argumentNames?->related($id, $type);
        if ($name !== null) self::layoutEvent($name[0], $name[1], $context);
        foreach (self::$references?->related($id, $type, $context) ?? [] as $source) {
            $key = "$source\0$type\0{$context['area']}\0{$context['theme']}";
            // Reference ancestors summarize each effect once per request. The
            // originating declaration retains its complete native frequency.
            if (isset(self::$events[$key])) continue;
            self::layoutEvent($source, $type, $context);
        }
    }

    private static function layoutEvent(string $id, string $type, array $context): void
    {
        $key = "$id\0$type\0{$context['area']}\0{$context['theme']}";
        if (!isset(self::$events[$key])) {
            if (self::$layoutEventCount >= 32768) {
                self::$errors['layout-event-limit'] = 'Layout evidence exceeded 32768 distinct events in one request';
                return;
            }
            self::$layoutEventCount++;
        }
        self::$events[$key] ??= ['id' => $id, 'type' => $type, ...$context, 'hits' => 0];
        self::$events[$key]['hits']++;
    }

    public static function layoutArgumentNames(?LayoutArgumentNames $names): void
    {
        self::$argumentNames = $names;
    }

    public static function layoutReferences(?LayoutReferenceCoverage $references): void
    {
        self::$references = $references;
    }

    public static function mutation(string $path, string $scope = 'default', string $scopeId = '0'): void
    {
        if (!self::tracksMutation($path)) return;
        // Theme selection also decides layout and source scope; it cannot be
        // narrowed to configuration reads.
        if (Xml::configurationAffects(Xml::configurationPaths([]), $path)) {
            self::$errors['configuration-mutation'] = 'Configuration changed during collection';
            return;
        }
        // Later reads of this path in the request may return the old cached value.
        $scope = ['store' => 'stores', 'website' => 'websites'][$scope] ?? $scope;
        $path = trim($path, '/');
        self::$writtenRows[$path]["$scope/$scopeId"] = true;
    }

    private static function tracksMutation(string $path): bool
    {
        if (Xml::configurationAffects(self::$manifest['paths'] ?? [], $path)) return true;
        foreach (self::$manifest['scalarBranches'] ?? [] as $branches) {
            if (Xml::configurationAffects($branches, $path)) return true;
        }
        return false;
    }

    public static function beforeDelete(string $path, string $scope, string $scopeId): void
    {
        // Writer delegates an exact-path delete and does not return the affected-row count.
        self::$pendingDeletes[] = null;
        $path = rtrim($path, '/');
        if (!self::tracksMutation($path)) return;
        try {
            $resource = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\ResourceConnection::class);
            $db = $resource->getConnection();
            $sql = 'SELECT config_id FROM ' . $resource->getTableName('core_config_data') . ' WHERE path = ? AND scope = ? AND scope_id = ?';
            $bind = [$path, $scope, $scopeId];
            $id = $db->fetchOne($sql, $bind);
            if ($id !== false && $id !== null) self::$pendingDeletes[array_key_last(self::$pendingDeletes)] = [$db, $sql, $bind, $id];
        } catch (\Throwable) {
            self::$errors['configuration-delete'] = 'Cannot verify stored configuration deletion';
        }
    }

    public static function afterDelete(bool $succeeded): void
    {
        $before = array_pop(self::$pendingDeletes);
        if (!$succeeded || $before === null) return;
        [$db, $sql, $bind, $id] = $before;
        try {
            $after = $db->fetchOne($sql, $bind);
            if ((string) $after !== (string) $id) self::mutation(...$bind);
        } catch (\Throwable) {
            self::$errors['configuration-delete'] = 'Cannot verify stored configuration deletion';
        }
    }
    // Returns ['added' => scope] for a store or website that is not in the
    // run-start manifest, such as one a test created during collection.
    private static function scope($scope, $code): array
    {
        $scope = ['store' => 'stores', 'website' => 'websites'][$scope] ?? $scope;
        if ($scope === 'default') return ['type' => $scope, 'code' => ''];
        $added = in_array($scope, ['stores', 'websites'], true);
        if (is_object($code)) $code = $code->getCode();
        elseif ($code === null) $code = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\Config\ScopeCodeResolver::class)->resolve($scope, $code);
        elseif (is_numeric($code)) {
            $id = (string) $code;
            $code = self::$manifest['scopes'][$scope][$id] ?? null;
            if ($code === null && $added) return self::addedScope(['type' => $scope, 'id' => $id]);
        }
        if ($code === null) throw new \RuntimeException('Unknown XML request scope');
        if (!isset(self::$manifest['scopeCodes'][$scope][(string) $code])
            && !in_array($code, self::$manifest['scopes'][$scope] ?? [], true)) {
            if ($added) return self::addedScope(['type' => $scope, 'code' => (string) $code]);
            throw new \RuntimeException('Unknown XML request scope');
        }
        return ['type' => $scope, 'code' => (string) $code];
    }
    private static function scopePrefix(array $scope): string
    {
        return $scope['type'] === 'default' ? 'default' : $scope['type'] . '/' . $scope['code'];
    }
    // Resolve both the reporting scope and the row IDs of added scopes, including
    // an added store's website. Plain SQL keeps the lookup outside the read hooks.
    private static function addedScope(array $scope): array
    {
        $key = json_encode($scope, JSON_THROW_ON_ERROR);
        if (isset(self::$addedLookups[$key])) return self::$addedLookups[$key];
        $type = $scope['type'];
        $id = $scope['id'] ?? null;
        try {
            $resource = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\ResourceConnection::class);
            $website = $resource->getTableName('store_website');
            $row = $resource->getConnection()->fetchRow($type === 'websites'
                ? sprintf('SELECT website_id AS scope_id, code FROM %s WHERE %s = ?', $website, $id === null ? 'code' : 'website_id')
                : sprintf('SELECT store.store_id AS scope_id, store.website_id, store.code, website.code AS website FROM %s store JOIN %s website ON website.website_id = store.website_id WHERE store.%s = ?',
                    $resource->getTableName('store'), $website, $id === null ? 'code' : 'store_id'),
                [$id ?? $scope['code']]);
        } catch (\Throwable) {
            $row = null;
        }
        $id = $row['scope_id'] ?? $id;
        $rows = $id === null ? [] : ["$type/$id" => true];
        $code = $row['code'] ?? null;
        if (!is_string($code) || $code === '') return ['added' => $scope, 'localRows' => $rows];
        $scope = ['type' => $type, 'code' => $code];
        if (isset($row['website'])) {
            $scope['website'] = $row['website'];
            $websiteId = $row['website_id'] ?? null;
            if ($websiteId !== null && !isset(self::$manifest['scopes']['websites'][$websiteId])) $rows["websites/$websiteId"] = true;
        }
        return self::$addedLookups[$key] = ['added' => $scope, 'localRows' => $rows];
    }
    private static function event(string $id, string $type, array $scope): void
    {
        $key = "$id\0$type\0" . $scope['type'] . '/' . $scope['code'];
        self::$events[$key] ??= ['id' => $id, 'type' => $type, 'requestedScope' => $scope, 'hits' => 0];
        self::$events[$key]['hits']++;
    }
    private static function observe(string $id, array $scope, string $prefix, string $leaf, $value, ?array $rows, ?object $system, string $loadedScope): void
    {
        $expected = self::$manifest['valueHashes'][$prefix][$leaf] ?? null;
        if ($expected !== hash('sha256', json_encode($value, JSON_THROW_ON_ERROR))) {
            self::$errors[] = 'Cached configuration differs from current provenance; use --refresh-cache';
            return;
        }
        $fallback = $rows === null ? null : self::scopePrefixes(self::originRows($rows, $id));
        if ($system !== null && ($fallback === null || ConfigCache::externalAffects($system, $loadedScope, $leaf, $fallback) !== false)) {
            $entry = ['path' => $leaf, 'scope' => $scope];
            self::$cacheReads[json_encode($entry, JSON_THROW_ON_ERROR)] = $entry;
            return;
        }
        self::event($id, 'config-read', $scope);
    }
    // A store or website added during collection falls back to a run-start scope: a
    // store to its run-start website, otherwise to default. If a test changed that
    // scope's stored rows, another XML declaration can supply the value; record it
    // as a changed value of that scope when the added scope still inherits it.
    private static function observeAdded($result, string $path, array $added, array $localRows, ?object $system, ?string $loadedScope): void
    {
        $website = $added['type'] === 'stores' ? ($added['website'] ?? null) : null;
        $parent = $website !== null && in_array($website, self::$manifest['scopes']['websites'] ?? [], true)
            ? ['type' => 'websites', 'code' => $website] : ['type' => 'default', 'code' => ''];
        $local = self::$manifest['addedScopeOverrides'] ?? [];
        $overrides = $local[$added['type']][strtolower($added['code'] ?? '')] ?? [];
        if ($website !== null && $parent['type'] === 'default') {
            $overrides += $local['websites'][strtolower($website)] ?? [];
        }
        $prefix = self::scopePrefix($parent);
        $origins = self::$manifest['originScopes'][$prefix] ?? [];
        $inherited = (self::$manifest['valueHashes'][$prefix] ?? []) + (self::$manifest['externalValueHashes'][$prefix] ?? []);
        $rows = self::fallbackRows($parent);
        $parentBranches = self::scalarBranches($rows, $prefix);
        $cacheScopes = isset($added['code']) && ($added['type'] === 'websites' || $website !== null)
            ? array_merge(['default'], $website === null ? [] : ['websites/' . $website], [self::scopePrefix($added)]) : null;
        $storedOverrides = [];
        $maskedLeaves = [];
        $ambiguousLeaves = [];
        foreach (self::$manifest['paths'] as $leaf => $tracked) {
            if (!$tracked || ($path !== '' && $leaf !== $path && !str_starts_with($leaf, $path . '/'))) continue;
            $override = $overrides[$leaf] ?? null;
            if ($override === true) continue;
            [$present, $value] = self::valueAt($result, $path, $leaf);
            $visible = self::visibleLeaf($present, $value, $path, $leaf);
            if ($override !== null && !$visible) {
                $maskedLeaves[] = $leaf;
                continue;
            }
            $stored = $localRows ? self::currentStoredRows($leaf) : null;
            $current = $stored === null ? null : Xml::storedValues($stored);
            $parentBranch = $visible && !isset($inherited[$leaf]) ? self::scalarAncestor($leaf, $parentBranches) : null;
            $parentChanged = self::storedRowsChanged($parentBranch ?? $leaf, $rows, $origins[$leaf] ?? null, $parentBranch === null ? $current : null);
            $inheritedXmlHash = isset($origins[$leaf]) ? ($inherited[$leaf] ?? null) : null;
            if ($parentChanged === false && $stored !== null && $present
                && self::matchesStoredOverride($leaf, $value, $stored, $localRows, $inheritedXmlHash)) {
                // A restored parent row says nothing about which XML value might already be cached.
                if ($inheritedXmlHash === null) $ambiguousLeaves[] = $leaf;
                else $storedOverrides[] = $leaf;
                continue;
            }
            $maskChanged = $override !== null && $localRows && self::storedRowsChanged($override, $localRows, null) !== false;
            if ($parentChanged !== false || $maskChanged) {
                self::changed($leaf, $parent);
            } elseif ($visible && $inheritedXmlHash === null && isset($inherited[$leaf])) {
                $external = $system !== null && $cacheScopes !== null
                    ? ConfigCache::externalAffects($system, $loadedScope ?? self::scopePrefix($added), $leaf, $cacheScopes) : null;
                $encoded = json_encode($value);
                // Equal values cannot distinguish XML in the cache from the restored parent row.
                if (($system !== null && $external !== true) || ($encoded !== false && $inherited[$leaf] !== hash('sha256', $encoded))) {
                    $ambiguousLeaves[] = $leaf;
                }
            }
        }
        $entry = ['path' => $path, 'scope' => $added];
        if ($storedOverrides) $entry['storedOverrides'] = $storedOverrides;
        if ($maskedLeaves) $entry['maskedLeaves'] = $maskedLeaves;
        if ($ambiguousLeaves) $entry['ambiguousLeaves'] = $ambiguousLeaves;
        self::$addedScopes[json_encode($entry, JSON_THROW_ON_ERROR)] = $entry;
    }

    private static function matchesStoredOverride(string $leaf, $value, array $stored, array $localRows, ?string $inheritedXmlHash): bool
    {
        // Compare the exact row at the most specific local scope with the observed value.
        if (!is_string($value)) return false;
        $encoded = json_encode($value);
        if ($encoded === false || $inheritedXmlHash === hash('sha256', $encoded)) return false;
        foreach ($localRows as $scope => $unused) {
            $matches = array_values(array_filter($stored, static fn(array $row): bool => $row['scope'] . '/' . $row['scope_id'] === $scope));
            if (!$matches) continue;
            return count($matches) === 1 && $matches[0]['path'] === $leaf
                && $matches[0]['value'] !== null && (string) $matches[0]['value'] === $value;
        }
        return false;
    }

    private static function changed(string $leaf, array $scope): void
    {
        $entry = ['path' => $leaf, 'scope' => $scope];
        self::$changedValues[json_encode($entry, JSON_THROW_ON_ERROR)] = $entry;
    }
    // The stored rows ("scope/scope_id"), ordered from broadest to most specific.
    // Null when the manifest cannot place the scope; then every row counts.
    private static function fallbackRows(array $scope): ?array
    {
        $rows = ['default/0' => 'default'];
        if ($scope['type'] === 'default') return $rows;
        $id = null;
        foreach (self::$manifest['scopes'][$scope['type']] ?? [] as $scopeId => $code) {
            if ((string) $scopeId === $scope['code'] || strtolower($code) === strtolower($scope['code'])) $id = (string) $scopeId;
        }
        if ($id === null) return null;
        if ($scope['type'] === 'websites') return $rows + ["websites/$id" => 'websites'];
        $website = self::$manifest['storeWebsites'][$id] ?? null;
        return $website === null ? null : $rows + ["websites/$website" => 'websites', "stores/$id" => 'stores'];
    }
    private static function writtenInRequest(string $leaf, ?array $rows): bool
    {
        foreach (self::$writtenRows as $path => $written) {
            if (self::samePath($leaf, $path) && ($rows === null || array_intersect_key($written, $rows))) return true;
        }
        return false;
    }
    // A write of $path affects $leaf when either contains the other.
    private static function samePath(string $leaf, string $path): bool
    {
        return $path === '' || $leaf === $path || str_starts_with($leaf, $path . '/') || str_starts_with($path, $leaf . '/');
    }
    private static function originRows(?array $rows, ?string $origin): ?array
    {
        // A more specific XML declaration wins over broader rows. Rows in its own
        // scope and any more specific scope can still replace it.
        $originType = $origin === null ? null : (self::$manifest['originScopeTypes'][$origin] ?? null);
        if ($originType !== null && $rows !== null) {
            $level = array_search($originType, array_values($rows), true);
            if ($level !== false) $rows = array_slice($rows, $level, preserve_keys: true);
        }
        return $rows;
    }

    private static function scopePrefixes(array $rows): ?array
    {
        $prefixes = [];
        foreach ($rows as $row => $type) {
            [, $id] = explode('/', $row, 2);
            $code = self::$manifest['scopes'][$type][$id] ?? null;
            if ($type !== 'default' && $code === null) return null;
            $prefixes[] = $type === 'default' ? 'default' : $type . '/' . $code;
        }
        return $prefixes;
    }

    // Null when the current rows cannot be read. A manifest without a snapshot
    // predates this check: false, so a different value stays a stale cache.
    private static function storedRowsChanged(string $leaf, ?array $rows, ?string $origin, ?array $current = null): ?bool
    {
        $rows = self::originRows($rows, $origin);
        if (self::writtenInRequest($leaf, $rows)) return true;
        if (!isset(self::$manifest['storedValues'])) return false;
        if ($current === null) {
            $stored = self::currentStoredRows($leaf);
            if ($stored === null) return null;
            $current = Xml::storedValues($stored);
        }
        $start = self::$manifest['storedValues'][$leaf] ?? [];
        if ($rows !== null) {
            $current = array_intersect_key($current, $rows);
            $start = array_intersect_key($start, $rows);
        }
        return $current !== $start;
    }
    // Direct database writes can change the rows between reads in the same request.
    private static function currentStoredRows(string $leaf): ?array
    {
        try {
            $resource = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\ResourceConnection::class);
            [$sql, $bind] = Xml::storedRowsQuery($resource->getTableName('core_config_data'), $leaf);
            // A case-insensitive collation can return more rows than the snapshot holds.
            return array_filter($resource->getConnection()->fetchAll($sql, $bind), static fn(array $row) => Xml::storedRowAffects($leaf, (string) $row['path']));
        } catch (\Throwable) {
            return null;
        }
    }
    public static function enterAccessor($path): void
    {
        $path = trim((string) $path, '/');
        self::$accessors[] = $path !== '' && isset(self::$manifest['paths'][$path]) ? $path : null;
    }
    public static function leaveAccessor(): void
    {
        array_pop(self::$accessors);
    }
    public static function accessorRead($result, $path, object $system): void
    {
        if (!self::$manifest || self::$busy || !self::$accessors) return;
        self::$readHook = true;
        $expected = self::$accessors[array_key_last(self::$accessors)];
        if ($expected === null) return;
        $path = trim((string) $path, '/');
        $parts = explode('/', $path, 3);
        if ($parts[0] === 'default') $leaf = substr($path, 8);
        elseif (in_array($parts[0], ['stores', 'websites'], true) && isset($parts[1])) $leaf = $parts[2] ?? '';
        else return;
        // Cache population and audit snapshots can fetch entire scopes while
        // an accessor is running. Only its requested subtree is consumption.
        if ($leaf === $expected) self::systemRead($result, $path, $system);
    }
    private static function systemRead($result, $path, object $system): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        $parts = explode('/', $path, 3);
        if ($parts[0] === 'default') self::read($result, substr($path, 8), 'default', '', $system);
        elseif (in_array($parts[0], ['stores', 'websites'], true) && isset($parts[1])) {
            self::read($result, $parts[2] ?? '', $parts[0], $parts[1], $system, $parts[0] . '/' . $parts[1]);
        }
    }
    // The value of a tracked leaf in what a read of $path returned: the scalar
    // itself, or the leaf inside a returned subtree.
    private static function valueAt($result, string $path, string $leaf): array
    {
        if (!is_array($result)) return [$leaf === $path, $result];
        if ($leaf === $path) return [false, null];
        $value = $result;
        foreach (explode('/', $path === '' ? $leaf : substr($leaf, strlen($path) + 1)) as $part) {
            if (!is_array($value) || !array_key_exists($part, $value)) return [false, null];
            $value = $value[$part];
        }
        return [true, $value];
    }

    private static function visibleLeaf(bool $present, $value, string $path, string $leaf): bool
    {
        // A direct null read may mean absence. A subtree can show an explicit null key.
        return $present && !is_array($value) && ($value !== null || $path !== $leaf);
    }

    private static function scalarBranches(?array $rows, string $prefix): array
    {
        $scopes = self::$manifest['scalarBranches'] ?? [];
        $branches = ($scopes['default'] ?? []) + ($scopes[strtolower($prefix)] ?? []);
        foreach ($rows ?? [] as $row => $type) {
            if ($type === 'default') continue;
            [, $id] = explode('/', $row, 2);
            $code = self::$manifest['scopes'][$type][$id] ?? '';
            $branches += $scopes[$type . '/' . strtolower($code)] ?? [];
        }
        return $branches;
    }

    private static function scalarAncestor(string $leaf, array $branches): ?string
    {
        $ancestor = null;
        while (($separator = strrpos($leaf, '/')) !== false) {
            $leaf = substr($leaf, 0, $separator);
            if (isset($branches[$leaf])) $ancestor = $leaf;
        }
        return $ancestor;
    }

    public static function read($result, $path, $scope, $code, ?object $system = null, ?string $loadedScope = null): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        if (!isset(self::$manifest['paths'][$path])) return;
        self::$busy = true;
        try {
            $requested = self::scope($scope, $code);
            if (isset($requested['added'])) {
                self::observeAdded($result, $path, $requested['added'], $requested['localRows'], $system, $loadedScope);
                return;
            }
            $prefix = self::scopePrefix($requested);
            $origins = self::$manifest['originScopes'][$prefix] ?? [];
            $external = self::$manifest['externalValueHashes'][$prefix] ?? [];
            $rows = self::fallbackRows($requested);
            $masked = self::$manifest['maskedLeaves'] ?? [];
            if ($rows !== null) $masked = array_filter($masked, static fn(array $scopes) => array_intersect_key($scopes, $rows));
            $branches = self::scalarBranches($rows, $prefix);
            $leaves = $origins + $external + $masked;
            if ($branches) $leaves += array_filter(self::$manifest['paths']);
            foreach ($leaves as $leaf => $unused) {
                if ($leaf !== $path && $path !== '' && !str_starts_with($leaf, $path . '/')) continue;
                $origin = $origins[$leaf] ?? null;
                [$present, $value] = self::valueAt($result, $path, $leaf);
                $comparisonPath = $leaf;
                if ($origin === null && !isset($external[$leaf])) {
                    $visible = self::visibleLeaf($present, $value, $path, $leaf);
                    $branch = $visible ? self::scalarAncestor($leaf, $branches) : null;
                    if ($branch === null && !isset($masked[$leaf])) continue;
                    $comparisonPath = $branch ?? $leaf;
                }
                // Compare stored rows even if the returned value no longer contains this leaf.
                $stored = self::storedRowsChanged($comparisonPath, $rows, $origin);
                if ($stored === null) {
                    self::$errors[] = 'Cannot compare stored configuration with the run start';
                    continue;
                }
                if ($stored) {
                    self::changed($leaf, $requested);
                    continue;
                }
                if ($origin !== null && $present) self::observe($origin, $requested, $prefix, $leaf, $value, $rows, $system, $loadedScope ?? $prefix);
            }
        } catch (\Throwable $error) { self::$errors[] = 'Cannot attribute configuration read'; }
        finally { self::$busy = false; }
    }
    public static function fieldData(array $data): void
    {
        if (!self::$manifest || self::$busy) return;
        try {
            $field = trim(($data['path'] ?? '') . '/' . ($data['id'] ?? ''), '/');
            if (!isset(self::$manifest['fields'][$field])) return;
            // This native callback observes Magento's cached source metadata before
            // interceptor plugins add presentation data such as ScopeHint's path_hint.
            // Reading it alone grants no coverage; the field must also render.
            self::$fieldSources[$field] = hash('sha256', Xml::canonical($data));
        } catch (\Throwable $error) { self::$errors[] = 'Cannot attribute Admin field source metadata'; }
    }
    public static function render($element): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$renderHook = true; self::$busy = true;
        try {
            $config = $element->getFieldConfig();
            $field = trim(($config['path'] ?? '') . '/' . ($config['id'] ?? ''), '/');
            $id = self::$manifest['fields'][$field][0] ?? null;
            if ($id) {
                if (!isset(self::$fieldSources[$field])) {
                    self::$errors[] = 'Admin field source metadata was not observed before rendering';
                    return;
                }
                if (self::$manifest['fieldHashes'][$field] !== self::$fieldSources[$field]) {
                    self::$errors[] = 'Cached Admin structure differs from current XML provenance; use --refresh-cache';
                    return;
                }
                $scope = self::scope($element->getScope() ?: 'default', $element->getScopeId());
                // The field's system.xml source was verified above and does not fall back
                // through scopes, so a render in a store added during collection counts too.
                if (isset($scope['added'])) $scope = ['type' => $scope['added']['type'], 'code' => $scope['added']['code'] ?? $scope['added']['id']];
                self::event($id, 'system-field-render', $scope);
            }
        } catch (\Throwable $error) { self::$errors[] = 'Cannot attribute Admin field rendering'; }
        finally { self::$busy = false; }
    }
    public static function finish(bool $cliCommand = false): array
    {
        if (!self::$manifest) throw new \RuntimeException('XML collector did not initialize');
        if (self::$errors) throw new \RuntimeException(implode('; ', array_unique(self::$errors)));
        $checkDi = true;
        if ($cliCommand) {
            $checkDi = class_exists(\Magento\Framework\App\ObjectManager::class, false);
            if ($checkDi) {
                try {
                    \Magento\Framework\App\ObjectManager::getInstance();
                } catch (\RuntimeException $error) {
                    if ($error->getMessage() !== 'ObjectManager isn\'t initialized') throw $error;
                    $checkDi = false;
                }
            }
        }
        $data = ['run' => self::$manifest['run'], 'manifest' => self::$manifest['id'], 'readHook' => self::$readHook,
            'renderHook' => self::$renderHook, 'observerHook' => $checkDi && Observers::finish(), 'events' => array_values(self::$events)];
        if (self::$addedScopes) $data['addedScopes'] = array_values(self::$addedScopes);
        if (self::$changedValues) $data['changedValues'] = array_values(self::$changedValues);
        if (self::$cacheReads) $data['cacheReads'] = array_values(self::$cacheReads);
        if (self::$menuLinks) $data['menuLinks'] = array_filter(self::$menuLinks);
        [$data['pluginHook'], $data['ambiguousPlugins']] = $checkDi && class_exists(Plugins::class, false) ? Plugins::finish() : [false, []];
        $data['preferenceHook'] = $checkDi && class_exists(Preferences::class, false) && Preferences::finish();
        $data['diUsageHooks'] = $checkDi && class_exists(DiUsage::class, false) ? DiUsage::finish() : [];
        [$data['layoutHook'], $data['layoutSourceTrace'], $data['layoutLimitations'], $data['layoutScopedLimitations']] = self::$layout?->finish() ?? [false, false, [], []];
        $data['layoutRequired'] = self::$layout?->required($cliCommand) ?? false;
        return $data;
    }
}
