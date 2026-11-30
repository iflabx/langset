import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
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

function rejectReferences(options, paths, message) {
  const references = spawnSync("git", ["grep", ...options, "--", ...paths], {
    cwd: fileURLToPath(root),
    encoding: "utf8",
  });
  if (references.status === 0) {
    console.error(`${message}:\n${references.stdout}`);
    process.exit(1);
  }
  if (references.status !== 1) {
    console.error(references.error ?? references.stderr);
    process.exit(1);
  }
}

rejectReferences(
  ["-nE", "src/web(/|[^[:alnum:]_-]|$)"],
  [
    ".github",
    "src",
    "tests",
    "apps/web",
    "scripts",
    "*.json",
    "*.js",
    "*.ts",
    "*.yaml",
    "Dockerfile*",
    ".dockerignore",
    ":!scripts/checks/check-frontend-boundary.mjs",
  ],
  "Historical frontend references found",
);

rejectReferences(
  [
    "-nE",
    `["']((\\.\\./){3,}(src|apps/(api|worker)|packages/(application|domain|infrastructure))/|@langset/(api|worker|application|domain|infrastructure)(/|["']))`,
  ],
  [
    ":(glob)apps/web/src/**/*.ts",
    ":(glob)apps/web/src/**/*.tsx",
    ":(glob)apps/web/e2e/**/*.ts",
    ":(glob)packages/contracts/src/**/*.ts",
    ":(glob)packages/shared/src/**/*.ts",
  ],
  "Browser source must use browser-safe workspace exports",
);

console.log("frontend boundary check passed");
