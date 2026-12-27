# Orbital

An interactive WebGL 2 Earth with thirteen ISS Expedition 72 camera studies. The first view shows the whole planet. The automatic tour cuts to each fitted view and then loops. The planet, atmosphere, glint and cloud shadows in these views are drawn by the same fragment shader. The last view, **Descent**, is a separate 26-second flight from 487 km to 8 m above the sea.

## Run

Use Python 3.9 or newer.

```sh
python3 serve.py --port 4178
```

Open port 4178 on the server in a browser with WebGL 2 and graphics acceleration. Only `app/` is served. No build step, API key or package manager is needed. All tour assets are bundled. A static server can also serve this directory.

The server listens on all IPv4 interfaces and has no authentication. Keep it on a trusted network. The browser makes optional requests for extra geographic tiles during close free exploration. If they fail, the bundled maps remain active. The demo runs entirely from the bundled assets.

Use `?demo=0` for a paused overview or `?frame=742575` to open a particular ISS frame. The demo observes reduced motion preferences. Append `?demo=1` to explicitly start playback.

Use `?view=descent` to open the flight, or `?view=descent&t=13` to pause it 13 seconds in.

Open **Adjust → Explore a city** for fourteen independent 420 km views. Direct links use the city key, such as `?city=rome`, `?city=new-york`, `?city=tokyo` or `?city=cape-town`. The complete list is in `app/places.js`. The camera centers each city with illustrative daylight and cloud cover. The initial maps are bundled, so the city menu also works offline. Starting the demo from a city returns to the whole Earth.

## Controls

| Input | Action |
|---|---|
| Drag | Rotate Earth under the pointer |
| Wheel, pinch, + or − | Zoom between the distant globe and a telephoto view up to approximately 1,200 mm |
| Shift-drag or secondary drag | Orbit and tilt around the point at screen center |
| Space, left or right arrow | Toggle playback or switch views |
| 0 or R | Return to the globe or restore the current camera |
| C | Reset to the fitted viewpoint and compare with the astronaut photo |
| D | Toggle the absolute RGB difference. Darker areas match more closely |
| S | Adjust the Sun, clouds, haze, ocean glint, exposure, tilt and roll |
| Descent: wheel, pinch, + or − | Travel forward or back along the flight |
| Descent: drag | Look around |
| H or F | Hide the interface or toggle full screen |
| Adjust → Save render | Export the simulation as a PNG without interface elements or reference imagery |

The settings panel shows the camera subpoint. The center of an oblique photograph can be hundreds of kilometers away. Turn off **Use frame cloud coverage** to see the global weather field at the same camera position. **Cloud shadows** affects the ground and atmospheric light shafts. Internal cloud shading remains visible.

## Rendering

