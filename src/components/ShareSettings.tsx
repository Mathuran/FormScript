import { useState } from "react";
import { LICENSES, LICENSE_INFO, VISIBILITIES, VISIBILITY_LABELS, isLicense } from "../lib/sharing";
import { setModelLicense, setModelVisibility } from "../server/models";
import { useErrorToast } from "./toast";
import type { License, Visibility } from "../lib/sharing";

interface ShareSettingsProps {
  modelId: string;
  visibility: Visibility;
  license: License;
  shareUrl: string | null;
}

/** Who can see the model, and its share link once it has one. */
export function ShareSettings({
  modelId,
  license: initialLicense,
  ...initial
}: ShareSettingsProps) {
  const [current, setCurrent] = useState(initial);
  const [license, setLicense] = useState(initialLicense);
  const [savingLicense, setSavingLicense] = useState(false);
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

  async function chooseLicense(next: License) {
    if (next === license) return;
    const previous = license;
    setLicense(next);
    setSavingLicense(true);
    try {
      const result = await setModelLicense({ data: { modelId, license: next } });
      if (!result.ok) {
        setLicense(previous);
        showError(result.error);
      }
    } catch {
      setLicense(previous);
      showError("Could not change the license. Please try again.");
    } finally {
      setSavingLicense(false);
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
      <div className="space-y-1">
        <label htmlFor={`license-${modelId}`} className="text-sm font-medium">
          License
        </label>
        <select
          id={`license-${modelId}`}
          className="field w-full text-sm"
          value={license}
          disabled={savingLicense}
          onChange={(event) => {
            const next = event.currentTarget.value;
            if (isLicense(next)) void chooseLicense(next);
          }}
        >
          {LICENSES.map((option) => (
            <option key={option} value={option}>
              {LICENSE_INFO[option].name}
            </option>
          ))}
        </select>
        <p className="text-muted text-xs">
          {LICENSE_INFO[license].description}{" "}
          <a href={LICENSE_INFO[license].url} target="_blank" rel="noreferrer" className="link">
            Read the license
          </a>
        </p>
      </div>
      <p className="text-muted text-xs">
        Viewers see the newest saved version and can fork it. They never see your prompts.
      </p>
    </div>
  );
}
