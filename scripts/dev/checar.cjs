// Confere se os blocos <script> da página principal continuam válidos (sem erro de sintaxe).
// Uso: node scripts/dev/checar.cjs  — rodar antes de publicar.
const fs=require("fs"),vm=require("vm");
const s=fs.readFileSync(require("path").resolve(__dirname, "../../public/plataforma-projetos.html"),"utf8");
const blocos=[...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
console.log("blocos:",blocos.length);
blocos.forEach((b,i)=>{ try{ new vm.Script(b); console.log("bloco",i+1,"ok",b.length,"chars"); }catch(e){ console.log("bloco",i+1,"ERRO:",e.message); } });
// todo id citado no religamento existe na marcacao?
["incidents","requests"].forEach(sp=>{
  ["FilterStatus","FilterOwner","FilterRequester","FilterReport","Sort"].forEach(f=>{
    const id=sp+f;
    if(!s.includes('id="'+id+'"')) console.log("FALTA no HTML:",id);
  });
});
console.log("selo no codigo:", (s.match(/seloStatusReport/g)||[]).length, "| statusReport:", (s.match(/statusReport/g)||[]).length);
