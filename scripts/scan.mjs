import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const patterns = [
  /\bS[A-Z2-7]{55}\b/,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[\w-]{20,}/,
  /\b(?:AKIA|ASIA)[A-Z\d]{16}\b/,
  /\b(?:secret|seed|api[_-]?key|password|access[_-]?token)\s*[:=]\s*["'][^"'\s]{8,}["']/i,
];
let scanned = 0,
  findings = 0;
async function scan(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (
      ["node_modules", ".git", "target", "test_snapshots"].includes(entry.name)
    )
      continue;
    const file = join(dir, entry.name);
    if (entry.isDirectory()) await scan(file);
    else if (entry.isFile()) {
      scanned++;
      if (
        (/^\.env(?:\.|$)/.test(entry.name) && entry.name !== ".env.example") ||
        /\.(?:pem|key|pfx)$/i.test(entry.name)
      ) {
        console.error(
          "Excluded local configuration present. Scan a clean export.",
        );
        findings++;
        continue;
      }
      const source = await readFile(file, "latin1");
      if (patterns.some((pattern) => pattern.test(source))) {
        findings++;
        console.error("Potential credential in", file);
      }
    }
  }
}
await scan(".");
console.log("Files checked", scanned, "findings", findings);
if (findings) process.exitCode = 1;
