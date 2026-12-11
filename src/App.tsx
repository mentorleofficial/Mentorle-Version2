import { lazy, Suspense } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, Navigate } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/contexts/AuthContext";
import { BrandingProvider } from "@/contexts/BrandingContext";
import { StickyActionBarProvider } from "@/contexts/StickyActionBarContext";
import RoleGuard from "@/components/RoleGuard";
import ErrorBoundary from "@/components/ErrorBoundary";
import RouteFallback from "@/components/RouteFallback";
import MenteeSiteRedirect from "@/components/MenteeSiteRedirect";
import { queryClient } from "@/lib/queryClient";

const Login = lazy(() => import("@/pages/Login"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const AdminUsers = lazy(() => import("@/pages/AdminUsers"));
const AdminSettings = lazy(() => import("@/pages/AdminSettings"));
const AdminAuditLogs = lazy(() => import("@/pages/AdminAuditLogs"));
const AdminApplications = lazy(() => import("@/pages/AdminApplications"));
const AdminOfferings = lazy(() => import("@/pages/AdminOfferings"));
const AdminSessions = lazy(() => import("@/pages/AdminSessions"));
const AdminFeedback = lazy(() => import("@/pages/AdminFeedback"));
const AdminGeneralFeedback = lazy(() => import("@/pages/AdminGeneralFeedback"));
const MentorMentees = lazy(() => import("@/pages/MentorMentees"));
const MentorLanding = lazy(() => import("@/pages/MentorLanding"));
const MentorProfile = lazy(() => import("@/pages/MentorProfile"));
const MentorOfferings = lazy(() => import("@/pages/MentorOfferings"));
const OfferingBookings = lazy(() => import("@/pages/OfferingBookings"));
const BookingDetail = lazy(() => import("@/pages/BookingDetail"));
const MentorAvailability = lazy(() => import("@/pages/MentorAvailability"));
const MentorSessions = lazy(() => import("@/pages/MentorSessions"));
const MentorEvents = lazy(() => import("@/pages/MentorEvents"));
const AdminEvents = lazy(() => import("@/pages/AdminEvents"));
const SessionFeedback = lazy(() => import("@/pages/SessionFeedback"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const AccountPrivacy = lazy(() => import("@/pages/AccountPrivacy"));
const AdminPrivacyRequests = lazy(() => import("@/pages/AdminPrivacyRequests"));
const MentorLeaderboard = lazy(() => import("@/pages/MentorLeaderboard"));
const ResetPassword = lazy(() => import("@/pages/ResetPassword"));
const ForgotPassword = lazy(() => import("@/pages/ForgotPassword"));
const PrivacyPolicy = lazy(() => import("@/pages/PrivacyPolicy"));
const AdminMemberships = lazy(() => import("@/pages/AdminMemberships"));
const AdminEventMode = lazy(() => import("@/pages/AdminEventMode"));
const AdminEventStage = lazy(() => import("@/pages/AdminEventStage"));
const AdminSpeakerRequests = lazy(() => import("@/pages/AdminSpeakerRequests"));
const AdminContactMessages = lazy(() => import("@/pages/AdminContactMessages"));
const AdminBooks = lazy(() => import("@/pages/AdminBooks"));
const AdminBookEditor = lazy(() => import("@/pages/AdminBookEditor"));
const AdminBookOrders = lazy(() => import("@/pages/AdminBookOrders"));
const MentorEarnings = lazy(() => import("@/pages/MentorEarnings"));
const AdminWithdrawals = lazy(() => import("@/pages/AdminWithdrawals"));
const AdminRefunds = lazy(() => import("@/pages/AdminRefunds"));
const AdminMentorEarnings = lazy(() => import("@/pages/AdminMentorEarnings"));
const FeedbackInbox = lazy(() => import("@/pages/FeedbackInbox"));

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        {/* Opt in to React Router v7 behaviour now (silences its warnings; no route here relies on the old behaviour). */}
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <BrandingProvider>
            <AuthProvider>
              <StickyActionBarProvider>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route path="/" element={<Navigate to="/login" replace />} />
                  <Route path="/admin" element={<Navigate to="/admin/applications" replace />} />
                  <Route path="/mentor" element={<Navigate to="/dashboard" replace />} />
                  <Route path="/login" element={<Login />} />
                  <Route path="/reset-password" element={<ResetPassword />} />
                  <Route path="/forgot-password" element={<ForgotPassword />} />
                  <Route path="/become-a-mentor" element={<MentorLanding />} />
                  <Route path="/dashboard" element={<RoleGuard allowedRoles={["admin", "mentor"]}><Dashboard /></RoleGuard>} />
                  <Route path="/admin/applications" element={<RoleGuard allowedRoles={["admin"]}><AdminApplications /></RoleGuard>} />
                  <Route path="/admin/events" element={<RoleGuard allowedRoles={["admin"]}><AdminEvents /></RoleGuard>} />
                  <Route path="/admin/users" element={<RoleGuard allowedRoles={["admin"]}><AdminUsers /></RoleGuard>} />
                  <Route path="/admin/offerings" element={<RoleGuard allowedRoles={["admin"]}><AdminOfferings /></RoleGuard>} />
                  <Route path="/admin/settings" element={<RoleGuard allowedRoles={["admin"]}><AdminSettings /></RoleGuard>} />
                  <Route path="/admin/sessions" element={<RoleGuard allowedRoles={["admin"]}><AdminSessions /></RoleGuard>} />
                  <Route path="/admin/memberships" element={<RoleGuard allowedRoles={["admin"]}><AdminMemberships /></RoleGuard>} />
                  <Route path="/admin/event-mode" element={<RoleGuard allowedRoles={["admin"]}><AdminEventMode /></RoleGuard>} />
                  <Route path="/admin/event-mode/:id/stage" element={<RoleGuard allowedRoles={["admin"]}><AdminEventStage /></RoleGuard>} />
                  <Route path="/admin/speaker-requests" element={<RoleGuard allowedRoles={["admin"]}><AdminSpeakerRequests /></RoleGuard>} />
                  <Route path="/admin/messages" element={<RoleGuard allowedRoles={["admin"]}><AdminContactMessages /></RoleGuard>} />
                  <Route path="/admin/books" element={<RoleGuard allowedRoles={["admin"]}><AdminBooks /></RoleGuard>} />
                  <Route path="/admin/books/:id" element={<RoleGuard allowedRoles={["admin"]}><AdminBookEditor /></RoleGuard>} />
                  <Route path="/admin/book-orders" element={<RoleGuard allowedRoles={["admin"]}><AdminBookOrders /></RoleGuard>} />
                  <Route path="/admin/withdrawals" element={<RoleGuard allowedRoles={["admin"]}><AdminWithdrawals /></RoleGuard>} />
                  <Route path="/admin/refunds" element={<RoleGuard allowedRoles={["admin"]}><AdminRefunds /></RoleGuard>} />
                  <Route path="/admin/mentor-earnings" element={<RoleGuard allowedRoles={["admin"]}><AdminMentorEarnings /></RoleGuard>} />
                  <Route path="/admin/feedback" element={<RoleGuard allowedRoles={["admin"]}><AdminFeedback /></RoleGuard>} />
                  <Route path="/admin/general-feedback" element={<RoleGuard allowedRoles={["admin"]}><AdminGeneralFeedback /></RoleGuard>} />
                  <Route path="/admin/audit-logs" element={<RoleGuard allowedRoles={["admin"]}><AdminAuditLogs /></RoleGuard>} />
                  <Route path="/admin/privacy-requests" element={<RoleGuard allowedRoles={["admin"]}><AdminPrivacyRequests /></RoleGuard>} />
                  <Route path="/account/privacy" element={<RoleGuard allowedRoles={["admin", "mentor"]}><AccountPrivacy /></RoleGuard>} />
                  <Route path="/mentor/mentees" element={<RoleGuard allowedRoles={["mentor"]}><MentorMentees /></RoleGuard>} />
                  <Route path="/mentor/profile" element={<RoleGuard allowedRoles={["mentor"]}><MentorProfile /></RoleGuard>} />
                  <Route path="/mentor/offerings" element={<RoleGuard allowedRoles={["mentor"]}><MentorOfferings /></RoleGuard>} />
                  <Route path="/mentor/offerings/:offeringId/bookings" element={<RoleGuard allowedRoles={["mentor"]}><OfferingBookings /></RoleGuard>} />
                  <Route path="/mentor/offerings/:offeringId/bookings/:bookingId" element={<RoleGuard allowedRoles={["mentor"]}><BookingDetail /></RoleGuard>} />
                  <Route path="/mentor/sessions/:sessionId" element={<RoleGuard allowedRoles={["mentor"]}><BookingDetail /></RoleGuard>} />
                  <Route path="/mentor/availability" element={<RoleGuard allowedRoles={["mentor"]}><MentorAvailability /></RoleGuard>} />
                  <Route path="/mentor/sessions" element={<RoleGuard allowedRoles={["mentor"]}><MentorSessions /></RoleGuard>} />
                  <Route path="/mentor/events" element={<RoleGuard allowedRoles={["mentor"]}><MentorEvents /></RoleGuard>} />
                  <Route path="/mentor/leaderboard" element={<RoleGuard allowedRoles={["mentor", "admin"]}><MentorLeaderboard /></RoleGuard>} />
                  <Route path="/mentor/earnings" element={<RoleGuard allowedRoles={["mentor"]}><MentorEarnings /></RoleGuard>} />
                  <Route path="/session/:id/feedback" element={<RoleGuard allowedRoles={["mentor"]}><SessionFeedback /></RoleGuard>} />
                  <Route path="/feedback" element={<RoleGuard allowedRoles={["mentor"]}><FeedbackInbox /></RoleGuard>} />
                  <Route path="/privacy-policy" element={<PrivacyPolicy />} />
                  <Route path="/privacy-policy/:version" element={<RoleGuard allowedRoles={["admin"]}><PrivacyPolicy /></RoleGuard>} />

                  {/* Moved to mentorle.in: the mentee side and public mentor profiles. Old links (emails, search
                      results, shared profiles) land on the matching page there. Static /mentor/* routes above win
                      over /mentor/:slug. */}
                  <Route path="/signup" element={<MenteeSiteRedirect path="/signup" />} />
                  <Route path="/mentor/:slug" element={<MenteeSiteRedirect path="/mentors/:slug" />} />
                  <Route path="/mentors" element={<MenteeSiteRedirect path="/mentors" />} />
                  <Route path="/mentors/:slug" element={<MenteeSiteRedirect path="/mentors/:slug" />} />
                  <Route path="/book/:mentorId" element={<MenteeSiteRedirect path="/mentors" />} />
                  <Route path="/mentee" element={<MenteeSiteRedirect path="/sessions" />} />
                  <Route path="/mentee/sessions" element={<MenteeSiteRedirect path="/sessions" />} />
                  <Route path="/mentee/book" element={<MenteeSiteRedirect path="/mentors" />} />
                  <Route path="/mentee/tasks" element={<MenteeSiteRedirect path="/sessions" />} />
                  <Route path="/mentee/profile" element={<MenteeSiteRedirect path="/account" />} />
                  <Route path="/onboarding/mentee" element={<MenteeSiteRedirect path="/onboarding" />} />
                  <Route path="/mentee/events" element={<MenteeSiteRedirect path="/events" />} />
                  <Route path="/mentee/plus" element={<MenteeSiteRedirect path="/pricing" />} />
                  <Route path="/mentee/*" element={<MenteeSiteRedirect path="/" />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
              </StickyActionBarProvider>
            </AuthProvider>
          </BrandingProvider>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
