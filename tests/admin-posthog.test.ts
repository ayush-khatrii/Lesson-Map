import assert from "node:assert/strict";
import { test } from "node:test";
import { analyticsFilters, analyticsRange } from "../lib/admin/posthog-range";
import { postHogQueries } from "../lib/admin/posthog-queries";
import { adminReportOptions } from "../lib/admin/report-options";

const now = new Date("2026-12-08T12:00:00Z");

test("PostHog preset windows are rolling and the 24-hour chart uses hourly buckets", () => {
  for (const [period, expected] of [
    ["24h", "2026-12-07T12:00:00.000Z"],
    ["7d", "2026-12-01T12:00:00.000Z"],
    ["30d", "2026-11-08T12:00:00.000Z"],
  ]) {
    const range = analyticsRange(
      analyticsFilters(new URLSearchParams({ period })),
      now,
    );
    assert.equal(range.from.toISOString(), expected);
    assert.equal(range.to.getTime(), now.getTime());
    assert.equal(range.hourly, period === "24h");
  }
});

test("custom dates include the selected end date in Asia/Kolkata and cap today at now", () => {
  const range = (from: string, to: string) =>
    analyticsRange(
      analyticsFilters(new URLSearchParams({ period: "custom", from, to })),
      now,
    );
  assert.equal(
    range("2026-12-05", "2026-12-05").from.toISOString(),
    "2026-12-04T18:30:00.000Z",
  );
  assert.equal(
    range("2026-12-05", "2026-12-05").to.toISOString(),
    "2026-12-05T18:30:00.000Z",
  );
  assert.equal(range("2026-12-05", "2026-12-08").to.getTime(), now.getTime());
  for (const [from, to] of [
    ["2026-02-30", "2026-03-01"],
    ["2026-12-05", "2026-12-04"],
    ["2026-12-05", "2026-12-09"],
    ["2024-01-01", "2026-12-08"],
  ]) {
    assert.throws(() => range(from, to));
  }
});

test("each PostHog report excludes test identities and linked sessions", () => {
  const range = analyticsRange({ period: "7d" }, now);
  const queries = postHogQueries(range, ["internal-admin", "test-account"]);
  for (const query of Object.values(queries)) {
    assert.match(query, /distinct_id IN \('internal-admin', 'test-account'\)/);
    assert.match(
      query,
      /globalIn\(person_id, \(SELECT person_id FROM person_distinct_ids/,
    );
    assert.match(
      query,
      /globalNotIn\([^\n]+properties\.\$session_id[^\n]+, \(/,
    );
    assert.doesNotMatch(query, /\bGLOBAL\s+(?:NOT\s+)?IN\b/);
    assert.match(query, /person\.properties\.is_test/);
    assert.match(query, /person\.properties\.\$internal_or_test_user/);
    assert.match(query, /AND \{filters\}/);
    assert.match(
      query,
      new RegExp(
        `timestamp >= fromUnixTimestamp64Milli\\(${range.from.getTime()}\\)`,
      ),
    );
    assert.doesNotMatch(query, /\b(?:parseDateTime64BestEffort|toUInt8)\(/);
    assert.match(query, /NOT startsWith.*'\/dashboard\/admin\//);
  }
  assert.match(queries.funnels, /signup_at >= sign_in_at/);
  assert.match(queries.funnels, /created_at >= signup_at/);
  assert.match(
    queries.funnels,
    /'course_created', 'ai_course_generated', 'youtube_playlist_imported'/,
  );
  assert.throws(
    () => postHogQueries(range, ["' OR 1=1"]),
    /Invalid analytics account ID/,
  );
});

test("sidebar prefetch and the default analytics view share the same five-minute query", () => {
  const prefetch = adminReportOptions("analytics");
  assert.deepEqual(
    prefetch.queryKey,
    adminReportOptions("analytics", "period=7d").queryKey,
  );
  assert.notDeepEqual(
    prefetch.queryKey,
    adminReportOptions("analytics", "period=30d").queryKey,
  );
  assert.equal(prefetch.staleTime, 300_000);
});
