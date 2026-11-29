import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = "http://localhost:4400";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": { target: server, changeOrigin: false }, "/assets": server } },
  build: { outDir: "dist", assetsDir: "app", chunkSizeWarningLimit: 2500 },
});
