import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import SessionFeedback from "@/pages/SessionFeedback";
import { supabase } from "@/integrations/supabase/client";

// Mock Navigate
const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useParams: () => ({ id: "test-session-id" }),
    useNavigate: () => mockNavigate,
  };
});

// Mock Auth
const testUser = { id: "test-mentor-id", email: "mentor@example.com" };
const testProfile = { id: "test-mentor-id", role: "mentor", full_name: "Test Mentor" };

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: testUser,
    profile: testProfile,
    role: "mentor",
  }),
}));

// Mock toast
const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}));

// Mock AppLayout to prevent rendering sidebar queries
vi.mock("@/components/AppLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="app-layout">{children}</div>,
}));

// Mock supabase client
vi.mock("@/integrations/supabase/client", () => {
  const mockMaybeSingle = vi.fn();
  const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
  const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
  const mockInsert = vi.fn();

  const mockFrom = vi.fn().mockImplementation((table) => {
    if (table === "sessions") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: "test-session-id",
                scheduled_at: "2026-06-16T12:00:00Z",
                mentor_id: "test-mentor-id",
                mentee_id: "test-mentee-id",
                mentor: { full_name: "Test Mentor" },
                mentee: { full_name: "Test Mentee" },
              },
              error: null,
            }),
          }),
        }),
      };
    }
    if (table === "feedback") {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        }),
        insert: mockInsert,
      };
    }
    return { select: mockSelect, insert: mockInsert };
  });

  return {
    supabase: {
      from: mockFrom,
    },
  };
});

describe("SessionFeedback - mentor rating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets the session's mentor rate the mentee and returns to their sessions", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const from = supabase.from as unknown as ReturnType<typeof vi.fn>;
    const original = from.getMockImplementation() as (table: string) => Record<string, unknown>;
    from.mockImplementation((table: string) => {
      const value = original(table);
      return table === "feedback" ? { ...value, insert } : value;
    });

    render(
      <MemoryRouter>
        <SessionFeedback />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Rate your session with Test Mentee")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Submit Feedback" });
    expect(submit).toBeDisabled();

    const stars = screen.getAllByRole("button").filter((b) => b !== submit);
    fireEvent.click(stars[3]);
    fireEvent.change(screen.getByPlaceholderText("How did the mentee engage?"), { target: { value: "Great" } });
    fireEvent.click(submit);

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/mentor/sessions"));
    expect(insert).toHaveBeenCalledWith([
      { session_id: "test-session-id", submitted_by: "test-mentor-id", rating: 4, comment: "Great", audience: "mentee" },
    ]);
  });
});
