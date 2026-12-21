<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

use Magento\Framework\App\{Area, Bootstrap, State};
use Magento\Framework\DataObject;
use MageLens\Compatibility\Model\GetterLoad;
use MageLens\XmlCoverage\{LayoutCoverage, LayoutRegistryCoverage};

$counts = [0, 0];
$measuring = false;
if (isset($_SERVER['HTTP_X_APPLICATION_COVERAGE']) && !isset($_SERVER['HTTP_X_MAGELENS_UNCOUNTED'])) {
    foreach ([[LayoutCoverage::class, 'consumeArgument'], [LayoutRegistryCoverage::class, 'typeValueRead']] as $index => [$class, $method]) {
        if (!OpenTelemetry\Instrumentation\hook($class, $method,
            static function () use (&$counts, &$measuring, $index): void {
                if ($measuring) $counts[$index]++;
            })) throw new RuntimeException("Cannot count $class::$method");
    }
}
require '/var/www/html/app/bootstrap.php';
$objects = Bootstrap::create(BP, $_SERVER)->getObjectManager();
$objects->get(State::class)->setAreaCode(Area::AREA_WEBAPI_REST);
require BP . '/app/code/MageLens/Compatibility/Model/GetterLoad.php';

$options = GetterLoad::options();
$untracked = new DataObject(['id' => 140, 'label' => 'Untracked']);
$measuring = true;
$untracked->getId();
$started = hrtime(true);
$result = GetterLoad::scan($options);
$elapsed = hrtime(true) - $started;
$untracked->getLabel();
$measuring = false;

// Only aggregate data leaves the fixture. The headers let the harness assert
// native dispatch counts and confirm that all requests reuse one FPM worker.
header('Content-Type: application/json');
header('X-Fixture-Callbacks: ' . implode(',', $counts));
header('X-Fixture-Worker: ' . getmypid());
header('X-Fixture-Scan-Ns: ' . $elapsed);
echo json_encode($result, JSON_THROW_ON_ERROR);
