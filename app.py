from __future__ import annotations

import json
import math
import threading
import webbrowser
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from shapely import constrained_delaunay_triangles, set_precision
from shapely.affinity import scale, translate
from shapely.geometry import LineString, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import polygonize, unary_union

ROOT = Path(__file__).resolve().parent
GRID = 0.00001
MAX_BODY_BYTES = 20_000_000


def polys(geometry):
    """Return every Polygon contained in a Shapely geometry."""
    if geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    if hasattr(geometry, "geoms"):
        return [poly for child in geometry.geoms for poly in polys(child)]
    return []


def clean(geometry):
    return set_precision(geometry, GRID)


def winding(ring, x, y):
    """Signed winding number of point (x, y) around a closed ring."""
    value = 0
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        if ay <= y < by and (bx - ax) * (y - ay) - (x - ax) * (by - ay) > 0:
            value += 1
        elif by <= y < ay and (bx - ax) * (y - ay) - (x - ax) * (by - ay) < 0:
            value -= 1
    return value


def normalise_rings(shapes):
    """Collect clean rings from the SVG payload."""
    result = []
    for shape in shapes:
        rings = []
        for raw_ring in shape.get("rings", []):
            ring = [(round(float(x), 5), round(float(y), 5)) for x, y in raw_ring]
            if len(ring) > 1 and ring[0] == ring[-1]:
                ring.pop()
            if len(set(ring)) >= 3:
                rings.append(ring)
        if rings:
            result.append({"rings": rings, "rule": shape.get("rule", "nonzero")})
    return result


def source(shapes, hole_mode="svg"):
    """Build the 2D letter outline while preserving or filling SVG counters.

    svg:      honor fill-rule=nonzero/evenodd independently per SVG shape.
    evenodd:  infer holes from nested contours, regardless of their direction
              or whether the contours were exported as separate SVG paths.
    fill:     fill every closed contour; no internal counters are subtracted.
    """
    shapes = normalise_rings(shapes)
    if not shapes:
        raise ValueError("No se encontraron contornos cerrados en el SVG.")

    out = []

    if hole_mode == "evenodd":
        # Treat fully nested rings as counters. Overlapping, non-contained
        # contours remain additive, so separate overlapping letter pieces
        # do not accidentally cancel each other.
        ring_geometries = []
        for shape in shapes:
            for ring in shape["rings"]:
                geom = Polygon(ring)
                if not geom.is_valid:
                    geom = geom.buffer(0)
                if not geom.is_empty and geom.area > GRID:
                    ring_geometries.append(geom)

        depths = []
        for index, geom in enumerate(ring_geometries):
            depth = 0
            for other_index, other in enumerate(ring_geometries):
                if index == other_index or other.area <= geom.area + GRID:
                    continue
                # Strict containment only; mere overlap is not a hole.
                if other.contains(geom):
                    depth += 1
            depths.append(depth)

        if ring_geometries:
            max_depth = max(depths, default=0)
            filled = unary_union([geom for geom, depth in zip(ring_geometries, depths) if depth == 0])
            for depth in range(1, max_depth + 1):
                level = [geom for geom, ring_depth in zip(ring_geometries, depths) if ring_depth == depth]
                if not level:
                    continue
                level_geometry = unary_union(level)
                if depth % 2:
                    filled = filled.difference(level_geometry)
                else:
                    filled = filled.union(level_geometry)
            out.extend(polys(filled))

    elif hole_mode == "fill":
        # Polygonize every contour and union all enclosed faces. This closes
        # counters even if the SVG's compound path uses opposite directions.
        for shape in shapes:
            lines = [LineString(ring + [ring[0]]) for ring in shape["rings"]]
            out.extend(polygonize(unary_union(lines)))

    else:
        # Native SVG fill-rule handling.
        for shape in shapes:
            rings = shape["rings"]
            lines = [LineString(ring + [ring[0]]) for ring in rings]
            for face in polygonize(unary_union(lines)):
                point = face.representative_point()
                values = [winding(ring, point.x, point.y) for ring in rings]
                if shape.get("rule") == "evenodd":
                    include = sum(abs(value) for value in values) % 2 == 1
                else:
                    include = sum(values) != 0
                if include:
                    out.append(face)

    if not out:
        raise ValueError("No se encontraron contornos rellenos con área. Revisa los trazados del SVG.")
    return clean(unary_union(out))


