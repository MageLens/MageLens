<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

use Magento\Cron\Model\Config;
use Magento\Cron\Model\Config\Data as CronData;
use Magento\Cron\Model\Config\Reader\Db;
use Magento\Cron\Model\Config\Reader\Xml as CronReader;
use Magento\Cron\Model\Schedule;
use Magento\Cron\Observer\ProcessCronQueueObserver as Observer;
use Magento\Framework\Config\Data as ConfigData;
use Magento\Framework\Config\FileIterator;
use Magento\Framework\Config\Reader\Filesystem;
use Magento\Framework\DataObject;
use N98\Magento\Command\System\Cron\AbstractCronCommand;
use N98\Magento\Command\System\Cron\RunCommand;

require_once __DIR__ . '/xml-native-call.php';
require_once __DIR__ . '/xml-cron-schedule.php';

final class CronRuntime
{
    private array $constructors = [];
    private array $reads = [];
    private array $generation = [];
    private array $saving = [];
    private array $evaluations = [];
    private array $displacedPaths = [];
    private array $execution = [];
    private array $direct = [];
    private array $callbacks = [];
    private \WeakMap $origins;
    private \WeakMap $latest;
    private \ReflectionProperty $observerConfig;
    private \ReflectionProperty $configData;
    private \ReflectionProperty $jobData;

    public function __construct(private readonly array $targets)
    {
        $this->origins = new \WeakMap();
        $this->latest = new \WeakMap();
    }

    public function hooks(): array
    {
        if (!$this->targets['jobs']) return [];
        $hooks = [
            [CronData::class, '__construct', $this->beginConfig(...), $this->endConfig(...)],
            [Filesystem::class, '_readFiles', $this->beginRead(...), $this->endRead(...)],
            [FileIterator::class, 'current', null, $this->providerBytes(...)],
            [FileIterator::class, 'key', null, $this->providerKey(...)],
            [Db::class, 'get', null, $this->overrides(...)],
            [ConfigData::class, 'merge', $this->merge(...), null],
            [Config::class, 'getJobs', null, $this->jobList(...)],
            [Observer::class, '_generateJobs', $this->beginGeneration(...), $this->endGeneration(...)],
            [Observer::class, 'getConfigSchedule', null, $this->resolvedSchedule(...)],
            [Observer::class, 'saveSchedule', $this->beginSaving(...), $this->endSaving(...)],
            [Observer::class, 'createSchedule', null, $this->createdSchedule(...)],
            [Schedule::class, 'trySchedule', $this->beginEvaluation(...), $this->evaluatedSchedule(...)],
            [DataObject::class, '__call', null, $this->scheduleInput(...)],
            [Observer::class, '_runJob', $this->beginExecution(...), $this->endExecution(...)],
        ];
        if (PHP_SAPI === 'cli') {
            $hooks[] = [RunCommand::class, 'execute', $this->beginDirect(...), $this->endDirect(...)];
            $hooks[] = [AbstractCronCommand::class, 'getJobForExecuteMethod', null, $this->directSelection(...)];
        }
        $callbacks = [];
        foreach ($this->targets['jobs'] as $jobs) foreach ($jobs as $job) {
            if (!isset($job['handler'])) continue;
            ['declaring' => $declaring, 'callback' => $method] = $job['handler'];
            $callbacks[$declaring . '::' . $method] = [$declaring, $method, $this->handlerEntry(...), $this->handlerReturn(...)];
        }
        return [...$hooks, ...array_values($callbacks)];
    }

    private function beginConfig($subject, array $args, string $class): void
    {
        if ($class === CronData::class && self::native($subject, CronData::class)) {
            $this->constructors[] = ['data' => $subject, 'reader' => $args[0] ?? null,
                'fresh' => false, 'merges' => 0, 'displaced' => []];
        }
    }

