import { defineConfig } from "vite";
import wgsl from "@vgpu/wgsl/loader-vite";

export default defineConfig(({ command }) => ({
  plugins: [wgsl({ minify: true })],
  base: "./",
  // The bench reads the same packed set the site ships.
  publicDir: command === "serve" ? "../docs" : false,
  server: { port: 8170, strictPort: true, host: "127.0.0.1" },
  build: {
    outDir: "../docs/scene",
    // The stills and the packed set live there too and have their own scripts.
    emptyOutDir: false,
    target: "es2023",
    rolldownOptions: { output: { minify: true } },
    lib: { entry: "src/scene.ts", formats: ["es"], fileName: () => "scene.js" },
  },
}));
