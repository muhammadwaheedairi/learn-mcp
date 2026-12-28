import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    cloudflare({
      configPath: "./cloudflare.config.ts",
    }),
  ],
  resolve: {
    alias: {
      "@": new URL("./auth", import.meta.url).pathname,
    },
  },
});
