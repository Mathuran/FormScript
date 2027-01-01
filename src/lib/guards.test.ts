import { describe, expect, it } from "vitest";
import { isStringRecord } from "./guards";
import { isViewName } from "./kernel";

describe("isStringRecord", () => {
  it("accepts objects whose values are all strings", () => {
    expect(isStringRecord({})).toBe(true);
    expect(isStringRecord({ "main.scad": "cube(1);" })).toBe(true);
  });

  it("refuses other values", () => {
    expect(isStringRecord({ "main.scad": null })).toBe(false);
    expect(isStringRecord(null)).toBe(false);
    expect(isStringRecord("text")).toBe(false);
  });
});

describe("isViewName", () => {
  it("accepts only the camera angles a render offers", () => {
    expect(isViewName("iso")).toBe(true);
    expect(isViewName("back")).toBe(false);
    expect(isViewName(undefined)).toBe(false);
  });
});
