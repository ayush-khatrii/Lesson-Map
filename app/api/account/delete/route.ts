import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { processAccountDeletion } from "@/lib/account-deletion";
import { auth } from "@/lib/auth";
import { sendEmailAction } from "@/lib/email/send";
import { isSameOriginRequest } from "@/lib/payments/request-security";
import { db } from "@/lib/prisma";
import { UPLOAD_URL_TTL_SECONDS } from "@/lib/r2/upload-policy";

export const maxDuration = 300;

const requestBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send") }),
  z.object({ action: z.literal("confirm"), code: z.string().regex(/^\d{6}$/) }),
]);
const lifetime = 10 * 60_000;
const resendInterval = 60_000;
const maxAttempts = 5;

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return error("Invalid request origin.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return error("Please sign in again.", 401);
  const body = requestBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return error("Enter a valid six-digit code.", 400);

  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret) return error("Account deletion is temporarily unavailable.", 503);
  const userId = session.user.id;
  const hashCode = (challengeId: string, email: string, code: string) =>
    createHmac("sha256", secret).update(JSON.stringify([userId, email, challengeId, code])).digest("hex");

  try {
    const result = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: userId }, select: { email: true, name: true, emailVerified: true },
      });
      const currentSession = await tx.session.findUnique({
        where: { id: session.session.id }, select: { userId: true, expiresAt: true },
      });
      if (!user || currentSession?.userId !== userId || currentSession.expiresAt <= new Date())
        return { error: "Please sign in again.", status: 401 } as const;
      if (!user.emailVerified) return { error: "Verify your email before deleting your account.", status: 403 } as const;

      const challenge = await tx.accountDeletion.findUnique({ where: { userId } });
      if (challenge?.requestedAt) return { accepted: true } as const;
      const now = new Date();

      if (body.data.action === "send") {
        if (challenge && now.getTime() - challenge.issuedAt.getTime() < resendInterval)
          return { error: "Wait one minute before requesting another code.", status: 429 } as const;
        const challengeId = randomUUID();
        const code = String(randomInt(1_000_000)).padStart(6, "0");
        const data = { challengeId, codeHash: hashCode(challengeId, user.email, code), issuedAt: now, attempts: 0 };
        await tx.accountDeletion.upsert({ where: { userId }, create: { userId, ...data }, update: data });
        return { challengeId, code, email: user.email, name: user.name } as const;
      }

      if (!challenge || now.getTime() - challenge.issuedAt.getTime() >= lifetime)
        return { error: "This code has expired. Request a new code.", status: 400 } as const;
      if (challenge.attempts >= maxAttempts)
        return { error: "Too many attempts. Request a new code.", status: 429 } as const;

      const expected = Buffer.from(challenge.codeHash, "hex");
      const supplied = Buffer.from(hashCode(challenge.challengeId, user.email, body.data.code), "hex");
      if (!timingSafeEqual(expected, supplied)) {
        await tx.accountDeletion.update({ where: { userId }, data: { attempts: { increment: 1 } } });
        return { error: "The code is incorrect.", status: 400 } as const;
      }

      const recentUpload = await tx.uploadAllocation.findFirst({
        where: { userId, createdAt: { gt: new Date(now.getTime() - (UPLOAD_URL_TTL_SECONDS + 30) * 1000) } },
        select: { key: true },
      });
      await tx.accountDeletion.update({
        where: { userId },
        data: { requestedAt: now, codeHash: "", nextAttemptAt: now,
          uploadSafeAt: recentUpload ? new Date(now.getTime() + (UPLOAD_URL_TTL_SECONDS + 30) * 1000) : null },
      });
      await tx.session.deleteMany({ where: { userId } });
      await tx.adminSession.deleteMany({ where: { userId } });
      await tx.course.updateMany({ where: { userId }, data: { isPublic: false, isPublished: false } });
      return { accepted: true } as const;
    });

    if ("error" in result && result.error) return error(result.error, result.status);
    if (result.accepted) {
      after(async () => { await processAccountDeletion(userId).catch(() => {}); });
      return NextResponse.json({ accepted: true }, { status: 202 });
    }
    if ("code" in result && result.code) {
      const delivery = await sendEmailAction({
        action: "ACCOUNT_DELETION_CODE", code: result.code,
        eventId: result.challengeId, to: result.email, name: result.name,
      });
      if (delivery.status === "sent") return NextResponse.json({ sent: true });
      await db.accountDeletion.deleteMany({ where: { userId, challengeId: result.challengeId, requestedAt: null } });
      return error("Could not send the code. Please try again.", 503);
    }
    return error("Account deletion is temporarily unavailable.", 503);
  } catch {
    console.error("Account deletion request failed");
    return error("Account deletion is temporarily unavailable.", 503);
  }
}
