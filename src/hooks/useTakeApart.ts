import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Vec3 } from "../lib/selection";
import type { Section, ShownPart } from "../lib/take-apart";

export interface ModelBounds {
  min: Vec3;
  max: Vec3;
}

/** What `useTakeApart` needs from the viewport. */
export interface TakeApartView {
  arrange: (amount: number, hidden: ReadonlySet<string>) => void;
  setSection: (section: Section | null) => void;
  selectPart: (name: string | null) => void;
  setPickingParts: (onPick: ((name: string | null) => void) | null) => void;
}

const NONE_HIDDEN: ReadonlySet<string> = new Set();
const FIRST_SECTION: Section = { axis: "y", depth: 0.5, flipped: false };

/**
 * Hiding, selecting, exploding and cutting the parts on screen. Parts are remembered by name, so
 * a slider that rebuilds the model keeps the view. Call it after the effects that create the
 * viewport and give it `model` and `parts`.
 */
export function useTakeApart(
  viewRef: RefObject<TakeApartView | null>,
  model: ArrayBuffer | null,
  parts: ReadonlyArray<ShownPart>,
  onSelect: ((part: ShownPart | null) => void) | undefined,
  /** The part to start with, such as one selected before the view went full screen. */
  firstSelected: string | null,
) {
  const [isListOpen, setListOpen] = useState(false);
  const [hidden, setHidden] = useState(NONE_HIDDEN);
  const [explode, setExplode] = useState(0);
  const [section, setSection] = useState<Section | null>(null);
  /** The last cut, to bring back when the tool is opened again. */
  const [lastSection, setLastSection] = useState(FIRST_SECTION);
  const [selectedName, setSelectedName] = useState(firstSelected);

  const canExplode = parts.length > 1;
  const selected = useMemo(
    () => (canExplode ? (parts.find(({ name }) => name === selectedName) ?? null) : null),
    [canExplode, parts, selectedName],
  );

  useEffect(() => {
    viewRef.current?.arrange(explode, hidden);
  }, [explode, hidden, model, parts, viewRef]);

  useEffect(() => {
    viewRef.current?.setSection(section);
  }, [section, model, parts, viewRef]);

  useEffect(() => {
    viewRef.current?.selectPart(selected?.name ?? null);
  }, [selected, model, parts, viewRef]);

  function select(name: string | null) {
    if (name === (selected?.name ?? null)) return;
    setSelectedName(name);
    onSelect?.(parts.find((part) => part.name === name) ?? null);
  }

  // The viewport keeps one listener, which always calls the newest select.
  const latestSelect = useRef(select);
  latestSelect.current = select;
  useEffect(() => {
    const view = viewRef.current;
    if (!canExplode || !view) return;
    view.setPickingParts((name) => latestSelect.current(name));
    return () => view.setPickingParts(null);
  }, [canExplode, viewRef]);

  return {
    canExplode,
    isListOpen,
    setListOpen,
    hidden,
    setHidden,
    explode,
    setExplode,
    selected,
    select,
    section,
    setSection(next: Section) {
      setSection(next);
      setLastSection(next);
    },
    toggleSection() {
      setSection(section ? null : lastSection);
    },
  };
}
