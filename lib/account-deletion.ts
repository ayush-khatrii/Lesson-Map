import "server-only";
import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { db } from "@/lib/prisma";
import { createDodoPayments } from "@/lib/payments/dodopayments";
import { paymentCredentials, productIdForPlan } from "@/lib/payments/config";
import { getR2, getR2Bucket, isR2Configured } from "@/lib/r2/r2-client";

const providerOptions = { timeout: 8_000, maxRetries: 0 };
const terminalStatuses = new Set(["cancelled", "failed", "expired"]);

type BillingAccount = {
  id: string;
  email: string;
  customerId: string | null;
  subscriptionId: string | null;
  subscriptionProductId: string | null;
  paymentEnvironment: "TEST" | "LIVE" | null;
};

async function cancelSubscriptions(user: BillingAccount) {
  if (!user.customerId && !user.subscriptionId && !process.env.DODO_PAYMENTS_API_KEY)
    return;

  const config = paymentCredentials();
  if (user.paymentEnvironment && user.paymentEnvironment !==
      (config.environment === "live_mode" ? "LIVE" : "TEST"))
    throw new Error("Account and Dodo billing environments differ");

  const dodo = createDodoPayments(config.apiKey, config.environment);
  async function cancel(id: string, status: string) {
    if (terminalStatuses.has(status)) return;
    const result = await dodo.subscriptions.update(id, {
      status: "cancelled",
      cancel_at_next_billing_date: false,
    }, providerOptions);
    if (result.status !== "cancelled") throw new Error("Cancellation was not confirmed");
  }

  if (user.subscriptionId) {
    const subscription = await dodo.subscriptions.retrieve(user.subscriptionId, {}, providerOptions);
    await cancel(user.subscriptionId, subscription.status);
  }

  const customers = new Set<string>();
  if (user.customerId) customers.add(user.customerId);
  // A checkout can create a Dodo customer before the first webhook arrives.
  for await (const customer of dodo.customers.list({ email: user.email }, providerOptions)) {
    if (customer.email.toLowerCase() === user.email.toLowerCase())
      customers.add(customer.customer_id);
  }
  const products = new Set([
    user.subscriptionProductId,
    productIdForPlan("CREATOR"),
    productIdForPlan("PROFESSIONAL"),
  ]);
  for (const customerId of customers) {
    for await (const sub of dodo.subscriptions.list({ customer_id: customerId }, providerOptions)) {
      if (sub.subscription_id === user.subscriptionId) continue;
      const owner = sub.metadata?.userId;
      if (owner === user.id || (!owner && customerId === user.customerId && products.has(sub.product_id)))
        await cancel(sub.subscription_id, sub.status);
    }
  }
}

async function deleteUploads(userId: string) {
  const resources = await db.resource.findMany({
    where: { key: { not: null }, lesson: { module: { course: { userId } } } },
    select: { key: true },
    distinct: ["key"],
  });
  if (!isR2Configured()) {
    if (resources.length || (await db.uploadAllocation.count({ where: { userId } })))
      throw new Error("R2 is required for account cleanup");
    return;
  }

  const r2 = getR2();
  const Bucket = getR2Bucket();
  const Prefix = `lesson-resources/${userId}/`;
  async function remove(keys: string[]) {
    if (!keys.length) return;
    // Cloned courses may still reference the same physical object.
    const shared = await db.resource.findMany({
      where: { key: { in: keys }, lesson: { module: { course: { userId: { not: userId } } } } },
      select: { key: true },
      distinct: ["key"],
    });
    const sharedKeys = new Set(shared.map(({ key }) => key));
    const Objects = keys.filter(key => !sharedKeys.has(key)).map(Key => ({ Key }));
    if (!Objects.length) return;
    const result = await r2.send(new DeleteObjectsCommand({
      Bucket, Delete: { Objects, Quiet: true },
    }), { abortSignal: AbortSignal.timeout(12_000) });
    if (result.Errors?.length) throw new Error("R2 reported incomplete deletion");
  }

  let ContinuationToken: string | undefined;
  do {
    const page = await r2.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }),
      { abortSignal: AbortSignal.timeout(12_000) });
    await remove((page.Contents ?? []).flatMap(({ Key }) => Key ? [Key] : []));
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);

  const legacy = resources.flatMap(({ key }) => key && !key.startsWith(Prefix) ? [key] : []);
  for (let offset = 0; offset < legacy.length; offset += 1000)
    await remove(legacy.slice(offset, offset + 1000));
}

