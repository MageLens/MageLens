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
        public function getTableName(string $table): string { return 'prefix_' . $table; }
        public function getConnection(): self { return $this; }
        public function fetchOne(string $sql, array $bind): int|false {
            [$path, $scope, $id] = $bind;
            return self::$configRows["$scope/$id/$path"] ?? false;
        }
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
    interface ConfigSourceInterface { public function get($path = ''); }
    class ConfigSourceAggregated implements ConfigSourceInterface {
        public function __construct(private array $sources) {}
        public function get($path = '') {
            $data = [];
            foreach ($this->sources as $item) $data = array_replace_recursive($data, $item['source']->get($path));
            return $data;
        }
    }
    class PreProcessorComposite {
        public function __construct(private array $processors) {}
        public function process(array $data): array {
            foreach ($this->processors as $processor) $data = $processor->process($data);
            return $data;
        }
    }
    class PostProcessorComposite {
        public function __construct(private array $processors = []) {}
        public function process(array $data): array {
            foreach ($this->processors as $processor) $data = $processor->process($data);
            return $data;
        }
    }
    class MetadataConfigTypeProcessor {
        public function __construct(private array $_metadata, private string $value) {}
        public function process(array $data): array {
            $data['default']['journal']['title'] = $this->value;
            return $data;
        }
    }
    class InitialConfigSource implements ConfigSourceInterface {
        public static array $overrides = [];
        public function __construct(private string $configType) {}
        public function get($path = ''): array { return self::$overrides[$this->configType] ?? []; }
    }
}
namespace Magento\Framework\App\Config\PostProcessorComposite {
    class Proxy extends \Magento\Framework\App\Config\PostProcessorComposite {
        public function __construct(private \Magento\Framework\App\Config\PostProcessorComposite $subject) {}
        public function process(array $data): array { return $this->subject->process($data); }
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
        public static bool $foldCase = false;
        public function load(string $key): string|false { return self::$entries[self::$foldCase ? strtoupper($key) : $key] ?? false; }
    }
    class TagScope extends Bare {
        public function save(string $value, string $key, array $tags = []): bool {
            self::$entries[self::$foldCase ? strtoupper($key) : $key] = $value;
            return true;
        }
    }
}
namespace Magento\Framework\App\Cache\Type {
    class Config extends \Magento\Framework\Cache\Frontend\Decorator\TagScope {}
}
namespace Magento\Framework\Config {
    interface FileResolverInterface { public function get($file, $scope); }
    class FixtureResolver implements FileResolverInterface {
        public function get($file, $scope): FileIterator { return new FileIterator(['/fixture/config.xml' => '<config/>']); }
    }
    class FileIterator extends \ArrayIterator {
        public function current(): mixed { return parent::current(); }
    }
}
namespace Magento\Framework\App\Config\Initial {
    class Reader {
        public function read(): array {
            foreach ((new \Magento\Framework\Config\FixtureResolver())->get('config.xml', 'global') as $file) {
                if ($file !== '<config/>') throw new \RuntimeException('Unexpected fixture XML');
            }
            return ['default' => ['journal' => ['title' => '1', 'disabled' => '0', 'backend-value' => '1', 'backend-flag' => '1']],
                'stores' => ['reading' => ['journal' => ['title' => '1']], 'UK_English' => ['journal' => ['title' => '1']]]];
        }
    }
}
namespace Magento\Framework\Stdlib {
    class ArrayManager {
        public function set(string $path, array $data, $value): array {
            [$scope, $section, $key] = explode('/', $path);
            $data[$scope][$section][$key] = $value;
            return $data;
        }
        public function remove(string $path, array $data): array {
            [$section, $key] = explode('/', $path);
            unset($data[$section][$key]);
            return $data;
        }
    }
}
namespace Magento\Config\App\Config\Source {
    class ModularConfigSource implements \Magento\Framework\App\Config\ConfigSourceInterface {
        public function get($path = ''): array { return (new \Magento\Framework\App\Config\Initial\Reader())->read(); }
    }
    class RuntimeConfigSource implements \Magento\Framework\App\Config\ConfigSourceInterface {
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
namespace Magento\Theme\Model\Config\Processor\DesignTheme {
    class Proxy {
        public function process(array $data): array { return $data; }
    }
}
namespace Magento\Store\Model\Config {
    class Placeholder {
        public function process(array $data): array {
            if ($data['journal']['title'] === '{{unsecure_base_url}}') $data['journal']['title'] = 'resolved';
            return $data;
        }
    }
}
namespace Magento\Store\Model\Config\Processor {
    class Placeholder {
        public function __construct(private \Magento\Store\Model\Config\Placeholder $configPlaceholder) {}
        public function process(array $data): array {
            $data['default'] = $this->configPlaceholder->process($data['default']);
            return $data;
        }
    }
    class Fallback {
        private function prepareWebsitesConfig(array $default, array $websites): array {
            return ['new_site' => array_replace_recursive($default, $websites['new_site'] ?? [])];
        }
        private function prepareStoresConfig(array $default, array $websites, array $stores): array {
            return ['reading' => array_replace_recursive($default, $stores['reading'] ?? []),
                'UK_English' => array_replace_recursive($default, $stores['UK_English'] ?? []),
                'uk_english' => array_replace_recursive($default, $stores['UK_English'] ?? [])];
        }
        public function process(array $data): array {
            $default = $data['default'];
            $websites = $data['websites'] ?? [];
            return ['default' => $default, 'websites' => $this->prepareWebsitesConfig($default, $websites),
                'stores' => $this->prepareStoresConfig($default, $websites, $data['stores'] ?? [])];
        }
    }
}
namespace Magento\Config\App\Config\Type {
    class System {
        public const CONFIG_TYPE = 'system';
        public const CACHE_TAG = 'config_scopes';
        private ?array $data = null;
        public function __construct(
            private ?\Magento\Framework\App\Cache\Type\Config $cache = null,
            private \Magento\Framework\App\Config\PostProcessorComposite $postProcessor = new \Magento\Framework\App\Config\PostProcessorComposite()
        ) {}
        private function readData(): array {
            return $this->data = $this->postProcessor->process((new System\Reader())->read());
        }
        private function cacheData(array $data): void {
            $payload = '0:3:' . base64_encode(random_bytes(12) . json_encode($data));
            $this->cache->save($payload, 'system_default', [self::CACHE_TAG]);
            $this->cache->save($payload, 'system_websites_new_site', [self::CACHE_TAG]);
            foreach (['UK_English', 'uk_english'] as $alias) {
                $payload = '0:3:' . base64_encode(random_bytes(12) . json_encode($data));
                $this->cache->save($payload, 'system_stores_' . $alias, [self::CACHE_TAG]);
            }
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
        private function loadScopeData(string $id): array {
            if ($this->cache === null) return $this->readData();
            $payload = $this->cache->load($id);
            if ($payload !== false) return json_decode(substr(base64_decode(substr($payload, 4)), 12), true);
            $data = $this->readData();
            $this->cacheData($data);
            return $data;
        }
        public function get($path = '') {
            if ($path === 'default/throws') throw new \LogicException('original exception');
            if ($path === 'websites/new_site/journal/title') {
                $this->data ??= $this->loadScopeData('system_websites_new_site');
                return $this->data['websites']['new_site']['journal']['title'];
            }
            if ($this->cache !== null && preg_match('~^stores/(UK_English|uk_english)/journal/title$~D', $path, $parts)) {
                return $this->loadScopeData('system_stores_' . $parts[1])['stores'][$parts[1]]['journal']['title'];
            }
            $this->data ??= $this->loadDefaultScopeData();
            if ($path !== '') $this->get(''); // Internal cache/audit snapshot, not a consumer read.
            if ($path === 'default/journal/stale') return '0';
            if ($path === '') return $this->data;
            if ($path === 'default/') return ['journal' => ['title' => '1', 'disabled' => '0']];
            if ($path === 'default/journal') return ['title' => '1', 'disabled' => '0'];
            return $this->data['default']['journal'][basename($path)] ?? '1';
        }
    }
}
namespace Magento\Config\App\Config\Type\System {
    class Reader {
        public function read(): array {
            $sources = new \Magento\Framework\App\Config\ConfigSourceAggregated([
                ['source' => new \Magento\Config\App\Config\Source\ModularConfigSource()],
                ['source' => new \Magento\Config\App\Config\Source\RuntimeConfigSource()],
                ['source' => new \Magento\Framework\App\Config\InitialConfigSource('system')],
            ]);
            $pre = new \Magento\Framework\App\Config\PreProcessorComposite([
                new \Magento\Config\Model\Config\Processor\EnvironmentPlaceholder(),
                new \Magento\Theme\Model\Config\Processor\DesignTheme\Proxy(),
            ]);
            return (new \Magento\Store\Model\Config\Processor\Fallback())->process($pre->process($sources->get()));
        }
    }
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
    require_once (require __DIR__ . '/project-root.php') . '/docker/php/xml-ui-origin.php';
    use MageLens\XmlCoverage\{ConfigCache, Recorder, UiOrigin, Xml};
    use function MageLens\Core\PhpCoverage\V1\assertContract as verifyHook;
    require_once '/opt/php-coverage/assert-contract.php';
    new UiOrigin([], null);
    new UiOrigin([], str_repeat('f', 32));
    try {
        new UiOrigin([], str_repeat('f', 32) . "\n");
        throw new LogicException('Invalid UI coverage run accepted');
    } catch (RuntimeException $error) {
        verifyHook($error->getMessage() === 'Invalid UI coverage run', 'Unexpected UI run diagnostic');
    }
    @mkdir('/coverage');
    $manifest = ['run' => 'test', 'id' => 'manifest', 'paths' => ['journal/title' => true, 'journal/disabled' => true],
        'configProviders' => ConfigCache::providerDigest(['/fixture/config.xml' => hash('sha256', '<config/>')]),
        'modularOrigins' => ['default/journal/title' => 'title', 'default/journal/disabled' => 'disabled',
            'stores/reading/journal/title' => 'store-title', 'stores/UK_English/journal/title' => 'mixed-title'],
        'scopes' => ['stores' => ['1' => 'reading']], 'fields' => ['journal/display/title' => ['field']], 'fieldHashes' => ['journal/display/title' => hash('sha256', \MageLens\XmlCoverage\Xml::canonical(['path' => 'journal/display', 'id' => 'title']))]];
    foreach (['backend-value', 'backend-flag', 'replacement', 'stale'] as $leaf) {
        $manifest['paths']['journal/' . $leaf] = true;
        $manifest['modularOrigins']['default/journal/' . $leaf] = $leaf;
    }
    $manifest['paths'] = Xml::configurationPaths([['declarations' => array_map(
        static fn(string $path) => ['family' => 'config', 'supported' => true, 'path' => $path],
        array_keys($manifest['paths'])
    )]]);
    foreach (['UK_English', 'uk_english'] as $code) {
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
    verifyHook((Recorder::finish()['cacheReads'][0]['path'] ?? null) === 'journal/stale', 'A read with incomplete provenance is unmeasured');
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
    $beforeWrite = array_column(Recorder::finish()['events'], null, 'id')['title']['hits'];
    $writer->save('journal/title/', '1');
    $config->getValue('journal/title');
    verifyHook(array_column(Recorder::finish()['events'], null, 'id')['title']['hits'] === $beforeWrite + 1,
        'A write leaves a read from the same XML-backed generation covered');
    $beforeDelete = array_column(Recorder::finish()['events'], null, 'id')['disabled']['hits'];
    $writer->delete('journal/disabled/');
    $config->getValue('journal/disabled');
    verifyHook(array_column(Recorder::finish()['events'], null, 'id')['disabled']['hits'] === $beforeDelete + 1,
        'Deleting a missing row preserves the XML hit');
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
    foreach (['errors', 'events', 'cacheReads'] as $property) {
        (new \ReflectionProperty(Recorder::class, $property))->setValue(null, []);
    }
    $cache = new \Magento\Framework\App\Cache\Type\Config();
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = ['default' => ['journal' => ['title' => '1']]];
    $system = new \Magento\Config\App\Config\Type\System($cache);
    $system->get('default/journal/title'); // Load from the temporary row outside the measured accessor.
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = [];
    foreach ([$system, new \Magento\Config\App\Config\Type\System($cache)] as $cachedSystem) {
        $cached = new \Magento\Framework\App\Config($cachedSystem);
        verifyHook($cached->getValue('journal/title') === '1', 'The native accessor still returns the cached value');
        $data = Recorder::finish();
        verifyHook(!$data['events'] && !isset($data['cacheReads']), 'An equal cached database value has proven external provenance');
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
            verifyHook($record['events'][0]['hits'] === 3 && !isset($record['cacheReads']),
                "An equal cached override from $source cannot earn XML credit");
        }
    }

