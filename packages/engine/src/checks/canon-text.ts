const plain = (s: string) => s.toLowerCase().replace(/’/g, "'");
/** "The Mayor's" -> "mayor" ; "Wardens" -> "wardens". Possessive and leading article removed. */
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
