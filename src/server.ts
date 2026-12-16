import handler from "@tanstack/react-start/server-entry";

// Durable Objects must be exported from the Worker's entry module.
export { CadKernel } from "./server/kernel/cad-kernel";
export { ModelWorkspace } from "./server/workspace/model-workspace";

export default {
  fetch: (request: Request) => handler.fetch(request),
};
