-- Copyright (c)  MageLens
-- SPDX-License-Identifier: Elastic-2.0
-- License: see LICENSE in the repository root.

-- Schema of coverage/report.sqlite, version 2 (docs/coverage.md#coverage-database).
-- The version increases when a table, column, view or documented value is removed,
-- renamed or changes meaning. Additions keep the version.
PRAGMA user_version = 2;

-- One row per collector. Check `status` before reading its records:
--   collected      records and hits of this collector are complete for the run
--   not_collected  the collector did not run or its data is not stored yet; no rows exist
--   inventory_only the eligible units are listed, but nothing was observed (template
--                  collection without observation records): records have no hits, and
--                  that is missing data, not uncovered code
--   in_progress    the run is still writing this collector (measurements are written
--                  while the run goes on); finished stages are final, others are not
-- A collected collector without hits means uncovered code, not missing data.
CREATE TABLE manifest (
    collector      TEXT PRIMARY KEY,   -- php, js, template, xml (as records.source_type), test-attribution and measurements
    schema_version INTEGER NOT NULL,
    run_id         TEXT NOT NULL,      -- shared by every report of the bundle
    generated_at   TEXT NOT NULL,      -- ISO 8601, UTC
    commit_sha     TEXT,               -- project Git commit, NULL outside a Git checkout
    status         TEXT NOT NULL CHECK (status IN ('collected', 'not_collected', 'inventory_only', 'in_progress')),
    scope          TEXT NOT NULL,      -- what the collector measures
    limitations    TEXT NOT NULL,      -- JSON array of {id, count, description}; [] when none
    export_paths   TEXT NOT NULL       -- JSON array of detailed exports, relative to the database
) STRICT;

-- One eligible unit per row, covered or not. Only collected units without a hit are uncovered.
CREATE TABLE records (
    record_id   INTEGER PRIMARY KEY,
    record_type TEXT NOT NULL,     -- line, statement, function, branch, template, declaration
    source_type TEXT NOT NULL,     -- php, js, template, xml; equals manifest.collector
    metric      TEXT NOT NULL,     -- a metric is the pair (source_type, metric); never total across pairs
    record_key  TEXT NOT NULL,     -- identity of the unit within its file and metric for this run's sources
    file_path   TEXT NOT NULL,     -- relative to the Magento root (src/)
    module_name TEXT NOT NULL,     -- name from etc/module.xml, design/<area>/<Vendor>/<theme> or vendor/<package>
    start_line  INTEGER,           -- NULL when the unit has no source position
    end_line    INTEGER,
    -- file_path leads so this index also serves lookups by file.
    UNIQUE (file_path, source_type, metric, record_key)
) STRICT;
CREATE INDEX records_by_module ON records (module_name, source_type, metric);

-- Positive observations only. hit_count is NULL where the collector records
-- that a unit ran but not how often (PHP lines).
CREATE TABLE hits (
    record_id INTEGER PRIMARY KEY REFERENCES records (record_id),
    hit_count INTEGER CHECK (hit_count IS NULL OR hit_count > 0)
) STRICT;

-- Test attribution, from coverage/attribution/. Filled only when manifest.status of
-- 'test-attribution' is 'collected'. Kept apart from hits: one unit is often reached by many tests.
-- One row per test attempt; a retry is a separate attempt of the same test.
CREATE TABLE attempts (
    attempt_id  INTEGER PRIMARY KEY,   -- start order within the run
    attempt_key TEXT NOT NULL UNIQUE,  -- the attempt ID that collectors recorded
    runner      TEXT NOT NULL,         -- cypress, playwright, cli
    spec        TEXT NOT NULL,         -- test file, relative to the project
    title_path  TEXT NOT NULL,         -- JSON array of titles below the spec
    test_name   TEXT NOT NULL,         -- titles joined with ' › '
    retry       INTEGER NOT NULL,
    project     TEXT,                  -- Playwright project
    started_at  TEXT NOT NULL,
    finished_at TEXT,                  -- NULL when the attempt did not finish
    outcome     TEXT                   -- the runner's state: passed, failed, timedOut, pending, ...
) STRICT;
-- hit_count follows hits: NULL for PHP lines.
CREATE TABLE attempt_hits (
    attempt_id INTEGER NOT NULL REFERENCES attempts (attempt_id),
    record_id  INTEGER NOT NULL REFERENCES records (record_id),
    hit_count  INTEGER CHECK (hit_count IS NULL OR hit_count > 0),
    PRIMARY KEY (attempt_id, record_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX attempt_hits_by_record ON attempt_hits (record_id, attempt_id);
-- Execution outside any attempt, such as shared setup in another browser context.
CREATE TABLE unattributed_hits (
    record_id INTEGER PRIMARY KEY REFERENCES records (record_id),
    hit_count INTEGER CHECK (hit_count IS NULL OR hit_count > 0)
) STRICT;

-- A missing hit means uncovered (0) only for a collected metric. NULL keeps
-- inventory available for lookups while excluding it from COUNT(covered).
CREATE VIEW record_coverage AS
SELECT r.*, CASE WHEN m.status = 'collected' THEN h.record_id IS NOT NULL END AS covered
FROM records r JOIN manifest m ON m.collector = r.source_type LEFT JOIN hits h USING (record_id);

-- Totals per file and metric. A file or metric without eligible units has no row.
-- percent has two decimals, computed as each source's report shows it: JavaScript truncates
-- as Istanbul does, PHP and template exports round, the XML report formats with toFixed(2).
CREATE VIEW file_totals AS
SELECT source_type, metric, module_name, file_path,
       COUNT(covered) AS total, COALESCE(SUM(covered), 0) AS covered,
       CASE WHEN COUNT(covered) = 0 THEN NULL
            WHEN source_type = 'js' THEN 10000 * SUM(covered) / COUNT(covered) / 100.0
            WHEN source_type = 'xml' THEN CAST(printf('%.2f', 1.0 * SUM(covered) / COUNT(covered) * 100) AS REAL)
            ELSE ROUND(100.0 * SUM(covered) / COUNT(covered), 2) END AS percent
FROM record_coverage
GROUP BY source_type, metric, file_path;

-- Totals per module and metric, summed from counts (never averaged percentages).
CREATE VIEW module_totals AS
SELECT source_type, metric, module_name, COUNT(DISTINCT file_path) FILTER (WHERE covered IS NOT NULL) AS files,
       COUNT(covered) AS total, COALESCE(SUM(covered), 0) AS covered,
       CASE WHEN COUNT(covered) = 0 THEN NULL
            WHEN source_type = 'js' THEN 10000 * SUM(covered) / COUNT(covered) / 100.0
            WHEN source_type = 'xml' THEN CAST(printf('%.2f', 1.0 * SUM(covered) / COUNT(covered) * 100) AS REAL)
            ELSE ROUND(100.0 * SUM(covered) / COUNT(covered), 2) END AS percent
FROM record_coverage
GROUP BY source_type, metric, module_name;

-- Totals per metric for the whole run; these match the headline numbers of the HTML reports.
CREATE VIEW metric_totals AS
SELECT source_type, metric, COUNT(covered) AS total, COALESCE(SUM(covered), 0) AS covered,
       CASE WHEN COUNT(covered) = 0 THEN NULL
            WHEN source_type = 'js' THEN 10000 * SUM(covered) / COUNT(covered) / 100.0
            WHEN source_type = 'xml' THEN CAST(printf('%.2f', 1.0 * SUM(covered) / COUNT(covered) * 100) AS REAL)
            ELSE ROUND(100.0 * SUM(covered) / COUNT(covered), 2) END AS percent
FROM record_coverage
GROUP BY source_type, metric;

-- Measured units that no test reached.
CREATE VIEW uncovered_records AS
SELECT source_type, metric, module_name, file_path, start_line, end_line, record_type, record_key
FROM record_coverage WHERE covered = 0;

-- The attempts that reached each unit, for lookups such as "which tests ran this file".
CREATE VIEW record_attempts AS
SELECT r.source_type, r.metric, r.module_name, r.file_path, r.start_line, r.end_line, r.record_type, r.record_key,
       a.attempt_key, a.runner, a.spec, a.test_name, a.retry, a.outcome, ah.hit_count
FROM attempt_hits ah JOIN records r USING (record_id) JOIN attempts a USING (attempt_id);

-- Measurements of the run itself, written only with --measure while the run goes on
-- (manifest collector `measurements`). NULL means the value could not be measured, never 0.
CREATE TABLE measurement_environment (
    name  TEXT PRIMARY KEY,   -- commit, platform, theme, runner, php-records, container-architecture, container-cpus, container-memory-bytes, or a pin from dependencies.yaml
    value TEXT
) STRICT;

CREATE TABLE measurement_stages (
    stage       TEXT PRIMARY KEY,  -- preparation, warm-up, browser-suite, cli-suite, php-report, xml-check, browser-report, xml-report, attribution-report, finalize
    sequence    INTEGER NOT NULL,  -- order in which the stages started
    started_at  TEXT NOT NULL,     -- ISO 8601, UTC; for reading only, durations use a monotonic clock
    duration_ms REAL,              -- NULL while the stage runs
    outcome     TEXT NOT NULL CHECK (outcome IN ('running', 'passed', 'failed', 'interrupted'))
) STRICT;

CREATE TABLE measurement_sizes (
    name  TEXT PRIMARY KEY,   -- raw-collection (coverage/raw), coverage (coverage/ at the end of the run)
    bytes INTEGER
) STRICT;
