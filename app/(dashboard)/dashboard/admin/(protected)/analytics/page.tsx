import { requireAdminPage } from "@/lib/admin/guard";
import { PostHogAnalyticsView } from "@/components/admin/PostHogAnalyticsView";

export default async function PostHogAnalyticsPage() {
  await requireAdminPage();
  return <PostHogAnalyticsView />;
}
