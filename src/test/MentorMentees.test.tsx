import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useMentorMentees,
  type MentorMenteeRow,
} from "@/features/mentor-mentees/useMentorMentees";
import { supabase } from "@/integrations/supabase/client";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn() },
}));

const MENTOR = "mentor-1";
const BOOKER = "mentee-booked";
const OTHER = "mentee-other";

type Row = Record<string, unknown>;

let tables: Record<string, Row[]>;

const makeChain = (rows: Row[]) => {
  const ops: { op: string; col: string; val: unknown }[] = [];
  const chain: Record<string, unknown> = {};
  for (const op of ["select", "order", "limit"]) {
    chain[op] = () => chain;
  }
  for (const op of ["eq", "neq", "in"]) {
    chain[op] = (col: string, val: unknown) => {
      ops.push({ op, col, val });
      return chain;
    };
  }
  chain.then = (resolve: (r: { data: Row[]; error: null }) => unknown) => {
    const data = rows.filter((r) =>
      ops.every(({ op, col, val }) => {
        if (op === "eq") return r[col] === val;
        if (op === "neq") return r[col] !== val;
        return (val as unknown[]).includes(r[col]);
      })
    );
    return Promise.resolve(resolve({ data, error: null }));
  };
  return chain;
};

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

const renderMentees = async () => {
  const { result } = renderHook(() => useMentorMentees(MENTOR), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  return result.current.data as MentorMenteeRow[];
};

beforeEach(() => {
  tables = {
    sessions: [],
    users: [
      { id: BOOKER, full_name: "Booked Mentee", email: "booked@x.com", avatar_url: null, is_disabled: false },
      { id: OTHER, full_name: "Other Mentee", email: "other@x.com", avatar_url: null, is_disabled: false },
    ],
  };
  vi.mocked(supabase.from).mockImplementation(
    ((table: string) => makeChain(tables[table] ?? [])) as never
  );
});

describe("useMentorMentees", () => {
  it("includes a mentee who booked a session", async () => {
    tables.sessions = [{ mentee_id: BOOKER, mentor_id: MENTOR, status: "booked" }];

    const rows = await renderMentees();

    expect(rows).toHaveLength(1);
    expect(rows[0].mentee.id).toBe(BOOKER);
  });

  it("excludes a mentee whose only session was cancelled", async () => {
    tables.sessions = [{ mentee_id: BOOKER, mentor_id: MENTOR, status: "cancelled" }];

    expect(await renderMentees()).toHaveLength(0);
  });

  it("ignores sessions belonging to a different mentor", async () => {
    tables.sessions = [{ mentee_id: BOOKER, mentor_id: "someone-else", status: "booked" }];

    expect(await renderMentees()).toHaveLength(0);
  });

  it("keeps completed and no-show sessions", async () => {
    tables.sessions = [
      { mentee_id: BOOKER, mentor_id: MENTOR, status: "completed" },
      { mentee_id: OTHER, mentor_id: MENTOR, status: "no_show" },
    ];

    const rows = await renderMentees();

    expect(rows.map((r) => r.mentee.id).sort()).toEqual([BOOKER, OTHER].sort());
  });

  it("lists a mentee once when they booked several sessions", async () => {
    tables.sessions = [
      { mentee_id: BOOKER, mentor_id: MENTOR, status: "booked" },
      { mentee_id: BOOKER, mentor_id: MENTOR, status: "completed" },
    ];

    const rows = await renderMentees();

    expect(rows).toHaveLength(1);
  });

  it("omits disabled mentee accounts", async () => {
    tables.users = [
      { id: BOOKER, full_name: "Booked Mentee", email: "booked@x.com", avatar_url: null, is_disabled: true },
    ];
    tables.sessions = [{ mentee_id: BOOKER, mentor_id: MENTOR, status: "booked" }];

    expect(await renderMentees()).toHaveLength(0);
  });
});
