<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

// Run against the installed platform's real initial reader, merger and converter.
require '/var/www/html/app/bootstrap.php';
require '/application/docker/php/xml-data.php';
use MageLens\XmlCoverage\Xml;
$om = \Magento\Framework\App\Bootstrap::create(BP, $_SERVER)->getObjectManager();
$reader = $om->get(\Magento\Framework\App\Config\Initial\Reader::class);
$readDefaults = static function (array $sources) use ($reader) {
    $copy = clone $reader;
    (new ReflectionProperty($copy, '_scopePriorityScheme'))->setValue($copy, ['global']);
    (new ReflectionProperty($copy, '_fileResolver'))->setValue($copy, new class($sources) implements \Magento\Framework\Config\FileResolverInterface {
        public function __construct(private array $sources) {}
        public function get($filename, $scope = null) { return $this->sources; }
    });
    return $copy->read()['data']['default'];
};
$read = static fn(array $sources) => $readDefaults($sources)['journal']['title'];
$file = 'vendor/mage-os/module-usps/etc/config.xml';
$source = <<<'XML'
<config xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="urn:magento:module:Magento_Store:etc/config.xsd">
    <default><carriers><usps>
        <price_type>EPS</price_type>
        <price_type>COMMERCIAL</price_type>
    </usps></carriers></default>
</config>
XML;
$items = Xml::declarations($file, $source, 'config');
$ids = array_column($items, 'id', 'node');
$price = '/config/default/carriers/usps/price_type';
if (array_keys($ids) !== [$price . '[1]', $price . '[2]'] || count(array_unique($ids)) !== 2
    || array_column($items, 'path') !== ['carriers/usps/price_type', 'carriers/usps/price_type']
    || array_column($items, 'startLine') !== [3, 4] || array_column($items, 'endLine') !== [3, 4]) {
    throw new RuntimeException('Repeated configuration leaves lost their physical identity or source lines');
}
$effective = $readDefaults([$file => $source])['carriers']['usps']['price_type'];
$symbolic = Xml::symbolicSources([$file => $source], [$file => $ids]);
$origin = $readDefaults($symbolic['sources'])['carriers']['usps']['price_type'];
if ($origin !== match ($effective) { 'EPS' => $ids[$price . '[1]'], 'COMMERCIAL' => $ids[$price . '[2]'] }) {
    throw new RuntimeException('Repeated configuration origin differs from the native reader');
}

// Initial DOM imports and recursive merges handle identical siblings differently.
// Read each case through the platform twice and check the physical ID, even when
// equal values make the provider indistinguishable by value alone.
$base = '<price_type>BASE</price_type>';
$eps = '<price_type>EPS</price_type>';
$empty = '<price_type/>';
$tree = '<price_type><child>BASE</child></price_type>';
$override = '<price_type><child>EPS</child></price_type>';
$cases = [
    'trailing empty' => [[$base, $eps . $empty], 'EPS', 1, '[1]'],
    'repeated parents' => [[$base, $eps . '</usps><usps>' . $empty], 'EPS', 1, null],
    'leading empty' => [[$base, $empty . $eps], 'EPS', 1, '[2]'],
    'unchanged' => [[$base, $empty . $empty], 'BASE', 0, ''],
    'same value' => [[$eps, $eps . $empty], 'EPS', 1, '[1]'],
    'last populated' => [[$base, $eps . $eps . $empty], 'EPS', 1, '[2]'],
    'later provider' => [[$base, $eps . $empty, $base], 'BASE', 2, ''],
    'empty baseline' => [[$empty, $empty . $eps], 'EPS', 1, '[2]'],
    'initial siblings' => [[$empty . $eps], 'EPS', 0, '[2]'],
    'subtree retained' => [[$tree, $eps . $empty], ['child' => 'BASE'], 0, '/child'],
    'subtree first' => [[$tree, $override . $eps], ['child' => 'EPS'], 1, '[1]/child'],
    'subtree last' => [[$tree, $eps . $override], ['child' => 'EPS'], 1, '[2]/child'],
    'empty to subtree' => [[$empty, $override], ['child' => 'EPS'], 1, '/child'],
    'ambiguous empties' => [[$empty, $empty . $empty], null, null, null],
    'imported trailing empty' => [[$eps . $empty], null, null, null],
];
$prices = static fn(array $sources) => $readDefaults($sources)['carriers']['usps']['price_type'];
foreach ($cases as $label => [$providers, $expected, $owner, $suffix]) {
    $sources = $known = [];
    foreach ($providers as $index => $leaves) {
        $name = "provider$index.xml";
        $xml = preg_replace('~<price_type>.*</price_type>~s', $leaves, $source);
        $sources[$name] = $xml;
        $known[$name] = array_column(Xml::declarations($name, $xml, 'config'), 'id', 'node');
    }
    $symbolic = Xml::symbolicSources($sources, $known);
    $origin = $prices($symbolic['sources']);
    if ($prices($sources) !== $expected) throw new RuntimeException("Unexpected native price for $label");
    if ($owner === null) {
        foreach ($known as $nodes) foreach ($nodes as $node => $id) {
            if ($origin !== null || !isset($symbolic['unmeasured'][$node])) throw new RuntimeException("Ambiguous origin for $label");
        }
        continue;
    }
    $physical = $suffix === null ? '/config/default/carriers/usps[1]/price_type' : $price . $suffix;
    $id = $known["provider$owner.xml"][$physical];
    if ($origin !== (is_array($expected) ? ['child' => $id] : $id) || isset($symbolic['unmeasured'][$physical])) {
        throw new RuntimeException("Incorrect physical declaration for $label");
    }
}
// Reversing the providers imports both siblings before the override. Native
// lookup rejects multiple matches, and the symbolic reader must do the same.
$reversed = ['one.xml' => str_replace('<price_type>COMMERCIAL</price_type>', $empty, $source),
    'two.xml' => preg_replace('~<price_type>.*</price_type>~s', $base, $source)];
