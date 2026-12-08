import type { analyticsRange } from "./posthog-range";

export const analyticsDimensions = [
  "sources",
  "campaigns",
  "countries",
  "devices",
  "pages",
] as const;
export type AnalyticsDimension = (typeof analyticsDimensions)[number];

const path = "coalesce(toString(properties.$pathname), '')";
const session = "coalesce(toString(properties.$session_id), '')";
const page = "event = '$pageview'";
const signup = "event = 'user_signed_up'";
// AI and YouTube already emitted these events before they shared course_created.
const course =
  "event IN ('course_created', 'ai_course_generated', 'youtube_playlist_imported')";
const signInPage = `(${page} AND ${path} IN ('/sign-in', '/sign-in/'))`;
const dimension = (property: string) =>
  `nullIf(toString(properties.${property}), '')`;

export function postHogQueries(
  range: ReturnType<typeof analyticsRange>,
  excludedIds: string[],
) {
  // Only server-generated ISO timestamps and app account IDs enter SQL literals.
  // Better Auth and Prisma generate alphanumeric IDs or UUIDs.
  const ids = excludedIds
    .map((id) => {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
        throw new Error("Invalid analytics account ID");
      return `'${id}'`;
    })
    .join(", ");
  const at = (date: Date) =>
    `parseDateTime64BestEffort('${date.toISOString()}', 3, 'UTC')`;
  const time = `timestamp >= ${at(range.from)} AND timestamp < ${at(range.to)}`;
  const excluded = `(
    coalesce(toString(person.properties.is_internal), '') IN ('true', '1')
    OR coalesce(toString(person.properties.is_test), '') IN ('true', '1')
    OR coalesce(toString(person.properties.$internal_or_test_user), '') IN ('true', '1')
    ${
      ids
        ? `OR distinct_id IN (${ids})
      OR person_id GLOBAL IN (SELECT person_id FROM person_distinct_ids WHERE distinct_id IN (${ids}))`
        : ""
    }
  )`;
  const where = `${time}
    AND {filters}
    AND NOT ${excluded}
    AND ${path} != '/dashboard/admin'
    AND NOT startsWith(${path}, '/dashboard/admin/')
    AND ${session} GLOBAL NOT IN (
      SELECT ${session} FROM events
      WHERE ${time} AND ${session} != '' AND (${excluded} OR NOT ({filters}))
    )`;
  const visitor =
    "coalesce(nullIf(toString(person_id), '00000000-0000-0000-0000-000000000000'), distinct_id)";
  const bucket = range.hourly ? "%Y-%m-%d %H:00" : "%Y-%m-%d";

  const source = `coalesce(
    ${dimension("$session_entry_utm_source")}, ${dimension("utm_source")},
    nullIf(domain(toString(properties.$session_entry_referrer)), ''),
    nullIf(${dimension("$referring_domain")}, '$direct'), 'Direct'
  )`;

  return {
    totals: `
      SELECT uniqExact(${visitor}), count()
      FROM events WHERE ${where} AND ${page}
    `,
    trend: `
      SELECT formatDateTime(timestamp, '${bucket}', 'Asia/Kolkata') AS bucket,
        uniqExact(${visitor}), count()
      FROM events WHERE ${where} AND ${page}
      GROUP BY bucket ORDER BY bucket LIMIT 366
    `,
    sessions: `
      SELECT count(), countIf(bounced = 1), avg(seconds)
      FROM (
        SELECT ${session} AS session_key, max(toUInt8(session.$is_bounce)) AS bounced,
          max(session.$session_duration) AS seconds
        FROM events
        WHERE ${where} AND ${page} AND ${session} != ''
          AND isNotNull(session.$session_duration)
        GROUP BY session_key
      )
    `,
    breakdowns: `
      SELECT category, label, total
      FROM (
        SELECT tupleElement(dimension, 1) AS category, tupleElement(dimension, 2) AS label, count() AS total
        FROM (
          SELECT arrayJoin([
            ('sources', ${source}),
            ('campaigns', coalesce(${dimension("$session_entry_utm_campaign")}, ${dimension("utm_campaign")}, '')),
            ('countries', coalesce(${dimension("$geoip_country_name")}, ${dimension("$geoip_country_code")}, 'Unknown')),
            ('devices', coalesce(${dimension("$device_type")}, 'Unknown')),
            ('pages', ${path})
          ]) AS dimension
          FROM events WHERE ${where} AND ${page}
        )
        WHERE label != ''
        GROUP BY category, label
      )
      ORDER BY total DESC, label
      LIMIT 10 BY category
      LIMIT 50
    `,
    funnels: `
      SELECT 'signup', countIf(started > 0), countIf(started > 0 AND finished > 0 AND signup_at >= sign_in_at)
      FROM (
        SELECT countIf(${signInPage}) AS started, countIf(${signup}) AS finished,
          minIf(timestamp, ${signInPage}) AS sign_in_at, maxIf(timestamp, ${signup}) AS signup_at
        FROM events
        WHERE ${where} AND ${session} != '' AND (${signInPage} OR ${signup})
        GROUP BY ${session}
      )
      UNION ALL
      SELECT 'course', countIf(started > 0), countIf(started > 0 AND finished > 0 AND created_at >= signup_at)
      FROM (
        SELECT countIf(${signup}) AS started, countIf(${course}) AS finished,
          minIf(timestamp, ${signup}) AS signup_at, maxIf(timestamp, ${course}) AS created_at
        FROM events
        WHERE ${where} AND (${signup} OR ${course})
        GROUP BY ${visitor}
      )
    `,
    features: `
      SELECT event,
        if(event = 'course_created', coalesce(toString(properties.source), ''), '') AS source,
        count(), uniqExact(${visitor})
      FROM events
      WHERE ${where} AND (
        event IN ('course_published', 'course_unpublished', 'lesson_completed',
          'youtube_playlist_imported', 'ai_course_generated')
        OR (event = 'course_created' AND properties.source IN ('manual', 'template', 'clone'))
      )
      GROUP BY event, source ORDER BY count() DESC, event, source
    `,
    ai: `
      SELECT coalesce(${dimension("$ai_model")}, 'Unknown') AS model,
        count(), countIf(coalesce(toString(properties.$ai_is_error), '') IN ('true', '1')),
        sum(toFloat64OrNull(toString(properties.$ai_input_tokens))),
        sum(toFloat64OrNull(toString(properties.$ai_output_tokens))),
        sum(toFloat64OrNull(toString(properties.$ai_latency))),
        count(toFloat64OrNull(toString(properties.$ai_latency)))
      FROM events WHERE ${where} AND event = '$ai_generation'
      GROUP BY model ORDER BY count() DESC, model LIMIT 1000
    `,
  };
}
