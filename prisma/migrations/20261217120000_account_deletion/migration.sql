CREATE TABLE "AccountDeletion" (
    "userId" TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "challengeId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "requestedAt" TIMESTAMP(3),
    "uploadSafeAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3)
);

CREATE INDEX "AccountDeletion_requestedAt_nextAttemptAt_idx"
    ON "AccountDeletion" ("requestedAt", "nextAttemptAt");

-- Serialize session creation with revocation, including concurrent sign-ins.
CREATE FUNCTION reject_write_during_account_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "user" WHERE "id" = NEW."userId" FOR UPDATE;
    IF EXISTS (SELECT 1 FROM "AccountDeletion" WHERE "userId" = NEW."userId" AND "requestedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'Account deletion is in progress' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER reject_session_during_account_deletion
    BEFORE INSERT ON "session" FOR EACH ROW
    EXECUTE FUNCTION reject_write_during_account_deletion();

CREATE TRIGGER reject_admin_session_during_account_deletion
    BEFORE INSERT ON "AdminSession" FOR EACH ROW
    EXECUTE FUNCTION reject_write_during_account_deletion();

CREATE TRIGGER reject_upload_during_account_deletion
    BEFORE INSERT ON "UploadAllocation" FOR EACH ROW
    EXECUTE FUNCTION reject_write_during_account_deletion();

CREATE TRIGGER reject_publication_during_account_deletion
    BEFORE INSERT OR UPDATE OF "isPublic", "isPublished" ON "Course"
    FOR EACH ROW WHEN (NEW."isPublic" OR NEW."isPublished")
    EXECUTE FUNCTION reject_write_during_account_deletion();
