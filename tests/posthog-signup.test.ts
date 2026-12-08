import assert from "node:assert/strict";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailAuthOptions } from "../lib/auth-email";
import { signupEvent } from "../lib/posthog-product-events";

const origin = "http://localhost:3000";
const browserSession = "019b8200-4407-7f24-96ab-1e88d29343c8";

test("signup emits once for email, Google and GitHub and preserves the browser session", async () => {
  const database: Record<string, { id: string; email: string }[]> = {
    user: [],
    account: [],
    session: [],
    verification: [],
  };
  const recorded: {
    id: string;
    event: Awaited<ReturnType<typeof signupEvent>>;
  }[] = [];
  const auth = betterAuth({
    baseURL: origin,
    secret: "posthog-test-better-auth-secret-only",
    database: memoryAdapter(database),
    ...emailAuthOptions(
      async (email) =>
        database.user.find((user) => user.email === email) ?? null,
      undefined,
      async (user, ctx) => {
        recorded.push({ id: user.id, event: await signupEvent(ctx) });
      },
    ),
    socialProviders: {
      google: { clientId: "test-google", clientSecret: "test-secret" },
      github: { clientId: "test-github", clientSecret: "test-secret" },
    },
    rateLimit: { enabled: false },
    logger: { disabled: true },
  });

  const post = (path: string, body: object) =>
    auth.handler(
      new Request(`${origin}/api/auth/${path}`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-PostHog-Session-ID": browserSession,
        },
        body: JSON.stringify(body),
      }),
    );
  const email = {
    name: "Email Test",
    email: "signup@example.com",
    password: "a long test password 123!",
  };
  assert.equal((await post("sign-up/email", email)).status, 200);
  assert.equal((await post("sign-in/email", email)).status, 200);
  assert.equal((await post("sign-up/email", email)).status, 422);

  // Exercise Better Auth's real OAuth state and callback with local provider responses.
  const { socialProviders } = await auth.$context;
  for (const provider of socialProviders) {
    const social = await provider;
    social.validateAuthorizationCode = async () => ({
      accessToken: "test-token",
    });
    social.getUserInfo = async () => ({
      user: {
        id: `id-${social.id}`,
        name: "Social Test",
        email: `${social.id}@example.com`,
        emailVerified: true,
      },
      data: {},
    });

    for (let login = 0; login < 2; login++) {
      const start = await post("sign-in/social", {
        provider: social.id,
        callbackURL: "/",
        additionalData: { posthogSessionId: browserSession },
      });
      assert.equal(start.status, 200);
      const target = new URL((await start.json()).url);
      const callback = new URL(`${origin}/api/auth/callback/${social.id}`);
      callback.searchParams.set("state", target.searchParams.get("state")!);
      callback.searchParams.set("code", "test-code");
      const cookie = start.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; ");
      const end = await auth.handler(
        new Request(callback, { headers: { cookie } }),
      );
      assert.equal(end.status, 302);
      assert.equal(new URL(end.headers.get("location")!, origin).pathname, "/");
    }
  }

  assert.deepEqual(
    recorded,
    ["email", "google", "github"].map((method, index) => ({
      id: database.user[index].id,
      event: {
        event: "user_signed_up",
        properties: { method, $session_id: browserSession },
      },
    })),
  );
});
