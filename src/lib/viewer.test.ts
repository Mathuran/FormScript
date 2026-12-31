import { describe, expect, it } from "vitest";
import { isViewerModel, isWorkspaceModel, isWorkspaceSummary } from "./viewer";

const viewer = { id: "m1", title: "Box", version: 3, parameters: [] };
const open = { ...viewer, entryFile: "main.scad", files: { "main.scad": "" }, versions: [] };
const notRecords = [undefined, null, "text", 7, true, () => viewer];

describe("viewer guards", () => {
  it("accept what the server sends", () => {
    expect(isViewerModel(viewer)).toBe(true);
    expect(isWorkspaceModel(open)).toBe(true);
    expect(isWorkspaceSummary({ id: "m1", title: "Box" })).toBe(true);
  });

  it("reject values that are not objects", () => {
    for (const value of notRecords) {
      expect(isViewerModel(value)).toBe(false);
      expect(isWorkspaceModel(value)).toBe(false);
      expect(isWorkspaceSummary(value)).toBe(false);
    }
  });

  it("reject missing or mistyped fields", () => {
    expect(isViewerModel({ ...viewer, version: "3" })).toBe(false);
    expect(isWorkspaceModel(viewer)).toBe(false);
    expect(isWorkspaceModel({ ...open, files: null })).toBe(false);
    expect(isWorkspaceSummary({ id: "m1" })).toBe(false);
  });
});
