# Photoreal graphics preset

An optional look for the 3D replay. High is unchanged and stays the normal choice. Photoreal is fetched only when someone picks it under Help, Graphics quality, or opens the viewer with `?quality=photoreal`. Auto never picks it.

It changes drawing only. No Python file under `src/` changes, so paths, times, readings, RMSE, F1 and valve outputs are the same as before.

Built on `c5c93f29c73328c7a3c3b9d431bf4f96a4d5750b`.

## What it adds

| Part | File in `js/photoreal/` | What changes |
|---|---|---|
| Soil | `soil.js` | Scans at their measured size, clod relief with sun-traced shade, a dry colour per soil, a wetting curve that levels off, shade under tyres and body |
| Water | `soil.js`, `light.js` | Puddles mirror the plants, rover and sky. The mirror is drawn only when the ground is wet |
| Rover and plants | `surfaces.js` | Dust, mud, rain beads and a water film on V5. Smooth leaf edges, light from the soil, shade inside the canopy |
| Suspension | `suspension.js` | Each tyre follows its contact patch through a damped spring stepped at 120 Hz in simulated time |
| Paused picture | `light.js` | Averages 32 slightly shifted renders, which smooths edges and softens shadows |

`index.js` loads these parts, swaps them in and puts the originals back.

`soil.js` rewrites parts of the shader that `terrain.js` builds, so moisture, tracks, puddles and map overlays keep one definition. If `terrain.js` changes one of those parts, `tests/test_photoreal.py` fails and the viewer falls back to the last preset.

## Changes to shared files

| File | Change |
|---|---|
| `app.js` | Loads, runs and drops the preset, falls back on errors, and exposes `viewer.renderer` and `viewer.photoreal` to tests |
| `index.html` | The Photoreal choice, a short explanation and a line for the fallback reason |
| `js/render.js` | A `photoreal` entry, `setScale()` and `composer` |
| `js/rover.js` | `pose()` accepts tyre heights, and the rover says whether it weathers itself |
| `js/field.js` | Returns the ground mesh |

## Fallbacks

The last preset stays on screen while Photoreal loads. A missing map, a shader that does not compile, full graphics memory, fewer than 16 texture units or a lost graphics context all bring that preset back and say why. It also becomes the remembered choice, so a reload does not try Photoreal again. The survey, time, camera and map are kept.

While playing, the picture is drawn at 75% and then 55% size if frames take over 40 ms, and grows back once they take under 20 ms. Viewers up to 835 pixels wide, and devices that report 4 GB of memory or less, get 1024-pixel maps, fewer relief steps and 8 renders per paused picture.

## Limits and estimates

