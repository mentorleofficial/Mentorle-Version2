import { useEffect } from "react";
import { MENTEE_SITE_URL } from "@/lib/menteeSite";

// Mentee pages that moved to mentorle.in (signup): a full redirect, keeping the query string.
export default function MenteeSiteRedirect({ path }: { path: string }) {
  useEffect(() => {
    window.location.replace(`${MENTEE_SITE_URL}${path}${window.location.search}`);
  }, [path]);
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
    </div>
  );
}
