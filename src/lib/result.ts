/**
 * What a function returns when it can fail in ways the user should hear about: the fields of `T`,
 * or an `error` that is always safe to show them. Unexpected failures are thrown instead.
 */
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };
