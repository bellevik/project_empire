#!/usr/bin/env node
// Generates every Empire app icon, a honeycomb of seven cells, from one geometric source. Change the geometry or palette here,
// run `npm run generate:icon`, and review the SVG and PNGs. Never edit the exported PNGs by hand.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brandDirectory = resolve(appRoot, 'assets/brand');
const imageDirectory = resolve(appRoot, 'assets/images');

// Taken from theme.ts: the light accent teal and the dark-mode accent and surfaces.
const palette = {
  light: { backgroundStart: '#1E8A7E', backgroundEnd: '#0E554E', cell: '#F4FBFA', shadow: '#073A35' },
  dark: { backgroundStart: '#223034', backgroundEnd: '#121A1D', cell: '#89DDD1', shadow: '#000000' },
  tinted: { backgroundStart: '#000000', backgroundEnd: '#000000', cell: '#FFFFFF', shadow: null },
};

// Seven flat-topped hexagons tile like a honeycomb: neighbours share whole edges, so only an even
// seam separates them. The centre cell is Core; the ring is the independent projects around it.
const radius = 112;
const seam = 18;
const centre = 512;
const cells = [[0, 0], ...Array.from({ length: 6 }, (_, index) => {
  const angle = Math.PI / 6 + index * Math.PI / 3;
  return [Math.sqrt(3) * radius * Math.cos(angle), Math.sqrt(3) * radius * Math.sin(angle)];
})];
// The ring alternates two strengths so the cells read individually at small sizes.
const strength = [1, 0.78, 0.56, 0.78, 0.56, 0.78, 0.56];

function hexagon(x, y) {
  const inset = radius - seam / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, index) => {
    const angle = index * Math.PI / 3;
    return `${(centre + x + inset * Math.cos(angle)).toFixed(2)},${(centre + y + inset * Math.sin(angle)).toFixed(2)}`;
  }).join(' ');
}

function comb(color, opacities) {
  return cells.map(([x, y], index) =>
    `<polygon points="${hexagon(x, y)}" fill="${color}" opacity="${opacities[index]}" />`).join('\n  ');
}

function iconSvg(theme) {
  const colors = palette[theme];
  const shadow = colors.shadow
    ? `<g transform="translate(0 16)" opacity="0.3">${comb(colors.shadow, strength.map(() => 1))}</g>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="1024" height="1024" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="background" x1="160" y1="80" x2="864" y2="944" gradientUnits="userSpaceOnUse">
      <stop stop-color="${colors.backgroundStart}"/>
      <stop offset="1" stop-color="${colors.backgroundEnd}"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#background)"/>
  ${shadow}
  ${comb(colors.cell, strength)}
</svg>
`;
}

function render(svg, destination, size) {
  mkdirSync(dirname(destination), { recursive: true });
  const command = spawnSync('rsvg-convert', ['--width', String(size), '--height', String(size),
    '--background-color', 'black', '--output', destination], { input: svg, encoding: 'utf8' });
  if (command.error || command.status !== 0) {
    const detail = command.error?.message ?? command.stderr ?? 'Unknown renderer failure';
    throw new Error(`Could not render ${destination}: ${detail}. Install it with: brew install librsvg`);
  }
}

mkdirSync(brandDirectory, { recursive: true });
writeFileSync(resolve(brandDirectory, 'empire-icon.svg'), iconSvg('light'));
render(iconSvg('light'), resolve(imageDirectory, 'icon.png'), 1024);
render(iconSvg('light'), resolve(imageDirectory, 'ios-icon-light.png'), 1024);
render(iconSvg('dark'), resolve(imageDirectory, 'ios-icon-dark.png'), 1024);
render(iconSvg('tinted'), resolve(imageDirectory, 'ios-icon-tinted.png'), 1024);
console.log('Generated Empire icon assets from scripts/generate-icon.mjs');
