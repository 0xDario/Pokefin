import { ImageResponse } from "next/og";

export const alt = "Pokéfin: Pokémon sealed product prices, returns and trends";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          background: "#f8fafc",
          color: "#0f172a",
        }}
      >
        <div style={{ display: "flex", fontSize: 30, letterSpacing: 6, color: "#dc2626" }}>
          POKÉFIN
        </div>
        <div style={{ display: "flex", marginTop: 24, fontSize: 72, lineHeight: 1.1 }}>
          Pokémon Sealed Product Prices
        </div>
        <div style={{ display: "flex", marginTop: 28, fontSize: 34, color: "#475569" }}>
          Market prices, returns and trends, updated daily from TCGplayer.
        </div>
      </div>
    ),
    size
  );
}
