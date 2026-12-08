"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, Clock3, Eye, MousePointer2, Users } from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { adminReportOptions } from "@/lib/admin/report-options";
import { DAY_MS, dateKey } from "@/lib/admin/filters";
import { analyticsFilters, analyticsRange } from "@/lib/admin/posthog-range";
import type { PostHogAnalytics } from "@/lib/admin/posthog-analytics";
import {
  Empty,
  ErrorState,
  integer,
  LoadingState,
  Metric,
  PageHeading,
  Panel,
  TableFrame,
  useAdminParams,
} from "./Shared";

const breakdownTitles = {
  sources: "Traffic sources",
  campaigns: "UTM campaigns",
  countries: "Countries",
  devices: "Devices",
  pages: "Top pages",
} as const;

const featureNames: Record<string, string> = {
  manual: "Manual course creation",
  template: "Course creation from a template",
  clone: "Public course cloned",
  course_published: "Course published",
  course_unpublished: "Course unpublished",
  lesson_completed: "Lesson completed",
  youtube_playlist_imported: "YouTube playlist imported",
  ai_course_generated: "AI course generated",
};

function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  return minutes ? `${minutes}m ${rounded % 60}s` : `${rounded}s`;
}

function TrafficTrend({
  data,
  hourly,
}: {
  data: PostHogAnalytics["trend"];
  hourly: boolean;
}) {
  const rows = data;
  if (!rows.length) return <Empty message="No page views in this period." />;
  return (
    <div className="h-60 min-w-0 p-3 sm:h-72 sm:p-4">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={rows}
          accessibilityLayer
          margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--border)"
            strokeDasharray="3 3"
          />
          <XAxis
            dataKey="date"
            axisLine={false}
            tickLine={false}
            minTickGap={36}
            tickFormatter={(value: string) =>
              hourly ? value.slice(11) : value.slice(5)
            }
            tick={{ fontSize: 13, fill: "var(--muted-foreground)" }}
          />
          <YAxis
            width={52}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
            tick={{ fontSize: 13, fill: "var(--muted-foreground)" }}
          />
          <Tooltip
            contentStyle={{
              background: "var(--popover)",
              color: "var(--popover-foreground)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              fontSize: 14,
            }}
          />
          <Legend wrapperStyle={{ fontSize: 14 }} />
          <Line
            dataKey="visitors"
            name="Visitors"
            stroke="var(--chart-1)"
            strokeWidth={2}
            dot={rows.length <= 7}
          />
          <Line
            dataKey="pageViews"
            name="Page views"
            stroke="var(--chart-2)"
            strokeWidth={2}
            dot={rows.length <= 7}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Funnel({
  kind,
  started,
  converted,
}: PostHogAnalytics["funnels"][number]) {
  const signup = kind === "signup";
  const percentage = started ? (100 * converted) / started : 0;
  return (
    <Panel
      title={signup ? "Signup conversion" : "Course creation conversion"}
      description={
        signup
          ? "Same browser session · both steps in range"
          : "Same account · both steps in range"
      }
    >
      {started ? (
        <div className="space-y-4 p-4">
          {[
            {
              label: signup
                ? "Sessions that viewed sign-in"
                : "Accounts created",
              count: started,
              width: 100,
            },
            {
              label: signup
                ? "Sessions that completed signup"
                : "Accounts that created a course",
              count: converted,
              width: percentage,
            },
          ].map(({ label, count, width }) => (
            <div key={label} className="space-y-1.5">
              <div className="flex justify-between gap-3 text-xs lg:text-sm">
                <span>{label}</span>
                <span className="font-medium tabular-nums">
                  {integer(count)}
                </span>
              </div>
              <div className="h-2 rounded-full bg-muted" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-chart-1"
                  style={{ width: `${width}%` }}
                />
              </div>
            </div>
          ))}
          <p className="text-xs lg:text-sm text-muted-foreground">
            {percentage.toFixed(1)}% converted
          </p>
        </div>
      ) : (
        <Empty
          message={
            signup
              ? "No sign-in page visits in this period."
              : "No signups in this period."
          }
        />
      )}
    </Panel>
  );
}

function AnalyticsResults({ data }: { data: PostHogAnalytics }) {
  const { traffic, models } = data;
  const calls = models.reduce((total, row) => total + row.calls, 0);
  const errors = models.reduce((total, row) => total + row.errors, 0);
  const tokens = models.reduce(
    (total, row) => total + row.input + row.output,
    0,
  );
  const measured = models.reduce((total, row) => total + row.measured, 0);
  const seconds = models.reduce((total, row) => total + row.latency, 0);

  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Metric
          label="Visitors"
          value={integer(traffic.visitors)}
          detail="Unique people"
          icon={<Users />}
        />
        <Metric
          label="Page views"
          value={integer(traffic.pageViews)}
          icon={<Eye />}
        />
        <Metric
          label="Bounce rate"
          value={
            traffic.bounceRate === null
              ? "—"
              : `${traffic.bounceRate.toFixed(1)}%`
          }
          detail={`${integer(traffic.sessionCount)} tracked sessions`}
          icon={<MousePointer2 />}
        />
        <Metric
          label="Avg. session duration"
          value={duration(traffic.sessionSeconds)}
          icon={<Clock3 />}
        />
      </div>

      <Panel
        title="Traffic over time"
        description={
          data.hourly ? "Hourly · Asia/Kolkata" : "Daily · Asia/Kolkata"
        }
      >
        <TrafficTrend data={data.trend} hourly={data.hourly} />
      </Panel>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {Object.entries(breakdownTitles).map(([key, title]) => {
          const rows = data.breakdowns[key as keyof typeof breakdownTitles];
          return (
            <Panel key={key} title={title}>
              {rows.length ? (
                <ul className="divide-y text-xs lg:text-sm">
                  {rows.map(({ label, total }) => (
                    <li
                      key={label}
                      className="flex justify-between gap-3 px-4 py-2.5"
                    >
                      <span className="min-w-0 break-all">{label}</span>
                      <span
                        className="shrink-0 tabular-nums text-muted-foreground"
                        aria-label={`${integer(total)} page views`}
                      >
                        {integer(total)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty message="No page views for this breakdown." />
              )}
            </Panel>
          );
        })}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {data.funnels.map((funnel) => (
          <Funnel key={funnel.kind} {...funnel} />
        ))}
      </div>

      <Panel title="Feature usage">
        {data.features.length ? (
          <TableFrame>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">Events</th>
                <th scope="col">People</th>
              </tr>
            </thead>
            <tbody>
              {data.features.map(({ event, source, total, people }) => (
                <tr key={`${event}:${source}`}>
                  <td>{featureNames[source || event] ?? event}</td>
                  <td className="tabular-nums">{integer(total)}</td>
                  <td className="tabular-nums">{integer(people)}</td>
                </tr>
              ))}
            </tbody>
          </TableFrame>
        ) : (
          <Empty message="No tracked feature events in this period." />
        )}
      </Panel>

      <Panel
        title="AI generation"
        description="Model requests include retries and batches within a course generation."
      >
        {calls ? (
          <>
            <div className="grid grid-cols-2 gap-3 p-4 xl:grid-cols-4">
              <Metric
                label="Model requests"
                value={integer(calls)}
                icon={<Bot />}
              />
              <Metric
                label="Failed requests"
                value={integer(errors)}
                detail={`${((100 * errors) / calls).toFixed(1)}% of requests`}
              />
              <Metric label="Reported tokens" value={integer(tokens)} />
              <Metric
                label="Avg. model latency"
                value={measured ? `${(seconds / measured).toFixed(2)}s` : "—"}
              />
            </div>
            <TableFrame>
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col">Requests</th>
                  <th scope="col">Failures</th>
                  <th scope="col">Input tokens</th>
                  <th scope="col">Output tokens</th>
                </tr>
              </thead>
              <tbody>
                {models.map(({ model, calls, errors, input, output }) => (
                  <tr key={model}>
                    <td>{model}</td>
                    <td className="tabular-nums">{integer(calls)}</td>
                    <td className="tabular-nums">{integer(errors)}</td>
                    <td className="tabular-nums">{integer(input)}</td>
                    <td className="tabular-nums">{integer(output)}</td>
                  </tr>
                ))}
              </tbody>
            </TableFrame>
          </>
        ) : (
          <Empty message="No AI model requests in this period." />
        )}
      </Panel>
    </>
  );
}

export function PostHogAnalyticsView() {
  const { params, set } = useAdminParams();
  const period = params.get("period") ?? "7d";
  const [dateError, setDateError] = useState("");
  const today = dateKey(Date.now());
  const from = params.get("from") ?? dateKey(Date.now() - 6 * DAY_MS);
  const to = params.get("to") ?? today;
  const search = new URLSearchParams(
    period === "custom" ? { period, from, to } : { period },
  ).toString();
  const query = useQuery(
    adminReportOptions<PostHogAnalytics>("analytics", search),
  );

  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const dates = new URLSearchParams({
      period: "custom",
      from: String(fields.get("from")),
      to: String(fields.get("to")),
    });
    try {
      analyticsRange(analyticsFilters(dates));
      setDateError("");
      set(Object.fromEntries(dates), false);
    } catch {
      setDateError(
        "Choose valid dates up to 366 days apart, ending today or earlier.",
      );
    }
  }

  return (
    <>
      <PageHeading
        title="PostHog Analytics"
        description="Website traffic, conversion funnels, and feature usage."
      />
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={period}
          onValueChange={(value) => {
            setDateError("");
            set(
              value === "custom"
                ? { period: value, from, to }
                : { period: value, from: undefined, to: undefined },
              false,
            );
          }}
        >
          <SelectTrigger aria-label="Analytics period" className="w-40 lg:text-base">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="24h">Last 24 hours</SelectItem>
            <SelectItem value="7d">Last 7 days</SelectItem>
            <SelectItem value="30d">Last 30 days</SelectItem>
            <SelectItem value="custom">Custom dates</SelectItem>
          </SelectContent>
        </Select>
        {period === "custom" && (
          <form
            key={`${from}:${to}`}
            onSubmit={applyDates}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              aria-label="Start date"
              type="date"
              name="from"
              max={today}
              required
              defaultValue={from}
              className="w-40 md:text-sm"
            />
            <Input
              aria-label="End date"
              type="date"
              name="to"
              max={today}
              required
              defaultValue={to}
              className="w-40 md:text-sm"
            />
            <Button type="submit" size="sm" variant="secondary">
              Apply
            </Button>
          </form>
        )}
      </div>
      {dateError && (
        <p role="alert" className="text-xs lg:text-sm text-destructive">
          {dateError}
        </p>
      )}
      {query.isRefetchError && query.data && (
        <p role="status" className="text-xs lg:text-sm text-destructive">
          Could not refresh. Showing the last loaded results.
        </p>
      )}
      {query.isPending ? (
        <LoadingState />
      ) : query.data ? (
        <AnalyticsResults data={query.data} />
      ) : (
        query.isError && (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        )
      )}
    </>
  );
}
