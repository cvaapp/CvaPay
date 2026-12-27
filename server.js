const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json({limit:'8mb'}));

const PORT = process.env.PORT || 10000;
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const FLW_PUBLIC = process.env.FLUTTERWAVE_PUBLIC_KEY;
const MARGIN_NGN = Math.min(Math.max(parseFloat(process.env.MARGIN_NGN || "0.03"), 0), 0.10);
const MARGIN_PCT = 0.013;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const JWT_SECRET = process.env.JWT_SECRET || 'change-me';
const CALLMEBOT_APIKEY = process.env.CALLMEBOT_APIKEY || "";
const ADMIN_WHATSAPP = process.env.ADMIN_WHATSAPP || "237689352097";
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";
const USDT_RATE = Number(process.env.USDT_RATE_NGN || 1400);
const PROMOS = {WELCOME:5, CVAPAY10:10};

const CURRENCIES = {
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
  INR:{name:"India",flag:"🇮🇳",min:50,quick:[100,500,1000,5000],options:"card,applepay"}
};

const GIFTCARDS = {
  "PaysafeCard":1405,"Steam":1375,"Apple (iTunes)":1329,"Vanilla":1215,
  "Razer Gold":1196,"CVS Pharmacy":1120,"Dollar General":1120,"Macys":1120,
  "Chime":1071,"Footlocker":1031,"Xbox":1025,"Google Play":1004,
  "Sephora":945,"Visa":856
};

function signUser(u){return jwt.sign({phoneEmail:u.phoneEmail,name:u.name},JWT_SECRET,{expiresIn:'30d'});}
function authUser(req){try{const t=(req.headers.authorization||'').replace('Bearer ','');return t?jwt.verify(t,JWT_SECRET):null;}catch(e){return null;}}
function safeOrder(o){const s={...o};delete s.cardCode;delete s.cardImage;return s;}

const pool = process.env.DATABASE_URL ? new Pool({connectionString:process.env.DATABASE_URL, ssl:{rejectUnauthorized:false}}) : null;
let orders = [];
let users = [];
let otps = {};
let rateAlerts = [];
let waitlist = [];

async function saveOrder(order){
  if(!pool||!order) return;
  try{ await pool.query(`insert into app_orders(id,data,status,updated_at) values($1,$2,$3,now()) on conflict(id) do update set data=$2,status=$3,updated_at=now()`,[order.id,JSON.stringify(order),order.status]); }
  catch(e){ console.log('[DB SAVE ORDER FAILED]',e.message); }
}
async function saveUser(u){
  if(!pool||!u) return;
  try{ await pool.query(`insert into app_users(phone_email,name,password) values($1,$2,$3) on conflict(phone_email) do update set name=$2,password=$3`,[u.phoneEmail,u.name,u.password]); }
  catch(e){ console.log('[DB SAVE USER FAILED]',e.message); }
}
async function loadData(){
  if(!pool){ console.log('[DB] No DATABASE_URL, using memory only'); return; }
  try{
    const o = await pool.query(`select data from app_orders order by created_at asc`);
    orders = o.rows.map(r=>r.data);
    const u = await pool.query(`select phone_email,name,password from app_users`);
    users = u.rows.map(r=>({phoneEmail:r.phone_email,name:r.name,password:r.password,beneficiaries:[],walletNGN:0}));
    console.log(`[DB LOADED] orders=${orders.length} users=${users.length}`);
  }catch(e){ console.log('[DB LOAD FAILED]',e.message); }
}
setInterval(()=>{ orders.forEach(saveOrder); },30000);

function requireAdmin(req,res,next){
  const pwd = req.headers['x-admin-password'] || req.body?.adminPassword || req.body?.adminKey;
  if(ADMIN_PASSWORD && pwd === ADMIN_PASSWORD) return next();
  return res.status(401).json({error:"Unauthorized - Admin only"});
}

app.get('/admin.html', (req,res)=> res.status(404).send('Not found'));
app.get('/admin', (req,res)=> res.status(404).send('Not found'));
app.use(express.static(path.join(__dirname, 'public')));

