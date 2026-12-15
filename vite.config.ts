import fs from 'node:fs';
import path from 'node:path';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

const portals = {
  customer: {title:'Everjoy Laundry', port:5173, theme:'public', guide:'students'},
  staff: {title:'Everjoy Laundry – Staff', port:5174, theme:'staff', guide:'staff'},
  admin: {title:'Everjoy Laundry – Admin', port:5175, theme:'admin', guide:'staff'},
};
export default defineConfig(({mode}) => {
  const site = mode === 'app' ? (process.env.EJ_PORTAL || 'customer') : ['development','production'].includes(mode) ? 'customer' : mode;
  if (!Object.hasOwn(portals, site)) throw Error('Unknown site');
  const {title, port, theme, guide} = portals[site as keyof typeof portals];
  const outDir = mode === 'app' ? 'dist' : 'apps/' + site + '/dist';
  // Keep APKs outside public/ so they never enter a native bundle or an unrelated site.
  const downloads = mode === 'app' ? [] : (site === 'admin' ? ['Admin','Staff','Customer'] : [site === 'staff' ? 'Staff' : 'Customer'])
    .map(label => 'Everjoy-'+label+'.apk');
  const proxy = {'/api':'http://127.0.0.1:3001'};
  return {
    plugins: [react(), {
      name: 'everjoy-site',
      configureServer(server) {
        server.middlewares.use((req,res,next)=>{
          const filename=downloads.find(file=>req.url==='/downloads/'+file);
          if (!filename) return next();
          res.setHeader('Content-Type','application/vnd.android.package-archive');
          res.setHeader('Content-Disposition','attachment; filename="'+filename+'"');
          fs.createReadStream(path.join('installers',filename)).pipe(res);
        });
      },
      transformIndexHtml: {order:'pre', handler(html, ctx) {
        if (!ctx.filename.endsWith('index.html')) return html;
        return html.replace('/apps/customer/main.tsx', '/apps/'+site+'/main.tsx')
          .replace('data-theme="public"', 'data-theme="'+theme+'"')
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
      writeBundle() {
        const imgs = path.join(outDir, 'guide/img');
        for (const file of fs.readdirSync(imgs)) {
          if (file.startsWith('st-') !== (site === 'customer')) fs.unlinkSync(path.join(imgs, file));
        }
        const manifest = path.join(outDir, 'manifest.webmanifest');
        const base = JSON.parse(fs.readFileSync(manifest,'utf8'));
        fs.writeFileSync(manifest, JSON.stringify({...base, name:title, short_name: site === 'customer' ? 'Everjoy' : 'Everjoy '+site,
          description: site === 'customer' ? 'Laundry services for customers and campus students.' : title+' portal'}));
      },
    }],
    build:{outDir, emptyOutDir:true, rolldownOptions: {input: ['index.html','guide/'+guide+'.html']}},
    server:{port, strictPort:true,proxy}, preview:{port,strictPort:true,proxy},
  };
});
