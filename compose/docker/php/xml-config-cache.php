<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

use Magento\Config\App\Config\Source\RuntimeConfigSource;
use Magento\Config\App\Config\Type\System;
use Magento\Config\Model\Config\Processor\EnvironmentPlaceholder;
use Magento\Config\Model\Placeholder\Environment;
use Magento\Framework\App\Cache\Type\Config;
use Magento\Framework\App\Config\InitialConfigSource;
use Magento\Framework\Cache\Frontend\Decorator\Bare;
use Magento\Framework\Cache\Frontend\Decorator\TagScope;
use function OpenTelemetry\Instrumentation\hook;

require_once __DIR__ . '/xml-data.php';

final class ConfigCache
{
    private const PROVENANCE_KEY = 'magelens_system_config_origins_v2';
    private const EXTERNAL_SOURCES = [RuntimeConfigSource::class, InitialConfigSource::class];
    private static ?\WeakMap $loaded = null;
    private static ?\WeakMap $prepared = null;
    private static array $reading = [];
    private static array $saving = [];

    public static function register(): void
    {
        if (self::$loaded !== null || !function_exists('OpenTelemetry\Instrumentation\hook')) return;
        self::$loaded = new \WeakMap();
        self::$prepared = new \WeakMap();
        hook(System::class, 'readData', self::beginRead(...), self::endRead(...));
        foreach (self::EXTERNAL_SOURCES as $source) {
            hook($source, 'get', null, self::externalSource(...));
        }
        hook(Environment::class, 'restore', null, self::environmentPath(...));
        hook(System::class, 'cacheData', self::beginSave(...), self::endSave(...));
        hook(System::class, 'prepareDataForCache', null, self::prepared(...));
        hook(System::class, 'cachePreparedData', self::beginPreparedSave(...), self::endSave(...));
        hook(TagScope::class, 'save', null, self::saved(...));
        hook(Bare::class, 'load', null, self::loaded(...));
        foreach (['clean', '_resetState'] as $method) {
            hook(System::class, $method, static function (System $system): void { unset(self::$loaded[$system]); });
        }
    }

    // Null when the cache entry has no verified source paths.
    public static function externalAffects(System $system, string $scope, string $leaf, array $fallback): ?bool
    {
        $loaded = self::$loaded[$system] ?? [];
        $scope = strtolower($scope);
        $paths = array_key_exists($scope, $loaded) ? $loaded[$scope] : ($loaded[''] ?? null);
        if ($paths === null) return null;
        foreach ($fallback as $prefix) {
            $stored = $paths[strtolower($prefix)] ?? [];
            if (!is_array($stored)) return null;
            foreach ($stored as $path) {
                if (!is_string($path)) return null;
                if (Xml::storedRowAffects($leaf, $path)) return true;
            }
        }
        return false;
    }

    private static function beginRead(System $system): void
    {
        self::$reading[] = ['system' => $system, 'sources' => [], 'paths' => [], 'valid' => true];
    }