- **Soil colours are illustrative.** They follow the Munsell names of each soil order. Nobody has measured these fields.
- **Wetness is a visual model.** Darkening is exponential with a plateau, after [Lobell and Asner (2002)](https://acsess.onlinelibrary.wiley.com/doi/10.2136/sssaj2002.7220). The constants are tuned by eye. Display colour is no measure of water content.
- **Suspension, sinkage and dirt are visual estimates.** Tyre squash is not modelled. Measured force and rut depth are still needed.
- **The soil is recognised by its moisture limits.** `scene.json` does not name the soil. Adding the soil file's name to `scene_dict()` in `view3d.py` would be safer. An unknown pair of limits is drawn as the demo loam.
- **Water is mirrored at one level**, the low ground near the camera target, so far puddles are slightly off.
- **V1 to V3 rovers keep their own weathering.** In `rover.js`, `attachWeathering()` sets no `customProgramCacheKey`, so materials that differ only in its options can share one shader. This is an existing fault, left for the owner.

## Speed

Measured with `tests/photoreal/measure.mjs` on 1 January 2027.

Intel UHD Graphics (integrated, 13th Gen Core i5-13420H, 16 GB), headless Chrome 159, 1920 x 1080, pixel ratio 1, playing at 5x, local server.

| Survey | Preset | Ready (s) | Data read (MB) | Median frame (ms) | p95 (ms) | Picture scale | Textures |
|---|---|---|---|---|---|---|---|
| v5 | high | 14.0 | 17.7 | 150 | 217 | 1 | 34 |
| v5 | photoreal | 11.6 | 22.7 | 100 | 117 | 0.55 | 40 |
| monsoon | high | 5.6 | 18.0 | 151 | 217 | 1 | 39 |
| monsoon | photoreal | 6.0 | 22.9 | 101 | 117 | 0.55 | 46 |

**The 30 fps target at 1080p is not met on this laptop.** High does not meet it either. Photoreal is faster here only because it draws fewer pixels while playing. It has not been measured on a dedicated graphics card or a real phone. The first row includes a cold start of the browser.

By calculation, the Photoreal maps take about 106 MB of graphics memory with mipmaps, or 39 MB at 1024 pixels. The mirror and the paused picture come on top.

## Checks

Browser checks need Node.js 22 or later and Chrome or Edge. They use no packages. First save the surveys as `<folder>/v5/scene.json` (`rover_v5`, 60 stops, seed 37) and `<folder>/monsoon/scene.json` (`monsoon_shower`, 20 stops, seed 7), both `planned_survey`.

```powershell
node tests/photoreal/check.mjs <folder>
```

```powershell
node tests/photoreal/measure.mjs <folder>
```

```powershell
node tests/photoreal/capture.mjs <folder> <output folder>
```

`capture.mjs` also wants `kolar` (`india_kolar_tomato_v3`, 30 stops), `black` (`india_solapur_pomegranate_v3`), `drip` (`drip_irrigation`) and `hard` (`censored_hard_soil`), 20 stops each unless stated, seed 7.

Results on 1 January 2027, on the laptop above:

| Check | Result |
|---|---|
| `tests/photoreal/check.mjs` | 10 of 10 pass: no Photoreal request in High, ten switches with the place kept and no texture left behind, still restarts after a seek, missing map, Auto after Photoreal, start from Low on a wet field, no float filtering, 15 texture units, lost and restored context, small low-memory screen |
| `tests/test_photoreal.py` | 6 pass |
| Rest of the Python suite | 436 pass. Run before the last fixes to the viewer's JavaScript, which it does not execute |
| ruff, mypy (Windows and Linux), licence gate, `agrisim doctor` | Pass |
| Wheel | Holds every Photoreal file |
| Clean staged copy of the Space, Gradio 6.32.0 | Photoreal loads under the Space's security headers with no console error |
| Surveys drawn | V5 60 stops seed 37, Kolar 30 stops seed 7, monsoon, hard soil, drip and black soil |

The small-screen check is an emulation in desktop Chrome, not a phone.

## Matched pictures

Ten views were captured at 3840 x 2160 in High and Photoreal, with the same survey, time, camera, weather and exposure: `tyre`, `dry`, `probe`, `kolar`, `black`, `rain`, `after`, `drip`, `field` and `map`, each saved as `<view>-high.jpg` and `<view>-photoreal.jpg`. They are kept on the machine that made them and are not committed. In the `map` view, the overlay's hue moved by a median of 2.8 degrees (90th percentile 11.2) between the two presets.

## Soil scans

All from [Poly Haven](https://polyhaven.com/license), CC0 1.0, downloaded as 2K JPG on 31 December 2026. Every download matched the MD5 that Poly Haven publishes.

| Scan | Author | Real size | MD5 of diff, nor_gl, arm, disp |
|---|---|---|---|
| [Raked Dirt](https://polyhaven.com/a/raked_dirt) | Dimitrios Savva (photography), Dario Barresi (processing) | 2.0 m | `96216ff3b3660964dbe8f4e713c6b441`, `2d213e59267ed080e94d4d5c5de5fa3a`, `625efd695479545507da3bfd182b76d6`, `24e8541c28a7a29837885dd8eef4d5b4` |
| [Brown Mud](https://polyhaven.com/a/brown_mud) | Rob Tuytel | 1.3 m | `d0c4ee4434b871483e28ad9caecdc54c`, `8aae228fc929498090cd61613533828e`, `621cff0bbee0ec2f979a1237e3262020`, `26b697b6d04429978ce27171f27fdc15` |
| [Dirt Aerial 02](https://polyhaven.com/a/dirt_aerial_02) | Rob Tuytel | 20 m | `100d18e171bc3c4929a54bd1efe10755`, `bc6e87fda54e73ff8b9f15c56f4632b3`, `a0ccb340dbe0ea73ead2706a945c821b`, `2afd6edb1571184e0cc8358584d89d99` |

Packed maps in `src/agrisim/viewer3d/photoreal/soil/`:

| File | Pixels and channels | From | Size | SHA-256 |
|---|---|---|---|---|
| `raked_dirt_color.webp` | 2048, colour | raked_dirt, diff | 0.54 MB | `25bea6c8c84fa6d0b9a6d06983f11b3394e915efe464b6b6b67ebdbe736dccc8` |
| `raked_dirt_normal.webp` | 2048, OpenGL normal | raked_dirt, nor_gl | 1.86 MB | `c8c3f3d02308df7eff0ebca427918654ae30e91926c1988aab5d652a8a94baac` |
| `raked_dirt_arh.webp` | 1024, AO / roughness / height | raked_dirt, arm and disp | 0.21 MB | `9c2a6dff29b180e55084498f466930b83598aa8a6e2f94d93f9ea9b8b2242252` |
| `brown_mud_color.webp` | 2048, colour | brown_mud, diff | 0.77 MB | `bbb7a6c5298e14f7effb131e38d4f93cced72bff60035a02ef658b3cd6964b4a` |
| `brown_mud_normal.webp` | 2048, OpenGL normal | brown_mud, nor_gl | 1.05 MB | `75231e028028d954ca532474c87c1c2b61776ca0e0f98666bf15b4199755e127` |
| `brown_mud_arh.webp` | 1024, AO / roughness / height | brown_mud, arm and disp | 0.25 MB | `a5c58c7299a92063f8895ad02774844470284b68e6d3a0fe3a2d800c7d306572` |
| `dirt_aerial_02_macro.webp` | 1024, brightness / normal x / normal y | dirt_aerial_02, diff and nor_gl | 0.25 MB | `6cfb9bcde8673a038618478e6724735d08f53cf2e78897ec63e5596fc445232e` |

Straw and leaves are painted out of the colour maps so that they do not repeat along every row. Heights keep only clods under about 6 cm, because the larger shapes come from `terrain.js`.

Packing script, run with the 12 downloads named `<scan>_<map>.jpg` in one folder. The first argument is that folder and the second is the output folder. Needs NumPy, SciPy and Pillow.

```python
"""Pack the 2K Poly Haven JPGs in argv[1] into the viewer's Photoreal maps (argv[2])."""

import hashlib, sys
from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter
from PIL import Image, ImageFilter

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
rgb = lambda n: Image.open(src / f"{n}.jpg").convert("RGB")
grey = lambda n: Image.open(src / f"{n}.jpg").convert("L")


def relief(
    im, tile_m
):  # clods only: slow bumps would smear the picture, and terrain.js has its own
    wide = im.size[0] * 0.06 / tile_m  # 6 cm
    a = np.asarray(im, float)
    a = a - gaussian_filter(a, wide, mode="wrap")
    lo, hi = np.percentile(a, [1, 99])
    return Image.fromarray(np.clip((a - lo) / (hi - lo) * 255, 0, 255).astype("uint8"))


def clean(name):  # paint out scattered straw and leaves: they must not repeat along every row
    im = rgb(f"{name}_diff")
    a = np.asarray(im, float)
    low = np.asarray(im.resize((64, 64), Image.BOX).resize(im.size, Image.BICUBIC), float)
    lum = lambda v: v @ np.array([0.2126, 0.7152, 0.0722])
    chroma = np.abs((a - lum(a)[..., None]) - (low - lum(low)[..., None])).max(-1)
    mask = Image.fromarray(((chroma > 13) | (lum(a) - lum(low) > 48)).astype("uint8") * 255)
    m = (
        np.asarray(
            mask.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(2)), float
        )[..., None]
        / 255
    )
    grain = np.roll(lum(a) - lum(low), (311, 173), (0, 1)).clip(-20, 20)[..., None]
    print(name, "painted out", round(float(m.mean()) * 100, 2), "%")
    return Image.fromarray(np.clip(a * (1 - m) + (low + grain) * m, 0, 255).astype("uint8"))


for name, tile_m in (("raked_dirt", 2.0), ("brown_mud", 1.3)):
    clean(name).save(out / f"{name}_color.webp", quality=82, method=6)
    rgb(f"{name}_nor_gl").save(out / f"{name}_normal.webp", quality=86, method=6)
    ao, rough, _ = rgb(f"{name}_arm").split()
    arh = Image.merge("RGB", (ao, rough, relief(grey(f"{name}_disp"), tile_m)))
    arh.resize((1024, 1024), Image.LANCZOS).save(out / f"{name}_arh.webp", quality=88, method=6)
    m = np.asarray(Image.open(out / f"{name}_color.webp").convert("RGB"), float) / 255
    lin = np.where(m <= 0.04045, m / 12.92, ((m + 0.055) / 1.055) ** 2.4)
    print(name, "linear mean", lin.mean((0, 1)).round(4))
# Broad layer: R = luminance about its mean, G/B = OpenGL normal x/y.
d = np.asarray(rgb("dirt_aerial_02_diff"), float) @ [0.2126, 0.7152, 0.0722]
n = np.asarray(rgb("dirt_aerial_02_nor_gl"))
lum = np.clip(d / d.mean() * 128, 0, 255).astype("uint8")
Image.fromarray(np.dstack([lum, n[..., 0], n[..., 1]])).resize((1024, 1024), Image.LANCZOS).save(
    out / "dirt_aerial_02_macro.webp", quality=88, method=6
)
for p in sorted(out.glob("*.webp")):
    print(
        p.name,
        Image.open(p).size,
        p.stat().st_size,
        hashlib.sha256(p.read_bytes()).hexdigest()[:16],
    )
```
