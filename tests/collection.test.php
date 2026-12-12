<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

// Run in a disposable container with writable /coverage and /pcov-state.
declare(strict_types=1);
require (require __DIR__ . '/project-root.php') . '/docker/php/collection.php';
function check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}
$held = coverageCollectionLock(LOCK_SH);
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
$run = str_repeat('a', 32);
file_put_contents('/coverage/run.json', json_encode(['id' => $run]));
file_put_contents('/coverage/collector.json', '{}');
startCoverageCollection();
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
stopCoverageCollection();
check(is_file('/coverage/export-finished'), 'Reporting raced ahead of an active request');
check(!is_file('/coverage/.active-run'), 'Collection remained active');
foreach ($pipes as $pipe) fclose($pipe);
check(proc_close($child) === 0, 'Request simulation failed');
stopCoverageCollection();
$run = str_repeat('b', 32);
file_put_contents('/coverage/run.json', json_encode(['id' => $run]));
startCoverageCollection();
check(file_get_contents('/coverage/.active-run') === $run, 'Next run retained the old token');
stopCoverageCollection();
file_put_contents('/coverage/known.error', 'Cached Admin structure differs from current XML provenance; use --refresh-cache');
file_put_contents('/coverage/private.error', 'Exception containing private-password and /private/shop/customer@example.test');
$failure = coverageCollectionFailureSummary(['/coverage/known.error', '/coverage/private.error']);
check(str_contains($failure, '2 failed request records') && str_contains($failure, 'Cached Admin structure'), 'Known collection failures must be diagnosable');
check(str_contains($failure, 'Other collector failures: 1'), 'Unknown failures must remain visible');
check(!str_contains($failure, 'private-password') && !str_contains($failure, 'customer@example.test') && !str_contains($failure, '/private/shop'), 'Raw collector failures must not leak private data');
// XML failures that finish() raises are diagnosable in the PHP report's summary of .xml-error records.
file_put_contents('/coverage/layout.xml-error', 'Layout evidence exceeded 32768 distinct events in one request');
file_put_contents('/coverage/family.xml-error', 'Cannot attribute native XML family effect; Configuration changed during collection');
$failure = coverageCollectionFailureSummary(['/coverage/layout.xml-error', '/coverage/family.xml-error']);
check(str_contains($failure, '2 failed request records') && str_contains($failure, 'Layout evidence exceeded 32768')
    && str_contains($failure, 'Cannot attribute native XML family effect') && !str_contains($failure, 'Other collector failures'),
    'XML collection failures must be diagnosable');
echo "PASS: reporting waits for active requests; closing is idempotent; new runs use fresh tokens.\n";
