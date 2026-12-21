<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
$hooks = dirname(getenv('MAGELENS_XML_HOOKS') ?: (require __DIR__ . '/project-root.php') . '/docker/php/xml-hooks.php');
require $hooks . '/xml-layout-runtime-hooks.php';
use MageLens\XmlCoverage\LayoutRuntimeHooks;
function checkRuntimeHook(bool $condition): void
{
    if (!$condition) throw new RuntimeException('Layout callback isolation assertion failed');
}
function nativeCallbackBoundary(Closure $callback, object $subject, object $error): object
{
    $callback($subject, $error);
    return $subject;
}
$case = $argv[1] ?? 'healthy';
if ($case === 'receiver') {
    class FixtureReceiver {
        public function read(string $value): string
        {
            if ($value === 'throw') throw new LogicException('native exception');
            return $value;
        }
    }

    $events = [];
    $receivers = new WeakMap();
    $post = static function (string $name) use (&$events): Closure {
        return static function ($receiver, array $params, $value, ?Throwable $error) use ($name, &$events): void {
            $events[] = [$name, get_class($receiver), $params[0], $value, $error?->getMessage()];
        };
    };
    checkRuntimeHook(LayoutRuntimeHooks::register(FixtureReceiver::class, 'read', null,
        LayoutRuntimeHooks::forReceiver($post('instance'), $receivers)));
    checkRuntimeHook(LayoutRuntimeHooks::register(FixtureReceiver::class, 'read', null, $post('all')));
    checkRuntimeHook(LayoutRuntimeHooks::register(FixtureReceiver::class, 'read', null,
        LayoutRuntimeHooks::forReceiver($post('class'), 'FixtureLateReceiver')));

    $plain = new FixtureReceiver();
    checkRuntimeHook($plain->read('before') === 'before');
    // Load the subclass after PHP has already initialized the shared method's observer.
    if (get_class($plain) === FixtureReceiver::class) {
        class FixtureLateReceiver extends FixtureReceiver {}
    }
    $loaded = new FixtureLateReceiver();
    $receivers[$loaded] = true;
    checkRuntimeHook($loaded->read('tracked') === 'tracked');
    unset($receivers[$loaded]);
    try {
        $loaded->read('throw');
        throw new RuntimeException('Expected application exception');
    } catch (LogicException $error) {
        checkRuntimeHook($error->getMessage() === 'native exception');
    }
    $receivers[$loaded] = true;
    $weak = WeakReference::create($loaded);
    unset($loaded);
    checkRuntimeHook($weak->get() === null && count($receivers) === 0);
    checkRuntimeHook($plain->read('after') === 'after');
    checkRuntimeHook($events === [
        ['all', FixtureReceiver::class, 'before', 'before', null],
        ['class', FixtureLateReceiver::class, 'tracked', 'tracked', null],
        ['all', FixtureLateReceiver::class, 'tracked', 'tracked', null],
        ['instance', FixtureLateReceiver::class, 'tracked', 'tracked', null],
        ['class', FixtureLateReceiver::class, 'throw', null, 'native exception'],
        ['all', FixtureLateReceiver::class, 'throw', null, 'native exception'],
        ['all', FixtureReceiver::class, 'after', 'after', null],
    ]);
    LayoutRuntimeHooks::assertHealthy();
    echo "Verified per-call receiver filtering, ordinary callbacks, native results and errors, and weak receiver lifetime.\n";
    exit;
}
if ($case === 'healthy') {
    $subject = new stdClass(); $error = new RuntimeException('private-native-error');
    $callback = LayoutRuntimeHooks::wrap(static function ($actual, $actualError) use ($subject, $error) {
        checkRuntimeHook($actual === $subject && $actualError === $error);
        $trace = LayoutRuntimeHooks::trace(DEBUG_BACKTRACE_IGNORE_ARGS, 2);
        checkRuntimeHook(count($trace) === 2 && $trace[1]['function'] === 'nativeCallbackBoundary');
        checkRuntimeHook(!isset($trace[0]['args']) && !isset($trace[1]['args']));
        return [0 => ['preserved' => $subject]];
    });
    checkRuntimeHook(nativeCallbackBoundary($callback, $subject, $error) === $subject);
    checkRuntimeHook(LayoutRuntimeHooks::wrap(null) === null);
    LayoutRuntimeHooks::assertHealthy();
    echo "Verified native caller identity, callback inputs and unchanged return values.\n";
    exit;
}
$calls = 0;
if ($case === 'throw') {
    $callback = LayoutRuntimeHooks::wrap(static function () use (&$calls) {
        $calls++;
        throw new Error('private-callback-error');
    });
    checkRuntimeHook($callback() === null && $callback() === null && $calls === 1);
} elseif ($case === 'depth') {
    $callback = null;
    $callback = LayoutRuntimeHooks::wrap(static function () use (&$calls, &$callback) {
        $calls++;
        return $callback();
    });
    checkRuntimeHook($callback() === null && $calls === 512);
} elseif ($case === 'trace-limit') {
    $callback = LayoutRuntimeHooks::wrap(static fn() => LayoutRuntimeHooks::trace(DEBUG_BACKTRACE_IGNORE_ARGS, 65));
    checkRuntimeHook($callback() === null);
} elseif ($case === 'location') {
    require $hooks . '/xml-layout-positions.php';
    $positions = new MageLens\XmlCoverage\LayoutPositionCoverage(static fn() => []);
    $original = (new ReflectionMethod($positions, 'revoke'))->getClosure($positions);
    $callback = LayoutRuntimeHooks::wrap($original);
    checkRuntimeHook($callback(null, ['private-callback-value'], []) === null);
} else throw new RuntimeException('Unknown layout callback test case');
try {
    LayoutRuntimeHooks::assertHealthy();
    throw new RuntimeException('Callback failure did not block publication');
} catch (RuntimeException $error) {
    checkRuntimeHook($case === 'location'
        ? preg_match('/^Layout runtime hook callback failed \[xml-layout-positions\.php:\d+; TypeError\]$/D', $error->getMessage()) === 1
        : $error->getMessage() === 'Layout runtime hook callback failed');
}
echo "Verified bounded callback failure blocks publication without private error data: $case.\n";
