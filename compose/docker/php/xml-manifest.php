<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
require_once __DIR__ . '/coverage-validation.php';
require_once __DIR__ . '/xml-data.php';
require_once __DIR__ . '/xml-config-cache.php';
require_once __DIR__ . '/xml-family-evidence.php';
require_once __DIR__ . '/xml-layout-manifest.php';
require_once __DIR__ . '/xml-observer-manifest.php';
require_once __DIR__ . '/xml-plugin-manifest.php';
require_once __DIR__ . '/xml-preference-manifest.php';
use MageLens\XmlCoverage\{Xml, ConfigCache, FamilyEvidence, LayoutManifest, ObserverManifest, PluginManifest, PreferenceManifest};

// A row is an override even when its value is null or equals the XML default.
// A restore may change config_id, updated_at and retrieval order. Keep only the
// semantic key and a typed value digest, including for ancestor/subtree writes.
function xmlConfigurationRows(array $rows, array $files): array
{
    $paths = Xml::configurationPaths($files);
    $themePaths = Xml::configurationPaths([]);
    $result = ['theme' => [], 'values' => []];
    foreach ($rows as $row) {
        $path = $row['path'];
        if (!Xml::configurationAffects($paths, $path)) continue;
        $group = Xml::configurationAffects($themePaths, $path) ? 'theme' : 'values';
        $scope = $row['scope'] . '/' . $row['scope_id'];
        $key = hash('sha256', $path);
        $digest = hash('sha256', json_encode($row['value'], JSON_THROW_ON_ERROR));
        if ($group === 'theme') {
            $result['theme'][$scope][$key] = $digest;
            continue;
        }
        // Index by affected XML leaf. A parent write can mask several leaves,
        // and a child write can turn a scalar into a subtree.
        foreach ($paths as $leaf => $tracked) {
            if ($tracked && ($path === $leaf || str_starts_with($path, "$leaf/") || str_starts_with($leaf, "$path/"))) {
                $result['values'][$scope][hash('sha256', $leaf)][$key] = $digest;
            }
        }
    }
    foreach ($result['values'] as &$leaves) {
        foreach ($leaves as &$rowsByPath) ksort($rowsByPath);
        unset($rowsByPath);
    }
    unset($leaves);
    foreach ($result as &$scopes) {
        ksort($scopes);
        foreach ($scopes as &$overrides) ksort($overrides);
        unset($overrides);
    }
    return $result;
}

function xmlFingerprintParts($om, array $files): array
{
    $resource = $om->get(\Magento\Framework\App\ResourceConnection::class);
    $db = $resource->getConnection();
    $rows = $db->fetchAll($db->select()->from($resource->getTableName('core_config_data'), ['scope', 'scope_id', 'path', 'value']));
    $scopes = [];
    foreach (['store' => 'store_id', 'store_website' => 'website_id'] as $table => $id) {
        $scopes[$table] = [];
        foreach ($db->fetchAll($db->select()->from($resource->getTableName($table))->order($id)) as $row) {
            $scopes[$table][(string) $row[$id]] = hash('sha256', json_encode($row, JSON_THROW_ON_ERROR));
        }
    }
    // Hash environment overrides without exposing their names or values.
    $environment = array_filter(getenv(), static fn($key) => str_starts_with($key, 'CONFIG__') || str_starts_with($key, 'MAGENTO_DC__'), ARRAY_FILTER_USE_KEY);
    ksort($environment);
    return xmlConfigurationRows($rows, $files) + [
        'deployment' => [
            'modules_config' => hash_file('sha256', BP . '/app/etc/config.php'),
            'environment_config' => hash_file('sha256', BP . '/app/etc/env.php'),
            'dependency_lock' => hash_file('sha256', BP . '/composer.lock'),
            'environment' => hash('sha256', json_encode($environment, JSON_THROW_ON_ERROR)),
        ],
        'scopes' => $scopes,
    ];
}

function xmlFingerprint($om, array $files): string
{
    return hash('sha256', json_encode(xmlFingerprintParts($om, $files), JSON_THROW_ON_ERROR));
}

function xmlManifestUnchanged(array $start, array $now): bool
{
    return xmlManifestDifference($start, $now) === null;
}

