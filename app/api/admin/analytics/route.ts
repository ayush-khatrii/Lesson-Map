import { adminEndpoint } from "@/lib/admin/http";
import { readPostHogAnalytics } from "@/lib/admin/posthog-analytics";
import { analyticsFilters, analyticsRange } from "@/lib/admin/posthog-range";

export const maxDuration = 60;
export const GET = adminEndpoint(async (request) => {
  const filters = analyticsFilters(new URL(request.url).searchParams);
  // Validate client input before invoking the shared cache or querying PostHog.
  analyticsRange(filters);
  return readPostHogAnalytics(filters);
});
