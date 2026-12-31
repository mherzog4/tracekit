const REDACTED_USER = "[REDACTED_USER]";

export interface PathRedaction {
  text: string;
  count: number;
}

export function anonymizeHomePaths(input: string): PathRedaction {
  let text = anonymizeEncodedHomePaths(input);
  let count = text === input ? 0 : 1;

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

  const lineEnd = nextLineBreak(input, start);
  const nextSep = indexOfBefore(input, separator, start, lineEnd);
  const altSep =
    separator === "\\"
      ? indexOfBefore(input, "/", start, lineEnd)
      : indexOfBefore(input, "\\", start, lineEnd);
  const sepIndex = minPositive(nextSep, altSep);
  if (sepIndex !== -1) {
    const value = input.slice(start, sepIndex);
    if (!value || /[\n"'`]/.test(value)) return undefined;
    return { value, end: sepIndex };
  }

  let end = start;
  const limit = nextLineBreak(input, start);
  while (end < limit) {
    if (input.startsWith("%20", end)) {
      end += 3;
      continue;
    }
    if (/[\s"'`\\/]/.test(input[end] ?? "") || input.startsWith("%2F", end) || input.startsWith("%2f", end)) break;
    end += 1;
  }
  if (end === start) return undefined;
  return { value: input.slice(start, end), end };
}

function nextLineBreak(input: string, start: number): number {
  const nl = input.indexOf("\n", start);
  const cr = input.indexOf("\r", start);
  return minPositive(nl, cr) === -1 ? input.length : minPositive(nl, cr);
}

function indexOfBefore(input: string, needle: string, start: number, end: number): number {
  const found = input.indexOf(needle, start);
  return found === -1 || found >= end ? -1 : found;
}

function anonymizeEncodedHomePaths(input: string): string {
  return input.replace(
    /%(?:2[Ff])(?:home|Users|root|(?:mnt%(?:2[Ff])[A-Za-z]%(?:2[Ff])Users))%(?:2[Ff])((?:[^%\s"'`]|%20)+)/gi,
    (match, user: string) => {
      if (user === "[REDACTED_USER]" || user.includes("REDACTED_USER")) return match;
      return match.replace(user, "[REDACTED_USER]");
    },
  );
}

function isPathBoundary(char: string | undefined): boolean {
  return char === undefined || /[\\/"'\s]/.test(char);
}

function minPositive(a: number, b: number): number {
  if (a === -1) return b;
  if (b === -1) return a;
  return Math.min(a, b);
}