// Never echo arbitrary database paths, scope codes or environment keys. Resolve
// path digests against the inventory prepared before the suite.
function xmlDiagnosticPath(array $start, string $digest): string
{
    $paths = Xml::configurationPaths($start['files']) + ['design/theme/theme_id' => true];
    foreach ($paths as $path => $unused) {
        if (hash('sha256', $path) !== $digest) continue;
        if (preg_match('~^[a-zA-Z0-9_/-]{1,160}$~D', $path)
            && !preg_match('/password|passwd|secret|token|key|auth|credential|private/i', $path)) return $path;
    }
    return '[redacted]';
}

function xmlDiagnosticScope(string $scope): string
{
    return preg_match('~^(?:default/0|(?:stores|websites)/[0-9]+)$~D', $scope) ? $scope : '[redacted]';
}

function xmlManifestDifference(array $start, array $now): ?string
{
    $before = $start['configuration']; $after = $now['configuration'];
    if ($before['deployment'] !== $after['deployment']) {
        return coverageDeploymentDifference((array) $before['deployment'], (array) $after['deployment']);
    }
    $startScopes = ['default/0' => true];
    $addedScopeKeys = [];
    // The theme selection of scopes that existed at the start must not change. An
    // active store, added or not, may use only themes that were prepared for the run.
    foreach (['store_website' => 'websites', 'store' => 'stores'] as $table => $scope) {
        $rows = $before['scopes'][$table];
        foreach ($rows as $id => $digest) {
            if (($after['scopes'][$table][$id] ?? null) !== $digest) return 'scope changed ' . xmlDiagnosticScope("$scope/$id");
            $startScopes["$scope/$id"] = true;
        }

        $knownCodes = array_map('strtolower', array_merge(
            array_values($start['scopes'][$scope] ?? []),
            array_keys($start['scopeCodes'][$scope] ?? []),
        ));
        foreach (array_diff_key($now['scopes'][$scope] ?? [], $rows) as $id => $code) {
            $code = strtolower($code);
            if (in_array($code, $knownCodes, true)) continue;
            $addedScopeKeys["$scope/$code"] = true;
            // Magento also indexes scoped values by the numeric ID. Keep any
            // alias that already identified a scope when collection started.
            if (!in_array((string) $id, $knownCodes, true)) $addedScopeKeys["$scope/$id"] = true;
        }
    }
    $old = array_intersect_key($before['theme'], $startScopes);
    $new = array_intersect_key($after['theme'], $startScopes);
    if ($old !== $new) return 'theme selection ' . xmlOverrideDifference($start, $old, $new);
    if (array_diff($after['themes'], $before['themes'])) return 'active theme outside prepared themes';
    // Read attribution comes from the serving cache generation. Only the
    // derived fallback entries for changed rows can differ at finalization.
    $runtime = [];
    foreach ($startScopes as $scope => $_) {
        $old = $before['values'][$scope] ?? [];
        $new = $after['values'][$scope] ?? [];
        if ($old === $new) continue;
        foreach ($old + $new as $leaf => $_) {
            if (($old[$leaf] ?? null) !== ($new[$leaf] ?? null)) $runtime[$scope][$leaf] = true;
        }
    }
    $old = xmlStableManifest($start, $addedScopeKeys, $runtime);
    $new = xmlStableManifest($now, $addedScopeKeys, $runtime);
    return $old === $new ? null : xmlProvenanceDifference($start, $old, $new);
}

function xmlOverrideDifference(array $start, array $before, array $after): string
{
    foreach ($before + $after as $scope => $unused) {
        $old = (array) ($before[$scope] ?? []);
        $new = (array) ($after[$scope] ?? []);
        foreach ($old + $new as $path => $hash) {
            if (($old[$path] ?? null) === ($new[$path] ?? null)) continue;
            $operation = match (true) {
                !isset($old[$path]) => 'added',
                !isset($new[$path]) => 'removed',
                default => 'changed',
            };
            return "$operation " . xmlDiagnosticScope($scope) . ' ' . xmlDiagnosticPath($start, (string) $path);
        }
    }
    return 'inventory changed';
}

function xmlProvenanceDifference(array $start, array $old, array $new): string
{
    foreach (['origins' => 'XML origin', 'valueHashes' => 'effective value'] as $field => $label) {
        foreach ($old[$field] + $new[$field] as $key => $unused) {
            if (($old[$field][$key] ?? null) === ($new[$field][$key] ?? null)) continue;
            [$type, $rest] = explode('/', $key, 2);
            $scope = 'default/0';
            $path = $rest;
            if ($type !== 'default') {
                [$code, $path] = explode('/', $rest, 2);
                $id = array_search($code, $start['scopes'][$type] ?? [], true);
                if ($id === false && isset($start['scopes'][$type][$code])) $id = $code;
                $scope = xmlDiagnosticScope("$type/$id");
            }
            return "$label changed $scope " . xmlDiagnosticPath($start, hash('sha256', $path));
        }
    }
    foreach (['files', 'providers', 'fieldHashes', 'observers', 'plugins', 'preferences', 'runtime', 'run'] as $field) {
        if (($old[$field] ?? null) !== ($new[$field] ?? null)) return "XML manifest changed ($field)";
    }
    return 'XML manifest provenance changed';
}