    $cache::$entries = [];
    $cache::$foldCase = true;
    (new \Magento\Config\App\Config\Type\System($cache))->get('default/journal/title');
    $cached = new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System($cache));
    foreach (['UK_English', 'uk_english'] as $alias) $cached->getValue('journal/title', 'store', $alias);
    $record = Recorder::finish();
    $aliases = array_filter($record['events'], static fn($event) => $event['id'] === 'mixed-title');
    verifyHook(array_column(array_column($aliases, 'requestedScope'), 'code') === ['UK_English', 'uk_english']
        && !isset($record['cacheReads']), 'Both aliases use the proven origin of the case-folded native cache entry');

    $placeholder = new \Magento\Store\Model\Config\Processor\Placeholder(new \Magento\Store\Model\Config\Placeholder());
    $post = new \Magento\Framework\App\Config\PostProcessorComposite\Proxy(
        new \Magento\Framework\App\Config\PostProcessorComposite([$placeholder])
    );
    $cache::$entries = [];
    foreach (['events', 'cacheReads'] as $property) {
        (new \ReflectionProperty(Recorder::class, $property))->setValue(null, []);
    }
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = ['default' => ['journal' => ['title' => '{{unsecure_base_url}}']]];
    $system = new \Magento\Config\App\Config\Type\System($cache, $post);
    $system->get('default/journal/title');
    \Magento\Config\App\Config\Source\RuntimeConfigSource::$rows = [];
    $config = new \Magento\Framework\App\Config(new \Magento\Config\App\Config\Type\System($cache));
    verifyHook($config->getValue('journal/title') === 'resolved', 'The native placeholder replacement is cached');
    verifyHook((Recorder::finish()['cacheReads'][0]['path'] ?? null) === 'journal/title',
        'A changed value cannot retain its preprocessor provenance');
    $config->getValue('journal/disabled');
    verifyHook((Recorder::finish()['events'][0]['id'] ?? null) === 'disabled',
        'An untouched XML leaf keeps its provenance through the native postprocessor proxy');