    private static function externalSource($source, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || !in_array($class, self::EXTERNAL_SOURCES, true)) return;
        if ($class === InitialConfigSource::class) {
            // The same native class also reads module and scope metadata during a system read.
            static $configType = null;
            $configType ??= new \ReflectionProperty(InitialConfigSource::class, 'configType');
            if ($configType->getValue($source) !== System::CONFIG_TYPE) return;
        }
        $frame = &self::$reading[$index];
        if (isset($frame['sources'][$class]) || $error || ($params[0] ?? '') !== '' || !is_array($result)) {
            $frame['valid'] = false;
            return;
        }
        $frame['sources'][$class] = true;
        $paths = self::sourcePaths($result);
        if ($paths === null) $frame['valid'] = false;
        else $frame['paths'] = array_merge_recursive($frame['paths'], $paths);
    }

    private static function sourcePaths(array $result): ?array
    {
        // Retain only the paths supplied by the actual native sources.
        if (!is_array($result['default'] ?? [])) return null;
        $paths = ['default' => array_map('strval', array_keys(Xml::leaves($result['default'] ?? [])))];
        foreach (['websites', 'stores'] as $type) {
            if (!is_array($result[$type] ?? [])) return null;
            foreach ($result[$type] ?? [] as $code => $data) {
                if (!is_array($data)) return null;
                $prefix = $type . '/' . strtolower((string) $code);
                $paths[$prefix] = array_merge($paths[$prefix] ?? [], array_map('strval', array_keys(Xml::leaves($data))));
            }
        }
        return $paths;
    }

    private static function environmentPath($source, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || $error || $class !== Environment::class || !is_string($result)) return;
        // The preprocessor actually merges these paths. Other callers only inspect them.
        $caller = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 3)[2] ?? [];
        if (($caller['class'] ?? null) !== EnvironmentPlaceholder::class || $caller['function'] !== 'process') return;
        if (!preg_match('~^(default|(?:websites|stores)/[^/]+)/(.+)$~D', $result, $parts)) {
            if (preg_match('~^(?:default|websites|stores)(?:/|$)~', $result)) self::$reading[$index]['valid'] = false;
            return;
        }
        self::$reading[$index]['paths'][$parts[1]][] = $parts[2];
    }

    private static function endRead(System $system, array $params, $result, ?\Throwable $error): void
    {
        $frame = array_pop(self::$reading);
        $valid = !$error && ($frame['system'] ?? null) === $system && $frame['valid']
            && count($frame['sources']) === count(self::EXTERNAL_SOURCES);
        self::$loaded[$system] = ['' => $valid ? $frame['paths'] : null];
    }

    private static function beginSave(System $system): void
    {
        self::saveFrame($system, self::$loaded[$system][''] ?? null);
    }

    private static function prepared(System $system, array $params, $result, ?\Throwable $error): void
    {
        $payload = $result[0][0] ?? null;
        if ($error || !is_string($payload)) return;
        self::$prepared[$system] = ['digest' => hash('sha256', $payload), 'paths' => self::$loaded[$system][''] ?? null];
    }

    private static function beginPreparedSave(System $system, array $params): void
    {
        // A cache cleaner runs between preparation and save and can itself read configuration.
        $prepared = self::$prepared[$system] ?? null;
        unset(self::$prepared[$system]);
        $payload = $params[0][0][0] ?? null;
        $matching = $prepared !== null && is_string($payload) && $prepared['digest'] === hash('sha256', $payload);
        self::saveFrame($system, $matching ? $prepared['paths'] : null);
    }

    private static function saveFrame(System $system, ?array $paths): void
    {
        self::$saving[] = ['system' => $system, 'cache' => null, 'digests' => [], 'paths' => $paths];
    }

    private static function cacheScope(mixed $id): ?string
    {
        if (!is_string($id)) return null;
        if ($id === 'system') return '';
        if ($id === 'system_default') return 'default';
        if (preg_match('/^system_(stores|websites)_(.+)$/D', $id, $parts)) return $parts[1] . '/' . strtolower($parts[2]);
        return null;
    }

    private static function saved($cache, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$saving);
        if ($index === null || $error || !$result || !$cache instanceof Config) return;
        [$payload, $id] = $params;
        // Only the native randomized cipher identifies an individual cache write.
        if (self::cacheScope($id) === null || !in_array(System::CACHE_TAG, $params[2] ?? [], true)
            || !is_string($payload) || !preg_match('/^\d+:3:/', $payload)) return;
        self::$saving[$index]['cache'] = $cache;
        self::$saving[$index]['digests'][$id] = hash('sha256', $payload);
    }

    private static function endSave(System $system, array $params, $result, ?\Throwable $error): void
    {
        $frame = array_pop(self::$saving);
        if ($error || ($frame['system'] ?? null) !== $system || !$frame['digests'] || $frame['paths'] === null) return;
        try {
            $frame['cache']->save(json_encode(['digests' => $frame['digests'], 'paths' => $frame['paths']], JSON_THROW_ON_ERROR),
                self::PROVENANCE_KEY, [System::CACHE_TAG]);
        } catch (\Throwable) {
            // A missing provenance entry leaves the corresponding read unmeasured.
        }
    }

    private static function loaded($cache, array $params, $result, ?\Throwable $error): void
    {
        if ($error || !$cache instanceof Config || !is_string($result)) return;
        $id = $params[0] ?? null;
        $scope = self::cacheScope($id);
        if ($scope === null) return;
        foreach (debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT | DEBUG_BACKTRACE_IGNORE_ARGS, 16) as $frame) {
            if (($frame['class'] ?? null) !== System::class || !($frame['object'] ?? null) instanceof System
                || !in_array($frame['function'], ['loadDefaultScopeData', 'loadScopeData', 'loadAllData'], true)) continue;
            $system = $frame['object'];
            $paths = null;
            try {
                $raw = $cache->load(self::PROVENANCE_KEY);
                $proof = is_string($raw) ? json_decode($raw, true) : null;
                if (($proof['digests'][$id] ?? null) === hash('sha256', $result) && is_array($proof['paths'] ?? null)) {
                    $paths = $proof['paths'];
                }
            } catch (\Throwable) {
                // The normal cache response remains usable without coverage evidence.
            }
            $loaded = $scope === '' ? [] : (self::$loaded[$system] ?? []);
            $loaded[$scope] = $paths;
            self::$loaded[$system] = $loaded;
            return;
        }
    }
}