let rates = {XAF:2.25};
let marketRates = {XAF:2.28};
let liveRate = 2.25;
let marketRate = 2.28;
let liveRateUpdatedAt = null;
let liveRateSource = "fallback";
let cbnUsdNgn = null;
let usdXaf = null;

async function fetchLiveRate(){
  try{
    const r = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout:8000});
    const all = r.data?.rates;
    const usdNgn = all?.NGN;
    if(!usdNgn || !all?.XAF) throw new Error('Missing USD rates');
    const xafMarket = usdNgn / all.XAF;
    if(xafMarket < 2.05 || xafMarket > 2.65){
      console.log(`[RATE REJECTED] XAF market=${xafMarket.toFixed(4)}`);
      return liveRate;
    }
    cbnUsdNgn = usdNgn; usdXaf = all.XAF;
    for(const code of Object.keys(CURRENCIES)){
      if(!all[code]) continue;
      const market = usdNgn / all[code];
      marketRates[code] = parseFloat(market.toFixed(6));
      rates[code] = code==="XAF" ? parseFloat((market-MARGIN_NGN).toFixed(4)) : parseFloat((market*(1-MARGIN_PCT)).toFixed(6));
    }
    marketRate = marketRates.XAF;
    liveRate = rates.XAF;
    liveRateUpdatedAt = new Date().toISOString();
    liveRateSource = "usd-cross-auto";
    console.log('[LIVE RATES]', rates);
  }catch(e){ console.log('[RATE FAILED]', e.message, 'Keeping:', rates); }
  return liveRate;
}
fetchLiveRate();
setInterval(fetchLiveRate, 60000);

async function sendWhatsApp(msg){
  try{
    if(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID){
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {chat_id:TELEGRAM_CHAT_ID, text:msg}, {timeout:8000});
    }
  }catch(e){ console.log('[TELEGRAM FAILED]', e.message); }
  if(!CALLMEBOT_APIKEY) return;
  try{
    await axios.get(`https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_APIKEY}`, {timeout:10000});
  }catch(e){ console.log('[WHATSAPP FAILED]', e.message); }
}

app.get('/health', (req,res)=>res.json({ok:true,db:!!pool,orders:orders.length,users:users.length,rates,usdtRate:USDT_RATE}));
app.get('/currencies', (req,res)=>res.json(Object.entries(CURRENCIES).map(([code,c])=>({code,...c,rate:rates[code]||null,marketRate:marketRates[code]||null}))));
app.get('/giftcards', (req,res)=>res.json(Object.entries(GIFTCARDS).map(([name,rate])=>({name,rate}))));
app.get('/services',(req,res)=>res.json({usdtRate:USDT_RATE,networks:["MTN","Airtel","Glo","9mobile"],bills:["DSTV","GOTV","Startimes","Electricity Prepaid","Electricity Postpaid"]}));
app.get('/rate', (req,res)=>{
  const from = String(req.query.from||"XAF").toUpperCase();
  if(!CURRENCIES[from]) return res.status(400).json({error:"Currency not enabled"});
  res.json({from,to:"NGN",rate:rates[from],marketRate:marketRates[from],margin:from==="XAF"?MARGIN_NGN:MARGIN_PCT,updatedAt:liveRateUpdatedAt,live:true,source:liveRateSource,cbnUsdNgn,usdXaf,min:CURRENCIES[from].min,quick:CURRENCIES[from].quick});
});
app.get('/rate/refresh', requireAdmin, async (req,res)=>{ await fetchLiveRate(); res.json({refreshed:true,rates,marketRates,updatedAt:liveRateUpdatedAt,source:liveRateSource}); });

