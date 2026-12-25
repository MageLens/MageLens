<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

// Give the installed packages' original templates a local, measurable theme root.
function installShoppingTheme(string $root, string $profile, string $platform): void
{
    $parent = ['luma' => 'Magento/luma', 'hyva' => 'Hyva/default-csp'][$profile] ?? throw new InvalidArgumentException('Unknown theme.');
    $vendor = ['magento' => 'magento', 'mageos' => 'mage-os'][$platform] ?? throw new InvalidArgumentException('Unknown platform.');
    $name = 'Shopping/' . $profile;
    $directory = $root . '/app/design/frontend/' . $name;
    $files = [
        'theme.xml' => "<theme><title>Shopping ($parent)</title><parent>$parent</parent></theme>\n",
        'registration.php' => "<?php\nuse Magento\\Framework\\Component\\ComponentRegistrar;\n"
            . "ComponentRegistrar::register(ComponentRegistrar::THEME, 'frontend/$name', __DIR__);\n",
    ];
    foreach (['Wishlist' => 'templates', 'Catalog' => 'templates/product/compare'] as $module => $folder) {
        $package = $profile === 'hyva'
            ? "hyva-themes/magento2-default-theme-csp/Magento_$module"
            : "$vendor/module-" . strtolower($module) . '/view/frontend';
        $source = "$root/vendor/$package/$folder";
        if (!is_file("$source/sidebar.phtml") || realpath($source) !== $source) {
            throw new RuntimeException("Missing or linked package templates in $source.");
        }
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS)) as $file) {
            if ($file->isLink()) throw new RuntimeException("Linked template source $file.");
            if ($file->getExtension() !== 'phtml') continue;
            $relative = substr($file->getPathname(), strlen($source) + 1);
            $files["Magento_$module/$folder/$relative"] = file_get_contents($file->getPathname());
        }
    }

    $marker = '.magelens-demo';
    if (file_exists($directory) && (!is_file("$directory/$marker") || is_link("$directory/$marker"))) {
        throw new RuntimeException("Local theme $directory is already occupied.");
    }
    $files[$marker] = $parent . "\n";
    foreach ($files as $path => $content) {
        $target = "$directory/$path";
        for ($entry = $target; $entry !== $root; $entry = dirname($entry)) {
            if (is_link($entry)) throw new RuntimeException("Cannot install through symlink $entry.");
        }
        if ($content === false || (file_exists($target) && file_get_contents($target) !== $content)) {
            throw new RuntimeException("Check the installed package and local changes in $target.");
        }
    }
    foreach ($files as $path => $content) {
        $target = "$directory/$path";
        if (file_exists($target)) continue;
        if (!is_dir(dirname($target))) mkdir(dirname($target), 0755, true);
        if (file_put_contents($target, $content) !== strlen($content)) throw new RuntimeException("Cannot write $target.");
    }
}

if (realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    installShoppingTheme('/var/www/html', $argv[1], $argv[2]);
}
