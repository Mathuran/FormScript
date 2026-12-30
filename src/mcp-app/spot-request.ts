import { describeFacing, describeSelection } from "../lib/selection";
import { app } from "./host";
import type { SelectionPayload } from "../lib/selection";
import type { WorkspaceModel } from "../lib/viewer";

/** Hosts may ask the user before posting to the chat, so allow time to answer. */
export const SEND_TIMEOUT_MS = 5 * 60_000;

export interface SpotRequest {
  model: WorkspaceModel;
  /** Slider values on screen that are not saved. */
  values: Record<string, number>;
  spots: ReadonlyArray<SelectionPayload>;
  request: string;
}

/** Whether this host takes chat messages from a view. */
export function canSendRequests() {
  return app.getHostCapabilities()?.message !== undefined;
}

/** The marked spots in full, for the agent. */
export function describeSpots(spots: ReadonlyArray<SelectionPayload>) {
  return spots
    .map((spot) => `<spot id="${spot.id}">\n${describeSelection(spot).join("\n")}\n</spot>`)
    .join("\n");
}

/** What the user sees in the chat as their own message: the request, then where it applies. */
function messageText({ model, values, spots, request }: SpotRequest) {
  const unsaved = Object.entries(values).map(([name, value]) => `${name} = ${value}`);
  return [
    request,
    "",
    `Marked on ${model.title} (model ${model.id}, version ${model.version}):`,
    ...spots.map(
      ({ id, part, marked }) =>
        `${id}. ${part ? `on ${part}, ` : ""}centre [${marked.centre.join(", ")}] mm, facing ${describeFacing(marked.normal)}`,
    ),
    ...(unsaved.length > 0 ? [`With unsaved slider values: ${unsaved.join(", ")}`] : []),
  ].join("\n");
}

function detailsText({ model, values, spots }: SpotRequest) {
  return [
    `The user marked spots on ${model.title} (model ${model.id}, version ${model.version}), open in the FormScript workspace, and is asking for a change there. Words such as "this" and "here" mean the marked spots. Lengths are in millimetres in the code's own frame, with Z up.`,
    describeSpots(spots),
    "Change this same model with edit_file or set_params; the open workspace shows the new version by itself. If a marked feature is one of several made by a loop or a reused module, change only that one unless the request says otherwise.",
    ...(Object.keys(values).length > 0
      ? ["The spots were marked with the unsaved slider values applied, so save those values too."]
      : []),
  ].join("\n\n");
}

/** A JPEG data URL as MCP image content. */
function picture(dataUrl: string) {
  return {
    type: "image" as const,
    data: dataUrl.slice(dataUrl.indexOf(",") + 1),
    mimeType: "image/jpeg",
  };
}

/**
 * Posts the request to the chat as the user's message. The measurements and close-ups go in the
 * model context to keep that message short, or in the message where the host has no context.
 */
export async function sendSpotRequest(request: SpotRequest) {
  const host = app.getHostCapabilities();
  const text = (value: string) => ({ type: "text" as const, text: value });
  const details = detailsText(request);
  const pictures = request.spots.map((spot) => picture(spot.cropImage));
  const contextTakesPictures = host?.updateModelContext?.image !== undefined;

  const inContext =
    host?.updateModelContext !== undefined &&
    (await app
      .updateModelContext({
        content: [text(details), ...(contextTakesPictures ? pictures : [])],
      })
      .then(
        () => true,
        () => false,
      ));
  const picturesInMessage =
    host?.message?.image !== undefined && !(inContext && contextTakesPictures);

  const message = messageText(request);
  const result = await app.sendMessage(
    {
      role: "user",
      content: [
        text(inContext ? message : `${message}\n\n${details}`),
        ...(picturesInMessage ? pictures : []),
      ],
    },
    { timeout: SEND_TIMEOUT_MS },
  );
  if (result.isError) throw new Error("The chat did not take the request.");
}
