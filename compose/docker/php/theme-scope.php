<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);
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
$themes = [$design->getDesignTheme()];
foreach ($om->get(Magento\Store\Model\StoreManagerInterface::class)->getStores() as $store) {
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
