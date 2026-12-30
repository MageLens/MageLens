<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

// Run in a disposable container with writable /coverage and /pcov-state.
declare(strict_types=1);
use MageLens\Core\PhpCoverage\V1 as Php;

require dirname(__DIR__) . '/node_modules/@magelens/core/php-coverage/v1/index.php';
require (require __DIR__ . '/project-root.php') . '/docker/php/coverage-validation.php';
function check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}
$collection = new Php\Collection();
$run = str_repeat('a', 32);
file_put_contents('/coverage/run.json', json_encode(['id' => $run]));
file_put_contents('/coverage/collector.json', '{}');
$collection->start();
$held = $collection->acquire($run);
$exec = proc_open([PHP_BINARY, '-r', 'echo "ready\n"; flush(); fgets(STDIN);'], [
    0 => ['pipe', 'r'], 1 => ['pipe', 'w'],
], $execPipes);
check(trim(fgets($execPipes[1])) === 'ready', 'Background process did not exec');
fclose($held);
$probe = fopen('/pcov-state/collection.lock', 'c+');
check(flock($probe, LOCK_EX | LOCK_NB), 'Background process inherited the collection lock');
fclose($probe);
fclose($execPipes[0]);
fclose($execPipes[1]);
check(proc_close($exec) === 0, 'Background process failed');
check(file_get_contents('/coverage/.active-run') === $run, 'Collection did not start');
$child = proc_open([PHP_BINARY, '-r', <<<'PHP'
$lock=fopen('/pcov-state/collection.lock','c+');
flock($lock, LOCK_SH);
echo "locked\n"; flush();
usleep(300000);
file_put_contents('/coverage/export-finished', 'yes');
fclose($lock);
PHP], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
check(trim(fgets($pipes[1])) === 'locked', 'Request did not acquire collection lock');
$collection->stop();
check(is_file('/coverage/export-finished'), 'Reporting raced ahead of an active request');
check(!is_file('/coverage/.active-run'), 'Collection remained active');
foreach ($pipes as $pipe) fclose($pipe);
check(proc_close($child) === 0, 'Request simulation failed');
$collection->stop();
$run = str_repeat('b', 32);
file_put_contents('/coverage/run.json', json_encode(['id' => $run]));
$collection->start();
check(file_get_contents('/coverage/.active-run') === $run, 'Next run retained the old token');
$collection->stop();
file_put_contents('/coverage/known.error', 'Cached Admin structure differs from current XML provenance; use --refresh-cache');
file_put_contents('/coverage/private.error', 'Exception containing private-password and /private/shop/customer@example.test');
$failure = coverageCollectionFailureSummary(['/coverage/known.error', '/coverage/private.error']);
check(str_contains($failure, '2 failed request records') && str_contains($failure, 'Cached Admin structure'), 'Known collection failures must be diagnosable');
check(str_contains($failure, 'Other collector failures: 1'), 'Unknown failures must remain visible');
check(!str_contains($failure, 'private-password') && !str_contains($failure, 'customer@example.test') && !str_contains($failure, '/private/shop'), 'Raw collector failures must not leak private data');
// XML failures that finish() raises are diagnosable in the PHP report's summary of .xml-error records.
file_put_contents('/coverage/layout.xml-error', 'Layout evidence exceeded 32768 distinct events in one request');
file_put_contents('/coverage/trait.xml-error', 'Unsupported Magento interceptor trait for plugin coverage');
file_put_contents('/coverage/family.xml-error', 'Cannot attribute native XML family effect; Configuration changed during collection');
$failure = coverageCollectionFailureSummary(['/coverage/layout.xml-error', '/coverage/trait.xml-error', '/coverage/family.xml-error']);
check(str_contains($failure, '3 failed request records') && str_contains($failure, 'Layout evidence exceeded 32768')
    && str_contains($failure, 'Unsupported Magento interceptor trait for plugin coverage')
    && str_contains($failure, 'Cannot attribute native XML family effect') && !str_contains($failure, 'Other collector failures'),
    'XML collection failures must be diagnosable');
// A verified restore can clear either gate, never a request's collection error.
$descriptor = ['id' => $run];
$reason = 'Failed XML collection. ' . coverageCollectionFailureSummary(['/coverage/family.xml-error', '/coverage/private.error']);
recordCoverageValidation($descriptor, 'xmlCollection', $reason);
recordCoverageValidation($descriptor, 'php', 'Deployment changed');
recordCoverageValidation($descriptor, 'xml', 'Manifest changed');
foreach (['php', 'xml'] as $gate) {
    coverageValidation(json_decode(file_get_contents('/coverage/run.json'), true), $gate, null);
}
$descriptor = json_decode(file_get_contents('/coverage/run.json'), true);
check($descriptor === ['id' => $run, 'incomplete' => ['xmlCollection' => $reason]]
    && str_contains($reason, 'Configuration changed during collection') && !str_contains($reason, 'private'),
    'Only the sanitized XML collector diagnosis must survive successful revalidation');
// The shell uses exit 65 to run independent browser reports after a known failure.
file_put_contents('/coverage/run.json', json_encode(['id' => $run]));
$raw = "/coverage/raw/php/$run";
mkdir($raw, 0755, true);
file_put_contents("$raw/request.error", 'Native PCOV export failed: private-password');
file_put_contents("$raw/request.xml-error", 'Configuration changed during collection: private-token');
$child = proc_open([PHP_BINARY, '-r', <<<'PHP'
require $argv[2];
require $argv[1] . '/coverage-validation.php';
MageLens\Core\PhpCoverage\V1\reportCoverage(
    static fn() => throw new RuntimeException('Deployment inspection ran before PHP collection checks'),
    commands: true, beforeMerge: 'coverageXmlCollection', failed: 'coverageFailedRecords');
PHP, (require __DIR__ . '/project-root.php') . '/docker/php',
    dirname(__DIR__) . '/node_modules/@magelens/core/php-coverage/v1/index.php'], [2 => ['pipe', 'w']], $pipes);
$diagnostic = stream_get_contents($pipes[2]);
fclose($pipes[2]);
check(proc_close($child) === 65, 'A PHP collection failure must allow private browser reporting');
check(str_contains($diagnostic, 'Native PCOV export failed') && str_contains($diagnostic, 'Configuration changed during collection')
    && !str_contains($diagnostic, 'private-'), 'Both collector diagnostics must contain only safe collection reasons');
$descriptor = json_decode(file_get_contents('/coverage/run.json'), true);
check(str_contains($descriptor['incomplete']['phpCollection'], 'Native PCOV export failed')
    && str_contains($descriptor['incomplete']['xmlCollection'], 'Configuration changed during collection')
    && !str_contains(json_encode($descriptor), 'private-'), 'Both sanitized failures must reach the shard checker');
// Fast mode stores each PHP record compressed; a failed compression keeps the raw record and publishes nothing.
mkdir('/coverage/compress');
$bytes = random_bytes(65536);
file_put_contents('/coverage/compress/r.pcov', $bytes);
check(Php\compressRecord('/coverage/compress/r.pcov') === '/coverage/compress/r.pcov.gz', 'Compression must return the compressed record');
check(!file_exists('/coverage/compress/r.pcov') && !file_exists('/coverage/compress/r.pcov.gz.tmp'), 'Compression must leave only the compressed record');
check(file_get_contents('compress.zlib:///coverage/compress/r.pcov.gz') === $bytes, 'Compressed record must restore the original bytes');
check((fileperms('/coverage/compress/r.pcov.gz') & 0777) === 0644, 'Compressed record must be readable by the reporting container');
file_put_contents('/coverage/compress/f.pcov', $bytes);
mkdir('/coverage/compress/f.pcov.gz.tmp');
try {
    Php\compressRecord('/coverage/compress/f.pcov');
    check(false, 'Compression into an unwritable temporary file must fail');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'Cannot compress the PHP coverage record', 'Compression failure must be reported');
}
check(file_get_contents('/coverage/compress/f.pcov') === $bytes && !file_exists('/coverage/compress/f.pcov.gz')
    && is_dir('/coverage/compress/f.pcov.gz.tmp'), 'Failed compression must keep the raw record and publish nothing');
