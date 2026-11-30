// CORS for the public agent files only (Open Agentic Web spec 3.3). Never for /api/*: the approval
// and payment routes stay same-origin. No credentials header, ever.
const PUBLIC_FILES = [
  "/agent/agent-manifest.json",
  "/agent/pay_alone.network.json",
  "/agent/links.json",
  "/agent/agent-mcp.json",
  "/agent/bridge/agent-manifest.json",
  "/agent/.well-known/nsdeploy.json",
  "/agent/.well-known/nsdeploy-agent.json",
];

export function agentHeaders() {
  return PUBLIC_FILES.map((source) => ({
    source,
    headers: [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET, HEAD, OPTIONS" },
    ],
  }));
}
