import { AUTH_MESSAGES } from "../authErrors";
import {
  apiFailureMessage,
  BLOCKED_REQUEST_MESSAGE,
  NETWORK_ERROR_MESSAGE,
} from "../userMessages";

it.each([
  [401, AUTH_MESSAGES.sessionExpired],
  [403, BLOCKED_REQUEST_MESSAGE],
  [429, AUTH_MESSAGES.rateLimited],
  [404, "x"],
  [500, "x"],
])("maps status %i to fixed text", (status, message) => {
  expect(apiFailureMessage(status, "x")).toBe(message);
});

it("names the site in the network error", () => {
  expect(NETWORK_ERROR_MESSAGE).toContain("Pokéfin");
});
