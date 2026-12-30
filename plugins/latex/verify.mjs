import { verifyPlugin } from "../../tools/verify-plugin.mjs";
await verifyPlugin({
  name: "latex",
  expected:
    "detect engine installStatus cancelInstall installTinyTex cancelBuild buildPdf",
  expectedSlots: ["command", "inspectorTab", "settingsPanel"],
  expectedActions: ["heph.latex.buildPdf"],
});