- `app/camera.js` and `app/scenes.js` implement orbital orientation, lens projection, zoom and calibrated presets. Distances are in km on a sphere of radius 6,371 km. The world view uses an illustrative Sun direction.
- `app/planet.frag` intersects a camera ray with the surface and atmospheric shells. It integrates wavelength-dependent extinction, Rayleigh and aerosol scattering and an approximate ozone band. Near sunrise a forward-scattering term near the tangent point reproduces the warm horizon. The solid Earth clips the Sun along each ray. The halo fades with the visible fraction of the solar disk. There are no modeled window reflections, lens stars or flares.
- The water material uses a homogeneous statistical distribution of slopes, Fresnel reflection, masking and an absorption color. Reflective areas include inland water. There is no wave mesh. The land surface is textured with relief shading and has no displaced terrain.
- In low orbit the shader samples three-dimensional density and integrates light transmittance toward the Sun, both at the surface and through the atmosphere. Two independent flow fields bend cloud banks. A cellular field shapes the edges of rising columns. The shader rotates and filters these scales separately, accounting for the pixel footprint and the shrinking east-west distance between meridians. Local updrafts vary base height, cloud depth and upper outflow.
- Dragging, zooming and holding the camera still all use the same render path and resolution cap. The ray spacing changes continuously with the projected area of a pixel. Low cloud gets more samples than clear air. Between 980 and 4,000 km, radiance, transmission and shadows blend into a distant cloud shell. Very deep zoom and low sunlight can take longer to render, particularly on integrated and software graphics.
- `scripts/weather.py` derives scalar weather controls from ten NASA binary masks, local brightness structure and neighborhood statistics. Two more low-light views use contrast estimates. Namibia uses the global field. The control maps project from fixed camera coordinates onto the spherical layer, so camera movement leaves the weather in place. At the edge of the measured area a gradually widening neighborhood supplies moisture for new procedural clouds. The reference RGB images are only displayed in the comparison interface and filmstrip. The cloud fit is partly constrained by the same images used to judge it.
- `scripts/terrain.py` assembles eight regional mosaics with water occurrence in the alpha channel. `scripts/cities.py` prepares the fourteen urban footprints. `app/tiles.js` can fetch finer cloudless imagery and water tiles in Web Mercator, including within the bundled regions. A new mosaic fades in over the last georeferenced image. At zoom level 14 the mask comes from the level 13 parent tile. It sends tile coordinates to EOX and Google Cloud Storage without credentials or referrer. Coverage, detail and imagery dates vary by region. Historical solar and orbital records inform the ISS presets. The terrain composites and weather are approximations.

- Sunlight for the clouds, air and ground is computed once per 4 × 4 pixel block and interval of the view ray, in up to sixteen RGBA8 layers, then shared by the rays in the image pass. Rays near the limb and the top of the cloud layer still trace their own. Conservative bounds skip density samples that must be empty.

## Descent

The flight is one deterministic world at true scale. A cloud that spans a pixel or two in the first frame is the same object that fills the left side at 13 seconds. There are no cuts, image layers or swapped models.

- `app/flight.js` holds the path, the Sun, and about 118,000 cloud domes, anvils and ice sheets. Camera and tower positions were triangulated from tracked features in a reference video. `app/assets/descent.png` is a coverage map with 6 km cells, reprojected from its frames.
- `app/descent-passes.js` draws the full list into five nested height maps, 16 to 4,096 km wide, that follow the viewer. It also builds shadow heights, sunlight and scattering tables, and three wave patches. `app/descent.frag` traces the height maps as volumes with billows that refine as a pixel's footprint shrinks. Waves too small to resolve become surface roughness, which forms the glitter path.
- The lighting is an approximation. Aerosol density, exposure and a linear color response follow the reference along the path. Below 17 km the shadows of distant cloud banks are shortened, to 44 km at 8 km altitude, to imitate haze filling them. Cloud shapes are procedural and do not copy the reference cloud for cloud. The weather and the sandbar are illustrative and do not depict a real place.
- The renderer needs floating-point render targets. The view is removed from the strip on devices without them.

`python scripts/descent.py "$SIMULATOR_URL" --reference video.mp4` renders each second beside the reference in `data/descent/` and fails if any step changes at least twice as much as its neighbors. Add `--timing` to measure frame times instead.

## Camera fitting

The original files in `references/` supplied UTC timestamps, focal lengths and sensor aspect ratios. `scripts/orbit.json` records the historical orbital elements and solar coordinates used as starting points. The renderer uses the final plate fits stored in `app/scenes.js`. Matching nominal and effective lens values exactly was less useful than matching sensor coverage, coastline and horizon placement.

| ISS072-E frame | View | Main constraints |
|---|---|---|
| 617674 | South Pacific | Horizon arc, storm coverage and inferred lighting direction |
| 1000000 | Western Cuba | Coastal feature matches and shoals |
| 862232 | Orange River | River bends, desert landmarks and sunglint |
| 862085 | Angola | Desert shoreline and horizon |
| 742575 | Bismarck Sea | Horizon, cloud cores and long shadow direction |
| 838362 | Indian Ocean | Terminator, horizon and solar azimuth |
| 769023 | Southern Indian Ocean | Wide-angle horizon curvature and cloud bands |
| 487315 | Namibia | Telephoto solar disk position and tangent height |
| 421839 | Hawaiʻi | Island outline and volcanic landmarks |
| 420661 | Cuba at dawn | Glint and coasts, fitted to the tilted horizon |
| 394498 | Falcón | Peninsula and isthmus |
| 394484 | New England | Cape Cod hook, glint boundary and rolled horizon |
| 145182 | Western Australia | Shark Bay islands, horizon and glint |

