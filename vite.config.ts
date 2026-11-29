import { fileURLToPath, URL } from "node:url";
import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

const proxy: Record<string, ProxyOptions> = {
  "/functions/v1/app": {
    target: "http://127.0.0.1:8000",
    configure(proxyServer) {
      proxyServer.on("error", (_err, _req, res) => {
        if ("writeHead" in res && !res.headersSent) {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ status: "offline", mode: "local-only", briefing: "" }));
        }
      });
    },
  },
};

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  worker: { format: "es" },
  server: { host: "127.0.0.1", proxy },
  preview: { host: "127.0.0.1", proxy },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 650,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "three-vendor", test: /[\\/]node_modules[\\/]three[\\/]/, priority: 20 },
            { name: "ort-vendor", test: /[\\/]node_modules[\\/]onnxruntime-web[\\/]/, priority: 18 },
            { name: "motion-vendor", test: /[\\/]node_modules[\\/](motion|framer-motion)[\\/]/, priority: 15 },
            { name: "react-vendor", test: /[\\/]node_modules[\\/](react|react-dom|lucide-react)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
