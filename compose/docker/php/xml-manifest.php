<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
require_once __DIR__ . '/xml-data.php';
require_once __DIR__ . '/xml-family-evidence.php';
require_once __DIR__ . '/xml-layout-manifest.php';
require_once __DIR__ . '/xml-observer-manifest.php';
require_once __DIR__ . '/xml-plugin-manifest.php';
require_once __DIR__ . '/xml-preference-manifest.php';
use MageLens\XmlCoverage\{Xml, FamilyEvidence, LayoutManifest, ObserverManifest, PluginManifest, PreferenceManifest};

// The database and deployment state the manifest is prepared from, in parts so
// that `check` can accept what tests may change during collection.
function xmlFingerprintParts($om, array $files): array
{
    $resource = $om->get(\Magento\Framework\App\ResourceConnection::class);
    $db = $resource->getConnection();
    $paths = Xml::configurationPaths($files);
    $themePaths = Xml::configurationPaths([]);
    $rows = $db->fetchAll($db->select()->from($resource->getTableName('core_config_data'))->order('config_id'));
    $theme = $values = [];
    foreach ($rows as $row) {
        $scope = $row['scope'] . '/' . $row['scope_id'];
        if (Xml::configurationAffects($themePaths, $row['path'])) $theme[$scope][$row['path']] = $row['value'];
        elseif (Xml::configurationAffects($paths, $row['path'])) $values[$scope][] = $row;
    }
    ksort($values);
    $scopes = [];
    foreach (['store' => 'store_id', 'store_website' => 'website_id'] as $table => $id) {
        $scopes[$table] = [];
        foreach ($db->fetchAll($db->select()->from($resource->getTableName($table))->order($id)) as $row) {
            $scopes[$table][(string) $row[$id]] = hash('sha256', json_encode($row, JSON_THROW_ON_ERROR));
        }
    }
    $deployment = [];
    foreach (['app/etc/config.php', 'app/etc/env.php', 'composer.lock'] as $file) $deployment[$file] = hash_file('sha256', BP . '/' . $file);
    // Hash environment overrides without exposing their names or values.
    $deployment['environment'] = array_filter(getenv(), static fn($key) => str_starts_with($key, 'CONFIG__') || str_starts_with($key, 'MAGENTO_DC__'), ARRAY_FILTER_USE_KEY);
    ksort($deployment['environment']);
    return [
        'deployment' => hash('sha256', json_encode($deployment, JSON_THROW_ON_ERROR)),
        // Theme selection rows per scope, so that a scope added during collection can have its own.
        'theme' => array_map(static function (array $rows): string { ksort($rows); return hash('sha256', json_encode($rows, JSON_THROW_ON_ERROR)); }, $theme),
        'scopes' => $scopes,
        'values' => array_map(static fn(array $rows): string => hash('sha256', json_encode($rows, JSON_THROW_ON_ERROR)), $values),
    ];
}

function xmlFingerprint($om, array $files): string
{
    return hash('sha256', json_encode(xmlFingerprintParts($om, $files), JSON_THROW_ON_ERROR));
}

// The recorder cannot distinguish an XML value from an equal database override
// in a scope it knew at run start. Only newly added scopes can change provenance.
function xmlManifestUnchanged(array $start, array $now): bool
{
    $before = $start['configuration']; $after = $now['configuration'];
    $startScopes = ['default/0' => true];
    $addedScopeIds = $addedScopeKeys = [];
    // The theme selection of scopes that existed at the start must not change. An
    // active store, added or not, may use only themes that were prepared for the run.
    foreach (['store_website' => 'websites', 'store' => 'stores'] as $table => $scope) {
        $rows = $before['scopes'][$table];
        if (array_intersect_key($after['scopes'][$table] ?? [], $rows) !== $rows) return false;
        foreach ($rows as $id => $unused) $startScopes["$scope/$id"] = true;

        $knownCodes = array_map('strtolower', array_merge(
            array_values($start['scopes'][$scope] ?? []),
            array_keys($start['scopeCodes'][$scope] ?? []),
        ));
        foreach (array_diff_key($now['scopes'][$scope] ?? [], $rows) as $id => $code) {
            $code = strtolower($code);
            if (in_array($code, $knownCodes, true)) continue;
            $addedScopeIds["$scope/$id"] = true;
            $addedScopeKeys["$scope/$code"] = true;
            // Magento also indexes scoped values by the numeric ID. Keep any
            // alias that already identified a scope when collection started.
            if (!in_array((string) $id, $knownCodes, true)) $addedScopeKeys["$scope/$id"] = true;
        }
    }
    foreach ($before['theme'] + $after['theme'] as $scope => $unused) {
        if (isset($startScopes[$scope]) && ($before['theme'][$scope] ?? null) !== ($after['theme'][$scope] ?? null)) return false;
    }
    return $before['deployment'] === $after['deployment'] && !array_diff($after['themes'], $before['themes'])
        && array_diff_key($before['values'], $addedScopeIds) === array_diff_key($after['values'], $addedScopeIds)
        && xmlManifestWithoutAddedScopes($start, $addedScopeKeys) === xmlManifestWithoutAddedScopes($now, $addedScopeKeys);
}

