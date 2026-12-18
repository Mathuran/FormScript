export const VISIBILITIES = ["private", "unlisted", "public"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const VISIBILITY_LABELS: Record<Visibility, { name: string; description: string }> = {
  private: { name: "Private", description: "Only you and the agents you connect." },
  unlisted: { name: "Unlisted", description: "Anyone with the link can view and fork it." },
  public: { name: "Public", description: "Listed in the gallery for anyone to view and fork." },
};

/**
 * Open licenses an owner can put on a shared model. CC0 is the default: it waives every right
 * the law allows, so anyone may print, sell, remix or relicense a design without asking or
 * crediting. That suits both the model's code and the parts made from it.
 */
export const LICENSES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"] as const;
export type License = (typeof LICENSES)[number];
export const DEFAULT_LICENSE: License = "CC0-1.0";

export const LICENSE_INFO: Record<License, { name: string; url: string; description: string }> = {
  "CC0-1.0": {
    name: "CC0 1.0",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
    description: "Public domain. Anyone may use it for anything, without credit.",
  },
  "CC-BY-4.0": {
    name: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0/",
    description: "Anyone may use it for anything, if they credit you.",
  },
  "CC-BY-SA-4.0": {
    name: "CC BY-SA 4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
    description: "Anyone may use it if they credit you and share changes under the same terms.",
  },
};

export function isLicense(value: unknown): value is License {
  return typeof value === "string" && (LICENSES as ReadonlyArray<string>).includes(value);
}

export function isVisibility(value: unknown): value is Visibility {
  return typeof value === "string" && (VISIBILITIES as ReadonlyArray<string>).includes(value);
}

/** Share links are /m/<slug>: ten letters and digits. */
export const SHARE_SLUG = /^[A-Za-z0-9]{10}$/;

/** A path inside this site to return to after signing in, or null if it could lead elsewhere. */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\")) return null;
  return value;
}
