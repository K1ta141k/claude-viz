import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import http from "node:http";
import { ensureElectron, getPort } from "./electron-manager.js";
import { compressScreenshot, imageContent } from "./image-utils.js";

function electronRequest(path: string, body?: object): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: getPort(),
        path,
        method: payload ? "POST" : "GET",
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString();
          try {
            resolve({ status: res.statusCode ?? 500, data: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode ?? 500, data: raw });
          }
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error("Electron request timed out"));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

async function takeScreenshot(): Promise<string> {
  const { data } = await electronRequest("/screenshot");
  const pngBuffer = Buffer.from(data.image, "base64");
  return compressScreenshot(pngBuffer);
}

export function registerTools(server: McpServer): void {
  // viz_execute — run JS code on the canvas
  server.tool(
    "viz_execute",
    "Execute JavaScript code on the visualization canvas. Has access to: canvas (HTMLCanvasElement), d3, THREE, Chart, mermaid, p5. Supports top-level await.",
    {
      code: z.string().describe("JavaScript code to execute"),
      clear: z.boolean().optional().describe("Clear canvas before executing (default: false)"),
    },
    async ({ code, clear }) => {
      await ensureElectron();
      if (clear) {
        await electronRequest("/clear", {});
      }
      const { data } = await electronRequest("/execute", { code });
      const screenshot = await takeScreenshot();

      const content: any[] = [imageContent(screenshot)];

      if (data.console && data.console.length > 0) {
        content.push({
          type: "text" as const,
          text: "Console output:\n" + data.console.join("\n"),
        });
      }
      if (data.error) {
        content.push({
          type: "text" as const,
          text: `Error: ${data.error}`,
        });
      }

      return { content };
    }
  );

  // viz_html — set HTML content
  server.tool(
    "viz_html",
    "Set HTML content on the visualization canvas. Mermaid diagrams are auto-rendered if elements have class 'mermaid'.",
    {
      html: z.string().describe("HTML content to render"),
      css: z.string().optional().describe("Optional CSS styles to apply"),
    },
    async ({ html, css }) => {
      await ensureElectron();
      const { data } = await electronRequest("/html", { html, css });
      // Wait a moment for rendering (especially Mermaid)
      await new Promise((r) => setTimeout(r, 500));
      const screenshot = await takeScreenshot();

      const content: any[] = [imageContent(screenshot)];
      if (data.error) {
        content.push({ type: "text" as const, text: `Error: ${data.error}` });
      }
      return { content };
    }
  );

  // viz_screenshot — capture current state
  server.tool(
    "viz_screenshot",
    "Take a screenshot of the current visualization canvas state.",
    async () => {
      await ensureElectron();
      const screenshot = await takeScreenshot();
      return { content: [imageContent(screenshot)] };
    }
  );

  // viz_clear — reset canvas
  server.tool(
    "viz_clear",
    "Clear the visualization canvas, destroying all Chart instances and resetting styles.",
    async () => {
      await ensureElectron();
      await electronRequest("/clear", {});
      return { content: [{ type: "text" as const, text: "Canvas cleared." }] };
    }
  );

  // viz_css — inject persistent CSS
  server.tool(
    "viz_css",
    "Inject persistent CSS styles into the visualization canvas.",
    {
      css: z.string().describe("CSS styles to inject"),
    },
    async ({ css }) => {
      await ensureElectron();
      await electronRequest("/css", { css });
      return { content: [{ type: "text" as const, text: "CSS injected." }] };
    }
  );

  // viz_resize — resize window
  server.tool(
    "viz_resize",
    "Resize the visualization window.",
    {
      width: z.number().min(200).describe("Window width in pixels"),
      height: z.number().min(200).describe("Window height in pixels"),
    },
    async ({ width, height }) => {
      await ensureElectron();
      await electronRequest("/resize", { width, height });
      return {
        content: [{ type: "text" as const, text: `Window resized to ${width}x${height}.` }],
      };
    }
  );

  // viz_console — get captured console output
  server.tool(
    "viz_console",
    "Get captured console.log/warn/error output from the visualization canvas.",
    async () => {
      await ensureElectron();
      const { data } = await electronRequest("/console");
      const logs = data.logs || [];
      if (logs.length === 0) {
        return { content: [{ type: "text" as const, text: "No console output." }] };
      }
      return {
        content: [{ type: "text" as const, text: logs.join("\n") }],
      };
    }
  );
}
