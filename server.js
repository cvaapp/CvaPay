const express=require('express');const cors=require('cors');const path=require('path');
const axios=require('axios');const bcrypt=require('bcryptjs');const jwt=require('jsonwebtoken');
const crypto=require('crypto');
const {Pool}=require('pg');require('dotenv').config();
const app=express();
app.use(cors({origin:['https://cvapay.online','https://www.cvapay.online']}));
app.use(express.json({limit:'8mb'}));
const PORT=process.env.PORT||10000;
const FLW_SECRET=process.env.FLUTTERWAVE_SECRET_KEY;
const FLW_PUBLIC=process.env.FLUTTERWAVE_PUBLIC_KEY;
const MARGIN_NGN=Math.min(Math.max(parseFloat(process.env.MARGIN_NGN||"0.03"),0),0.10);
const MARGIN_PCT=0.013;
const ADMIN_PASSWORD=process.env.ADMIN_PASSWORD;
const JWT_SECRET=process.env.JWT_SECRET||crypto.randomBytes(32).toString('hex');
if(!process.env.JWT_SECRET)console.log('[WARN] JWT_SECRET not set in Render');
const CALLMEBOT_APIKEY=process.env.CALLMEBOT_APIKEY||"";
const ADMIN_WHATSAPP=process.env.ADMIN_WHATSAPP||"237689352097";
const TELEGRAM_BOT_TOKEN=process.env.TELEGRAM_BOT_TOKEN||"";
const TELEGRAM_CHAT_ID=process.env.TELEGRAM_CHAT_ID||"";
const RESEND_API_KEY=process.env.RESEND_API_KEY||"";
const EMAIL_FROM=process.env.EMAIL_FROM||"CvaPay <onboarding@resend.dev>";
const REFERRER_BONUS=500,FRIEND_BONUS=200,REFERRAL_MIN_NGN=10000;

const attempts={};
function rateLimit(max){return(req,res,next)=>{
const key=req.ip+req.path,now=Date.now();
attempts[key]=(attempts[key]||[]).filter(t=>now-t<15*60*1000);
if(attempts[key].length>=max)return res.status(429).json({error:"Too many attempts. Wait 15 minutes."});
attempts[key].push(now);next()}}

const CURRENCIES={
XAF:{name:"Cameroon",flag:"🇨🇲",min:100,quick:[100,10000,50000,100000],options:"card,applepay"},
GHS:{name:"Ghana",flag:"🇬🇭",min:5,quick:[10,50,100,500],options:"card,mobilemoneyghana,applepay"},
RWF:{name:"Rwanda",flag:"🇷🇼",min:500,quick:[1000,5000,20000,50000],options:"card,mobilemoneyrwanda"},
UGX:{name:"Uganda",flag:"🇺🇬",min:1000,quick:[5000,20000,50000,100000],options:"card,mobilemoneyuganda"},
USD:{name:"USA / Global",flag:"🇺🇸",min:1,quick:[5,10,50,100],options:"card,applepay"},
GBP:{name:"United Kingdom",flag:"🇬🇧",min:1,quick:[5,10,50,100],options:"card,account,applepay"},
EUR:{name:"Europe",flag:"🇪🇺",min:1,quick:[5,10,50,100],options:"card,account,applepay"},
AED:{name:"UAE",flag:"🇦🇪",min:5,quick:[10,50,100,500],options:"card,applepay"},
CAD:{name:"Canada",flag:"🇨🇦",min:1,quick:[5,10,50,100],options:"card,applepay"},
KES:{name:"Kenya",flag:"🇰🇪",min:50,quick:[100,500,1000,5000],options:"card,mpesa"},
ZAR:{name:"South Africa",flag:"🇿🇦",min:10,quick:[50,100,500,1000],options:"card,account,1voucher,applepay"},
XOF:{name:"West Africa",flag:"🇨🇮",min:100,quick:[1000,10000,50000,100000],options:"card,mobilemoneyxof"},
TZS:{name:"Tanzania",flag:"🇹🇿",min:1000,quick:[5000,20000,50000,100000],options:"card,mobilemoneytanzania"},
EGP:{name:"Egypt",flag:"🇪🇬",min:20,quick:[50,100,500,1000],options:"card"},
ZMW:{name:"Zambia",flag:"🇿🇲",min:10,quick:[20,50,100,500],options:"card"},
INR:{name:"India",flag:"🇮🇳",min:50,quick:[100,500,1000,5000],options:"card,applepay"}};
const GIFTCARDS={"PaysafeCard":1405,"Steam":1375,"Apple (iTunes)":1329,"Vanilla":1215,"Razer Gold":1196,"CVS Pharmacy":1120,"Dollar General":1120,"Macys":1120,"Chime":1071,"Footlocker":1031,"Xbox":1025,"Google Play":1004,"Sephora":945,"Visa":856};

