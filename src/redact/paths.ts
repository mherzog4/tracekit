const REDACTED_USER = "[REDACTED_USER]";

export interface PathRedaction {
  text: string;
  count: number;
}

export function anonymizeHomePaths(input: string): PathRedaction {
  const decoded = decodePathEncodings(input);
  let text = decoded;
  let count = 0;

  const apply = (pattern: RegExp, replace: (match: string, ...groups: string[]) => string): void => {
    text = text.replace(pattern, (match, ...args) => {
      if (match.includes(REDACTED_USER)) return match;
      const groups = args.slice(0, -2).map((value) => String(value ?? ""));
      const next = replace(match, ...groups);
      if (next !== match) count += 1;
      return next;
    });
  };

  text = replacePrefixedHomes(text, () => {
    count += 1;
  });

  apply(/--(home|Users|users)-([A-Za-z0-9._]+)-/g, (_match, kind) => `--${kind}-${REDACTED_USER}-`);
  apply(/(^|[^A-Za-z0-9])-(Users|users|home)-([A-Za-z0-9._]+)-/g, (_match, lead, kind) => `${lead}-${kind}-${REDACTED_USER}-`);
  apply(/(^|[^A-Za-z0-9])([A-Za-z]--?)Users-([A-Za-z0-9._]+)-/gi, (_match, lead, prefix) => `${lead}${prefix}Users-${REDACTED_USER}-`);

  return { text, count };
}

function replacePrefixedHomes(input: string, onHit: () => void): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const unix = matchUnixHome(input, i);
    if (unix) {
      out += unix.replacement;
      i = unix.end;
      onHit();
      continue;
    }
    const windows = matchWindowsHome(input, i);
    if (windows) {
      out += windows.replacement;
      i = windows.end;
      onHit();
      continue;
    }
    out += input[i];
    i += 1;
  }
  return out;
}

function matchUnixHome(
  input: string,
  index: number,
): { replacement: string; end: number } | undefined {
  if (index > 0 && /[A-Za-z0-9_]/.test(input[index - 1] ?? "")) return undefined;

  const wsl = /^\/mnt\/([A-Za-z])\/Users\//i.exec(input.slice(index));
  if (wsl) {
    const userStart = index + wsl[0].length;
    const user = readUsername(input, userStart, "/");
    if (!user || user.value === REDACTED_USER) return undefined;
    return {
      replacement: `/mnt/${(wsl[1] ?? "c").toLowerCase()}/Users/${REDACTED_USER}`,
      end: user.end,
    };
  }

  const unix = /^\/(home|Users)\//.exec(input.slice(index));
  if (unix) {
    const userStart = index + unix[0].length;
    const user = readUsername(input, userStart, "/");
    if (!user || user.value === REDACTED_USER) return undefined;
    return { replacement: `/home/${REDACTED_USER}`, end: user.end };
  }

  if (input.startsWith("/root", index) && isPathBoundary(input[index + 5])) {
    if (input.startsWith(`/home/${REDACTED_USER}`, index)) return undefined;
    return { replacement: `/home/${REDACTED_USER}`, end: index + 5 };
  }
  return undefined;
}

function matchWindowsHome(
  input: string,
  index: number,
): { replacement: string; end: number } | undefined {
  if (index > 0 && /[A-Za-z0-9_]/.test(input[index - 1] ?? "")) return undefined;
  const match = /^([A-Za-z]):([\\/])Users\2/i.exec(input.slice(index));
  if (!match) return undefined;
  const sep = match[2] ?? "\\";
  const userStart = index + match[0].length;
  const user = readUsername(input, userStart, sep);
  if (!user || user.value === REDACTED_USER) return undefined;
  return {
    replacement: `${(match[1] ?? "C").toUpperCase()}:${sep}Users${sep}${REDACTED_USER}`,
    end: user.end,
  };
}

function readUsername(
  input: string,
  start: number,
  separator: string,
): { value: string; end: number } | undefined {
  if (start >= input.length) return undefined;
  if (input.startsWith(REDACTED_USER, start) || input.startsWith("[SAFE]", start)) {
    const token = input.startsWith(REDACTED_USER, start) ? REDACTED_USER : "[SAFE]";
    return { value: REDACTED_USER, end: start + token.length };
  }

  const nextSep = input.indexOf(separator, start);
  const altSep = separator === "\\" ? input.indexOf("/", start) : input.indexOf("\\", start);
  const sepIndex = minPositive(nextSep, altSep);
  if (sepIndex !== -1) {
    const value = input.slice(start, sepIndex);
    if (!value || /[\n"'`]/.test(value)) return undefined;
    return { value, end: sepIndex };
  }

  let end = start;
  while (end < input.length && !/[\s"'`\\/]/.test(input[end] ?? "")) end += 1;
  if (end === start) return undefined;
  return { value: input.slice(start, end), end };
}

function isPathBoundary(char: string | undefined): boolean {
  return char === undefined || /[\\/"'\s]/.test(char);
}

function minPositive(a: number, b: number): number {
  if (a === -1) return b;
  if (b === -1) return a;
  return Math.min(a, b);
}

function decodePathEncodings(input: string): string {
  if (!/%(?:2[Ff]|5[Cc]|20)/.test(input)) return input;
  if (!/(?:home|Users|users|root|mnt)/i.test(input)) return input;
  return input.replace(/%2[Ff]/g, "/").replace(/%5[Cc]/g, "\\").replace(/%20/g, " ");
}
