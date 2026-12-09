import sys, re
from PIL import Image, ImageChops
import vtracer, os
os.makedirs("trace", exist_ok=True)
src = Image.open(sys.argv[1]).convert("RGB")
w, h = src.size
px = src.load()
ink = Image.new("L", src.size, 255); rust = Image.new("L", src.size, 255)
pi, pr = ink.load(), rust.load()
for y in range(h):
    for x in range(w):
        r, g, b = px[x, y]
        if r + g + b < 250: pi[x, y] = 0
        elif r > 120 and r - g > 60 and r - b > 60: pr[x, y] = 0
bbox = Image.eval(ImageChops.darker(ink, rust), lambda v: 255 - v).getbbox()
x0, y0, x1, y1 = bbox; side = max(x1 - x0, y1 - y0) * 1.12
cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
box = tuple(int(v) for v in (cx - side/2, cy - side/2, cx + side/2, cy + side/2))
paths = {}
for name, im in (("ink", ink), ("rust", rust)):
    im.crop(box).convert("RGB").save(f"trace/{name}.png")
    vtracer.convert_file(f"trace/{name}.png", f"trace/{name}.svg", vtracer.Config(clustering="binary", filter_speckle=24, corner_threshold=60, length_threshold=4.0, path_precision=1))
    svg = open(f"trace/{name}.svg").read()
    paths[name] = re.findall(r'<path[^>]*/>', svg)
n = box[2] - box[0]
def doc(ink_c, rust_c, bg=None):
    g = lambda ps, c: f'<g fill="{c}">' + "".join(re.sub(r' fill="[^"]*"', "", p) for p in ps) + "</g>"
    bgr = f'<rect width="{n}" height="{n}" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}">{bgr}{g(paths["rust"], rust_c)}{g(paths["ink"], ink_c)}</svg>\n'
open("mark-light.svg", "w").write(doc("#22211D", "#A8462C"))
open("mark-dark.svg", "w").write(doc("#F5F3EF", "#C5603F"))
open("mark-tile.svg", "w").write(doc("#22211D", "#A8462C", "#F5F3EF"))
print(box, {k: len(v) for k, v in paths.items()})