function makeId(prefix){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let code='';for(let i=0;i<6;i++)code+=chars[Math.floor(Math.random()*chars.length)];const id=prefix+'-'+code;return orders.find(o=>o.id===id)?makeId(prefix):id}
function signUser(u){return jwt.sign({phoneEmail:u.phoneEmail,name:u.name},JWT_SECRET,{expiresIn:'30d'})}
function authUser(req){try{const t=(req.headers.authorization||'').replace('Bearer ','');return t?jwt.verify(t,JWT_SECRET):null}catch(e){return null}}
function safeOrder(o){const s={...o};delete s.cardCode;delete s.cardImage;return s}
function ensureBonus(u){if(!u.bonus||typeof u.bonus!=='object')u.bonus={};const b=u.bonus;b.available=Number(b.available)||0;b.pending=Number(b.pending)||0;b.totalEarned=Number(b.totalEarned)||0;b.totalUsed=Number(b.totalUsed)||0;b.history=Array.isArray(b.history)?b.history:[];b.notifications=Array.isArray(b.notifications)?b.notifications:[];return b}
function repairBonusFromHistory(u){ensureBonus(u);users.filter(x=>x.referredBy===u.phoneEmail).forEach(f=>{ensureBonus(f);const fb=f.bonus.history.find(h=>h.type==='friend_bonus');if(fb&&!u.bonus.history.find(h=>h.type==='referrer_bonus'&&h.orderId===fb.orderId)){addBonusHistory(u,'referrer_bonus',REFERRER_BONUS,'available',fb.orderId,'Your referral completed a first transaction');addNotification(u,'Referral bonus earned',`₦${REFERRER_BONUS} bonus added to your CvaPay wallet.`)}});if(u.bonus.history.length){const earned=u.bonus.history.filter(h=>h.type==='friend_bonus'||h.type==='referrer_bonus').reduce((s,h)=>s+Number(h.amount||0),0);const available=u.bonus.history.reduce((s,h)=>s+Number(h.amount||0),0);u.bonus.totalEarned=earned;u.bonus.available=Math.max(0,available)}}
function makeReferralCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let c='';for(let i=0;i<6;i++)c+=chars[Math.floor(Math.random()*chars.length)];const code='CVA-'+c;return users.find(u=>u.referralCode===code)?makeReferralCode():code}
function ensureReferralCode(u){ensureBonus(u);if(!u.referralCode)u.referralCode=makeReferralCode();return u.referralCode}
function addNotification(u,title,message){ensureBonus(u);u.bonus.notifications.unshift({id:Date.now()+Math.random(),title,message,read:false,createdAt:new Date().toISOString()});u.bonus.notifications=u.bonus.notifications.slice(0,50)}
function addBonusHistory(u,type,amount,status,orderId,description){ensureBonus(u);u.bonus.history.unshift({id:Date.now()+Math.random(),type,amount,status,orderId:orderId||'',description,createdAt:new Date().toISOString()})}
function publicUser(u){ensureReferralCode(u);const isEmail=String(u.phoneEmail||'').includes('@');return{name:u.name,phoneEmail:u.phoneEmail,email:isEmail?u.phoneEmail:'',phone:isEmail?'':u.phoneEmail,profileImage:u.profileImage||'',photo:u.profileImage||'',referralCode:u.referralCode,referralLink:'https://cvapay.online/?ref='+u.referralCode,bonusAvailable:u.bonus.available,bonusPending:u.bonus.pending,unreadNotifications:u.bonus.notifications.filter(n=>!n.read).length}}
function maskAccount(a){a=String(a||'');return a.length>4?'******'+a.slice(-4):a}

const pool=process.env.DATABASE_URL?new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}}):null;
let orders=[],users=[],otps={},resetOtps={};
async function saveOrder(order){if(!pool||!order)return;try{await pool.query(`insert into app_orders(id,data,status,updated_at) values($1,$2,$3,now()) on conflict(id) do update set data=$2,status=$3,updated_at=now()`,[order.id,JSON.stringify(order),order.status])}catch(e){console.log('[DB SAVE ORDER]',e.message)}}
async function saveUser(u){if(!pool||!u)return;ensureReferralCode(u);try{await pool.query(`insert into app_users(phone_email,name,password,profile_image,beneficiaries,referral_code,referred_by,bonus) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict(phone_email) do update set name=$2,password=$3,profile_image=$4,beneficiaries=$5,referral_code=$6,referred_by=$7,bonus=$8`,[u.phoneEmail,u.name,u.password,u.profileImage||'',JSON.stringify(u.beneficiaries||[]),u.referralCode,u.referredBy||'',JSON.stringify(u.bonus)])}catch(e){console.log('[DB SAVE USER]',e.message)}}
async function loadData(){if(!pool)return;try{
await pool.query(`alter table app_users add column if not exists profile_image text default ''`);
await pool.query(`alter table app_users add column if not exists beneficiaries jsonb default '[]'`);
await pool.query(`alter table app_users add column if not exists referral_code text default ''`);
await pool.query(`alter table app_users add column if not exists referred_by text default ''`);
await pool.query(`alter table app_users add column if not exists bonus jsonb default '{}'`);
const o=await pool.query(`select data from app_orders order by created_at asc`);orders=o.rows.map(r=>r.data);
const u=await pool.query(`select phone_email,name,password,profile_image,beneficiaries,referral_code,referred_by,bonus from app_users`);
users=u.rows.map(r=>({phoneEmail:r.phone_email,name:r.name,password:r.password,profileImage:r.profile_image||'',beneficiaries:r.beneficiaries||[],referralCode:r.referral_code||'',referredBy:r.referred_by||'',bonus:r.bonus||{}}));
for(const user of users){ensureReferralCode(user);repairBonusFromHistory(user);await saveUser(user)}
console.log(`[DB] orders=${orders.length} users=${users.length}`);
}catch(e){console.log('[DB LOAD]',e.message)}}
setInterval(()=>orders.forEach(saveOrder),30000);

async function applyBonusToOrder(req,order){
  if(!req.body.useBonus||!order.owner)return 0;
  const u=users.find(x=>x.phoneEmail===order.owner);if(!u)return 0;
  ensureBonus(u);
  const used=Math.min(Number(u.bonus.available||0),Number(order.amountNGN||0));
  if(used<=0)return 0;
  u.bonus.available-=used;u.bonus.totalUsed+=used;
  order.baseAmountNGN=order.amountNGN;order.bonusUsed=used;order.amountNGN+=used;
  addBonusHistory(u,'used',-used,'used',order.id,'Bonus added to receiver amount');
  addNotification(u,'Bonus used',`₦${used.toLocaleString()} bonus was added to order ${order.id}.`);
  await saveUser(u);return used;
}
async function refundBonus(order){
  if(!order||!order.bonusUsed||order.bonusRefunded||!order.owner)return;
  const u=users.find(x=>x.phoneEmail===order.owner);if(!u)return;
  ensureBonus(u);u.bonus.available+=order.bonusUsed;u.bonus.totalUsed=Math.max(0,u.bonus.totalUsed-order.bonusUsed);
  order.bonusRefunded=true;
  addBonusHistory(u,'refund',order.bonusUsed,'available',order.id,'Bonus refunded because order was cancelled');
  addNotification(u,'Bonus refunded',`₦${order.bonusUsed.toLocaleString()} bonus was returned to your wallet.`);
  await saveUser(u);await saveOrder(order);
}
async function awardReferralBonus(order){
  try{
    if(!order||!order.owner||Number(order.baseAmountNGN||order.amountNGN)<REFERRAL_MIN_NGN)return;
    const friend=users.find(u=>u.phoneEmail===order.owner);
    if(!friend||!friend.referredBy||friend.referredBy===friend.phoneEmail)return;
    ensureBonus(friend);
    if(friend.bonus.history.find(h=>h.type==='friend_bonus'))return;
    const referrer=users.find(u=>u.phoneEmail===friend.referredBy);
    if(!referrer)return;
    ensureBonus(referrer);
    friend.bonus.available+=FRIEND_BONUS;friend.bonus.totalEarned+=FRIEND_BONUS;
    addBonusHistory(friend,'friend_bonus',FRIEND_BONUS,'available',order.id,'Welcome referral bonus');
    addNotification(friend,'Bonus earned',`₦${FRIEND_BONUS} bonus added to your CvaPay wallet.`);
    referrer.bonus.available+=REFERRER_BONUS;referrer.bonus.totalEarned+=REFERRER_BONUS;
    addBonusHistory(referrer,'referrer_bonus',REFERRER_BONUS,'available',order.id,'Your referral completed a first transaction');
    addNotification(referrer,'Referral bonus earned',`₦${REFERRER_BONUS} bonus added to your CvaPay wallet.`);
    await saveUser(friend);await saveUser(referrer);
    sendWhatsApp(`REFERRAL BONUS PAID\nReferrer: ${referrer.name} +₦${REFERRER_BONUS}\nFriend: ${friend.name} +₦${FRIEND_BONUS}\nOrder: ${order.id}`);
  }catch(e){console.log('[REFERRAL BONUS]',e.message)}
}
async function notifyOrderOwner(order,title,message){
  const owner=users.find(u=>u.phoneEmail===order.owner);
  if(owner){addNotification(owner,title,message);await saveUser(owner)}
}
async function failOrder(order,reason){
  if(!order||["paid_card","payout_processing","payout_sent"].includes(order.status))return false;
  order.status="payment_not_received";
  order.declineReason=reason||"Payment was not completed. Please try again.";
  await refundBonus(order);
  await saveOrder(order);
  await notifyOrderOwner(order,'Payment failed',`Order ${order.id}: ${order.declineReason}`);
  sendTxEmail(order,'CvaPay Payment Failed: '+order.id,'Payment Not Completed',order.declineReason);
  sendWhatsApp(`PAYMENT FAILED Order ${order.id}\nReason: ${order.declineReason}`);
  return true;
}

