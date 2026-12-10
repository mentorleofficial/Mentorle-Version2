// Mentees use mentorle.in, not the platform (client decision, 2026-12-08): a mentee who signs in here (password
// or a saved session) is signed out, and the login page points them to mentorle.in.
export const MENTEE_SITE_URL = ((import.meta.env.VITE_MENTEE_SITE_URL as string | undefined) ?? "https://mentorle.in").replace(/\/$/, "");

const BLOCKED_KEY = "app:menteeBlocked";

export function markMenteeBlocked() {
  try {
    sessionStorage.setItem(BLOCKED_KEY, "1");
  } catch {
    /* noop */
  }
}

// Read once by the login page, then cleared.
export function takeMenteeBlocked() {
  try {
    const blocked = sessionStorage.getItem(BLOCKED_KEY) === "1";
    sessionStorage.removeItem(BLOCKED_KEY);
    return blocked;
  } catch {
    return false;
  }
}

// A mentor's public profile lives on mentorle.in (/mentors/<slug>); the platform's own /mentor/<slug> page is gone.
export const mentorProfileUrl = (slug: string | null | undefined) => `${MENTEE_SITE_URL}/mentors${slug ? `/${slug}` : ""}`;
