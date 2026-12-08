import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getPostHogServer } = await import("./lib/posthog-server");
    getPostHogServer();
  }
}

// Next.js calls this when a Server Component, Route Handler, or Server Action throws.
export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { getPostHogServer } = await import("./lib/posthog-server");
    const posthog = getPostHogServer();
    if (!posthog) return;
    await posthog.captureExceptionImmediate(err, {
      properties: {
        request_path: request.path,
        request_method: request.method,
        route_path: context.routePath,
        route_type: context.routeType,
        router_kind: context.routerKind,
      },
    });
  } catch {
    // Error reporting must never break the app's own request handling.
  }
};
