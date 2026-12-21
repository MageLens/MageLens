<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\Compatibility\Model;

use Magento\Eav\Model\Entity\Attribute\Option;

final class GetterLoad
{
    public static function options(): array
    {
        $seed = (new \ReflectionClass(Option::class))->newInstanceWithoutConstructor();
        $seed->setAttributeId(140);
        $options = [];
        for ($index = 0; $index < 31000; $index++) $options[] = clone $seed;
        return $options;
    }

    public static function scan(array $options): array
    {
        $reads = $checksum = 0;
        foreach ($options as $option) {
            for ($id = 1; $id <= 225; $id++) {
                $reads++;
                $actual = $option->getAttributeId();
                if ($actual === $id) {
                    $checksum += $actual;
                    break;
                }
            }
        }
        return compact('reads', 'checksum');
    }
}