function xmlManifestWithoutAddedScopes(array $manifest, array $addedScopeKeys): array
{
    unset($manifest['id'], $manifest['configuration'], $manifest['scopes'], $manifest['scopeCodes'], $manifest['storeWebsites']);
    $keep = static function (string $key) use ($addedScopeKeys): bool {
        [$type, $code] = explode('/', $key, 3);
        return !isset($addedScopeKeys[$type . '/' . strtolower($code)]);
    };
    foreach (['origins', 'valueHashes'] as $field) {
        $manifest[$field] = array_filter($manifest[$field], $keep, ARRAY_FILTER_USE_KEY);
    }
    // A declaration can become effective solely because an added scope uses it.
    foreach ($manifest['files'] as &$file) foreach ($file['declarations'] as &$item) {
        if ($item['family'] === 'config') unset($item['effective']);
    }
    return $manifest;
}

function prepareXmlManifests($om, array $run): array
{
    $files = []; $ids = []; $providers = [];
    $registrar = $om->get(\Magento\Framework\Component\ComponentRegistrar::class);
    $themeAreas = Xml::registeredThemeAreas($registrar->getPaths(\Magento\Framework\Component\ComponentRegistrar::THEME), BP);
    foreach ($run['sources'] as $source => $hash) {
        if (!str_ends_with($source, '.xml') || preg_match('~/(Test|Setup|node_modules|tailwind)/~', $source)) continue;
        $path = substr($source, 4);
        $bytes = file_get_contents('/source/' . $path);
        if (hash('sha256', $bytes) !== $hash) throw new RuntimeException('XML source changed after preparation');
        $layoutProvider = LayoutManifest::provider($path, $themeAreas);
        $inventory = FamilyEvidence::inventory($path, $bytes, $themeAreas);
        $family = $inventory['family'] ?? match (true) {
            (bool) preg_match('~/etc/config\.xml$~', $path) => 'config',
            (bool) preg_match('~/etc/adminhtml/system\.xml$~', $path) => 'system',
            (bool) preg_match('~/etc/(?:[^/]+/)?events\.xml$~', $path) => 'events',
            (bool) preg_match('~/etc/(?:[^/]+/)?di\.xml$~', $path) => 'plugins',
            $layoutProvider !== null => 'layout',
            default => null,
        };
        $declarations = $inventory['declarations'] ?? match ($family) {
            'layout' => LayoutManifest::declarations($path, $bytes, $layoutProvider),
            null => [],
            default => Xml::declarations($path, $bytes, $family),
        };
        if ($family === 'plugins') foreach (['preferences', 'virtual-types', 'arguments', 'lifecycles'] as $diFamily) {
            $declarations = array_merge($declarations, Xml::declarations($path, $bytes, $diFamily));
        }
        $files[$path] = ['path' => $path, 'sourceHash' => $hash, 'family' => $family,
            ...($family === 'layout' ? ['layoutProvider' => $layoutProvider] : []),
            'reason' => $declarations ? null : 'Unsupported XML family, location or schema', 'declarations' => $declarations];
        if ($family === 'config') foreach ($declarations as $item) $ids[$item['id']] = true;
    }
    // Clone the installed reader, changing only its input resolver. Its actual
    // DOM merge, converter and scope-priority scheme remain authoritative.
    $reader = clone $om->get(\Magento\Framework\App\Config\Initial\Reader::class);
    $property = new ReflectionProperty($reader, '_fileResolver');
    $originalResolver = $property->getValue($reader);
    $sources = []; $known = [];
    $filename = (new ReflectionProperty($reader, '_fileName'))->getValue($reader);
    foreach ((new ReflectionProperty($reader, '_scopePriorityScheme'))->getValue($reader) as $scope) {
        foreach ($originalResolver->get($filename, $scope) as $file => $source) $sources[$file] = $source;
    }
    foreach ($files as $path => $file) foreach ($file['declarations'] as $item) $known[BP . '/' . $path][$item['node']] = $item['id'];
    $substitution = Xml::symbolicSources($sources, $known);
    foreach ($files as &$file) if ($file['family'] === 'config') foreach ($file['declarations'] as &$item) {
        if (isset($substitution['unmeasured'][$item['node']])) {
            $item['supported'] = false; $item['reason'] = $substitution['unmeasured'][$item['node']];
            unset($ids[$item['id']]);
        }
    }
    unset($file, $item);
    $resolver = new class($originalResolver, $sources, $substitution['sources']) implements \Magento\Framework\Config\FileResolverInterface {
        public array $providers = [];
        public function __construct(private $resolver, private array $originals, private array $symbolic) {}
        public function get($filename, $scope = null)
        {
            $result = [];
            foreach ($this->resolver->get($filename, $scope) as $file => $source) {
                $this->providers[$file] = hash('sha256', $source);
                if (($this->originals[$file] ?? null) !== $source) throw new RuntimeException('XML providers changed during provenance preparation');
                $result[$file] = $this->symbolic[$file];
            }
            return $result;
        }
    };
    $property->setValue($reader, $resolver);
    $symbolic = $reader->read()['data'];
    $providers = $resolver->providers;
    // Follow the installed aggregate's ordered source list. Every non-modular
    // provider masks XML ownership, including custom/equal-valued overrides.
    $aggregate = $om->get('systemConfigSourceAggregated');
    $sourceProperty = new ReflectionProperty(\Magento\Framework\App\Config\ConfigSourceAggregated::class, 'sources');
    $aggregateSources = $sourceProperty->getValue($aggregate);
    $modular = $symbolic; $symbolic = [];
    foreach ($aggregateSources as $entry) {
        $source = $entry['source'];
        $class = get_class($source);
        $isModular = in_array($class, [\Magento\Config\App\Config\Source\ModularConfigSource::class,
            \Magento\Config\App\Config\Source\ModularConfigSource::class . '\\Interceptor'], true);
        if ($isModular && $om->get(\Magento\Framework\Interception\PluginListInterface::class)->getNext(\Magento\Config\App\Config\Source\ModularConfigSource::class, 'get')) $isModular = false;
        $data = $isModular ? $modular : Xml::maskConfiguration($source->get() ?? []);
        $symbolic = array_replace_recursive($symbolic, $data);
    }
    // Use the platform preprocessor and fallback for scope inheritance, including
    // case/code aliases and environment overrides; retain only known origin IDs.
    $symbolic = $om->get(\Magento\Framework\App\Config\PreProcessorComposite::class)->process($symbolic);
    // Keep each scope's direct configuration for shape masks and future scopes.
    $scopedConfiguration = $symbolic;
    $symbolic = $om->get(\Magento\Store\Model\Config\Processor\Fallback::class)->process($symbolic);
    $origins = [];
    foreach (Xml::leaves($symbolic) as $key => $id) {
        if (!Xml::transformedThemePath($key) && is_string($id) && isset($ids[$id])) $origins[$key] = $id;
    }
    ksort($origins);

    // Compare observed cached values against a fresh read through the platform's
    // own processors. A stale cache cannot credit a newly edited XML declaration.
    $fresh = $om->get(\Magento\Config\App\Config\Type\System\Reader::class)->read();
    $fresh = $om->get('systemConfigPostProcessorComposite')->process($fresh);
    $freshLeaves = Xml::leaves($fresh);
    $valueHashes = [];
    foreach ($origins as $key => $id) {
        $valueHashes[$key] = hash('sha256', json_encode($freshLeaves[$key] ?? null, JSON_THROW_ON_ERROR));
    }
    // Values the database or env.php supplied: a test that removes such an
    // override during collection can expose an XML declaration.
    $externalValueHashes = [];
    $tracked = Xml::configurationPaths($files);
    foreach (array_diff_key($freshLeaves, $origins) as $key => $value) {
        $leaf = preg_replace('~^(?:default|(?:websites|stores)/[^/]+)/~', '', $key);
        if (!empty($tracked[$leaf])) $externalValueHashes[$key] = hash('sha256', json_encode($value, JSON_THROW_ON_ERROR));
    }

    $fields = []; $activeSystem = [];
    foreach (['global', 'adminhtml'] as $scope) foreach ($originalResolver->get('system.xml', $scope) as $file => $source) {
        $providers[$file] = hash('sha256', $source);
        $path = str_starts_with($file, BP . '/') ? substr($file, strlen(BP) + 1) : $file;
        $activeSystem[$path] = true;
        foreach (Xml::declarations($path, $source, 'system') as $item) $fields[$item['path']][] = $item['id'];
    }
    $structure = $om->get(\Magento\Config\Model\Config\Structure\Reader::class)->read('adminhtml');
    $fieldHashes = [];
    $effectiveIds = array_fill_keys(array_values($origins), true);
    foreach ($files as $path => &$file) foreach ($file['declarations'] as &$item) {
        if ($file['family'] === 'layout' || isset($item['effects'])) continue;
        if ($file['family'] === 'config' && !isset($providers[BP . '/' . $path])) {
            $item['supported'] = false; $item['reason'] = 'Not consumed by the installed initial configuration reader';
        }
        if ($file['family'] === 'system') {
            if (!isset($activeSystem[$path]) || count($fields[$item['path']] ?? []) !== 1) {
                $item['supported'] = false; $item['reason'] = 'Inactive or multiply contributed field: precise metadata provenance is unmeasured';
            } else {
                $node = (new DOMXPath(Xml::document(file_get_contents('/source/' . $path))))->query($item['node'])->item(0);
                if ($node->hasAttribute('extends') || $node->ownerDocument->getElementsByTagName('include')->length) {
                    $item['supported'] = false; $item['reason'] = 'Inherited or included field metadata is unmeasured';
                }
                foreach (['frontend_model', 'include'] as $tag) if ($node->getElementsByTagName($tag)->length) {
                    $item['supported'] = false; $item['reason'] = 'Custom field rendering is not measured by this adapter';
                }
            }
        }
        if ($file['family'] === 'system' && $item['supported']) {
            $parts = explode('/', $item['path']);
            $data = $structure['config']['system']['sections'][array_shift($parts)] ?? [];
            foreach ($parts as $part) $data = $data['children'][$part] ?? [];
            if ($data) $fieldHashes[$item['path']] = hash('sha256', Xml::canonical($data));
            else { $item['supported'] = false; $item['reason'] = 'Field missing from the fresh platform structure'; }
        }
        $item['effective'] = $file['family'] === 'system' ? $item['supported'] : isset($effectiveIds[$item['id']]);
    }
    unset($file, $item);
    $areas = Xml::enabledAreas($om->get(\Magento\Framework\App\AreaList::class)->getCodes());
    [$observers, $eventProviders] = ObserverManifest::prepare($om, $files, $areas);
    $providers += $eventProviders;
    $scopes = ['default' => ['' => '']];
    $stores = $om->get(\Magento\Store\Model\StoreManagerInterface::class);
    // The frontend themes of active stores, which theme-scope.php prepared for the run.
    $design = $om->get(\Magento\Framework\View\DesignInterface::class);
    $themes = [];
    foreach ($stores->getStores() as $store) {
        if ($store->getIsActive()) $themes[(string) $design->getConfigurationDesignTheme('frontend', ['store' => $store])] = true;
    }
    ksort($themes);
    foreach ($stores->getWebsites(true) as $website) $scopes['websites'][(string) $website->getId()] = $website->getCode();
    $storeWebsites = [];
    foreach ($stores->getStores(true) as $store) {
        $scopes['stores'][(string) $store->getId()] = $store->getCode();
        $storeWebsites[(string) $store->getId()] = (string) $store->getWebsiteId();
    }
    $scopeCodes = [];
    foreach (['websites', 'stores'] as $type) $scopeCodes[$type] = array_fill_keys(array_keys($fresh[$type] ?? []), true);
    [$preferences, $snapshots] = PreferenceManifest::prepare($om, $files, $areas);
    [$plugins, $pluginProviders] = PluginManifest::prepare($om, $files, array_keys($run['sources']), snapshots: $snapshots, areas: $areas);
    $providers += $snapshots[3] ?? [];
    $providers += $pluginProviders;
    [$familyTargets, $familyProviders, $familyContracts] = FamilyEvidence::prepare($om, $files);
    $providers += $familyProviders;
    ksort($providers); ksort($files);
    // Public method shape guards. Unsupported versions fail preparation explicitly.
    foreach ([\Magento\Framework\App\Config::class => ['getValue', 'isSetFlag'],
        \Magento\Backend\App\Config::class => ['getValue', 'isSetFlag'],
        \Magento\Config\App\Config\Type\System::class => ['get'],
        \Magento\Config\Model\Config\Structure\AbstractElement::class => ['getData'],
        \Magento\Config\Block\System\Config\Form\Field::class => ['render']] as $class => $methods) {
        foreach ($methods as $method) if (!(new ReflectionMethod($class, $method))->isPublic()) throw new RuntimeException('Unsupported XML hook method');
    }
    // Run-start snapshot of stored values: a later read that differs from the
    // manifest is a change during collection only if these rows changed.
    $resource = $om->get(\Magento\Framework\App\ResourceConnection::class);
    $stored = [];
    foreach ($resource->getConnection()->fetchAll('SELECT path, scope, scope_id, value FROM '
        . $resource->getTableName('core_config_data') . ' ORDER BY path, scope, scope_id') as $row) {
        $stored[$row['path']][] = ['scope' => $row['scope'], 'scope_id' => $row['scope_id'], 'value' => $row['value']];
    }
    return xmlManifestPayloads(
        [
            'run' => $run['id'],
            'observers' => $observers,
            'plugins' => $plugins,
            'preferences' => $preferences,
            'layoutSources' => LayoutManifest::targets($files),
            'scopes' => $scopes,
            'scopeCodes' => $scopeCodes,
            'storeWebsites' => $storeWebsites,
            'fieldHashes' => $fieldHashes,
            'familyTargets' => $familyTargets,
            'familyContracts' => $familyContracts,
        ],
        [
            'schemaVersion' => 1,
            'files' => array_values($files),
            'origins' => $origins,
            'fields' => array_filter($fields, static fn($items) => count($items) === 1),
            'runtime' => ['php' => PHP_VERSION, 'opentelemetry' => phpversion('opentelemetry')],
            'providers' => $providers,
            'valueHashes' => $valueHashes,
            'configuration' => xmlFingerprintParts($om, $files) + ['themes' => array_keys($themes)],
        ],
        $stored,
        $externalValueHashes,
        $scopedConfiguration
    );
}

