import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const webRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * `npm run dev:web` only: the real server injects the auth token into index.html, so the dev server does the same
 * from T3P_TOKEN (the demo server's default is "demo-token") and proxies /api to T3P_DEV_API.
 */
function devToken(): Plugin {
  return {
    name: "t3p-dev-token",
    apply: "serve",
    transformIndexHtml: (html) =>
      html.replace("</head>", `<meta name="t3p-token" content="${process.env.T3P_TOKEN ?? "demo-token"}"></head>`),
  };
}

export default defineConfig({
  root: webRoot,
  base: "/",
  plugins: [react(), devToken()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
  server: {
    host: "127.0.0.1",
    fs: { allow: [repoRoot] },
    proxy: {
      "/api": {
        target: process.env.T3P_DEV_API ?? "http://127.0.0.1:4318",
        changeOrigin: true,
        configure: (proxy) => {
          // The app server only accepts its own origin; the dev server is a different port.
          proxy.on("proxyReq", (req) => req.removeHeader("origin"));
        },
      },
    },
  },
});
