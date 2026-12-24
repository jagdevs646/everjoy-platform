/** Everjoy's laundry tag, with a background and foreground for launchers that mask the icon. */
export function appIcon({color,ink},{size=64,radius=14,layer='full',scale=1}={}) {
  const inset=32*(1-scale);
  const background=layer==='foreground'?'':`<rect width="64" height="64" rx="${radius}" fill="${color}"/>`;
  const mark=layer==='background'?'':`
    <g transform="translate(${inset} ${inset}) scale(${scale})">
      <path d="M22 10h20l10 10v30a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4V20z" fill="${ink}"/>
      <circle cx="32" cy="20" r="4" fill="${color}"/>
      <path d="M21 34c3.7-3 7.3-3 11 0s7.3 3 11 0M21 43c3.7-3 7.3-3 11 0s7.3 3 11 0" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round"/>
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${background}${mark}</svg>\n`;
}
