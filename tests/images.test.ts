import { expect, test } from 'claude-code/testing'

import { cellsFor, mapPaths, pathsIn } from '../hooks/images'

test('finds picture paths as they are pasted, and nothing else', async () => {
  expect(pathsIn('כאן /var/a/T/clip-1.png אפשר')).toEqual(['/var/a/T/clip-1.png'])
  expect(pathsIn("'/a b/c d.JPG' /x/my\\ shot.png file:///q/w.webp /x/my\\ shot.png")).toEqual(['/a b/c d.JPG', '/x/my shot.png', '/q/w.webp'])
  expect(pathsIn('https://x.org/a.png src/b.png /a/file.png.txt /tmp/readme.md')).toEqual([])
  expect(mapPaths('א /a/b.png ב', () => 'X')).toBe('א X ב')
})
test('keeps proportions inside the box', async () => {
  expect(cellsFor({ file: '', width: 640, height: 320 }, 32, 6)).toEqual({ columns: 24, rows: 6 })
  expect(cellsFor({ file: '', width: 2000, height: 100 }, 32, 6)).toEqual({ columns: 32, rows: 1 })
  expect(cellsFor({ file: '', width: 10, height: 2000 }, 32, 6)).toEqual({ columns: 2, rows: 6 })
})
