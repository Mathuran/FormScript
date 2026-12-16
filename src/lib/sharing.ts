export const VISIBILITIES = ["private", "unlisted", "public"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const VISIBILITY_LABELS: Record<Visibility, { name: string; description: string }> = {
  private: { name: "Private", description: "Only you and the agents you connect." },
  unlisted: { name: "Unlisted", description: "Anyone with the link can view and fork it." },
  public: { name: "Public", description: "Listed in the gallery for anyone to view and fork." },
};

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
