# Shallow water

**English** | [한국어](README.ko.md)

An interactive beach built with Urivf. Sunlight catches the faces of long swells as they roll toward the foamy shoreline. Sand and shells show through the clear water.

Run the command for your platform from the repository root. The browser and native apps start on Skia Ganesh over WebGL2. Choose another renderer under **Renderer** in the settings.

```powershell
npm run deploy "--" --target web --app ShallowWater --mode release
npm run deploy "--" --target windows --app ShallowWater --mode release
npm run deploy "--" --target linux --app ShallowWater --mode release
npm run deploy "--" --target android --app ShallowWater --mode release
npm run deploy "--" --target macos --app ShallowWater --mode release
npm run deploy "--" --target ios --app ShallowWater --mode release --destination simulator
```

Use a Linux host or WSLg on Windows for Linux. Building for macOS or iOS requires Xcode on a Mac. If several mobile destinations are available, use `--list` to find their IDs and `--device` to choose one. [Platform prerequisites](../../helpers/deploy-helper/README.md)

- Touch or click the water to make a small depression. Swipe across the surface to leave a wake like a moving float. Faster swipes make stronger crests that spread out to the sides. After release the waves spread and settle. Grooves drawn on dry sand last until the tide washes over them.
- Drag and release the life ring or lantern to toss it. Floats carry momentum in water, slow down on sand, bump into each other, and bounce off the edges.
- Change direction as you drag to leave a curved wake. Pushing slowly piles water up at the bow. A fast throw sends waves to either side, and a passing wake nudges the other float.
- Tap the life ring in the water for a larger splash. Tap the lantern to switch its light on or off. Move it and its reflection follows across the surrounding waves.
- Tap the **oyster** on the seabed to reveal its pearl. Tap it again to close it. The **bubble valve** on the right releases a plume while open and submerged.
- Find **Water**, **Rendering**, **Actions**, and **Renderer** on the sand at the bottom of the scene. Water moves over the controls as the shoreline shifts. Scroll within the settings area to reach each section. On wide screens, the sections appear side by side.
- Drag **Water level** to move the shoreline, even while paused. At 0% the seabed is exposed, and at 100% the whole beach is underwater. The arrow keys also adjust the slider.
- **Wave spacing** starts at the midpoint of 260 px. The endpoints are 141 and 480 px. Drag right to spread the crests farther apart.
- **Rendering → Presets** applies a group of effects. **Low** uses simpler foam and reflections and draws up to four wakes. **Medium** adds detailed foam and reflections and draws up to 16 wakes. **High** also calculates refracted sunlight in a separate sand pass. Android and iOS start on Low and other platforms start on High.
- **Rendering → Effects** lets you adjust foam detail, ripple reflections, and the number of rendered wakes individually. **Refracted sand light** selects the separate lighting pass. With that switch off, the water pass estimates sand lighting from wave curvature. **Sand light intensity** starts at 55%. Pause the waves and compare 0% with 100% to see where the same surface concentrates or spreads the light.
- **Rendering → Resolution** sets the output resolution of the water surface, sand light pass, and touch ripples independently to 25%, 50%, 75%, or 100%. At 50%, an effect shades about a quarter of the pixels. Sand light resolution applies when **Refracted sand light** is on. Android and iOS default to 50%, other platforms to 100%. The app remembers the effect toggles, wake limit, and resolutions.
- The **Renderer** dropdown lists the render profiles in the build: `ganesh-webgl2`, `femtovg-webgpu`, `femtovg-webgl2`, and `graphite-webgpu`. Choosing one reloads the app with that renderer. The scene starts over and the saved rendering settings stay. WebGPU profiles are unavailable where the web engine has no WebGPU. The choice lasts until you open the app anew, which returns to `ganesh-webgl2`. If a renderer fails to start, the error message links back to the default.
- The beach opens at 65% water level. The life ring and lantern float on the surface and cast shadows onto the sand. The title and seabed controls are visible through the waves.
- **Reset sand** clears the grooves drawn in the sand and preserves the water level, shell count, seabed controls and float positions.
- Activate **Collect shell** to add one shell. Tab and Enter also operate the shell button and both floats.
- **Pause waves** freezes the tide and floats. **Play waves** resumes the scene. Reduced motion starts the scene paused. You can still draw in the sand and position the floats by hand.
- **Turn water off** exposes the entire beach. **Turn water on** restores the tide with the current shell count and float positions.

### Foam and light

Long breakers arrive obliquely along the shore. Four wave trains travelling in similar directions include a second harmonic that shapes broad troughs and narrow crests. Pointer strokes and moving floats also displace this surface, affecting refraction, reflections, and the forces on nearby floats. [Crest’s boat interaction example](https://crest.readthedocs.io/en/4.9/user/ocean-simulation.html#dynamic-waves) · [Wave Particles research and videos](https://www.cemyuksel.com/research/waveparticles/)

White foam spreads over a broad sheet of water as it runs up the sand. It gathers at the leading edge and thins into patches with sand and water visible between the bubbles. [Cyanilux’s shoreline shader breakdown](https://www.cyanilux.com/tutorials/shoreline-shader-breakdown/)

A drag moves a small patch of pressure across the surface. Its pressure gradient pushes water between neighbouring cells. Where the flows meet, a crest rises and travels on after the pointer has passed. The waves travel more slowly in the shallows and also nudge nearby floats. [Moving-pressure wave model](https://doi.org/10.1063/1.4935961) · [Pointer simulation](src/pointer-water.ts) · [Local refraction shader](assets/shaders/pointer-water.wgsl)

Each wave face brightens as it tilts to reflect the sun toward the viewer. The same surface height and slope refract incoming sunlight. The sand pass gathers the rays landing at each point on the bed, so the light shifts with passing swells and float wakes. [Shared surface and sand lighting shader](assets/shaders/shallow-water.wgsl)

The sand, float and seabed paints are SkSL runtime shaders for Ganesh. Their WGSL counterparts draw the same colors on the femtovg profiles. [Sand](assets/shaders/sand.wgsl) · [Floats](assets/shaders/float.wgsl) · [Seabed](assets/shaders/seabed.wgsl)

After editing the WGSL, regenerate the WebGL2 shaders and bindings from the repository root. [Water shader](assets/shaders/shallow-water.wgsl) · [Scene widget](src/shallow-water.ts)

```powershell
$shaders = 'sample/urivf-shallow-water-app/assets/shaders'
npm run wgsl "--" compile "$shaders/shallow-water.wgsl" "$shaders/shallow-water.effect.json" "$shaders/shallow-water-webgl2"
npm run wgsl "--" compile "$shaders/shallow-water.wgsl" "$shaders/sand-light.effect.json" "$shaders/sand-light-webgl2"
npm run wgsl "--" compile "$shaders/pointer-water.wgsl" "$shaders/pointer-water.effect.json" "$shaders/pointer-water-webgl2"
npm run wgsl "--" compile "$shaders/sand.wgsl" "$shaders/sand.effect.json" "$shaders/sand"
npm run wgsl "--" compile "$shaders/float.wgsl" "$shaders/float.effect.json" "$shaders/float"
npm run wgsl "--" compile "$shaders/seabed.wgsl" "$shaders/seabed.effect.json" "$shaders/seabed"
```
