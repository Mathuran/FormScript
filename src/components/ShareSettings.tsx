import { useState } from "react";
import { VISIBILITIES, VISIBILITY_LABELS } from "../lib/sharing";
import { setModelVisibility } from "../server/models";
import { useErrorToast } from "./toast";
import type { Visibility } from "../lib/sharing";

interface ShareSettingsProps {
  modelId: string;
  visibility: Visibility;
  shareUrl: string | null;
}

/** Who can see the model, and its share link once it has one. */
export function ShareSettings({ modelId, ...initial }: ShareSettingsProps) {
  const [current, setCurrent] = useState(initial);
  const [pending, setPending] = useState<Visibility | null>(null);
  const [copied, setCopied] = useState(false);
  const showError = useErrorToast();

  async function choose(visibility: Visibility) {
    if (visibility === current.visibility) return;
    setPending(visibility);
    try {
      const result = await setModelVisibility({ data: { modelId, visibility } });
      if (result.ok) setCurrent({ visibility: result.visibility, shareUrl: result.shareUrl });
      else showError(result.error);
    } catch {
      showError("Could not change who can see this model. Please try again.");
    } finally {
      setPending(null);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showError("Could not copy the link. Select it and copy it instead.");
    }
  }

  return (
    <div className="space-y-3">
      <fieldset className="space-y-2" disabled={pending !== null}>
        <legend className="sr-only">Who can see this model</legend>
        {VISIBILITIES.map((visibility) => (
          <label key={visibility} className="flex cursor-pointer gap-2 text-sm">
            <input
              type="radio"
              name="visibility"
              value={visibility}
              checked={(pending ?? current.visibility) === visibility}
              onChange={() => void choose(visibility)}
              className="mt-1"
            />
            <span>
              <span className="font-medium">{VISIBILITY_LABELS[visibility].name}</span>
              <span className="text-muted block">{VISIBILITY_LABELS[visibility].description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {current.shareUrl && current.visibility !== "private" && (
        <div className="flex gap-2">
          <input
            aria-label="Share link"
            readOnly
            value={current.shareUrl}
            onFocus={(event) => event.currentTarget.select()}
            className="field min-w-0 flex-1 text-sm"
          />
          <button type="button" className="btn" onClick={() => void copy(current.shareUrl ?? "")}>
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      <p className="text-muted text-xs">
        Viewers see the newest saved version and can fork it. They never see your prompts.
      </p>
    </div>
  );
}
