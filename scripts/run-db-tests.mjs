/**
 * Zero-dependency runner for TrueWeek local PostgreSQL repository tests.
 * Compiles `tests/db/*.test.ts` with the installed TypeScript compiler into a
 * unique temporary directory outside the project, runs `node --test`, and
 * cleans up the temporary output regardless of outcome.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const testDir = path.join(projectRoot, "tests", "db");
const tscBin = path.join(projectRoot, "node_modules", "typescript", "bin", "tsc");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "trueweek-db-tests-"));

let cleanedUp = false;
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.on("exit", cleanup);
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});

function runNode(args, cwd, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: "inherit",
      env: { ...process.env, ...extraEnv },
    });
    child.on("close", (code, signal) => {
      if (signal) {
        const sigNum = os.constants.signals[signal] ?? 1;
        resolve(128 + sigNum);
      } else {
        resolve(code ?? 1);
      }
    });
    child.on("error", () => resolve(1));
  });
}

async function main() {
  try {
    const testFiles = fs
      .readdirSync(testDir)
      .filter((name) => name.endsWith(".test.ts"))
      .sort()
      .map((name) => path.join(testDir, name));

    if (testFiles.length === 0) {
      console.error("No .test.ts files found under tests/db.");
      process.exitCode = 1;
      return;
    }

    const compileCode = await runNode(
      [
        tscBin,
        "--module",
        "node16",
        "--moduleResolution",
        "node16",
        "--target",
        "ES2022",
        "--lib",
        "ES2022,DOM",
        "--strict",
        "--esModuleInterop",
        "--skipLibCheck",
        "--isolatedModules",
        "--rootDir",
        projectRoot,
        "--outDir",
        tempDir,
        ...testFiles,
      ],
      projectRoot
    );

    if (compileCode !== 0) {
      process.exitCode = compileCode;
      return;
    }

    const compiledTests = testFiles.map((file) =>
      path.join(tempDir, path.relative(projectRoot, file).replace(/\.ts$/, ".js"))
    );

    const testCode = await runNode(["--test", ...compiledTests], projectRoot, {
      NODE_PATH: path.join(projectRoot, "node_modules"),
    });
    process.exitCode = testCode;
  } finally {
    cleanup();
  }
}

main();
