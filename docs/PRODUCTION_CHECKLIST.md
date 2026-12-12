# Production Readiness Checklist

A living checklist for shipping Mentorle to production. Tick items as they're completed.

---

## 1. Security

- [x] No private keys in frontend (`.env` only has `VITE_*` publishable values)
- [x] `SUPABASE_SERVICE_ROLE_KEY` only in edge function secrets
- [x] RLS enabled on all `public` tables (auto-enforced by `rls_auto_enable` event trigger)
- [x] Roles stored in `user_roles` with `has_role()` security-definer function
- [ ] Audit `approve-mentor-application` for the same auth pattern
- [x] `mentor-resumes` bucket is private; `branding-assets` bucket has admin-only write RLS
- [x] Security headers configured in `vercel.json` (HSTS, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, CSP)
- [ ] Run `security--run_security_scan` and resolve findings
- [ ] Run `supabase--linter` and resolve warnings

## 2. Performance

- [x] Route-level code splitting via `React.lazy()` + `<Suspense>`
- [x] React Query defaults tuned (`staleTime`, `gcTime`, `refetchOnWindowFocus: false`)
- [x] Vite manual chunks for `react`, `radix`, `supabase`, `recharts`
- [x] `<link rel="preconnect">` to Supabase URL in `index.html`
- [ ] Add `loading="lazy" decoding="async"` to non-hero images
- [ ] Run `npm run build` and inspect bundle sizes (consider `rollup-plugin-visualizer`)

## 3. State management

- [x] Auth state via `AuthContext`
- [x] Branding state via `BrandingContext`
- [ ] Migrate page data fetching from `useEffect + useState` to `useQuery` (start: `MentorDirectory` ✅, then `AdminUsers`, `AdminApplications`)
- [ ] Migrate forms to `react-hook-form` + `zod` (`MentorApplicationForm`, `BookSession`)

## 4. Error handling & resilience

- [x] Top-level `<ErrorBoundary>` in `App.tsx`
- [x] `<Suspense>` fallback for lazy routes
- [x] Standardized Supabase error helper (`src/lib/handleError.ts`)
- [x] React Query `QueryCache` / `MutationCache` global error handlers

## 5. Observability

- [ ] Wire Sentry behind `VITE_SENTRY_DSN` (requires DSN)
- Edge function logs: Supabase Dashboard → Functions → `<name>` → Logs

## 6. Vercel / hosting

If migrating from Lovable hosting to Vercel:
- [x] `vercel.json` with SPA rewrites + security headers + `cleanUrls`
- Build command: `npm run build`, output dir: `dist`
- Env vars in Vercel: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` (Production + Preview). **Never** add the service role key.
- Update Supabase Auth → URL Configuration → Site URL + Redirect URLs to match production domain
- `robots.txt` allows production, disallows previews

## 7. SEO / metadata

- [ ] Replace OG image with production asset (currently a Lovable preview)
- [ ] Set `meta name="author"` to your org
- [x] `<link rel="canonical">` in `index.html`

## 8. Code structure ("microservices" equivalent)

- [x] Feature folder convention started under `src/features/{feature}/{api,hooks,components}`
- [x] Mentors slice migrated as the template (`src/features/mentors`)
- [ ] Migrate remaining features (`auth`, `sessions`, `admin`, `branding`) incrementally
- Edge functions stay small and single-purpose (one concern per function)

## 9. CI / quality gates

Recommended GitHub Action steps (not yet committed — ask before adding):
- `npm ci`
- `npm run lint`
- `tsc --noEmit`
- `npm run test`
- `npm run build`
- `! grep -r "SERVICE_ROLE" src/` (fail if matched)

## 10. Auth / config sanity

- [x] `AuthContext` defers profile fetch with `setTimeout(..., 0)` to avoid auth deadlock
- [ ] Supabase Auth dashboard: Site URL = prod domain
- [ ] Supabase Auth dashboard: Redirect URLs include prod + `http://localhost:8080`
- [x] OTP length = 8 (matches `config.toml`)
- [ ] Keep Supabase email signup on: mentees sign up on mentorle.in (email code) against this same project

