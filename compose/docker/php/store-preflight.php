<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

require '/var/www/html/app/bootstrap.php';
$om = Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
if ($om->get(Magento\Framework\App\State::class)->getMode() !== 'developer') {
    throw new RuntimeException('Coverage of an existing store requires developer mode.');
}
$cache = $om->get(Magento\Framework\App\Cache\StateInterface::class);
foreach (['full_page', 'block_html'] as $type) {
    if ($cache->isEnabled($type)) throw new RuntimeException("Disable the $type cache before attaching.");
}
$store = $om->get(Magento\Store\Model\StoreManagerInterface::class)->getDefaultStoreView();
if (!$store) throw new RuntimeException('The project has no default storefront.');
$config = $om->get(Magento\Framework\App\Config\ScopeConfigInterface::class);
foreach (['dev/js/merge_files', 'dev/js/minify_files', 'dev/js/enable_js_bundling', 'dev/template/minify_html',
    'dev/css/minify_files', 'dev/css/merge_css_files', 'dev/static/sign'] as $setting) {
    if ($config->isSetFlag($setting, 'store', $store)) throw new RuntimeException("Disable $setting before attaching.");
}
$url = $store->getBaseUrl(Magento\Framework\UrlInterface::URL_TYPE_WEB, true);
if (!filter_var($url, FILTER_VALIDATE_URL) || parse_url($url, PHP_URL_SCHEME) !== 'https'
    || parse_url($url, PHP_URL_USER) !== null || parse_url($url, PHP_URL_PASS) !== null
    || parse_url($url, PHP_URL_QUERY) !== null || parse_url($url, PHP_URL_FRAGMENT) !== null) {
    throw new RuntimeException('Configure an HTTPS storefront base URL.');
}
$domain = strtolower((string) (getenv('MAGELENS_STORE_DOMAIN') ?: getenv('TRAEFIK_DOMAIN')));
$host = strtolower((string) parse_url($url, PHP_URL_HOST));
if ($domain === '' || ($host !== $domain && !str_ends_with($host, '.' . $domain))) {
    throw new RuntimeException('The storefront base URL must belong to the selected project domain.');
}
echo $url, "\n";
