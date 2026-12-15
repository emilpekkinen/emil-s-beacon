import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

/**
 * Serves the Vercel function in api/ from the dev server, so /health works with
 * `npm run dev`. Reads HEALTH_* and KV_* from .env.local; without Redis variables,
 * set HEALTH_DEV_MEMORY_STORE=1 to keep data in memory.
 */
const healthApi = (): Plugin => ({
  name: "health-api-dev",
  apply: "serve",
  configureServer(server) {
    Object.assign(process.env, { ...loadEnv(server.config.mode, process.cwd(), ""), ...process.env });
    server.middlewares.use(async (req, res, next) => {
      const pathname = (req.url ?? "").split("?")[0];
      if (!/^\/(api(\/|$)|mcp$|\.well-known\/(oauth-|openid-))/.test(pathname)) return next();
      try {
        const mod = await server.ssrLoadModule("/api/index.ts");
        await mod.default(req, res);
      } catch (error) {
        next(error);
      }
    });
  },
});

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), healthApi()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
