// Console intercept — capture logs and forward to main process via IPC
(function () {
  const originalConsole = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    info: console.info.bind(console),
  };

  function intercept(level) {
    return function (...args) {
      // Still log to devtools
      originalConsole[level](...args);
      // Format and send to main process
      const message = args
        .map((a) => {
          if (typeof a === "string") return a;
          try {
            return JSON.stringify(a, null, 2);
          } catch {
            return String(a);
          }
        })
        .join(" ");
      const entry = `[${level}] ${message}`;
      if (window.__vizIpc) {
        window.__vizIpc.sendConsole(entry);
      }
    };
  }

  console.log = intercept("log");
  console.warn = intercept("warn");
  console.error = intercept("error");
  console.info = intercept("info");
})();

// Initialize Mermaid
if (typeof mermaid !== "undefined") {
  mermaid.initialize({ startOnLoad: false, theme: "default" });
}

// Track Chart.js instances for cleanup
window.__chartInstances = [];

// Patch Chart constructor to track instances
if (typeof Chart !== "undefined") {
  const OriginalChart = Chart;
  const originalController = Chart.prototype.constructor;

  // Override Chart.js register to track
  const origRegister = Chart.register;

  // We'll track via a post-construction hook
  const _origConstructor = Chart;
}

/**
 * Execute JavaScript code on the canvas.
 * Wraps in AsyncFunction for top-level await support.
 */
window.__vizExecute = async function (code) {
  try {
    const canvas = document.getElementById("canvas");
    const container = document.getElementById("viz-container");

    // Build the async function with named params for convenience
    const fn = new Function(
      "canvas",
      "container",
      "d3",
      "THREE",
      "Chart",
      "mermaid",
      "p5",
      `return (async () => { ${code} })();`
    );

    await fn(
      canvas,
      container,
      typeof d3 !== "undefined" ? d3 : undefined,
      typeof THREE !== "undefined" ? THREE : undefined,
      typeof Chart !== "undefined" ? Chart : undefined,
      typeof mermaid !== "undefined" ? mermaid : undefined,
      typeof p5 !== "undefined" ? p5 : undefined
    );

    return { error: null };
  } catch (err) {
    console.error("Execution error:", err.message);
    return { error: err.message || String(err) };
  }
};

/**
 * Set HTML content. Auto-renders Mermaid diagrams.
 */
window.__vizSetHtml = async function (html, css) {
  try {
    const container = document.getElementById("viz-container");
    container.innerHTML = html;

    // Inject CSS if provided
    if (css) {
      const style = document.createElement("style");
      style.textContent = css;
      container.prepend(style);
    }

    // Auto-render Mermaid diagrams
    const mermaidElements = container.querySelectorAll(".mermaid");
    if (mermaidElements.length > 0 && typeof mermaid !== "undefined") {
      // Mermaid needs unique IDs
      mermaidElements.forEach((el, i) => {
        if (!el.id) el.id = `mermaid-${Date.now()}-${i}`;
      });
      await mermaid.run({ nodes: mermaidElements });
    }

    return { error: null };
  } catch (err) {
    console.error("HTML render error:", err.message);
    return { error: err.message || String(err) };
  }
};

/**
 * Clear the canvas and all content.
 */
window.__vizClear = function () {
  const container = document.getElementById("viz-container");

  // Destroy Chart.js instances
  if (typeof Chart !== "undefined") {
    // Chart.js v4 stores instances; get all canvas elements and destroy their charts
    const canvases = container.querySelectorAll("canvas");
    canvases.forEach((c) => {
      const chart = Chart.getChart(c);
      if (chart) chart.destroy();
    });
  }

  // Reset container
  container.innerHTML = '<canvas id="canvas"></canvas>';

  // Reset user CSS
  const userCss = document.getElementById("user-css");
  if (userCss) userCss.textContent = "";

  // Remove any p5 instances
  if (window._p5Instance) {
    window._p5Instance.remove();
    window._p5Instance = null;
  }

  return { status: "cleared" };
};

/**
 * Inject persistent CSS styles.
 */
window.__vizInjectCss = function (css) {
  const userCss = document.getElementById("user-css");
  if (userCss) {
    userCss.textContent += "\n" + css;
  }
};
