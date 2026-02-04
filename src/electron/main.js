import { app, BrowserWindow, ipcMain } from "electron";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Parse --port=NNNN from command line
const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = portArg ? parseInt(portArg.split("=")[1], 10) : 3333;

let mainWindow = null;
let consoleLogs = [];
const MAX_CONSOLE_LOGS = 500;

// IPC: receive console messages from renderer
ipcMain.on("console-message", (_event, entry) => {
  if (consoleLogs.length < MAX_CONSOLE_LOGS) {
    consoleLogs.push(entry);
  }
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 200,
    minHeight: 200,
    title: "Claude Viz",
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// --- HTTP Server ---

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  try {
    if (pathname === "/health") {
      return sendJson(res, 200, { status: "ok" });
    }

    if (pathname === "/shutdown") {
      sendJson(res, 200, { status: "shutting_down" });
      setTimeout(() => app.quit(), 100);
      return;
    }

    if (!mainWindow) {
      return sendJson(res, 503, { error: "Window not ready" });
    }

    if (pathname === "/screenshot") {
      const image = await mainWindow.capturePage();
      const png = image.toPNG();
      return sendJson(res, 200, { image: png.toString("base64") });
    }

    if (pathname === "/execute") {
      const body = await parseBody(req);
      const code = body.code || "";
      const result = await mainWindow.webContents.executeJavaScript(
        `window.__vizExecute(${JSON.stringify(code)})`
      );
      // Collect console logs accumulated during execution
      const logs = [...consoleLogs];
      consoleLogs = [];
      return sendJson(res, 200, { error: result?.error || null, console: logs });
    }

    if (pathname === "/html") {
      const body = await parseBody(req);
      const htmlContent = body.html || "";
      const css = body.css || "";
      const result = await mainWindow.webContents.executeJavaScript(
        `window.__vizSetHtml(${JSON.stringify(htmlContent)}, ${JSON.stringify(css)})`
      );
      return sendJson(res, 200, { error: result?.error || null });
    }

    if (pathname === "/clear") {
      await mainWindow.webContents.executeJavaScript(`window.__vizClear()`);
      consoleLogs = [];
      return sendJson(res, 200, { status: "cleared" });
    }

    if (pathname === "/css") {
      const body = await parseBody(req);
      const css = body.css || "";
      await mainWindow.webContents.executeJavaScript(
        `window.__vizInjectCss(${JSON.stringify(css)})`
      );
      return sendJson(res, 200, { status: "injected" });
    }

    if (pathname === "/resize") {
      const body = await parseBody(req);
      const width = body.width || 1200;
      const height = body.height || 800;
      mainWindow.setSize(Math.max(200, width), Math.max(200, height));
      return sendJson(res, 200, { status: "resized", width, height });
    }

    if (pathname === "/console") {
      const logs = [...consoleLogs];
      return sendJson(res, 200, { logs });
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err.message || String(err) });
  }
}

const server = http.createServer(handleRequest);

app.whenReady().then(() => {
  createWindow();

  server.listen(PORT, "127.0.0.1", () => {
    process.stderr.write(`[claude-viz] HTTP server listening on 127.0.0.1:${PORT}\n`);
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  // On macOS, keep the app running. On other platforms, don't quit—
  // the MCP server will respawn the window on next tool call.
  // Actually, keep the process alive so the HTTP server stays up.
  // If someone closes the window, we'll recreate it on next request.
});

// Recreate window if HTTP request comes in and window is gone
function ensureWindow() {
  if (!mainWindow && app.isReady()) {
    createWindow();
    // Wait for window to be ready
    return new Promise((resolve) => {
      mainWindow.webContents.on("did-finish-load", resolve);
    });
  }
  return Promise.resolve();
}

// Patch handleRequest to ensure window exists
const originalHandleRequest = handleRequest;
const patchedHandleRequest = async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname !== "/health" && url.pathname !== "/shutdown") {
    await ensureWindow();
  }
  return originalHandleRequest(req, res);
};

// Replace the request handler
server.removeAllListeners("request");
server.on("request", patchedHandleRequest);