function xmlAddedScopeOverrides(array $configuration, array $scopes, array $paths): array
{
    $overrides = [];
    $leaves = array_keys(array_filter($paths));
    foreach (['websites', 'stores'] as $type) {
        $existing = array_fill_keys(array_map('strtolower', $scopes[$type] ?? []), true);
        foreach ($configuration[$type] ?? [] as $code => $values) {
            $code = strtolower((string) $code);
            if (isset($existing[$code])) continue;
            foreach ($leaves as $leaf) {
                $value = $values;
                $parts = explode('/', $leaf);
                $override = true;
                foreach ($parts as $index => $part) {
                    if (!is_array($value)) {
                        // A write under this ancestor can replace the scalar with a subtree.
                        $override = $index === 0 ? true : implode('/', array_slice($parts, 0, $index));
                        break;
                    }
                    if (!array_key_exists($part, $value)) continue 2;
                    $value = $value[$part];
                }
                $overrides[$type][$code][$leaf] = $override;
            }
        }
    }
    return $overrides;
}

// A scalar above a tracked XML leaf can hide it. Rows elsewhere under that
// branch can restore its array shape, so compare the entire branch in that case.
function xmlScalarConfigBranches(array $configuration, array $paths): array
{
    $ancestors = [];
    foreach (array_keys(array_filter($paths)) as $path) {
        while (($separator = strrpos($path, '/')) !== false) {
            $path = substr($path, 0, $separator);
            $ancestors[$path] = true;
        }
    }
    $find = static fn(array $values): array => array_fill_keys(
        array_keys(array_intersect_key(Xml::leaves($values), $ancestors)), true
    );
    $branches = ['default' => $find($configuration['default'] ?? [])];
    foreach (['websites', 'stores'] as $type) {
        foreach ($configuration[$type] ?? [] as $code => $values) {
            $prefix = $type . '/' . strtolower((string) $code);
            $branches[$prefix] = ($branches[$prefix] ?? []) + $find($values);
        }
    }
    return array_filter($branches);
}

