<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once ($argv[2] ?? '/opt/php-coverage') . '/index.php';

Php\runFixtureHooks($argv[1] ?? '', static function (): iterable {
    foreach (Php\readJson('/application/project.json')['modules'] as $module) {
        yield $module['name'] => $module['root'] . '/Test/MageLens/hooks.php';
    }
}, optional: true, label: 'Project');