function xmlStableManifest(array $manifest, array $addedScopeKeys, array $runtime): array
{
    $affected = ['default' => $runtime['default/0'] ?? []];
    foreach (['websites', 'stores'] as $type) {
        foreach ($manifest['scopes'][$type] ?? [] as $id => $code) {
            $leaves = $runtime["$type/$id"] ?? [];
            if ($type === 'stores') {
                $website = $manifest['storeWebsites'][$id] ?? null;
                $leaves += $runtime["websites/$website"] ?? [];
            }
            $affected["$type/$id"] = $affected["$type/" . strtolower($code)] = $leaves;
        }
    }
    unset($manifest['id'], $manifest['configuration'], $manifest['scopes'], $manifest['scopeCodes'], $manifest['storeWebsites']);
    $keep = static function (string $key) use ($addedScopeKeys, $affected): bool {
        [$type, $path] = explode('/', $key, 2);
        $scope = $type;
        if ($type !== 'default') {
            [$code, $path] = explode('/', $path, 2);
            $scope .= '/' . strtolower($code);
            if (isset($addedScopeKeys[$scope])) return false;
        }
        $leaf = hash('sha256', $path);
        return !isset($affected['default'][$leaf]) && !isset($affected[$scope][$leaf]);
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

// Fingerprint inputs before postprocessing. A database base URL can change
// the expansion of a different XML leaf without changing its source.
// ConfigCache checks the postprocessed generation that serves each read.
function xmlConfigurationSnapshot(\Magento\Config\App\Config\Type\System\Reader $reader, array $origins): array
{
    $fresh = $reader->read();
    $leaves = Xml::leaves($fresh);
    $hashes = [];
    foreach ($origins as $key => $id) {
        $hashes[$key] = hash('sha256', json_encode($leaves[$key] ?? null, JSON_THROW_ON_ERROR));
    }
    $codes = [];
    foreach (['websites', 'stores'] as $type) $codes[$type] = array_fill_keys(array_keys($fresh[$type] ?? []), true);
    return [$hashes, $codes];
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
    $configProviders = ConfigCache::providerDigest($providers);
    $modularOrigins = array_filter(Xml::leaves($symbolic), static fn($id, $key) => !Xml::transformedThemePath($key)
        && is_string($id) && isset($ids[$id]), ARRAY_FILTER_USE_BOTH);
    ksort($modularOrigins);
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
    $symbolic = $om->get(\Magento\Store\Model\Config\Processor\Fallback::class)->process($symbolic);
    $origins = [];
    foreach (Xml::leaves($symbolic) as $key => $id) {
        if (!Xml::transformedThemePath($key) && is_string($id) && isset($ids[$id])) $origins[$key] = $id;
    }
    ksort($origins);

    $systemReader = $om->get(\Magento\Config\App\Config\Type\System\Reader::class);
    [$valueHashes, $scopeCodes] = xmlConfigurationSnapshot($systemReader, $origins);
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
            'configProviders' => $configProviders,
            'modularOrigins' => $modularOrigins,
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
        ]
    );
}

function xmlManifestPayloads(array $shared, array $report): array
{
    $manifest = $shared + $report;
    $id = hash('sha256', json_encode($manifest, JSON_THROW_ON_ERROR));
    $manifest['id'] = $id;
    $collector = $shared + ['id' => $id, 'paths' => Xml::configurationPaths($report['files']), 'fields' => []];
    foreach ($report['files'] as $file) {
        foreach ($file['declarations'] as $item) {
            if ($item['supported'] && $item['family'] === 'system') $collector['fields'][$item['path']] = [$item['id']];
        }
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
        $difference = xmlManifestDifference($previous, $manifest);
        coverageValidation($run, 'xml', $difference === null ? null
            : "XML configuration, scope or provenance changed during collection: $difference.");
    } else {
        file_put_contents('/coverage/xml-manifest.json', json_encode($manifest, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR));
        file_put_contents('/coverage/xml-collector.json', json_encode($collector, JSON_THROW_ON_ERROR));
    }
}
