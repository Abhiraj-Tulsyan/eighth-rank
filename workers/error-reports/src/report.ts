/** The report (docs/error-reports.md, "The report (version 1)") and its checks. */

/** "At most 16 KB". */
export const MAX_BODY_BYTES = 16 * 1024;

export const OS = ["windows", "macos", "linux", "android"] as const;
export const ARCH = ["x86_64", "aarch64"] as const;
const INSTALL_KIND = [
  "windowsSetup",
  "windowsMsi",
  "macApp",
  "appImage",
  "snap",
  "deb",
  "rpm",
  "other",
] as const;
const KIND = ["js", "render", "panic", "crash", "online"] as const;

export interface Report {
  schema: 1;
  app: {
    version: string;
    os: (typeof OS)[number];
    osVersion: string;
    arch: (typeof ARCH)[number];
    installKind: (typeof INSTALL_KIND)[number];
  };
  error: {
    kind: (typeof KIND)[number];
    module: string;
    message: string;
    stack: string;
    fingerprint: string;
  };
  test: boolean;
}

/** semver.org's regular expression for a version (2.0.0, "Is there a suggested regular expression"). */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** Characters, as the app counts them (Unicode code points, not UTF-16 units). */
export const length = (text: string) => [...text].length;
const lines = (text: string) => text.split(/\r\n|\r|\n/).length;

export type Rule = (value: unknown) => boolean;
export const isString = (value: unknown): value is string => typeof value === "string";
export const oneOf =
  (allowed: readonly string[]): Rule =>
  (value) =>
    isString(value) && allowed.includes(value);
const matches =
  (pattern: RegExp): Rule =>
  (value) =>
    isString(value) && pattern.test(value);

/** A version of the app: semver, at most 64 characters (no version is longer; the limit keeps the counts table small). */
export const isVersion: Rule = (v) => isString(v) && v.length <= 64 && SEMVER.test(v);

const APP: Record<keyof Report["app"], Rule> = {
  version: isVersion,
  os: oneOf(OS),
  osVersion: matches(/^[A-Za-z0-9._ -]{1,40}$/),
  arch: oneOf(ARCH),
  installKind: oneOf(INSTALL_KIND),
};

const ERROR: Record<keyof Report["error"], Rule> = {
  kind: oneOf(KIND),
  module: matches(/^[a-z0-9-]{1,40}$/),
  message: (v) => isString(v) && length(v) <= 500 && !/[\r\n]/.test(v),
  stack: (v) => isString(v) && length(v) <= 8000 && lines(v) <= 40,
  fingerprint: matches(/^[0-9a-f]{16}$/),
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A field's rule, or the fields of an object inside the report. */
export type Fields = { [key: string]: Rule | Fields };

const REPORT: Fields = {
  schema: (v) => v === 1,
  app: APP,
  error: ERROR,
  test: (v) => typeof v === "boolean",
};
const OPTIONAL: ReadonlySet<string> = new Set(["test"]);

/**
 * The first problem with `value`, or null. Unknown fields, at any level, are
 * problems; the top-level fields in `optional` may be left out.
 */
export function check(
  value: unknown,
  fields: Fields,
  path: string,
  optional: ReadonlySet<string> = OPTIONAL,
): string | null {
  if (!isObject(value)) return `${path || "the report"} must be an object`;
  const at = (key: string) => (path ? `${path}.${key}` : key);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) return `unknown field ${at(key)}`;
  }
  for (const [key, rule] of Object.entries(fields)) {
    if (!Object.hasOwn(value, key)) {
      if (path === "" && optional.has(key)) continue;
      return `missing field ${at(key)}`;
    }
    const problem =
      typeof rule === "function"
        ? rule(value[key])
          ? null
          : `${at(key)} is not valid`
        : check(value[key], rule, at(key), optional);
    if (problem !== null) return problem;
  }
  return null;
}

/** A valid report, or why it is not one. */
export function validate(data: unknown): { report: Report } | { error: string } {
  const problem = check(data, REPORT, "");
  if (problem !== null) return { error: problem };
  const report = data as Omit<Report, "test"> & { test?: boolean };
  return { report: { ...report, test: report.test === true } };
}
