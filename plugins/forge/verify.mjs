import { verifyPlugin } from "../../tools/verify-plugin.mjs";
await verifyPlugin({
  name: "forge",
  expected:
    "accounts save delete bind test sync overview detail checks create comment",
  expectedSlots: [
    "command",
    "inspectorTab",
    "settingsPanel",
    "rightEdgeAction",
  ],
  expectedTools:
    "overview change_request_detail issue_detail failed_checks create_change_request comment sync_status"
      .split(" ")
      .map((k) => "forge_" + k),
});
