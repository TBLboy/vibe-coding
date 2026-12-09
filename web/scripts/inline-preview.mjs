import { readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
// This app has no runtime network assets, dynamic import, or external fonts. Fail if build layout changes.
const root=resolve('dist');
let html=await readFile(resolve(root,'index.html'),'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)];
const styles=[...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)];
const assets=await readdir(resolve(root,'assets'));
if(scripts.length!==1||styles.length!==1||assets.length!==2)throw new Error('Unexpected Vite asset layout. Use npm run preview, or update the inline build script.');
const local=(url)=>resolve(root,url.replace(/^\.\//,'').replace(/^\//,''));
const js=await readFile(local(scripts[0][1]),'utf8');
const css=await readFile(local(styles[0][1]),'utf8');
html=html.replace(scripts[0][0],()=>`<script type="module">${js.replace(/<\/script/gi,'<\\/script')}</script>`).replace(styles[0][0],()=>`<style>${css}</style>`).replace(/<link\b[^>]*rel="icon"[^>]*>/g,'');
await writeFile('Workbench-Preview.html',html);console.log('Workbench-Preview.html generated from standard Vite output.');
