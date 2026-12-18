<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

namespace Magento\Cron\Model\Schedule;

use MageLens\XmlCoverage\{CronRuntime, Recorder};
use Magento\Cron\Model\{Config, Schedule};
use Magento\Cron\Observer\ProcessCronQueueObserver as Observer;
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
foreach (['configured', 'control', 'replaced'] as $code) {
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
$data->merge(['default' => ['replaced' => ['config_path' => 'vendor/module/missing']]]);
$config = new Config($data);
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
$config->getJobs();
(new ReflectionMethod($observer, 'generateSchedules'))->invoke($observer, 'default');
$skipped = $evidence();

$exists = [];
foreach (array_keys($jobs) as $code) foreach ([0, 60] as $offset) {
    $exists[$code . '/' . date('Y-m-d H:i:00', $clock->gmtTimestamp() + $offset)] = true;
}
(new ReflectionMethod($observer, '_generateJobs'))->invoke($observer, $config->getJobs()['default'], $exists, 'default');
if (Interceptor::$results !== ['configured' => [false, false], 'control' => [true, true]]) {
    throw new RuntimeException('Unexpected native trySchedule results');
}
$expected = ['replaced' => ['displaced' => 1]];
if ($skipped !== $expected || $evidence() !== ['configured' => ['displaced' => 2], 'control' => ['observed' => 2]] + $expected) {
    throw new RuntimeException('Wrong schedule evidence before and after generation ' . json_encode([$skipped, $evidence()]));
}
echo "Verified intercepted cron expression reads and displacement before generation.\n";
