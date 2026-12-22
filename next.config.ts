import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { MCP_RESOURCE_DOCS } from "./src/lib/mcp/resource-docs";

const nextConfig: NextConfig = {
  // Enable standalone output for Docker deployments
  // This creates a minimal production server in .next/standalone/
  output: "standalone",

  // The MCP resources read these docs at runtime; tracing copies them into the
  // standalone build, which is all the Docker runner stage ships
  // (src/lib/mcp/resources.ts).
  outputFileTracingIncludes: {
    "/api/[transport]": MCP_RESOURCE_DOCS.map((doc) => `./${doc.path}`),
  },

  // Explicitly enable Turbopack (Next.js 16 default)
  // Empty config silences the webpack/turbopack conflict warning
  turbopack: {},

  // Partial prerendering plus the `use cache` directive.
  //
  // Every route in this app calls requireSession(), which reads cookies and
  // makes the route dynamic regardless — the 37 `export const dynamic =
  // "force-dynamic"` lines this replaces were redundant for correctness while
  // opting every page out of having a static shell. With cacheComponents the
  // shell (header, title, layout chrome) is prerendered at build time and only
  // the cookie-dependent part streams per request, so a navigation renders
  // real chrome immediately instead of a loading boundary.
  cacheComponents: true,

  // The PR feed lives on the Records tab of Progress now; keep old links working.
  // A config redirect, not a page that calls redirect(): in dev, cacheComponents'
  // instant validation reports a page's redirect as a render error.
  async redirects() {
    return [{ source: "/more/prs", destination: "/more/metrics?tab=records", permanent: false }];
  },

  // The client router keeps a page the user saw for 5 minutes, so opening it
  // again (a program from the list, say) shows it at once with no fetch and no
  // skeleton. Back already reads the cache at any age, and the tabs prefetch
  // their pages in full for 5 minutes (`static`, default 300), so this is for
  // pushes to other pages. A save in the app clears the whole cache (a Server
  // Action that revalidates), and so does the refresh when the app comes back
  // after a minute away (ForegroundRefresh), which picks up changes made
  // elsewhere: another phone, the coach over MCP. A background job's change
  // (a Garmin import) can take up to 5 minutes to show on a page opened again
  // while the app stays open. e2e/router-cache.spec.ts.
  //
  // `static` is set although 300 is its default: the server only caps the
  // stale time of a full prefetch when it is set (createSelectStaleTime in
  // node_modules/next/dist/server/app-render/stale-time.js). Unset, a page
  // loaded in full ahead of time (a tab, IdlePrefetch, a press) stayed fresh
  // until the next save, at any age.
  experimental: {
    staleTimes: {
      dynamic: 300,
      static: 300,
    },
  },
};

// Sentry build-time wrapper. Source maps upload only when SENTRY_AUTH_TOKEN is
// set; otherwise this is a no-op. Org/project read from SENTRY_ORG / SENTRY_PROJECT.
export default withSentryConfig(nextConfig, {
  silent: !process.env.CI,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  webpack: { treeshake: { removeDebugLogging: true } },
});
