// Reads what Chromium prints.

import { inflateSync } from "node:zlib";

/** What is painted on each page of a PDF that Chromium made, without spaces and arrows. */
export function pdfPages(pdf) {
  const objects = new Map();
  for (const [, id, dictionary, data] of pdf.toString("latin1").matchAll(/(\d+) 0 obj\n([\s\S]*?)(?:stream\n([\s\S]*?)\nendstream\s*)?endobj/g)) {
    const packed = data !== undefined && /\/Filter \/FlateDecode/.test(dictionary);
    objects.set(id, { dictionary, data: packed ? inflateSync(Buffer.from(data, "latin1")).toString("latin1") : data });
  }
  const target = ({ dictionary }, name) => objects.get(new RegExp(`/${name} (\\d+) 0 R`).exec(dictionary)?.[1]);
  /** The letter of each glyph of a font, by the glyph's code in hexadecimal. */
  const lettersOf = (font) => {
    const letters = new Map();
    for (const [, from, to, first] of target(font, "ToUnicode").data.matchAll(/<(\w+)> (?:<(\w+)> )?<(\w{4,})>/g)) {
      if (to === undefined) letters.set(from, Buffer.from(first, "hex").swap16().toString("utf16le"));
      else for (let i = 0; i <= parseInt(to, 16) - parseInt(from, 16); i += 1) {
        letters.set((parseInt(from, 16) + i).toString(16).toUpperCase().padStart(from.length, "0"), String.fromCharCode(parseInt(first, 16) + i));
      }
    }
    return letters;
  };
  return [...objects.values()].filter(({ dictionary }) => /\/Type \/Page\b/.test(dictionary)).map((page) => {
    let letters;
    let text = "";
    for (const [, font, glyphs] of target(page, "Contents").data.matchAll(/\/F(\d+) \S+ Tf|<(\w+)> Tj/g)) {
      if (font) letters = lettersOf(objects.get(font));
      else for (const glyph of glyphs.match(new RegExp(`.{${[...letters.keys()][0].length}}`, "g"))) text += letters.get(glyph) ?? "?";
    }
    return text.replace(/[\s\u25B2\u25BC\u2195]/g, "");
  });
}

/** The pages of `page` on Letter paper with a browser's usual margins. */
export async function letterPages(page, { landscape = false } = {}) {
  const margin = "0.4in";
  return pdfPages(
    await page.pdf({ format: "Letter", landscape, margin: { top: margin, right: margin, bottom: margin, left: margin } })
  );
}
