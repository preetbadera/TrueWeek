import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const testsDir = path.join(repoRoot, "tests", "scheduler");
const tscBin = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");

const testFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => path.join(testsDir, name));

if (testFiles.length === 0) {
  console.error("No *.test.ts files found in tests/scheduler.");
  process.exit(1);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "trueweek-scheduler-tests-"));
let cleanedUp = false;
let activeChild = null;
let interruptedSignal = null;

function cleanupTempDir() {
  if (cleanedUp) return;
  cleanedUp = true;
  fs.rmSync(tempDir, { recursive: true, force: true });
}

function handleTerminationSignal(signal) {
  if (interruptedSignal) return;
  interruptedSignal = signal;
  if (activeChild && !activeChild.killed) {
    activeChild.kill(signal);
  }
}

process.on("SIGINT", () => handleTerminationSignal("SIGINT"));
process.on("SIGTERM", () => handleTerminationSignal("SIGTERM"));
process.on("exit", cleanupTempDir);

function runNode(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: "inherit" });
    activeChild = child;

    child.on("error", (err) => {
      activeChild = null;
      console.error(`Failed to spawn child process: ${err.message}`);
      resolve({ status: 1, signal: null });
    });

    child.on("close", (status, signal) => {
      activeChild = null;
      resolve({ status, signal });
    });
  });
}

function exitCodeFromResult(result) {
  if (result.signal) {
    const code = os.constants.signals[result.signal];
    console.error(`Child process terminated by signal ${result.signal}.`);
    return typeof code === "number" ? 128 + code : 1;
  }
  return result.status ?? 1;
}

let exitCode = 1;

try {
  const compileResult = await runNode([
    tscBin,
    ...testFiles,
    "--rootDir",
    repoRoot,
    "--outDir",
    tempDir,
    "--module",
    "commonjs",
    "--target",
    "ES2022",
    "--moduleResolution",
    "node",
    "--esModuleInterop",
    "--isolatedModules",
    "--strict",
    "--skipLibCheck",
  ]);

  if (interruptedSignal) {
    const code = os.constants.signals[interruptedSignal];
    exitCode = typeof code === "number" ? 128 + code : 1;
  } else if (compileResult.signal || compileResult.status !== 0) {
    exitCode = exitCodeFromResult(compileResult);
  } else {
    const compiledTestFiles = testFiles.map((file) =>
      path.join(tempDir, path.relative(repoRoot, file).replace(/\.ts$/, ".js"))
    );

    const testResult = await runNode(["--test", ...compiledTestFiles]);
    if (interruptedSignal) {
      const code = os.constants.signals[interruptedSignal];
      exitCode = typeof code === "number" ? 128 + code : 1;
    } else {
      exitCode = exitCodeFromResult(testResult);
    }
  }
} finally {
  cleanupTempDir();
}

process.exit(exitCode);
