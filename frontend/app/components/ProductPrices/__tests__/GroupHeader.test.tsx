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
  it("shows the stored release day in a zone behind UTC", () => {
    // The zone jest.config.js pins: UTC midnight on the 16th is still the 15th
    // here, which is what the header used to print ("Released 9/15/2026").
    expect(new Date("2026-09-16T00:00:00Z").getDate()).toBe(15);

    renderHeader("2026-09-16");

    expect(screen.getByText("Sep 16, 2026")).toBeInTheDocument();
  });

  it("says Unknown when the set has no release date", () => {
    renderHeader("");

    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
});
