<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once __DIR__ . '/php-layout-compatibility.php';
require_once '/opt/php-coverage/index.php';

// FPM is configured at image build time. CLI collection is enabled only for
// the specific Magento process started by the test command executor.
$commandId = $tool = $attempt = null;
$startedAt = $_SERVER['REQUEST_TIME_FLOAT'] ?? microtime(true);
if (PHP_SAPI === 'cli') {
    $invocation = getenv('MAGELENS_CLI_COVERAGE', true);
    if ($invocation === false) return;
    $parts = explode(':', $invocation, 3);
    if (count($parts) !== 3 || !Php\validId($parts[0]) || !Php\validId($parts[1])
        || !in_array($parts[2], ['magento', 'magerun'], true)) return;
    [$token, $commandId, $tool] = $parts;
    $attempt = getenv('MAGELENS_CLI_COVERAGE_ATTEMPT', true);

    // Child commands are outside this invocation and must not replace its record.
    putenv('MAGELENS_CLI_COVERAGE');
    putenv('MAGELENS_CLI_COVERAGE_ATTEMPT');
} elseif (PHP_SAPI === 'fpm-fcgi') {
    $token = Php\requestToken();
    // The test attempt that sent the request (docs/coverage.md#test-attempts); requests without one stay unattributed.
    $attempt = $_SERVER['HTTP_X_APPLICATION_COVERAGE_ATTEMPT'] ?? $_COOKIE['application_coverage_attempt'] ?? null;
} else {
    return;
}
if (!Php\validId($attempt)) $attempt = null;

(new Php\Collection())->collect($token, static function (string $token, string $requestId)
    use ($commandId, $tool, $attempt, $startedAt): callable {
    require_once '/application/docker/php/xml-hooks.php';
    try {
        startXmlHooks($token);
    } catch (Throwable) {
        throw new Php\CollectionUnavailable('Cannot initialize XML runtime hooks');
    }
    if ($commandId === null) {
        header('X-MageLens-Response: ' . $requestId);
        header('Server-Timing: magelens-response;desc="' . $requestId . '"', false);
    }
    return static function (string $record) use ($commandId, $tool, $attempt, $startedAt): array {
        try {
            $xmlRecord = \MageLens\XmlCoverage\Recorder::finish($commandId !== null);
        } catch (Throwable $xmlError) {
            // Keep the PHP result. Publication still requires complete XML evidence.
            $xmlRecord = null;
            if (file_put_contents($record . '.xml-error', $xmlError->getMessage()) === false) {
                throw new RuntimeException('Cannot record the XML collection failure');
            }
            error_log('XML coverage: ' . $xmlError->getMessage());
        }
        return [
            'xml' => $xmlRecord,
            'attempt' => $attempt,
            'startedAt' => DateTimeImmutable::createFromFormat('U.u', sprintf('%.6F', $startedAt))->format('Y-m-d\\TH:i:s.v\\Z'),
            ...($commandId === null ? [] : ['tool' => $tool]),
        ];
    };
}, $commandId);
