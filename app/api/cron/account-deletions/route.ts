import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processAccountDeletion } from "@/lib/account-deletion";
import { db } from "@/lib/prisma";

export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Cron is not configured" }, { status: 503 });
  const token = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const now = new Date();
  await db.accountDeletion.deleteMany({
    where: { requestedAt: null, issuedAt: { lt: new Date(now.getTime() - 10 * 60_000) } },
  });
  const jobs = await db.accountDeletion.findMany({
    where: { requestedAt: { not: null }, nextAttemptAt: { lte: now },
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    orderBy: { nextAttemptAt: "asc" },
    select: { userId: true },
    take: 20,
  });
  const deadline = Date.now() + 240_000;
  let failed = 0;
  let attempted = 0;
  for (const job of jobs) {
    if (Date.now() > deadline) break;
    attempted++;
    try {
      await processAccountDeletion(job.userId);
    } catch {
      failed++;
    }
  }
  return NextResponse.json({ attempted, failed }, { status: failed ? 500 : 200 });
}
