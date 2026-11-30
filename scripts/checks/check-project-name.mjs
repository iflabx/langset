import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const files = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const legacyName = /eval[-_]?base|agent[-_]?bench|@agent-eval\/web/iu;
const problems = [];
let retainedLines = 0;

for (const path of files) {
  if (legacyName.test(path)) problems.push(`${path}: legacy filename`);
  const bytes = readFileSync(new URL(path, new URL("../../", import.meta.url)));
  if (bytes.includes(0)) continue;
  for (const [index, line] of bytes
    .toString("utf8")
    .split(/\r?\n/u)
    .entries()) {
    if (!legacyName.test(line)) continue;
    if (path === "ORIGIN.md" || (path === "LICENSE" && index === 0)) {
      retainedLines += 1;
    } else {
      problems.push(`${path}:${index + 1}: legacy project name`);
    }
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `rename:check passed: ${files.length} tracked files; ${retainedLines} attribution lines retained in ORIGIN.md and LICENSE`,
  );
}
