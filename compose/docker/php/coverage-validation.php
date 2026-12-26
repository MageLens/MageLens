<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

// Only these component names can appear in diagnostics. The complete identity
// comparison remains authoritative even for unknown or future components.
function coverageDeploymentDifference(array $before, array $after): string
{
    $changed = [];
    foreach ([
        'modules_config' => 'app/etc/config.php', 'environment_config' => 'app/etc/env.php',
        'environment' => 'environment overrides', 'application_revision' => 'composer.json',
        'dependency_lock' => 'composer.lock', 'generated_code' => 'generated metadata',
        'source_tree' => 'source tree', 'coverage_config' => 'coverage configuration',
        'cypress_patches' => 'Cypress patches',
    ] as $key => $label) {
        if (($before[$key] ?? null) !== ($after[$key] ?? null)) $changed[] = $label;
    }
    return $changed ? implode(', ', $changed) : 'unrecognized deployment component';
}

// Keep a failed gate on the private run descriptor so a later report or shard
// merge rejects it before opening missing exports. Only that gate can clear it.
function recordCoverageValidation(array &$run, string $gate, ?string $failure): void
{
    if ($failure === null && !isset($run['incomplete'][$gate])) return;
    if ($failure !== null) {
        $run['incomplete'][$gate] = $failure;
    } else {
        unset($run['incomplete'][$gate]);
        if (!$run['incomplete']) unset($run['incomplete']);
    }
    $json = json_encode($run, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    $temporary = tempnam('/coverage', 'run-');
    if (!$temporary || file_put_contents($temporary, $json) !== strlen($json)
        || !chmod($temporary, fileperms('/coverage/run.json') & 0777) || !rename($temporary, '/coverage/run.json')) {
        if ($temporary && is_file($temporary)) unlink($temporary);
        throw new RuntimeException('Cannot update the coverage validation status');
    }
}

function coverageValidation(array $run, string $gate, ?string $failure): void
{
    if ($failure !== null) fwrite(STDERR, "Incomplete coverage: $failure\n");
    recordCoverageValidation($run, $gate, $failure);
    // run-coverage may still render independent browser results after a failed check.
    if ($failure !== null) exit(65);
}

function coverageCollectionFailureSummary(array $files): string
{
    // Raw failures can contain private paths or exception arguments. Publish
    // only fixed collector reasons, never arbitrary error text.
    $known = [
        'Cached Admin structure differs from current XML provenance; use --refresh-cache',
        'Admin field source metadata was not observed before rendering',
        'Configuration changed during collection',
        'Cannot attribute Admin field rendering',
        'Cannot attribute Admin field source metadata',
        'Cannot initialize XML runtime hooks',
        'XML collector did not initialize',
        'Cannot attribute native XML family effect',
        'Layout evidence exceeded 32768 distinct events in one request',
        'Cannot record the XML collection failure',
        'Unsupported Magento interceptor trait for plugin coverage',
        'Runtime Magento plugin registrations or chains differ from current XML provenance; use --refresh-cache',
        'Cannot bind native Magento plugin lookup to prepared provenance',
        'Cannot attribute native Magento plugin callback entry',
        'Native plugin callback hook was bypassed',
        'Native generated plugin getter hook was bypassed',
        'Generated plugin interceptor differs from XML provenance; regenerate Magento interceptors',
        'Unbalanced native plugin dispatch hooks',
        'Unbalanced native plugin callback context',
        'Native plugin execution hooks failed their self-check',
        'Native PCOV export failed',
        'VitaliyBoyko PCOV native export is unavailable',
        'Cannot compress the PHP coverage record',
    ];
    $reasons = [];
    $unknown = 0;
    foreach ($files as $file) {
        $text = @file_get_contents($file, false, null, 0, 16384);
        $matched = false;
        foreach ($known as $reason) if (is_string($text) && str_contains($text, $reason)) {
            $reasons[$reason] = true;
            $matched = true;
        }
        if (!$matched) $unknown++;
    }
    if ($unknown) $reasons['Other collector failures: ' . $unknown] = true;
    return count($files) . ' failed request records' . ($reasons ? ': ' . implode('; ', array_keys($reasons)) : '');
}

// A later configuration restore cannot reconstruct failed request records.
// Read both collectors before a fatal PHP failure can stop reporting.
function coverageReportRecords(array &$run, ?string $storage): array
{
    $directory = '/coverage/raw/php/' . $run['id'];
    $errors = glob("$directory/*.error");
    $xmlErrors = glob("$directory/*.xml-error");
    if ($xmlErrors) {
        $summary = coverageCollectionFailureSummary($xmlErrors);
        recordCoverageValidation($run, 'xmlCollection', "Failed XML collection. $summary");
        fwrite(STDERR, "XML collection failed: $summary\n");
    }
    $records = $errors ? [] : Php\recordPaths($directory, $storage);
    if (!$records) {
        $failure = 'Missing or failed PHP collection. ' . coverageCollectionFailureSummary($errors);
        coverageValidation($run, 'phpCollection', "$failure. Inspect coverage/raw/php and PHP-FPM logs.");
    }
    return $records;
}
