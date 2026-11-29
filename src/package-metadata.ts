import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export function getPackageMetadata(): { version: string; engines: { node: string } } {
  return require("../package.json") as { version: string; engines: { node: string } };
}
