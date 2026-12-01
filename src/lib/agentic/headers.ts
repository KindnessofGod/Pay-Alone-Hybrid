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

const SHOP_FILES = [
  "/agent-shop/agent-manifest.json",
  "/agent-shop/harbor_shop.network.json",
  "/agent-shop/links.json",
  "/agent-shop/agent-mcp.json",
  "/agent-shop/bridge/agent-manifest.json",
  "/agent-shop/.well-known/nsdeploy.json",
  "/agent-shop/.well-known/nsdeploy-agent.json",
];

export function agentHeaders() {
  return [...PUBLIC_FILES, ...SHOP_FILES].map((source) => ({
    source,
    headers: [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET, HEAD, OPTIONS" },
    ],
  }));
}
