
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const widget = process.env.WIDGET;

if (!widget) {
  throw new Error(
    "WIDGET environment variable is required (orders-table, sales-chart, or order-form)",
  );
}

const allowedWidgets = ["orders-table", "sales-chart", "order-form"];

if (!allowedWidgets.includes(widget)) {
  throw new Error(`Invalid widget: ${widget}`);
}

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  root: `./widgets/${widget}`,
  build: {
    outDir: `../../.widgets-dist/${widget}`,
    emptyOutDir: true,
    rollupOptions: {
      input: "./index.html",
    },
    minify: true,
    cssCodeSplit: false,
  },
  resolve: {
    alias: {
      "@": new URL("./auth", import.meta.url).pathname,
    },
  },
});