// A small record reaches the disk only when zlib flushes on close, where a full disk would go unnoticed.
file_put_contents('/coverage/compress/d.pcov', 'small record');
symlink('/dev/full', '/coverage/compress/d.pcov.gz.tmp');
try {
    Php\compressRecord('/coverage/compress/d.pcov');
    check(false, 'Compression onto a full disk must fail');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'Cannot compress the PHP coverage record', 'Full disk must be reported');
    file_put_contents('/coverage/compress/d.error', $error->getMessage());
    check(coverageCollectionFailureSummary(['/coverage/compress/d.error']) === '1 failed request records: Cannot compress the PHP coverage record',
        'Compression failures must be diagnosable');
}
check(file_get_contents('/coverage/compress/d.pcov') === 'small record' && !file_exists('/coverage/compress/d.pcov.gz'),
    'Compression onto a full disk must keep the raw record and publish nothing');
// Reports read each record through the path its run's storage implies and refuse records of the other kind.
mkdir('/coverage/records');
file_put_contents('/coverage/records/b.123.pcov.gz', gzencode($bytes));
file_put_contents('/coverage/records/a.pcov.gz', gzencode($bytes));
touch('/coverage/records/c.pcov.gz.tmp');
check(Php\recordPaths('/coverage/records', 'compressed') === [
    'a' => 'compress.zlib:///coverage/records/a.pcov.gz',
    'b.123' => 'compress.zlib:///coverage/records/b.123.pcov.gz',
], 'Compressed records, including CLI child records, must be listed by name');
$refused = static function (string $storage) {
    try {
        Php\recordPaths('/coverage/records', $storage);
    } catch (RuntimeException $error) {
        return $error->getMessage();
    }
    return null;
};
check($refused('raw') === 'PHP records do not match the run storage: raw', 'A raw run must refuse compressed records');
file_put_contents('/coverage/records/raw.pcov.gz', 'uncompressed record');
check(str_contains((string) $refused('compressed'), 'Invalid gzip header'), 'A gzip suffix must not disguise raw bytes');
unlink('/coverage/records/raw.pcov.gz');
touch('/coverage/records/d.pcov');
check($refused('compressed') === 'PHP records do not match the run storage: compressed (a raw record remains; a request may have been interrupted during compression)', 'A compressed run must refuse raw records');
mkdir('/coverage/raw-records');
touch('/coverage/raw-records/a.pcov');
check(Php\recordPaths('/coverage/raw-records', null) === ['a' => '/coverage/raw-records/a.pcov'], 'Raw records must be listed by name');
echo "PASS: reporting waits for active requests; closing is idempotent; new runs use fresh tokens.\n";
