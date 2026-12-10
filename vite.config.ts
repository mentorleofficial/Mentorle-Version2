import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// Mirrors the /pay-return redirect from vercel.json so Cashfree's POST-back works in dev too.
// Without it Vite's SPA fallback (GET-only) 404s the return and the user never gets back.
const payReturnRedirect = (): Plugin => ({
  name: "pay-return-redirect",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "";
      if (!url.startsWith("/pay-return")) return next();
      res.statusCode = 303;
      res.setHeader("Location", url.slice("/pay-return".length) || "/");
      res.end();
    });
  },
});

// Warms up the connection to this build's Supabase project before the app's first request (index.html has a
// %SUPABASE_ORIGIN% placeholder, so the hint can't point at an old project again).
const supabasePreconnect = (url: string | undefined): Plugin => ({
  name: "supabase-preconnect",
  // "pre": before Vite reads the page's links (the raw placeholder isn't a valid URL).
  transformIndexHtml: {
    order: "pre",
    handler(html) {
      let origin = "";
      try {
        origin = url ? new URL(url).origin : "";
      } catch {
        /* no valid URL: drop the hints */
      }
      return origin
        ? html.replace(/%SUPABASE_ORIGIN%/g, origin)
        : html.replace(/^.*%SUPABASE_ORIGIN%.*\n/gm, "");
    },
  },
});

// Libraries change far less often than the app, so they get their own files: after a deploy, returning users
// re-download only the app code (assets are cached for a year, vercel.json).
const VENDOR_CHUNKS: Record<string, RegExp> = {
  react: /node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//,
  supabase: /node_modules\/@supabase\//,
  query: /node_modules\/@tanstack\//,
};

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [
    react(),
    payReturnRedirect(),
    supabasePreconnect(loadEnv(mode, process.cwd(), "VITE_").VITE_SUPABASE_URL),
    mode === "development" && componentTagger(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
  build: {
    target: "es2020",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          for (const [name, pattern] of Object.entries(VENDOR_CHUNKS)) if (pattern.test(id.replace(/\\/g, "/"))) return name;
        },
      },
    },
  },
}));
