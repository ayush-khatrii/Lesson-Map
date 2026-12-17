const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { PGlite } = require("@electric-sql/pglite");
const { PGLiteSocketServer } = require("@electric-sql/pglite-socket");
const { PrismaPg } = require("@prisma/adapter-pg");
const { PrismaClient } = require("../app/generated/prisma/client.ts");

function load(file, dependencies) {
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, {
    module, exports: module.exports, AbortSignal, Buffer,
    process: { env: {
      BETTER_AUTH_SECRET: "test-only-key",
      NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "test-analytics-token",
    } },
    console: { error() {} },
    require(id) {
      if (id in dependencies) return dependencies[id];
      return require(id);
    },
  });
  return module.exports;
}

test("account deletion verifies email ownership, blocks access and retries failed immediate cancellation", { timeout: 60_000 }, async t => {
  const pg = new PGlite();
  const server = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port: 0, maxConnections: 4 });
  let db;
  t.after(async () => {
    await db?.$disconnect();
    await server.stop();
    await pg.close();
  });
  for (const directory of fs.readdirSync("prisma/migrations").sort()) {
    const path = `prisma/migrations/${directory}/migration.sql`;
    if (fs.existsSync(path)) await pg.exec(fs.readFileSync(path, "utf8"));
  }
  await new Promise((resolve, reject) => {
    server.addEventListener("error", event => reject(event.detail), { once: true });
    server.start().then(resolve, reject);
  });
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: `postgresql://postgres@${server.getServerConn()}/postgres` }),
  });
  const user = await db.user.create({
    data: {
      name: "Test", email: "test@example.com", emailVerified: true, plan: "CREATOR",
      subscriptionId: "sub_test", customerId: "cus_test", paymentEnvironment: "TEST",
    },
  });
  const sessionData = { id: "test_session", token: "test_token", userId: user.id, expiresAt: new Date(Date.now() + 600_000) };
  const session = await db.session.create({ data: sessionData });
  const course = await db.course.create({ data: { userId: user.id, courseName: "Course", description: "", isPublic: true } });
  const key = `lesson-resources/${user.id}/file.pdf`;
  const objects = new Set([key, "lesson-resources/another-user/file.pdf"]);
  class ListObjectsV2Command { constructor(input) { this.input = input; } }
  class DeleteObjectsCommand { constructor(input) { this.input = input; } }
  let dodoStatus = "active";
  let cancellations = 0;
  const { processAccountDeletion } = load("lib/account-deletion.ts", {
    "server-only": {},
    "@/lib/prisma": { db },
    "@/lib/payments/config": { paymentCredentials: () => ({ apiKey: "test", environment: "test_mode" }), productIdForPlan: () => undefined },
    "@/lib/payments/dodopayments": { createDodoPayments: () => ({
      customers: { async *list() {} },
      subscriptions: {
        retrieve: async () => ({ status: dodoStatus }),
        async *list() {},
        update: async (id, patch) => {
          assert.equal(id, "sub_test");
          assert.equal(patch.status, "cancelled");
          assert.equal(patch.cancel_at_next_billing_date, false);
          if (++cancellations === 1) throw new Error("temporary Dodo failure");
          dodoStatus = "cancelled";
          return { status: dodoStatus };
        },
      },
    }) },
    "@aws-sdk/client-s3": { ListObjectsV2Command, DeleteObjectsCommand },
    "@/lib/r2/r2-client": {
      isR2Configured: () => true,
      getR2Bucket: () => "test-only",
      getR2: () => ({
        async send(command) {
          if (command instanceof ListObjectsV2Command) {
            return { Contents: [...objects].filter(key => key.startsWith(command.input.Prefix)).map(Key => ({ Key })) };
          }
          assert.ok(command instanceof DeleteObjectsCommand);
          for (const { Key } of command.input.Delete.Objects) objects.delete(Key);
          return {};
        },
      }),
    },
  });
  const callbacks = [];
  let message;
  const { POST } = load("app/api/account/delete/route.ts", {
    "next/server": { NextResponse: Response, after: callback => callbacks.push(callback) },
    "@/lib/account-deletion": { processAccountDeletion },
    "@/lib/auth": { auth: { api: { getSession: async () => ({ user, session }) } } },
    "@/lib/email/send": { sendEmailAction: async event => { message = event; return { status: "sent" }; } },
    "@/lib/payments/request-security": { isSameOriginRequest: request => request.headers.get("origin") === "https://lessonmap.org" },
    "@/lib/prisma": { db },
    "@/lib/r2/upload-policy": { UPLOAD_URL_TTL_SECONDS: 300 },
  });
  const post = (body, origin = "https://lessonmap.org") => POST(new Request("https://lessonmap.org/api/account/delete", {
    method: "POST", headers: { origin }, body: JSON.stringify(body),
  }));
  assert.equal((await post({ action: "send" }, "https://other.example")).status, 403);
  assert.equal((await post({ action: "send", email: "other@example.com" })).status, 200);
  assert.equal(message.to, user.email);
  assert.equal((await post({ action: "send" })).status, 429);
  const invalidCode = message.code === "000000" ? "111111" : "000000";
  assert.equal((await post({ action: "confirm", code: invalidCode })).status, 400);
  await db.accountDeletion.update({ where: { userId: user.id }, data: { issuedAt: new Date(0) } });
  assert.equal((await post({ action: "confirm", code: message.code })).status, 400);
  assert.equal((await post({ action: "send" })).status, 200);
  assert.equal((await post({ action: "confirm", code: message.code })).status, 202);
  assert.equal((await post({ action: "confirm", code: message.code })).status, 401);
  assert.equal(await db.session.count({ where: { userId: user.id } }), 0);
  await assert.rejects(db.session.create({ data: sessionData }), /Account deletion is in progress/);
  assert.equal((await db.course.findUnique({ where: { id: course.id } })).isPublic, false);

  await callbacks[0]();
  assert.equal(cancellations, 1);
  assert.ok(objects.has(key));
  assert.equal(await db.user.count({ where: { id: user.id } }), 1);
  await db.accountDeletion.update({ where: { userId: user.id }, data: { nextAttemptAt: new Date(0) } });
  await processAccountDeletion(user.id);
  assert.equal(cancellations, 2);
  assert.deepEqual([...objects], ["lesson-resources/another-user/file.pdf"]);
  assert.equal(await db.user.count({ where: { id: user.id } }), 0);
  assert.equal(await db.course.count({ where: { id: course.id } }), 0);
  assert.equal(await db.accountDeletion.count({ where: { userId: user.id } }), 0);
});
