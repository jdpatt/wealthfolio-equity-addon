import { afterEach, describe, expect, it } from "vitest";
import { displayCurrency, fmtCurrency, fmtDate, fmtMonth, fmtMonthShort, fmtPrice, setFormat, validCurrency } from "../src/format";

afterEach(() => setFormat(null, null));

describe("format", () => {
  it("defaults to en-US and USD", () => {
    expect([fmtCurrency(1234.5), fmtPrice(12.3456), fmtDate("2027-03-15"), fmtMonth("2027-03"), fmtMonthShort("2027-01")]).toEqual([
      "$1,234.50",
      "12.3456",
      "Mar 15, 2027",
      "March 2027",
      "Jan 27",
    ]);
    expect(displayCurrency()).toBe("USD");
  });
  it("follows the locale and currency it is given", () => {
    setFormat("de-DE", "eur");
    expect(displayCurrency()).toBe("EUR");
    expect(fmtCurrency(1234.5)).toBe("1.234,50 €");
    expect(fmtPrice(12.5)).toBe("12,50");
    expect(fmtDate("2027-03-15")).toBe("15. März 2027");
    expect(fmtMonth("2027-03")).toBe("März 2027");
  });
  it("falls back on an unusable locale or currency, and leaves non-dates as they are", () => {
    setFormat("not a locale!", "EURO");
    expect([displayCurrency(), fmtCurrency(1)]).toEqual(["USD", "$1.00"]);
    expect(fmtDate("soon")).toBe("soon");
    expect(fmtCurrency(null)).toBe("n/a");
  });
  it("accepts only three-letter currency codes", () => {
    expect([validCurrency(" gbp "), validCurrency("US"), validCurrency(null)]).toEqual(["GBP", null, null]);
  });
});
