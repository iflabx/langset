import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";

const root = new URL("../../", import.meta.url);
const dependencies = {
  application: [
    "application",
    "infrastructure",
    "domain",
    "contracts",
    "shared",
  ],
  infrastructure: ["infrastructure", "domain", "contracts", "shared"],
  domain: ["domain", "contracts", "shared"],
  contracts: ["contracts", "shared"],
  shared: ["shared"],
};
const files = execFileSync("git", ["ls-files", "-z", "--", "packages"], {
  cwd: root,
  encoding: "utf8",
}).split("\0");
const errors = [];

for (const file of files) {
  const match = /^packages\/([^/]+)\/src\/.*\.[cm]?tsx?$/u.exec(file);
  if (!match) continue;
  const [, source] = match;
  const text = readFileSync(new URL(file, root), "utf8");
  for (const { fileName: specifier } of ts.preProcessFile(text, true, true)
    .importedFiles) {
    const relative = specifier.startsWith(".");
    const path = relative
      ? posix.join(posix.dirname(file), specifier)
      : specifier;
    const target = /^(?:packages\/|@langset\/)([^/]+)(?:\/|$)/u.exec(path)?.[1];
    const adapter = /^(?:fastify|pg|minio|@fastify\/[^/]+)(?:\/|$)/u.test(
      specifier,
    );
    if (
      target
        ? !dependencies[source]?.includes(target)
        : relative || (source === "domain" && adapter)
    ) {
      errors.push(`${file} imports ${specifier}`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Server package boundaries passed");
}
