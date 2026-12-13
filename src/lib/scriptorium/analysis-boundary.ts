/**
 * Structural boundary between analysis and the final resampling engine.
 *
 * String search is not used: comments and the explanatory copy in plan.ts may
 * say "resample" without importing the engine. Numerical homographies, edge
 * sampling and coordinate transforms live in geometry.ts and are allowed.
 * Disposable preview rasters may call resampleMaster from the studio shell;
 * analysis, manual measurement and recovery entrypoints may not.
 */

import { posix } from "node:path";

export const RESAMPLE_MODULE = "src/lib/scriptorium/resample.ts";
export const FINAL_RESAMPLE_SYMBOLS = ["resampleMaster"] as const;

/** Modules whose job is measurement, not output resampling. */
export const ANALYSIS_ENTRYPOINTS = [
  "src/lib/scriptorium/plan.ts",
  "src/lib/scriptorium/detect.ts",
  "src/lib/scriptorium/auto-prepare.ts",
  "src/lib/scriptorium/calibrate.ts",
  "src/lib/scriptorium/cooperate.ts",
  "src/lib/scriptorium/boundaries.ts",
] as const;

export type BoundaryKind = "import" | "reexport" | "require" | "dynamic-import" | "invocation";

export type BoundaryEdge = {
  kind: BoundaryKind;
  from: string;
  specifier: string;
  resolved: string | null;
  line: number;
  symbols: string[];
};

export type BoundaryReport = {
  violations: BoundaryEdge[];
  reached: string[];
};

type LocalBinding = { local: string; imported: string };

type SpecifierRef = {
  kind: Exclude<BoundaryKind, "invocation">;
  specifier: string;
  line: number;
  typeOnly: boolean;
  symbols: string[];
  locals: LocalBinding[];
};

const FINAL = new Set<string>(FINAL_RESAMPLE_SYMBOLS);

export function resolveModuleSpecifier(fromFile: string, specifier: string): string | null {
  const spec = specifier.trim();
  let raw: string;
  if (spec.startsWith("@/")) raw = `src/${spec.slice(2)}`;
  else if (spec.startsWith(".")) raw = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  else return null;
  return posix.normalize(raw).replace(/^\.\//, "");
}

/** True when `name` appears as code, not inside a comment or string. */
export function identifierInCode(source: string, name: string): boolean {
  const code = blankStringsAndComments(source);
  return new RegExp(`\\b${escapeRegExp(name)}\\b`).test(code);
}

/** True when a function (or const function) with this name is declared in code. */
export function codeDefinesFunction(source: string, name: string): boolean {
  const code = blankStringsAndComments(source);
  const ident = escapeRegExp(name);
  return new RegExp(`\\bfunction\\s+${ident}\\b`).test(code) || new RegExp(`\\b(?:const|let|var)\\s+${ident}\\s*=`).test(code);
}

export function analyzeResamplerBoundary(options: {
  entrypoints: readonly string[];
  read: (path: string) => string | null;
  forbiddenModule?: string;
}): BoundaryReport {
  const forbidden = options.forbiddenModule ?? RESAMPLE_MODULE;
  const violations: BoundaryEdge[] = [];
  const reached: string[] = [];
  const seen = new Set<string>();
  const queue = [...options.entrypoints];

  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    reached.push(file);
    const text = options.read(file);
    if (text == null) continue;
    const refs = parseModuleRefs(text);
    for (const ref of refs) {
      if (ref.typeOnly || !ref.specifier) continue;
      const resolved = resolveModuleSpecifier(file, ref.specifier);
      if (resolved && resolved !== forbidden && isLocalSource(resolved) && !seen.has(resolved)) queue.push(resolved);
      if (resolved !== forbidden) continue;
      violations.push({
        kind: ref.kind,
        from: file,
        specifier: ref.specifier,
        resolved,
        line: ref.line,
        symbols: ref.symbols,
      });
      for (const call of invocationsOf(text, ref.locals)) {
        violations.push({
          kind: "invocation",
          from: file,
          specifier: ref.specifier,
          resolved,
          line: call.line,
          symbols: [call.symbol],
        });
      }
    }
  }

  return { violations, reached };
}

function isLocalSource(resolved: string): boolean {
  return resolved.startsWith("src/") && /\.(ts|tsx|mjs|js|mts|cts)$/.test(resolved);
}