## 11. Mentor + admin only release (2026-12-08)

- [ ] Apply migrations `20261208120000_mentor_event_commission`, `20261208130000_plan_sessions_grid_payout`, `20261208140000_withdrawals_only_through_request`
- [ ] Deploy edge functions `send-feedback-request`, `admin-manage-user`, `mentor-application-submitted-email`
- [ ] Delete the removed edge functions `jwt-exchange` and `validate-jwt-config` from the project
- [ ] `MENTEE_SITE_URL` secret set (defaults to `https://mentorle.in`)
- [ ] Supabase Auth Redirect URLs include `https://mentorle.in/reset-password` (mentee invites now land there)
- [ ] Deploy mentorle.in with the `/sessions?rate=` link and invite-link support on `/reset-password`

## 12. Multi-day events (2026-12-10)

- [ ] Apply migration `20261210120000_multi_day_events` (event_days(), event_day_reminders, due_event_days(), confirmation_sent_at)
- [ ] Deploy the new edge function `send-event-email` (verify_jwt = false; it checks the caller itself)
- [ ] Redeploy `send-session-reminders` (now also sends a reminder before each event day) and the payment functions that share `_shared/payments.ts` (`cashfree-webhook`, `cashfree-verify-order`) so paid event registrations get the registration email
- [ ] Deploy mentorle.in (event schedules, per-day join links, event days in My sessions); it falls back to one day per event if the migration isn't applied yet

## 13. Invite-only offerings (2026-12-10)

- [ ] Apply migration `20261210130000_offering_invites` (offerings.visibility, offering_invites, invite functions, the booking guard, prepare_paid_session with the invite check)
- [ ] Deploy the new edge function `send-invite-email` (verify_jwt = false; it checks the caller manages the offering)
- [ ] Deploy the platform (Offerings: "Who can book", Invite mentees; Admin → Offerings shows an Invite only badge)
- [ ] Deploy mentorle.in (`/invites`, the bell link and the My sessions banner)


## 14. Courses and refunds (2026-12-10)

- [ ] Apply migration `20261211120000_courses_and_refunds` (offerings.session_count, sessions.series_*, book_course, prepare/complete_paid_course, refund_requests and its triggers, list/claim/finish/decline functions). Apply it **before** deploying mentorle.in: the booking dialog reads `session_count`.
- [ ] Deploy the new edge functions `send-course-email` (verify_jwt = false; it checks the caller itself) and `approve-refund` (admins only)
- [ ] Redeploy `cashfree-create-order` (course orders, several slot holds) and the functions that share `_shared/payments.ts` (`cashfree-webhook`, `cashfree-verify-order`) so paid courses are booked and emailed
- [ ] Check that the Cashfree production keys can create refunds (Admin → Refunds → Refund calls `POST /orders/{order_id}/refunds`)
- [ ] Deploy the platform (Offerings: Sessions select; Admin → Refunds with its sidebar badge; "Session x of y" on bookings)
- [ ] Deploy mentorle.in (Featured programs on mentor profiles, the course picker, course chips in My sessions)

## 15. Groups with fixed dates (2026-12-10)

- [ ] Apply migration `20261212120000_group_series` (offerings.schedule_mode, offering_schedule, sessions.schedule_id, the group functions, prevent_session_overlap / mentor_open_slots with group dates, payments kind 'group'). Apply it **before** deploying mentorle.in: the booking dialog reads `schedule_mode`.
- [ ] Deploy the new edge function `send-group-email` (verify_jwt = false; it checks the caller is the group's mentor or an admin) and redeploy `send-course-email` (group wording)
- [ ] Redeploy `cashfree-create-order` (group orders) and the functions that share `_shared/payments.ts` (`cashfree-webhook`, `cashfree-verify-order`)
- [ ] Deploy the platform (Offerings: Type select with Group; Dates & members dialog)
- [ ] Deploy mentorle.in (group invitations and joining)
