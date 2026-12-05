import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type AppRole = Database["public"]["Enums"]["app_role"];

export type AdminUserRow = {
  id: string;
  full_name: string;
  email: string;
  role: AppRole;
  created_at: string;
  is_disabled: boolean;
  mentor_profiles: { is_active: boolean; tier?: string }[] | null;
};

export type RoleFilter = AppRole | "all";
export type StatusFilter = "all" | "active" | "disabled";

export type FetchUsersParams = {
  page: number;
  pageSize: number;
  role: RoleFilter;
  status?: StatusFilter;
  search?: string;
};

export type FetchUsersResult = {
  rows: AdminUserRow[];
  total: number;
};

/** Escape LIKE wildcards and characters that break PostgREST `.or()` filters. */
function escapeIlikePattern(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/"/g, "");
}

export async function fetchAdminUsers({
  page,
  pageSize,
  role,
  status = "active",
  search = "",
}: FetchUsersParams): Promise<FetchUsersResult> {
  const from = page * pageSize;
  const to = from + pageSize - 1;
  const q = search.trim();

  let query = supabase
    .from("users")
    .select(
      "id, full_name, email, role, created_at, is_disabled, mentor_profiles(is_active)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(from, to);

  if (role !== "all") query = query.eq("role", role);
  if (status === "active") query = query.eq("is_disabled", false);
  else if (status === "disabled") query = query.eq("is_disabled", true);
  if (q) {
    const pattern = `%${escapeIlikePattern(q)}%`;
    query = query.or(`full_name.ilike."${pattern}",email.ilike."${pattern}"`);
  }

  const { data, error, count } = await query;
  if (error) throw error;

  const rows: AdminUserRow[] = (data ?? []).map((u: any) => ({
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    role: u.role,
    created_at: u.created_at,
    is_disabled: !!u.is_disabled,
    mentor_profiles: Array.isArray(u.mentor_profiles)
      ? u.mentor_profiles
      : u.mentor_profiles
        ? [u.mentor_profiles]
        : [],
  }));

  // Tiers in a separate query, so the list still loads on a database without the tier pricing migration
  // (20261204120000); then mentors just show no tier badge.
  const mentorIds = rows.filter((r) => r.role === "mentor").map((r) => r.id);
  if (mentorIds.length > 0) {
    const { data: tiers, error: tierError } = await supabase
      .from("mentor_profiles")
      .select("user_id, tier")
      .in("user_id", mentorIds);
    if (!tierError) {
      const byUser = new Map((tiers ?? []).map((t) => [t.user_id, t.tier]));
      for (const row of rows) {
        const tier = byUser.get(row.id);
        if (tier && row.mentor_profiles?.[0]) row.mentor_profiles[0] = { ...row.mentor_profiles[0], tier };
      }
    }
  }

  return { rows, total: count ?? 0 };
}

export async function toggleMentorActive(userId: string, isActive: boolean) {
  const patch: { user_id: string; is_active: boolean; slug?: string } = {
    user_id: userId,
    is_active: isActive,
  };

  if (isActive) {
    const [{ data: mp }, { data: u }] = await Promise.all([
      supabase.from("mentor_profiles").select("slug").eq("user_id", userId).maybeSingle(),
      supabase.from("users").select("full_name").eq("id", userId).maybeSingle(),
    ]);
    if (!mp?.slug) {
      const { data: slugData } = await supabase.rpc("generate_mentor_slug", {
        _full_name: u?.full_name || "mentor",
        _user_id: userId,
      });
      if (typeof slugData === "string" && slugData) {
        patch.slug = slugData;
      }
    }
  }

  const { error } = await supabase
    .from("mentor_profiles")
    .upsert(patch, { onConflict: "user_id" });
  if (error) throw error;
}

export type CreateUserInput = {
  email: string;
  full_name: string;
  role: AppRole;
  mode: "invite" | "password";
  password?: string;
};

async function invokeAdmin(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("admin-manage-user", { body });
  if (error) throw error;
  if (data && typeof data === "object" && "error" in data && data.error) {
    throw new Error(String((data as { error: string }).error));
  }
  return data;
}

export async function createUser(input: CreateUserInput) {
  return invokeAdmin({ action: "create", ...input });
}

export async function setUserDisabled(userId: string, disabled: boolean) {
  return invokeAdmin({
    action: disabled ? "disable" : "restore",
    user_id: userId,
  });
}

export async function deleteUser(userId: string) {
  return invokeAdmin({
    action: "delete",
    user_id: userId,
  });
}

export type AdminUserDetails = {
  id: string;
  full_name: string;
  email: string;
  role: AppRole;
  avatar_url: string | null;
  created_at: string;
  is_disabled: boolean;
  profile: any;
};

export async function fetchUserProfileAdmin(userId: string, role: AppRole): Promise<AdminUserDetails> {
  const { data: u, error: uErr } = await supabase
    .from("users")
    .select("id, full_name, email, role, avatar_url, created_at, is_disabled")
    .eq("id", userId)
    .single();

  if (uErr) throw uErr;

  let profile: any = null;
  if (role === "mentor") {
    const { data: p, error: pErr } = await supabase
      .from("mentor_profiles")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (pErr) throw pErr;
    profile = p;
  } else if (role === "mentee") {
    const { data: p, error: pErr } = await supabase
      .from("mentee_profiles")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (pErr) throw pErr;
    profile = p;
  }

  return {
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    role: u.role as AppRole,
    avatar_url: u.avatar_url,
    created_at: u.created_at,
    is_disabled: !!u.is_disabled,
    profile,
  };
}
