<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

function readDemoJson(string $file): array
{
    $contents = @file_get_contents($file, false, stream_context_create(['http' => ['timeout' => 30]]));
    if ($contents === false) {
        throw new RuntimeException("Cannot read pinned demo data from $file.");
    }
    return json_decode($contents, true, flags: JSON_THROW_ON_ERROR);
}

$pins = readDemoJson(__DIR__ . '/../demo.lock.json');
$blogName = 'magefan/module-blog';
$samples = $pins['samples'];
$blogPin = $pins['blog'];
$companions = $pins['companions'];
$pinnedPackages = [$blogName => $blogPin] + $companions;
if ($pins['schema'] !== 1 || $samples['repository'] !== 'MageLens/SampleTests'
    || $blogPin['repository'] !== $blogName || !preg_match('/^v[0-9]+\.[0-9]+\.[0-9]+$/D', $samples['tag'])
    || !preg_match('/^[a-f0-9]{40}$/D', $samples['commit'])) {
    throw new RuntimeException('Invalid SampleTests or Blog pin in docker/demo.lock.json.');
}
foreach ($pinnedPackages as $name => $pin) {
    if (!preg_match('#^magefan/module-[a-z0-9-]+$#D', $name)
        || !preg_match('/^[0-9]+(\.[0-9]+){2,3}$/D', $pin['version'])
        || !preg_match('/^[a-f0-9]{40}$/D', $pin['commit'])) {
        throw new RuntimeException("Invalid package pin for $name in docker/demo.lock.json.");
    }
}

$mode = $argv[1];
if ($mode === '--pins') {
    printf("%s %s %s\n", $samples['commit'], $blogPin['commit'], $blogPin['version']);
    exit;
}

$root = '/var/www/html';
$composer = readDemoJson("$root/composer.json");
$blog = readDemoJson("$root/app/code/Magefan/Blog/composer.json");
$lock = readDemoJson("$root/composer.lock");
$installed = array_column(array_merge($lock['packages'], $lock['packages-dev'] ?? []), null, 'name');
if ($blog['name'] !== $blogName || $blog['version'] !== $blogPin['version']) {
    throw new RuntimeException('Unexpected Magefan Blog package in app/code.');
}

$dist = static fn(string $name, string $commit): array => [
    'type' => 'zip', 'url' => "https://codeload.github.com/$name/zip/$commit", 'reference' => $commit,
];
// Composer satisfies requirements without a second copy of the Blog module.
$blogPackage = [
    'name' => $blogName, 'version' => $blogPin['version'], 'type' => 'metapackage', 'require' => $blog['require'],
];
$repositoryKey = 'magelens-demo-blog';
if (in_array($mode, ['--check', '--record'], true)) {
    $repository = $composer['repositories'][$repositoryKey] ?? [];
    $matches = ($repository['type'] ?? null) === 'package' && (array_is_list($repository['package'] ?? [])
        ? in_array($blogPackage, $repository['package'], true) : false);
    foreach ($pinnedPackages as $name => $pin) {
        $package = $installed[$name] ?? [];
        $matches = $matches && ($composer['require'][$name] ?? null) === $pin['version']
            && ($package['version'] ?? null) === $pin['version'];
        $matches = $matches && ($name === $blogName
            ? ($package['type'] ?? null) === 'metapackage'
            : ($package['dist']['reference'] ?? null) === $pin['commit']
                && ($package['dist']['url'] ?? null) === $dist($name, $pin['commit'])['url']);
    }
    if ($mode === '--check') {
        exit((int) !$matches);
    }
    if (!$matches) {
        throw new RuntimeException('Composer did not resolve the revisions in docker/demo.lock.json.');
    }
    $revision = $argv[2] ?? '';
    if ($revision !== '' && !preg_match('/^[a-f0-9]{40}$/D', $revision)) {
        throw new RuntimeException('Invalid MageLens commit.');
    }
    echo json_encode(['magelens' => ['repository' => 'MageLens/MageLens', 'commit' => $revision ?: null],
        'pins' => $pins], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
    exit;
}
if ($mode !== '--configure') {
    throw new RuntimeException('Unknown demo Composer operation.');
}
if (($installed[$blogName]['type'] ?? 'metapackage') !== 'metapackage'
    || (isset($composer['require'][$blogName]) && !isset($composer['repositories'][$repositoryKey]))) {
    throw new RuntimeException('Composer already manages Magefan Blog. Use a separate MageLens project for --demo.');
}
$packages = [$blogPackage];
foreach ($companions as $name => $pin) {
    $package = readDemoJson("https://raw.githubusercontent.com/$name/{$pin['commit']}/composer.json");
    if (($package['name'] ?? null) !== $name || ($package['version'] ?? null) !== $pin['version']) {
        throw new RuntimeException("Unexpected package metadata for $name {$pin['version']} ({$pin['commit']}).");
    }
    $package['dist'] = $dist($name, $pin['commit']);
    unset($package['source']);
    $packages[] = $package;
}
$composer['repositories'] = [$repositoryKey => ['type' => 'package', 'package' => $packages]]
    + ($composer['repositories'] ?? []);
foreach ($pinnedPackages as $name => $pin) {
    $composer['require'][$name] = $pin['version'];
}
if (file_put_contents("$root/composer.json",
    json_encode($composer, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n") === false) {
    throw new RuntimeException('Cannot write the pinned demo requirements to composer.json.');
}
echo implode(' ', array_keys($pinnedPackages)), "\n";
