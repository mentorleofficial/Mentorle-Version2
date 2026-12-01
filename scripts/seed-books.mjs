// Adds the first 8 Mentorle books (Anand Gaur) with their covers. Safe to re-run: existing books (by slug) are left
// as they are, so prices an admin has edited are never overwritten. Prices are the wireframe's starting values;
// admins set the real ones in Admin → Books.
//
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/seed-books.mjs [--publish] [--covers <folder>]
//
// --publish   list them on mentorle.in straight away (default: draft, for an admin to check prices first)
// --covers    folder with <slug>.webp covers (default: ../mentorle-context/mentorle.in/books/covers)

import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
const args = process.argv.slice(2);
const publish = args.includes("--publish");
const coversDir = resolve(args.includes("--covers") ? args[args.indexOf("--covers") + 1] : join(process.cwd(), "..", "mentorle-context", "mentorle.in", "books", "covers"));

const headers = { apikey: key, Authorization: `Bearer ${key}` };
const rest = async (path, init = {}) => {
  const res = await fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...headers, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

const BOOKS = [
  ["android-interview", "Goh3EQAAQBAJ", "interview-prep", "Android Developer Interview Handbook", "Prepare for Android developer interviews.", "Review Android fundamentals, Kotlin, app architecture and common technical interview topics.", { ebook: 499 }],
  ["mobile-system-design", "00vaEQAAQBAJ", "interview-prep", "Cracking the Mobile System Design Interview", "Design scalable mobile apps.", "Build confidence with mobile architecture, networking, caching and system design interview case studies.", { ebook: 699, paperback: 999 }],
  ["mobile-dsa", "F2P2EQAAQBAJ", "interview-prep", "Data Structures & Algorithms for Mobile App Developers", "Practice algorithms through mobile examples.", "Explore data structures and algorithms through problems from real mobile apps, including caching, navigation and pagination.", { ebook: 599 }],
  ["flutter-interview", "JdCKEQAAQBAJ", "interview-prep", "Flutter Developer Interview Handbook", "Prepare for Flutter developer interviews.", "Review Flutter and Dart fundamentals and prepare for questions about building and maintaining Flutter apps.", { ebook: 499 }],
  ["ios-interview", "l9mEEQAAQBAJ", "interview-prep", "iOS Developer Interview Handbook", "Strengthen your iOS interview preparation.", "Prepare to talk through iOS fundamentals, Swift and the decisions that shape a production mobile app.", { ebook: 599 }],
  ["react-native-interview", "HMekEQAAQBAJ", "interview-prep", "React Native Developer Interview Handbook", "Prepare for React Native interviews.", "Review practical React Native concepts and common questions for cross-platform mobile development interviews.", { ebook: 499 }],
  ["android-automotive", "SJDvEQAAQBAJ", "development", "Android Automotive Engineer", "Explore Android Automotive development.", "Learn about the Android Automotive platform and the engineering behind in-vehicle software.", { ebook: 599 }],
  ["ai-android", "uD_XEQAAQBAJ", "development", "Mastering AI for Android Developers", "Build AI-powered Android apps.", "Explore how to bring AI features into Android apps and where they fit into a mobile development workflow.", { ebook: 699 }],
];

// Link to Anand Gaur's mentor account where it exists (production); otherwise the author name stands alone.
const mentor = (await rest("mentor_profiles?select=user_id&slug=eq.anand-gaur&limit=1").catch(() => []))[0]?.user_id ?? null;
console.log(mentor ? "Linked to mentor anand-gaur" : "Mentor anand-gaur not found: using the author name only");

let added = 0;
for (const [index, [slug, ref, category, title, blurb, description, prices]] of BOOKS.entries()) {
  if ((await rest(`resources?select=id&slug=eq.${slug}`)).length) {
    console.log(`skip  ${slug} (already there)`);
    continue;
  }
  let coverPath = null;
  const file = join(coversDir, `${slug}.webp`);
  if (existsSync(file)) {
    const up = await fetch(`${url}/storage/v1/object/resource-covers/${slug}.webp`, { method: "POST", headers: { ...headers, "Content-Type": "image/webp", "x-upsert": "true" }, body: readFileSync(file) });
    if (!up.ok) throw new Error(`cover ${slug}: ${up.status} ${await up.text()}`);
    coverPath = `${slug}.webp`;
  } else console.warn(`no cover for ${slug} in ${coversDir}`);
  const [resource] = await rest("resources", {
    method: "POST",
    body: JSON.stringify({ slug, kind: "book", title, blurb, description, category_slug: category, cover_path: coverPath, mentor_id: mentor, author_name: "Anand Gaur", status: publish ? "published" : "draft", featured: index < 3, sort_order: index + 1, external_ref: ref }),
  });
  await rest("resource_formats", {
    method: "POST",
    body: JSON.stringify(Object.entries(prices).map(([format, mrp]) => ({ resource_id: resource.id, format, mrp, shipping_fee: format === "paperback" ? 60 : 0 }))),
  });
  added++;
  console.log(`added ${slug} (${Object.keys(prices).join(" + ")})`);
}
console.log(`\n${added} books added${publish ? " and published" : " as drafts (publish them in Admin → Books)"}.`);
