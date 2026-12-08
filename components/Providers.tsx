"use client";

import React, { useEffect, useState } from "react";
import posthog from "posthog-js";
import { useSession } from "@/lib/auth-client";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";

// Ties PostHog to the signed-in user. Covers email and social sign-in (the latter
// redirects back to the app) as well as already-signed-in page loads.
// Logout is handled by posthog.reset() in the sign-out handler.
function PostHogIdentify() {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const email = session?.user?.email;
  const name = session?.user?.name;

  useEffect(() => {
    if (!userId || !posthog.__loaded) return;
    if (posthog.get_distinct_id() === userId) return;
    posthog.identify(userId, { email, name });
  }, [userId, email, name]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());

  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem
      disableTransitionOnChange
    >
      <QueryClientProvider client={queryClient}>
        <PostHogIdentify />
        {children}
        <Toaster />
      </QueryClientProvider>
    </NextThemesProvider>
  );
}
