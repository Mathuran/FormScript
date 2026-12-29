/**
 * Every tool states all four hints, as the Claude and ChatGPT directories require. No tool loses
 * work: edits add versions that revert can undo, so none is destructive.
 */
export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;
export const IDEMPOTENT_WRITE = { ...WRITE, idempotentHint: true } as const;
/** Can make a model visible to anyone with its link, or list it in the public gallery. */
export const PUBLISH = { ...IDEMPOTENT_WRITE, openWorldHint: true } as const;
