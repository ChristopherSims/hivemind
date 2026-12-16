import {fileURLToPath} from "node:url";
import {defineConfig} from "vite";

export default defineConfig({
  build: {
    // The same-origin dashboard CSP permits local fonts and blocks data URLs.
    assetsInlineLimit: path => /\.woff2?$/i.test(path) ? false : undefined,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        workfloor: fileURLToPath(new URL("./workfloor.html", import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/@radix-ui/")) {
            return "vendor-radix";
          }
          if (id.includes("node_modules/lucide-react/")) {
            return "vendor-icons";
          }
          return undefined;
        },
      },
    },
  },
});
