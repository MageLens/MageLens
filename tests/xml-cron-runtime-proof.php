<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

namespace Magento\Cron\Model\Config;

use Magento\Cron\Model\Config;
use Magento\Framework\Interception\{InterceptorInterface, PluginListInterface};

class Interceptor extends Config implements InterceptorInterface
{
    use \Magento\Framework\Interception\Interceptor;

    public function __construct(Data $data, PluginListInterface $plugins)
    {
        parent::__construct($data);
        $this->subjectType = Config::class;
        $this->pluginList = $plugins;
    }

    public function getJobs()
    {
        return $this->___callPlugins('getJobs', [], $this->pluginList->getNext(Config::class, 'getJobs'));
    }
}

namespace Magento\Cron\Model\Schedule;

use MageLens\XmlCoverage\{CronRuntime, Recorder};
use Magento\Cron\Model\{Config, Schedule};
use Magento\Cron\Observer\ProcessCronQueueObserver as Observer;
use Magento\Framework\Interception\{DefinitionInterface, PluginListInterface};
use Magento\Framework\Intl\DateTimeFactory;
use ReflectionClass;
use ReflectionMethod;
use ReflectionProperty;
use RuntimeException;
use function OpenTelemetry\Instrumentation\hook;

// A getData plugin changes the getter result without modifying stored model data.
class Interceptor extends Schedule
{
    public static array $results = [];
    private int $reads = 0;

    public function __call($method, $args)
    {
        return parent::__call($method, $args);
    }

    public function getData($key = '', $index = null)
    {
        $value = parent::getData($key, $index);
        if ($key !== 'cron_expr_arr' || parent::getData('job_code') !== 'configured') return $value;
        // A nested evaluation sees the original. Only the outer call made by
        // saveSchedule consumes the replacement.
        if (++$this->reads > 1) return $value;
        if (!parent::trySchedule()) throw new RuntimeException('Nested schedule did not match');
        return ['0', '0', '31', '2', '*'];
    }

    public function trySchedule()
    {
        $result = parent::trySchedule();
        self::$results[$this->getJobCode()][] = $result;
        return $result;
    }
}

require_once $hooks . '/xml-recorder.php';
$jobs = [];
$targets = [];
foreach (['configured', 'control', 'filtered', 'filtered_original', 'plugin', 'replaced'] as $code) {
    $jobs[$code] = ['name' => $code] + $nativeJobs[0]['default']['configured'];
    $targets[$code]['schedule'] = ['id' => $code, 'kind' => 'config_path', 'value' => $jobs[$code]['config_path']];
}
$runtime = new CronRuntime(['jobs' => ['default' => $targets]]);
foreach ($runtime->hooks() as [$class, $method, $pre, $post]) {
    if (!hook($class, $method, $pre, $post)) throw new RuntimeException("Cannot hook $class::$method");
}
(new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, [
    'familyContracts' => array_fill_keys(array_keys($targets), ['cron-schedule-evaluated']),
]);

// Start with the inventory proof's verified reader result and exercise the native
// merge, interval guard, generation loop and schedule model without a database.
$data = (new ReflectionClass(Config\Data::class))->newInstanceWithoutConstructor();
$data->merge(['default' => $jobs]);
$origins = (new ReflectionProperty($runtime, 'origins'))->getValue($runtime);
$origins[$data] = ['fresh' => true, 'displaced' => []];
$data->merge(['default' => [
    'filtered' => ['config_path' => 'vendor/module/missing'],
    'filtered_original' => ['schedule' => '0 0 31 2 *'],
    'replaced' => ['config_path' => 'vendor/module/missing'],
]]);
$plugin = new class {
    public function afterGetJobs(Config $subject, array $jobs): array
    {
        // Filtering must preserve a known path override without turning a
        // fallback-only override into displacement.
        unset($jobs['default']['filtered'], $jobs['default']['filtered_original']);
        $jobs['default']['plugin']['config_path'] = 'vendor/module/missing';
        $jobs['default']['control']['schedule'] = '0 0 31 2 *';
        return $jobs;
    }
};
$config = new Config\Interceptor($data, new class($plugin) implements PluginListInterface {
    public function __construct(private object $plugin) {}
    public function getNext($type, $method, $code = null) { return [DefinitionInterface::LISTENER_AFTER => ['replace']]; }
    public function getPlugin($type, $code) { return $this->plugin; }
});
$clock = new class {
    public function gmtTimestamp() { return 1700000000; }
    public function load($key) { return $this->gmtTimestamp(); }
};
$scope = new class {
    public function getValue($key, $scope)
    {
        return match ($key) {
            'system/cron/default/schedule_generate_every' => 5,
            'system/cron/default/schedule_ahead_for' => 2,
            'vendor/module/cron_expression' => '* * * * *',
            'vendor/module/missing' => null,
        };
    }
};
$factory = new class {
    public function create()
    {
        $schedule = (new ReflectionClass(Interceptor::class))->newInstanceWithoutConstructor();
        (new ReflectionProperty(Schedule::class, 'timezoneConverter'))->setValue($schedule, new class {
            public function getConfigTimezone() { return 'UTC'; }
        });
        (new ReflectionProperty(Schedule::class, 'dateTimeFactory'))->setValue($schedule, new DateTimeFactory());
        return $schedule;
    }
};
$observer = (new ReflectionClass(Observer::class))->newInstanceWithoutConstructor();
foreach (['_config' => $config, '_scopeConfig' => $scope, 'dateTime' => $clock, '_cache' => $clock,
    '_scheduleFactory' => $factory] as $property => $value) {
    (new ReflectionProperty($observer, $property))->setValue($observer, $value);
}
$evidence = static function () {
    $events = (new ReflectionProperty(Recorder::class, 'events'))->getValue();
    $counts = [];
    foreach ($events as $event) $counts[$event['id']][$event['outcome']] = $event['hits'];
    ksort($counts);
    return $counts;
};
$effective = $config->getJobs();
if (array_keys($effective['default']) !== ['configured', 'control', 'plugin', 'replaced']) {
    throw new RuntimeException('Unexpected job list after filtering');
}
$latest = (new ReflectionProperty($runtime, 'latest'))->getValue($runtime);
if ($latest[$config] !== $effective) {
    throw new RuntimeException('MageRun selection retained jobs removed by the plugin');
}
(new ReflectionMethod($observer, 'generateSchedules'))->invoke($observer, 'default');
$expected = [
    'filtered' => ['displaced' => 1],
    'plugin' => ['displaced' => 1],
    'replaced' => ['displaced' => 1],
];
if ($evidence() !== $expected) {
    throw new RuntimeException('Missing merged or plugin displacement during the interval guard ' . json_encode($evidence()));
}

$exists = [];
foreach (array_keys($jobs) as $code) foreach ([0, 60] as $offset) {
    $exists[$code . '/' . date('Y-m-d H:i:00', $clock->gmtTimestamp() + $offset)] = true;
}
(new ReflectionMethod($observer, '_generateJobs'))->invoke($observer, $config->getJobs()['default'], $exists, 'default');
if (Interceptor::$results !== ['configured' => [false, false], 'control' => [true, true]]) {
    throw new RuntimeException('Unexpected native trySchedule results');
}
if ($evidence() !== ['configured' => ['displaced' => 2], 'control' => ['observed' => 2]] + $expected) {
    throw new RuntimeException('Wrong schedule evidence after generation ' . json_encode($evidence()));
}
echo "Verified intercepted cron getters and pre-generation displacement by merges and afterGetJobs plugins.\n";
