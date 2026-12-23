<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

function storefrontProfile(object $theme): string
{
    while ($theme) {
        if ($theme->getFullPath() === 'frontend/Hyva/default-csp') return 'hyva';
        $theme = $theme->getParentTheme();
    }
    return 'luma';
}

if (realpath($_SERVER['SCRIPT_FILENAME']) !== __FILE__) return;
require '/var/www/html/app/bootstrap.php';
$om = Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
$admin = Magento\Framework\App\Area::AREA_ADMINHTML;
$om->get(Magento\Framework\App\State::class)->setAreaCode($admin);
// Apply the same area-specific design plugins as an Admin request.
$area = $om->get(Magento\Framework\App\AreaList::class)->getArea($admin);
$area->load(Magento\Framework\App\Area::PART_CONFIG);
$area->load(Magento\Framework\App\Area::PART_DESIGN);
$design = $om->get(Magento\Framework\View\DesignInterface::class);
$factory = $om->get(Magento\Framework\View\Design\Theme\FlyweightFactory::class);
$registrar = $om->get(Magento\Framework\Component\ComponentRegistrar::class);
$stores = $om->get(Magento\Store\Model\StoreManagerInterface::class);
if (($argv[1] ?? '') === '--profile') {
    $id = $design->getConfigurationDesignTheme('frontend', ['store' => $stores->getDefaultStoreView()]);
    echo storefrontProfile($factory->create($id, 'frontend')), "\n";
    exit;
}
$themes = [$design->getDesignTheme()];
foreach ($stores->getStores() as $store) {
    if ($store->getIsActive()) {
        $themes[] = $factory->create($design->getConfigurationDesignTheme('frontend', ['store' => $store]), 'frontend');
    }
}
$roots = [];
$project = is_file('/application/project.json') ? json_decode(file_get_contents('/application/project.json'), true, flags: JSON_THROW_ON_ERROR) : [];
$configuredRoots = $project['mountRoots'] ?? $project['roots'] ?? [];
foreach ($themes as $theme) {
    while ($theme) {
        $directory = $registrar->getPath(Magento\Framework\Component\ComponentRegistrar::THEME, $theme->getFullPath());
        if ($directory && (str_starts_with($directory, BP . '/app/design/')
            || in_array(substr($directory, strlen(BP) + 1), $configuredRoots, true))) {
            $roots[] = substr($directory, strlen(BP) + 1);
        }
        $theme = $theme->getParentTheme();
    }
}
$roots = array_values(array_unique($roots));
sort($roots);
echo json_encode($roots, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
