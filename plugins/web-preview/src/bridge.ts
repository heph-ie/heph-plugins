export interface BridgeTab {
  tabId: string;
  workspaceId: string;
  url: string;
  title: string;
  origin: string;
  revision?: number;
  shared: "none" | "read" | "actions";
}

export interface BridgeState {
  type: "state";
  windowId: string;
  tabs: BridgeTab[];
}

export interface BridgeRequest {
  type: "request";
  id: string;
  workspaceId: string;
  tabId: string;
  origin: string;
  method:
    | "navigate"
    | "click"
    | "type"
    | "pressKey"
    | "snapshot"
    | "consoleMessages"
    | "screenshot";
  params: Record<string, unknown>;
}

export interface BridgeResponse {
  type: "response";
  id: string;
  result: unknown;
}
