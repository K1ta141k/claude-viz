import { spawn, ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import http from "node:http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const ELECTRON_MAIN = path.join(PROJECT_ROOT, "src", "electron", "main.js");

const PORT = 3333;
const HEALTH_RETRIES = 30;
const HEALTH_INTERVAL_MS = 200;

let electronProcess: ChildProcess | null = null;
let alive = false;

function getElectronBin(): string {
  // Resolve the electron binary from node_modules
  const electronPath = path.join(PROJECT_ROOT, "node_modules", ".bin", "electron.cmd");
  // Fallback for non-Windows
  const electronPathUnix = path.join(PROJECT_ROOT, "node_modules", ".bin", "electron");
  // Use require.resolve-like approach: check if electron package exports the path
  try {
    // electron package exports the binary path
    const electronPkg = path.join(PROJECT_ROOT, "node_modules", "electron", "dist", "electron.exe");
    return electronPkg;
  } catch {
    return process.platform === "win32" ? electronPath : electronPathUnix;
  }
}

function healthCheck(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/health`, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForElectron(): Promise<void> {
  for (let i = 0; i < HEALTH_RETRIES; i++) {
    if (await healthCheck()) {
      alive = true;
      return;
    }
    await new Promise((r) => setTimeout(r, HEALTH_INTERVAL_MS));
  }
  throw new Error(`Electron did not start within ${HEALTH_RETRIES * HEALTH_INTERVAL_MS}ms`);
}

function spawnElectron(): void {
  const electronBin = getElectronBin();

  electronProcess = spawn(electronBin, [ELECTRON_MAIN, `--port=${PORT}`], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" },
  });

  // Pipe Electron stderr to MCP server's stderr for debugging
  electronProcess.stderr?.on("data", (data: Buffer) => {
    process.stderr.write(`[electron] ${data.toString()}`);
  });

  // Pipe stdout too (for debugging), but to stderr to avoid corrupting MCP stdio
  electronProcess.stdout?.on("data", (data: Buffer) => {
    process.stderr.write(`[electron:out] ${data.toString()}`);
  });

  electronProcess.on("exit", (code) => {
    process.stderr.write(`[electron] process exited with code ${code}\n`);
    electronProcess = null;
    alive = false;
  });

  // Unref so the MCP server can exit independently
  electronProcess.unref();
}

export async function ensureElectron(): Promise<void> {
  // If we think it's alive, verify with a health check
  if (alive && electronProcess) {
    if (await healthCheck()) return;
    alive = false;
  }

  // Need to (re)spawn
  if (electronProcess) {
    try { electronProcess.kill(); } catch { /* already dead */ }
    electronProcess = null;
  }

  spawnElectron();
  await waitForElectron();
}

export function killElectron(): void {
  if (electronProcess) {
    try { electronProcess.kill(); } catch { /* ignore */ }
    electronProcess = null;
    alive = false;
  }
}

export function getPort(): number {
  return PORT;
}

// Cleanup on process exit
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    killElectron();
    process.exit(0);
  });
}
process.on("exit", () => killElectron());
