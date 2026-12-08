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
    private static array $writtenRows = [];
    private static array $storedLookups = [];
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
        if (!Xml::configurationAffects(self::$manifest['paths'] ?? [], $path)) return;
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
        foreach (self::$storedLookups as $leaf => $unused) if (self::samePath($leaf, $path)) unset(self::$storedLookups[$leaf]);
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
            if ($code === null && $added) return ['added' => self::addedScope(['type' => $scope, 'id' => $id])];
        }
        if ($code === null) throw new \RuntimeException('Unknown XML request scope');
        if (!isset(self::$manifest['scopeCodes'][$scope][(string) $code])
            && !in_array($code, self::$manifest['scopes'][$scope] ?? [], true)) {
            if ($added) return ['added' => self::addedScope(['type' => $scope, 'code' => (string) $code])];
            throw new \RuntimeException('Unknown XML request scope');
        }
        return ['type' => $scope, 'code' => (string) $code];
    }
    // An added store's website decides which website declarations it falls back
    // to; a store or website read by ID also gets its code. Plain SQL, so the
    // lookup cannot reach the configuration hooks again. Without a result the
    // report treats every candidate as possible.
    private static function addedScope(array $scope): array
    {
        if ($scope['type'] === 'websites' && !isset($scope['id'])) return $scope;
        $key = json_encode($scope, JSON_THROW_ON_ERROR);
        if (!array_key_exists($key, self::$addedLookups)) {
            try {
                $resource = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\ResourceConnection::class);
                $website = $resource->getTableName('store_website');
                $row = $resource->getConnection()->fetchRow($scope['type'] === 'websites'
                    ? sprintf('SELECT code FROM %s WHERE website_id = ?', $website)
                    : sprintf('SELECT store.code, website.code AS website FROM %s store JOIN %s website ON website.website_id = store.website_id WHERE store.%s = ?',
                        $resource->getTableName('store'), $website, isset($scope['id']) ? 'store_id' : 'code'),
                    [$scope['id'] ?? $scope['code']]);
            } catch (\Throwable) {
                $row = null;
            }
            $valid = static fn($value) => is_string($value) && $value !== '';
            self::$addedLookups[$key] = !is_array($row) || !$valid($row['code'] ?? null) ? $scope
                : ($scope['type'] === 'websites' ? ['type' => 'websites', 'code' => $row['code']]
                : ($valid($row['website'] ?? null) ? ['type' => 'stores', 'code' => $row['code'], 'website' => $row['website']] : $scope));
        }
        return self::$addedLookups[$key];
    }
    private static function added(string $path, array $scope): void
    {
        $entry = ['path' => $path, 'scope' => $scope];
        self::$addedScopes[json_encode($entry, JSON_THROW_ON_ERROR)] = $entry;
    }
    private static function event(string $id, string $type, array $scope): void
    {
        $key = "$id\0$type\0" . $scope['type'] . '/' . $scope['code'];
        self::$events[$key] ??= ['id' => $id, 'type' => $type, 'requestedScope' => $scope, 'hits' => 0];
        self::$events[$key]['hits']++;
    }
    // A read of a run-start XML origin: a hit when its value is unchanged, unmeasured
    // when a test changed it during collection, a stale cache otherwise.
    private static function observe(string $id, array $scope, string $prefix, string $leaf, $value): void
    {
        $expected = self::$manifest['valueHashes'][$prefix][$leaf] ?? null;
        match (self::valueState($scope, $leaf, $expected, $value)) {
            'unchanged' => self::event($id, 'config-read', $scope),
            'changed' => self::changed($leaf, $scope),
            'stale' => self::$errors[] = 'Cached configuration differs from current provenance; use --refresh-cache',
            'unverified' => self::$errors[] = 'Cannot compare stored configuration with the run start',
        };
    }
    // A read whose run-start value came from the database or env.php. If a test
    // removed that override, the value can now come from an XML declaration.
    private static function observeExternal(array $scope, string $prefix, string $leaf, $value): void
    {
        $expected = self::$manifest['externalValueHashes'][$prefix][$leaf] ?? null;
        match (self::valueState($scope, $leaf, $expected, $value)) {
            'changed' => self::changed($leaf, $scope),
            'unverified' => self::$errors[] = 'Cannot compare stored configuration with the run start',
            'unchanged', 'stale' => null,
        };
    }
    // 'changed' when the stored rows the read falls back through were written in
    // this request or differ from the run-start snapshot, even if the value is the
    // same; 'unverified' when those rows cannot be read; else 'unchanged' when the
    // value matches the run start and 'stale' when it does not.
    private static function valueState(array $scope, string $leaf, ?string $expected, $value): string
    {
        $rows = self::fallbackRows($scope);
        if (self::writtenInRequest($leaf, $rows)) return 'changed';
        $stored = self::storedRowsChanged($leaf, $rows);
        if ($stored === null) return 'unverified';
        if ($stored) return 'changed';
        return $expected === hash('sha256', json_encode($value, JSON_THROW_ON_ERROR)) ? 'unchanged' : 'stale';
    }
    // A store or website added during collection falls back to a run-start scope: a
    // store to its run-start website, otherwise to default. If a test changed that
    // scope's stored rows, another XML declaration can supply the value; record it
    // as a changed value of that scope.
    private static function changedParent(string $path, array $added): void
    {
        $website = $added['type'] === 'stores' ? ($added['website'] ?? null) : null;
        $parent = $website !== null && in_array($website, self::$manifest['scopes']['websites'] ?? [], true)
            ? ['type' => 'websites', 'code' => $website] : ['type' => 'default', 'code' => ''];
        $rows = self::fallbackRows($parent);
        foreach (self::$manifest['paths'] as $leaf => $tracked) {
            if (!$tracked || ($path !== '' && $leaf !== $path && !str_starts_with($leaf, $path . '/'))) continue;
            // Rows that cannot be read may have changed as well.
            if (self::writtenInRequest($leaf, $rows) || self::storedRowsChanged($leaf, $rows) !== false) self::changed($leaf, $parent);
        }
    }
    private static function changed(string $leaf, array $scope): void
    {
        $entry = ['path' => $leaf, 'scope' => $scope];
        self::$changedValues[json_encode($entry, JSON_THROW_ON_ERROR)] = $entry;
    }
    // The stored rows ("scope/scope_id") a value in this scope falls back through:
    // the default row, a store's website row and the scope's own row. Null when the
    // run-start manifest cannot place the scope; then every row counts.
    private static function fallbackRows(array $scope): ?array
    {
        if ($scope['type'] === 'default') return ['default/0'];
        $id = null;
        foreach (self::$manifest['scopes'][$scope['type']] ?? [] as $scopeId => $code) {
            if ((string) $scopeId === $scope['code'] || strtolower($code) === strtolower($scope['code'])) $id = (string) $scopeId;
        }
        if ($id === null) return null;
        if ($scope['type'] === 'websites') return ['default/0', "websites/$id"];
        $website = self::$manifest['storeWebsites'][$id] ?? null;
        return $website === null ? null : ['default/0', "websites/$website", "stores/$id"];
    }
    private static function writtenInRequest(string $leaf, ?array $rows): bool
    {
        foreach (self::$writtenRows as $path => $written) {
            if (self::samePath($leaf, $path) && ($rows === null || array_intersect_key($written, array_flip($rows)))) return true;
        }
        return false;
    }
    // A write of $path affects $leaf when either contains the other.
    private static function samePath(string $leaf, string $path): bool
    {
        return $path === '' || $leaf === $path || str_starts_with($leaf, $path . '/') || str_starts_with($path, $leaf . '/');
    }
    // Null when the current rows cannot be read. A manifest without a snapshot
    // predates this check: false, so a different value stays a stale cache.
    private static function storedRowsChanged(string $leaf, ?array $rows): ?bool
    {
        if (!isset(self::$manifest['storedValues'])) return false;
        $current = self::currentStoredValues($leaf);
        if ($current === null) return null;
        $start = self::$manifest['storedValues'][$leaf] ?? [];
        if ($rows !== null) {
            $current = array_intersect_key($current, array_flip($rows));
            $start = array_intersect_key($start, array_flip($rows));
        }
        return $current !== $start;
    }
    // The current stored rows of a leaf, read once per request.
    private static function currentStoredValues(string $leaf): ?array
    {
        if (!array_key_exists($leaf, self::$storedLookups)) {
            try {
                $resource = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\ResourceConnection::class);
                [$sql, $bind] = Xml::storedRowsQuery($resource->getTableName('core_config_data'), $leaf);
                // A case-insensitive collation can return more rows than the snapshot holds.
                $rows = array_filter($resource->getConnection()->fetchAll($sql, $bind), static fn(array $row) => Xml::storedRowAffects($leaf, (string) $row['path']));
                self::$storedLookups[$leaf] = Xml::storedValues($rows);
            } catch (\Throwable $error) {
                self::$storedLookups[$leaf] = null;
            }
        }
        return self::$storedLookups[$leaf];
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
    public static function accessorRead($result, $path): void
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
        if ($leaf === $expected) self::systemRead($result, $path);
    }
    private static function systemRead($result, $path): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        $parts = explode('/', $path, 3);
        if ($parts[0] === 'default') self::read($result, substr($path, 8), 'default', '');
        elseif (in_array($parts[0], ['stores', 'websites'], true) && isset($parts[1])) {
            self::read($result, $parts[2] ?? '', $parts[0], $parts[1]);
        }
    }
    // The value of a tracked leaf in what a read of $path returned: the scalar
    // itself, or the leaf inside a returned subtree.
    private static function valueAt($result, string $path, string $leaf): array
    {
        if (!is_array($result)) return [$leaf === $path, $result];
        if ($path !== '' && !str_starts_with($leaf, $path . '/')) return [false, null];
        $value = $result;
        foreach (explode('/', $path === '' ? $leaf : substr($leaf, strlen($path) + 1)) as $part) {
            if (!is_array($value) || !array_key_exists($part, $value)) return [false, null];
            $value = $value[$part];
        }
        return [true, $value];
    }
    public static function read($result, $path, $scope, $code): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        if (!isset(self::$manifest['paths'][$path])) return;
        self::$busy = true;
        try {
            $requested = self::scope($scope, $code);
            if (isset($requested['added'])) {
                self::added($path, $requested['added']);
                self::changedParent($path, $requested['added']);
                return;
            }
            $prefix = $requested['type'] . ($requested['type'] === 'default' ? '' : '/' . $requested['code']);
            $origins = self::$manifest['originScopes'][$prefix] ?? [];
            $external = self::$manifest['externalValueHashes'][$prefix] ?? [];
            foreach ($origins + $external as $leaf => $unused) {
                [$present, $value] = self::valueAt($result, $path, $leaf);
                if (!$present) continue;
                if (isset($origins[$leaf])) self::observe($origins[$leaf], $requested, $prefix, $leaf, $value);
                else self::observeExternal($requested, $prefix, $leaf, $value);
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
        if (self::$menuLinks) $data['menuLinks'] = array_filter(self::$menuLinks);
        [$data['pluginHook'], $data['ambiguousPlugins']] = $checkDi && class_exists(Plugins::class, false) ? Plugins::finish() : [false, []];
        $data['preferenceHook'] = $checkDi && class_exists(Preferences::class, false) && Preferences::finish();
        $data['diUsageHooks'] = $checkDi && class_exists(DiUsage::class, false) ? DiUsage::finish() : [];
        [$data['layoutHook'], $data['layoutSourceTrace'], $data['layoutLimitations'], $data['layoutScopedLimitations']] = self::$layout?->finish() ?? [false, false, [], []];
        $data['layoutRequired'] = self::$layout?->required($cliCommand) ?? false;
        return $data;
    }
}
