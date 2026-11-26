import unittest
import math
import app
from test_geometry import PARAMS, square

class ReferenceTests(unittest.TestCase):
    def model(self, rings, mode, **extra):
        params = {**PARAMS, 'width': '200', 'height': '100', 'referenceMode': mode, **extra}
        result = app.generate({'shapes': [{'rings': rings}], 'params': params})
        for piece in ('body', 'plate', 'installed'):
            self.assertTrue(result[piece]['check']['valid'], (piece, result[piece]['check']))
        return result

    def test_rectangle_body(self):
        result = self.model([square(0,0,200,100)], 'body')
        self.assertEqual(result['size'], [200,100,30])
        self.assertEqual(result['plateSize'], [195.5,95.5,2])

    def test_rectangle_plate(self):
        result = self.model([square(0,0,200,100)], 'plate')
        self.assertEqual(result['plateSize'], [200,100,2])
        self.assertEqual(result['size'], [204.5,104.5,30])
        self.assertAlmostEqual(result['plate']['check']['volume'], 40000, places=2)

    def test_plate_exact_with_counter_and_three_join_styles(self):
        rings = [square(0,0,200,100), square(50,25,150,75)]
        for join in ['round', 'miter', 'bevel']:
            with self.subTest(join=join):
                result = self.model(rings,'plate',join=join)
                self.assertEqual(result['holes'],1)
                self.assertEqual(result['plateHoles'],1)
                self.assertEqual(result['plateSize'],[200,100,2])
                self.assertAlmostEqual(result['plate']['check']['volume'],30000,places=2)
                vertices = result['plate']['vertices']
                self.assertEqual(set((x,y) for x,y,z in vertices), set(rings[0]+rings[1]))

    def test_plate_offset(self):
        for offset in ('3','-3'):
            with self.subTest(offset=offset):
                result=self.model([square(0,0,200,100)], 'plate', offset=offset, join='miter')
                self.assertEqual(result['plateSize'][:2],[200+2*float(offset),100+2*float(offset)])

    def test_curved_o(self):
        outer=[(100+100*math.cos(i*math.tau/128),50+50*math.sin(i*math.tau/128)) for i in range(128)]
        inner=[(100+65*math.cos(i*math.tau/128),50+25*math.sin(i*math.tau/128)) for i in range(128)]
        result=self.model([outer,inner], 'plate')
        self.assertEqual(result['plateSize'][:2],[200,100])
        self.assertEqual(result['plateHoles'],1)
        self.assertEqual(result['holes'],1)

    def test_a_with_acute_corners(self):
        rings=[[(8,170),(66,10),(84,10),(142,170),(108,170),(95,132),(55,132),(42,170)],[(63,108),(75,65),(87,108)]]
        result=self.model(rings,'plate',width='134',height='160')
        self.assertEqual(result['plateSize'][:2],[134,160])
        self.assertEqual(result['holes'],1)
        self.assertEqual(result['plateHoles'],1)

    def test_zero_clearance(self):
        result=self.model([square(0,0,200,100)],'plate',clearance='0')
        self.assertEqual(result['plateSize'][:2],[200,100])
        self.assertEqual(result['size'][:2],[204,104])

    def test_small_hole_warns_on_expansion(self):
        result=self.model([square(0,0,200,100),square(98,48,102,52)],'plate')
        self.assertEqual(result['plateHoles'],1)
        self.assertEqual(result['holes'],0)
        self.assertTrue(any('expansión de la carcasa' in w for w in result['warnings']))

if __name__=='__main__':
    unittest.main()
