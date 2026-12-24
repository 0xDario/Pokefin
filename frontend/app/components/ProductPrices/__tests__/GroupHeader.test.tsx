import { render, screen } from "@testing-library/react";
import GroupHeader from "../cards/GroupHeader";

function renderHeader(releaseDate: string) {
  return render(
    <GroupHeader
      setName="30th Celebration"
      setCode="30C"
      eraNumber="ME5.5"
      generation="Mega Evolution"
      releaseDate={releaseDate}
    />
  );
}

describe("GroupHeader release date", () => {
  it("shows the stored release day in every zone", () => {
    // West of UTC, where jest.config.js runs this by default, UTC midnight on
    // the 16th is still the 15th, which is what the header used to print
    // ("Released 9/15/2026"). CI runs this file again east of UTC. Make sure
    // the zone asked for is the one in effect.
    expect(process.env.TZ).toBeTruthy();
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(process.env.TZ);

    renderHeader("2026-09-16");

    expect(screen.getByText("Sep 16, 2026")).toBeInTheDocument();
  });

  it("says Unknown when the set has no release date", () => {
    renderHeader("");

    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
});
