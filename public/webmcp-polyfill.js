// DEV-ONLY stand-in for document.modelContext, following the shape of the
// W3C Web Machine Learning CG draft (registerTool / getTools / executeTool).
// It does nothing when the browser has native WebMCP (e.g. Chrome with the
// WebMCP origin trial or chrome://flags/#enable-webmcp-testing).
// Do not ship this to production: the spec is still a draft and its API has
// already changed once (navigator.modelContext -> document.modelContext).
(() => {
  if ("modelContext" in document) return;

  const tools = new Map(); // name -> definition
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(new Event("toolchange")));

  const modelContext = {
    polyfilled: true,

    async registerTool(tool, { signal } = {}) {
      if (!tool?.name || !tool?.description || typeof tool.execute !== "function")
        throw new TypeError("tool needs name, description and execute");
      if (tools.has(tool.name)) throw new DOMException(`duplicate tool ${tool.name}`, "InvalidStateError");
      tools.set(tool.name, { annotations: {}, ...tool });
      emit();
      // The draft has no unregisterTool: aborting the signal removes the tool.
      signal?.addEventListener("abort", () => { tools.delete(tool.name); emit(); });
    },

    async getTools() {
      return [...tools.values()].map(({ name, title, description, inputSchema, outputSchema, annotations }) =>
        Object.freeze({ name, title, description, inputSchema, outputSchema, annotations, origin: location.origin, source: "polyfill" }),
      );
    },

    // Resolves to a JSON string, like the draft.
    async executeTool(tool, input = {}, { signal } = {}) {
      const def = tools.get(typeof tool === "string" ? tool : tool?.name);
      if (!def) throw new DOMException("tool not found", "NotFoundError");
      try {
        return JSON.stringify(await def.execute(input, { signal }));
      } catch (err) {
        throw new DOMException(err?.message || String(err), "OperationError");
      }
    },

    set ontoolchange(fn) { listeners.clear(); if (fn) listeners.add(fn); },
  };

  Object.defineProperty(document, "modelContext", { value: modelContext, configurable: true });
})();
