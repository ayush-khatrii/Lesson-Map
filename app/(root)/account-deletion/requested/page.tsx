import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Account deletion requested",
  robots: { index: false, follow: false },
};

export default function AccountDeletionRequested() {
  return (
    <main className="mx-auto max-w-lg px-6 pb-20 pt-32">
      <h1 className="text-2xl font-semibold tracking-tight">Account deletion requested</h1>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        You’ve been signed out. LessonMap is cancelling any subscription and removing your account data.
      </p>
      <Button asChild className="mt-6"><Link href="/">Back to LessonMap</Link></Button>
    </main>
  );
}