class Mesh:
    def __init__(self):
        self.vertices = []
        self.faces = []
        self.index = {}

    def vertex(self, point, z):
        key = tuple(round(float(value), 5) for value in (*point, z))
        if key not in self.index:
            self.index[key] = len(self.vertices)
            self.vertices.append(key)
        return self.index[key]

    def face(self, a, b, c):
        if len({a, b, c}) == 3:
            self.faces.append((a, b, c))

    def flat(self, geometry, z, up=True):
        for polygon in polys(geometry):
            triangles = constrained_delaunay_triangles(polygon)
            for triangle in triangles.geoms:
                points = list(orient(triangle, sign=1 if up else -1).exterior.coords)[:3]
                self.face(*(self.vertex(point, z) for point in points))

    def sides(self, geometry, z0, z1, reverse=False):
        for polygon in polys(geometry):
            polygon = orient(polygon, 1)
            for ring in [polygon.exterior, *polygon.interiors]:
                coordinates = list(ring.coords)
                for a, b in zip(coordinates, coordinates[1:]):
                    i = self.vertex(a, z0)
                    j = self.vertex(b, z0)
                    k = self.vertex(b, z1)
                    l = self.vertex(a, z1)
                    if reverse:
                        self.face(i, k, j)
                        self.face(i, l, k)
                    else:
                        self.face(i, j, k)
                        self.face(i, k, l)

    def check(self):
        edges = Counter()
        directed = Counter()
        volume = 0.0
        degenerate = 0

        for a, b, c in self.faces:
            for i, j in ((a, b), (b, c), (c, a)):
                edges[tuple(sorted((i, j)))] += 1
                directed[(i, j)] += 1

            p, q, r = [self.vertices[index] for index in (a, b, c)]
            u = [q[index] - p[index] for index in range(3)]
            v = [r[index] - p[index] for index in range(3)]
            cross = (
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            )
            if sum(value * value for value in cross) < 1e-20:
                degenerate += 1
            volume += sum(p[index] * cross[index] for index in range(3)) / 6

        bad_edges = sum(
            count != 2 or directed[(i, j)] != 1 or directed[(j, i)] != 1
            for (i, j), count in edges.items()
        )

        # Each vertex's incident faces must form one connected manifold fan.
        links = [[] for _ in self.vertices]
        for a, b, c in self.faces:
            links[a].append((b, c))
            links[b].append((c, a))
            links[c].append((a, b))

        non_manifold = 0
        for link in links:
            if not link:
                continue
            adjacency = {}
            for a, b in link:
                adjacency.setdefault(a, set()).add(b)
                adjacency.setdefault(b, set()).add(a)
            pending = [next(iter(adjacency))]
            seen = set()
            while pending:
                node = pending.pop()
                if node not in seen:
                    seen.add(node)
                    pending.extend(adjacency[node] - seen)
            if len(seen) != len(adjacency) or any(len(items) != 2 for items in adjacency.values()):
                non_manifold += 1

        valid = not bad_edges and not degenerate and not non_manifold and volume > 0
        return {
            "valid": bool(valid),
            "badEdges": int(bad_edges),
            "badVertices": int(non_manifold),
            "degenerate": int(degenerate),
            "volume": round(volume, 2),
            "triangles": len(self.faces),
        }

    def data(self):
        return {"vertices": self.vertices, "faces": self.faces, "check": self.check()}