foreach ([$reversed, Xml::symbolicSources($reversed, [])['sources']] as $providers) {
    try {
        $prices($providers);
        throw new RuntimeException('Unexpected resolution of multiple native matches');
    } catch (\Magento\Framework\Exception\LocalizedException $error) {
        if (!str_contains($error->getMessage(), 'More than one node matching the query: ' . $price)) throw $error;
    }
}

$shapes = [
    'text' => '%s', 'text-comment' => '%s<!-- explanation -->', 'comment-text' => '<!-- explanation -->%s',
    'cdata' => '<![CDATA[%s]]>', 'spaced-cdata' => "\n<![CDATA[%s]]>\n",
    'cdata-comment' => '<![CDATA[%s]]><!-- explanation -->', 'comment-cdata' => '<!-- explanation --><![CDATA[%s]]>',
    'text-cdata' => '%1$s<![CDATA[%1$s]]>', 'cdata-text' => '<![CDATA[%1$s]]>%1$s',
    'two-cdata' => '<![CDATA[%1$s]]><![CDATA[%1$s]]>', 'split-cdata' => '<![CDATA[%1$s]]><!-- split --><![CDATA[%1$s]]>', 'whitespace' => ' ',
    'comment-only' => '<!-- explanation -->', 'empty-cdata' => '<![CDATA[]]>', 'empty' => ''
];
$node = '/config/default/journal/title';
$one = hash('sha256', 'one'); $two = hash('sha256', 'two');
$known = ['one.xml' => [$node => $one], 'two.xml' => [$node => $two]];
$wrap = static fn($value) => '<config><default><journal><title>' . $value . '</title></journal></default></config>';
$checked = 0;
foreach ($shapes as $first => $left) foreach ($shapes as $second => $right) {
    $sources = ['one.xml' => $wrap(sprintf($left, 'old')), 'two.xml' => $wrap(sprintf($right, 'new'))];
    $originals = $sources;
    $actual = $read($sources);
    $symbolic = Xml::symbolicSources($sources, $known);
    $origin = $read($symbolic['sources']);
    if (isset($symbolic['unmeasured'][$node])) {
        if ($origin !== $actual) throw new RuntimeException("Unmeasured input changed for $first/$second");
    } else {
        $expected = match (true) {
            is_string($actual) && str_contains($actual, 'old') && !str_contains($actual, 'new') => $one,
            is_string($actual) && str_contains($actual, 'new') && !str_contains($actual, 'old') => $two,
            $actual === null => $second === 'whitespace' ? $two : $one,
            default => throw new RuntimeException("Unexpected scalar for $first/$second")
        };
        if ($origin !== $expected) throw new RuntimeException("Wrong XML origin for $first/$second");
    }
    if ($sources !== $originals) throw new RuntimeException('Original XML source bytes changed');
    $checked++;
}
// A unique empty default remains measurable; adding a marker cannot affect a
// competing merge branch because no other declaration supplies this path.
$single = Xml::symbolicSources(['one.xml' => $wrap('')], $known);
if ($single['unmeasured'] || $read($single['sources']) !== $one) throw new RuntimeException('Unique empty default lost its origin');
foreach (['', ' '] as $empty) {
    $sources = ['one.xml' => $wrap($empty), 'two.xml' => $wrap('<child>new</child>')];
    $withChild = $known; $withChild['two.xml'][$node . '/child'] = $two;
    $symbolic = Xml::symbolicSources($sources, $withChild);
    if (!isset($symbolic['unmeasured'][$node]) || $read($sources) !== ['child' => 'new']
        || $read($symbolic['sources']) !== ['child' => $two]) throw new RuntimeException('Empty-to-subtree merge semantics changed');
}
echo "Real XML merger: $checked text/comment/CDATA combinations, repeated providers and unique empty defaults passed.\n";