app.get('/sitemap.xml', (req,res)=>{
  res.type('application/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://cvapay.online/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url></urlset>`);
});
app.get('/robots.txt', (req,res)=>{ res.type('text/plain'); res.send(`User-agent: *\nAllow: /\n\nSitemap: https://cvapay.online/sitemap.xml`); });

app.post('/auth/signup', (req,res)=>{
  const name=(req.body.name||"").trim();
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const password=req.body.password||"";
  if(!name||!phoneEmail||!password) return res.status(400).json({error:"Fill all fields"});
  if(users.find(u=>u.phoneEmail===phoneEmail)) return res.status(400).json({error:"Account already exists. Please Sign In."});
  const code=String(Math.floor(100000+Math.random()*900000));
  otps[phoneEmail]={code,name,password,referral:req.body.referral||"",time:Date.now()};
  console.log(`[SIGNUP] ${name} | ${phoneEmail} | OTP=${code}`);
  res.json({success:true,phoneEmail,message:"Code sent",autoFillCode:code});
});
app.post('/auth/verify', async (req,res)=>{
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const code=String(req.body.code||"").trim();
  const o=otps[phoneEmail];
  if(!o||o.code!==code) return res.status(400).json({error:"Wrong code"});
  const hashed=await bcrypt.hash(o.password,10);
  const user={name:o.name,phoneEmail,password:hashed,beneficiaries:[],walletNGN:0,referredBy:o.referral||""};
  users.push(user); await saveUser(user);
  delete otps[phoneEmail];
  sendWhatsApp(`New CvaPay User: ${o.name} (${phoneEmail})`);
  res.json({success:true,token:signUser(user),user:{name:o.name,phoneEmail}});
});
app.post('/auth/login', async (req,res)=>{
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const password=req.body.password||"";
  const u=users.find(x=>x.phoneEmail===phoneEmail);
  if(!u) return res.status(400).json({error:"Wrong phone/email or password"});
  const ok = u.password.startsWith('$2') ? await bcrypt.compare(password,u.password) : u.password===password;
  if(!ok) return res.status(400).json({error:"Wrong phone/email or password"});
  res.json({success:true,token:signUser(u),user:{name:u.name,phoneEmail:u.phoneEmail}});
});

app.get('/banks-ng', async (req,res)=>{
  try{
    const r=await axios.get('https://api.flutterwave.com/v3/banks/NG',{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    res.json(r.data.data);
  }catch(e){ res.status(500).json({error:"Could not load banks"}); }
});
app.post('/resolve-account', async (req,res)=>{
  const account_number=String(req.body.account_number||"").trim();
  const bank_code=String(req.body.account_bank||req.body.bank_code||"").trim();
  if(account_number.length!==10) return res.status(400).json({error:"Enter 10-digit account number"});
  if(!bank_code) return res.status(400).json({error:"Pick a bank first"});
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/accounts/resolve',{account_number,account_bank:bank_code},{headers:{Authorization:`Bearer ${FLW_SECRET}`,'Content-Type':'application/json'}});
    const name=r.data?.data?.account_name||"Unknown";
    res.json({success:true,account_name:name,account_number,account_bank:bank_code});
  }catch(e){ res.status(400).json({success:false,error:"Account not found. Check number and bank."}); }
});

app.post('/create-order', async (req,res)=>{
  const {senderName,senderPhone,senderEmail,receiverName,receiverAccount,receiverBankCode,receiverBankName,verifiedName,promoCode,referralCode}=req.body;
  const currency=String(req.body.currency||"XAF").toUpperCase();
  const amountSend=Number(req.body.amountSend||req.body.amountXAF);
  const owner=authUser(req);
  if(!CURRENCIES[currency]) return res.status(400).json({error:"Currency not enabled"});
  if(!rates[currency]) return res.status(503).json({error:"Rate loading, try again in 1 minute"});
  if(!amountSend||!receiverAccount||!receiverBankCode) return res.status(400).json({error:"Missing fields"});
  if(!receiverName||!receiverName.trim()) return res.status(400).json({error:"Please verify account first"});
  if(amountSend<CURRENCIES[currency].min) return res.status(400).json({error:`Minimum is ${CURRENCIES[currency].min} ${currency}`});
  const promo=String(promoCode||"").trim().toUpperCase();
  const bonusNGN=PROMOS[promo] ? Math.min(PROMOS[promo]*amountSend,5000) : 0;
  const rate=rates[currency];
  const amountNGN=Math.floor(amountSend*rate)+bonusNGN;
  const finalReceiverName=(verifiedName||receiverName).trim();
  const order={id:"CVA"+Date.now(),type:"transfer",receiptId:"RCP-"+Date.now().toString().slice(-8),senderName,senderPhone,senderEmail:senderEmail||"",owner:owner?owner.phoneEmail:"",receiverName:finalReceiverName,receiverAccount:String(receiverAccount).trim(),receiverBankCode,receiverBankName:receiverBankName||"",currency,amountSend,amountXAF:amountSend,amountNGN,rate,fee:0,bonusNGN,promoCode:promo,referralCode:referralCode||"",status:"waiting_payment",createdAt:new Date().toISOString(),declineReason:"",paidAt:null,verifiedManually:false,verifiedViaFlutterwave:true,verifiedName:finalReceiverName,payerPhone:"",payMethod:"Card",flwTxRef:"",flwId:""};
  orders.push(order); await saveOrder(order);
  sendWhatsApp(`New Order ${order.id}\n${senderName} (${senderPhone}) sends ${amountSend} ${currency}\nReceiver: ${finalReceiverName} - ${receiverAccount} gets ${amountNGN} NGN @ ${rate}\nWaiting for payment.`);
  res.json({success:true,order});
});

app.post('/giftcard/create', async (req,res)=>{
  const {senderName,senderPhone,senderEmail,receiverName,receiverAccount,receiverBankCode,receiverBankName,verifiedName,cardBrand,cardCode,cardImage}=req.body;
  const amountSend=Number(req.body.amountUSD);
  const owner=authUser(req);
  if(!GIFTCARDS[cardBrand]) return res.status(400).json({error:"Card not accepted"});
  if(!amountSend||amountSend<10) return res.status(400).json({error:"Minimum gift card is $10"});
  if(amountSend>1000) return res.status(400).json({error:"Maximum gift card is $1000 per order"});
  if(!cardCode||String(cardCode).trim().length<6) return res.status(400).json({error:"Enter gift card code"});
  if(!receiverAccount||!receiverBankCode||!receiverName) return res.status(400).json({error:"Verify your bank account first"});
  const rate=GIFTCARDS[cardBrand];
  const amountNGN=Math.floor(amountSend*rate);
  const finalReceiverName=(verifiedName||receiverName).trim();
  const order={id:"GC"+Date.now(),type:"giftcard",receiptId:"RCP-"+Date.now().toString().slice(-8),senderName,senderPhone,senderEmail:senderEmail||"",owner:owner?owner.phoneEmail:"",receiverName:finalReceiverName,receiverAccount:String(receiverAccount).trim(),receiverBankCode,receiverBankName:receiverBankName||"",currency:"USD",amountSend,amountXAF:amountSend,amountNGN,rate,fee:0,status:"giftcard_pending",createdAt:new Date().toISOString(),declineReason:"",paidAt:null,verifiedManually:false,verifiedViaFlutterwave:true,verifiedName:finalReceiverName,payMethod:"Gift Card",cardBrand,cardCode:String(cardCode).trim(),cardImage:cardImage||"",flwTxRef:"",flwId:""};
  orders.push(order); await saveOrder(order);
  sendWhatsApp(`GIFT CARD ORDER ${order.id}\n${senderName} (${senderPhone})\n${cardBrand} $${amountSend} @ ${rate} = ${amountNGN} NGN\nReceiver: ${finalReceiverName} - ${receiverAccount}\nCheck card in admin, approve to pay.`);
  res.json({success:true,order:safeOrder(order)});
});

app.post('/service/create',async(req,res)=>{
  const {type,senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,receiverBankName,verifiedName,network,phone,provider,smartcard,meter,txHash}=req.body;
  const amount=Number(req.body.amount);
  const owner=authUser(req);
  if(!["usdt","airtime","data","bill"].includes(type)) return res.status(400).json({error:"Invalid service"});
  if(!amount||amount<=0) return res.status(400).json({error:"Enter amount"});
  let amountNGN=0, rate=1, currency="NGN";
  if(type==="usdt"){
    if(amount<5) return res.status(400).json({error:"Minimum 5 USDT"});
    if(!receiverAccount||!receiverBankCode||!receiverName) return res.status(400).json({error:"Verify bank account first"});
    rate=USDT_RATE; currency="USDT"; amountNGN=Math.floor(amount*rate);
  }else{
    amountNGN=amount;
    if(type!=="bill"&&(!network||!phone)) return res.status(400).json({error:"Enter network and phone"});
    if(type==="bill"&&(!provider||!(smartcard||meter))) return res.status(400).json({error:"Enter provider and smartcard/meter"});
  }
  const order={id:(type==="usdt"?"USDT":"SVC")+Date.now(),type,receiptId:"RCP-"+Date.now().toString().slice(-8),senderName,senderPhone,owner:owner?owner.phoneEmail:"",receiverName:(verifiedName||receiverName||phone||smartcard||meter||"").trim(),receiverAccount:receiverAccount||"",receiverBankCode:receiverBankCode||"",receiverBankName:receiverBankName||"",currency,amountSend:amount,amountXAF:amount,amountNGN,rate,fee:0,status:"service_pending",network:network||"",phone:phone||"",provider:provider||"",smartcard:smartcard||"",meter:meter||"",txHash:txHash||"",createdAt:new Date().toISOString(),paidAt:null,verifiedViaFlutterwave:!!receiverAccount,payMethod:type.toUpperCase(),flwTxRef:"",flwId:""};
  orders.push(order); await saveOrder(order);
  sendWhatsApp(`NEW ${type.toUpperCase()} ORDER ${order.id}\n${senderName} (${senderPhone})\nAmount: ${amount} ${currency} = ${amountNGN} NGN\nTarget: ${order.receiverName} ${phone||smartcard||meter||receiverAccount||""}`);
  res.json({success:true,order:safeOrder(order),instructions:type==="usdt"?"Send USDT only after admin confirms wallet address on WhatsApp.":"Admin will fulfil after payment confirmation."});
});

app.post('/pay-card/init', async (req,res)=>{
  const {orderId,payerEmail,payerName,payerPhone}=req.body;
  const order=orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status==="payout_sent"||order.status==="paid_card") return res.status(400).json({error:"Order already paid"});
  if(!FLW_PUBLIC) return res.status(500).json({error:"FLUTTERWAVE_PUBLIC_KEY not set in Render"});
  const currency=order.currency||"XAF";
  const amount=order.amountSend||order.amountXAF;
  const tx_ref=order.id+'-'+Date.now();
  order.flwTxRef=tx_ref; order.status="waiting_card_payment"; await saveOrder(order);
  res.json({success:true,config:{public_key:FLW_PUBLIC,tx_ref,amount,currency,payment_options:CURRENCIES[currency]?.options||"card",customer:{email:payerEmail||"customer@cvapay.online",name:payerName||order.senderName||"CvaPay Customer",phone_number:payerPhone||order.senderPhone||""},customizations:{title:"CvaPay",description:`Pay ${amount} ${currency} for ${order.amountNGN} NGN`},meta:{orderId:order.id}}});
});

app.post('/pay-card/verify', async (req,res)=>{
  const {orderId,transaction_id}=req.body;
  const order=orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status==="paid_card"||order.status==="payout_sent") return res.json({success:true,status:order.status,order:safeOrder(order)});
  if(!transaction_id) return res.status(400).json({error:"Missing transaction_id"});
  try{
    const r=await axios.get(`https://api.flutterwave.com/v3/transactions/${transaction_id}/verify`,{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const d=r.data?.data;
    const currency=order.currency||"XAF";
    const amount=order.amountSend||order.amountXAF;
    const valid=d?.status==="successful"&&d?.tx_ref===order.flwTxRef&&Number(d?.amount)>=Number(amount)&&d?.currency===currency;
    if(!valid) return res.status(400).json({error:"Payment not verified",flwStatus:d?.status});
    order.status="paid_card"; order.paidAt=new Date().toISOString(); order.flwId=d.id; order.payMethod=d.payment_type||"Card"; await saveOrder(order);
    sendWhatsApp(`PAYMENT RECEIVED! Order ${order.id}\n${amount} ${currency}\nPay ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    res.json({success:true,status:order.status,order:safeOrder(order)});
  }catch(e){ res.status(500).json({error:"Verification failed",details:e.response?.data?.message||e.message}); }
});

app.get('/my-orders', (req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const key=u.phoneEmail.toLowerCase(); const digits=key.replace(/\D/g,'');
  const mine=orders.filter(o=>o.owner===key || (o.senderEmail||'').toLowerCase()===key || (digits.length>=9 && String(o.senderPhone||'').replace(/\D/g,'').endsWith(digits.slice(-9))));
  res.json(mine.slice().reverse().map(safeOrder));
});

app.get('/payment-status/:orderId', (req,res)=>{
  const order=orders.find(o=>o.id===req.params.orderId);
  if(!order) return res.status(404).json({error:"Not found"});
  res.json({status:order.status,order:safeOrder(order)});
});
app.get('/track/:id',(req,res)=>{
  const o=orders.find(x=>x.id.toLowerCase()===String(req.params.id).toLowerCase());
  if(!o) return res.status(404).json({error:"Order not found. Check ID."});
  res.json({success:true,order:safeOrder(o)});
});

app.get('/beneficiaries',(req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const user=users.find(x=>x.phoneEmail===u.phoneEmail);
  res.json(user?.beneficiaries||[]);
});
app.post('/beneficiaries',(req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const user=users.find(x=>x.phoneEmail===u.phoneEmail);
  if(!user) return res.status(404).json({error:"User not found"});
  user.beneficiaries=user.beneficiaries||[];
  const b={id:Date.now(),name:req.body.name,account:req.body.account,bankCode:req.body.bankCode,bankName:req.body.bankName};
  if(!b.name||!b.account||!b.bankCode) return res.status(400).json({error:"Missing beneficiary fields"});
  if(!user.beneficiaries.find(x=>x.account===b.account&&x.bankCode===b.bankCode)) user.beneficiaries.push(b);
  res.json({success:true,beneficiaries:user.beneficiaries});
});
app.delete('/beneficiaries/:id',(req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const user=users.find(x=>x.phoneEmail===u.phoneEmail);
  if(user) user.beneficiaries=(user.beneficiaries||[]).filter(x=>String(x.id)!==req.params.id);
  res.json({success:true});
});

app.post('/promo/check',(req,res)=>{
  const code=String(req.body.code||"").trim().toUpperCase();
  if(!PROMOS[code]) return res.status(400).json({error:"Invalid promo code"});
  res.json({success:true,code,bonusPerUnit:PROMOS[code]});
});
app.get('/referral/my-code',(req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const code="CVA-"+Buffer.from(u.phoneEmail).toString('base64').replace(/[^A-Z0-9]/gi,'').slice(0,6).toUpperCase();
  res.json({success:true,code,link:`https://cvapay.online/?ref=${code}`});
});
app.post('/rate-alert',(req,res)=>{
  const contact=String(req.body.contact||"").trim();
  const currency=String(req.body.currency||"XAF").toUpperCase();
  const target=Number(req.body.targetRate);
  if(!contact||!target) return res.status(400).json({error:"Enter contact and target rate"});
  rateAlerts.push({contact,currency,target,createdAt:new Date().toISOString()});
  sendWhatsApp(`Rate alert: ${contact} wants ${currency} @ ${target}`);
  res.json({success:true,message:"Rate alert saved"});
});
app.get('/wallet',(req,res)=>{
  const u=authUser(req); if(!u) return res.status(401).json({error:"Login first"});
  const user=users.find(x=>x.phoneEmail===u.phoneEmail);
  res.json({success:true,balanceNGN:user?.walletNGN||0});
});
app.post('/waitlist',(req,res)=>{
  const {feature,name,contact}=req.body;
  if(!["virtual-card","agent"].includes(feature)||!contact) return res.status(400).json({error:"Invalid waitlist"});
  waitlist.push({feature,name,contact,createdAt:new Date().toISOString()});
  sendWhatsApp(`Waitlist ${feature}: ${name} ${contact}`);
  res.json({success:true,message:"Added to waitlist"});
});

app.post('/webhook/flutterwave', async (req,res)=>{
  try{
    const data=req.body?.data;
    if(data?.status==="successful"&&data?.tx_ref){
      const order=orders.find(o=>o.flwTxRef===data.tx_ref);
      if(order&&order.status!=="paid_card"&&order.status!=="payout_sent"){
        order.status="paid_card"; order.paidAt=new Date().toISOString(); order.flwId=data.id; await saveOrder(order);
        sendWhatsApp(`PAYMENT RECEIVED! Order ${order.id} - ${order.amountSend||order.amountXAF} ${order.currency||"XAF"}. Pay ${order.amountNGN} NGN to ${order.receiverName} now.`);
      }
    }
    res.json({ok:true});
  }catch(e){ res.json({ok:true}); }
});

async function doPayout(order,res){
  if(order.status!=="paid_card"&&order.status!=="admin_approved") return res.status(400).json({error:"Order not paid yet: "+order.status});
  if(!order.verifiedManually&&!order.verifiedViaFlutterwave) return res.status(400).json({error:"SAFETY BLOCK: Verify account first"});
  try{
    await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    order.status="payout_sent"; order.paidAt=new Date().toISOString(); await saveOrder(order);
    sendWhatsApp(`PAYOUT SENT Order ${order.id}\n${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    res.json({success:true,order:safeOrder(order)});
  }catch(e){ res.status(500).json({error:"Payout failed",details:e.response?.data||e.message}); }
}
app.post('/admin-confirm', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  doPayout(order,res);
});
app.post('/admin/mark-paid', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  doPayout(order,res);
});
app.post('/admin-manual-verify', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.verifiedManually=true; order.verifiedName=req.body.verifiedName||"Verified manually";
  if(req.body.verifiedName) order.receiverName=req.body.verifiedName;
  await saveOrder(order); res.json({success:true,order:safeOrder(order)});
});
app.post('/admin/approve', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  if(order.status==="payout_sent") return res.status(400).json({error:"Already paid"});
  order.status="admin_approved"; await saveOrder(order); res.json({success:true,order:safeOrder(order)});
});
app.post('/admin/complete-service',requireAdmin,async(req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId);
  if(!order) return res.status(404).json({error:"Not found"});
  order.status="completed"; order.paidAt=new Date().toISOString();
  await saveOrder(order); res.json({success:true,order:safeOrder(order)});
});
app.post('/admin/wallet-credit',requireAdmin,(req,res)=>{
  const user=users.find(x=>x.phoneEmail===String(req.body.phoneEmail||"").toLowerCase());
  if(!user) return res.status(404).json({error:"User not found"});
  user.walletNGN=(user.walletNGN||0)+Number(req.body.amountNGN||0);
  res.json({success:true,balanceNGN:user.walletNGN});
});
app.post('/admin/decline', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.status="payment_not_received"; order.declineReason=req.body.reason||"Payment not received.";
  await saveOrder(order); res.json({success:true,order:safeOrder(order)});
});
app.post('/admin-decline', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.status="payment_not_received"; order.declineReason=req.body.reason||"Payment not received.";
  await saveOrder(order); res.json({success:true,order:safeOrder(order)});
});
app.get('/admin/orders', requireAdmin, (req,res)=>res.json([...orders].reverse()));
app.get('/orders', requireAdmin, (req,res)=>res.json([...orders].reverse()));
app.post('/admin/rate', requireAdmin, (req,res)=>{
  const newRate=parseFloat(req.body.rate);
  if(!newRate||newRate<2.05||newRate>2.65) return res.status(400).json({error:"Invalid rate, must be between 2.05 and 2.65"});
  rates.XAF=newRate; liveRate=newRate; liveRateUpdatedAt=new Date().toISOString(); liveRateSource="manual-admin";
  res.json({success:true,rate:liveRate});
});
app.get('/order/:id', (req,res)=>{
  const o=orders.find(x=>x.id===req.params.id);
  if(!o) return res.status(404).json({error:"Order not found"});
  res.json({id:o.id,type:o.type||"transfer",cardBrand:o.cardBrand||"",receiptId:o.receiptId,status:o.status,declineReason:o.declineReason,currency:o.currency||"XAF",amountSend:o.amountSend||o.amountXAF,amountXAF:o.amountXAF,amountNGN:o.amountNGN,rate:o.rate,receiverName:o.receiverName,receiverAccount:o.receiverAccount,receiverBankName:o.receiverBankName,senderName:o.senderName,senderPhone:o.senderPhone,createdAt:o.createdAt,paidAt:o.paidAt,payMethod:o.payMethod});
});

app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
loadData().then(()=>app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`)));