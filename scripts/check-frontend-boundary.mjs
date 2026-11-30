import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const present = readdirSync(root).filter((name) =>
  /^vite\.config\.[cm]?[jt]s$/u.test(name),
);
if (existsSync(new URL("src/web", root))) present.push("src/web");

if (present.length > 0) {
  console.error(
    `Historical frontend entry points are still present: ${present.join(", ")}`,
  );
  process.exit(1);
}

const references = spawnSync(
  "git",
  [
    "grep",
    "-nF",
    "src/web",
    "--",
    ".github",
    "src",
    "tests",
    "frontend-v3",
    "scripts",
    "*.json",
    "*.js",
    "*.ts",
    "*.yaml",
    "Dockerfile*",
    ".dockerignore",
    ":!scripts/check-frontend-boundary.mjs",
  ],
  { cwd: fileURLToPath(root), encoding: "utf8" },
);

if (references.status === 0) {
  console.error(`Historical frontend references found:\n${references.stdout}`);
  process.exit(1);
}
if (references.status !== 1) {
  console.error(references.error ?? references.stderr);
  process.exit(1);
}

console.log("frontend boundary check passed");
