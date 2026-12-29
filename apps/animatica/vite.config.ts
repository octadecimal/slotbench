import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: mode === "edit" ? 5294 : 5293,
    strictPort: true,
  },
  preview: { host: "127.0.0.1", port: 5296, strictPort: true },
}));