The location for [ISS072-E-617674](https://eol.jsc.nasa.gov/SearchPhotos/photo.pl?mission=ISS072&roll=E&frame=617674) follows the NASA nadir record near 31° S, 134° W. This differs from the caption placing it northwest of New Zealand. A horizon alone cannot determine heading. Some viewpoints use visual estimates. Several landmark fits favor time offsets of roughly 20–30 seconds along the trajectory. These are fitting parameters. Actual camera clock errors remain unknown.

## Reproduce the checks

The optional Python tools run from the repository root. Their cache and test images go in the ignored `data/` directory. Allow about a gigabyte for intermediate files if rebuilding assets.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r scripts/requirements.txt
python -m playwright install chromium
python scripts/calibrate.py
python scripts/check.py "$SIMULATOR_URL"
python scripts/survey.py "$SIMULATOR_URL"
```

Set `SIMULATOR_URL` to the root URL of the running server. Use `--browser` with an existing Chromium executable and `--vulkan` for a compatible hardware-accelerated Linux setup.

Calibration uses contrast-normalized RootSIFT matches, robust homography inlier selection, then a spherical camera fit along an SGP4 trajectory. Four landmark-rich frames support this check. Eight horizon fits use a robust loss against an elevated blue limb. These diagnostics do not overwrite the tuned cameras.

The browser check exercises controls and renders each frame at its original aspect ratio. It writes PNGs and `data/checks/comparison.csv` with the absolute difference of mean channel values and the RGB root-mean-square error after area averaging to 32 × 20 pixels. The latter emphasizes large-scale composition. All columns use 8-bit units. The images include features outside the scope of the model such as station hardware and optical effects. Use the comparison slider to inspect spatial mismatches.

The survey verifies the Shift-drag pivot, solar occlusion at three heights and continuity across 1,350 km over Italy, Cuba and Angola. It renders all thirteen wider views, all cities and 24 locations sampled uniformly over the sphere. Images and camera coordinates go to `data/survey/`. Use `--seed` and `--samples` for another set and `--tiles` to test live terrain requests at the random locations.

To regenerate the maps, run `python scripts/terrain.py` followed by `python scripts/weather.py`. The raw source files remain in `data/cache/`. Use `python scripts/cities.py "$SIMULATOR_URL"` to regenerate city maps from the same tile path as the viewer. Add `--only rome tokyo` to rebuild individual cities. The world thumbnail is a crop of the overview render.

## Sources and credits

- Astronaut photographs and cloud masks courtesy of the [Earth Science and Remote Sensing Unit, NASA Johnson Space Center](https://eol.jsc.nasa.gov/). Frame links are available in the viewer.
- Historical ISS elements, subpoints and Sun coordinates from [Where the ISS at?](https://www.wheretheiss.at/w/developer).
- Global color, clouds, normal, night and specular maps adapted and repacked from [Solar System Scope](https://www.solarsystemscope.com/textures/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Sentinel-2 cloudless](https://s2maps.eu/) by EOX IT Services GmbH. Contains modified Copernicus Sentinel data 2016 and 2017. The original [s2cloudless layer](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) is used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Regional mosaics are cropped, reprojected for rendering and combined with separate water masks.
- Water occurrence masks adapted from [EC JRC Global Surface Water v1.4](https://global-surface-water.appspot.com/download). Jean-François Pekel et al., [High-resolution mapping of global surface water and its long-term changes](https://doi.org/10.1038/nature20584), Nature 540, 418–422 (2016).
- [Inter](https://rsms.me/inter/) is bundled under the [SIL Open Font License](app/assets/inter-license.txt).
