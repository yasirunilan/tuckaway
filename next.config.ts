import type { NextConfig } from "next";

// By relative path: the "@/" alias is not available to this file.
import { androidApp } from "./src/lib/android/asset-links";
import { reviewSettings } from "./src/lib/auth/review-settings";
import { fixedSecurityHeaders, storageOrigin } from "./src/lib/security/headers";

// Read here, when the app is built and when it starts, so a storage setting
// that cannot be used stops both. Unset is allowed: the policy is then built
// without a storage origin (CI builds with no settings).
const STORAGE_ORIGIN = storageOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);

// The same for the Android app's two settings, which
// /.well-known/assetlinks.json serves (USE-74): a value in the wrong form, or
// one set without the other, stops the build and the start. Both blank is
// allowed: that address then answers 404.
androidApp(process.env);

// And for the review sign-in's two settings (USE-110): with the code set, an
// address that isn't one, or a code that isn't 24 digits, stops the build and
// the start. The code blank is allowed: the review sign-in is then off. Only
// checked here; the value is read for each sign-in, on the server.
reviewSettings(process.env);

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Next.js's own redirect that drops a trailing slash is sent before this
  // file's headers() and before the proxy, so it carried no security header.
  // The proxy sends that redirect instead; see src/proxy.ts.
  skipTrailingSlashRedirect: true,
  experimental: {
    // src/app/global-not-found.tsx answers every address no route has. The
    // Turbopack build uses that file without this setting; the webpack build
    // (`next build --webpack`) uses it only with it, as the installed guide
    // asks. Kept on so the page does not depend on which bundler builds.
    globalNotFound: true,
  },
  // Every reply gets the companion headers and the fixed content security
  // policy, which allows no script. The proxy replaces that policy with one
  // holding a fresh nonce on every reply it handles; this rule is what covers
  // the paths it does not see, such as /_next/static/. See
  // src/lib/security/headers.ts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: fixedSecurityHeaders({ storageOrigin: STORAGE_ORIGIN, development: process.env.NODE_ENV === "development" }),
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
