<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

use MageLens\XmlCoverage\{CronExpressionSource, CronProvenance, CronResolution, CronSchedule};

// Use the native converter's job from xml-inventory-proof.php.
$job = $nativeJobs[0]['default']['configured'];
$path = $job['config_path'];
$target = ['kind' => 'config_path', 'value' => $path];
$expression = '* * * * *';
$evaluation = ['saved' => $expression, 'created' => $expression, 'parts' => explode(' ', $expression)];
$fresh = ['fresh' => true];
$uncertain = ['sawRead' => true];
$replacement = ['config_path' => 'other/path'];
$literal = ['schedule' => $expression];

foreach ([
    // Provider, merged fields, store result, evaluation, source, expected evidence.
    'matched or not' => [$fresh, [], $expression, $evaluation, CronExpressionSource::ConfigPath, 'observed'],
    'read only' => [$fresh, [], $expression, null, CronExpressionSource::ConfigPath, null],
    'missing' => [$fresh, [], null, null, CronExpressionSource::Missing, null],
    'empty' => [$fresh, [], '', null, CronExpressionSource::Missing, null],
    'fallback only' => [$fresh, $literal, '', $evaluation, CronExpressionSource::Fallback, null],
    'fallback changed' => [$fresh, $literal, $expression, $evaluation, CronExpressionSource::ConfigPath, 'observed'],
    'path changed' => [$fresh, $replacement, $expression, $evaluation, CronExpressionSource::ConfigPath, 'displaced'],
    'same path merged' => [$fresh, ['config_path' => $path], $expression, $evaluation, CronExpressionSource::ConfigPath, 'displaced'],
    'replacement missing' => [$fresh, $replacement, null, null, CronExpressionSource::Missing, 'displaced'],
    'replacement empty' => [$fresh, $replacement, '', null, CronExpressionSource::Missing, 'displaced'],
    'replacement fallback' => [$fresh, $replacement + $literal, '', $evaluation, CronExpressionSource::Fallback, 'displaced'],
    'uncertain reader' => [$uncertain, [], $expression, $evaluation, CronExpressionSource::ConfigPath, 'ambiguous'],
    'uncertain missing' => [$uncertain, [], null, null, CronExpressionSource::Missing, 'ambiguous'],
] as $case => [$origin, $changes, $value, $attempt, $source, $expected]) {
    $origin['displaced'] = [];
    CronProvenance::markOverrides($origin['displaced'], ['default' => ['configured' => $changes]]);
    $binding = $changes + $job;
    $limitation = (new CronProvenance($origin))->schedule('default', 'configured', $binding, $target);
    $schedule = new CronSchedule('configured', $binding, $target, $limitation);
    $schedule->lookup($binding, $value);
    $resolution = CronResolution::resolve($binding, ['job' => $binding, 'value' => $value]);
    if ($resolution->source !== $source || ($schedule->outcome($attempt)[0] ?? null) !== $expected) {
        throw new RuntimeException("Unexpected configuration path attribution for $case");
    }
}

$outer = new CronSchedule('configured', $job, $target, null);
$outer->lookup($job, $expression);
$inner = new CronSchedule('configured', $job, $target, null);
if ($inner->outcome($evaluation)[0] !== 'ambiguous') throw new RuntimeException('Nested job inherited a lookup');
$inner->lookup(['name' => 'another'] + $job, $expression);
if ($inner->outcome($evaluation)[0] !== 'ambiguous' || $outer->outcome($evaluation) !== ['observed']) {
    throw new RuntimeException('Equal expressions cannot transfer evidence between jobs');
}
foreach (['saved', 'created', 'parts'] as $field) {
    if ($outer->outcome([$field => 'changed'] + $evaluation)[0] !== 'displaced') {
        throw new RuntimeException("A change to $field was credited to the original path");
    }
}
echo "Verified cron schedule origins, independent overrides and evaluation evidence.\n";
