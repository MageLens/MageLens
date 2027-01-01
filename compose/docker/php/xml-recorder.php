<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

use MageLens\Core\PhpCoverage\V1 as Php;
use Magento\Config\App\Config\Type\System;

final class Recorder
{
    private static ?array $manifest = null;
    private static array $events = [];
    private static array $menuLinks = [];
    private static array $errors = [];
    private static array $addedLookups = [];
    private static array $cacheReads = [];
    private static array $externalReads = [];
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
        require_once '/opt/php-coverage/index.php';
        self::$manifest = Php\readJson('/coverage/xml-collector.json');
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

    public static function mutation(string $path): void
    {
        if (Xml::configurationAffects(Xml::configurationPaths([]), $path)) {
            self::$errors['configuration-mutation'] = 'Configuration changed during collection';
        }
    }

    public static function beforeDelete(string $path, string $scope, string $scopeId): void
    {
        // Writer delegates an exact-path delete and does not return the affected-row count.
        self::$pendingDeletes[] = null;
        $path = rtrim($path, '/');
        if (!Xml::configurationAffects(Xml::configurationPaths([]), $path)) return;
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
            if ((string) $after !== (string) $id) self::mutation($bind[0]);
        } catch (\Throwable) {
            self::$errors['configuration-delete'] = 'Cannot verify stored configuration deletion';
        }
    }
    private static function scope($scope, $code): array
    {
        $scope = ['store' => 'stores', 'website' => 'websites'][$scope] ?? $scope;
        if ($scope === 'default') return ['type' => $scope, 'code' => ''];
        if (!in_array($scope, ['stores', 'websites'], true)) return ['type' => $scope, 'code' => ''];
        if (is_object($code)) $code = $code->getCode();
        elseif ($code === null) $code = \Magento\Framework\App\ObjectManager::getInstance()->get(\Magento\Framework\App\Config\ScopeCodeResolver::class)->resolve($scope, $code);
        elseif (is_numeric($code)) {
            $id = (string) $code;
            $code = self::$manifest['scopes'][$scope][$id] ?? null;
            if ($code === null) return self::addedScope(['type' => $scope, 'id' => $id]);
        }
        if ($code === null) return ['type' => $scope, 'code' => ''];
        if (!isset(self::$manifest['scopeCodes'][$scope][(string) $code])
            && !in_array($code, self::$manifest['scopes'][$scope] ?? [], true)) {
            return self::addedScope(['type' => $scope, 'code' => (string) $code]);
        }
        return ['type' => $scope, 'code' => (string) $code];
    }
    // Resolve added scope aliases for the report. This does not inspect config rows.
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
                ? sprintf('SELECT code FROM %s WHERE %s = ?', $website, $id === null ? 'code' : 'website_id')
                : sprintf('SELECT store.code, website.code AS website FROM %s store JOIN %s website ON website.website_id = store.website_id WHERE store.%s = ?',
                    $resource->getTableName('store'), $website, $id === null ? 'code' : 'store_id'),
                [$id ?? $scope['code']]);
        } catch (\Throwable) {
            $row = null;
        }
        $code = $row['code'] ?? null;
        if (!is_string($code) || $code === '') return ['type' => $type, 'code' => $scope['code'] ?? $id ?? ''];
        $scope = ['type' => $type, 'code' => $code];
        if (isset($row['website'])) {
            $scope['website'] = $row['website'];
        }
        return self::$addedLookups[$key] = $scope;
    }
    private static function event(string $id, string $type, array $scope): void
    {
        $key = "$id\0$type\0" . $scope['type'] . '/' . $scope['code'];
        self::$events[$key] ??= ['id' => $id, 'type' => $type, 'requestedScope' => $scope, 'hits' => 0];
        self::$events[$key]['hits']++;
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
    public static function accessorRead($result, $path, System $system): void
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
    private static function systemRead($result, $path, System $system): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        $parts = explode('/', $path, 3);
        if ($parts[0] === 'default') self::read($result, substr($path, 8), 'default', '', $system, 'default');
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

    public static function read($result, string $path, string $scope, $code, System $system, string $loadedScope): void
    {
        if (!self::$manifest || self::$busy || !in_array($scope, ['default', 'website', 'websites', 'store', 'stores'], true)) return;
        self::$readHook = true;
        $path = trim($path, '/');
        if (!isset(self::$manifest['paths'][$path])) return;
        self::$busy = true;
        try {
            $requested = self::scope($scope, $code);
            $trackedLeaves = is_array($result) ? self::$manifest['paths'] : [$path => self::$manifest['paths'][$path]];
            foreach ($trackedLeaves as $leaf => $tracked) {
                if (!$tracked || ($leaf !== $path && $path !== '' && !str_starts_with($leaf, $path . '/'))) continue;
                [$present, $value] = self::valueAt($result, $path, $leaf);
                if (!$present && !($leaf === $path && is_array($result))) continue;
                $scalar = $present && !is_array($value);
                $origin = ConfigCache::origin($system, $loadedScope, $leaf, self::$manifest['configProviders'] ?? null, $scalar);
                if (is_string($origin)) {
                    $id = self::$manifest['modularOrigins'][$origin] ?? null;
                    if ($id === null) continue;
                    self::event($id, 'config-read', ['type' => $requested['type'], 'code' => $requested['code']]);
                } else {
                    // A direct null without provenance may be a request for an absent leaf.
                    if ($origin === null && $scalar && $value === null && $path === $leaf) continue;
                    $entry = ['path' => $leaf, 'scope' => $requested];
                    $key = json_encode($entry, JSON_THROW_ON_ERROR);
                    if ($origin === false) self::$externalReads[$key] = $entry;
                    else self::$cacheReads[$key] = $entry;
                }
            }
        } finally { self::$busy = false; }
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
        if (self::$cacheReads) $data['cacheReads'] = array_values(self::$cacheReads);
        if (self::$externalReads) $data['externalReads'] = array_values(self::$externalReads);
        if (self::$menuLinks) $data['menuLinks'] = array_filter(self::$menuLinks);
        [$data['pluginHook'], $data['ambiguousPlugins']] = $checkDi && class_exists(Plugins::class, false) ? Plugins::finish() : [false, []];
        $data['preferenceHook'] = $checkDi && class_exists(Preferences::class, false) && Preferences::finish();
        $data['diUsageHooks'] = $checkDi && class_exists(DiUsage::class, false) ? DiUsage::finish() : [];
        [$data['layoutHook'], $data['layoutSourceTrace'], $data['layoutLimitations'], $data['layoutScopedLimitations']] = self::$layout?->finish() ?? [false, false, [], []];
        $data['layoutRequired'] = self::$layout?->required($cliCommand) ?? false;
        return $data;
    }
}
