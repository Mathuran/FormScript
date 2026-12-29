/** Small solids as binary STL, for tests. */

type Corner = readonly [x: number, y: number, z: number];
export type Facet = readonly [Corner, Corner, Corner];

export function toStl(facets: ReadonlyArray<Facet>): ArrayBuffer {
  const stl = new ArrayBuffer(84 + facets.length * 50);
  const view = new DataView(stl);
  view.setUint32(80, facets.length, true);
  facets.forEach((facet, index) => {
    facet.flat().forEach((value, offset) => {
      view.setFloat32(84 + index * 50 + 12 + offset * 4, value, true);
    });
  });
  return stl;
}

/** A closed prism: `profile`, counter-clockwise in X and Z, extruded from y = 0 to `depth`. */
export function prism(
  profile: ReadonlyArray<readonly [x: number, z: number]>,
  caps: ReadonlyArray<readonly [number, number, number]>,
  depth: number,
): Array<Facet> {
  const at = (index: number, y: number): Corner => {
    const [x, z] = profile[index % profile.length] ?? [0, 0];
    return [x, y, z];
  };
  const sides = profile.flatMap((_, index): Array<Facet> => {
    const [a, b] = [at(index, 0), at(index + 1, 0)];
    const [c, d] = [at(index + 1, depth), at(index, depth)];
    return [
      [a, c, b],
      [a, d, c],
    ];
  });
  // Counter-clockwise in X and Z faces -Y, so the far cap is wound the other way.
  const ends = caps.flatMap(([a, b, c]): Array<Facet> => [
    [at(a, 0), at(b, 0), at(c, 0)],
    [at(a, depth), at(c, depth), at(b, depth)],
  ]);
  return [...sides, ...ends];
}

export const box = (width: number, depth: number, height: number) =>
  prism(
    [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
    [
      [0, 1, 2],
      [0, 2, 3],
    ],
    depth,
  );
