// Fallback for devices without WebGL 2. These are exported seed-1 renders.
// Decode the red band separately, using the same 40 km control map as the shader.
export function stills(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false })
  const source = document.createElement('canvas')
  source.width = source.height = 160
  const band = source.getContext('2d')
  const image = band.createImageData(160, 160)
  let frame
  function set(scene, bytes, snapshot) {
    const maps = new Uint8Array(bytes, 2 * 160 * 160 * 4, 160 * 160 * 4)
    for (let i = 0; i < maps.length; i += 4) {
      const b = 255 * Math.sqrt(maps[i + 2] / 255)
      image.data[i] = image.data[i + 1] = image.data[i + 2] = b
      image.data[i + 3] = 255
    }
    band.putImageData(image, 0, 0)
    frame = snapshot
  }
  function draw({ pixels, x, y, width, mode }) {
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels
    const input = mode === 1
    const img = input ? source : frame
    const k = input ? 4 : 100
    ctx.drawImage(
      img,
      img.width / 2 + k * (x - width / 2),
      img.height / 2 + k * (y - width / 2),
      width * k,
      width * k,
      0,
      0,
      pixels,
      pixels,
    )
  }
  return { set, draw, stills: true, volume: false }
}
