"""Create the Windows icon for लिपिAI using only Python's standard library."""

from pathlib import Path
import struct
import zlib


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "build" / "icon.ico"
PNG_OUTPUT = ROOT / "build" / "icon.png"
SIZE = 256
SCALE = 4
WORK_SIZE = SIZE * SCALE


def point_in_polygon(x, y, points):
    inside = False
    previous = points[-1]
    for current in points:
        x1, y1 = previous
        x2, y2 = current
        if (y1 > y) != (y2 > y):
            crossing_x = (x2 - x1) * (y - y1) / (y2 - y1) + x1
            if x < crossing_x:
                inside = not inside
        previous = current
    return inside


def paint_polygon(pixels, points, color):
    scaled = [(x * SCALE, y * SCALE) for x, y in points]
    min_x = max(0, min(x for x, _ in scaled))
    max_x = min(WORK_SIZE, max(x for x, _ in scaled))
    min_y = max(0, min(y for _, y in scaled))
    max_y = min(WORK_SIZE, max(y for _, y in scaled))
    for y in range(min_y, max_y):
        for x in range(min_x, max_x):
            if point_in_polygon(x + 0.5, y + 0.5, scaled):
                pixels[y * WORK_SIZE + x] = color


def paint_rect(pixels, x1, y1, x2, y2, color):
    for y in range(y1 * SCALE, y2 * SCALE):
        start = y * WORK_SIZE + x1 * SCALE
        pixels[start : start + (x2 - x1) * SCALE] = [color] * ((x2 - x1) * SCALE)


def main():
    pixels = [(0, 0, 0, 0)] * (WORK_SIZE * WORK_SIZE)
    radius = 40 * SCALE
    for y in range(WORK_SIZE):
        for x in range(WORK_SIZE):
            nearest_x = min(max(x, radius), WORK_SIZE - radius)
            nearest_y = min(max(y, radius), WORK_SIZE - radius)
            if (x - nearest_x) ** 2 + (y - nearest_y) ** 2 <= radius**2:
                blend = y / WORK_SIZE
                pixels[y * WORK_SIZE + x] = (
                    int(15 + 12 * blend),
                    int(34 + 28 * blend),
                    int(59 + 39 * blend),
                    255,
                )

    paint_polygon(pixels, [(48, 73), (122, 89), (122, 178), (48, 158)], (231, 241, 255, 255))
    paint_polygon(pixels, [(208, 73), (134, 89), (134, 178), (208, 158)], (204, 225, 255, 255))
    paint_rect(pixels, 123, 88, 133, 183, (78, 149, 255, 255))
    for y, right_edge in ((108, 106), (123, 109), (138, 112)):
        paint_rect(pixels, 62, y, right_edge, y + 3, (83, 139, 213, 255))
    for y, left_edge in ((108, 150), (123, 147), (138, 144)):
        paint_rect(pixels, left_edge, y, 194, y + 3, (62, 119, 194, 255))
    paint_polygon(pixels, [(48, 158), (122, 178), (122, 190), (48, 170)], (82, 146, 239, 255))
    paint_polygon(pixels, [(208, 158), (134, 178), (134, 190), (208, 170)], (55, 117, 213, 255))

    # Average each 4x4 block for clean antialiased edges.
    reduced = []
    for y in range(SIZE):
        for x in range(SIZE):
            samples = [
                pixels[(y * SCALE + dy) * WORK_SIZE + x * SCALE + dx]
                for dy in range(SCALE)
                for dx in range(SCALE)
            ]
            reduced.append(tuple(sum(sample[channel] for sample in samples) // (SCALE * SCALE) for channel in range(4)))

    scanlines = bytearray()
    for y in range(SIZE):
        scanlines.append(0)  # PNG filter: None
        for red, green, blue, alpha in reduced[y * SIZE : (y + 1) * SIZE]:
            scanlines.extend((red, green, blue, alpha))

    def png_chunk(kind, payload):
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    png = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
        + png_chunk(b"IDAT", zlib.compress(bytes(scanlines), 9))
        + png_chunk(b"IEND", b"")
    )
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    PNG_OUTPUT.write_bytes(png)
    OUTPUT.write_bytes(struct.pack("<HHH", 0, 1, 1) + struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png), 22) + png)
    print(f"Created {OUTPUT} and {PNG_OUTPUT}")


if __name__ == "__main__":
    main()
