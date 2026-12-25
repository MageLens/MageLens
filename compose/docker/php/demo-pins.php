<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

$contents = @file_get_contents(__DIR__ . '/../demo.lock.json');
if ($contents === false) {
    throw new RuntimeException('Cannot read docker/demo.lock.json.');
}
$pins = json_decode($contents, true, flags: JSON_THROW_ON_ERROR);
$samples = $pins['samples'];
$blog = $pins['blog'];
$hyva = $pins['blogHyva'];
$tmpl = $pins['jqueryTmpl'];
if (!preg_match('/^[a-f0-9]{40}$/D', $tmpl['commit']) || !preg_match('/^[a-f0-9]{64}$/D', $tmpl['sha256'])) {
    throw new RuntimeException('Invalid jQuery tmpl pin in docker/demo.lock.json.');
}
if ($pins['schema'] !== 2 || $samples['repository'] !== 'MageLens/SampleTests'
    || !preg_match('/^v?[0-9]+\.[0-9]+\.[0-9]+$/D', $samples['tag'])
    || !preg_match('/^[a-f0-9]{40}$/D', $samples['commit'])) {
    throw new RuntimeException('Invalid SampleTests pin in docker/demo.lock.json.');
}
foreach (['mage-os-lab/module-blog' => $blog, 'mage-os-lab/module-blog-hyva' => $hyva] as $name => $pin) {
    if ($pin['repository'] !== $name || !preg_match('/^[0-9]+(\.[0-9]+){2,3}$/D', $pin['version'])
        || !preg_match('/^[a-f0-9]{40}$/D', $pin['commit'])) {
        throw new RuntimeException("Invalid package pin for $name in docker/demo.lock.json.");
    }
}

$mode = $argv[1];
if ($mode === '--pins') {
    printf("%s %s %s %s %s %s %s\n", $samples['commit'], $blog['commit'], $blog['version'], $hyva['commit'], $hyva['version'],
        $tmpl['commit'], $tmpl['sha256']);
    exit;
}
if ($mode !== '--record') {
    throw new RuntimeException('Unknown demo pin operation.');
}
$revision = $argv[2] ?? '';
if ($revision !== '' && !preg_match('/^[a-f0-9]{40}$/D', $revision)) {
    throw new RuntimeException('Invalid MageLens commit.');
}
echo json_encode(['magelens' => ['repository' => 'MageLens/MageLens', 'commit' => $revision ?: null],
    'pins' => $pins], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
