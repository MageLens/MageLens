<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;
use SebastianBergmann\CodeCoverage\Report\Html\Facade;
use SebastianBergmann\CodeCoverage\Report\Clover;

require '/opt/report/vendor/autoload.php';
require __DIR__ . '/manifest.php';
require_once __DIR__ . '/coverage-validation.php';
require_once '/opt/php-coverage/index.php';

(new Php\Collection())->stop();

$runData = json_decode(file_get_contents('/coverage/run.json'), true, flags: JSON_THROW_ON_ERROR);
$run = $runData['id'];
$state = json_decode(file_get_contents('/coverage/collector.json'), true, flags: JSON_THROW_ON_ERROR);
coverageReportRecords($runData, $state['records'] ?? null);
$identity = applicationIdentity()['identity'];
if ($identity['id'] !== $state['identity']['id']) {
    $previous = $state['identity']['document'];
    $current = $identity['document'];
    $cause = $previous['runtime'] !== $current['runtime'] ? 'PHP/PCOV runtime'
        : coverageDeploymentDifference($previous['deployment'], $current['deployment']);
    coverageValidation($runData, 'php', "Deployment changed during the suite: $cause. Rerun coverage against stable sources and configuration.");
}
$requests = [];
$commands = [];
$onRecord = static function (string $name, array $metadata, array $records) use (&$requests, &$commands): void {
    unset($metadata['xml']);
    if (isset($metadata['commandId'])) {
        $id = $metadata['commandId'];
        if (!preg_match('/^[a-f0-9]{32}$/D', $id)
            || !preg_match('/^' . $id . '(?:\.[1-9][0-9]*)?$/D', $name)
            || !isset($records[$id])) {
            throw new RuntimeException('CLI record identifier mismatch');
        }
        if ($name === $id) $commands[] = $metadata;
    } else {
        $requests[] = $metadata;
    }
};
$result = Php\mergeRecords("/coverage/raw/php/$run", $run, $state, $identity['id'], $onRecord);
$merged = $result['merged'];
$byAttempt = $result['byAttempt'];
if ($state['manifest'] === null) {
    $files = array_keys($merged);
    sort($files, SORT_STRING);
    // Unvisited files belong in the report with zero hits. A native manifest is
    // reusable only once execution has discovered every file in its scope.
    if ($files === array_keys($state['scope'])) {
        // New immutable generations are published at unique paths, never overwritten.
        pcov_manifest_bootstrap($state['manifestTarget'], $state['identity']['id'], array_values($result['paths']));
        if (pcov_record_load($state['manifestTarget'])['fingerprints'] !== $state['scope']) {
            throw new RuntimeException('Manifest fingerprints do not match the complete source inventory');
        }
        pcov_atomic_publish($state['manifestPointer'], $state['manifestTarget']);
    }
}
$runner = ($runData['runner'] ?? 'cypress') === 'playwright' ? 'Playwright' : 'Cypress';
$coverage = Php\reportData($state['scope'], $merged, $runData['sources'], "$runner run $run");
$report = $coverage->getReport();
(new Facade)->process($report, '/coverage/php');
// Add an overview breadcrumb to each native PHP view, including the class and dashboard views.
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator('/coverage/php', FilesystemIterator::SKIP_DOTS)) as $page) {
    if ($page->getExtension() !== 'html') continue;
    $relativePath = substr($page->getPathname(), strlen('/coverage/php/'));
    $overview = str_repeat('../', 1 + substr_count($relativePath, '/')) . 'index.html#by-language';
    $html = file_get_contents($page->getPathname());
    $breadcrumbs = '<ol class="breadcrumbs">';
    $navigation = $breadcrumbs . "\n    <li><a href=\"$overview\">Coverage report</a></li>";
    $html = preg_replace('~' . preg_quote($breadcrumbs, '~') . '~', $navigation, $html, 1, $replaced);
    if ($replaced !== 1 || file_put_contents($page->getPathname(), $html) === false) {
        throw new RuntimeException("Could not link the PHP page to the coverage overview: $relativePath");
    }
}
(new Clover)->process($report, '/coverage/php/clover.xml');
$total = $report->numberOfExecutableLines();
$covered = $report->numberOfExecutedLines();
file_put_contents('/coverage/php/coverage-summary.json', json_encode([
    'run' => $run, 'metric' => 'lines', 'lineScope' => 'php-only', 'sourceRoot' => '/source',
    'total' => $total, 'covered' => $covered,
    'percent' => $total ? round(100 * $covered / $total, 2) : 0, 'requests' => $requests, 'commands' => $commands,
    'collection' => $state['manifest'] ? 'manifest' : 'full-discovery',
    'deploymentId' => $state['identity']['id'], 'manifest' => $state['manifestTarget'],
    'cache' => array_count_values(array_column([...$requests, ...$commands], 'cache')),
    'undiscovered' => array_values(array_diff(array_keys($state['scope']), array_keys($merged))),
], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR) . "\n");
if (glob('/coverage/raw/attempts/*.json')) {
    // The attempts that executed each covered line, for coverage/attribution/ (bin/report-attribution.cjs).
    $attribution = [];
    $byTest = Php\reportDataByTest($state['scope'], $byAttempt, $runData['sources'])->getData();
    // Line data is keyed by test index; `tests` maps the indexes to attempt IDs, so each ID is stored once.
    foreach ($byTest->lineCoverage() as $file => $hits) {
        foreach ($hits as $line => $tests) {
            if ($tests) $attribution[substr($file, strlen('/source/'))][$line] = array_keys($tests);
        }
    }
    file_put_contents('/coverage/php/attribution.json', json_encode(['tests' => (object) $byTest->testIds(),
        'lines' => (object) $attribution], JSON_THROW_ON_ERROR) . "\n");
}
file_put_contents('/coverage/php/merged-lines.json', json_encode($merged, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR));
$lines = [];
foreach ($coverage->getData()->lineCoverage() as $file => $hits) {
    $lines[substr($file, strlen('/source/'))] = (object) array_map(static fn(?array $tests): int => $tests ? 1 : 0, $hits);
}
file_put_contents('/coverage/php/line-coverage.json', json_encode($lines, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR) . "\n");
coverageValidation($runData, 'php', null);
if (isset($runData['incomplete']['xmlCollection'])) {
    fwrite(STDERR, "PHP coverage is kept. The XML report will refuse this run.\n");
}
printf("PHP: %d/%d lines (%.2f%%), %d HTTP and %d CLI records\n", $covered, $total, $total ? 100 * $covered / $total : 0, count($requests), count($commands));
