import { useState } from "react";
import type { ModelSelection } from "../lib/selection";

const NO_SELECTIONS: Array<ModelSelection> = [];

/** The parts the user has marked on a compiled model. They fit no other, so a new mesh drops them. */
export function useSelections(stl: ArrayBuffer | null) {
  const [marked, setMarked] = useState({ on: stl, selections: NO_SELECTIONS });
  const selections = marked.on === stl ? marked.selections : NO_SELECTIONS;

  /** Adds a part under the lowest free number. */
  function add(selection: Omit<ModelSelection, "id">) {
    const used = new Set(selections.map(({ id }) => id));
    let next = 1;
    while (used.has(next)) next++;
    setMarked({ on: stl, selections: [...selections, { ...selection, id: next }] });
  }

  function remove(id: number) {
    setMarked({ on: stl, selections: selections.filter((selection) => selection.id !== id) });
  }

  function clear() {
    setMarked({ on: null, selections: NO_SELECTIONS });
  }

  return { selections, add, remove, clear };
}
