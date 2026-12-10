import { afterEach, describe, expect, it } from "vitest";
import { displayCurrency, fmtCount, fmtCurrency, fmtCurrency0, fmtDate, fmtMoney, fmtMonthShort, fmtPct, fmtPrice, fmtShares, HIDDEN, setFormat, setHidden, validCurrency } from "../src/format";

afterEach(() => {
  setFormat(null, null);
  setHidden(false);
});

describe("hidden values (eye toggle)", () => {
  it("hides amounts, prices and share counts, missing ones too, but not dates, percentages or plain counts", () => {
    setHidden(true);
    expect([fmtCurrency(1234.5), fmtCurrency0(9), fmtMoney(1), fmtPrice(12.3), fmtShares(78), fmtCurrency(null)]).toEqual(Array(6).fill(HIDDEN));
    expect([fmtDate("2027-03-15"), fmtPct(15), fmtCount(1200)]).toEqual(["Mar 15, 2027", "15%", "1,200"]);
    setHidden(false);
    expect(fmtShares(78)).toBe("78");
  });
});

describe("format", () => {
  it("defaults to en-US and USD", () => {
    expect([fmtCurrency(1234.5), fmtPrice(12.3456), fmtDate("2027-03-15"), fmtMonthShort("2027-01")]).toEqual([
      "$1,234.50",
      "12.3456",
      "Mar 15, 2027",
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
