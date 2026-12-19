<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */
declare(strict_types=1);
namespace MageLens\XmlCoverage;

enum CronExpressionSource
{
    case Literal;
    case ConfigPath;
    case Fallback;
    case Missing;
    case Unknown;
}

final readonly class CronResolution
{
    private function __construct(public CronExpressionSource $source, public ?string $expression = null) {}

    public static function resolve(array $job, ?array $lookup): self
    {
        $literal = $job['schedule'] ?? null;
        if (!isset($job['config_path'])) return new self(CronExpressionSource::Literal, $literal);
        if (($lookup['job'] ?? null) !== $job) return new self(CronExpressionSource::Unknown);

        // Magento uses the literal only when the store lookup is falsey.
        $value = $lookup['value'];
        if (is_string($value) && $value) return new self(CronExpressionSource::ConfigPath, $value);
        if ($value) return new self(CronExpressionSource::Unknown);
        if ($literal) return new self(CronExpressionSource::Fallback);
        return new self(CronExpressionSource::Missing);
    }
}

final readonly class CronProvenance
{
    private const FIELDS = [
        'handler' => ['name', 'instance', 'method'],
        'schedule' => ['name', 'schedule', 'config_path'],
        'config_path' => ['name', 'config_path'],
    ];

    public static function markOverrides(array &$displaced, array $changes): void
    {
        foreach ($changes as $group => $jobs) foreach ((array) $jobs as $code => $job) {
            foreach (self::FIELDS as $kind => $fields) {
                if (!is_array($job) || array_intersect($fields, array_keys($job))) {
                    $displaced[$group][$code][$kind] = true;
                }
            }
        }
    }

    public function __construct(private ?array $origin) {}

    public static function matchesSchedule(string $code, array $job, array $target): bool
    {
        $kind = $target['kind'];
        if ($kind === 'schedule' && isset($job['config_path'])) return false;
        return ($job['name'] ?? null) === $code && ($job[$kind] ?? null) === $target['value'];
    }

    public function schedule(string $group, string $code, array $job, array $target): ?array
    {
        return $this->limitation($group, $code, $target['kind'], self::matchesSchedule($code, $job, $target));
    }

    public function handler(string $group, string $code, array $binding, array $target, ?array $selected = null): ?array
    {
        $matches = ($selected === null || $selected === $binding)
            && ($binding['instance'] ?? null) === $target['instance']
            && ($binding['method'] ?? null) === $target['method'];
        return $this->limitation($group, $code, 'handler', $matches);
    }

    private function limitation(string $group, string $code, string $kind, bool $matches): ?array
    {
        $origin = $this->origin;
        if ($origin === null) return ['ambiguous', 'The effective cron configuration provider is unmeasured'];
        if (!$matches || isset($origin['displaced'][$group][$code][$kind])) {
            return ['displaced', 'Native cron configuration or runtime dispatch replaced the XML binding'];
        }
        if ($origin['fresh'] ?? false) return null;
        if ($origin['sawRead'] ?? false) {
            return ['ambiguous', 'The native cron reader did not confirm the original configuration providers'];
        }
        return ['cache-only', 'This process did not verify the original cron configuration providers'];
    }
}

final class CronSchedule
{
    private ?array $lookup = null;

    public function __construct(
        public readonly string $code,
        private readonly array $job,
        public readonly array $target,
        private readonly ?array $limitation
    ) {}

    public function lookup(array $job, mixed $value): void
    {
        $this->lookup = compact('job', 'value');
    }

    public function outcome(?array $evaluation): ?array
    {
        // Path provenance matters even when Magento skips saveSchedule entirely.
        if ($evaluation === null) return $this->target['kind'] === 'config_path' ? $this->limitation : null;
        if ($this->limitation) return $this->limitation;

        $resolution = CronResolution::resolve($this->job, $this->lookup);
        if ($resolution->source === CronExpressionSource::Unknown) {
            return ['ambiguous', 'The native cron configuration lookup could not be verified'];
        }
        if (in_array($resolution->source, [CronExpressionSource::Missing, CronExpressionSource::Fallback], true)) return null;

        $expression = $resolution->expression;
        if ($evaluation['saved'] !== $expression || $evaluation['created'] !== $expression
            || $evaluation['parts'] !== preg_split('#\s+#', $expression, -1, PREG_SPLIT_NO_EMPTY)) {
            return ['displaced', 'The evaluated cron expression differs from the resolved schedule'];
        }
        return ['observed'];
    }
}