    private function endConfig($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->constructors);
        if ($index === null || $class !== CronData::class || $this->constructors[$index]['data'] !== $subject) return;
        $frame = array_pop($this->constructors);
        unset($frame['data'], $frame['reader']);
        $frame['fresh'] = $frame['fresh'] && $frame['merges'] === 2;
        if (!$error) $this->origins[$subject] = $frame;
    }

    private function beginRead($subject, array $args, string $class): void
    {
        $index = array_key_last($this->constructors);
        if ($index === null || $class !== Filesystem::class || !self::native($subject, CronReader::class)
            || $this->constructors[$index]['reader'] !== $subject) return;
        $this->constructors[$index]['sawRead'] = true;
        $sources = $args[0] ?? null;
        $proof = [];
        if (is_array($sources)) foreach ($sources as $file => $bytes) $proof[$file] = hash('sha256', $bytes);
        $this->reads[] = ['reader' => $subject, 'files' => $sources instanceof FileIterator ? $sources : null, 'hashes' => $proof];
    }

    private function endRead($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class !== Filesystem::class || (end($this->reads)['reader'] ?? null) !== $subject) return;
        $frame = array_pop($this->reads);
        $index = array_key_last($this->constructors);
        if ($index !== null && !$error && is_array($result) && $frame['hashes'] === $this->targets['providers']
            && CronFamily::fingerprint($result) === $this->targets['config']) {
            $this->constructors[$index]['source'] = $this->targets['config'];
        }
    }

    private function providerBytes($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->reads);
        if ($index === null || $class !== FileIterator::class || !$subject || $this->reads[$index]['files'] !== $subject) return;
        $this->reads[$index]['hash'] = !$error && is_string($result) ? hash('sha256', $result) : null;
    }

    private function providerKey($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->reads);
        if ($index === null || $class !== FileIterator::class || !$subject || $this->reads[$index]['files'] !== $subject
            || !isset($this->reads[$index]['hash']) || $error || !is_string($result)) return;
        $this->reads[$index]['hashes'][$result] = $this->reads[$index]['hash'];
        unset($this->reads[$index]['hash']);
    }

    private function overrides($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->constructors);
        if ($index === null || $class !== Db::class || !self::native($subject, Db::class) || $error || !is_array($result)) return;
        $this->constructors[$index]['database'] = CronFamily::fingerprint($result);
    }

    private function merge($subject, array $args, string $class): void
    {
        if ($class !== ConfigData::class || !self::native($subject, CronData::class) || !is_array($args[0] ?? null)) return;
        $index = array_key_last($this->constructors);
        if ($index !== null && $this->constructors[$index]['data'] === $subject) {
            $frame = &$this->constructors[$index];
            if ($frame['merges']++ === 0) {
                $frame['fresh'] = isset($frame['source']) && CronFamily::fingerprint($args[0]) === $frame['source'];
            } elseif ($frame['merges'] !== 2 || !isset($frame['database']) || CronFamily::fingerprint($args[0]) !== $frame['database']) {
                $frame['fresh'] = false;
            } else {
                CronProvenance::markOverrides($frame['displaced'], $args[0]);
            }
        } elseif (isset($this->origins[$subject])) {
            $origin = $this->origins[$subject];
            CronProvenance::markOverrides($origin['displaced'], $args[0]);
            $this->origins[$subject] = $origin;
        }
    }

    private function jobList($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($error || !is_array($result) || !self::native($subject, Config::class)) return;
        // Hooks see both the parent and the interceptor. Only the method selected
        // on this receiver returns the job list after plugins have run.
        if ((new \ReflectionMethod($subject, 'getJobs'))->class !== $class) return;
        $this->latest[$subject] = $result;

        // The generation interval can prevent _generateJobs from running at all.
        // Only a confirmed replacement is conclusive at job-list time.
        $provenance = $this->provenance($subject);
        foreach ($this->targets['jobs'] as $group => $jobs) foreach ($jobs as $code => $targets) {
            $target = $targets['schedule'] ?? null;
            $job = $result[$group][$code] ?? null;
            if (($target['kind'] ?? null) !== 'config_path' || !is_array($job)) continue;
            $limitation = $provenance->schedule((string) $group, (string) $code, $job, $target);
            if (($limitation[0] ?? null) !== 'displaced') continue;
            $this->recordSchedule(new CronSchedule((string) $code, $job, $target, $limitation), null);
        }
    }

    private function beginGeneration($subject, array $args, string $class): void
    {
        if ($class !== Observer::class || !self::native($subject, Observer::class)) return;
        $this->generation[] = ['owner' => $subject, 'schedules' => []];
        $index = array_key_last($this->generation);
        $group = self::identifier($args[2] ?? null);
        if ($group === null) return;

        $provenance = $this->provenance($this->observerConfig($subject));
        foreach ($args[0] as $key => $job) {
            $code = (string) $key;
            $target = $this->targets['jobs'][$group][$code]['schedule'] ?? null;
            if (!$target) continue;
            $limitation = $provenance->schedule($group, $code, $job, $target);
            $schedule = new CronSchedule($code, $job, $target, $limitation);
            if ($this->recordSchedule($schedule, null)) continue;
            $this->generation[$index]['schedules'][$code] = $schedule;
        }
    }

    private function endGeneration($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class === Observer::class && (end($this->generation)['owner'] ?? null) === $subject) array_pop($this->generation);
    }

    private function resolvedSchedule($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $frame = end($this->generation);
        if ($error || $class !== Observer::class || ($frame['owner'] ?? null) !== $subject) return;
        $code = self::identifier($args[0]['name'] ?? null);
        $schedule = $frame['schedules'][$code] ?? null;
        if (!$schedule || !$this->atCallSite($subject, Observer::class, 'getConfigSchedule', 'getCronExpression',
            '$cronExpression = $this->getConfigSchedule($jobConfig) ?: null;')) return;
        if (!$this->atCallSite($subject, Observer::class, 'getCronExpression', '_generateJobs',
            '$cronExpression = $this->getCronExpression($jobConfig);')) return;
        $schedule->lookup($args[0], $result);
    }

    private function beginSaving($subject, array $args, string $class): void
    {
        if ($class !== Observer::class || !self::native($subject, Observer::class)) return;
        // A nested save must shadow the outer frame even when it is unrelated.
        $this->saving[] = ['owner' => $subject];
        $generation = end($this->generation);
        if (($generation['owner'] ?? null) !== $subject || !$this->atCallSite($subject, Observer::class, 'saveSchedule',
            '_generateJobs', '$this->saveSchedule($jobCode, $cronExpression, $timeInterval, $exists);')) return;
        $code = self::identifier($args[0] ?? null);
        $this->saving[array_key_last($this->saving)] += [
            'schedule' => $generation['schedules'][$code] ?? null, 'saved' => $args[1],
        ];
    }

    private function endSaving($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class === Observer::class && (end($this->saving)['owner'] ?? null) === $subject) array_pop($this->saving);
    }

    private function createdSchedule($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->saving);
        $frame = end($this->saving);
        if (!isset($frame['schedule']) || $class !== Observer::class || $frame['owner'] !== $subject || $error) return;
        if (!$this->atCallSite($subject, Observer::class, 'createSchedule', 'saveSchedule',
            '$schedule = $this->createSchedule($jobCode, $cronExpression, $time);')) return;
        if (!self::native($result, Schedule::class) || self::identifier($args[0]) !== $frame['schedule']->code) return;
        $this->saving[$index]['created'] = $args[1];
        $this->saving[$index]['instance'] = $result;
    }

    private function beginEvaluation($subject, array $args, string $class): void
    {
        if ($class !== Schedule::class) return;
        // A nested trySchedule may use the very same schedule instance.
        $this->evaluations[] = null;
        $frame = end($this->saving);
        if (($frame['instance'] ?? null) !== $subject) return;
        if (!NativeCall::matches($subject, $class, 'trySchedule', $frame['owner'], Observer::class, 'saveSchedule',
            '$valid = $schedule->trySchedule();')) return;
        unset($this->saving[array_key_last($this->saving)]['instance']);
        $this->evaluations[array_key_last($this->evaluations)] = $frame;
    }

    private function scheduleInput($subject, array $args, $result, ?\Throwable $error): void
    {
        $index = array_key_last($this->evaluations);
        if ($index === null || $error || ($this->evaluations[$index]['instance'] ?? null) !== $subject) return;
        // __call returns the getter value after getData plugins have run.
        $getter = $args[0] ?? '';
        $statement = [
            'getScheduledAt' => '$time = $this->getScheduledAt();',
            'getCronExprArr' => '$e = $this->getCronExprArr();',
        ][$getter] ?? null;
        if ($statement && $this->atCallSite($subject, Schedule::class, '__call', 'trySchedule', $statement)) {
            $this->evaluations[$index][$getter] = $result;
        }
    }

    private function evaluatedSchedule($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class !== Schedule::class) return;
        $frame = array_pop($this->evaluations);
        if ($error || !is_bool($result) || !$frame) return;
        // Magento returns false before matching when either input is empty.
        if (empty($frame['getScheduledAt']) || empty($frame['getCronExprArr'])) return;
        $schedule = $frame['schedule'];
        if (self::identifier($this->scheduleData($subject)['job_code'] ?? null) !== $schedule->code) return;
        $this->recordSchedule($schedule, [
            'saved' => $frame['saved'], 'created' => $frame['created'], 'parts' => $frame['getCronExprArr'],
        ]);
    }

    private function recordSchedule(CronSchedule $schedule, ?array $evaluation): bool
    {
        $outcome = $schedule->outcome($evaluation);
        if (!$outcome) return false;
        $id = $schedule->target['id'];
        if ($evaluation === null && $outcome[0] === 'displaced') {
            if (isset($this->displacedPaths[$id])) return true;
            $this->displacedPaths[$id] = true;
        }
        Recorder::familyEvidence($id, 'cron-schedule-evaluated', 'crontab', ...$outcome);
        return true;
    }

    private function beginExecution($subject, array $args, string $class): void
    {
        if ($class !== Observer::class || !self::native($subject, Observer::class)) return;
        $schedule = $args[3] ?? null;
        $group = self::identifier($args[4] ?? null);
        $code = self::native($schedule, Schedule::class) ? self::identifier($this->scheduleData($schedule)['job_code'] ?? null) : null;
        $target = $group !== null && $code !== null ? ($this->targets['jobs'][$group][$code]['handler'] ?? null) : null;
        $binding = $args[2] ?? [];
        $outcome = $target
            ? $this->provenance($this->observerConfig($subject))->handler($group, $code, $binding, $target)
            : null;
        $this->execution[] = ['owner' => $subject, 'schedule' => $schedule, 'target' => $target, 'outcome' => $outcome];
    }

    private function endExecution($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class === Observer::class && (end($this->execution)['owner'] ?? null) === $subject) array_pop($this->execution);
    }

    private function beginDirect($subject, array $args, string $class): void
    {
        if ($class === RunCommand::class && self::native($subject, RunCommand::class)) $this->direct[] = ['owner' => $subject];
    }

    private function endDirect($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        if ($class === RunCommand::class && (end($this->direct)['owner'] ?? null) === $subject) array_pop($this->direct);
    }

    private function directSelection($subject, array $args, $result, ?\Throwable $error, string $class): void
    {
        $index = array_key_last($this->direct);
        if ($index === null || $error || $class !== AbstractCronCommand::class || !is_array($result) || count($result) !== 3
            || $this->direct[$index]['owner'] !== $subject) return;
        [$code, $binding, $receiver] = $result;
        $code = self::identifier($code);
        if ($code === null || !is_array($binding)) return;
        $config = (new \ReflectionProperty(AbstractCronCommand::class, 'cronConfig'))->getValue($subject);
        $groups = [];
        foreach ($this->latest[$config] ?? [] as $group => $jobs) foreach ($jobs as $job => $data) {
            // MageRun returns the first loose match. Retain its actual key,
            // and verify the returned binding before crediting that declaration.
            if (isset($data['name']) && ($data['name'] == $code || $job == $code)) {
                $groups[] = [(string) $group, (string) $job, $data];
            }
        }
        if (!$groups) return;
        [$group, $job, $selected] = $groups[0];
        $target = $this->targets['jobs'][$group][$job]['handler'] ?? null;
        if (!$target) return;

        $duplicates = array_filter(array_slice($groups, 1), static fn(array $candidate) =>
            $candidate[1] === $job || $candidate[2] === $binding);
        $outcome = $duplicates ? ['ambiguous', 'MageRun named selection has several matching native cron jobs']
            : $this->provenance($config)->handler($group, $job, $binding, $target, $selected);
        $this->direct[$index] += ['target' => $target, 'outcome' => $outcome,
            'receiver' => $receiver, 'code' => $code];
    }

    private function handlerEntry($subject, array $args, string $class, string $method): void
    {
        $this->callbacks[] = null;
        $execution = end($this->execution);
        $direct = end($this->direct);
        $schedule = $args[0] ?? null;
        if (!self::native($schedule, Schedule::class) || str_ends_with($class, '\\Interceptor')) return;
        if (isset($execution['target']) && $execution['schedule'] === $schedule
            && NativeCall::matches($subject, $class, $method, $execution['owner'], Observer::class, '_runJob',
                'call_user_func_array($callback, [$schedule]);')) {
            $frame = &$this->execution[array_key_last($this->execution)];
        } elseif (isset($direct['target']) && $subject === $direct['receiver']
            && self::identifier($this->scheduleData($schedule)['job_code'] ?? null) === $direct['code']
            && NativeCall::matches($subject, $class, $method, $direct['owner'], RunCommand::class, 'execute',
                '$model->{$jobConfig[\'method\']}($schedule);')) {
            $frame = &$this->direct[array_key_last($this->direct)];
        } else {
            return;
        }
        $target = $frame['target'];
        if (isset($frame['claimed']) || $method !== $target['callback'] || !self::native($subject, $target['receiver'])
            || $class !== $target['declaring']) return;
        // Attribute the first body entered by this dispatch.
        $frame['claimed'] = true;
        $this->callbacks[array_key_last($this->callbacks)] = ['id' => $target['id'], 'outcome' => $frame['outcome']];
    }

    private function handlerReturn($subject, array $args, $result, ?\Throwable $error, string $class, string $method, string $file, int $line): void
    {
        $frame = array_pop($this->callbacks);
        if (!$frame) return;
        $id = $frame['id'];
        $outcome = $frame['outcome'];
        if (!$outcome && $error instanceof \TypeError && $error->getFile() === $file && $error->getLine() === $line) {
            $outcome = ['ambiguous', 'A callback type error occurred at the native method declaration'];
        }
        Recorder::familyEvidence($id, 'cron-handler-entered', 'crontab', ...($outcome ?? ['entered']));
        Recorder::familyEvidence($id, 'cron-handler-completed', 'crontab', ...($outcome ?? [$error ? 'failed' : 'completed']));
    }

    private function atCallSite(object $owner, string $class, string $callee, string $method, string $statement): bool
    {
        $site = NativeCall::site($class, $method, $statement);
        if ($site === null) return false;
        $trace = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS | DEBUG_BACKTRACE_PROVIDE_OBJECT, 30);
        foreach ($trace as $index => $frame) {
            if (($frame['object'] ?? null) !== $owner || $frame['function'] !== $callee) continue;
            $caller = $trace[$index + 1] ?? [];
            return ($caller['object'] ?? null) === $owner && ($caller['class'] ?? null) === $class
                && $caller['function'] === $method && [$frame['file'] ?? null, $frame['line'] ?? null] === $site;
        }
        return false;
    }

    private function provenance(mixed $config): CronProvenance
    {
        if (!self::native($config, Config::class)) return new CronProvenance(null);
        $this->configData ??= new \ReflectionProperty(Config::class, '_configData');
        return new CronProvenance($this->origins[$this->configData->getValue($config)] ?? []);
    }

    private function observerConfig(object $subject): mixed
    {
        $this->observerConfig ??= new \ReflectionProperty(Observer::class, '_config');
        return $this->observerConfig->getValue($subject);
    }

    private function scheduleData(object $schedule): array
    {
        $this->jobData ??= new \ReflectionProperty(DataObject::class, '_data');
        return $this->jobData->getValue($schedule);
    }

    private static function identifier(mixed $value): ?string
    {
        return is_int($value) || is_string($value) ? (string) $value : null;
    }

    private static function native(mixed $object, string $class): bool
    {
        return is_object($object) && in_array(get_class($object), [$class, $class . '\\Interceptor'], true);
    }
}