function xmlManifestPayloads(array $shared, array $report, array $stored = [], array $externalValueHashes = [], array $scopedConfiguration = []): array
{
    $manifest = $shared + $report;
    $id = hash('sha256', json_encode($manifest, JSON_THROW_ON_ERROR));
    $manifest['id'] = $id;
    $collector = $shared + [
        'id' => $id,
        'paths' => Xml::configurationPaths($report['files']),
        'fields' => [],
        'originScopes' => [],
        'originScopeTypes' => [],
        'valueHashes' => [],
    ];

    $originIds = array_fill_keys(array_values($report['origins']), true);
    foreach ($report['files'] as $file) {
        foreach ($file['declarations'] as $item) {
            if ($item['supported'] && $item['family'] === 'system') {
                $collector['fields'][$item['path']] = [$item['id']];
            }
            if ($item['family'] === 'config' && isset($originIds[$item['id']])) {
                $collector['originScopeTypes'][$item['id']] = $item['declaredScope']['type'];
            }
        }
    }
    $collector['scalarBranches'] = xmlScalarConfigBranches($scopedConfiguration, $collector['paths']);
    $comparisonPaths = array_replace($collector['paths'], ...array_values($collector['scalarBranches']));
    // An ancestor or descendant row can hide a leaf from the fresh values.
    $rowsByPath = [];
    $collector['maskedLeaves'] = [];
    foreach ($stored as $path => $rows) {
        foreach (Xml::storedRowLeaves($comparisonPaths, (string) $path) as $leaf) {
            foreach ($rows as $row) {
                $rowsByPath[$leaf][] = ['path' => $path] + $row;
                if ($leaf !== $path && !empty($collector['paths'][$leaf])) {
                    $collector['maskedLeaves'][$leaf][$row['scope'] . '/' . $row['scope_id']] = true;
                }
            }
        }
    }
    $collector['storedValues'] = array_map([Xml::class, 'storedValues'], $rowsByPath);
    $collector['addedScopeOverrides'] = xmlAddedScopeOverrides($scopedConfiguration, $shared['scopes'] ?? [], $collector['paths']);
    $scopeAndLeaf = static function (string $key): array {
        [$scope, $leaf] = explode('/', $key, 2);
        if ($scope !== 'default') {
            [$code, $leaf] = explode('/', $leaf, 2);
            $scope .= '/' . $code;
        }
        return [$scope, $leaf];
    };
    foreach ($report['origins'] as $key => $originId) {
        [$scope, $leaf] = $scopeAndLeaf($key);
        $collector['originScopes'][$scope][$leaf] = $originId;
        $collector['valueHashes'][$scope][$leaf] = $report['valueHashes'][$key];
    }
    $collector['externalValueHashes'] = [];
    foreach ($externalValueHashes as $key => $hash) {
        [$scope, $leaf] = $scopeAndLeaf($key);
        if (!empty($collector['paths'][$leaf])) $collector['externalValueHashes'][$scope][$leaf] = $hash;
    }

    return [$manifest, $collector];
}

if (realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    require '/var/www/html/app/bootstrap.php';
    $om = \Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
    $run = json_decode(file_get_contents('/coverage/run.json'), true, flags: JSON_THROW_ON_ERROR);
    [$manifest, $collector] = prepareXmlManifests($om, $run);
    if (($argv[1] ?? '') === 'check') {
        $previous = json_decode(file_get_contents('/coverage/xml-manifest.json'), true, flags: JSON_THROW_ON_ERROR);
        if (!xmlManifestUnchanged($previous, $manifest)) throw new RuntimeException('XML configuration, scope or provenance changed during collection');
    } else {
        file_put_contents('/coverage/xml-manifest.json', json_encode($manifest, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR));
        file_put_contents('/coverage/xml-collector.json', json_encode($collector, JSON_THROW_ON_ERROR));
    }
}