function requireAdmin(req,res,next){const pwd=req.headers['x-admin-password']||req.body?.adminPassword||req.body?.adminKey;
if(ADMIN_PASSWORD&&pwd&&pwd.length===ADMIN_PASSWORD.length&&crypto.timingSafeEqual(Buffer.from(pwd),Buffer.from(ADMIN_PASSWORD)))return next();
return res.status(401).json({error:"Unauthorized - Admin only"})}
app.get('/admin.html',(req,res)=>res.status(404).send('Not found'));
app.get('/admin',(req,res)=>res.status(404).send('Not found'));
app.use(express.static(path.join(__dirname,'public')));

let rates={XAF:2.25},marketRates={XAF:2.28},liveRate=2.25,marketRate=2.28,liveRateUpdatedAt=null,liveRateSource="fallback",cbnUsdNgn=null,usdXaf=null;
async function fetchLiveRate(){try{
const r=await axios.get('https://open.er-api.com/v6/latest/USD',{timeout:8000});
const all=r.data?.rates,usdNgn=all?.NGN;if(!usdNgn||!all?.XAF)throw new Error('Missing rates');
const xafMarket=usdNgn/all.XAF;if(xafMarket<2.05||xafMarket>2.65)return liveRate;
cbnUsdNgn=usdNgn;usdXaf=all.XAF;
for(const code of Object.keys(CURRENCIES)){if(!all[code])continue;const market=usdNgn/all[code];
marketRates[code]=parseFloat(market.toFixed(6));
rates[code]=code==="XAF"?parseFloat((market-MARGIN_NGN).toFixed(4)):parseFloat((market*(1-MARGIN_PCT)).toFixed(6))}
marketRate=marketRates.XAF;liveRate=rates.XAF;liveRateUpdatedAt=new Date().toISOString();liveRateSource="usd-cross-auto";
}catch(e){console.log('[RATE]',e.message)}return liveRate}
fetchLiveRate();setInterval(fetchLiveRate,60000);

async function sendWhatsApp(msg){
try{if(TELEGRAM_BOT_TOKEN&&TELEGRAM_CHAT_ID)await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,{chat_id:TELEGRAM_CHAT_ID,text:msg},{timeout:8000})}catch(e){}
if(!CALLMEBOT_APIKEY)return;
try{await axios.get(`https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_APIKEY}`,{timeout:10000})}catch(e){}}
async function sendOtpEmail(email,code){
await axios.post('https://api.resend.com/emails',
{from:EMAIL_FROM,to:[email],subject:'Your CvaPay code: '+code,
html:`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto"><div style="background:#0a1a2e;color:#fff;padding:24px;border-radius:14px 14px 0 0"><h1 style="margin:0">CvaPay</h1><p style="color:#9aa8bc;margin:6px 0 0">PAY • TRANSFER • GROW</p></div><div style="border:1px solid #e8eaee;border-top:0;padding:24px;border-radius:0 0 14px 14px"><h2>Your CvaPay code</h2><p>Your code is:</p><h1 style="letter-spacing:8px;color:#0a7a42">${code}</h1><p>Expires in 10 minutes. If you did not request this, ignore this email.</p><p style="color:#888;font-size:13px">Need help? WhatsApp +237 689352097 or support@cvapay.online</p></div></div>`},
{headers:{Authorization:`Bearer ${RESEND_API_KEY}`},timeout:10000})}
async function sendWelcomeEmail(user){
if(!RESEND_API_KEY||!user.phoneEmail.includes('@'))return;
try{await axios.post('https://api.resend.com/emails',
{from:EMAIL_FROM,to:[user.phoneEmail],subject:'Welcome to CvaPay 🎉',
html:`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto"><div style="background:#0a1a2e;color:#fff;padding:24px;border-radius:14px 14px 0 0"><h1 style="margin:0">CvaPay</h1><p style="color:#9aa8bc;margin:6px 0 0">PAY • TRANSFER • GROW</p></div><div style="border:1px solid #e8eaee;border-top:0;padding:24px;border-radius:0 0 14px 14px"><h2 style="color:#0a7a42;margin-top:0">Welcome, ${user.name} 🎉</h2><p>Your CvaPay account is ready. You can now send money to Nigerian bank accounts and sell gift cards securely.</p><p style="text-align:center;margin:24px 0"><a href="https://cvapay.online" style="background:#00b96f;color:#fff;text-decoration:none;padding:14px 28px;border-radius:12px;font-weight:bold">Open CvaPay</a></p><p style="color:#888;font-size:13px">Need help? WhatsApp +237 689352097 or support@cvapay.online</p></div></div>`},
{headers:{Authorization:`Bearer ${RESEND_API_KEY}`},timeout:10000})}catch(e){console.log('[WELCOME EMAIL]',e.message)}}
async function sendTxEmail(order,subject,heading,message){
if(!RESEND_API_KEY||!order||!order.senderEmail||!order.senderEmail.includes('@'))return;
const amt=Number(order.amountSend||order.amountXAF).toLocaleString();
const html=`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
<div style="background:#0a1a2e;color:#fff;padding:24px;border-radius:14px 14px 0 0">
<h1 style="margin:0">CvaPay</h1><p style="color:#9aa8bc;margin:6px 0 0">PAY • TRANSFER • GROW</p></div>
<div style="border:1px solid #e8eaee;border-top:0;padding:24px;border-radius:0 0 14px 14px">
<h2 style="color:#0a7a42;margin-top:0">${heading}</h2>
<p>Hello ${order.senderName||'Customer'},</p><p>${message}</p>
<table style="width:100%;border-collapse:collapse;font-size:14px">
<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888">Order ID</td><td style="padding:10px;border-bottom:1px solid #eee;text-align:right"><b>${order.id}</b></td></tr>
<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888">You Send</td><td style="padding:10px;border-bottom:1px solid #eee;text-align:right"><b>${order.type==='giftcard'?'$':''}${amt} ${order.type==='giftcard'?order.cardBrand:order.currency}</b></td></tr>
<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888">Receiver Gets</td><td style="padding:10px;border-bottom:1px solid #eee;text-align:right"><b style="color:#0a7a42">${Number(order.amountNGN).toLocaleString()} NGN</b></td></tr>
<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888">Receiver</td><td style="padding:10px;border-bottom:1px solid #eee;text-align:right"><b>${order.receiverName}</b></td></tr>
<tr><td style="padding:10px;color:#888">Bank</td><td style="padding:10px;text-align:right"><b>${order.receiverBankName||''} ${maskAccount(order.receiverAccount)}</b></td></tr>
</table>
<p style="text-align:center;margin:24px 0"><a href="https://cvapay.online" style="background:#00b96f;color:#fff;text-decoration:none;padding:14px 28px;border-radius:12px;font-weight:bold">Track on CvaPay</a></p>
<p style="color:#888;font-size:13px">Need help? WhatsApp +237 689352097 or support@cvapay.online<br>Thank you for using CvaPay.</p>
</div></div>`;
try{await axios.post('https://api.resend.com/emails',
{from:EMAIL_FROM,to:[order.senderEmail],subject,html},
{headers:{Authorization:`Bearer ${RESEND_API_KEY}`},timeout:10000});
console.log('[EMAIL SENT]',order.id,subject);
}catch(e){console.log('[EMAIL ERROR]',order.id,e.response?.data||e.message)}}

