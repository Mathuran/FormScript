import { formatLength } from "../hooks/useMeasure";
import { subtract } from "../lib/measure/vec";
import type { Measurement, ModelFeatures, Target } from "../lib/measure";
import type { Vec3 } from "../lib/selection";
import type { Picked } from "../lib/viewport-measure";

/** More hole buttons than this would cover the model. */
const MAX_HOLES = 6;

const formatPoint = (point: Vec3) => point.map(formatLength).join(", ");

/** A face in the plane of two axes shows as a length and a width. Others only have an area. */
function faceSize(min: Vec3, max: Vec3) {
  const sides = subtract(max, min).filter((side) => side > 0.001);
  return sides.length === 2 ? `${sides.map(formatLength).join(" × ")} mm` : null;
}

function describeTarget(target: Target): { title: string; details: Array<string> } {
  switch (target.kind) {
    case "point":
      return { title: "Corner", details: [`At ${formatPoint(target.point)}`] };
    case "face": {
      const size = faceSize(target.min, target.max);
      return {
        title: size ? `Face ${size}` : "Flat face",
        details: [`Area ${formatLength(target.area)} mm²`],
      };
    }
    case "hole":
      return {
        title: `Hole Ø ${formatLength(target.diameter)} mm`,
        details: [
          `${formatLength(target.length)} mm deep, ${target.through ? "through" : "blind"}${target.stepped ? ", narrows to a smaller hole" : ""}`,
        ],
      };
    case "post":
      return {
        title: `Cylinder Ø ${formatLength(target.diameter)} mm`,
        details: [`${formatLength(target.length)} mm long`],
      };
    case "arc":
      return {
        title: `Radius ${formatLength(target.diameter / 2)} mm`,
        details: [
          `${formatLength(target.angle)}° ${target.concave ? "inside" : "outside"} curve, ${formatLength(target.length)} mm long`,
        ],
      };
  }
}

function describeBetween(
  { distance, description, from, to, angle, edgeToEdge }: Measurement,
  areBothRound: boolean,
) {
  const details: Array<string> = [];
  if (distance === null) {
    const degrees = angle === undefined ? "" : `${formatLength(angle)}°`;
    return { title: `Angle ${degrees}`, details: ["Not parallel, so there is no one distance"] };
  }
  details.push(description.charAt(0).toUpperCase() + description.slice(1));
  if (edgeToEdge !== undefined) {
    details.push(
      `${formatLength(edgeToEdge)} mm ${areBothRound ? "edge to edge" : "from the edge"}`,
    );
  }
  if (angle !== undefined) details.push(`${formatLength(angle)}° apart`);
  const offset = subtract(to, from).map(Math.abs);
  if (offset.filter((part) => part > 0.005).length > 1) {
    const [x = 0, y = 0, z = 0] = offset;
    details.push(`X ${formatLength(x)}, Y ${formatLength(y)}, Z ${formatLength(z)}`);
  }
  return { title: `${formatLength(distance)} mm`, details };
}

interface MeasurePanelProps {
  /** Null when the model is too detailed to read, undefined while it is being read. */
  features: ModelFeatures | null | undefined;
  picks: ReadonlyArray<Picked>;
  between: Measurement | null;
  onPick: (picked: Picked) => void;
}

/** What the Measure tool has read, and buttons for the holes, which work without a mouse. */
export function MeasurePanel({ features, picks, between, onPick }: MeasurePanelProps) {
  if (features === null) {
    return (
      <p className="viewport-panel measure-panel">This model is too detailed to measure here.</p>
    );
  }
  if (!features) return null;
  const [first] = picks;
  const reading = between
    ? describeBetween(
        between,
        picks.every(({ target }) => target.kind !== "face"),
      )
    : first
      ? describeTarget(first.target)
      : null;
  return (
    <div className="viewport-panel measure-panel">
      <div role="status">
        {reading && (
          <>
            <p className="font-mono text-base font-semibold">{reading.title}</p>
            {reading.details.map((detail) => (
              <p key={detail}>{detail}</p>
            ))}
          </>
        )}
        {!between && (
          <p className={`text-muted ${first ? "max-sm:hidden" : ""}`}>
            {first
              ? "Click something else for the distance to it."
              : "Click a hole, a face or a corner."}
          </p>
        )}
      </div>
      {features.holes.length > 0 && (
        <ul aria-label="Holes" className="flex flex-wrap gap-1 max-sm:hidden">
          {features.holes.slice(0, MAX_HOLES).map((hole) => (
            <li key={hole.id}>
              <button
                type="button"
                className="btn btn-tool font-mono"
                aria-pressed={picks.some(
                  ({ target }) => target.kind === "hole" && target.id === hole.id,
                )}
                onClick={() => onPick({ target: hole, point: hole.end })}
              >
                {hole.id} Ø {formatLength(hole.diameter)}
              </button>
            </li>
          ))}
          {features.holes.length > MAX_HOLES && (
            <li className="text-muted self-center">and {features.holes.length - MAX_HOLES} more</li>
          )}
        </ul>
      )}
    </div>
  );
}
