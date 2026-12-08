import { getOAuthState } from "better-auth/api";
import { getPostHogServer } from "@/lib/posthog-server";

type Event = {
  event: string;
  properties: Record<string, string | number | undefined>;
};

export async function captureProductEvents(userId: string, ...events: Event[]) {
  try {
    const posthog = getPostHogServer();
    if (!posthog) return;
    for (const event of events)
      posthog.capture({ distinctId: userId, ...event });
    await posthog.flush();
  } catch {
    // Analytics delivery must not change a successful account or course operation.
  }
}

export function courseCreated(
  courseId: string,
  source: "manual" | "template" | "ai" | "youtube" | "clone",
  moduleCount?: number,
): Event {
  return {
    event: "course_created",
    properties: { course_id: courseId, source, module_count: moduleCount },
  };
}

export function postHogSessionId(value: unknown) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
    ? value
    : undefined;
}

export async function signupEvent(
  ctx: {
    path?: string;
    params?: Record<string, unknown>;
    headers?: Headers;
  } | null,
): Promise<Event | undefined> {
  const provider = ctx?.path === "/callback/:id" ? ctx.params?.id : undefined;
  const method = ctx?.path === "/sign-up/email" ? "email" : provider;
  if (method !== "email" && method !== "google" && method !== "github") return;
  const sessionId = postHogSessionId(
    method === "email"
      ? ctx?.headers?.get("x-posthog-session-id")
      : (await getOAuthState())?.posthogSessionId,
  );
  return {
    event: "user_signed_up",
    properties: { method, $session_id: sessionId },
  };
}
