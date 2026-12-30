import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom", "lucide-react"],
    alias: {
      "@heph/ui": fileURLToPath(
        new URL("../../../codeg/packages/ui/src/index.ts", import.meta.url),
      ),
      "@heph/plugin-sdk/client": fileURLToPath(
        new URL(
          "../../../codeg/packages/plugin-sdk/src/client.ts",
          import.meta.url,
        ),
      ),
    },
  },
});