async function performPayout(order){
  if(order.status==="payout_sent")return{success:true,alreadySent:true};
  if(order.status==="payout_processing")return{success:false,error:"Payout already processing"};
  if(order.status!=="paid_card"&&order.status!=="admin_approved")return{success:false,error:"Order not paid yet: "+order.status};
  if(!order.verifiedManually&&!order.verifiedViaFlutterwave)return{success:false,error:"SAFETY BLOCK: Verify account first"};
  const prevStatus=order.status;
  order.status="payout_processing";await saveOrder(order);
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/transfers',
      {account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,
       narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},
      {headers:{Authorization:`Bearer ${FLW_SECRET}`},timeout:30000});
    order.flwTransferId=r.data?.data?.id||"";order.flwTransferStatus=r.data?.data?.status||"";
    order.status="payout_sent";order.paidAt=new Date().toISOString();await saveOrder(order);
    await awardReferralBonus(order);
    await notifyOrderOwner(order,'Money delivered',`Order ${order.id}: ₦${Number(order.amountNGN).toLocaleString()} was sent to ${order.receiverName}.`);
    sendTxEmail(order,'CvaPay Money Delivered: '+order.id,'Money Delivered','The receiver bank account has been credited successfully.');
    sendWhatsApp(`AUTO PAYOUT SENT Order ${order.id}\n${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    return{success:true};
  }catch(e){
    order.status=prevStatus;order.payoutError=e.response?.data?.message||e.message;await saveOrder(order);
    sendWhatsApp(`⚠️ AUTO PAYOUT FAILED Order ${order.id}\n${order.amountNGN} NGN to ${order.receiverName}\nReason: ${order.payoutError}\nCheck Flutterwave NGN balance, then payout manually from admin.`);
    return{success:false,error:"Payout failed",details:e.response?.data||e.message};
  }
}
async function autoPayoutTransfer(order){
  if(order.type==="giftcard")return{success:false,error:"Gift cards are manual"};
  return performPayout(order);
}

app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/currencies',(req,res)=>res.json(Object.entries(CURRENCIES).map(([code,c])=>({code,...c,rate:rates[code]||null,marketRate:marketRates[code]||null}))));
app.get('/giftcards',(req,res)=>res.json(Object.entries(GIFTCARDS).map(([name,rate])=>({name,rate}))));
app.get('/rate',(req,res)=>{const from=String(req.query.from||"XAF").toUpperCase();
if(!CURRENCIES[from])return res.status(400).json({error:"Currency not enabled"});
res.json({from,to:"NGN",rate:rates[from],marketRate:marketRates[from],updatedAt:liveRateUpdatedAt,live:true,source:liveRateSource,cbnUsdNgn,usdXaf,min:CURRENCIES[from].min,quick:CURRENCIES[from].quick})});
app.get('/rate/refresh',rateLimit(30),requireAdmin,async(req,res)=>{await fetchLiveRate();res.json({refreshed:true,rates,marketRates,updatedAt:liveRateUpdatedAt})});
app.get('/sitemap.xml',(req,res)=>{res.type('application/xml');res.send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://cvapay.online/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url></urlset>`)});
app.get('/robots.txt',(req,res)=>{res.type('text/plain');res.send(`User-agent: *\nAllow: /\n\nSitemap: https://cvapay.online/sitemap.xml`)});

