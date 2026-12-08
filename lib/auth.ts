import { SITE_URL } from "@/lib/site";
import { betterAuth } from "better-auth";
import { captureProductEvents, signupEvent } from "@/lib/posthog-product-events";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { db } from "@/lib/prisma";
import { emailAuthOptions } from "@/lib/auth-email";
import { sendEmailAction } from "@/lib/email/send";

export const auth = betterAuth({
  baseURL: {
    allowedHosts: [
      new URL(SITE_URL).host,
      ...(process.env.NODE_ENV !== "production" ? ["localhost:*"] : []),
    ],
    protocol: "auto",
    fallback: SITE_URL,
  },
  database: prismaAdapter(db, {
    provider: "postgresql",
    // Persist the user and password account together, or roll both back.
    transaction: true,
  }),
  ...emailAuthOptions(
    (email) =>
      db.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true },
      }),
    sendEmailAction,
    async (user, ctx) => {
      const event = await signupEvent(ctx);
      if (event) await captureProductEvents(user.id, event);
    },
  ),
  rateLimit: {
    enabled: true,
    storage: "database",
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 3 },
      "/change-password": { window: 60, max: 5 },
      "/request-password-reset": { window: 60, max: 3 },
      "/reset-password": { window: 60, max: 5 },
    },
  },
  account: {
    accountLinking: {
      // Do not automatically merge an unverified password account with OAuth.
      enabled: true,
    },
  },
  socialProviders: {
    github: {
      clientId: process.env.GITHUB_CLIENT_ID as string,
      clientSecret: process.env.GITHUB_CLIENT_SECRET as string,
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID as string,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
    },
  },
});
