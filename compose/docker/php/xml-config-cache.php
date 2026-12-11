<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

use Magento\Config\App\Config\Source\ModularConfigSource;
use Magento\Config\App\Config\Type\System;
use Magento\Config\App\Config\Type\System\Reader;
use Magento\Config\Model\Config\Processor\EnvironmentPlaceholder;
use Magento\Config\Model\Placeholder\Environment;
use Magento\Framework\App\Cache\Type\Config;
use Magento\Framework\App\Config\ConfigSourceAggregated;
use Magento\Framework\App\Config\ConfigSourceInterface;
use Magento\Framework\App\Config\Initial\Reader as InitialReader;
use Magento\Framework\App\Config\MetadataConfigTypeProcessor;
use Magento\Framework\App\Config\PostProcessorComposite;
use Magento\Framework\App\Config\PreProcessorComposite;
use Magento\Framework\Cache\Frontend\Decorator\Bare;
use Magento\Framework\Cache\Frontend\Decorator\TagScope;
use Magento\Framework\Config\FileIterator;
use Magento\Framework\Config\FileResolverInterface;
use Magento\Framework\Stdlib\ArrayManager;
use Magento\Store\Model\Config\Placeholder as StorePlaceholder;
use Magento\Store\Model\Config\Processor\Fallback;
use Magento\Store\Model\Config\Processor\Placeholder;
use Magento\Theme\Model\Config\Processor\DesignTheme;
use function OpenTelemetry\Instrumentation\hook;

