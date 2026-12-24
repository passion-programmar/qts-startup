import { build } from "esbuild";
const [entry, out] = process.argv.slice(2);
await build({ entryPoints: [entry], outfile: out, bundle: true, platform: "node", format: "esm", target: "node22", packages: "external", tsconfig: "tsconfig.json", logLevel: "warning",
  plugins: [{ name: "readonly", setup(b) {
    b.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: process.cwd() + "/e2e/generation-mock/readonly-db.ts" }));
    b.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "empty" }));
    b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "", loader: "js" }));
  } }] });
