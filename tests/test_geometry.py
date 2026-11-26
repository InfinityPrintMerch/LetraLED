import math
import unittest

import app


PARAMS = {
    "width": "100",
    "height": "100",
    "offset": "0",
    "join": "round",
    "holeMode": "evenodd",
    "depth": "30",
    "base": "2",
    "wall": "2",
    "ledge": "1.5",
    "recess": "3",
    "plate": "2",
    "clearance": "0.25",
}


def square(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


class HoleModeTests(unittest.TestCase):
    def generate(self, shapes, mode="evenodd"):
        params = {**PARAMS, "holeMode": mode}
        return app.generate({"shapes": shapes, "params": params})

    def assert_meshes_valid(self, result):
        self.assertTrue(result["body"]["check"]["valid"])
        self.assertTrue(result["plate"]["check"]["valid"])

    def test_forced_hole_in_separate_same_direction_paths(self):
        shapes = [{"rings": [square(0, 0, 100, 100)]}, {"rings": [square(25, 25, 75, 75)]}]
        result = self.generate(shapes, "evenodd")
        self.assertEqual(result["holes"], 1)
        self.assert_meshes_valid(result)

    def test_forced_hole_in_compound_path(self):
        shapes = [{"rings": [square(0, 0, 100, 100), square(25, 25, 75, 75)], "rule": "nonzero"}]
        result = self.generate(shapes, "evenodd")
        self.assertEqual(result["holes"], 1)
        self.assert_meshes_valid(result)

    def test_native_nonzero_same_direction_is_filled(self):
        shapes = [{"rings": [square(0, 0, 100, 100), square(25, 25, 75, 75)], "rule": "nonzero"}]
        result = self.generate(shapes, "svg")
        self.assertEqual(result["holes"], 0)
        self.assert_meshes_valid(result)

    def test_fill_mode_closes_counters(self):
        shapes = [{"rings": [square(0, 0, 100, 100), square(25, 25, 75, 75)], "rule": "evenodd"}]
        result = self.generate(shapes, "fill")
        self.assertEqual(result["holes"], 0)
        self.assert_meshes_valid(result)

    def test_nested_island_is_added_back(self):
        shapes = [{"rings": [square(0, 0, 100, 100), square(20, 20, 80, 80), square(40, 40, 60, 60)]}]
        result = self.generate(shapes, "evenodd")
        self.assertEqual(result["holes"], 1)
        self.assertEqual(result["pieces"], 2)
        self.assert_meshes_valid(result)

    def test_o_like_separate_ellipses(self):
        outer = [(80 + 69 * math.cos(2 * math.pi * i / 100), 90 + 80 * math.sin(2 * math.pi * i / 100)) for i in range(100)]
        inner = [(80 + 36 * math.cos(2 * math.pi * i / 100), 90 + 53 * math.sin(2 * math.pi * i / 100)) for i in range(100)]
        shapes = [{"rings": [outer]}, {"rings": [inner]}]
        result = self.generate(shapes, "evenodd")
        self.assertEqual(result["holes"], 1)
        self.assert_meshes_valid(result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
