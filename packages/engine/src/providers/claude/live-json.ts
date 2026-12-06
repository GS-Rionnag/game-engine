/**
 * Incremental, tolerant reader for the partial JSON the CLI streams as `input_json_delta`.
 * Feed it each `partial_json` chunk; it returns the growth of every STRING VALUE since the previous call,
 * tagged with the path of the value (`dialogue.nodes[2].text`). Keys, numbers, booleans and nulls never emit.
 *
 * - Chunks may end anywhere: mid-escape, mid-`\uXXXX`, mid-key, mid-literal.
 * - It never throws. A character that cannot continue the document is skipped and reading carries on.
 * - Work is O(n) in the input: each character is looked at once; a path is built once per string value.
 * - Text is provisional until the document completes (the CLI may reject the output and retry), so the owner
 *   calls `reset()` for each new attempt.
 * - A top-level string (empty path) is not reported.
 */

export interface FieldDelta {
  fieldPath: string;
  textDelta: string;
}

export interface LiveJson {
  /** Feeds the next chunk; returns the string growth it caused, in document order. */
  push(partial: string): FieldDelta[];
  /** Forgets everything; the next chunk starts a new document. */
  reset(): void;
}

// What the reader expects next.
const VALUE = 0; // a value
const KEY_OR_END = 1; // `"key"` or `}` just after `{`
const KEY = 2; // `"key"` after a comma
const COLON = 3; // `:` after a key
const AFTER = 4; // `,` or a closer after a value
const STRING = 5; // inside a string (key or value)
const LITERAL = 6; // inside a number / true / false / null
const DONE = 7; // the root value is complete

const IDENT = /^[A-Za-z_$][\w$]*$/;

const SIMPLE_ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

interface Frame {
  isArray: boolean;
  /** Current key (objects). */
  key: string;
  /** Current element index (arrays). */
  index: number;
}

function isHex(c: string): boolean {
  return (c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
}

function isSpace(c: string): boolean {
  return c === " " || c === "\n" || c === "\r" || c === "\t";
}

export function createLiveJson(): LiveJson {
  let state = VALUE;
  let stack: Frame[] = [];

  // string scanning
  let isKeyString = false;
  let keyBuf = "";
  let valuePath = "";
  let escaping = false;
  let unicodeLeft = 0; // hex digits still owed by a \uXXXX
  let unicodeAcc = "";

  const deltas: FieldDelta[] = [];
  let pending = ""; // decoded text of the current string value not yet emitted

  const pathOf = (): string => {
    let p = "";
    for (const f of stack) {
      if (f.isArray) p += `[${f.index}]`;
      else p += IDENT.test(f.key) ? (p === "" ? f.key : `.${f.key}`) : `[${JSON.stringify(f.key)}]`;
    }
    return p;
  };

  const flush = (): void => {
    if (pending !== "") {
      if (valuePath !== "") deltas.push({ fieldPath: valuePath, textDelta: pending });
      pending = "";
    }
  };

  /** A value just finished (or a closer was consumed). */
  const valueDone = (): void => {
    state = stack.length === 0 ? DONE : AFTER;
  };

  const startString = (asKey: boolean): void => {
    state = STRING;
    isKeyString = asKey;
    escaping = false;
    unicodeLeft = 0;
    if (asKey) keyBuf = "";
    else valuePath = pathOf();
  };

  const emit = (s: string): void => {
    if (isKeyString) keyBuf += s;
    else pending += s;
  };

  const top = (): Frame | undefined => stack[stack.length - 1];

  const step = (c: string): void => {
    switch (state) {
      case STRING: {
        if (unicodeLeft > 0) {
          if (!isHex(c)) {
            // Broken \u escape: drop it and treat this character as ordinary text.
            unicodeLeft = 0;
            unicodeAcc = "";
            if (c === '"') endString();
            else if (c === "\\") escaping = true;
            else emit(c);
            return;
          }
          unicodeAcc += c;
          unicodeLeft--;
          if (unicodeLeft === 0) {
            emit(String.fromCharCode(Number.parseInt(unicodeAcc, 16)));
            unicodeAcc = "";
          }
          return;
        }
        if (escaping) {
          escaping = false;
          if (c === "u") {
            unicodeLeft = 4;
            unicodeAcc = "";
            return;
          }
          const simple = SIMPLE_ESCAPES[c];
          if (simple !== undefined) emit(simple); // an unknown escape is dropped
          return;
        }
        if (c === "\\") escaping = true;
        else if (c === '"') endString();
        else emit(c);
        return;
      }
      case LITERAL:
        if (isSpace(c) || c === "," || c === "}" || c === "]") {
          valueDone();
          step(c);
        }
        return;
      case VALUE:
        if (isSpace(c)) return;
        if (c === "{") {
          stack.push({ isArray: false, key: "", index: 0 });
          state = KEY_OR_END;
        } else if (c === "[") {
          stack.push({ isArray: true, key: "", index: 0 });
          state = VALUE;
        } else if (c === '"') startString(false);
        else if (c === "]" && top()?.isArray === true && top()?.index === 0) {
          stack.pop(); // empty array
          valueDone();
        } else if (c === "-" || (c >= "0" && c <= "9") || c === "t" || c === "f" || c === "n") {
          state = LITERAL;
        }
        return;
      case KEY_OR_END:
        if (c === "}") {
          stack.pop();
          valueDone();
        } else if (c === '"') startString(true);
        return;
      case KEY:
        if (c === '"') startString(true);
        return;
      case COLON:
        if (c === ":") state = VALUE;
        return;
      case AFTER: {
        const f = top();
        if (f === undefined) return;
        if (c === ",") {
          if (f.isArray) {
            f.index++;
            state = VALUE;
          } else state = KEY;
        } else if (c === "}" && !f.isArray) {
          stack.pop();
          valueDone();
        } else if (c === "]" && f.isArray) {
          stack.pop();
          valueDone();
        }
        return;
      }
      default:
        return; // DONE: ignore trailing input
    }
  };

  function endString(): void {
    if (isKeyString) {
      const f = top();
      if (f !== undefined) f.key = keyBuf;
      keyBuf = "";
      state = COLON;
    } else {
      flush();
      valuePath = "";
      valueDone();
    }
  }

  return {
    push(partial: string): FieldDelta[] {
      for (let i = 0; i < partial.length; i++) step(partial.charAt(i));
      if (state === STRING) flush(); // text of a string that is still growing
      return deltas.splice(0, deltas.length);
    },
    reset(): void {
      state = VALUE;
      stack = [];
      isKeyString = false;
      keyBuf = "";
      valuePath = "";
      escaping = false;
      unicodeLeft = 0;
      unicodeAcc = "";
      pending = "";
      deltas.length = 0;
    },
  };
}
