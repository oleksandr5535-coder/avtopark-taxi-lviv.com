// Категорії Uklon (product_type) і хибні кілометри Bolt
const fs=require('fs'),path=require('path');let ok=0,bad=0;const t=(n,c)=>{c?ok++:bad++;console.log((c?'OK  ':'FAIL')+' '+n)};
const src=fs.readFileSync(path.join(__dirname,'../api/uklon.js'),'utf8').replace(/^import .*$/gm,'').replace('export default async function','async function');
const f=new Function('BASE',src+';return ordersToTrips')('');
const o=x=>Object.assign({status:'completed',pickupTime:1798000000,payment:{cost:149,distance:1.03},driver:{first_name:'А',last_name:'Б'},vehicle:{license_plate:'BC1'}},x);
const g=x=>f([o(x)])[0]['Тип продукту'];
t('product_type standard',g({product_type:'standard'})==='Стандарт');
t('product_type econom',g({product_type:'econom'})==='Економ');
t('comfort_plus',g({product_type:'comfort_plus'})==='Комфорт');
t('невідомий показуємо як є',g({product_type:'electro_x'})==='electro_x');
t('старе місце ще працює',g({vehicle:{productType:'Business'}})==='Бізнес');
t('нема типу -> порожньо',g({})==='');
const h=fs.readFileSync(process.argv[2]||'index.html','utf8');const m=h.match(/function boltKm\(r\)\{.*\}/)[0];
const k=new Function('F',m+';return boltKm')(x=>parseFloat(x)||0);const r=(a,b)=>k({'Відстань|км':a,'Ціна поїздки|₴':b});
t('звичайна поїздка',r('5.5','150')===5.5);t('11 821 км за 215 ₴ -> 0',r('11821.70','215')===0);t('справжнє міжмісто 540 км за 9000 ₴',r('540','9000')===540);
console.log(ok+' passed, '+bad+' failed');process.exit(bad?1:0);
