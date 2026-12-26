/** Everjoy's laundry tag, with a background and foreground for launchers that mask the icon. */
export function appIcon({color,ink},{size=64,radius=14,layer='full',scale=1}={}) {
  const inset=32*(1-scale);
  const background=layer==='foreground'?'':`<rect width="64" height="64" rx="${radius}" fill="${color}"/>`;
  const mark=layer==='background'?'':`
    <g transform="translate(${inset} ${inset}) scale(${scale})">
      <g transform="translate(8 8) scale(1.5)" stroke="${ink}" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round">
        <path d="M9 3h14l6 6v18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9z" fill="${ink}" fill-opacity=".16"/>
        <circle cx="16" cy="9.5" r="2.4"/>
        <path d="M10 18c2-1.6 4-1.6 6 0s4 1.6 6 0M10 23c2-1.6 4-1.6 6 0s4 1.6 6 0"/>
      </g>
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${background}${mark}</svg>\n`;
}
