import { lazy, Suspense } from "react";
import { useAuth } from "@/contexts/AuthContext";
import AppLayout from "@/components/AppLayout";
import { Skeleton } from "@/components/ui/skeleton";

// Each role's dashboard is its own download: mentors don't load the admin dashboard's charts (recharts, ~400KB).
const AdminDashboard = lazy(() => import("@/components/dashboards/AdminDashboard"));
const MentorDashboard = lazy(() => import("@/components/dashboards/MentorDashboard"));

const DashboardFallback = () => (
  <div className="space-y-6" aria-busy="true">
    <Skeleton className="h-10 w-64" />
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}
    </div>
    <Skeleton className="h-72" />
  </div>
);

// The platform is for mentors and admins; mentees use mentorle.in (AuthContext signs them out here).
const Dashboard = () => {
  const { profile } = useAuth();

  return (
    <AppLayout>
      <div className="space-y-6">
        <Suspense fallback={<DashboardFallback />}>
          {profile?.role === "admin" && <AdminDashboard />}
          {profile?.role === "mentor" && <MentorDashboard />}
        </Suspense>
      </div>
    </AppLayout>
  );
};

export default Dashboard;
