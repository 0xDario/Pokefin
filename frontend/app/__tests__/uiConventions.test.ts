/** @jest-environment node */
import fs from "node:fs";
import path from "node:path";
import { PROMO_RELATIONSHIP_LABEL } from "../content/disclosures";

// Static guard for review findings F091 (tokens), F097 (promo) and F103 (copy),
// plus the Track 2 source-name, cadence and disclosure-label rules.
const APP = path.resolve(__dirname, "..");

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") collect(full, out);
    } else if (/\.(tsx|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const SOURCES = collect(APP).map((file) => ({
  file: path.relative(APP, file).split(path.sep).join("/"),
  text: fs.readFileSync(file, "utf8"),
}));

function violations(re: RegExp, allow: string[] = []): string[] {
  return SOURCES.filter((s) => !allow.includes(s.file)).flatMap((s) =>
    [...s.text.matchAll(re)].map((m) => `${s.file}: ${m[0]}`)
  );
}

describe("design tokens (F091)", () => {
  it("uses slate neutrals, never gray", () => {
    expect(
      violations(/\b(?:[a-z-]+:)*(?:text|bg|border|ring|divide|from|to|placeholder)-gray-\d{2,3}\b/g)
    ).toEqual([]);
  });

  it("routes brand blue through --pf-pokeblue", () => {
    expect(
      violations(/\b(?:[a-z-]+:)*(?:text|bg|border|ring)-blue-(?:400|500|600|700)\b/g, [
        "components/PriceChart.tsx", // tooltip on slate-900 needs lighter blue
        "components/ProductPrices/shared/ExpansionTypeBadge.tsx", // categorical palette
      ])
    ).toEqual([]);
  });

  it("colours returns with --pf-gain / --pf-loss, not green-600 / red-600", () => {
    expect(violations(/\btext-(?:green|red)-600\b/g)).toEqual([]);
  });
});

describe("Windows contrast themes", () => {
  it("never removes a focus outline for them: outline-hidden, not outline-none", () => {
    expect(violations(/\boutline-none\b/g)).toEqual([]);
  });

  it("hides the outline only of what has the focus: these themes draw outline-hidden", () => {
    expect(violations(/(?<!focus:|focus-visible:)\boutline-hidden\b/g)).toEqual([]);
  });
});

describe("user-facing copy (F103)", () => {
  it("never uses native alert() or confirm()", () => {
    expect(violations(/\b(?:window\.)?(?:alert|confirm)\(/g)).toEqual([]);
  });

  it("spells the brand Pokéfin", () => {
    // Lookbehind skips URLs such as github.com/0xDario/Pokefin (privacy contact link).
    expect(violations(/(?<![/\w])Pokefin\b/g)).toEqual([]);
  });

  it("writes an ellipsis as one character", () => {
    // A letter before the dots: spread syntax never has one.
    expect(violations(/[A-Za-z]\.\.\.(?=["'`<])/g)).toEqual([]);
  });

  it("does not show infrastructure names in error copy", () => {
    expect(violations(/Supabase (?:connection|analytics function migration)/g)).toEqual([]);
  });
});

describe("source name and cadence in .tsx copy (Track 2)", () => {
  // .tsx only: .ts code comments may still name the scraper's source the old
  // way until WP24 sweeps them. \b skips identifiers such as TCGPlayerLink.
  const TSX = SOURCES.filter((s) => s.file.endsWith(".tsx")).map((s) => s.file);
  const NOT_TSX = SOURCES.map((s) => s.file).filter((f) => !TSX.includes(f));

  it('spells the source "TCGplayer"', () => {
    expect(violations(/\bTCGPlayer\b/g, NOT_TSX)).toEqual([]);
  });

  it("never claims live or real-time prices (prices update daily)", () => {
    expect(violations(/\blive prices?\b|\breal[- ]?time\b/gi, NOT_TSX)).toEqual([]);
  });
});

describe("CardRinkTCG promo (F097)", () => {
  const PROMO = "components/CardRinkPromo.tsx";

  it("is rendered only by route files, at most once each", () => {
    const users = SOURCES.filter((s) => s.file !== PROMO && /<CardRinkPromo\b/.test(s.text));
    expect(users.length).toBeGreaterThan(0);
    for (const s of users) {
      expect(s.file).toMatch(/(^|\/)page\.tsx$/);
      expect(s.text.match(/<CardRinkPromo\b/g)).toHaveLength(1);
    }
  });

  it("is an aside with no footer element and no browser storage", () => {
    const promo = SOURCES.find((s) => s.file === PROMO)!.text;
    expect(promo).toMatch(/<aside\b/);
    expect(promo).not.toMatch(/<footer\b/);
    expect(promo).not.toMatch(/sessionStorage|localStorage/);
  });

  it("takes its label from content/disclosures.ts and shows no ball glyph", () => {
    const promo = SOURCES.find((s) => s.file === PROMO)!.text;
    expect(promo).toMatch(/aria-label=\{PROMO_RELATIONSHIP_LABEL\}/);
    expect(promo).not.toMatch(/"Partner store"|>\s*Partner store\s*</);
    expect(promo).not.toMatch(/PokeballGlyph|<svg\b/);
  });

  it("uses one of the research section 7.2 labels", () => {
    expect([
      "Partner store",
      "From the team behind Pokéfin",
      "Sponsored",
      "A shop we like",
    ]).toContain(PROMO_RELATIONSHIP_LABEL);
  });
});