function invocationsOf(source: string, locals: LocalBinding[]): Array<{ line: number; symbol: string }> {
  const interesting = locals.filter(
    (binding) => binding.imported === "*" || FINAL.has(binding.imported) || (binding.imported === "default" && FINAL.has(binding.local)),
  );
  if (!interesting.length) return [];
  const code = blankStringsAndComments(source);
  const found: Array<{ line: number; symbol: string }> = [];
  for (const binding of interesting) {
    if (binding.imported === "*") {
      const re = new RegExp(`\\b${escapeRegExp(binding.local)}\\s*\\.\\s*(${[...FINAL].map(escapeRegExp).join("|")})\\s*\\(`, "g");
      for (const match of code.matchAll(re)) {
        found.push({ line: lineOfIndex(code, match.index ?? 0), symbol: match[1] ?? "resampleMaster" });
      }
    } else {
      const symbol = binding.imported === "default" ? binding.local : binding.imported;
      const re = new RegExp(`\\b${escapeRegExp(binding.local)}\\s*\\(`, "g");
      for (const match of code.matchAll(re)) {
        found.push({ line: lineOfIndex(code, match.index ?? 0), symbol });
      }
    }
  }
  return found;
}

function lineOfIndex(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === "\n") line++;
  return line;
}

class Scan {
  i = 0;
  line = 1;
  source: string;

  constructor(source: string) {
    this.source = source;
  }

  char(): string {
    return this.source[this.i] ?? "";
  }

  peek(): string {
    return this.source[this.i + 1] ?? "";
  }

  bump(): void {
    if (this.char() === "\n") this.line++;
    this.i++;
  }

  startsIdent(): boolean {
    return /[A-Za-z_$]/.test(this.char());
  }

  identChar(): boolean {
    return /[A-Za-z0-9_$]/.test(this.char());
  }

  readIdent(): string {
    const start = this.i;
    if (!this.startsIdent()) return "";
    this.bump();
    while (this.identChar()) this.bump();
    return this.source.slice(start, this.i);
  }

  skipSpaceAndComments(): void {
    for (;;) {
      if (this.char() === " " || this.char() === "\t" || this.char() === "\n" || this.char() === "\r" || this.char() === "\f") {
        this.bump();
        continue;
      }
      if (this.char() === "/" && this.peek() === "/") {
        while (this.char() && this.char() !== "\n") this.bump();
        continue;
      }
      if (this.char() === "/" && this.peek() === "*") {
        this.bump();
        this.bump();
        while (this.char() && !(this.char() === "*" && this.peek() === "/")) this.bump();
        if (this.char() === "*") {
          this.bump();
          this.bump();
        }
        continue;
      }
      break;
    }
  }
}

function parseModuleRefs(source: string): SpecifierRef[] {
  const scan = new Scan(source);
  const refs: SpecifierRef[] = [];
  const stack: Array<"code" | "template"> = ["code"];

  const pushRef = (ref: SpecifierRef | null) => {
    if (ref?.specifier) refs.push(ref);
  };

  while (scan.i < source.length) {
    const frame = stack[stack.length - 1];
    if (frame === "template") {
      if (scan.char() === "\\") {
        scan.bump();
        scan.bump();
        continue;
      }
      if (scan.char() === "`") {
        scan.bump();
        stack.pop();
        continue;
      }
      if (scan.char() === "$" && scan.peek() === "{") {
        scan.bump();
        scan.bump();
        stack.push("code");
        continue;
      }
      scan.bump();
      continue;
    }

    if (scan.char() === "/" && scan.peek() === "/") {
      while (scan.char() && scan.char() !== "\n") scan.bump();
      continue;
    }
    if (scan.char() === "/" && scan.peek() === "*") {
      scan.bump();
      scan.bump();
      while (scan.char() && !(scan.char() === "*" && scan.peek() === "/")) scan.bump();
      if (scan.char() === "*") {
        scan.bump();
        scan.bump();
      }
      continue;
    }
    if (scan.char() === "'" || scan.char() === '"') {
      const quote = scan.char();
      scan.bump();
      while (scan.char() && scan.char() !== quote) {
        if (scan.char() === "\\") scan.bump();
        scan.bump();
      }
      if (scan.char() === quote) scan.bump();
      continue;
    }
    if (scan.char() === "`") {
      scan.bump();
      stack.push("template");
      continue;
    }
    if (scan.char() === "}" && stack.length > 1) {
      scan.bump();
      stack.pop();
      continue;
    }
    if (scan.startsIdent()) {
      const word = scan.readIdent();
      if (word === "import" && scan.char() !== ".") pushRef(scan.char() === "(" ? parseDynamic(scan) : parseImportDecl(scan));
      else if (word === "export") pushRef(parseExportFrom(scan));
      else if (word === "require" && scan.char() === "(") pushRef(parseRequire(scan));
      continue;
    }
    scan.bump();
  }
  return refs;
}