final class ConfigCache
{
    private const PROVENANCE_KEY = 'magelens_system_config_origins_v4';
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
        hook(ConfigSourceAggregated::class, 'get', self::beginAggregate(...), self::endAggregate(...));
        hook(ConfigSourceInterface::class, 'get', null, self::source(...));
        hook(FileResolverInterface::class, 'get', null, self::xmlFiles(...));
        hook(FileIterator::class, 'current', null, self::xmlFileBytes(...));
        hook(Environment::class, 'restore', null, self::environmentPath(...));
        hook(PreProcessorComposite::class, 'process', null, self::preprocessed(...));
        hook(Fallback::class, 'process', null, self::fallback(...));
        hook(PostProcessorComposite::class, 'process', null, self::postprocessed(...));
        hook(System::class, 'cacheData', self::beginSave(...), self::endSave(...));
        hook(System::class, 'prepareDataForCache', null, self::prepared(...));
        hook(System::class, 'cachePreparedData', self::beginPreparedSave(...), self::endSave(...));
        hook(TagScope::class, 'save', null, self::saved(...));
        hook(Bare::class, 'load', null, self::loaded(...));
        foreach (['clean', '_resetState'] as $method) {
            hook(System::class, $method, static function (System $system): void { unset(self::$loaded[$system]); });
        }
    }

    // A declaring XML path, false for a known external source, or null when the
    // generation cannot establish the origin. Scope keys are Magento's exact aliases.
    public static function origin(System $system, string $scope, string $leaf, ?string $providers, bool $scalar = true): string|false|null
    {
        $loaded = self::$loaded[$system] ?? [];
        $proof = array_key_exists($scope, $loaded) ? $loaded[$scope] : ($loaded[''] ?? null);
        if ($proof === null) return null;
        $scope = $proof['cacheScope'] ?? $scope;
        $origin = $proof['origins'];
        foreach (explode('/', "$scope/$leaf") as $part) {
            if (!is_array($origin) || !array_key_exists($part, $origin)) return $origin === false ? false : null;
            $origin = $origin[$part];
        }
        if ($origin === false || (!$scalar && is_array($origin))) return false;
        return $scalar && is_string($origin) && $providers !== null && $providers === $proof['providers'] ? $origin : null;
    }

    public static function providerDigest(array $providers): string
    {
        return hash('sha256', serialize($providers));
    }

    private static function caller(string $class, string $method): bool
    {
        $caller = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 4)[3] ?? [];
        return ($caller['class'] ?? null) === $class && $caller['function'] === $method;
    }

    private static function beginRead(System $system): void
    {
        self::$reading[] = ['system' => $system, 'aggregate' => null, 'input' => null, 'resolved' => null];
    }

    private static function beginAggregate(ConfigSourceAggregated $aggregate, array $params, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || $class !== ConfigSourceAggregated::class || !self::caller(Reader::class, 'read')) return;
        static $sources = null;
        $sources ??= new \ReflectionProperty(ConfigSourceAggregated::class, 'sources');
        $entries = $sources->getValue($aggregate);
        if (!is_array($entries)) return;
        self::$reading[$index]['aggregate'] = [
            'subject' => $aggregate, 'sources' => array_values(array_column($entries, 'source')),
            'next' => 0, 'origins' => [], 'providers' => [], 'iterator' => null, 'valid' => true,
        ];
    }

    private static function xmlFiles($resolver, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || $error || ($params[0] ?? null) !== 'config.xml'
            || !self::caller(InitialReader::class, 'read')) return;
        $frame = &self::$reading[$index]['aggregate'];
        $expected = $frame['sources'][$frame['next'] ?? 0] ?? null;
        if (!$expected instanceof ModularConfigSource) return;
        if ($result instanceof FileIterator) {
            // Observe the bytes as the native reader consumes its lazy file iterator.
            $frame['iterator'] = $result;
            return;
        }
        if (!is_array($result)) { $frame['valid'] = false; return; }
        $frame['iterator'] = null;
        foreach ($result as $file => $bytes) {
            if (!is_string($file) || !is_string($bytes)) { $frame['valid'] = false; return; }
            $frame['providers'][$file] = hash('sha256', $bytes);
        }
    }

    private static function xmlFileBytes(FileIterator $iterator, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || (self::$reading[$index]['aggregate']['iterator'] ?? null) !== $iterator) return;
        $frame = &self::$reading[$index]['aggregate'];
        $file = $iterator->key();
        if ($error || !is_string($file) || !is_string($result)) { $frame['valid'] = false; return; }
        $frame['providers'][$file] = hash('sha256', $result);
    }

    private static function source($source, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null) return;
        $frame = &self::$reading[$index]['aggregate'];
        if ($frame === null) return;
        $caller = debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT | DEBUG_BACKTRACE_IGNORE_ARGS, 3)[2] ?? [];
        if (($caller['object'] ?? null) !== $frame['subject'] || $caller['function'] !== 'get') return;
        if (($frame['sources'][$frame['next']++] ?? null) !== $source || $error || ($params[0] ?? '') !== '') {
            $frame['valid'] = false;
            return;
        }
        // Observe the actual ordered providers. Equal array values still replace
        // earlier ownership, and a scalar replaces the entire previous subtree.
        $xml = $source instanceof ModularConfigSource
            ? ($class === ModularConfigSource::class && get_class($source) === ModularConfigSource::class ? true : null)
            : false;
        $frame['origins'] = is_array($result)
            ? array_replace_recursive($frame['origins'], self::mark($result, $xml)) : [];
    }

    private static function mark(array $data, ?bool $xml, string $prefix = ''): array
    {
        foreach ($data as $key => &$value) {
            $path = $prefix === '' ? (string) $key : "$prefix/$key";
            $value = is_array($value) ? self::mark($value, $xml, $path) : ($xml === true ? $path : $xml);
        }
        unset($value);
        return $data;
    }

    private static function endAggregate(ConfigSourceAggregated $aggregate, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null) return;
        $frame = self::$reading[$index]['aggregate'];
        if (($frame['subject'] ?? null) !== $aggregate) return;
        self::$reading[$index]['aggregate'] = null;
        if (!$error && is_array($result) && $frame['valid'] && $frame['next'] === count($frame['sources']) && $frame['providers']) {
            self::$reading[$index]['input'] = ['origins' => $frame['origins'], 'providers' => self::providerDigest($frame['providers']), 'preprocessed' => false];
        }
    }

    private static function environmentPath($source, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || !isset(self::$reading[$index]['input']) || $error || $class !== Environment::class
            || !is_string($result) || !self::caller(EnvironmentPlaceholder::class, 'process')) return;
        $input = &self::$reading[$index]['input'];
        $input['origins'] = (new ArrayManager())->set($result, $input['origins'], false);
    }

    private static function preprocessed(PreProcessorComposite $preprocessor, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || !isset(self::$reading[$index]['input']) || !self::caller(Reader::class, 'read')) return;
        static $processors = null;
        $processors ??= new \ReflectionProperty(PreProcessorComposite::class, 'processors');
        $classes = array_values(array_map('get_class', $processors->getValue($preprocessor)));
        // The native theme processor only transforms theme_id, which the XML manifest handles separately.
        self::$reading[$index]['input']['preprocessed'] = !$error
            && !array_diff($classes, [EnvironmentPlaceholder::class, DesignTheme::class, DesignTheme::class . '\\Proxy']);
    }

    private static function fallback(Fallback $fallback, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null) return;
        $input = self::$reading[$index]['input'];
        if ($error || !($input['preprocessed'] ?? false) || $class !== Fallback::class || !self::caller(Reader::class, 'read')) return;
        try {
            // Reuse Magento's actual fallback against its already loaded scope tables.
            // The clone keeps replay out of the application's fallback state.
            static $websites = null, $stores = null;
            $websites ??= new \ReflectionMethod(Fallback::class, 'prepareWebsitesConfig');
            $stores ??= new \ReflectionMethod(Fallback::class, 'prepareStoresConfig');
            $copy = clone $fallback;
            $origins = $input['origins'];
            $default = $origins['default'] ?? [];
            $websiteOrigins = $origins['websites'] ?? [];
            self::$reading[$index]['resolved'] = ['providers' => $input['providers'], 'origins' => [
                'default' => $default,
                'websites' => $websites->invoke($copy, $default, $websiteOrigins),
                'stores' => $stores->invoke($copy, $default, $websiteOrigins, $origins['stores'] ?? []),
            ]];
            self::$reading[$index]['beforePostprocessing'] = $result;
        } catch (\Throwable) {
            // A generation without a complete native trace stays unmeasured.
        }
    }

    private static function postprocessed(PostProcessorComposite $composite, array $params, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last(self::$reading);
        if ($index === null || $error || $class !== PostProcessorComposite::class
            || get_class($composite) !== PostProcessorComposite::class || !is_array($result)) return;
        $frame = &self::$reading[$index];
        if ($frame['resolved'] === null) return;
        $callers = debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT | DEBUG_BACKTRACE_IGNORE_ARGS, 4);
        $caller = $callers[2] ?? [];
        if (($caller['class'] ?? null) === PostProcessorComposite::class . '\\Proxy' && $caller['function'] === 'process') {
            $caller = $callers[3] ?? [];
        }
        if (($caller['object'] ?? null) !== $frame['system'] || ($caller['class'] ?? null) !== System::class
            || $caller['function'] !== 'readData') return;

        try {
            static $processors = null, $placeholder = null, $metadata = null;
            $processors ??= new \ReflectionProperty(PostProcessorComposite::class, 'processors');
            $origins = $frame['resolved']['origins'];
            foreach ($processors->getValue($composite) as $processor) {
                if (get_class($processor) === Placeholder::class) {
                    $placeholder ??= new \ReflectionProperty(Placeholder::class, 'configPlaceholder');
                    if (get_class($placeholder->getValue($processor)) !== StorePlaceholder::class) return;
                } elseif (get_class($processor) === MetadataConfigTypeProcessor::class) {
                    $metadata ??= new \ReflectionProperty(MetadataConfigTypeProcessor::class, '_metadata');
                    $origins = self::withoutBackendValues($origins, $metadata->getValue($processor));
                } else {
                    // A custom processor can replace any leaf, even with an equal value.
                    return;
                }
            }
            $frame['resolved']['origins'] = self::unchangedOrigins($origins, $frame['beforePostprocessing'], $result);
            $frame['postprocessed'] = $result;
        } catch (\Throwable) {
            // Incomplete postprocessing evidence leaves the generation unmeasured.
        }
    }

    private static function withoutBackendValues(array $origins, array $metadata): array
    {
        $paths = array_keys(array_filter($metadata, static fn($value) => isset($value['backendModel'])));
        $manager = new ArrayManager();
        foreach ($paths as $path) {
            // Backend models can return equal values, so value comparison cannot prove their origin.
            $origins['default'] = $manager->remove($path, $origins['default']);
            foreach (['websites', 'stores'] as $type) {
                foreach ($origins[$type] as &$scope) $scope = $manager->remove($path, $scope);
                unset($scope);
            }
        }
        return $origins;
    }

    private static function unchangedOrigins($origins, $before, $after): mixed
    {
        if ($before === $after) return $origins;
        if (!is_array($origins) || !is_array($before) || !is_array($after)) return null;
        foreach ($origins as $key => $origin) {
            $origins[$key] = array_key_exists($key, $before) && array_key_exists($key, $after)
                ? self::unchangedOrigins($origin, $before[$key], $after[$key]) : null;
        }
        return $origins;
    }

    private static function endRead(System $system, array $params, $result, ?\Throwable $error): void
    {
        $frame = array_pop(self::$reading);
        $proof = !$error && ($frame['system'] ?? null) === $system && isset($frame['postprocessed'])
            && $frame['postprocessed'] === $result ? $frame['resolved'] : null;
        self::$loaded[$system] = ['' => $proof];
    }

    private static function beginSave(System $system): void
    {
        self::saveFrame($system, self::$loaded[$system][''] ?? null);
    }

    private static function prepared(System $system, array $params, $result, ?\Throwable $error): void
    {
        $payload = $result[0][0] ?? null;
        if ($error || !is_string($payload)) return;
        self::$prepared[$system] = ['digest' => hash('sha256', $payload), 'proof' => self::$loaded[$system][''] ?? null];
    }

    private static function beginPreparedSave(System $system, array $params): void
    {
        // A cache cleaner runs between preparation and save and can itself read configuration.
        $prepared = self::$prepared[$system] ?? null;
        unset(self::$prepared[$system]);
        $payload = $params[0][0][0] ?? null;
        $matching = $prepared !== null && is_string($payload) && $prepared['digest'] === hash('sha256', $payload);
        self::saveFrame($system, $matching ? $prepared['proof'] : null);
    }

    private static function saveFrame(System $system, ?array $proof): void
    {
        self::$saving[] = ['system' => $system, 'cache' => null, 'digests' => [], 'proof' => $proof];
    }

    private static function cacheScope(mixed $id): ?string
    {
        if (!is_string($id)) return null;
        if ($id === 'system') return '';
        if ($id === 'system_default') return 'default';
        if (preg_match('/^system_(stores|websites)_(.+)$/D', $id, $parts)) return $parts[1] . '/' . $parts[2];
        return null;
    }

    private static function saved($cache, array $params, $result, ?\Throwable $error): void
    {
        $index = array_key_last(self::$saving);
        if ($index === null || $error || !$result || !$cache instanceof Config) return;
        $caller = debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT | DEBUG_BACKTRACE_IGNORE_ARGS, 3)[2] ?? [];
        if (($caller['object'] ?? null) !== self::$saving[$index]['system']
            || !in_array($caller['function'], ['cacheData', 'cachePreparedData'], true)) return;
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
        if ($error || ($frame['system'] ?? null) !== $system || !$frame['digests'] || $frame['proof'] === null) return;
        try {
            $payload = gzencode(json_encode(['digests' => $frame['digests'], 'proof' => $frame['proof']], JSON_THROW_ON_ERROR));
            if ($payload !== false) $frame['cache']->save($payload, self::PROVENANCE_KEY, [System::CACHE_TAG]);
        } catch (\Throwable) {
            // A missing provenance entry leaves the corresponding read unmeasured.
        }
    }

    private static function matchingCacheId(array $digests, string $requested, string $digest): ?string
    {
        if (($digests[$requested] ?? null) === $digest) return $requested;
        // Magento's cache frontend folds identifier case. The ciphertext still
        // identifies which alias wrote the entry that this read actually loaded.
        foreach ($digests as $id => $saved) {
            if ($saved === $digest && is_string($id) && strcasecmp($id, $requested) === 0) return $id;
        }
        return null;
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
            $proof = null;
            try {
                $raw = $cache->load(self::PROVENANCE_KEY);
                $decoded = is_string($raw) ? @gzdecode($raw) : false;
                $data = is_string($decoded) ? json_decode($decoded, true, flags: JSON_THROW_ON_ERROR) : null;
                if (is_array($data['digests'] ?? null) && is_array($data['proof']['origins'] ?? null)
                    && is_string($data['proof']['providers'] ?? null)) {
                    $matched = self::matchingCacheId($data['digests'], $id, hash('sha256', $result));
                    if ($matched !== null) {
                        $proof = $data['proof'];
                        if ($matched !== $id) $proof['cacheScope'] = self::cacheScope($matched);
                    }
                }
            } catch (\Throwable) {
                // The normal cache response remains usable without coverage evidence.
            }
            $loaded = $scope === '' ? [] : (self::$loaded[$system] ?? []);
            $loaded[$scope] = $proof;
            self::$loaded[$system] = $loaded;
            return;
        }
    }
}
