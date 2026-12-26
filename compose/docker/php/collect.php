<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once __DIR__ . '/php-layout-compatibility.php';

// FPM is configured at image build time. CLI collection is enabled only for
// the specific Magento process started by the test command executor.
$commandId = $tool = $attempt = null;
$startedAt = $_SERVER['REQUEST_TIME_FLOAT'] ?? microtime(true);
if (PHP_SAPI === 'cli') {
    $invocation = getenv('MAGELENS_CLI_COVERAGE', true);
    if (!is_string($invocation) || !preg_match('/^([a-f0-9]{32}):([a-f0-9]{32}):(magento|magerun)$/D', $invocation, $matches)) {
        return;
    }
    [, $token, $commandId, $tool] = $matches;
    $attempt = getenv('MAGELENS_CLI_COVERAGE_ATTEMPT', true);
    $attempt = is_string($attempt) && preg_match('/^[a-f0-9]{32}$/D', $attempt) ? $attempt : null;
    // Child commands are outside this invocation and must not replace its record.
    putenv('MAGELENS_CLI_COVERAGE');
    putenv('MAGELENS_CLI_COVERAGE_ATTEMPT');
} elseif (PHP_SAPI === 'fpm-fcgi') {
    $token = $_SERVER['HTTP_X_APPLICATION_COVERAGE'] ?? $_COOKIE['application_coverage'] ?? '';
    if (!is_string($token) || !preg_match('/^[a-f0-9]{32}$/D', $token)) {
        return;
    }
    // The test attempt that sent the request (docs/coverage.md#test-attempts); requests without one stay unattributed.
    $attempt = $_SERVER['HTTP_X_APPLICATION_COVERAGE_ATTEMPT'] ?? $_COOKIE['application_coverage_attempt'] ?? null;
    if (!is_string($attempt) || !preg_match('/^[a-f0-9]{32}$/D', $attempt)) {
        $attempt = null;
    }
} else {
    return;
}
require_once '/opt/php-coverage/index.php';
$collectionLock = (new Php\Collection())->acquire($token);
if ($collectionLock === null) return;
$requestId = $commandId ?? bin2hex(random_bytes(16));
$record = '/coverage/raw/php/' . $token . '/' . $requestId;
if (!function_exists('pcov\\export')) {
    file_put_contents($record . '.error', 'VitaliyBoyko PCOV native export is unavailable');
    return;
}
$state = json_decode(file_get_contents('/coverage/collector.json'), true, flags: JSON_THROW_ON_ERROR);
require_once '/application/docker/php/xml-hooks.php';
try {
    startXmlHooks($token);
} catch (Throwable) {
    file_put_contents($record . '.error', 'Cannot initialize XML runtime hooks');
    return;
}
if ($commandId === null) {
    header('X-MageLens-Response: ' . $requestId);
    header('Server-Timing: magelens-response;desc="' . $requestId . '"', false);
}
pcov\start();
// Retain the shared lock until process shutdown. Reporting takes an exclusive
// lock and closes the run, without terminating or restarting the FPM worker.
$initialPid = getmypid();
register_shutdown_function(static function () use ($initialPid, $record, $token, $state, $collectionLock, $commandId, $tool, $attempt, $startedAt): void {
    if ($commandId !== null && getmypid() !== $initialPid) {
        $record .= '.' . getmypid();
    }
    pcov\stop();
    try {
        try {
            $xmlRecord = \MageLens\XmlCoverage\Recorder::finish($commandId !== null);
        } catch (Throwable $xmlError) {
            // The PHP coverage of this request stays valid. The XML report
            // refuses a run with failed XML collection, so nothing incomplete is published.
            $xmlRecord = null;
            if (file_put_contents($record . '.xml-error', $xmlError->getMessage()) === false) {
                throw new RuntimeException('Cannot record the XML collection failure');
            }
            error_log('XML coverage: ' . $xmlError->getMessage());
        }
        $origin = $commandId === null ? [
            'uri' => $_SERVER['REQUEST_URI'],
            'method' => $_SERVER['REQUEST_METHOD'],
            'status' => http_response_code(),
        ] : ['commandId' => $commandId, 'tool' => $tool];
        Php\exportRecord($record, $token, $state, [
            'xml' => $xmlRecord,
            'attempt' => $attempt,
            'startedAt' => DateTimeImmutable::createFromFormat('U.u', sprintf('%.6F', $startedAt))->format('Y-m-d\\TH:i:s.v\\Z'),
            ...$origin,
        ]);
    } catch (Throwable $error) {
        file_put_contents($record . '.error', $error->getMessage());
        error_log('Application coverage: ' . $error->getMessage());
    } finally {
        fclose($collectionLock);
    }
});
