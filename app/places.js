import { scenes, clamp } from './scenes.js'
import { lookAt } from './camera.js'

// Free exploration targets, separate from the photographed ISS sequence.
// Coordinates refer to the landmark at the center of the view. The Sun
// direction is illustrative.
export const places = [
  // Key, name, latitude, longitude, lens (mm), tilt, bearing, solar offset.
  ['cape-town', 'Cape Town', -33.96, 18.44, 185, 31, 14, -46],
  ['dubai', 'Dubai', 25.17, 55.23, 290, 22, -32, 51],
  ['istanbul', 'Istanbul', 41.03, 28.97, 260, 27, 13, -49],
  ['lagos', 'Lagos', 6.45, 3.39, 235, 19, 1, 58],
  ['london', 'London', 51.507, -0.128, 270, 22, 22, -45],
  ['mumbai', 'Mumbai', 19.04, 72.86, 230, 32, 6, 56],
  ['naples', 'Naples', 40.78, 14.31, 217, 33, -4, -54],
  ['new-york', 'New York', 40.72, -74.01, 380, 26, 25, 48],
  ['rio', 'Rio de Janeiro', -22.94, -43.19, 280, 31, 1, 47],
  ['rome', 'Rome', 41.896, 12.482, 300, 20, 6, -48],
  ['san-francisco', 'San Francisco', 37.79, -122.42, 300, 35, -9, -48],
  ['shanghai', 'Shanghai', 31.23, 121.47, 280, 14, 17, 53],
  ['sydney', 'Sydney', -33.87, 151.21, 270, 34, 9, -55],
  ['tokyo', 'Tokyo', 35.65, 139.77, 225, 25, 13, 48],
].map(([key, title, lat, lon, lens, tilt, bearing, solarOffset]) => ({
  ...scenes[0],
  utc: '2025-04-24T15:46:00Z',
  city: key,
  region: key,
  title,
  lens,
  camera: lookAt(lat, lon, 420, tilt, bearing, lens),
  sun: [clamp(0.65 * lat, -23, 23), lon + solarOffset],
}))
