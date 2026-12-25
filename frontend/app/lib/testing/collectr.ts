/** Collectr CSV files for tests. */
export const COLLECTR_HEADER =
  "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes";

type Fields = {
  portfolio?: string; category?: string; set?: string; name?: string; number?: string; rarity?: string;
  variance?: string; grade?: string; cost?: string; quantity?: string; price?: string; date?: string; notes?: string;
};

const quoted = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function collectrLine({
  portfolio = "Sealed Product", category = "Pokemon", set = "Destined Rivals", name = "Destined Rivals Booster Box ",
  number = "", rarity = "", variance = "Normal", grade = "Ungraded", cost = "352.0680", quantity = "10",
  price = "538.64", date = "2025-06-08", notes = "; ; ; ;",
}: Fields = {}): string {
  return [
    portfolio, category, set, name, number, rarity, variance, grade, "Near Mint", cost, quantity, price, "0", "false", date, notes,
  ].map(quoted).join(",");
}

export const collectrCsv = (...rows: Fields[]) => [COLLECTR_HEADER, ...rows.map(collectrLine)].join("\n");