def generate(data):
    params = data.get("params", {})
    warnings = []
    hole_mode = params.get("holeMode", "evenodd")
    if hole_mode not in {"svg", "evenodd", "fill"}:
        raise ValueError("Modo de huecos no válido.")

    geometry = source(data.get("shapes", []), hole_mode)

    def number(key, minimum, maximum):
        try:
            value = float(params[key])
        except (KeyError, TypeError, ValueError):
            raise ValueError(f"Falta un valor numérico válido para {key}.")
        if not math.isfinite(value) or not minimum <= value <= maximum:
            raise ValueError(f"{key}: valor fuera de rango ({minimum} a {maximum}).")
        return value

    x, y, max_x, max_y = geometry.bounds
    original_width = max_x - x
    original_height = max_y - y
    if original_width <= 0 or original_height <= 0:
        raise ValueError("El SVG no tiene dimensiones válidas.")

    target_width = number("width", 0.1, 5000)
    target_height = number("height", 0.1, 5000)
    geometry = clean(
        scale(
            translate(geometry, -x, -y),
            target_width / original_width,
            target_height / original_height,
            origin=(0, 0),
        )
    )

    total_height = number("depth", 0.1, 500)
    base = number("base", 0.05, 499)
    wall = number("wall", 0.05, 100)
    ledge = number("ledge", 0.01, 100)
    recess = number("recess", 0.05, 499)
    offset = number("offset", -100, 100)
    plate_thickness = number("plate", 0.05, 100)
    clearance = number("clearance", 0, 20)

    if total_height - recess <= base:
        raise ValueError("La altura total debe superar la suma del fondo y la profundidad del escalón.")
    if wall + ledge <= 0:
        raise ValueError("El grosor de pared y el ancho de apoyo no son válidos.")
    if plate_thickness > recess:
        warnings.append("La placa sobresale por encima del borde; reduce su grosor o aumenta la profundidad del escalón.")

    join_style = {"round": 1, "miter": 2, "bevel": 3}.get(params.get("join"), 1)

    def buffer(geometry_to_buffer, distance):
        if not distance:
            return geometry_to_buffer
        return clean(geometry_to_buffer.buffer(distance, quad_segs=16, join_style=join_style, mitre_limit=4))

    reference_mode = params.get("referenceMode", "body")
    if reference_mode not in {"body", "plate"}:
        raise ValueError("Referencia dimensional no válida.")
    reference = buffer(geometry, offset)
    if reference.is_empty:
        raise ValueError("El offset elimina la figura. Reduce el offset negativo.")

    if reference_mode == "plate":
        # Never derive this plate by shrinking the enlarged body again.
        # Preserve the selected SVG contour, including interior counters.
        plate_outline = reference
        cavity = buffer(plate_outline, clearance)
        outer = buffer(cavity, wall)
    else:
        outer = reference
        cavity = buffer(outer, -wall)
        plate_outline = buffer(cavity, -clearance)
    lower_cavity = buffer(cavity, -ledge)
    if cavity.is_empty or lower_cavity.is_empty:
        raise ValueError("No queda cavidad. Reduce pared/apoyo u offset negativo, o aumenta el tamaño de la letra.")
    if not outer.covers(cavity) or not cavity.covers(lower_cavity):
        raise ValueError("Offsets inválidos. Prueba esquinas redondeadas o reduce los espesores.")

    if not plate_outline.is_empty and not cavity.covers(plate_outline):
        raise ValueError("La placa no cabe en la cavidad calculada. Prueba esquinas redondeadas.")

    def topology(g):
        return (len(polys(g)), sum(len(p.interiors) for p in polys(g)))

    if topology(reference) != topology(geometry):
        warnings.append("El offset manual cambia las piezas o los huecos del SVG.")
    if reference_mode == "plate" and (topology(cavity) != topology(reference) or topology(outer) != topology(reference)):
        warnings.append("La expansión de la carcasa cambia las piezas o los huecos interiores. Reduce pared/holgura si necesitas conservarlos en la estructura.")
    if reference_mode == "body" and topology(plate_outline) != topology(reference):
        warnings.append("La reducción de la placa cambia las piezas o los huecos interiores.")
    if len(polys(lower_cavity)) != len(polys(cavity)):
        warnings.append("La cavidad inferior se divide o pierde zonas estrechas. Revisa el espacio para los LED.")
    for outer_piece in polys(outer):
        if outer_piece.intersection(lower_cavity).area < GRID:
            warnings.append("Al menos una pieza queda maciza, sin cavidad LED.")

    if clearance >= ledge:
        warnings.append("La holgura iguala o supera el ancho del apoyo: la placa podría no sostenerse.")

    support_z = total_height - recess
    body_mesh = Mesh()
    body_mesh.flat(outer, 0, False)
    body_mesh.sides(outer, 0, total_height)
    body_mesh.flat(outer.difference(cavity), total_height)
    body_mesh.sides(cavity, support_z, total_height, True)
    body_mesh.flat(cavity.difference(lower_cavity), support_z)
    body_mesh.sides(lower_cavity, base, support_z, True)
    body_mesh.flat(lower_cavity, base)

    plate_mesh = Mesh()
    installed_plate_mesh = Mesh()
    if plate_outline.is_empty:
        warnings.append("No se puede generar la placa con esa holgura.")
    else:
        for mesh, bottom in ((plate_mesh, 0), (installed_plate_mesh, support_z)):
            mesh.flat(plate_outline, bottom, False)
            mesh.flat(plate_outline, bottom + plate_thickness)
            mesh.sides(plate_outline, bottom, bottom + plate_thickness)
        if len(polys(plate_outline)) != len(polys(cavity)):
            warnings.append("La holgura divide o elimina partes de la placa.")
        if plate_outline.intersection(lower_cavity).area >= plate_outline.area - GRID:
            warnings.append("La placa no tiene superficie de apoyo suficiente.")

    body = body_mesh.data()
    plate = plate_mesh.data()
    installed = installed_plate_mesh.data()

    if not body["check"]["valid"]:
        warnings.append("La malla del cuerpo no supera la comprobación topológica. Exportación bloqueada.")
    if not plate["check"]["valid"]:
        warnings.append("La malla de la placa no es exportable.")

    outer_polygons = polys(outer)
    hole_count = sum(len(polygon.interiors) for polygon in outer_polygons)
    if hole_mode == "evenodd":
        warnings.append("Huecos forzados: los contornos completamente anidados se interpretan como perforaciones. Si una pieza interior debe ser sólida, usa ‘Respetar SVG’ o ‘Rellenar huecos’.")
    elif hole_mode == "fill":
        warnings.append("Modo ‘Rellenar huecos’: los contornos interiores se han convertido en material sólido.")

    def size_xy(outline):
        if outline.is_empty:
            return None
        min_x, min_y, max_x, max_y = outline.bounds
        return [round(max_x - min_x, 3), round(max_y - min_y, 3)]

    return {
        "body": body,
        "plate": plate,
        "installed": installed,
        "warnings": warnings,
        "size": [*size_xy(outer), total_height],
        "plateSize": [*size_xy(plate_outline), plate_thickness] if not plate_outline.is_empty else None,
        "referenceSize": size_xy(reference),
        "referenceMode": reference_mode,
        "plateHoles": topology(plate_outline)[1],
        "cavities": len(polys(lower_cavity)),
        "pieces": len(outer_polygons),
        "holes": int(hole_count),
        "support": round(support_z, 3),
        "svgSize": [round(original_width, 4), round(original_height, 4)],
    }


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        route = self.path.split("?", 1)[0]
        if route == "/health":
            body = json.dumps({"ok": True, "engine": "Shapely", "version": "3.1"}).encode("utf-8")
            self._send(200, body, "application/json; charset=utf-8")
            return

        allowed = {"/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/style.css": "style.css"}
        if route not in allowed:
            self.send_error(404)
            return
        file_path = ROOT / allowed[route]
        body = file_path.read_bytes()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
        }[file_path.suffix]
        self._send(200, body, content_type)

    def do_POST(self):
        if self.path != "/generate":
            self._send(404, b'{"error":"Ruta no encontrada."}', "application/json; charset=utf-8")
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0:
                raise ValueError("La solicitud llegó vacía.")
            if content_length > MAX_BODY_BYTES:
                raise ValueError("El SVG es demasiado complejo. Reduce los nodos o aumenta la tolerancia.")
            payload = json.loads(self.rfile.read(content_length))
            result = generate(payload)
            status = 200
        except Exception as error:  # return a JSON error instead of an empty response
            result = {"error": str(error)}
            status = 400
        body = json.dumps(result, separators=(",", ":")).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def log_message(self, fmt, *args):
        # Keep the local launcher terminal quiet; errors still reach the browser.
        return


if __name__ == "__main__":
    import os

    port = int(os.environ.get("PORT", 10000))

    server = ThreadingHTTPServer(
        ("0.0.0.0", port),
        Handler
    )

    server.daemon_threads = True

    print(f"LetraLED Studio iniciado en puerto {port}", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()