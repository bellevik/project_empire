#!/usr/bin/env node
// Generates every Empire app icon from one geometric source. Change the geometry or palette here,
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
  light: { backgroundStart: '#1E8A7E', backgroundEnd: '#0E554E', crown: '#F4FBFA', jewel: '#FFFFFF', shadow: '#073A35' },
  dark: { backgroundStart: '#223034', backgroundEnd: '#121A1D', crown: '#89DDD1', jewel: '#C9F2EC', shadow: '#000000' },
  tinted: { backgroundStart: '#000000', backgroundEnd: '#000000', crown: '#FFFFFF', jewel: '#FFFFFF', shadow: null },
};

function crown(color, jewel) {
  // Three points rise from a body, with a separate band below. Round joins soften every corner.
  return `
  <path d="M272 604 L236 352 L398 476 L512 290 L626 476 L788 352 L752 604 Z"
    fill="${color}" stroke="${color}" stroke-width="44" stroke-linejoin="round"/>
  <circle cx="236" cy="322" r="46" fill="${jewel}"/>
  <circle cx="512" cy="252" r="52" fill="${jewel}"/>
  <circle cx="788" cy="322" r="46" fill="${jewel}"/>
  <rect x="254" y="668" width="516" height="96" rx="34" fill="${color}"/>`;
}

function iconSvg(theme) {
  const colors = palette[theme];
  const shadow = colors.shadow
    ? `<g transform="translate(0 18)" opacity="0.28">${crown(colors.shadow, colors.shadow)}</g>`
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
  ${crown(colors.crown, colors.jewel)}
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
