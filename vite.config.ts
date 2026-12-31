import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// Tauri 注入的环境变量：开发时用 Vite dev server，生产时用相对路径
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  base: "./",
  build: {
    outDir: "dist",
    target: "es2021",
  },
}));
