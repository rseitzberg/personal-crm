import { describe, expect, it } from "vitest";
import { formatGoogleDate, getGoogleRows } from "./googlePerson";

describe("formatGoogleDate", () => {
  it("shows full and partial dates without shifting the day", () => {
    expect(formatGoogleDate({ year: 1990, month: 2, day: 3 }, "en-US")).toBe(
      "February 3, 1990",
    );
    expect(formatGoogleDate({ month: 2, day: 29 }, "en-US")).toBe(
      "February 29",
    );
    expect(formatGoogleDate({ year: 1990 }, "en-US")).toBe("1990");
    expect(formatGoogleDate(undefined, "en-US")).toBe("");
  });
});

describe("getGoogleRows", () => {
  it("lists what the CRM has no field for", () => {
    const rows = getGoogleRows(
      {
        birthdays: [
          { date: { month: 5, day: 1 } },
          { date: { month: 5, day: 1 } },
        ],
        addresses: [{ type: "home", formattedValue: "1 Sample St" }],
        relations: [{ type: "spouse", person: "Bo" }],
        userDefined: [{ key: "Boat", value: "Blue" }],
        memberships: [
          { contactGroupMembership: { contactGroupResourceName: "g/1" } },
          { contactGroupMembership: { contactGroupResourceName: "g/system" } },
        ],
        names: [{ displayName: "Shown elsewhere" }],
      },
      { "g/1": "Sailing" },
      "en-US",
    );
    expect(rows).toEqual([
      { label: "Birthday", value: "May 1" },
      { label: "Home address", value: "1 Sample St" },
      { label: "Spouse", value: "Bo" },
      { label: "Boat", value: "Blue" },
      { label: "Labels", value: "Sailing" },
    ]);
  });

  it("only links web addresses", () => {
    const rows = getGoogleRows(
      { urls: [{ value: "javascript:alert(1)" }, { value: "https://a.test" }] },
      {},
      "en-US",
    );
    expect(rows.map(({ href }) => href)).toEqual([undefined, "https://a.test"]);
  });
});
