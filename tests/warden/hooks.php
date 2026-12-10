<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);

$fixture = '/var/www/html/var/magelens-warden-fixture';
if ($argv[1] === 'prepare') {
    if (file_put_contents($fixture, 'active') === false) exit(1);
    echo '{}';
}
if ($argv[1] === 'cleanup' && is_file($fixture) && !unlink($fixture)) exit(1);
