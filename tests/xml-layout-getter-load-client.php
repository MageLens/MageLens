<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

// Send the test-only entry point straight to the store's FPM worker. The
// fixture stays outside the web root and uses the real collection prelude.
function getterLoadRequest(array $parameters): array
{
    $socket = stream_socket_client('unix:///sock/phpfpm.sock', $errno, $error, 3);
    if ($socket === false) throw new RuntimeException("Cannot connect to test FPM worker: $error");
    stream_set_timeout($socket, 90);
    $record = static fn(int $type, string $body): string => pack('CCnnCC', 1, $type, 1, strlen($body), 0, 0) . $body;
    $params = '';
    foreach ($parameters as $key => $value) {
        if (strlen($key) > 127 || strlen($value) > 127) throw new RuntimeException('Unexpected fixture parameter length');
        $params .= chr(strlen($key)) . chr(strlen($value)) . $key . $value;
    }
    $request = $record(1, pack('nCx5', 1, 0)) . $record(4, $params) . $record(4, '') . $record(5, '');
    if (fwrite($socket, $request) !== strlen($request)) throw new RuntimeException('Incomplete fixture request');
    $response = $errors = '';
    while (($header = stream_get_contents($socket, 8)) !== '') {
        $frame = unpack('Cversion/Ctype/nid/nlength/Cpadding/Creserved', $header);
        $body = $frame['length'] === 0 ? '' : stream_get_contents($socket, $frame['length']);
        if ($frame['padding']) stream_get_contents($socket, $frame['padding']);
        if ($frame['type'] === 6) $response .= $body;
        if ($frame['type'] === 7) $errors .= $body;
        if ($frame['type'] !== 3) continue;
        fclose($socket);
        if ($errors !== '' || strlen($body) !== 8 || substr($body, 0, 5) !== str_repeat("\0", 5)) {
            throw new RuntimeException('Fixture FPM request failed: ' . $errors);
        }
        [$headers, $json] = explode("\r\n\r\n", $response, 2);
        foreach (explode("\r\n", $headers) as $line) {
            [$key, $value] = explode(': ', $line, 2);
            $result[strtolower($key)] = $value;
        }
        return [$result ?? [], json_decode($json, true, flags: JSON_THROW_ON_ERROR)];
    }
    throw new RuntimeException('Fixture FPM request ended without a response');
}

if (realpath($argv[0] ?? '') !== __FILE__) return;

$run = trim(file_get_contents('/coverage/.active-run'));
if (!preg_match('/^[a-f0-9]{32}$/D', $run)) throw new RuntimeException('Fixture requires active collection');
$manifest = json_decode(file_get_contents('/coverage/xml-collector.json'), true, flags: JSON_THROW_ON_ERROR);
if ($manifest['run'] !== $run || empty($manifest['layoutSources'])) throw new RuntimeException('Fixture requires XML layout declarations');
$expected = $argv[1] ?? '0,0';
$attempts = [];
$workers = [];
for ($request = 0; $request < 3; $request++) {
    $attempt = bin2hex(random_bytes(16));
    [$headers, $body] = getterLoadRequest([
        'SCRIPT_FILENAME' => '/application/docker/php/e2e/xml-layout-getter-load.php',
        'REQUEST_METHOD' => 'GET',
        'REQUEST_URI' => '/magelens-getter-load',
        'HTTP_X_APPLICATION_COVERAGE' => $run,
        'HTTP_X_APPLICATION_COVERAGE_ATTEMPT' => $attempt,
    ]);
    if (($headers['status'] ?? '200 OK') !== '200 OK'
        || $body !== ['reads' => 4340000, 'checksum' => 4340000]
        || ($headers['x-fixture-callbacks'] ?? null) !== $expected) {
        throw new RuntimeException('Unexpected getter fixture result: ' . json_encode([$body, $headers['x-fixture-callbacks'] ?? null]));
    }
    $workers[] = $headers['x-fixture-worker'] ?? null;
    $id = $headers['x-magelens-response'] ?? '';
    if (!preg_match('/^[a-f0-9]{32}$/D', $id)) throw new RuntimeException('Fixture did not enter the coverage collector');
    $attempts[$id] = $attempt;
}
if (count(array_unique($workers)) !== 1 || !ctype_digit($workers[0] ?? '')) {
    throw new RuntimeException('Getter fixture did not reuse one FPM worker');
}

// Acquiring the collection lock waits for the last FPM shutdown export.
require '/opt/pcov-tools/pcov_record_loader.php';
$lock = fopen('/pcov-state/collection.lock', 'c+e');
if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Could not drain the fixture requests');
$firstLines = null;
foreach ($attempts as $id => $attempt) {
    $path = "/coverage/raw/php/$run/$id";
    if (is_file("$path.error") || is_file("$path.xml-error")) throw new RuntimeException('Getter fixture collection failed');
    $record = json_decode(file_get_contents("$path.json"), true, flags: JSON_THROW_ON_ERROR);
    $pcovPath = is_file("$path.pcov") ? "$path.pcov" : "$path.pcov.gz";
    $php = pcov_record_load($pcovPath)['records'];
    $lines = [];
    foreach ($php as $source => $hits) {
        if (str_ends_with($source, '/MageLens/Compatibility/Model/GetterLoad.php')) $lines = $hits;
    }
    ksort($lines);
    $firstLines ??= $lines;
    if ($record['run'] !== $run || $record['attempt'] !== $attempt || ($record['xml']['run'] ?? null) !== $run
        || !isset($record['xml']['events']) || !in_array(1, $lines, true) || $lines !== $firstLines
        || array_filter($record['xml']['events'], static fn($event) => str_starts_with($event['type'], 'layout-'))) {
        throw new RuntimeException('Missing PHP or XML request evidence, invalid attribution, or layout evidence from irrelevant reads');
    }
}
fclose($lock);
echo "Verified 4,340,000 EAV getter reads per request, callback counts $expected, and PHP/XML records for three attempts in one FPM worker.\n";
