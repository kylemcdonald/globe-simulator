// Shared by the regional and globe renderers. Noise fields contain no scene imagery.
export async function detailField(gl, program, unit) {
  const response = await fetch(new URL('./samples/detail.bin', import.meta.url))
  if (!response.ok) throw new Error('Build the high-resolution detail fields with synthesis.py.')
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== 1024 * 1024 * 4) throw new Error('Incomplete detail field')
  const target = gl.TEXTURE_2D
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(target, gl.createTexture())
  gl.texImage2D(target, 0, gl.RGBA8, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(bytes))
  gl.generateMipmap(target)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.uniform1i(gl.getUniformLocation(program, 'structure'), unit)
}
export async function source(url) {
  // The fragment and its include are a single program. Bypass previously
  // cached responses for both so their function signatures stay in sync.
  const parts = await Promise.all(
    [url, new URL('detail.glsl', import.meta.url)].map(async (file) => {
      const response = await fetch(file, { cache: 'no-store' })
      if (!response.ok) throw new Error('Could not load shader ' + file.pathname)
      return response.text()
    }),
  )
  return parts[0].replace('#include <detail>', parts[1])
}
