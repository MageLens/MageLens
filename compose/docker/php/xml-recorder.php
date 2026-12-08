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

    public static function mutation(string $path): void
    {
        if (Xml::configurationAffects(self::$manifest['paths'] ?? [], $path)) {
            self::$errors['configuration-mutation'] = 'Configuration changed during collection';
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
    private static function observe(string $id, array $scope, string $prefix, string $leaf, $value): void
    {
        $expected = self::$manifest['valueHashes'][$prefix][$leaf] ?? null;
        if ($expected !== hash('sha256', json_encode($value, JSON_THROW_ON_ERROR))) {
            self::$errors[] = 'Cached configuration differs from current provenance; use --refresh-cache';
            return;
        }
        self::event($id, 'config-read', $scope);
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
    public static function read($result, $path, $scope, $code): void
    {
        if (!self::$manifest || self::$busy) return;
        self::$readHook = true;
        $path = trim((string) $path, '/');
        if (!isset(self::$manifest['paths'][$path])) return;
        self::$busy = true;
        try {
            $requested = self::scope($scope, $code);
            if (isset($requested['added'])) { self::added($path, $requested['added']); return; }
            $prefix = $requested['type'] . ($requested['type'] === 'default' ? '' : '/' . $requested['code']);
            $origins = self::$manifest['originScopes'][$prefix] ?? [];
            if (is_array($result)) {
                foreach ($origins as $leaf => $id) {
                    if ($path !== '' && !str_starts_with($leaf, $path . '/')) continue;
                    $relative = $path === '' ? $leaf : substr($leaf, strlen($path) + 1);
                    $value = $result; $present = true;
                    foreach (explode('/', $relative) as $part) {
                        if (!is_array($value) || !array_key_exists($part, $value)) { $present = false; break; }
                        $value = $value[$part];
                    }
                    if ($present) self::observe($id, $requested, $prefix, $leaf, $value);
                }
            } elseif (isset($origins[$path])) self::observe($origins[$path], $requested, $prefix, $path, $result);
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
        if (self::$menuLinks) $data['menuLinks'] = array_filter(self::$menuLinks);
        [$data['pluginHook'], $data['ambiguousPlugins']] = $checkDi && class_exists(Plugins::class, false) ? Plugins::finish() : [false, []];
        $data['preferenceHook'] = $checkDi && class_exists(Preferences::class, false) && Preferences::finish();
        $data['diUsageHooks'] = $checkDi && class_exists(DiUsage::class, false) ? DiUsage::finish() : [];
        [$data['layoutHook'], $data['layoutSourceTrace'], $data['layoutLimitations'], $data['layoutScopedLimitations']] = self::$layout?->finish() ?? [false, false, [], []];
        $data['layoutRequired'] = self::$layout?->required($cliCommand) ?? false;
        return $data;
    }
}
