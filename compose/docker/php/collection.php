<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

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

function coverageCollectionLock(int $mode)
{
    $lock = fopen('/pcov-state/collection.lock', 'c+e');
    if ($lock === false) throw new RuntimeException('Cannot open the coverage collection lock');
    $deadline = microtime(true) + 60;
    do {
        if (flock($lock, $mode | LOCK_NB)) return $lock;
        usleep(50000);
    } while (microtime(true) < $deadline);
    fclose($lock);
    throw new RuntimeException('Timed out waiting for active coverage requests to finish');
}

function stopCoverageCollection(): void
{
    $lock = coverageCollectionLock(LOCK_EX);
    try {
        if (is_file('/coverage/.active-run') && !unlink('/coverage/.active-run')) {
            throw new RuntimeException('Cannot stop coverage collection');
        }
    } finally {
        fclose($lock);
    }
}

function startCoverageCollection(): void
{
    $lock = coverageCollectionLock(LOCK_EX);
    try {
        $run = json_decode(file_get_contents('/coverage/run.json'), true, flags: JSON_THROW_ON_ERROR);
        if (!preg_match('/^[a-f0-9]{32}$/D', $run['id'] ?? '') || !is_file('/coverage/collector.json')) {
            throw new RuntimeException('Prepare the run and PHP collector before starting collection');
        }
        if (file_put_contents('/coverage/.active-run', $run['id']) === false) throw new RuntimeException('Cannot start coverage collection');
    } finally {
        fclose($lock);
    }
}

function coverageRecordCompress(string $raw): string
{
    $compressed = $raw . '.gz';
    $temporary = $compressed . '.tmp';
    $data = @file_get_contents($raw);
    $data = $data === false ? false : gzencode($data, 6);
    // A plain write reports a full disk; gzclose on a gzopen stream always returns true and would hide it.
    $written = $data !== false && @file_put_contents($temporary, $data) === strlen($data);
    if (!$written || !chmod($temporary, 0644) || !rename($temporary, $compressed) || !unlink($raw)) {
        if (is_file($temporary)) unlink($temporary);
        throw new RuntimeException('Cannot compress the PHP coverage record');
    }
    return $compressed;
}

/** @return array<string, string> record name => path for pcov_record_load */
function coverageRecords(string $directory, ?string $storage): array
{
    $compressed = $storage === 'compressed';
    if (glob("$directory/*" . ($compressed ? '.pcov' : '.pcov.gz'))) {
        throw new RuntimeException('PHP records do not match the run storage: ' . ($compressed
            ? 'compressed (a raw record remains; a request may have been interrupted during compression)' : 'raw'));
    }
    $suffix = $compressed ? '.pcov.gz' : '.pcov';
    $records = [];
    foreach (glob("$directory/*$suffix") as $path) {
        // The zlib wrapper passes plain files through unchanged. Require gzip with DEFLATE.
        if ($compressed && @file_get_contents($path, false, null, 0, 3) !== "\x1f\x8b\x08") {
            throw new RuntimeException('Invalid gzip header in PHP coverage record: ' . basename($path));
        }
        $records[basename($path, $suffix)] = ($compressed ? 'compress.zlib://' : '') . $path;
    }
    ksort($records, SORT_STRING);
    return $records;
}

if (realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    match ($argv[1] ?? '') {
        'start' => startCoverageCollection(),
        'stop' => stopCoverageCollection(),
        default => throw new RuntimeException('Usage: collection.php start|stop'),
    };
}
