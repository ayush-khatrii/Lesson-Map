"use client";

import { useState, type FormEvent } from "react";
import posthog from "posthog-js";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function DeleteAccount({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<"send" | "confirm" | null>(null);
  const [error, setError] = useState("");

  async function request(action: "send" | "confirm") {
    if (pending) return;
    setPending(action);
    setError("");
    try {
      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "confirm" ? { action, code } : { action }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "Something went wrong. Please try again.");
        return;
      }
      if (action === "confirm") {
        posthog.reset();
        window.location.replace("/account-deletion/requested");
        return;
      }
      setCode("");
      setSent(true);
    } catch {
      setError("Could not reach LessonMap. Please try again.");
    } finally {
      setPending(null);
    }
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sent && /^\d{6}$/.test(code)) void request("confirm");
  }

  return (
    <section aria-labelledby="delete-account-heading" className="rounded-lg border border-destructive/30 p-4 sm:p-5">
      <h2 id="delete-account-heading" className="text-sm font-semibold">Danger zone</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Permanently delete your LessonMap account and its content.
      </p>
      <Dialog open={open} onOpenChange={value => {
        if (pending) return;
        setOpen(value);
        if (!value) {
          setError("");
          setCode("");
        }
      }}>
        <DialogTrigger asChild>
          <Button variant="destructive" size="sm" className="mt-4">Delete account</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your LessonMap account?</DialogTitle>
            <DialogDescription>
              Your courses, uploads, progress, and public links will be permanently removed.
              Your access ends when you confirm, and your subscription will be cancelled without
              waiting for renewal. This action cannot be undone. Billing records and backups may
              be retained separately.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={confirm}>
            {sent ? (
              <div className="space-y-2">
                <Label htmlFor="account-deletion-code">Six-digit code sent to {email}</Label>
                <Input id="account-deletion-code" inputMode="numeric" autoComplete="one-time-code"
                  value={code} maxLength={6} disabled={pending !== null}
                  onChange={event => setCode(event.target.value.replace(/\D/g, ""))} />
                <Button type="button" variant="ghost" size="sm" disabled={pending !== null}
                  onClick={() => void request("send")}>
                  {pending === "send" ? "Sending…" : "Resend code"}
                </Button>
              </div>
            ) : null}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending !== null}
                onClick={() => setOpen(false)}>Keep my account</Button>
              {sent ? (
                <Button type="submit" variant="destructive" disabled={pending !== null || code.length !== 6}>
                  {pending === "confirm" ? "Requesting deletion…" : "Permanently delete my account"}
                </Button>
              ) : (
                <Button type="button" disabled={pending !== null} onClick={() => void request("send")}>
                  {pending === "send" ? "Sending…" : "Email me a code"}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