app.post('/auth/signup',rateLimit(10),async(req,res)=>{
const name=(req.body.name||"").trim(),phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase(),password=req.body.password||"";
const referralCode=String(req.body.referralCode||req.body.ref||"").trim().toUpperCase();
if(!name||!phoneEmail||!password)return res.status(400).json({error:"Fill all fields"});
if(password.length<6)return res.status(400).json({error:"Password must be at least 6 characters"});
if(users.find(u=>u.phoneEmail===phoneEmail))return res.status(400).json({error:"Account already exists. Please Sign In."});
const code=String(crypto.randomInt(100000,1000000));
otps[phoneEmail]={code,name,password,referralCode,time:Date.now(),tries:0};
const isEmail=phoneEmail.includes('@');
if(isEmail&&RESEND_API_KEY){
try{await sendOtpEmail(phoneEmail,code);
return res.json({success:true,phoneEmail,message:"Code sent to your email"});
}catch(e){console.log('[OTP EMAIL]',e.response?.data||e.message);
return res.status(500).json({error:"Could not send email code. Try again."})}}
res.json({success:true,phoneEmail,message:"Code sent",autoFillCode:code})});
app.post('/auth/verify',rateLimit(20),async(req,res)=>{
const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase(),code=String(req.body.code||"").trim(),o=otps[phoneEmail];
if(!o)return res.status(400).json({error:"No code requested. Sign up again."});
if(Date.now()-o.time>10*60*1000){delete otps[phoneEmail];return res.status(400).json({error:"Code expired, sign up again"})}
if(o.code!==code){o.tries++;if(o.tries>=5)delete otps[phoneEmail];
return res.status(400).json({error:"Wrong code"})}
if(users.find(u=>u.phoneEmail===phoneEmail))return res.status(400).json({error:"Account already exists. Please Sign In."});
const referrer=o.referralCode?users.find(u=>ensureReferralCode(u)===o.referralCode&&u.phoneEmail!==phoneEmail):null;
const user={name:o.name,phoneEmail,password:await bcrypt.hash(o.password,10),profileImage:'',beneficiaries:[],referralCode:makeReferralCode(),referredBy:referrer?referrer.phoneEmail:'',bonus:{available:0,pending:0,totalEarned:0,totalUsed:0,history:[],notifications:[]}};
users.push(user);await saveUser(user);delete otps[phoneEmail];
if(referrer){addNotification(referrer,'New referral',`${user.name} joined CvaPay using your referral code.`);await saveUser(referrer)}
sendWelcomeEmail(user);
sendWhatsApp(`New CvaPay User: ${o.name} (${phoneEmail})${referrer?' Referred by '+referrer.name:''}`);
res.json({success:true,token:signUser(user),user:publicUser(user)})});
app.post('/auth/login',rateLimit(20),async(req,res)=>{
const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase(),password=req.body.password||"";
const u=users.find(x=>x.phoneEmail===phoneEmail);
if(!u)return res.status(400).json({error:"Wrong phone/email or password"});
const ok=u.password.startsWith('$2')?await bcrypt.compare(password,u.password):u.password===password;
if(!ok)return res.status(400).json({error:"Wrong phone/email or password"});
if(!u.password.startsWith('$2'))u.password=await bcrypt.hash(password,10);
ensureReferralCode(u);repairBonusFromHistory(u);await saveUser(u);
res.json({success:true,token:signUser(u),user:publicUser(u)})});
app.post('/auth/forgot',rateLimit(10),async(req,res)=>{
const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
const u=users.find(x=>x.phoneEmail===phoneEmail);
if(!u||!phoneEmail.includes('@')||!RESEND_API_KEY)return res.json({success:true,message:"If this email has an account, a code has been sent."});
const code=String(crypto.randomInt(100000,1000000));
resetOtps[phoneEmail]={code,time:Date.now(),tries:0};
try{await sendOtpEmail(phoneEmail,code)}catch(e){console.log('[RESET EMAIL]',e.response?.data||e.message);return res.status(500).json({error:"Could not send code. Try again."})}
res.json({success:true,message:"If this email has an account, a code has been sent."})});
app.post('/auth/reset',rateLimit(20),async(req,res)=>{
const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
const code=String(req.body.code||"").trim(),password=req.body.password||"";
if(password.length<6)return res.status(400).json({error:"Password must be at least 6 characters"});
const o=resetOtps[phoneEmail];
if(!o)return res.status(400).json({error:"No code requested. Tap Forgot Password again."});
if(Date.now()-o.time>10*60*1000){delete resetOtps[phoneEmail];return res.status(400).json({error:"Code expired, request a new one"})}
if(o.code!==code){o.tries++;if(o.tries>=5)delete resetOtps[phoneEmail];
return res.status(400).json({error:"Wrong code"})}
const u=users.find(x=>x.phoneEmail===phoneEmail);
if(!u)return res.status(404).json({error:"Account not found"});
u.password=await bcrypt.hash(password,10);await saveUser(u);delete resetOtps[phoneEmail];
res.json({success:true,message:"Password changed. Please login."})});
app.get('/auth/me',async(req,res)=>{const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);if(!u)return res.status(404).json({error:"Account not found"});
ensureReferralCode(u);repairBonusFromHistory(u);await saveUser(u);
res.json({success:true,user:publicUser(u)})});
async function profileImageHandler(req,res){
const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);if(!u)return res.status(404).json({error:"Account not found"});
const img=String(req.body.profileImage||req.body.photo||req.body.image||'');
if(img&&img.indexOf(';base64,')<0)return res.status(400).json({error:"Invalid image"});
if(img.length>2000000)return res.status(400).json({error:"Image too large"});
u.profileImage=img;await saveUser(u);
res.json({success:true,user:publicUser(u)})}
app.post('/auth/profile-image',profileImageHandler);
app.patch('/auth/profile',profileImageHandler);
app.post('/auth/profile',profileImageHandler);
app.delete('/auth/account',async(req,res)=>{
const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const idx=users.findIndex(x=>x.phoneEmail===a.phoneEmail);
if(idx===-1)return res.status(404).json({error:"Account not found"});
users.splice(idx,1);
orders.forEach(o=>{if(o.owner===a.phoneEmail)o.owner=''});
if(pool){try{await pool.query(`delete from app_users where phone_email=$1`,[a.phoneEmail])}catch(e){}}
sendWhatsApp(`Account deleted: ${a.phoneEmail}`);
res.json({success:true,message:"Account deleted"})});