function parseImportDecl(scan: Scan): SpecifierRef | null {
  const line = scan.line;
  scan.skipSpaceAndComments();
  if (scan.char() === "'" || scan.char() === '"' || scan.char() === "`") {
    const specifier = readSimpleString(scan);
    return specifier ? { kind: "import", specifier, line, typeOnly: false, symbols: ["*"], locals: [] } : null;
  }

  let statementTypeOnly = false;
  if (consumeTypeKeyword(scan)) statementTypeOnly = true;

  const locals: LocalBinding[] = [];
  scan.skipSpaceAndComments();
  if (scan.startsIdent()) {
    const word = scan.readIdent();
    if (!statementTypeOnly) locals.push({ local: word, imported: "default" });
    scan.skipSpaceAndComments();
    if (scan.char() === ",") scan.bump();
  }
  scan.skipSpaceAndComments();
  if (scan.char() === "*") {
    scan.bump();
    scan.skipSpaceAndComments();
    if (scan.readIdent() !== "as") return null;
    scan.skipSpaceAndComments();
    const local = scan.readIdent();
    if (!local) return null;
    if (!statementTypeOnly) locals.push({ local, imported: "*" });
  } else if (scan.char() === "{") {
    const named = readNamed(scan);
    if (!named) return null;
    if (!statementTypeOnly) locals.push(...named.locals);
    if (named.valueCount === 0 && named.typeCount > 0 && locals.length === 0) statementTypeOnly = true;
  }
  scan.skipSpaceAndComments();
  if (scan.readIdent() !== "from") return null;
  const specifier = readSimpleString(scan);
  if (!specifier) return null;
  const runtime = statementTypeOnly ? [] : locals;
  return {
    kind: "import",
    specifier,
    line,
    typeOnly: runtime.length === 0 && statementTypeOnly,
    symbols: runtime.map((binding) => binding.imported),
    locals: runtime,
  };
}

/** `import type …` is type-only. `import type from "mod"` keeps `type` as a value binding. */
function consumeTypeKeyword(scan: Scan): boolean {
  if (!scan.startsIdent()) return false;
  const mark = scan.i;
  const markLine = scan.line;
  if (scan.readIdent() !== "type") {
    scan.i = mark;
    scan.line = markLine;
    return false;
  }
  scan.skipSpaceAndComments();
  if (scan.char() !== "{" && scan.char() !== "*" && !scan.startsIdent()) {
    scan.i = mark;
    scan.line = markLine;
    return false;
  }
  if (scan.startsIdent()) {
    const look = scan.i;
    const lookLine = scan.line;
    const nextWord = scan.readIdent();
    scan.i = look;
    scan.line = lookLine;
    if (nextWord === "from") {
      scan.i = mark;
      scan.line = markLine;
      return false;
    }
  }
  return true;
}

function parseExportFrom(scan: Scan): SpecifierRef | null {
  const line = scan.line;
  scan.skipSpaceAndComments();
  let statementTypeOnly = false;
  if (scan.startsIdent()) {
    const word = scan.readIdent();
    if (word !== "type") return null;
    statementTypeOnly = true;
    scan.skipSpaceAndComments();
  }
  if (scan.char() === "*") {
    scan.bump();
    scan.skipSpaceAndComments();
    const locals: LocalBinding[] = [{ local: "*", imported: "*" }];
    if (scan.startsIdent()) {
      const mark = scan.i;
      const markLine = scan.line;
      const word = scan.readIdent();
      if (word === "as") {
        scan.skipSpaceAndComments();
        const local = scan.readIdent();
        if (local) locals[0] = { local, imported: "*" };
      } else {
        scan.i = mark;
        scan.line = markLine;
      }
    }
    scan.skipSpaceAndComments();
    if (scan.readIdent() !== "from") return null;
    const specifier = readSimpleString(scan);
    if (!specifier) return null;
    return { kind: "reexport", specifier, line, typeOnly: statementTypeOnly, symbols: ["*"], locals: statementTypeOnly ? [] : locals };
  }
  if (scan.char() !== "{") return null;
  const named = readNamed(scan);
  if (!named) return null;
  scan.skipSpaceAndComments();
  if (scan.readIdent() !== "from") return null;
  const specifier = readSimpleString(scan);
  if (!specifier) return null;
  const typeOnly = statementTypeOnly || named.valueCount === 0;
  return {
    kind: "reexport",
    specifier,
    line,
    typeOnly,
    symbols: named.locals.map((binding) => binding.imported),
    locals: typeOnly ? [] : named.locals,
  };
}

function parseDynamic(scan: Scan): SpecifierRef | null {
  const line = scan.line;
  if (scan.char() !== "(") return null;
  scan.bump();
  const specifier = readSimpleString(scan);
  if (!specifier) return null;
  return { kind: "dynamic-import", specifier, line, typeOnly: false, symbols: ["*"], locals: [{ local: "*", imported: "*" }] };
}

