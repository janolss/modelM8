/** The text of a rich-text field as 2c8 stores it: HTML with named entities. */

// The named entities of Latin-1, in code order from U+00A0.
const LATIN1 = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn " +
  "sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave " +
  "Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN " +
  "szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml " +
  "yacute thorn yuml"
).split(" ");

const NAMED = new Map<string, string>(
  LATIN1.map((name, i) => [name, String.fromCodePoint(0xa0 + i)]),
);
for (const [name, char] of Object.entries({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  shy: "",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  hellip: "…",
  euro: "€",
  trade: "™",
  rarr: "→",
})) {
  NAMED.set(name, char);
}

export function htmlText(html: string): string {
  // Script, style, head and comments are never visible text; drop them with their content.
  let text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|head|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  text = text.replace(/<\/(p|div|li|tr|h\d)>|<br\s*\/?>/gi, "\n");
  // Until nothing changes, so that removing one tag cannot leave another behind.
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<[^>]+>/g, "");
  }
  return text
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+\d*);/g, (whole, body: string) => {
      if (body[0] !== "#") return NAMED.get(body) ?? whole;
      const code =
        body[1] === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\s]*/g, "\n")
    .trim();
}
