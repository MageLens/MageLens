<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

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
    $records = $errors ? [] : coverageRecords($directory, $storage);
    if (!$records) {
        $failure = 'Missing or failed PHP collection. ' . coverageCollectionFailureSummary($errors);
        recordCoverageValidation($run, 'phpCollection', $failure);
        throw new RuntimeException("$failure. Inspect coverage/raw/php and PHP-FPM logs.");
    }
    return $records;
}
