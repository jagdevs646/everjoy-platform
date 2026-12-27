import fs from 'node:fs';
import path from 'node:path';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

const portals = {
  customer: {title:'Everjoy Laundry', port:5173, theme:'public', guide:'students', background:'#ECE9FA'},
  staff: {title:'Everjoy Laundry – Staff', port:5174, theme:'staff', guide:'staff', background:'#222931'},
  owner: {title:'LMP Network', port:5176, theme:'admin', guide:'staff', background:'#F4F6F8'},
  admin: {title:'Everjoy Laundry – Admin', port:5175, theme:'admin', guide:'staff', background:'#F4F6F8'},
};
export default defineConfig(({mode}) => {
  const site = mode === 'app' ? (process.env.EJ_PORTAL || 'customer') : ['development','production'].includes(mode) ? 'customer' : mode;
  if (!Object.hasOwn(portals, site)) throw Error('Unknown site');
  const {title, port, theme, guide, background} = portals[site as keyof typeof portals];
  const palette = JSON.parse(fs.readFileSync('android/portals.json', 'utf8'))[site==='owner'?'admin':site];
  const iconPath = '/icons/'+(site==='owner'?'admin':site);
  const baseManifest = JSON.parse(fs.readFileSync('public/manifest.webmanifest', 'utf8'));
  const manifestJson = JSON.stringify({
    ...baseManifest,
    name:title,
    short_name:site === 'customer' ? 'Everjoy' : site === 'owner' ? title : 'Everjoy '+site,
    description:site === 'customer' ? 'Laundry services for customers and campus students.' : title+' portal',
    background_color:background,
    theme_color:palette.color,
    icons:[
      {src:iconPath+'/icon-192.png',type:'image/png',sizes:'192x192',purpose:'any'},
      {src:iconPath+'/icon-512.png',type:'image/png',sizes:'512x512',purpose:'any'},
      {src:iconPath+'/icon.svg',type:'image/svg+xml',sizes:'any',purpose:'any'},
    ],
  });
  const studentManifest=manifestJson.replaceAll('/icons/customer/','/icons/student/').replace(palette.color,'#2F6FEB').replace(background,'#EAF2FB');
  const outDir = mode === 'app' ? 'dist' : 'apps/' + site + '/dist';
  // Keep APKs outside public/ so they never enter a native bundle or an unrelated site.
  const downloads = mode === 'app' || site==='owner' ? [] : (site === 'admin' ? ['Admin','Staff','Customer'] : [site === 'staff' ? 'Staff' : 'Customer'])
    .map(label => 'Everjoy-'+label+'.apk');
  const proxy = {'/api':site==='owner'?'http://127.0.0.1:3002':'http://127.0.0.1:3001'};
  return {
    plugins: [react(), {
      name: 'everjoy-site',
      configureServer(server) {
        server.middlewares.use((req,res,next)=>{
          if (req.url==='/manifest.webmanifest' || (site==='customer' && req.url==='/student.webmanifest')) {
            res.setHeader('Content-Type','application/manifest+json');
            res.end(req.url==='/student.webmanifest'?studentManifest:manifestJson);
            return;
          }
          const filename=downloads.find(file=>req.url==='/downloads/'+file);
          if (!filename) return next();
          res.setHeader('Content-Type','application/vnd.android.package-archive');
          res.setHeader('Content-Disposition','attachment; filename="'+filename+'"');
          fs.createReadStream(path.join('installers',filename)).pipe(res);
        });
      },
      transformIndexHtml: {order:'pre', handler(html, ctx) {
        const branded = html
          .replace(/href="(?:\.\.\/|\/)icon\.svg"/, 'href="'+iconPath+'/icon.svg"')
          .replace('href="/apple-touch-icon.png"', 'href="'+iconPath+'/icon-180.png"');
        if (!ctx.filename.endsWith('index.html')) return branded;
        return branded.replace('/apps/customer/main.tsx', '/apps/'+site+'/main.tsx')
          .replace('data-theme="public"', 'data-theme="'+theme+'"')
          .replace('name="theme-color" content="#EAF2FB"', 'name="theme-color" content="'+background+'"')
          .replace('name="apple-mobile-web-app-title" content="Everjoy"', 'name="apple-mobile-web-app-title" content="'+(site === 'owner' ? title : 'Everjoy')+'"')
          .replace('<title>Everjoy Laundry</title>', '<title>'+title+'</title>')
          .replace(/<meta name="description".*\/>/, tag => site === 'customer' ? tag : '<meta name="robots" content="noindex,nofollow" />');
      }},
      generateBundle(_, bundle) {
        for (const file of downloads) {
          this.emitFile({type:'asset',fileName:'downloads/'+file,source:fs.readFileSync(path.join('installers',file))});
        }
        for (const part of Object.values(bundle)) if (part.type === 'chunk') {
          for (const id of Object.keys(part.modules)) {
            const portal = id.replaceAll('\\','/').match(/\/apps\/(admin|staff|customer)\/portal\.tsx$/)?.[1];
            if (portal && portal !== site) this.error('Cross-portal bundle: '+portal+' in '+site);
          }
        }
      },
      writeBundle(output) {
        const target = output.dir ?? outDir;
        const imgs = path.join(target, 'guide/img');
        for (const file of fs.readdirSync(imgs)) {
          if (file.startsWith('st-') !== (site === 'customer')) fs.unlinkSync(path.join(imgs, file));
        }
        fs.writeFileSync(path.join(target, 'manifest.webmanifest'), manifestJson);
        if(site==='customer')fs.writeFileSync(path.join(target,'student.webmanifest'),studentManifest);
      },
    }],
    build:{outDir, emptyOutDir:true, rolldownOptions: {input: site==='owner'?['index.html']:['index.html','guide/'+guide+'.html']}},
    server:{port, strictPort:true,proxy}, preview:{port,strictPort:true,proxy},
  };
});
