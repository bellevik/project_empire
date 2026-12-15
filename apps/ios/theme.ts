export const palettes = {
  dark: {
    background: '#1C2428', feature: '#222F33', text: '#EDF2F1',
    muted: '#AFBDBC', border: '#39484A', accent: '#89DDD1', warning: '#F3CB8B',
    well: '#182125', selected: '#213936',
    lightShadow: 'rgba(77, 97, 105, 0.42)', darkShadow: 'rgba(0, 0, 0, 0.7)',
  },
  light: {
    background: '#EDF1F2', feature: '#E8F0EF', text: '#223237',
    muted: '#52646C', border: '#CCD8DC', accent: '#146B62', warning: '#775019',
    well: '#E1E9EB', selected: '#DCEBE8',
    lightShadow: 'rgba(255, 255, 255, 0.95)', darkShadow: 'rgba(138, 158, 168, 0.48)',
  },
};

export type Colors = typeof palettes.dark;

export function raised(colors: Colors, depth: 'small' | 'large' = 'small') {
  const offset = depth === 'large' ? 6 : 3;
  const blurRadius = depth === 'large' ? 14 : 8;
  return [
    { offsetX: -offset, offsetY: -offset, blurRadius, color: colors.lightShadow },
    { offsetX: offset, offsetY: offset, blurRadius, color: colors.darkShadow },
  ];
}

export function inset(colors: Colors) {
  return [
    { offsetX: 2, offsetY: 2, blurRadius: 5, color: colors.darkShadow, inset: true },
    { offsetX: -2, offsetY: -2, blurRadius: 5, color: colors.lightShadow, inset: true },
  ];
}
