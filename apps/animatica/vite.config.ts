import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5295, strictPort: true },
  preview: { host: "127.0.0.1", port: 5296, strictPort: true },
});
