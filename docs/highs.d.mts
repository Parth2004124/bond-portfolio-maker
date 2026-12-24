// Types for the vendored HiGHS loader (highs.mjs, MIT licence), so the page's type check doesn't read the minified file.
export default function loadHighs(opts?: { locateFile?: (file: string) => string }): Promise<{ solve: (lp: string, opts?: Record<string, unknown>) => any }>;
