<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require '/opt/report/vendor/autoload.php';
require __DIR__ . '/manifest.php';
require_once __DIR__ . '/coverage-validation.php';

Php\reportCoverage('applicationIdentity', commands: true, html: true, attribution: true, omit: ['xml'],
    beforeMerge: 'coverageXmlCollection', failed: 'coverageFailedRecords',
    drift: static function (array $runData, array $previous, array $current): void {
        $cause = $previous['runtime'] !== $current['runtime'] ? 'PHP/PCOV runtime'
            : coverageDeploymentDifference($previous['deployment'], $current['deployment']);
        coverageValidation($runData, 'php', "Deployment changed during the suite: $cause. Rerun coverage against stable sources and configuration.");
    },
    validated: static function (array $runData): void {
        coverageValidation($runData, 'php', null);
        if (isset($runData['incomplete']['xmlCollection'])) {
            fwrite(STDERR, "PHP coverage is kept. The XML report will refuse this run.\n");
        }
    });
