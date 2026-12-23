import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 127.0.0.1 means "this computer only". Never change this to 0.0.0.0.
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
});