async function deleteAnalytics(userId: string) {
  if (!process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim()) return;
  const project = process.env.POSTHOG_PROJECT_ID?.trim();
  const key = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
  if (!project || !key) throw new Error("PostHog deletion credentials are missing");

  const region = process.env.NEXT_PUBLIC_POSTHOG_HOST?.includes("eu.") ? "eu" : "us";
  const host = process.env.POSTHOG_API_HOST?.trim() || `https://${region}.posthog.com`;
  const path = `/api/projects/${encodeURIComponent(project)}/persons/`;
  const lookup = new URL(path, host);
  lookup.searchParams.set("distinct_id", userId);
  const headers = { Authorization: `Bearer ${key}` };
  const response = await fetch(lookup, { headers, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error("Could not look up PostHog person");
  const { results } = await response.json() as { results: { id: string }[] };
  for (const person of results) {
    const target = new URL(`${path}${encodeURIComponent(person.id)}/`, host);
    target.searchParams.set("delete_events", "true");
    target.searchParams.set("delete_recordings", "true");
    const result = await fetch(target, { method: "DELETE", headers, signal: AbortSignal.timeout(8_000) });
    if (!result.ok && result.status !== 404) throw new Error("PostHog refused deletion");
  }
}

export async function processAccountDeletion(userId: string) {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + 6 * 60_000);
  const claim = await db.accountDeletion.updateMany({
    where: { userId, requestedAt: { not: null }, nextAttemptAt: { lte: now },
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    data: { lockedUntil },
  });
  if (!claim.count) return;
  const release = async (nextAttemptAt: Date) => {
    await db.accountDeletion.updateMany({
      where: { userId, lockedUntil },
      data: { lockedUntil: null, nextAttemptAt },
    });
  };

  let step = "billing";
  try {
    const job = await db.accountDeletion.findUniqueOrThrow({
      where: { userId }, include: { user: true },
    });
    await cancelSubscriptions(job.user);
    if (job.uploadSafeAt && job.uploadSafeAt.getTime() > Date.now()) {
      await release(job.uploadSafeAt);
      return;
    }
    step = "uploads";
    await deleteUploads(userId);
    step = "analytics";
    await deleteAnalytics(userId);
    step = "database";
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      const owned = await tx.accountDeletion.findFirst({ where: { userId, lockedUntil } });
      if (!owned) return;
      const billing = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { subscriptionId: true, customerId: true, paymentEnvironment: true },
      });
      if (billing.subscriptionId !== job.user.subscriptionId ||
          billing.customerId !== job.user.customerId ||
          billing.paymentEnvironment !== job.user.paymentEnvironment) {
        step = "billing changed during cleanup";
        throw new Error("Check the latest subscription before deleting the account");
      }
      const courses = await tx.course.findMany({ where: { userId }, select: { id: true } });
      await tx.course.deleteMany({ where: { userId } });
      await tx.lead.deleteMany({ where: { email: { equals: job.user.email, mode: "insensitive" } } });
      await tx.rateLimit.deleteMany({
        where: { key: { in: [
          `upload:${userId}`, `launch:clone:${userId}`, `launch:youtube:${userId}`,
          ...courses.flatMap(({ id }) => [`launch:event:${id}`, `launch:lead:${id}`]),
        ] } },
      });
      await tx.billingEmail.deleteMany({ where: { userId } });
      await tx.verification.deleteMany({
        where: { OR: [{ value: userId }, { identifier: job.user.email }] },
      });
      await tx.adminVerification.deleteMany({ where: { identifier: job.user.email } });
      await tx.adminAuditLog.deleteMany({ where: { OR: [{ actorUserId: userId }, { targetId: userId }] } });
      await tx.example.updateMany({ where: { createdBy: userId }, data: { createdBy: null } });
      await tx.user.delete({ where: { id: userId } });
    });
  } catch {
    console.error("Account deletion will retry", { step });
    await release(new Date(Date.now() + 5 * 60_000));
    throw new Error("Account deletion cleanup is pending");
  }
}
