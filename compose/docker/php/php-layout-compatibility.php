<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use Magento\Framework\View\Page\Config\Structure;
use function OpenTelemetry\Instrumentation\hook;

// Configuration cache entries can be written by warm-up and ordinary CLI requests.
if (is_file('/application/docker/php/xml-config-cache.php')) {
    require_once '/application/docker/php/xml-config-cache.php';
    \MageLens\XmlCoverage\ConfigCache::register();
}

if (PHP_VERSION_ID < 80500) return;

// Magento's layout schema permits these names to be omitted. PHP 8.4
// stored them under the empty string key. Preserve that key on PHP 8.5.
(static function (): void {
    foreach (['setMetadata' => 0, 'setElementAttribute' => 1] as $method => $name) {
        if (!hook(Structure::class, $method,
            static fn($structure, array $params): ?array =>
                array_key_exists($name, $params) && $params[$name] === null ? [$name => ''] : null
        )) {
            throw new RuntimeException("Cannot initialize PHP layout compatibility for $method");
        }
    }
})();
