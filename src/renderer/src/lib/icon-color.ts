/** Icons are drawn this small to be read: enough to tell their colors apart. */
const SIZE = 32
/** The hues are sorted into this many groups around the color wheel. */
const GROUPS = 24
/** Below this share of an icon in color, it counts as black, white and grey. */
const LEAST_COLOR = 0.04

/** The color an icon is mostly drawn in, or undefined for one in black, white and grey. */
export async function iconColor(src: string): Promise<string | undefined> {
  const image = new Image()
  image.src = src
  try {
    await image.decode()
  } catch {
    return undefined
  }
  const canvas = document.createElement('canvas')
  canvas.width = SIZE
  canvas.height = SIZE
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return undefined
  context.drawImage(image, 0, 0, SIZE, SIZE)
  const { data } = context.getImageData(0, 0, SIZE, SIZE)

  const groups = Array.from({ length: GROUPS }, () => ({ weight: 0, r: 0, g: 0, b: 0 }))
  let drawn = 0
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
    const alpha = data[i + 3] / 255
    drawn += alpha
    const max = Math.max(r, g, b)
    const range = max - Math.min(r, g, b)
    // Nearly grey: no color to speak of.
    if (range < 40) continue
    const sixth =
      max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4
    const group = groups[Math.floor((((sixth + 6) % 6) / 6) * GROUPS)]
    const weight = (alpha * range) / 255
    group.weight += weight
    group.r += r * weight
    group.g += g * weight
    group.b += b * weight
  }
  const main = groups.reduce((most, group) => (group.weight > most.weight ? group : most))
  if (main.weight === 0 || main.weight < drawn * LEAST_COLOR) return undefined
  const part = (sum: number): number => Math.round(sum / main.weight)
  return `rgb(${part(main.r)}, ${part(main.g)}, ${part(main.b)})`
}