app.get('/referrals/me',async(req,res)=>{
const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);if(!u)return res.status(404).json({error:"Account not found"});
ensureReferralCode(u);repairBonusFromHistory(u);await saveUser(u);
const myReferrals=users.filter(x=>x.referredBy===u.phoneEmail).map(x=>{
ensureBonus(x);
const completed=x.bonus.history.some(h=>h.type==='friend_bonus');
return{name:x.name,status:completed?'completed':'joined',bonusEarned:completed?REFERRER_BONUS:0}});
res.json({success:true,referralCode:u.referralCode,referralLink:'https://cvapay.online/?ref='+u.referralCode,
wallet:{available:u.bonus.available,pending:u.bonus.pending,totalEarned:u.bonus.totalEarned,totalUsed:u.bonus.totalUsed},
stats:{friendsJoined:myReferrals.length,completed:myReferrals.filter(r=>r.status==='completed').length,totalEarned:u.bonus.totalEarned},
referrals:myReferrals,history:u.bonus.history,notifications:u.bonus.notifications,
rules:{referrerBonus:REFERRER_BONUS,friendBonus:FRIEND_BONUS,minimumNGN:REFERRAL_MIN_NGN}})});
app.post('/referrals/notifications/read',async(req,res)=>{
const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);if(!u)return res.status(404).json({error:"Account not found"});
ensureBonus(u);u.bonus.notifications.forEach(n=>n.read=true);await saveUser(u);
res.json({success:true})});

