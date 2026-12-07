<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
$hooks = dirname(getenv('MAGELENS_XML_HOOKS') ?: (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php');
require $hooks . '/xml-recorder.php';

use MageLens\XmlCoverage\Recorder;

// A store or website created during collection is not in the run-start
// manifest (#139). Its reads are recorded as unmeasured, not as a failure.
$path = 'catalog/frontend/grid_per_page';
$key = 'stores/existing_store';
$manifest = [
    'run' => 'example',
    'id' => 'example',
    'paths' => ['catalog' => false, 'catalog/frontend' => false, $path => true],
    'scopes' => ['default' => ['' => ''], 'stores' => ['1' => 'existing_store'], 'websites' => ['1' => 'base']],
    'scopeCodes' => ['stores' => ['existing_store' => true], 'websites' => ['base' => true]],
    'originScopes' => [$key => [$path => 'example-origin']],
    'valueHashes' => [$key => [$path => hash('sha256', json_encode('12'))]],
];
$reset = static function () use ($manifest): void {
    foreach (['events', 'errors', 'addedScopes'] as $property) {
        // Before the fix the recorder has no addedScopes; the test then fails on the read itself.
        if (property_exists(Recorder::class, $property)) (new ReflectionProperty(Recorder::class, $property))->setValue(null, []);
    }
    (new ReflectionProperty(Recorder::class, 'manifest'))->setValue(null, $manifest);
};

$reset();
Recorder::read('12', $path, 'store', 'existing_store');
Recorder::read('12', $path, 'store', 1);
Recorder::read('12', $path, 'store', new class { public function getCode(): string { return 'existing_store'; } });
$data = Recorder::finish(true);
if (count($data['events']) !== 1 || $data['events'][0]['hits'] !== 3 || $data['events'][0]['type'] !== 'config-read' || isset($data['addedScopes'])) {
    throw new RuntimeException('Reads in a run-start store by code, ID and object must stay config-read hits without added scopes');
}

$reset();
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read('12', $path, 'store', 'added_during_test');
Recorder::read(['grid_per_page' => '12'], 'catalog/frontend', 'stores', 'added_during_test');
Recorder::read('12', $path, 'store', 7);
Recorder::read('12', $path, 'website', 'added_website');
Recorder::read('12', $path, 'website', '9');
Recorder::read('12', $path, 'store', new class { public function getCode(): string { return 'added_object'; } });
Recorder::read('12', $path, 'store', 'existing_store');
$data = Recorder::finish(true);
$expected = [
    ['family' => 'config', 'path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_during_test']],
    ['family' => 'config', 'path' => 'catalog/frontend', 'scope' => ['type' => 'stores', 'code' => 'added_during_test']],
    ['family' => 'config', 'path' => $path, 'scope' => ['type' => 'stores', 'id' => '7']],
    ['family' => 'config', 'path' => $path, 'scope' => ['type' => 'websites', 'code' => 'added_website']],
    ['family' => 'config', 'path' => $path, 'scope' => ['type' => 'websites', 'id' => '9']],
    ['family' => 'config', 'path' => $path, 'scope' => ['type' => 'stores', 'code' => 'added_object']],
];
if (($data['addedScopes'] ?? null) !== $expected) {
    throw new RuntimeException('Reads in added scopes must be recorded once per path and scope: ' . json_encode($data['addedScopes'] ?? null));
}
if (count($data['events']) !== 1 || $data['events'][0]['requestedScope'] !== ['type' => 'stores', 'code' => 'existing_store']) {
    throw new RuntimeException('Added scopes must not hide the evidence of run-start scopes in the same request');
}

// Scope types outside default, websites and stores still fail the request.
$reset();
Recorder::read('12', $path, 'group', 'added_during_test');
try {
    Recorder::finish(true);
    throw new LogicException('An unknown scope type must fail XML collection');
} catch (RuntimeException $error) {
    if ($error->getMessage() !== 'Cannot attribute configuration read') throw $error;
}
echo "Configuration reads in added store scopes passed.\n";
