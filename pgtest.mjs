import * as archil from "disk";
const t0=Date.now(); const t=()=>((Date.now()-t0)/1000).toFixed(1)+"s";
const sb = await archil.createSandbox({ name:"spur-pgtest", baseImage:"postgres:17", vcpuCount:1, memSizeMiB:2048, labels:{spur:"test"} });
console.log(t(),"created",sb.status);
const r = await sb.exec(`which archil archil-sandbox; archil services create --help 2>&1 | head -40`);
console.log(r.stdout, r.stderr);
