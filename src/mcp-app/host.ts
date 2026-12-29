import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import type { MeshFile } from "../lib/mesh-file";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/**
 * The one connection to the chat app. Inline in the conversation by default; the views ask for
 * fullscreen when the user wants room.
 */
export const app = new App(
  { name: "FormScript", version: "1.2.0" },
  // The workspace offers tools to the agent (app tools), so it can act on what is on screen.
  { availableDisplayModes: ["inline", "fullscreen"], tools: { listChanged: true } },
);

type ToolDefinition = Awaited<ReturnType<NonNullable<App["onlisttools"]>>>["tools"][number];

/** A tool this view offers the agent while it is open. Its answer is text for the agent. */
export interface AppTool {
  name: string;
  title: string;
  description: string;
  inputSchema: ToolDefinition["inputSchema"];
  run: (args: Record<string, unknown>) => Promise<string>;
}

let appTools: ReadonlyArray<AppTool> = [];
let connected = false;

/**
 * Sets the tools the open view offers. Keep each definition the same between calls: hosts ask
 * the user to approve a tool again when its definition changes.
 */
export function setAppTools(tools: ReadonlyArray<AppTool>) {
  appTools = tools;
  if (connected) app.sendToolListChanged().catch(() => undefined);
}

app.onlisttools = () =>
  Promise.resolve({
    tools: appTools.map(({ name, title, description, inputSchema }) => ({
      name,
      title,
      description,
      inputSchema,
    })),
  });

app.oncalltool = async ({ name, arguments: args }) => {
  const tool = appTools.find((candidate) => candidate.name === name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: "text", text: `${name} is not available in this view right now.` }],
    };
  }
  try {
    return { content: [{ type: "text", text: await tool.run(args ?? {}) }] };
  } catch (error) {
    const text = error instanceof Error ? error.message : "That did not work.";
    return { isError: true, content: [{ type: "text", text }] };
  }
};

/** Connects to the host. App tools set before this are listed on connect. */
export async function connect() {
  await app.connect();
  connected = true;
}

export type Theme = "light" | "dark";

/** Applies the host's theme, colours and fonts, so the views look like part of the chat. */
export function applyHostStyles(context: McpUiHostContext) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

/** Before the host says, follow the device's light or dark setting. */
export function deviceTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Unsaved slider values, kept by hosts that remember a view's state (ChatGPT). */
export interface SavedState {
  modelId: string;
  version: number;
  values: Record<string, number>;
}

/** ChatGPT's optional extension to MCP Apps. Other hosts leave it out. */
interface OpenAiGlobals {
  widgetState?: unknown;
  setWidgetState?: (state: SavedState) => unknown;
}

function openAi(): OpenAiGlobals | null {
  const value: unknown = Reflect.get(window, "openai");
  return typeof value === "object" && value !== null ? value : null;
}

export function savedState(): SavedState | null {
  const state = openAi()?.widgetState;
  if (typeof state !== "object" || state === null) return null;
  const { modelId, version, values } = state as Record<string, unknown>;
  if (typeof modelId !== "string" || typeof version !== "number") return null;
  if (typeof values !== "object" || values === null) return null;
  const numbers = Object.entries(values).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number",
  );
  return { modelId, version, values: Object.fromEntries(numbers) };
}

export function rememberState(state: SavedState) {
  const save = openAi()?.setWidgetState;
  if (!save) return;
  // Losing the state only means the sliders start from the saved model next time.
  Promise.resolve(save(state)).catch(() => undefined);
}

/** Fetches a signed link: a mesh, or the values of a stress test. */
export async function downloadMesh(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The mesh link answered ${response.status}.`);
  return response.arrayBuffer();
}

interface ToolResult {
  content?: Array<{ type: string; text?: string }> | undefined;
  structuredContent?: unknown;
  isError?: boolean | undefined;
}

/** The first text block of a tool result. */
export function textOf(result: ToolResult) {
  const first = result.content?.find((block) => block.type === "text");
  return first?.text ?? "";
}

/** A field of a tool result's structured content. */
export function structured(result: ToolResult, key: string): unknown {
  const content = result.structuredContent;
  if (typeof content !== "object" || content === null) return undefined;
  return (content as Record<string, unknown>)[key];
}

/** Calls one of this server's tools from the view, and throws its message if it failed. */
export async function callTool(name: string, args: Record<string, unknown>) {
  const result: ToolResult = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(textOf(result) || "That did not work. Try again.");
  return result;
}

/** Padding that keeps controls inside the host's safe area, in fullscreen. */
export function safeAreaStyle(host: McpUiHostContext) {
  const insets = host.displayMode === "fullscreen" ? host.safeAreaInsets : undefined;
  return insets
    ? {
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }
    : undefined;
}

/** Base64 in chunks, since spreading a large mesh into fromCharCode overflows the stack. */
function base64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let start = 0; start < view.length; start += 0x8000) {
    binary += String.fromCharCode(...view.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/**
 * Saves a file through the host, since the sandbox blocks download links. Undefined where the
 * host cannot, so the viewport falls back to its own link.
 */
export function hostDownload() {
  if (!app.getHostCapabilities()?.downloadFile) return undefined;
  return ({ name, mimeType, bytes }: MeshFile) => {
    app
      .downloadFile({
        contents: [
          {
            type: "resource",
            resource: {
              uri: `file:///${encodeURIComponent(name)}`,
              mimeType,
              blob: base64(bytes),
            },
          },
        ],
      })
      .catch(() => undefined);
  };
}

/** True on phone-sized screens, where the views drop the viewport's toolbar. */
export function isNarrow() {
  return window.matchMedia("(max-width: 639px)").matches;
}
