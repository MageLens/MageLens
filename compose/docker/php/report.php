<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);
require '/opt/report/vendor/autoload.php';
require __DIR__ . '/manifest.php';
require_once __DIR__ . '/coverage-validation.php';
require __DIR__ . '/collection.php';
require __DIR__ . '/report-data.php';
stopCoverageCollection();

use SebastianBergmann\CodeCoverage\Report\Html\Facade;
use SebastianBergmann\CodeCoverage\Report\Clover;

$runData = json_decode(file_get_contents('/coverage/run.json'), true, flags: JSON_THROW_ON_ERROR);
$run = $runData['id'];
$state = json_decode(file_get_contents('/coverage/collector.json'), true, flags: JSON_THROW_ON_ERROR);
$errors = glob("/coverage/raw/php/$run/*.error");
// A failed request leaves its .error beside the raw record; name that cause before checking the record kind.
$records = $errors ? [] : coverageRecords("/coverage/raw/php/$run", $state['records'] ?? null);
if (!$records || $errors) {
    throw new RuntimeException('Missing or failed PHP collection. ' . coverageCollectionFailureSummary($errors)
        . '. Inspect coverage/raw/php and PHP-FPM logs.');
}
$xmlErrors = glob("/coverage/raw/php/$run/*.xml-error");
if ($xmlErrors) {
    fwrite(STDERR, 'XML collection failed: ' . coverageCollectionFailureSummary($xmlErrors)
        . ". Their PHP coverage is kept; the XML report will refuse this run.\n");
}
$identity = applicationIdentity()['identity'];
if ($identity['id'] !== $state['identity']['id']) {
    $previous = $state['identity']['document'];
    $current = $identity['document'];
    $cause = $previous['runtime'] !== $current['runtime'] ? 'PHP/PCOV runtime'
        : coverageDeploymentDifference($previous['deployment'], $current['deployment']);
    coverageValidation($runData, 'php', "Deployment changed during the suite: $cause. Rerun coverage against stable sources and configuration.");
}
$merged = [];
// Hits per test attempt (docs/coverage.md#test-attempts); 'unattributed' collects records without an attempt.
$byAttempt = [];
$requests = [];
$commands = [];
foreach ($records as $name => $path) {
    $metadata = json_decode(file_get_contents("/coverage/raw/php/$run/$name.json"), true, flags: JSON_THROW_ON_ERROR);
    if ($metadata['run'] !== $run || $metadata['pcov'] !== phpversion('pcov')) {
        throw new RuntimeException('Stale request or incorrect PCOV distribution');
    }
    $record = pcov_record_load($path);
    if ($record['php_version_id'] !== PHP_VERSION_ID || $record['environment_id'] !== $state['identity']['id']) {
        throw new RuntimeException('Record runtime/deployment identity mismatch');
    }
    $owner = $metadata['attempt'] ?? 'unattributed';
    foreach ($record['records'] as $file => $lines) {
        foreach ($lines as $line => $hit) {
            $merged[$file][$line] = max($merged[$file][$line] ?? -1, $hit);
            // Only executed lines matter for attribution; expansion spreads executed lines only.
            if ($hit > 0) $byAttempt[$owner][$file][$line] = 1;
        }
    }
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
}
if ($state['manifest']) {
    $result = pcov_manifest_merge($state['manifest'], array_values($records));
    if (!$result['coverage_complete']) {
        // Keep the immutable manifest and raw evidence, but fence it from reuse.
        file_put_contents($state['manifestTarget'] . '.invalid', 'Native full fallback requires fresh discovery');
        throw new RuntimeException('Native full fallback detected. This result is incomplete; rerun coverage to rebuild the manifest.');
    }
    $merged = $result['coverage'];
} else {
    $files = array_keys($merged);
    sort($files, SORT_STRING);
    if (array_diff($files, array_keys($state['scope']))) throw new RuntimeException('PHP collection contains files outside the discovered scope');
    // Unvisited files belong in the report with zero hits. A native manifest is
    // reusable only once execution has discovered every file in its scope.
    if ($files === array_keys($state['scope'])) {
        // New immutable generations are published at unique paths, never overwritten.
        pcov_manifest_bootstrap($state['manifestTarget'], $state['identity']['id'], array_values($records));
        if (pcov_record_load($state['manifestTarget'])['fingerprints'] !== $state['scope']) {
            throw new RuntimeException('Manifest fingerprints do not match the complete source inventory');
        }
        pcov_atomic_publish($state['manifestPointer'], $state['manifestTarget']);
    }
}
$runner = ($runData['runner'] ?? 'cypress') === 'playwright' ? 'Playwright' : 'Cypress';
$coverage = applicationPhpReportData($state['scope'], $merged, $runData['sources'], "$runner run $run");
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
    $byTest = applicationPhpReportDataByTest($state['scope'], $byAttempt, $runData['sources'])->getData();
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
printf("PHP: %d/%d lines (%.2f%%), %d HTTP and %d CLI records\n", $covered, $total, $total ? 100 * $covered / $total : 0, count($requests), count($commands));