    foreach (['1', '2'] as $value) {
        $metadata = new \Magento\Framework\App\Config\MetadataConfigTypeProcessor(
            ['journal/title' => ['backendModel' => 'replacement']], $value
        );
        $custom = new class($value) {
            public function __construct(private string $value) {}
            public function process(array $data): array {
                $data['default']['journal']['title'] = $this->value;
                return $data;
            }
        };
        foreach ([$metadata, $custom] as $processor) {
            $cache::$entries = [];
            $post = new \Magento\Framework\App\Config\PostProcessorComposite([$processor]);
            $system = new \Magento\Config\App\Config\Type\System($cache, $post);
            foreach ([$system, new \Magento\Config\App\Config\Type\System($cache)] as $reader) {
                foreach (['events', 'cacheReads'] as $property) {
                    (new \ReflectionProperty(Recorder::class, $property))->setValue(null, []);
                }
                $config = new \Magento\Framework\App\Config($reader);
                verifyHook($config->getValue('journal/title') === $value, 'The accessor returns the postprocessed value');
                $record = Recorder::finish();
                verifyHook(!$record['events'] && ($record['cacheReads'][0]['path'] ?? null) === 'journal/title',
                    'Postprocessor replacements leave the XML declaration unmeasured, including equal values and cache reloads');
                $config->getValue('journal/disabled');
                if ($processor === $metadata) {
                    verifyHook((Recorder::finish()['events'][0]['id'] ?? null) === 'disabled',
                        'A native metadata processor preserves credit for unrelated leaves');
                }
            }
        }
    }

    echo "Native OpenTelemetry callbacks preserve configuration cache provenance, results, flags and exceptions; decorated Admin fields retain strict source validation.\n";
}
