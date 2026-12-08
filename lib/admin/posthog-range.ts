import { z } from "zod";
import { DAY_MS, dateKey } from "./filters";

export const postHogAnalyticsCacheSeconds = 300;

const periods = { "24h": 1, "7d": 7, "30d": 30 } as const;
const customDate = z.iso.date();
const filters = z.discriminatedUnion("period", [
  z.object({ period: z.enum(["24h", "7d", "30d"]) }),
  z.object({ period: z.literal("custom"), from: customDate, to: customDate }),
]);

export type AnalyticsFilters = z.infer<typeof filters>;

export function analyticsFilters(params: URLSearchParams) {
  return filters.parse({
    period: params.get("period") ?? "7d",
    from: params.get("from"),
    to: params.get("to"),
  });
}

export function analyticsRange(filters: AnalyticsFilters, now = new Date()) {
  if (filters.period !== "custom") {
    return {
      from: new Date(now.getTime() - periods[filters.period] * DAY_MS),
      to: now,
      hourly: filters.period === "24h",
    };
  }

  const from = new Date(`${filters.from}T00:00:00+05:30`);
  const end = new Date(`${filters.to}T00:00:00+05:30`).getTime() + DAY_MS;
  const to = new Date(Math.min(end, now.getTime()));
  if (
    from >= to ||
    filters.to > dateKey(now) ||
    end - from.getTime() > 366 * DAY_MS
  ) {
    throw new z.ZodError([
      {
        code: "custom",
        path: ["from"],
        message: "Choose up to 366 days ending today or earlier.",
      },
    ]);
  }
  return { from, to, hourly: false };
}
