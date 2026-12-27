import { scenes, clamp } from './scenes.js'
import { lookAt } from './camera.js'

// Free exploration targets, separate from the photographed ISS sequence.
// Coordinates refer to the landmark at the center of the view. The Sun
// direction and amount of cloud are illustrative.
export const places = [
  // Key, name, latitude, longitude, lens (mm), tilt, bearing, cloud amount, solar offset.
  ['cape-town', 'Cape Town', -33.96, 18.44, 185, 31, 14, 0.75, -46],
  ['dubai', 'Dubai', 25.17, 55.23, 290, 22, -32, 0.84, 51],
  ['istanbul', 'Istanbul', 41.03, 28.97, 260, 27, 13, 0.7, -49],
  ['lagos', 'Lagos', 6.45, 3.39, 235, 19, 1, 0.27, 58],
  ['london', 'London', 51.507, -0.128, 270, 22, 22, 0.6, -45],
  ['mumbai', 'Mumbai', 19.04, 72.86, 230, 32, 6, 0.4, 56],
  ['naples', 'Naples', 40.78, 14.31, 217, 33, -4, 0.95, -54],
  ['new-york', 'New York', 40.72, -74.01, 380, 26, 25, 0.55, 48],
  ['rio', 'Rio de Janeiro', -22.94, -43.19, 280, 31, 1, 0.67, 47],
  ['rome', 'Rome', 41.896, 12.482, 300, 20, 6, 0.8, -48],
  ['san-francisco', 'San Francisco', 37.79, -122.42, 300, 35, -9, 0.71, -48],
  ['shanghai', 'Shanghai', 31.23, 121.47, 280, 14, 17, 0.77, 53],
  ['sydney', 'Sydney', -33.87, 151.21, 270, 34, 9, 0.75, -55],
  ['tokyo', 'Tokyo', 35.65, 139.77, 225, 25, 13, 0.45, 48],
].map(([key, title, lat, lon, lens, tilt, bearing, clouds, solarOffset]) => ({
  ...scenes[0],
  city: key,
  region: key,
  title,
  lens,
  camera: lookAt(lat, lon, 420, tilt, bearing, lens),
  sun: [clamp(0.65 * lat, -23, 23), lon + solarOffset],
  film: [0.17, 0.87, 0.145, 0.76, 1.09],
  clouds,
}))
