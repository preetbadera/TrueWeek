import type { NextConfig } from "next";

function getSafeBackendOrigin(): string | null {
  const raw = process.env.AMPLIFY_BACKEND_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function buildContentSecurityPolicy(): string {
  const isDev = process.env.NODE_ENV === "development";
  const backendOrigin = getSafeBackendOrigin();
  const isDeployedHttps = Boolean(backendOrigin?.startsWith("https://"));

  // Browser code calls only same-origin `/api/auth/session` and Next.js Server Actions.
  // Include AMPLIFY_BACKEND_URL origin only when present so future direct calls work without wildcards.
  const connectSources = ["'self'"];
  if (backendOrigin && !connectSources.includes(backendOrigin)) {
    connectSources.push(backendOrigin);
  }
  if (isDev) {
    connectSources.push("ws://localhost:3000", "ws://127.0.0.1:3000");
  }

  // Static `next.config.ts` headers() cannot generate per-request nonces, so
  // `'unsafe-inline'` is required for Next.js hydration scripts and inline
  // React `style={{ ... }}` attributes (progress bars & grid patterns).
  // `'unsafe-eval'` is restricted strictly to local development (React error stacks).
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connectSources.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  // Only emit upgrade-insecure-requests on HTTPS deployments so local HTTP dev/start keeps working.
  if (isDeployedHttps) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: buildContentSecurityPolicy(),
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
