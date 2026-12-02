// Bundles the /agent/ site actions (src/lib/agentic/entry.ts) into public/agent/site-actions.js.
// Only NEXT_PUBLIC_* values (Firebase web config, public by design) are baked in; no secrets, no debug token.
import { build } from "esbuild";

const define = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("NEXT_PUBLIC_") && v !== undefined) define[`process.env.${k}`] = JSON.stringify(v);
// Anything not set at build time reads as undefined, exactly like the Next build.
for (const k of ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "FIREBASE_APP_ID", "RECAPTCHA_SITE_KEY", "RECAPTCHA_ENTERPRISE", "AUTH_EMULATOR"]) {
  define[`process.env.NEXT_PUBLIC_${k}`] ??= "undefined";
}
// App Check debug mode must never be baked into a public bundle.
define["process.env.NEXT_PUBLIC_APPCHECK_DEBUG"] = "undefined";

const common = { bundle: true, format: "esm", target: "es2022", minify: true, sourcemap: false, define, logLevel: "info" };
await build({ ...common, entryPoints: ["src/lib/agentic/entry.ts"], outfile: "public/agent/site-actions.js" });
await build({ ...common, entryPoints: ["src/lib/agentic/bridgeentry.ts"], outfile: "public/agent/bridge/bridge-actions.js" });
