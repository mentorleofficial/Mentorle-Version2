import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { MENTEE_SITE_URL } from "@/lib/menteeSite";

// Pages that moved to mentorle.in (the mentee side, mentor profiles): a full redirect, keeping the query string.
// `path` may use the route's params, e.g. "/mentors/:slug".
export default function MenteeSiteRedirect({ path }: { path: string }) {
  const params = useParams();
  const target = path.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
  useEffect(() => {
    window.location.replace(`${MENTEE_SITE_URL}${target}${window.location.search}`);
  }, [target]);
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
    </div>
  );
}
