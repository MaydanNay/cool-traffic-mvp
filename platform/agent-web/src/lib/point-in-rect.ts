/** Попадает ли точка в прямоугольник, включая его границы. */
export function isPointInRect(
  point: { clientX: number; clientY: number },
  rect: { left: number; right: number; top: number; bottom: number }
): boolean {
  return (
    point.clientX >= rect.left &&
    point.clientX <= rect.right &&
    point.clientY >= rect.top &&
    point.clientY <= rect.bottom
  );
}
