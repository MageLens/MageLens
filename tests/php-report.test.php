<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;
use SebastianBergmann\CodeCoverage\Report\Clover;
use SebastianBergmann\CodeCoverage\Report\Html\Facade;

require '/opt/report/vendor/autoload.php';
require_once '/opt/php-coverage/index.php';
require_once '/opt/pcov-tools/pcov_manifest_tools.php';

function check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}
function lineOf(string $source, string $needle): int
{
    foreach (explode("\n", $source) as $index => $line) if (str_contains($line, $needle)) return $index + 1;
    throw new RuntimeException("Missing fixture: $needle");
}
$root = sys_get_temp_dir() . '/magelens-php-report-' . bin2hex(random_bytes(6));
mkdir($root . '/original/app/code/Fixture', 0777, true);
mkdir($root . '/runtime/app/code/Fixture', 0777, true);
try {
    $source = <<<'PHTML'
<?php
declare(strict_types=1);
$label = 'visible';
if ($label === 'hidden') {
    $label = 'never-php';
}
if (false) {
    $label = 'dead-php';
}
?>
<section>Static markup</section>
<script>
function unusedBrowserFunction() {
    return 'never-javascript';
}
</script>
<p><?= $label ?></p>
<?php
// This comment is not executable.
$multiline = strtoupper(
    $label
);
echo $multiline;
$classes = array_filter(array_map(static fn(mixed $value): ?string => match (true) {
    is_object($value) => $value::class,
    default => null,
}, [new stdClass, 1]), static fn(?string $class): bool => $class !== null);
PHTML;
    $sources = [
        'app/code/Fixture/mixed.phtml' => $source,
        'app/code/Fixture/unused.phtml' => "<?php\n\$unused = 'unvisited';\n?>\n<script>window.unused = true;</script>\n",
        'app/code/Fixture/static.phtml' => "<div>Only markup</div>\n",
        'app/code/Fixture/only.php' => "<?php\n\$plain = 'php';\necho \$plain;\n",
    ];
    $scope = $hashes = [];
    foreach ($sources as $relative => $text) {
        file_put_contents($root . '/original/' . $relative, $text);
        file_put_contents($root . '/runtime/' . $relative,
            str_replace('<script>', '<script>window.__mtcTemplateHit = function() {};', $text));
        $scope[$root . '/runtime/' . $relative] = true;
        $hashes['src/' . $relative] = hash('sha256', $text);
    }
    $mixed = $root . '/runtime/app/code/Fixture/mixed.phtml';
    pcov\start();
    ob_start();
    include $mixed;
    include $root . '/runtime/app/code/Fixture/static.phtml';
    include $root . '/runtime/app/code/Fixture/only.php';
    ob_end_clean();
    pcov\stop();
    $raw = pcov\collect(pcov\inclusive, array_keys($scope));
    check(isset($raw[$mixed]), 'PCOV did not collect the fixture');
    $matchLines = [lineOf($source, '$classes = array_filter'), lineOf($source, '}, [new stdClass')];
    foreach ($matchLines as $line) check(($raw[$mixed][$line] ?? 0) > 0, "PCOV missed match boundary $line");
    check($classes === [stdClass::class], 'Match fixture did not execute its callbacks');
    $coverage = Php\reportData($scope, $raw, $hashes, 'Playwright HTTP fixture', $root . '/original', $root . '/runtime');
    $data = $coverage->getData()->lineCoverage();

    // Exercise the same native record boundary as the request collector.
    $run = str_repeat('a', 32);
    $deployment = str_repeat('b', 64);
    $state = ['identity' => ['id' => $deployment], 'manifest' => null,
        'scope' => pcov_manifest_source_inventory(array_keys($scope)), 'records' => 'compressed'];
    mkdir("$root/requests");
    $attempt = str_repeat('c', 32);
    Php\exportRecord("$root/requests/request", $run, $state, ['attempt' => $attempt, 'xml' => ['run' => $run]]);
    $records = Php\mergeRecords("$root/requests", $run, $state, $deployment);
    $attributed = Php\reportDataByTest($scope, $records['byAttempt'], $hashes, "$root/original", "$root/runtime")->getData();
    check(array_values($attributed->testIds()) === [$attempt], 'Lost the request owner');
    check($attributed->lineCoverage() == $data, 'Compressed attribution differs from aggregate lines');

    $lines = $data[$root . '/original/app/code/Fixture/mixed.phtml'];
    check(!empty($lines[lineOf($source, "\$label = 'visible'")]), 'Executed PHP is missing');
    $unexecuted = lineOf($source, "\$label = 'never-php'");
    check(($lines[$unexecuted] ?? null) === [], 'Unexecuted PHP is missing or marked covered');
    check(!array_key_exists(lineOf($source, 'dead-php'), $lines), 'Dead PHP line counted');
    check(!empty($lines[lineOf($source, '<p><?=')]), 'PHP embedded in markup is missing');
    check(!empty($lines[lineOf($source, '$multiline =')]), 'Multiline PHP is missing');
    foreach (['Static markup', '<script>', 'unusedBrowserFunction', 'never-javascript', '</script>', '// This comment'] as $needle) {
        check(!array_key_exists(lineOf($source, $needle), $lines), "Non-PHP line counted: $needle");
    }
    check($data[$root . '/original/app/code/Fixture/static.phtml'] === [], 'Markup-only file has PHP lines');
    check(($data[$root . '/original/app/code/Fixture/unused.phtml'][2] ?? null) === [], 'Unvisited PHP is missing from denominator');
    check(!empty($data[$root . '/original/app/code/Fixture/only.php'][2]), 'PHP-only file is missing');
    $report = $coverage->getReport();
    (new Facade)->process($report, $root . '/report');
    $xml = (new Clover)->process($report);
    check(str_contains($xml, '/original/app/code/Fixture/unused.phtml'), 'Unvisited file absent from Clover');
    $html = file_get_contents($root . '/report/mixed.phtml.html');
    check(!str_contains($html, '__mtcTemplateHit'), 'HTML shows injected instrumentation');
    check(str_contains($html, 'Playwright HTTP fixture'), 'Runner label is missing');
    check(str_contains($html, 'never-javascript'), 'Original source is not displayed');
    $node = new SimpleXMLElement($xml);
    $cloverFile = $node->xpath('//file[@name="' . $mixed . '"]');
    // Reports must use original paths, not disposable runtime paths.
    check($cloverFile === [], 'Clover leaked the runtime path');
    $cloverFile = $node->xpath('//file[@name="' . $root . '/original/app/code/Fixture/mixed.phtml"]');
    check(count($cloverFile) === 1, 'Original fixture missing from Clover');
    $dom = new DOMDocument;
    @$dom->loadHTML($html);
    $xpath = new DOMXPath($dom);
    foreach ($matchLines as $line) {
        check(!empty($lines[$line]), "PHP data lost match boundary $line");
        $cloverLine = $cloverFile[0]->xpath('line[@num="' . $line . '" and @type="stmt"]');
        check(count($cloverLine) === 1 && (int) $cloverLine[0]['count'] > 0, "Clover lost match boundary $line");
        $htmlLine = $xpath->query('//*[@id="' . $line . '"]/ancestor::tr[contains(@class, "covered-by-")]');
        check($htmlLine->length === 1, "HTML lost covered match boundary $line");
    }
    $reported = (int) $node->project->metrics['statements'];
    check($reported === array_sum(array_map('count', $data)), 'Clover denominator differs from filtered data');
    // Per-test data expands lines exactly as the aggregate does, and lists the tests of each line.
    $only = $root . '/runtime/app/code/Fixture/only.php';
    $byTestData = Php\reportDataByTest($scope, ['first' => [$mixed => $raw[$mixed]], 'second' => [$only => $raw[$only]],
        'unattributed' => [$mixed => $raw[$mixed]]], $hashes, $root . '/original', $root . '/runtime')->getData();
    $byTest = $byTestData->lineCoverage();
    foreach ($data as $file => $fileLines) {
        foreach ($fileLines as $line => $tests) {
            check((($byTest[$file][$line] ?? []) !== []) === ($tests !== []), "Per-test data differs from the aggregate at $file:$line");
        }
    }
    $testIds = $byTestData->testIds();
    $testsOf = static fn(array $tests): array => array_map(static fn(int $index): string => $testIds[$index], array_keys($tests));
    check($testsOf($byTest[$root . '/original/app/code/Fixture/mixed.phtml'][$matchLines[0]]) === ['first', 'unattributed'],
        'Per-test data lost the tests of a line');
    check($testsOf($byTest[$root . '/original/app/code/Fixture/only.php'][2]) === ['second'], 'Per-test data mixed up files');
    // Native manifest records carry executed lines only; their per-test data covers the same lines.
    $executed = array_filter($raw[$mixed], static fn(int $hit): bool => $hit > 0);
    $hitOnly = Php\reportDataByTest($scope, ['first' => [$mixed => $executed]], $hashes, $root . '/original', $root . '/runtime')
        ->getData()->lineCoverage()[$root . '/original/app/code/Fixture/mixed.phtml'];
    check(array_keys(array_filter($hitOnly)) === array_keys(array_filter($lines)), 'Hit-only records cover different lines');
    $tokens = Php\phpTokenLines("<?php\r\n/* comment */\r\necho 'yes';\r\n?>\r\n<script>never()</script>");
    check(array_keys($tokens) === [3], 'CRLF/comment/tag handling is incorrect');
    file_put_contents($root . '/original/app/code/Fixture/mixed.phtml', $source . "\n<?php echo 'changed'; ?>");
    try {
        Php\reportData($scope, $raw, $hashes, 'fixture', $root . '/original', $root . '/runtime');
        throw new RuntimeException('Changed original source was accepted');
    } catch (RuntimeException $error) {
        check(str_contains($error->getMessage(), 'missing or changed'), $error->getMessage());
    }
    // Fast mode stores records compressed: they must load, bootstrap a manifest and merge exactly as raw records.
    $environment = str_repeat('e', 64);
    $exported = static function (string $name, ?string $manifest) use ($root, $scope, $mixed, $environment): void {
        pcov\start();
        ob_start();
        include $mixed;
        ob_end_clean();
        pcov\stop();
        check(pcov\export("$root/raw/$name.pcov", $manifest, $environment, pcov\inclusive, array_keys($scope)) !== false, "PCOV did not export $name");
        copy("$root/raw/$name.pcov", "$root/compressed/$name.pcov");
        Php\compressRecord("$root/compressed/$name.pcov");
    };
    mkdir("$root/raw");
    mkdir("$root/compressed");
    $exported('full', null);
    $rawRecords = Php\recordPaths("$root/raw", null);
    $compressedRecords = Php\recordPaths("$root/compressed", 'compressed');
    check(pcov_record_load($rawRecords['full']) === pcov_record_load($compressedRecords['full']), 'Compressed record loads differently');
    pcov_manifest_bootstrap("$root/raw.manifest", $environment, array_values($rawRecords));
    pcov_manifest_bootstrap("$root/compressed.manifest", $environment, array_values($compressedRecords));
    check(pcov_record_load("$root/raw.manifest")['records'] === pcov_record_load("$root/compressed.manifest")['records'],
        'Compressed records bootstrap a different manifest');
    unlink("$root/raw/full.pcov");
    unlink("$root/compressed/full.pcov.gz");
    $exported('hits', "$root/raw.manifest");
    $merged = static fn(string $storage): array => pcov_manifest_merge("$root/raw.manifest",
        array_values(Php\recordPaths("$root/$storage", $storage)));
    $rawMerge = $merged('raw');
    check($rawMerge['coverage_complete'] && $rawMerge['coverage'] === $merged('compressed')['coverage'], 'Compressed records merge differently');
    echo "PASS: real PCOV hits, PHP-only lines, original source HTML, mixed lines, unvisited files and changed-source rejection.\n";
} finally {
    $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($files as $file) $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
    rmdir($root);
}