function parseRequire(scan: Scan): SpecifierRef | null {
  const line = scan.line;
  if (scan.char() !== "(") return null;
  scan.bump();
  const specifier = readSimpleString(scan);
  if (!specifier) return null;
  return { kind: "require", specifier, line, typeOnly: false, symbols: ["*"], locals: [{ local: "*", imported: "*" }] };
}

function readNamed(scan: Scan): { locals: LocalBinding[]; valueCount: number; typeCount: number } | null {
  if (scan.char() !== "{") return null;
  scan.bump();
  const locals: LocalBinding[] = [];
  let valueCount = 0;
  let typeCount = 0;
  while (scan.char() && scan.char() !== "}") {
    scan.skipSpaceAndComments();
    if (scan.char() === "}") break;
    if (!scan.startsIdent()) return null;
    let word = scan.readIdent();
    let typeOnly = false;
    if (word === "type") {
      scan.skipSpaceAndComments();
      if (scan.startsIdent()) {
        const ahead = scan.readIdent();
        if (ahead !== "as") {
          typeOnly = true;
          word = ahead;
        } else {
          word = "type";
          scan.skipSpaceAndComments();
          const alias = scan.readIdent();
          locals.push({ local: alias || "type", imported: "type" });
          valueCount++;
          scan.skipSpaceAndComments();
          if (scan.char() === ",") scan.bump();
          continue;
        }
      }
    }
    scan.skipSpaceAndComments();
    let local = word;
    if (scan.startsIdent()) {
      const asWord = scan.readIdent();
      if (asWord !== "as") return null;
      scan.skipSpaceAndComments();
      local = scan.readIdent();
      if (!local) return null;
    }
    if (!typeOnly) {
      locals.push({ local, imported: word });
      valueCount++;
    } else typeCount++;
    scan.skipSpaceAndComments();
    if (scan.char() === ",") scan.bump();
  }
  if (scan.char() === "}") scan.bump();
  return { locals, valueCount, typeCount };
}

function readSimpleString(scan: Scan): string | null {
  scan.skipSpaceAndComments();
  const quote = scan.char();
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  scan.bump();
  let out = "";
  while (scan.char()) {
    if (scan.char() === "\\") {
      scan.bump();
      const escaped = scan.char();
      if (!escaped) return null;
      out += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
      scan.bump();
      continue;
    }
    if (quote === "`" && scan.char() === "$" && scan.peek() === "{") return null;
    if (scan.char() === quote) {
      scan.bump();
      return out;
    }
    out += scan.char();
    scan.bump();
  }
  return null;
}

function blankStringsAndComments(source: string): string {
  const chars = source.split("");
  const scan = new Scan(source);
  const stack: Array<"code" | "template"> = ["code"];
  const blankFrom = (start: number) => {
    for (let k = start; k < scan.i && k < chars.length; k++) if (chars[k] !== "\n") chars[k] = " ";
  };
  while (scan.i < source.length) {
    const frame = stack[stack.length - 1];
    const start = scan.i;
    if (frame === "template") {
      if (scan.char() === "\\") {
        scan.bump();
        scan.bump();
        blankFrom(start);
        continue;
      }
      if (scan.char() === "`") {
        scan.bump();
        stack.pop();
        blankFrom(start);
        continue;
      }
      if (scan.char() === "$" && scan.peek() === "{") {
        scan.bump();
        scan.bump();
        blankFrom(start);
        stack.push("code");
        continue;
      }
      scan.bump();
      blankFrom(start);
      continue;
    }
    if (scan.char() === "/" && scan.peek() === "/") {
      while (scan.char() && scan.char() !== "\n") scan.bump();
      blankFrom(start);
      continue;
    }
    if (scan.char() === "/" && scan.peek() === "*") {
      scan.bump();
      scan.bump();
      while (scan.char() && !(scan.char() === "*" && scan.peek() === "/")) scan.bump();
      if (scan.char() === "*") {
        scan.bump();
        scan.bump();
      }
      blankFrom(start);
      continue;
    }
    if (scan.char() === "'" || scan.char() === '"') {
      const quote = scan.char();
      scan.bump();
      while (scan.char() && scan.char() !== quote) {
        if (scan.char() === "\\") scan.bump();
        scan.bump();
      }
      if (scan.char() === quote) scan.bump();
      blankFrom(start);
      continue;
    }
    if (scan.char() === "`") {
      scan.bump();
      blankFrom(start);
      stack.push("template");
      continue;
    }
    if (scan.char() === "}" && stack.length > 1) {
      scan.bump();
      stack.pop();
      continue;
    }
    scan.bump();
  }
  return chars.join("");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
