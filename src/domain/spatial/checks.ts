import type { SimpleZoneShape, ZoneDefinition } from '@openv/contracts';
import { shapeBounds } from '@openv/shared';

function simpleProblems(shape: SimpleZoneShape): string[] {
  const problems: string[] = [];
  if (
    'minZ' in shape &&
    'maxZ' in shape &&
    shape.minZ !== undefined &&
    shape.maxZ !== undefined &&
    shape.minZ > shape.maxZ
  ) {
    problems.push(`${shape.type}: minZ is above maxZ`);
  }
  if (shape.type === 'poly') {
    let twiceArea = 0;
    for (let i = 0, j = shape.points.length - 1; i < shape.points.length; j = i++) {
      twiceArea += shape.points[j]!.x * shape.points[i]!.y - shape.points[i]!.x * shape.points[j]!.y;
    }
    if (Math.abs(twiceArea) < 1e-6) problems.push('poly: the points enclose no area');
  }
  return problems;
}

/** Checks the schema can't express: height ranges, degenerate polygons and an overall size cap. */
export function zoneProblems(zone: ZoneDefinition, maxSpan = 20_000): string[] {
  const parts = zone.shape.type === 'combo' ? zone.shape.parts : [zone.shape];
  const problems = parts.flatMap(simpleProblems);
  const b = shapeBounds(zone.shape);
  if (b.maxX - b.minX > maxSpan || b.maxY - b.minY > maxSpan)
    problems.push(`zone spans more than ${maxSpan} m`);
  return problems;
}
