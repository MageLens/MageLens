<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/php-coverage/report-contract.php';

Php\assertReportCoverage(
    compressed: true,
    metadata: static fn(string $run): array => ['xml' => ['run' => $run]],
);