app.get('/banks-ng',async(req,res)=>{try{const r=await axios.get('https://api.flutterwave.com/v3/banks/NG',{headers:{Authorization:`Bearer ${FLW_SECRET}`}});res.json(r.data.data)}catch(e){res.status(500).json({error:"Could not load banks"})}});
app.post('/resolve-account',rateLimit(60),async(req,res)=>{
const account_number=String(req.body.account_number||"").trim(),bank_code=String(req.body.account_bank||req.body.bank_code||"").trim();
if(account_number.length!==10)return res.status(400).json({error:"Enter 10-digit account number"});
if(!bank_code)return res.status(400).json({error:"Pick a bank first"});
try{const r=await axios.post('https://api.flutterwave.com/v3/accounts/resolve',{account_number,account_bank:bank_code},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
res.json({success:true,account_name:r.data?.data?.account_name||"Unknown",account_number,account_bank:bank_code});
}catch(e){res.status(400).json({success:false,error:"Account not found. Check number and bank."})}});

app.post('/create-order',rateLimit(30),async(req,res)=>{
const{senderName,senderPhone,senderEmail,receiverName,receiverAccount,receiverBankCode,receiverBankName,verifiedName}=req.body;
const currency=String(req.body.currency||"XAF").toUpperCase(),amountSend=Number(req.body.amountSend||req.body.amountXAF),owner=authUser(req);
if(!CURRENCIES[currency])return res.status(400).json({error:"Currency not enabled"});
if(!rates[currency])return res.status(503).json({error:"Rate loading, try again in 1 minute"});
if(!amountSend||!receiverAccount||!receiverBankCode)return res.status(400).json({error:"Missing fields"});
if(!receiverName||!receiverName.trim())return res.status(400).json({error:"Please verify account first"});
if(amountSend<CURRENCIES[currency].min)return res.status(400).json({error:`Minimum is ${CURRENCIES[currency].min} ${currency}`});
const rate=rates[currency],amountNGN=Math.floor(amountSend*rate),finalReceiverName=(verifiedName||receiverName).trim();
if(amountNGN>5000000)return res.status(400).json({error:"Amount too large. Contact support on WhatsApp."});
const order={id:makeId("CVA"),type:"transfer",receiptId:makeId("RCP"),senderName,senderPhone,senderEmail:senderEmail||"",owner:owner?owner.phoneEmail:"",receiverName:finalReceiverName,receiverAccount:String(receiverAccount).trim(),receiverBankCode,receiverBankName:receiverBankName||"",currency,amountSend,amountXAF:amountSend,amountNGN,baseAmountNGN:amountNGN,bonusUsed:0,rate,fee:0,status:"waiting_payment",createdAt:new Date().toISOString(),declineReason:"",paidAt:null,verifiedManually:false,verifiedViaFlutterwave:true,verifiedName:finalReceiverName,payMethod:"Card",flwTxRef:"",flwId:""};
await applyBonusToOrder(req,order);
orders.push(order);await saveOrder(order);
sendTxEmail(order,'CvaPay Order Created: '+order.id,'Order Created','Your transfer order has been created. Please complete payment to continue.');
sendWhatsApp(`New Order ${order.id}\n${senderName} (${senderPhone}) sends ${amountSend} ${currency}\nReceiver: ${finalReceiverName} - ${receiverAccount} gets ${order.amountNGN} NGN @ ${rate}${order.bonusUsed?`\nBonus added: ₦${order.bonusUsed}`:''}\nWaiting for payment.`);
res.json({success:true,order:safeOrder(order)})});

app.post('/giftcard/create',rateLimit(20),async(req,res)=>{
const{senderName,senderPhone,senderEmail,receiverName,receiverAccount,receiverBankCode,receiverBankName,verifiedName,cardBrand,cardCode,cardImage}=req.body;
const amountSend=Number(req.body.amountUSD),owner=authUser(req);
if(!GIFTCARDS[cardBrand])return res.status(400).json({error:"Card not accepted"});
if(!amountSend||amountSend<10)return res.status(400).json({error:"Minimum gift card is $10"});
if(amountSend>1000)return res.status(400).json({error:"Maximum gift card is $1000 per order"});
if(!cardCode||String(cardCode).trim().length<6)return res.status(400).json({error:"Enter gift card code"});
if(!receiverAccount||!receiverBankCode||!receiverName)return res.status(400).json({error:"Verify your bank account first"});
const rate=GIFTCARDS[cardBrand],amountNGN=Math.floor(amountSend*rate),finalReceiverName=(verifiedName||receiverName).trim();
const order={id:makeId("GC"),type:"giftcard",receiptId:makeId("RCP"),senderName,senderPhone,senderEmail:senderEmail||"",owner:owner?owner.phoneEmail:"",receiverName:finalReceiverName,receiverAccount:String(receiverAccount).trim(),receiverBankCode,receiverBankName:receiverBankName||"",currency:"USD",amountSend,amountXAF:amountSend,amountNGN,baseAmountNGN:amountNGN,bonusUsed:0,rate,fee:0,status:"giftcard_pending",createdAt:new Date().toISOString(),declineReason:"",paidAt:null,verifiedManually:false,verifiedViaFlutterwave:true,verifiedName:finalReceiverName,payMethod:"Gift Card",cardBrand,cardCode:String(cardCode).trim(),cardImage:cardImage||"",flwTxRef:"",flwId:""};
await applyBonusToOrder(req,order);
orders.push(order);await saveOrder(order);
sendTxEmail(order,'CvaPay Gift Card Submitted: '+order.id,'Gift Card Submitted','We received your gift card and are verifying it. This usually takes 5-30 minutes.');
sendWhatsApp(`GIFT CARD ORDER ${order.id}\n${senderName} (${senderPhone})\n${cardBrand} $${amountSend} @ ${rate} = ${order.amountNGN} NGN${order.bonusUsed?`\nBonus added: ₦${order.bonusUsed}`:''}\nReceiver: ${finalReceiverName} - ${receiverAccount}`);
res.json({success:true,order:safeOrder(order)})});

app.post('/pay-card/init',async(req,res)=>{
const{orderId,payerEmail,payerName,payerPhone}=req.body,order=orders.find(o=>o.id===orderId);
if(!order)return res.status(404).json({error:"Order not found"});
if(!["waiting_payment","waiting_card_payment"].includes(order.status))return res.status(400).json({error:"Order cannot be paid now: "+order.status});
if(!FLW_PUBLIC)return res.status(500).json({error:"FLUTTERWAVE_PUBLIC_KEY not set in Render"});
const currency=order.currency||"XAF",amount=order.amountSend||order.amountXAF,tx_ref=order.id+'-'+Date.now();
order.flwTxRef=tx_ref;order.status="waiting_card_payment";await saveOrder(order);
res.json({success:true,config:{public_key:FLW_PUBLIC,tx_ref,amount,currency,payment_options:CURRENCIES[currency]?.options||"card",customer:{email:payerEmail||"customer@cvapay.online",name:payerName||order.senderName||"CvaPay Customer",phone_number:payerPhone||order.senderPhone||""},customizations:{title:"CvaPay",description:`Pay ${amount} ${currency} for ${order.amountNGN} NGN`},meta:{orderId:order.id}}})});

app.post('/pay-card/verify',async(req,res)=>{
const{orderId,transaction_id}=req.body,order=orders.find(o=>o.id===orderId);
if(!order)return res.status(404).json({error:"Order not found"});
if(order.status==="payout_sent"||order.status==="payout_processing")return res.json({success:true,status:order.status,order:safeOrder(order)});
if(order.status==="paid_card"){
  const payout=await autoPayoutTransfer(order);
  return res.json({success:true,status:order.status,payout,order:safeOrder(order)});
}
if(!transaction_id){
  await failOrder(order,"Payment was not completed. Please try again.");
  return res.json({success:false,status:order.status,order:safeOrder(order)});
}
try{const r=await axios.get(`https://api.flutterwave.com/v3/transactions/${transaction_id}/verify`,{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
const d=r.data?.data,currency=order.currency||"XAF",amount=order.amountSend||order.amountXAF;
const valid=d?.status==="successful"&&d?.tx_ref===order.flwTxRef&&Number(d?.amount)>=Number(amount)&&d?.currency===currency;
if(!valid){
  await failOrder(order,"Payment failed or was not completed on Flutterwave. Please try again.");
  return res.json({success:false,status:order.status,flwStatus:d?.status,order:safeOrder(order)});
}
order.status="paid_card";order.paidAt=new Date().toISOString();order.flwId=d.id;order.payMethod=d.payment_type||"Card";await saveOrder(order);
sendWhatsApp(`PAYMENT VERIFIED Order ${order.id}\n${amount} ${currency}\nAuto payout starting: ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
const payout=await autoPayoutTransfer(order);
res.json({success:true,status:order.status,payout,order:safeOrder(order)});
}catch(e){
  console.log('[VERIFY ERROR]',e.response?.data||e.message);
  res.status(500).json({error:"Verification failed. Please contact support if you were debited.",details:e.response?.data?.message||e.message});
}});

app.post('/pay-card/failed',async(req,res)=>{
const{orderId,transaction_id,reason}=req.body;
const order=orders.find(o=>o.id===orderId);
if(!order)return res.status(404).json({error:"Order not found"});
if(["paid_card","payout_processing","payout_sent"].includes(order.status)){
  return res.json({success:true,status:order.status,order:safeOrder(order)});
}
if(transaction_id){
  try{
    const r=await axios.get(`https://api.flutterwave.com/v3/transactions/${transaction_id}/verify`,
      {headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const d=r.data?.data,currency=order.currency||"XAF",amount=order.amountSend||order.amountXAF;
    if(d?.status==="successful"&&d?.tx_ref===order.flwTxRef&&Number(d?.amount)>=Number(amount)&&d?.currency===currency){
      order.status="paid_card";order.paidAt=new Date().toISOString();order.flwId=d.id;order.payMethod=d.payment_type||"Card";
      await saveOrder(order);
      const payout=await autoPayoutTransfer(order);
      return res.json({success:true,status:order.status,payout,order:safeOrder(order)});
    }
  }catch(e){console.log('[PAYMENT FAILED CHECK]',e.response?.data||e.message)}
}
await failOrder(order,reason||"Payment was cancelled or not completed. Please try again.");
res.json({success:true,status:order.status,order:safeOrder(order)});
});

function myOrdersFor(u){return orders.filter(o=>o.owner===u.phoneEmail.toLowerCase())}
app.get('/my-orders',(req,res)=>{const u=authUser(req);if(!u)return res.status(401).json({error:"Login first"});
res.json(myOrdersFor(u).slice().reverse().map(safeOrder))});
app.delete('/my-orders/:id',async(req,res)=>{
const u=authUser(req);if(!u)return res.status(401).json({error:"Login first"});
const idx=orders.findIndex(o=>o.id===req.params.id);
if(idx===-1)return res.status(404).json({error:"Order not found"});
if(!myOrdersFor(u).find(o=>o.id===req.params.id))return res.status(403).json({error:"This order is not yours"});
if(['paid_card','admin_approved','payout_processing','payout_sent'].includes(orders[idx].status))return res.status(400).json({error:"Paid order in processing cannot be deleted. Contact support."});
await refundBonus(orders[idx]);
orders.splice(idx,1);
if(pool){try{await pool.query(`delete from app_orders where id=$1`,[req.params.id])}catch(e){}}
res.json({success:true,message:"Order deleted"})});

app.get('/beneficiaries',(req,res)=>{const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);res.json(u?.beneficiaries||[])});
app.post('/beneficiaries',async(req,res)=>{const a=authUser(req);if(!a)return res.status(401).json({error:"Login first"});
const u=users.find(x=>x.phoneEmail===a.phoneEmail);if(!u)return res.status(404).json({error:"User not found"});
u.beneficiaries=u.beneficiaries||[];
const b={id:Date.now(),name:req.body.name,account:req.body.account,bankCode:req.body.bankCode,bankName:req.body.bankName};
if(!b.name||!b.account||!b.bankCode)return res.status(400).json({error:"Missing fields"});
if(!u.beneficiaries.find(x=>x.account===b.account&&x.bankCode===b.bankCode))u.beneficiaries.push(b);
await saveUser(u);
res.json({success:true,beneficiaries:u.beneficiaries})});

function publicOrder(o){return{id:o.id,type:o.type||"transfer",cardBrand:o.cardBrand||"",receiptId:o.receiptId,status:o.status,declineReason:o.declineReason,currency:o.currency||"XAF",amountSend:o.amountSend||o.amountXAF,amountXAF:o.amountXAF,amountNGN:o.amountNGN,bonusUsed:o.bonusUsed||0,rate:o.rate,receiverName:o.receiverName,receiverAccount:maskAccount(o.receiverAccount),receiverBankName:o.receiverBankName,senderName:o.senderName,createdAt:o.createdAt,paidAt:o.paidAt,payMethod:o.payMethod}}
app.get('/payment-status/:orderId',(req,res)=>{const o=orders.find(x=>x.id===req.params.orderId);
if(!o)return res.status(404).json({error:"Not found"});res.json({status:o.status,order:publicOrder(o)})});
app.get('/track/:id',(req,res)=>{const o=orders.find(x=>x.id.toLowerCase()===String(req.params.id).toLowerCase());
if(!o)return res.status(404).json({error:"Order not found"});res.json({success:true,order:publicOrder(o)})});
app.get('/order/:id',(req,res)=>{const o=orders.find(x=>x.id.toLowerCase()===String(req.params.id).toLowerCase());
if(!o)return res.status(404).json({error:"Order not found"});res.json(publicOrder(o))});

app.post('/webhook/flutterwave',async(req,res)=>{
try{
const data=req.body?.data;
if(data?.status==="successful"&&data?.tx_ref&&data?.id){
const order=orders.find(o=>o.flwTxRef===data.tx_ref);
if(order&&order.type!=="giftcard"&&order.status!=="payout_sent"&&order.status!=="payout_processing"){
if(order.status==="paid_card"){
  await autoPayoutTransfer(order);
}else{
const r=await axios.get(`https://api.flutterwave.com/v3/transactions/${data.id}/verify`,{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
const d=r.data?.data,currency=order.currency||"XAF",amount=order.amountSend||order.amountXAF;
if(d?.status==="successful"&&d?.tx_ref===order.flwTxRef&&Number(d?.amount)>=Number(amount)&&d?.currency===currency){
order.status="paid_card";order.paidAt=new Date().toISOString();order.flwId=d.id;order.payMethod=d.payment_type||"Card";await saveOrder(order);
sendWhatsApp(`PAYMENT VERIFIED BY WEBHOOK Order ${order.id}. Auto payout starting.`);
await autoPayoutTransfer(order);
}else{
await failOrder(order,"Payment failed or was not completed on Flutterwave. Please try again.");
}}}}
if((data?.status==="failed"||req.body?.event==="charge.failed")&&data?.tx_ref){
  const failedOrder=orders.find(o=>o.flwTxRef===data.tx_ref);
  if(failedOrder)await failOrder(failedOrder,"Payment failed on Flutterwave. Please try again.");
}
res.json({ok:true});
}catch(e){console.log('[WEBHOOK]',e.message);res.json({ok:true})}});

async function doPayout(order,res){
const result=await performPayout(order);
if(result.success)return res.json({success:true,order:safeOrder(order)});
return res.status(500).json({error:result.error||"Payout failed",details:result.details||"",order:safeOrder(order)});
}
app.post('/admin-confirm',rateLimit(60),requireAdmin,async(req,res)=>{const o=orders.find(x=>x.id===req.body.orderId);if(!o)return res.status(404).json({error:"Not found"});doPayout(o,res)});
app.post('/admin/mark-paid',rateLimit(60),requireAdmin,async(req,res)=>{const o=orders.find(x=>x.id===req.body.orderId);if(!o)return res.status(404).json({error:"Not found"});doPayout(o,res)});
app.post('/admin-manual-verify',requireAdmin,async(req,res)=>{const o=orders.find(x=>x.id===req.body.orderId);if(!o)return res.status(404).json({error:"Not found"});
o.verifiedManually=true;o.verifiedName=req.body.verifiedName||"Verified manually";if(req.body.verifiedName)o.receiverName=req.body.verifiedName;
await saveOrder(o);res.json({success:true,order:safeOrder(o)})});
app.post('/admin/approve',requireAdmin,async(req,res)=>{const o=orders.find(x=>x.id===req.body.orderId);if(!o)return res.status(404).json({error:"Not found"});
if(o.status!=="giftcard_pending")return res.status(400).json({error:"Only pending gift cards can be approved. Current: "+o.status});
o.status="admin_approved";await saveOrder(o);
sendTxEmail(o,'CvaPay Gift Card Approved: '+o.id,'Gift Card Approved','Your gift card was approved. Payout is being processed.');
res.json({success:true,order:safeOrder(o)})});
async function declineOrder(req,res){const o=orders.find(x=>x.id===req.body.orderId);if(!o)return res.status(404).json({error:"Not found"});
if(["payout_sent","payout_processing","paid_card"].includes(o.status))return res.status(400).json({error:"Cannot decline a paid order: "+o.status});
o.status="payment_not_received";o.declineReason=req.body.reason||"Payment not received.";
await refundBonus(o);await saveOrder(o);
await notifyOrderOwner(o,'Order declined',`Order ${o.id}: ${o.declineReason}`);
sendTxEmail(o,'CvaPay Order Update: '+o.id,'Order Declined',o.declineReason);
res.json({success:true,order:safeOrder(o)})}
app.post('/admin/decline',requireAdmin,declineOrder);
app.post('/admin-decline',requireAdmin,declineOrder);
app.get('/admin/orders',rateLimit(300),requireAdmin,(req,res)=>res.json([...orders].reverse()));
app.get('/orders',rateLimit(300),requireAdmin,(req,res)=>res.json([...orders].reverse()));
app.post('/admin/rate',requireAdmin,(req,res)=>{const newRate=parseFloat(req.body.rate);
if(!newRate||newRate<2.05||newRate>2.65)return res.status(400).json({error:"Invalid rate"});
rates.XAF=newRate;liveRate=newRate;liveRateUpdatedAt=new Date().toISOString();liveRateSource="manual-admin";
res.json({success:true,rate:liveRate})});

app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
loadData().then(()=>app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`)));