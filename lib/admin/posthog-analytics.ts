import "server-only";
import { cacheLife } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/prisma";
import { AdminError } from "./guard";
import { dateKey, DAY_MS, REPORT_TIME_ZONE } from "./filters";
import {
  analyticsRange,
  postHogAnalyticsCacheSeconds,
  type AnalyticsFilters,
} from "./posthog-range";
import { analyticsDimensions, postHogQueries } from "./posthog-queries";

const resultSchema = z.object({ results: z.array(z.array(z.unknown())) });
const errorSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
});
const count = z.coerce.number().int().nonnegative();
const measure = z.coerce.number().nonnegative();
const text = z.string();
const aiRow = z.tuple([text, count, count, measure, measure, measure, count]);
const dimensions = z.enum(analyticsDimensions);
const hour = 3_600_000;
const localHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: REPORT_TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});

function postHogConfig() {
  const key = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
  const project = process.env.POSTHOG_PROJECT_ID?.trim();
  const region = process.env.NEXT_PUBLIC_POSTHOG_HOST?.includes("eu.")
    ? "eu"
    : "us";
  const host =
    process.env.POSTHOG_API_HOST?.trim() || `https://${region}.posthog.com`;
  if (!key || !/^\d+$/.test(project ?? ""))
    throw new AdminError(
      503,
      "POSTHOG_NOT_CONFIGURED",
      "PostHog Query API credentials are missing or invalid.",
    );

  const origin = URL.canParse(host) ? new URL(host) : null;
  if (
    !origin ||
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new AdminError(
      503,
      "POSTHOG_NOT_CONFIGURED",
      "The PostHog API host must be an HTTPS origin.",
    );
  return { key, url: new URL(`/api/projects/${project}/query/`, origin) };
}

async function queryPostHog(
  { key, url }: ReturnType<typeof postHogConfig>,
  name: string,
  query: string,
) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: {
          kind: "HogQLQuery",
          name: `LessonMap admin · ${name}`,
          query,
          filters: { filterTestAccounts: true },
          modifiers: {
            personsOnEventsMode: "person_id_override_properties_joined",
          },
        },
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(18_000),
    });
    if (!response.ok) {
      const error = errorSchema.safeParse(
        await response.json().catch(() => null),
      );
      console.error("PostHog analytics query failed", {
        name,
        status: response.status,
        code: error.success ? error.data.code : undefined,
      });
      throw new Error("PostHog rejected the request");
    }
    return resultSchema.parse(await response.json()).results;
  } catch {
    throw new AdminError(
      502,
      "POSTHOG_QUERY_FAILED",
      "PostHog analytics could not be loaded. Please try again.",
    );
  }
}

function configuredEmails() {
  return (process.env.POSTHOG_EXCLUDED_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function fillTrend(
  rows: [string, number, number][],
  range: ReturnType<typeof analyticsRange>,
) {
  if (!rows.length) return [];
  const values = new Map(
    rows.map(([date, visitors, pageViews]) => [date, { visitors, pageViews }]),
  );
  const offset = 5.5 * hour;
  const step = range.hourly ? hour : DAY_MS;
  const first =
    Math.floor((range.from.getTime() + offset) / step) * step - offset;
  const trend = [];
  for (let time = first; time < range.to.getTime(); time += step) {
    const date = range.hourly
      ? `${dateKey(time)} ${localHour.format(time)}:00`
      : dateKey(time);
    trend.push({
      date,
      ...(values.get(date) ?? { visitors: 0, pageViews: 0 }),
    });
  }
  return trend;
}

async function cachedAnalytics(filters: AnalyticsFilters) {
  "use cache";
  cacheLife({
    stale: 0,
    revalidate: postHogAnalyticsCacheSeconds,
    expire: postHogAnalyticsCacheSeconds,
  });
  const range = analyticsRange(filters);
  const config = postHogConfig();
  const emails = configuredEmails();
  const accounts = await db.user.findMany({
    where: {
      OR: [
        { adminAccess: { isNot: null } },
        ...(emails.length
          ? [{ email: { in: emails, mode: "insensitive" as const } }]
          : []),
      ],
    },
    select: { id: true },
  });
  const queries = postHogQueries(
    range,
    accounts.map(({ id }) => id),
  );
  const [totals, trend, sessions, breakdowns, funnels, features, ai] =
    await Promise.all([
      queryPostHog(config, "traffic totals", queries.totals),
      queryPostHog(config, "traffic trend", queries.trend),
      queryPostHog(config, "sessions", queries.sessions),
      queryPostHog(config, "traffic breakdowns", queries.breakdowns),
      queryPostHog(config, "conversion funnels", queries.funnels),
      queryPostHog(config, "feature usage", queries.features),
      queryPostHog(config, "AI generations", queries.ai),
    ]);

  try {
    const [visitors, pageViews] = z.tuple([count, count]).parse(totals[0]);
    const [sessionCount, bounces, seconds] = z
      .tuple([count, count, measure])
      .parse(sessions[0]);
    const rankings = z
      .array(z.tuple([dimensions, text, count]))
      .parse(breakdowns);
    const models = z
      .array(aiRow)
      .parse(ai)
      .map(([model, calls, errors, input, output, latency, measured]) => ({
        model,
        calls,
        errors,
        input,
        output,
        latency,
        measured,
      }));
    return {
      traffic: {
        visitors,
        pageViews,
        sessionCount,
        bounceRate: sessionCount ? (100 * bounces) / sessionCount : null,
        sessionSeconds: sessionCount ? seconds : null,
      },
      hourly: range.hourly,
      trend: fillTrend(
        z.array(z.tuple([text, count, count])).parse(trend),
        range,
      ),
      breakdowns: Object.fromEntries(
        analyticsDimensions.map((key) => [
          key,
          rankings
            .filter(([category]) => category === key)
            .map(([, label, total]) => ({ label, total })),
        ]),
      ) as Record<
        (typeof analyticsDimensions)[number],
        { label: string; total: number }[]
      >,
      funnels: z
        .array(z.tuple([z.enum(["signup", "course"]), count, count]))
        .parse(funnels)
        .map(([kind, started, converted]) => ({ kind, started, converted })),
      features: z
        .array(z.tuple([text, text, count, count]))
        .parse(features)
        .map(([event, source, total, people]) => ({
          event,
          source,
          total,
          people,
        })),
      models,
    };
  } catch {
    throw new AdminError(
      502,
      "POSTHOG_QUERY_FAILED",
      "PostHog returned an unexpected analytics response.",
    );
  }
}

export async function readPostHogAnalytics(filters: AnalyticsFilters) {
  postHogConfig();
  try {
    return await cachedAnalytics(filters);
  } catch {
    throw new AdminError(
      502,
      "POSTHOG_QUERY_FAILED",
      "PostHog analytics could not be loaded. Please try again.",
    );
  }
}

export type PostHogAnalytics = Awaited<ReturnType<typeof readPostHogAnalytics>>;
