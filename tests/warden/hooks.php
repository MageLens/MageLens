<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

$fixture = '/var/www/html/var/magelens-warden-fixture';
$action = $argv[1] ?? '';
if ($action === 'before') exit;
require '/var/www/html/app/bootstrap.php';
$objects = Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
$flags = $objects->get(Magento\Framework\FlagManager::class);
$key = 'magelens_warden_fixture';
switch ($action) {
    case 'prepare':
        $flags->saveFlag($key, 'active');
        if (file_put_contents($fixture, 'active') === false) exit(1);
        echo '{}';
        break;
    case 'cleanup':
        $flags->deleteFlag($key);
        if (is_file($fixture) && !unlink($fixture)) exit(1);
        break;
    case 'check-active':
        exit($flags->getFlagData($key) === 'active' ? 0 : 1);
    case 'check-clean':
        exit($flags->getFlagData($key) === null ? 0 : 1);
    default:
        exit(2);
}
