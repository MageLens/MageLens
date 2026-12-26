<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/php-coverage/index.php';

$collection = new Php\Collection();
match ($argv[1] ?? '') {
    'start' => $collection->start(),
    'stop' => $collection->stop(),
    default => throw new RuntimeException('Usage: collection.php start|stop'),
};
