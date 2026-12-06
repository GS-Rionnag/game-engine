
export const OUT_OF_WORLD = [

  "Red Knight",












  "Haigha",
];

/** Sentence openers and other common words that are capitalised without being names. */
export const COMMON = new Set(
  (
    "a an the i we you he she it they me him her us them this that these those there here now then " +
    "oh ah well why what who whom whose where when how which and but or so if as at in on of to for " +
    "from with without by not no yes do did does is are was were be been have has had will would " +
    "shall should can could may might must ask tell look come go let off my your our his their its " +
    "someone somebody nobody nothing something everyone everybody everything anyone anything perhaps " +
    "maybe indeed quite very one two three all any some many much more most never always ever once " +

    "another other such than though although because since while until unless whether either neither " +
    "both few little big old new first last next again after before about above below between into " +
    "through over under up down out away back take give make see say said think know want need find " +
    "keep leave put bring call try turn stop wait listen remember forget believe imagine suppose " +
    "majesty court highness lordship ladyship sir madam miss mister mr mrs dr"
  ).split(" "),
);

const WORD = "[A-Z][a-z]+(?:['’][a-z]+)?";
export const PHRASE = new RegExp(
  String.raw`\b${WORD}(?:(?:[ -]|\s(?:of|the|de|la)\s)${WORD})*`,
  "g",
);
const TITLE_SMALL = new Set([
  "a",
  "an",
  "the",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "and",
  "or",
  "but",
  "with",
  "by",
  "from",
  "is",
  "as",
]);

export const plain = (s: string) => s.toLowerCase().replace(/’/g, "'");

export const stem = (s: string) =>
  plain(s)
    .replace(/'s\b/g, "")
    .replace(/s'(?=\s|$)/g, "s")
    .replace(/^(the|a|an) /, "")
    .trim();
export const wordsOf = (s: string) =>
  plain(s)
    .replace(/'s\b/g, "")
    .match(/[a-z]+/g) ?? [];

export const sentenceInitial = (text: string, at: number) => {
  const before = text.slice(0, at).replace(/[\s"'“‘([]+$/, "");
  return before === "" || /[.!?…:;—–]$/.test(before);
};

export const isTitleCase = (title: string) =>
  (title.match(/[A-Za-z][A-Za-z'’]*/g) ?? []).every(
    (w) => TITLE_SMALL.has(w.toLowerCase()) || /^[A-Z]/.test(w),
  );
