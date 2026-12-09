<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace Magento\Framework\App {
    class ObjectManager {
        public static function getInstance(): self { return new self(); }
        public function get(string $class): object { return new $class(); }
    }
    class ResourceConnection {
        public static array $configRows = [];
        public static array $storedRows = [];
        public function getTableName(string $table): string { return 'prefix_' . $table; }
        public function getConnection(): self { return $this; }
        public function fetchOne(string $sql, array $bind): int|false {
            [$path, $scope, $id] = $bind;
            return self::$configRows["$scope/$id/$path"] ?? false;
        }
        public function fetchAll(string $sql, array $bind): array { return self::$storedRows; }
        public function fetchRow(string $sql, array $bind): array {
            if (str_contains($sql, 'prefix_store_website') && $bind === ['new_site']) return ['scope_id' => '9', 'code' => 'new_site'];
            return [];
        }
    }
    class Config {
        public function __construct(private $system = new \Magento\Config\App\Config\Type\System) {}
        public function get($type, $path) { return $this->system->get($path); }
        public function getValue($path = null, $scope = 'default', $code = null) {
            $scope = ['store' => 'stores', 'website' => 'websites'][$scope] ?? $scope;
            if (is_object($code)) $code = $code->getCode();
            if (is_numeric($code)) $code = [1 => 'reading', 2 => 'UK_English'][$code];
            return $this->get('system', $scope . ($scope === 'default' ? '' : '/' . $code) . '/' . $path);
        }
        public function isSetFlag($path, $scope = 'default', $code = null) { return !!$this->getValue($path, $scope, $code); }
    }
}
namespace Magento\Framework\App\Config {
    class Interceptor extends \Magento\Framework\App\Config {
        public function getValue($path = null, $scope = 'default', $code = null) { parent::getValue($path, $scope, $code); return '0'; }
    }
    class InitialConfigSource {
        public static array $overrides = [];
        public function __construct(private string $configType) {}
        public function get($path = ''): array { return self::$overrides[$this->configType] ?? []; }
    }
}
namespace Magento\Framework\App\Config\Storage {
    class Writer {
        public function save($path, $value, $scope = 'default', $scopeId = 0) {
            if ($value === null) throw new \LogicException('write failed');
        }
        public function delete($path, $scope = 'default', $scopeId = 0) {
            $path = rtrim($path, '/');
            unset(\Magento\Framework\App\ResourceConnection::$configRows["$scope/$scopeId/$path"]);
        }
    }
}
namespace Magento\Framework\Cache\Frontend\Decorator {
    class Bare {
        public static array $entries = [];
        public function load(string $key): string|false { return self::$entries[$key] ?? false; }
    }
    class TagScope extends Bare {
        public function save(string $value, string $key, array $tags = []): bool {
            self::$entries[$key] = $value;
            return true;
        }
    }
}
namespace Magento\Framework\App\Cache\Type {
    class Config extends \Magento\Framework\Cache\Frontend\Decorator\TagScope {}
}
namespace Magento\Config\App\Config\Source {
    class RuntimeConfigSource {
        public static array $rows = [];
        public function get($path = ''): array { return self::$rows; }
    }
}
namespace Magento\Config\Model\Placeholder {
    class Environment {
        public function restore(string $name): string { return strtolower(str_replace('__', '/', substr($name, 8))); }
    }
}
namespace Magento\Config\Model\Config\Processor {
    class EnvironmentPlaceholder {
        public function process(array $data): array {
            $name = 'CONFIG__DEFAULT__JOURNAL__TITLE';
            if (isset($_ENV[$name])) {
                [$scope, $section, $key] = explode('/', (new \Magento\Config\Model\Placeholder\Environment())->restore($name));
                $data[$scope][$section][$key] = $_ENV[$name];
            }
            return $data;
        }
    }
}
namespace Magento\Config\App\Config\Type {
    class System {
        public const CONFIG_TYPE = 'system';
        public const CACHE_TAG = 'config_scopes';
        private ?array $data = null;
        public function __construct(private ?\Magento\Framework\App\Cache\Type\Config $cache = null) {}
        private function readData(): array {
            $database = (new \Magento\Config\App\Config\Source\RuntimeConfigSource)->get();
            $initial = (new \Magento\Framework\App\Config\InitialConfigSource('system'))->get();
            (new \Magento\Framework\App\Config\InitialConfigSource('scopes'))->get();
            $data = array_replace_recursive(['default' => ['journal' => ['title' => '1', 'disabled' => '0']]], $database, $initial);
            $data = (new \Magento\Config\Model\Config\Processor\EnvironmentPlaceholder())->process($data);
            $data['websites']['new_site'] = array_replace_recursive($data['default'], $data['websites']['new_site'] ?? []);
            return $this->data = $data;
        }
        private function cacheData(array $data): void {
            $payload = '0:3:' . base64_encode(random_bytes(12) . json_encode($data));
            $this->cache->save($payload, 'system_default', [self::CACHE_TAG]);
            $this->cache->save($payload, 'system_websites_new_site', [self::CACHE_TAG]);
        }
        private function prepareDataForCache(array $data): array {
            $payload = '0:3:' . base64_encode(random_bytes(12) . json_encode($data));
            return [[$payload, 'system_default', [self::CACHE_TAG]]];
        }
        private function cachePreparedData(array $entries): void {
            foreach ($entries as $entry) $this->cache->save(...$entry);
        }
        public function cleanAndWarmDefaultScopeData(callable $cleaner): void {
            $entries = $this->prepareDataForCache($this->readData());
            $cleaner();
            $this->readData();
            $this->cachePreparedData($entries);
        }
        private function loadDefaultScopeData(): array {
            if ($this->cache === null) return $this->readData();
            $payload = $this->cache->load('system_default');
            if ($payload !== false) return json_decode(substr(base64_decode(substr($payload, 4)), 12), true);
            $data = $this->readData();
            $this->cacheData($data);
            return $data;
        }
        private function loadScopeData(): array {
            if ($this->cache === null) return $this->readData();
            $payload = $this->cache->load('system_websites_new_site');
            if ($payload !== false) return json_decode(substr(base64_decode(substr($payload, 4)), 12), true);
            $data = $this->readData();
            $this->cacheData($data);
            return $data;
        }
        public function get($path = '') {
            if ($path === 'default/throws') throw new \LogicException('original exception');
            if ($path === 'websites/new_site/journal/title') {
                $this->data ??= $this->loadScopeData();
                return $this->data['websites']['new_site']['journal']['title'];
            }
            $this->data ??= $this->loadDefaultScopeData();
            if ($path !== '') $this->get(''); // Internal cache/audit snapshot, not a consumer read.
            if ($path === 'default/journal/stale') return '0';
            if ($path === '') return $this->data;
            if ($path === 'default/') return ['journal' => ['title' => '1', 'disabled' => '0']];
            if ($path === 'default/journal') return ['title' => '1', 'disabled' => '0'];
            return str_ends_with($path, '/disabled') ? '0' : '1';
        }
    }
}
namespace Magento\Config\App\Config\Type\System {
    class Interceptor extends \Magento\Config\App\Config\Type\System {
        public function get($path = '') { parent::get($path); return '0'; }
    }
    class Replacement extends \Magento\Config\App\Config\Type\System {
        public function get($path = '') { return '0'; }
    }
}
namespace Magento\Backend\App {
    class Config {
        public function __construct(private \Magento\Framework\App\Config $appConfig) {}
        public function getValue($path) { return $this->appConfig->get('system', 'default/' . $path); }
        public function isSetFlag($path) { return !!$this->appConfig->get('system', 'default/' . $path); }
    }
}
namespace Magento\Config\Block\System\Config\Form {
    class Field { public function render($element) { return '<input>'; } }
}
namespace Magento\Config\Model\Config\Structure {
    abstract class AbstractElement {
        public function __construct(private array $data) {}
        public function getData() { return $this->data; }
    }
}
namespace Magento\Config\Model\Config\Structure\Element {
    class Field extends \Magento\Config\Model\Config\Structure\AbstractElement {}
    // Mirror an interceptor's afterGetData plugin: native getData returns the
    // source array first, then the plugin decorates the caller's copy.
    class DecoratedField extends Field {
        public function getData() { return parent::getData() + ['path_hint' => '<small>Path: journal/title</small>']; }
    }
}
namespace {
    require (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php';
    use MageLens\XmlCoverage\{Recorder, Xml};
    function verifyHook(bool $condition, string $message): void { if (!$condition) throw new \RuntimeException($message); }
    @mkdir('/coverage');
    $manifest = ['run' => 'test', 'id' => 'manifest', 'paths' => ['journal/title' => true, 'journal/disabled' => true],
        'originScopes' => ['default' => ['journal/title' => 'title', 'journal/disabled' => 'disabled'], 'stores/reading' => ['journal/title' => 'store-title']],
        'valueHashes' => ['default' => ['journal/title' => hash('sha256', json_encode('1')), 'journal/disabled' => hash('sha256', json_encode('0'))],
            'stores/reading' => ['journal/title' => hash('sha256', json_encode('1'))]],
        'scopes' => ['stores' => ['1' => 'reading']], 'fields' => ['journal/display/title' => ['field']], 'fieldHashes' => ['journal/display/title' => hash('sha256', \MageLens\XmlCoverage\Xml::canonical(['path' => 'journal/display', 'id' => 'title']))]];
    foreach (['backend-value', 'backend-flag', 'replacement', 'stale'] as $leaf) {
        $manifest['paths']['journal/' . $leaf] = true;
        $manifest['originScopes']['default']['journal/' . $leaf] = $leaf;
        $manifest['valueHashes']['default']['journal/' . $leaf] = hash('sha256', json_encode('1'));
    }
    $manifest['paths'] = Xml::configurationPaths([['declarations' => array_map(
        static fn(string $path) => ['family' => 'config', 'supported' => true, 'path' => $path],
        array_keys($manifest['paths'])
    )]]);
    foreach (['UK_English', 'uk_english'] as $code) {
        $manifest['originScopes']['stores/' . $code] = ['journal/title' => 'mixed-title'];
        $manifest['valueHashes']['stores/' . $code] = ['journal/title' => hash('sha256', json_encode('1'))];
        $manifest['scopeCodes']['stores'][$code] = true;
    }
    $manifest['scopes']['stores'][2] = 'UK_English';
    $manifest['scopes']['websites'][1] = 'base';
    $manifest['storeWebsites'] = [1 => '1', 2 => '1'];
    file_put_contents('/coverage/xml-collector.json', json_encode($manifest, JSON_THROW_ON_ERROR));
    $original = hash_file('sha256', __FILE__);
    $config = new \Magento\Framework\App\Config;
    startXmlHooks('test');
    $backend = new \Magento\Backend\App\Config($config);
    verifyHook($backend->getValue('journal/backend-value') === '1', 'Backend values use the shared system getter');
    verifyHook($backend->isSetFlag('journal/backend-flag') === true, 'Backend flags use the shared system getter');
    $backendOnly = Recorder::finish();
    verifyHook($backendOnly['readHook'] && count($backendOnly['events']) === 2, 'Backend reads establish the heartbeat without any Framework getValue call');
    verifyHook($config->getValue('journal/title') === '1', 'Observer cannot change return values');
    verifyHook($config->isSetFlag('journal/disabled') === false, 'Observer preserves false values');
    $config->getValue('journal/title', 'store', 1);
    $config->getValue('unrelated');
    try { $config->getValue('throws'); throw new \RuntimeException('Exception suppressed'); }
    catch (\LogicException $exception) { verifyHook($exception->getMessage() === 'original exception', 'Original exception preserved'); }
    $decoratedConfig = new \Magento\Framework\App\Config\Interceptor(new \Magento\Config\App\Config\Type\System\Interceptor);
    verifyHook($decoratedConfig->getValue('journal/title') === '0', 'Both getter decorations reach the application unchanged');
    verifyHook($decoratedConfig->isSetFlag('journal/title') === false, 'Flags retain decorated application semantics');
    foreach (['UK_English', 'uk_english'] as $code) verifyHook($config->getValue('journal/title', 'store', $code) === '1', 'Both store code aliases stay valid');
    $replacement = new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System\Replacement);
    verifyHook($replacement->getValue('journal/replacement') === '0', 'A replacement that bypasses the native getter stays unchanged');
    $beforeRendering = Recorder::finish();
    verifyHook(array_column($beforeRendering['events'], null, 'id')['title']['hits'] === 3, 'Decorated reads validate only the native value once per call');
    verifyHook(!in_array('replacement', array_column($beforeRendering['events'], 'id'), true), 'A bypassed native getter cannot invent XML consumption');
    foreach (['backend-value', 'backend-flag'] as $id) verifyHook(in_array($id, array_column($beforeRendering['events'], 'id'), true), 'Backend-only reads must have their own evidence');
    $config->getValue('journal');
    $beforeBulk = Recorder::finish()['events'];
    (new \Magento\Config\App\Config\Type\System)->get('');
    (new \Magento\Config\App\Config\Type\System)->get('default/journal/title');
    $backend->getValue('');
    verifyHook(Recorder::finish()['events'] === $beforeBulk, 'Bulk and direct storage reads outside accessors grant no execution credit');
    verifyHook(array_column(Recorder::finish()['events'], null, 'id')['title']['hits'] === 4, 'Scalar and explicit subtree reads use the same provenance checks');
    $beforeRendering = Recorder::finish();
    $element = new class {
        public function getFieldConfig() { return ['path' => 'journal/display', 'id' => 'title']; }
        public function getScope() { return 'stores'; }
        public function getScopeId() { return 1; }
    };
    $renderer = new \Magento\Config\Block\System\Config\Form\Field;
    $source = new \Magento\Config\Model\Config\Structure\Element\Field(['path' => 'journal/display', 'id' => 'title']);
    $source->getData();
    verifyHook(Recorder::finish()['events'] === $beforeRendering['events'], 'Metadata reads alone do not grant rendering coverage');
    verifyHook($renderer->render($element) === '<input>', 'Renderer result stays unchanged');
    $decorated = new \Magento\Config\Model\Config\Structure\Element\DecoratedField(['path' => 'journal/display', 'id' => 'title']);
    $decoratedElement = new class($decorated->getData()) {
        public function __construct(private array $data) {}
        public function getFieldConfig() { return $this->data; }
        public function getScope() { return 'stores'; }
        public function getScopeId() { return 1; }
    };
    verifyHook(isset($decoratedElement->getFieldConfig()['path_hint']), 'Presentation metadata reaches the renderer unchanged');
    verifyHook($renderer->render($decoratedElement) === '<input>', 'Decorated field result stays unchanged');
    $record = Recorder::finish();
    verifyHook($record['readHook'] === true, 'Real native callback heartbeat');
    verifyHook(count($record['events']) === 8, 'Only selected paths produce evidence');
    verifyHook(array_column($record['events'], null, 'id')['store-title']['requestedScope'] === ['type' => 'stores', 'code' => 'reading'], 'Numeric and singular scope resolved');
    verifyHook($original === hash_file('sha256', __FILE__), 'Hooking cannot rewrite original source');
    verifyHook($record['renderHook'] === true && $record['events'][7]['type'] === 'system-field-render', 'Real native rendering hook');
    verifyHook($record['events'][7]['hits'] === 2, 'Source metadata validates both plain and plugin-decorated rendering');
    $config->getValue('journal/stale');
    try { Recorder::finish(); throw new \LogicException('Stale configuration accepted'); }
    catch (\RuntimeException $exception) { verifyHook(str_contains($exception->getMessage(), 'Cached configuration differs'), 'A stale native value must still fail measurement'); }
    (new \ReflectionProperty(Recorder::class, 'errors'))->setValue(null, []);
    // A decorator cannot hide stale cached source data behind a current-looking
    // form element. The original metadata remains the strict comparison target.
    $stale = new \Magento\Config\Model\Config\Structure\Element\DecoratedField(['path' => 'journal/display', 'id' => 'title', 'label' => 'stale']);
    $stale->getData();
    $renderer->render($element);
    try { Recorder::finish(); throw new \LogicException('Stale source accepted'); }
    catch (\RuntimeException $exception) { verifyHook(str_contains($exception->getMessage(), 'Cached Admin structure differs'), 'Stale source still fails measurement'); }
    (new \ReflectionProperty(Recorder::class, 'errors'))->setValue(null, []);
    (new \ReflectionProperty(Recorder::class, 'fieldSources'))->setValue(null, []);
    $renderer->render($element);
    try { Recorder::finish(); throw new \LogicException('Unobserved metadata accepted'); }
    catch (\RuntimeException $exception) { verifyHook(str_contains($exception->getMessage(), 'not observed'), 'Rendering requires source metadata evidence'); }
    (new \ReflectionProperty(Recorder::class, 'errors'))->setValue(null, []);
    $writer = new \Magento\Framework\App\Config\Storage\Writer();
    $writer->save('journal/runtime_state', '1');
    $writer->delete('journal/runtime_state', 'stores', 1);
    $writer->save('admin/system_admin_design/runtime_state', '1');
    try { $writer->save('journal/title', null); throw new \RuntimeException('Write exception suppressed'); }
    catch (\LogicException $exception) { verifyHook($exception->getMessage() === 'write failed', 'Writer exception preserved'); }
    Recorder::finish();
    // A tracked write marks the path changed for later reads in the request that
    // fall back through the written row (#139). A website row cannot change a default value.
    $writer->save('journal/title/', '1', 'websites', 1);
    $beforeWrite = array_column(Recorder::finish()['events'], null, 'id')['title']['hits'];
    $config->getValue('journal/title');
    $written = Recorder::finish();
    verifyHook(array_column($written['events'], null, 'id')['title']['hits'] === $beforeWrite + 1 && !isset($written['changedValues']),
        'A website write leaves a default read XML evidence');
    $writer->save('journal/title/', '1');
    $config->getValue('journal/title');
    $written = Recorder::finish();
    verifyHook(array_column($written['events'], null, 'id')['title']['hits'] === $beforeWrite + 1
        && $written['changedValues'] === [['path' => 'journal/title', 'scope' => ['type' => 'default', 'code' => '']]],
        'A read after a tracked write is a changed value, not XML evidence');
    $beforeDelete = array_column($written['events'], null, 'id')['disabled']['hits'];
    \Magento\Framework\App\ResourceConnection::$configRows['websites/1/journal/disabled'] = 1;
    $writer->delete('journal/disabled/');
    $config->getValue('journal/disabled');
    $unchanged = Recorder::finish();
    verifyHook(array_column($unchanged['events'], null, 'id')['disabled']['hits'] === $beforeDelete + 1
        && $unchanged['changedValues'] === $written['changedValues'], 'Deleting a missing row preserves the XML hit');
    \Magento\Framework\App\ResourceConnection::$configRows['default/0/journal'] = 2;
    $writer->delete('journal');
    $config->getValue('journal/disabled');
    verifyHook(count(Recorder::finish()['changedValues']) === 2, 'An ancestor write marks its leaves changed');
    foreach (['save', 'delete'] as $method) {
        (new \ReflectionProperty(Recorder::class, 'errors'))->setValue(null, []);
        $path = 'admin/system_admin_design/active_theme';
        if ($method === 'save') $writer->save($path, 'Magento/backend');
        else {
            \Magento\Framework\App\ResourceConnection::$configRows["default/0/$path"] = 3;
            $writer->delete($path);
        }
        try { Recorder::finish(); throw new \LogicException("Admin theme $method accepted"); }
        catch (\RuntimeException $exception) {
            verifyHook(str_contains($exception->getMessage(), 'changed'), 'Mage-OS Admin theme selection is guarded without a measured declaration');
        }
    }
    foreach (['errors', 'events', 'changedValues', 'writtenRows', 'cacheReads'] as $property) {
        (new \ReflectionProperty(Recorder::class, $property))->setValue(null, []);
    }
    (new \ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest + ['storedValues' => []]);
    $cache = new \Magento\Framework\App\Cache\Type\Config();
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = ['default' => ['journal' => ['title' => '1']]];
    $system = new \Magento\Config\App\Config\Type\System($cache);
    $system->get('default/journal/title'); // Load from the temporary row outside the measured accessor.
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = [];
    foreach ([$system, new \Magento\Config\App\Config\Type\System($cache)] as $cachedSystem) {
        $cached = new \Magento\Framework\App\Config($cachedSystem);
        verifyHook($cached->getValue('journal/title') === '1', 'The native accessor still returns the cached value');
        $data = Recorder::finish();
        verifyHook(!$data['events'] && ($data['cacheReads'] ?? []) === [
            ['path' => 'journal/title', 'scope' => ['type' => 'default', 'code' => '']],
        ], 'An equal cached database value must not inherit XML coverage after the row is removed');
    }
    unset($cache::$entries['system_default']);
    foreach ([new \Magento\Config\App\Config\Type\System($cache), new \Magento\Config\App\Config\Type\System($cache)] as $cleanSystem) {
        (new \Magento\Framework\App\Config($cleanSystem))->getValue('journal/title');
    }
    verifyHook(Recorder::finish()['events'][0]['hits'] === 2, 'Native reads and their cache entries retain verified XML credit');
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = ['default' => ['journal' => ['title' => '1']]];
    $cleanSystem->cleanAndWarmDefaultScopeData(static function (): void {
        \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = [];
    });
    (new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System($cache)))->getValue('journal/title');
    verifyHook(Recorder::finish()['events'][0]['hits'] === 2, 'A read during the cache cleaner cannot change the prepared entry provenance');
    $cleanSystem->cleanAndWarmDefaultScopeData(static function (): void {});
    (new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System($cache)))->getValue('journal/title');
    verifyHook(Recorder::finish()['events'][0]['hits'] === 3, 'A prepared XML cache entry retains verified credit');
    $cache->save('0:3:' . base64_encode(random_bytes(12) . json_encode(['default' => ['journal' => ['title' => '1']]])),
        'system_default');
    (new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System($cache)))->getValue('journal/title');
    verifyHook(Recorder::finish()['events'][0]['hits'] === 3, 'A rewritten equal-value cache entry without provenance must not earn credit');

    $read = ['path' => 'journal/title', 'scope' => ['type' => 'default', 'code' => '']];
    $envName = 'CONFIG__DEFAULT__JOURNAL__TITLE';
    foreach (['deployment files', 'environment variables'] as $source) {
        $cache::$entries = [];
        if ($source === 'environment variables') $_ENV[$envName] = '1';
        else \Magento\Framework\App\Config\InitialConfigSource::$overrides = ['system' => ['default' => ['journal' => ['title' => '1']]]];
        $system = new \Magento\Config\App\Config\Type\System($cache);
        $system->get('default/journal/title');
        unset($_ENV[$envName]);
        \Magento\Framework\App\Config\InitialConfigSource::$overrides = [];
        foreach ([$system, new \Magento\Config\App\Config\Type\System($cache)] as $cachedSystem) {
            (new \ReflectionProperty(Recorder::class, 'cacheReads'))->setValue(null, []);
            $cached = new \Magento\Framework\App\Config($cachedSystem);
            verifyHook($cached->getValue('journal/title') === '1', 'A removed deployment override still has its cached value');
            $record = Recorder::finish();
            verifyHook($record['events'][0]['hits'] === 3 && ($record['cacheReads'] ?? []) === [$read],
                "An equal cached override from $source cannot earn XML credit");
        }
    }

    $row = ['path' => 'journal/title', 'scope' => 'default', 'scope_id' => '0', 'value' => '1'];
    $external = $manifest;
    unset($external['originScopes']['default']['journal/title'], $external['valueHashes']['default']['journal/title']);
    $external['storedValues']['journal/title'] = Xml::storedValues([$row]);
    $external['externalValueHashes']['default']['journal/title'] = hash('sha256', json_encode('1'));
    (new \ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $external);
    $added = ['path' => 'journal/title', 'scope' => ['type' => 'websites', 'code' => 'new_site']];
    foreach ([false, true] as $suppliedByDatabase) {
        $cache::$entries = [];
        \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = $suppliedByDatabase ? ['default' => ['journal' => ['title' => '1']]] : [];
        $system = new \Magento\Config\App\Config\Type\System($cache);
        verifyHook($system->get('websites/new_site/journal/title') === '1', 'The native scope caches the initial source');
        \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = ['default' => ['journal' => ['title' => '1']]];
        \Magento\Framework\App\ResourceConnection::$storedRows = [$row];
        foreach ([$system, new \Magento\Config\App\Config\Type\System($cache)] as $cachedSystem) {
            (new \ReflectionProperty(Recorder::class, 'addedScopes'))->setValue(null, []);
            $cached = new \Magento\Framework\App\Config($cachedSystem);
            verifyHook($cached->getValue('journal/title', 'website', 'new_site') === '1', 'The restored parent leaves the cached value unchanged');
            $record = Recorder::finish();
            $expected = $suppliedByDatabase ? $added : $added + ['ambiguousLeaves' => ['journal/title']];
            verifyHook(($record['addedScopes'] ?? []) === [$expected] && !isset($record['changedValues']),
                'An equal cached fallback keeps its XML warning only when the database did not supply it');
        }
    }
    echo "Native OpenTelemetry callbacks preserve configuration cache provenance, results, flags and exceptions; decorated Admin fields retain strict source validation.\n";
}
