const {VectorTile}=require('@mapbox/vector-tile');const Pbf=require('pbf');const fs=require('fs');
const dir=process.argv[2];const out=[];const seen=new Set();const c={};
for(const f of fs.readdirSync(dir)){const [x,y]=f.replace('.pbf','').split('_').map(Number);const t=new VectorTile(new Pbf(fs.readFileSync(dir+'/'+f)));const l=t.layers.poi;if(!l)continue;
 for(let i=0;i<l.length;i++){const ft=l.feature(i);const p=ft.properties;const g=ft.toGeoJSON(x,y,14);let co=g.geometry.coordinates;if(g.geometry.type!=='Point')continue;
  const k=p.class+'/'+p.subclass;c[k]=(c[k]||0)+1;const id=(p.name||'')+co.map(v=>v.toFixed(5)).join();if(seen.has(id))continue;seen.add(id);
  out.push({cls:p.class,sub:p.subclass,name:p['name:en']||p['name:latin']||p.name||'',ar:p['name:ar']||'',lon:co[0],lat:co[1]})}}
fs.writeFileSync(dir+'/../osm_poi.json',JSON.stringify(out));
console.log(out.length,Object.entries(c).sort((a,b)=>b[1]-a[1]).filter(([k])=>/worship|school|college|hosp|doctor|clinic|park|kindergarten|university|pharm|dent|playground|bus|subway|station|ferry/.test(k)).slice(0,40));
